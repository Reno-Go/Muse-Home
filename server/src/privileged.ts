// Privileged host-side work for this space: the optional VM-side
// TTS the user prepared themselves. This is the main voice
// route for every reply — plain chat (direct inference) and
// background-agent replies alike reach it at reply-save time,
// where it generates the whole reply in one call over a Unix
// socket to a resident daemon the user runs on the VM. The
// socket request itself is the daemon's instant detection
// (accept = claim, audio returned on the same socket =
// complete), so no agent spawn and no polling hook sit between
// the reply and its audio. That ordering is deliberate:
// measured, the agent round trip (a hook waking an agent to
// claim -> generate -> complete) was the main wait, while one
// warm daemon generation is about a second. Only when this
// socket route fails does the reply fall back to the
// authenticated insurance queue in actions.ts (supervisor/agent
// claim -> generate -> complete/fail), and with no worker
// configured, to the device voice. Scripts have no official
// route to call space actions directly, so the queue stays
// authenticated and no unauthenticated claim/write-back route
// is created. This file is the only place that touches the
// host (env, Unix socket); actions import only the generated
// contract descriptors (@space/privileged) and reach this code
// through ctx.executePrivileged, after their own owner check.
// Shared copies cannot run privileged handlers, and non-owners
// never get here (talkToCharacter rejects them first).
//
// Why privileged + direct instead of the background agent: the
// measured bottleneck for a chat reply was the agent round
// trip (spawn, judgement, tool calls, callbacks — tens of
// seconds), while one warm TTS generation measured ~1.8s, so
// plain chat goes inference -> this one TTS call -> one save,
// with no agent in between. Warmup (socket /health) starts at
// send time whenever the voice is on, overlapping inference /
// agent work so a daemon cold start is not serialised after
// the reply; generation itself is server-side, so it completes
// even if the page is closed meanwhile.
//
// The TTS contract is deliberately generic — no product, model,
// or person is named anywhere in this file or the README. The
// one route is HTTP over a Unix socket to a resident daemon
// the user runs on the VM, which accepts the request at once
// and forwards only POST /v1/audio/speech and GET /health to
// their resident local TTS service (the proxy is the user's
// own VM-side setup; the bundled vm/ daemon is one such setup,
// and the generic wrapper it uses internally to generate audio
// is the daemon's own means — this file never invokes it).
// Candidate socket paths, in order: $HOME_TTS_SOCKET
// ("off"/"none" disables the route), home-tts.sock beside this
// module (the bundle), home-tts.sock at the space root (two
// levels up from this module), and /tmp/home-tts.sock. No real
// user name or absolute home path is hardcoded — only paths
// relative to this module and /tmp. The voice name, reading
// instructions, and model (all optional) come from the
// gitignored real config (server/src/config.ts, templated by
// config.sample.ts) or $HOME_TTS_VOICE /
// $HOME_TTS_INSTRUCTIONS / $HOME_TTS_MODEL. Which reply
// languages the daemon serves is also config
// (TTS_DAEMON_LANGS; a real config still carrying the legacy
// TTS_HTTP_LANGS name is honoured as the same setting, so an
// existing config keeps working untouched), so a daemon that
// only speaks one language leaves other languages to the
// insurance queue / device voice instead of generating them
// badly.
//
// There is deliberately no plain-HTTP route and no wrapper-
// command route here any more. Both were measured dead ends
// on the real device: the privileged worker's plain fetch
// goes through the platform's egress proxy, so a loopback URL
// is not guaranteed to reach this VM and can raise a network
// permission card; and locating a wrapper file from inside
// the privileged worker (whose HOME, working directory, and
// module location do not point under the user's home, and
// whose filesystem may not even see the workspace) kept
// reporting "not found" while the same wrapper worked from a
// shell. A Unix-socket fetch is passed through to the VM
// as-is (no network permission needed) and depends on no
// HOME/cwd/file search — only on the socket file the daemon
// listens on — so it is the one route that reliably arrives,
// and the unused fallbacks (their env vars, config, and
// diagnostic codes) were removed rather than kept as dead
// surface. Failure still falls through to the insurance
// queue, then the device voice, exactly as before.
//
// Voice cache, two classes (owned by the VM-side daemon,
// decided by the caller from the reply's route — a
// fixed/deterministic phrase is "pinned", an ordinary reply
// is "transient"; never guessed from the text here): pinned
// is unlimited and never evicted, transient is bounded
// (newest 200 by default on the VM side). The request sends
// cache_class in the JSON body and reads the outcome from the
// x-home-voice-cache response header ("bypass" when the
// daemon reports no cache sat on the generation). The status
// rides back in the contract response so the timings readout
// can tell a pinned hit from a generation. A daemon that
// returns no header leaves the status null (class known,
// hit/miss unmeasured — never guessed).
//
// With the route unusable, the handler reports why with a
// short stage code (socket-unreachable / socket-error /
// socket-timeout / socket-invalid-audio / socket-disabled /
// socket-lang-unsupported) and the client reads the reply
// with the device voice instead (after the insurance queue,
// when configured). Codes never carry reply text or paths.
// The reply text travels in the JSON body (never logged), and
// audio is accepted only if it is real audio (magic bytes) of
// a supported kind within the size cap, inside one deadline.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  definePrivilegedContracts,
  definePrivilegedHandlers,
  z,
} from "@hatch/space-sdk";
import * as config from "./config";
import { TTS_INSTRUCTIONS, TTS_MODEL, TTS_VOICE } from "./config";

const TTS_TIMEOUT_MS = 90_000;
// Cap for one socket synthesis attempt, inside the shared
// overall deadline above.
const TTS_SOCKET_TIMEOUT_MS = 60_000;
const TTS_HEALTH_TIMEOUT_MS = 3_000;
const TTS_MAX_AUDIO_BYTES = 12 * 1024 * 1024;
// The daemon speaks plain HTTP over the socket, so the request
// URL is a fixed localhost placeholder — the socket path
// decides where it actually goes, and no network permission
// is involved.
const TTS_SOCKET_NAME = "home-tts.sock";
const TTS_SOCKET_SPEECH_URL = "http://localhost/v1/audio/speech";
const TTS_SOCKET_HEALTH_URL = "http://localhost/health";

// Reply languages the daemon serves. Read through the module
// namespace so both the current name (TTS_DAEMON_LANGS, in
// config.sample.ts) and the legacy name an existing real
// config may still carry (TTS_HTTP_LANGS) work, and a config
// with neither defaults to both languages — an unused or
// renamed export in the gitignored real config must never
// break the build or silently change which languages the
// daemon is asked to speak.
function daemonLangs(): readonly string[] {
  const record = config as unknown as Record<string, unknown>;
  const value = record.TTS_DAEMON_LANGS ?? record.TTS_HTTP_LANGS;
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === "string");
  }
  return ["ja", "en"];
}

export const contracts = definePrivilegedContracts({
  synthesizeHomeVoice: {
    request: z.object({
      lang: z.enum(["ja", "en"]),
      text: z.string().trim().min(1).max(300),
      // pinned = fixed/deterministic phrase (unlimited voice
      // cache, never evicted); transient = ordinary reply
      // (bounded cache, newest 200 by default). Decided by
      // the caller from the reply's route. Optional so older
      // callers keep working (transient).
      cacheClass: z.enum(["pinned", "transient"]).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      // unavailable: no daemon reachable / route not usable;
      // failed: ran but produced nothing usable; timeout:
      // killed at the deadline
      reason: z.enum(["ok", "unavailable", "failed", "timeout"]),
      // stage code for the diagnostic readout when ok=false
      // (never reply text or paths)
      detail: z.string().max(80).nullable(),
      contentType: z
        .enum(["audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4"])
        .nullable(),
      audioBase64: z.string().max(17_000_000).nullable(),
      // which cache class served the audio and whether it
      // hit, for the timings readout (a pinned hit must not
      // read as a fast generation). bypass = the daemon
      // reported no cache on the generation. null =
      // unmeasured (daemon without the header, or generation
      // failed) — never guessed from duration.
      cacheStatus: z
        .enum([
          "pinned-hit",
          "pinned-miss",
          "transient-hit",
          "transient-miss",
          "bypass",
        ])
        .nullable(),
    }),
    capabilities: ["home-tts"],
    timeoutMs: 120_000, // literal: the generated contract copy has no local consts
  },
  warmupHomeVoice: {
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    capabilities: ["home-tts"],
    timeoutMs: 120_000, // literal: the generated contract copy has no local consts
  },
});

type AudioKind = "audio/wav" | "audio/mpeg" | "audio/ogg" | "audio/mp4";
type CacheClass = "pinned" | "transient";
type CacheStatus =
  | "pinned-hit"
  | "pinned-miss"
  | "transient-hit"
  | "transient-miss"
  | "bypass";
const CACHE_STATUSES: readonly string[] = [
  "pinned-hit",
  "pinned-miss",
  "transient-hit",
  "transient-miss",
  "bypass",
];
function parseCacheStatus(value: string | null | undefined): CacheStatus | null {
  const status = value?.trim();
  return status && CACHE_STATUSES.includes(status)
    ? (status as CacheStatus)
    : null;
}
type SynthArgs = { lang: "ja" | "en"; text: string; cacheClass?: CacheClass };
type SynthResult =
  | {
      ok: true;
      contentType: AudioKind;
      bytes: Uint8Array;
      cacheStatus: CacheStatus | null;
    }
  // unreachable: the attempt never reached a daemon (missing /
  // refused socket) — used to move on to the next candidate
  // path; a daemon that answered, even with an error, is never
  // retried elsewhere, so one reply can never be generated
  // twice.
  | { ok: false; detail: string; unreachable?: boolean };

// Detect the real audio kind from magic bytes; the HTTP
// content-type header is never trusted.
function detectContentType(bytes: Uint8Array): AudioKind | null {
  if (bytes.length < 12) return null;
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...bytes.slice(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "audio/wav";
  if (
    ascii(0, 3) === "ID3" ||
    (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
  )
    return "audio/mpeg";
  if (ascii(0, 4) === "OggS") return "audio/ogg";
  if (ascii(4, 8) === "ftyp") return "audio/mp4";
  return null;
}

function acceptAudio(
  bytes: Uint8Array,
  invalidDetail: string,
  cacheStatus: CacheStatus | null = null,
): SynthResult {
  if (bytes.length < 100 || bytes.length > TTS_MAX_AUDIO_BYTES) {
    return { ok: false, detail: invalidDetail };
  }
  const contentType = detectContentType(bytes);
  if (!contentType) return { ok: false, detail: invalidDetail };
  return { ok: true, contentType, bytes, cacheStatus };
}

// Env wins over the real config; an env var set to empty omits
// the field entirely (the daemon's own default then applies).
function pickSetting(envValue: string | undefined, configValue: string): string {
  return (envValue !== undefined ? envValue : configValue).trim();
}

// JSON body for the daemon: the reply text, wav output, and
// the optional model / voice / reading instructions from the
// real config or $HOME_TTS_*.
function speechBody(args: SynthArgs): Record<string, string> {
  const voice = pickSetting(process.env.HOME_TTS_VOICE, TTS_VOICE);
  const instructions = pickSetting(
    process.env.HOME_TTS_INSTRUCTIONS,
    TTS_INSTRUCTIONS,
  );
  const model = pickSetting(process.env.HOME_TTS_MODEL, TTS_MODEL);
  const body: Record<string, string> = {
    input: args.text,
    response_format: "wav",
    // the resident daemon reads lang + cache_class (pinned =
    // fixed phrase, unlimited cache; transient = ordinary
    // reply, bounded cache)
    lang: args.lang,
    cache_class: args.cacheClass ?? "transient",
  };
  if (model) body.model = model;
  if (voice) body.voice = voice;
  if (instructions) body.instructions = instructions;
  return body;
}

// Candidate Unix socket paths for the daemon, in contract
// order; null when $HOME_TTS_SOCKET disables the route. Only
// paths relative to this module (the bundle sits in
// server/dist/, so two levels up is the space root) and /tmp
// are probed — no real user name or home path is hardcoded,
// and existence is not pre-checked with the filesystem:
// connecting is the check, and a missing or refused socket
// fails immediately, so dead candidates cost no waiting.
function socketCandidates(): string[] | null {
  const fromEnv = process.env.HOME_TTS_SOCKET?.trim();
  if (fromEnv === "off" || fromEnv === "none") return null;
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (path: string) => {
    if (!seen.has(path)) {
      seen.add(path);
      candidates.push(path);
    }
  };
  if (fromEnv) add(fromEnv);
  try {
    const moduleDir = dirname(fileURLToPath(import.meta.url));
    add(join(moduleDir, TTS_SOCKET_NAME));
    add(join(moduleDir, "..", "..", TTS_SOCKET_NAME));
  } catch {
    // module URL not a file path: the /tmp candidate still applies
  }
  add(join("/tmp", TTS_SOCKET_NAME));
  return candidates;
}

// One synthesis attempt against the daemon on one candidate
// socket. A failure that never reached a daemon is marked
// unreachable; anything the daemon actually answered is final.
async function attemptSpeech(
  unixPath: string,
  args: SynthArgs,
  deadline: number,
): Promise<SynthResult> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { ok: false, detail: "socket-timeout" };

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      controller.abort();
    },
    Math.min(TTS_SOCKET_TIMEOUT_MS, remaining),
  );
  try {
    // Bun's fetch takes a `unix` option to speak HTTP over a
    // Unix socket; the platform passes such fetches through to
    // the VM without a network permission card (see the header
    // comment). bun-types declares `unix` on
    // BunFetchRequestInit while this fetch signature takes
    // plain RequestInit, hence the minimal intersection type.
    const init: RequestInit & { unix: string } = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(speechBody(args)),
      signal: controller.signal,
      unix: unixPath,
    };
    const response = await fetch(TTS_SOCKET_SPEECH_URL, init);
    if (!response.ok) {
      // Drain/cancel without reading: an error body could echo
      // the request, and it must never reach logs or the UI.
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, detail: "socket-error" };
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > TTS_MAX_AUDIO_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, detail: "socket-invalid-audio" };
    }
    // Stream with the size cap enforced while reading, so an
    // unbounded body cannot exhaust memory before validation.
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, detail: "socket-invalid-audio" };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > TTS_MAX_AUDIO_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, detail: "socket-invalid-audio" };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    // Cache outcome: the daemon reports it in a header. No
    // header (old daemon) stays null = unmeasured, never
    // guessed.
    const cacheStatus = parseCacheStatus(
      response.headers.get("x-home-voice-cache"),
    );
    return acceptAudio(bytes, "socket-invalid-audio", cacheStatus);
  } catch {
    // Missing/refused socket, reset: no daemon is there. Only
    // our own deadline is a timeout.
    return timedOut
      ? { ok: false, detail: "socket-timeout" }
      : { ok: false, detail: "socket-unreachable", unreachable: true };
  } finally {
    clearTimeout(timer);
  }
}

// The socket route. Candidates are tried in order, but only a
// connection-level failure moves to the next candidate — it
// returns immediately, so dead candidates never stall the
// reply — while a daemon that answered (error status, invalid
// audio) or a timeout ends the attempt at once, so one reply
// is never generated twice and the shared deadline is never
// spent twice. A disabled route or a language the daemon is
// not configured to serve reports its own code instead of
// pretending a connection was attempted; the caller then
// falls through to the insurance queue / device voice.
async function synthesizeViaSocket(
  args: SynthArgs,
  deadline: number,
): Promise<SynthResult> {
  if (!daemonLangs().includes(args.lang)) {
    return { ok: false, detail: "socket-lang-unsupported" };
  }
  const candidates = socketCandidates();
  if (!candidates) return { ok: false, detail: "socket-disabled" };
  for (const candidate of candidates) {
    if (deadline - Date.now() <= 0) {
      return { ok: false, detail: "socket-timeout" };
    }
    const result = await attemptSpeech(candidate, args, deadline);
    if (result.ok || !result.unreachable) return result;
  }
  return { ok: false, detail: "socket-unreachable", unreachable: true };
}

// Warmup: the daemon answering /health means synthesis will
// arrive. Each candidate gets a short cap inside one overall
// health budget, so a hanging candidate cannot eat the whole
// warmup. Failure is silent — synthesis itself reports the
// stage code later, and a stopped daemon is the VM-side
// supervisor's job to restart, not something warmup can do.
async function socketHealthOk(): Promise<boolean> {
  const candidates = socketCandidates();
  if (!candidates) return false;
  const deadline = Date.now() + TTS_HEALTH_TIMEOUT_MS;
  for (const candidate of candidates) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(1_000, remaining),
    );
    try {
      // `unix` intersection as in attemptSpeech (see there)
      const init: RequestInit & { unix: string } = {
        signal: controller.signal,
        unix: candidate,
      };
      const response = await fetch(TTS_SOCKET_HEALTH_URL, init);
      await response.body?.cancel().catch(() => undefined);
      if (response.ok) return true;
    } catch {
      // missing/refused socket: try the next candidate
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

export const handlers = definePrivilegedHandlers(contracts, {
  async synthesizeHomeVoice(args) {
    const deadline = Date.now() + TTS_TIMEOUT_MS;
    const socket = await synthesizeViaSocket(args, deadline);
    if (socket.ok) {
      return {
        ok: true,
        reason: "ok" as const,
        detail: null,
        contentType: socket.contentType,
        audioBase64: Buffer.from(socket.bytes).toString("base64"),
        cacheStatus: socket.cacheStatus,
      };
    }
    // Report the stage code so the next real-device failure
    // can be split into "daemon not reachable / route not
    // usable" vs "answered but produced nothing usable"
    // without guessing. The caller falls through to the
    // insurance queue, then the device voice.
    const detail = socket.detail;
    return {
      ok: false,
      reason:
        detail === "socket-timeout"
          ? ("timeout" as const)
          : detail === "socket-unreachable" ||
              detail === "socket-disabled" ||
              detail === "socket-lang-unsupported"
            ? ("unavailable" as const)
            : ("failed" as const),
      detail,
      contentType: null,
      audioBase64: null,
      cacheStatus: null,
    };
  },

  // Optional cold-start overlap: started while inference is
  // still deciding the reply, so a stopped daemon's health is
  // probed in parallel instead of serially after the reply.
  // Socket /health only; failure is silent.
  async warmupHomeVoice() {
    return { ok: await socketHealthOk() };
  },
});
