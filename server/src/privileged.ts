// Privileged host-side work for this space: the optional VM-side
// TTS the user prepared themselves. This is the main voice
// route: at reply-save time it generates the whole reply in
// one call, first over a Unix socket to a resident daemon the
// user runs on the VM — the socket request itself is the
// daemon's instant detection (accept = claim, audio returned
// on the same socket = complete), so no agent spawn and no
// polling hook sit between the reply and its audio. That
// ordering is deliberate: measured, the agent round trip (a
// hook waking an agent to claim -> generate -> complete) was
// the main wait, while one warm daemon generation is about a
// second. Only when every leg here fails does the reply fall
// back to the authenticated insurance queue in actions.ts
// (supervisor/agent claim -> generate -> complete/fail), and
// with no worker configured, to the device voice. Scripts
// have no official route to call space actions directly, so
// the queue stays authenticated and no unauthenticated
// claim/write-back route is created. This file is the only
// place that touches the host (env, files, subprocess, Unix
// socket / localhost HTTP); actions import only the
// generated contract descriptors (@space/privileged) and
// reach this code through ctx.executePrivileged, after their
// own owner check. Shared copies cannot run privileged
// handlers, and non-owners never get here (talkToCharacter
// rejects them first).
//
// Why privileged + direct instead of the background agent:
// the measured bottleneck for a chat reply was the agent
// round trip (spawn, judgement, tool calls, callbacks — tens
// of seconds), while one warm TTS generation measured ~1.8s,
// so plain chat goes inference -> this one TTS call -> one
// save, with no agent in between. Warmup (socket /health,
// then HTTP /health, then the wrapper's --warmup) starts at
// send time whenever the voice is on, overlapping inference
// / agent work so a daemon cold start is not serialised
// after the reply; generation itself is server-side, so it
// completes even if the page is closed meanwhile.
//
// The TTS contract is deliberately generic — no product, model,
// or person is named anywhere in this file or the README. Three
// routes reach the user's TTS, in this order:
//
// 1. Unix socket (main route): HTTP over a Unix socket to a
//    resident daemon the user runs on the VM, which accepts
//    the request at once and forwards only
//    POST /v1/audio/speech and GET /health to their resident
//    local TTS service (the proxy is the user's own VM-side
//    setup; it is not bundled with this space). Candidate
//    socket paths, in order: $HOME_TTS_SOCKET ("off"/"none"
//    disables this route), home-tts.sock beside this module
//    (the bundle), home-tts.sock at the space root (two levels
//    up from this module), and /tmp/home-tts.sock. No real user
//    name or absolute home path is hardcoded — only paths
//    relative to this module and /tmp. Warmup is a GET /health
//    over the socket. The voice name, reading instructions, and
//    model (all optional) come from the gitignored real config
//    (server/src/config.ts, templated by config.sample.ts) or
//    $HOME_TTS_VOICE / $HOME_TTS_INSTRUCTIONS /
//    $HOME_TTS_MODEL. Which reply languages the resident
//    service serves is also config (TTS_HTTP_LANGS), so a
//    service that only speaks one language leaves other
//    languages to the wrapper route below.
//
// 2. HTTP (fallback, explicit configuration only): POST to a
//    resident local TTS service's OpenAI-compatible speech
//    endpoint, but only when $HOME_TTS_URL is set ("off"/"none"
//    or unset disables this route; there is no default URL).
//    Warmup is a GET /health on the same service.
//
// 3. Wrapper command (fallback): $HOME_TTS_CMD, else the
//    generic wrapper ~/workspace/scripts/home-tts.sh when it
//    exists, called as
//      $HOME_TTS_CMD --lang ja|en --text "…" --out /tmp/voice.wav \
//        --cache-class pinned|transient
//      $HOME_TTS_CMD --warmup        (optional; start/health only)
//
// Voice cache, two classes (owned by the VM-side wrapper /
// daemon, decided by the caller from the reply's route — a
// fixed/deterministic phrase is "pinned", an ordinary reply
// is "transient"; never guessed from the text here): pinned
// is unlimited and never evicted, transient is bounded
// (newest 200 by default in the bundled wrapper). The socket
// leg sends cache_class in the JSON body and reads the
// outcome from the x-home-voice-cache response header; the
// wrapper leg passes --cache-class and reads the wrapper's
// one stdout line "home-voice-cache: <status>"; the direct
// HTTP leg bypasses the wrapper cache entirely (status
// "bypass", unless the service itself returns the header).
// The status rides back in the contract response so the
// timings readout can tell a pinned hit from a generation.
// An old wrapper that rejects --cache-class (exit 2) is
// retried once without the flag (status bypass), and an old
// daemon that returns no header leaves the status null
// (class known, hit/miss unmeasured — never guessed).
//    The wrapper can also start a stopped resident service,
//    which neither route above can, so warmup falls through to
//    it when /health does not answer.
//
// Why this order, from real-device measurements: the socket
// daemon accepts instantly with no file search and no agent
// round trip. The wrapper route depends on locating a file
// from inside the privileged
// worker, whose HOME, working directory, and module location
// turned out not to point under the user's home at all —
// candidate search after candidate search still reported
// "no-command" on the real device while the same wrapper
// worked from a shell, and the worker's filesystem may not
// even see the workspace. Plain HTTP turned out not to arrive
// either: the privileged worker's fetch goes through the
// platform's egress proxy, so 127.0.0.1 there is not guaranteed
// to be this VM's loopback, and the request can raise a
// network permission card. A Unix-socket fetch is passed
// through to the VM as-is (no network permission needed) and
// depends on no HOME/cwd/file search — only on the socket file
// the user's proxy listens on — so it is the route that
// reliably arrives, and it goes first. HTTP stays only as an
// explicitly configured fallback: with no $HOME_TTS_URL set it
// is never attempted, so it cannot raise a permission card on
// setups that never asked for it. The wrapper stays as the
// fallback for cold starts and for setups with no resident
// service; its search is kept as wide as before (env /
// homedir() / passwd homes — including every passwd entry's
// home, in case HOME points at a different user's home — plus
// walking up from this module and the cwd), and the child
// process gets HOME pinned to the home the wrapper was found
// under, since the wrapper resolves its own files relative to
// $HOME.
//
// With no route usable, the handler reports why with short
// stage codes (socket-unreachable / socket-error /
// socket-timeout / socket-invalid-audio for the socket leg,
// http-unreachable / http-error / http-timeout /
// http-invalid-audio for the HTTP leg, no-command /
// not-accessible / spawn-error / exit-nonzero / no-output /
// invalid-audio / timeout for the wrapper leg, joined with "+"
// when several legs failed) and the client reads the reply
// with the device voice instead. Codes never carry reply text,
// paths, or command output. The reply text travels in the JSON
// body or as one argv element (never interpolated into a shell
// string, never logged), the wrapper's output goes to a fresh
// temp directory that is always removed afterwards, and audio
// from any route is accepted only if it is real audio (magic
// bytes) of a supported kind within the size cap, inside one
// shared deadline.

import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  definePrivilegedContracts,
  definePrivilegedHandlers,
  z,
} from "@hatch/space-sdk";
import {
  TTS_HTTP_LANGS,
  TTS_INSTRUCTIONS,
  TTS_MODEL,
  TTS_VOICE,
} from "./config";

const TTS_TIMEOUT_MS = 90_000;
// Cap for one resident-service synthesis attempt (socket or
// HTTP), inside the shared overall deadline above.
const TTS_HTTP_TIMEOUT_MS = 60_000;
const TTS_HEALTH_TIMEOUT_MS = 3_000;
const TTS_MAX_AUDIO_BYTES = 12 * 1024 * 1024;
// Unix socket route: the proxy the user runs on the VM speaks
// plain HTTP over the socket, so the request URL is a fixed
// localhost placeholder — the socket path decides where it
// actually goes, and no network permission is involved.
const TTS_SOCKET_NAME = "home-tts.sock";
const TTS_SOCKET_SPEECH_URL = "http://localhost/v1/audio/speech";
const TTS_SOCKET_HEALTH_URL = "http://localhost/health";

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
      // unavailable: no TTS reachable; failed: ran but produced
      // nothing usable; timeout: killed at the deadline
      reason: z.enum(["ok", "unavailable", "failed", "timeout"]),
      // stage code(s) for the diagnostic readout when ok=false:
      // the socket, HTTP, and wrapper legs joined with "+" when
      // several failed (never reply text, paths, or output)
      detail: z.string().max(80).nullable(),
      contentType: z
        .enum(["audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4"])
        .nullable(),
      audioBase64: z.string().max(17_000_000).nullable(),
      // which cache class served the audio and whether it
      // hit, for the timings readout (a pinned hit must not
      // read as a fast generation). bypass = no cache on
      // this leg (direct HTTP, cache disabled, old wrapper).
      // null = unmeasured (old daemon without the header, or
      // generation failed) — never guessed from duration.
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
  // unreachable: the attempt never reached a service (missing /
  // refused socket, connection refused) — the socket leg uses
  // this to move on to the next candidate path; a service that
  // answered, even with an error, is never retried elsewhere,
  // so one reply can never be generated twice.
  | { ok: false; detail: string; unreachable?: boolean };

// Detect the real audio kind from magic bytes; neither the file
// name the wrapper chose (.wav in our request) nor the HTTP
// content-type header is ever trusted.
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

// ---- Resident-service routes (Unix socket, then HTTP) --------

// Env wins over the real config; an env var set to empty omits
// the field entirely (the service's own default then applies).
function pickSetting(envValue: string | undefined, configValue: string): string {
  return (envValue !== undefined ? envValue : configValue).trim();
}

// JSON body shared by both resident-service routes: the reply
// text, wav output, and the optional model / voice / reading
// instructions from the real config or $HOME_TTS_*.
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
    // reply, bounded cache); a plain TTS service ignores the
    // extra fields. lang was previously not sent at all, so
    // the daemon always defaulted to ja.
    lang: args.lang,
    cache_class: args.cacheClass ?? "transient",
  };
  if (model) body.model = model;
  if (voice) body.voice = voice;
  if (instructions) body.instructions = instructions;
  return body;
}

// Candidate Unix socket paths for the user's TTS proxy, in
// contract order; null when $HOME_TTS_SOCKET disables the
// route. Only paths relative to this module (the bundle sits
// in server/dist/, so two levels up is the space root) and
// /tmp are probed — no real user name or home path is
// hardcoded, and existence is not pre-checked with the
// filesystem: connecting is the check, and a missing or
// refused socket fails immediately, so dead candidates cost
// no waiting.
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

// One synthesis attempt against the resident service, over the
// Unix socket (unixPath set) or plain HTTP (unixPath null).
// `prefix` names the leg in the diagnostic codes. A failure
// that never reached a service is marked unreachable; anything
// the service actually answered is final for this leg.
async function attemptSpeech(
  url: string,
  unixPath: string | null,
  prefix: "socket" | "http",
  args: SynthArgs,
  deadline: number,
): Promise<SynthResult> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { ok: false, detail: `${prefix}-timeout` };

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      controller.abort();
    },
    Math.min(TTS_HTTP_TIMEOUT_MS, remaining),
  );
  try {
    // Bun's fetch takes a `unix` option to speak HTTP over a
    // Unix socket; the platform passes such fetches through to
    // the VM without a network permission card, unlike plain
    // HTTP (see the header comment). bun-types declares `unix`
    // on BunFetchRequestInit while this fetch signature takes
    // plain RequestInit, hence the minimal intersection type.
    const init: RequestInit & { unix?: string } = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(speechBody(args)),
      signal: controller.signal,
    };
    if (unixPath) init.unix = unixPath;
    const response = await fetch(url, init);
    if (!response.ok) {
      // Drain/cancel without reading: an error body could echo
      // the request, and it must never reach logs or the UI.
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, detail: `${prefix}-error` };
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > TTS_MAX_AUDIO_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, detail: `${prefix}-invalid-audio` };
    }
    // Stream with the size cap enforced while reading, so an
    // unbounded body cannot exhaust memory before validation.
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, detail: `${prefix}-invalid-audio` };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > TTS_MAX_AUDIO_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, detail: `${prefix}-invalid-audio` };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    // Cache outcome: the daemon reports it in a header. The
    // direct HTTP leg has no wrapper cache, so without a
    // header it is bypass; the socket leg without a header
    // (old daemon) stays null = unmeasured, never guessed.
    const cacheStatus =
      parseCacheStatus(response.headers.get("x-home-voice-cache")) ??
      (prefix === "http" ? ("bypass" as const) : null);
    return acceptAudio(bytes, `${prefix}-invalid-audio`, cacheStatus);
  } catch {
    // Missing/refused socket, connection refused, DNS, reset:
    // the resident service is not there. Only our own deadline
    // is a timeout.
    return timedOut
      ? { ok: false, detail: `${prefix}-timeout` }
      : { ok: false, detail: `${prefix}-unreachable`, unreachable: true };
  } finally {
    clearTimeout(timer);
  }
}

// Unix socket route (the main route). Null = this route does
// not apply (disabled, or the resident service is not
// configured for this reply language); the routes below then
// decide and no code is reported for a leg never attempted.
// Candidates are tried in order, but only a connection-level
// failure moves to the next candidate — it returns immediately,
// so dead candidates never stall the reply — while a service
// that answered (error status, invalid audio) or a timeout
// ends the leg at once, so one reply is never generated twice
// and the shared deadline is never spent twice.
async function synthesizeViaSocket(
  args: SynthArgs,
  deadline: number,
): Promise<SynthResult | null> {
  if (!TTS_HTTP_LANGS.includes(args.lang)) return null;
  const candidates = socketCandidates();
  if (!candidates) return null;
  for (const candidate of candidates) {
    if (deadline - Date.now() <= 0) {
      return { ok: false, detail: "socket-timeout" };
    }
    const result = await attemptSpeech(
      TTS_SOCKET_SPEECH_URL,
      candidate,
      "socket",
      args,
      deadline,
    );
    if (result.ok || !result.unreachable) return result;
  }
  return { ok: false, detail: "socket-unreachable", unreachable: true };
}

// The HTTP speech endpoint: only an explicitly configured
// $HOME_TTS_URL ("off"/"none" or unset disables this route).
// There is deliberately no default URL: the worker's plain
// fetch goes through the platform egress proxy, where a
// loopback default is not guaranteed to reach this VM and can
// raise a network permission card, so HTTP is attempted only
// when the user asked for it by configuring the URL. Only
// http(s) URLs are accepted; anything else is a config error
// reported as http-error rather than silently ignored.
function ttsHttpUrl(): { url: URL } | { url: null; detail: string | null } {
  const fromEnv = process.env.HOME_TTS_URL?.trim();
  if (!fromEnv || fromEnv === "off" || fromEnv === "none") {
    return { url: null, detail: null };
  }
  try {
    const url = new URL(fromEnv);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { url: null, detail: "http-error" };
    }
    return { url };
  } catch {
    return { url: null, detail: "http-error" };
  }
}

async function synthesizeViaHttp(
  args: SynthArgs,
  deadline: number,
): Promise<SynthResult | null> {
  if (!TTS_HTTP_LANGS.includes(args.lang)) return null;
  const resolved = ttsHttpUrl();
  if (!resolved.url) {
    return resolved.detail ? { ok: false, detail: resolved.detail } : null;
  }
  return attemptSpeech(resolved.url.toString(), null, "http", args, deadline);
}

// Warmup for the socket route: the proxy answering /health
// means synthesis will arrive; anything else falls through to
// the HTTP health check and then the wrapper, which can start
// the service. Each candidate gets a short cap inside one
// overall health budget, so a hanging candidate cannot eat
// the whole warmup.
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
      const init: RequestInit & { unix?: string } = {
        signal: controller.signal,
      };
      init.unix = candidate;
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

// Warmup for the HTTP route (explicit configuration only, as
// in ttsHttpUrl): the resident service answering /health means
// synthesis will arrive.
async function httpHealthOk(): Promise<boolean> {
  const resolved = ttsHttpUrl();
  if (!resolved.url) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TTS_HEALTH_TIMEOUT_MS);
  try {
    const health = new URL("/health", resolved.url);
    const response = await fetch(health, { signal: controller.signal });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Wrapper route (fallback) ----------------------------------

type TtsCommand = { argv: string[]; home: string };
type TtsResolution =
  | { command: TtsCommand }
  | { command: null; detail: "no-command" | "not-accessible" };

// Candidate wrapper paths, in contract order. The documented
// location is ~/workspace/scripts/home-tts.sh, but "~" is the
// fragile part (see the header comment): the worker's HOME may
// be unset or point at the worker uid's passwd home instead of
// the user's. So besides the env / homedir() / passwd homes —
// every passwd entry's home is probed too, in case HOME points
// at a different user's home than the one holding the wrapper —
// the wrapper is searched for by walking up from this module's
// own directory and from the working directory: the space lives
// at <home>/workspace/ts-spaces/<slug>/server/dist/, so an
// ancestor is <home>/workspace, whose scripts/home-tts.sh is
// the wrapper (and <home> itself is an ancestor too, for the
// workspace/scripts/ shape). Only that one documented file
// name is ever probed; nothing else on the filesystem is
// searched, and no real user name or path is hardcoded.
async function wrapperCandidates(): Promise<string[]> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (path: string) => {
    if (!seen.has(path)) {
      seen.add(path);
      candidates.push(path);
    }
  };
  const homes = [
    process.env.HOME?.trim(),
    homedir(),
    (() => {
      try {
        return userInfo().homedir;
      } catch {
        return undefined;
      }
    })(),
  ];
  for (const home of homes) {
    if (home) add(join(home, "workspace", "scripts", "home-tts.sh"));
  }
  try {
    const passwd = await readFile("/etc/passwd", "utf8");
    for (const line of passwd.split("\n").slice(0, 200)) {
      const home = line.split(":")[5]?.trim();
      if (home?.startsWith("/")) {
        add(join(home, "workspace", "scripts", "home-tts.sh"));
      }
    }
  } catch {
    // no readable passwd file: the other candidates still apply
  }
  const starts: string[] = [];
  try {
    starts.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // module URL not a file path: the cwd walk below still applies
  }
  starts.push(process.cwd());
  for (const start of starts) {
    let dir = start;
    for (;;) {
      add(join(dir, "scripts", "home-tts.sh"));
      add(join(dir, "workspace", "scripts", "home-tts.sh"));
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return candidates;
}

// The home a found wrapper belongs to: <home>/workspace/scripts/
// home-tts.sh → <home>. Anything else keeps the worker's home.
function homeForWrapper(wrapper: string): string {
  const scriptsDir = dirname(wrapper);
  const workspaceDir = dirname(scriptsDir);
  if (
    scriptsDir.endsWith(join("workspace", "scripts")) &&
    dirname(workspaceDir) !== workspaceDir
  ) {
    return dirname(workspaceDir);
  }
  return process.env.HOME?.trim() || homedir();
}

// Resolve the configured TTS command, in contract order:
// $HOME_TTS_CMD first, then the documented wrapper location
// (searched as described above). A candidate that exists but
// cannot be accessed (permissions) is reported separately from
// "no wrapper anywhere", so the diagnostic readout can tell a
// resolution miss from a permission wall.
async function resolveTtsCommand(): Promise<TtsResolution> {
  const fromEnv = process.env.HOME_TTS_CMD?.trim();
  if (fromEnv) {
    // A plain command (path, optionally with fixed arguments).
    // Split on whitespace only — never through a shell — so the
    // reply text can never become shell syntax.
    return {
      command: {
        argv: fromEnv.split(/\s+/).filter(Boolean),
        home: process.env.HOME?.trim() || homedir(),
      },
    };
  }
  let sawInaccessible = false;
  for (const wrapper of await wrapperCandidates()) {
    try {
      await access(wrapper, constants.F_OK);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "EACCES" || code === "EPERM") sawInaccessible = true;
      continue;
    }
    const home = homeForWrapper(wrapper);
    try {
      await access(wrapper, constants.X_OK);
      return { command: { argv: [wrapper], home } };
    } catch {
      // Present but not executable: run it with sh explicitly
      // (still an argv array, still no shell string).
      return { command: { argv: ["sh", wrapper], home } };
    }
  }
  return {
    command: null,
    detail: sawInaccessible ? "not-accessible" : "no-command",
  };
}

// Run one argv array to completion with a hard deadline.
// stderr is discarded and stdout is captured only to read the
// wrapper's one "home-voice-cache: <status>" line (capped;
// never logged — the reply text must not end up in logs).
// Kills the child on timeout.
function runArgv(
  argv: string[],
  timeoutMs: number,
  home: string,
): Promise<{
  status: "ok" | "failed" | "timeout" | "spawn-error";
  exitCode: number | null;
  cacheStatus: CacheStatus | null;
}> {
  return new Promise((resolve) => {
    const [command, ...rest] = argv;
    if (!command) {
      resolve({ status: "spawn-error", exitCode: null, cacheStatus: null });
      return;
    }
    let settled = false;
    let stdout = "";
    const finish = (
      status: "ok" | "failed" | "timeout" | "spawn-error",
      exitCode: number | null = null,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let cacheStatus: CacheStatus | null = null;
      for (const line of stdout.split("\n")) {
        const match = line.trim().match(/^home-voice-cache:\s*(\S+)$/);
        if (match) cacheStatus = parseCacheStatus(match[1]);
      }
      resolve({ status, exitCode, cacheStatus });
    };
    let child: ReturnType<typeof spawn>;
    try {
      // The privileged worker's environment is not the user's
      // shell: HOME may be unset or point at the worker uid's
      // passwd home and PATH may be minimal, so the wrapper's
      // $HOME-relative lookups fail while the same wrapper works
      // from a shell. Pin HOME to the home the wrapper was
      // resolved under (derived from its path, never homedir())
      // and give PATH the standard locations plus ~/.local/bin,
      // so the wrapper sees the environment it was written for.
      const pathDirs = [
        join(home, ".local", "bin"),
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        ...(process.env.PATH?.split(":").filter(Boolean) ?? []),
      ];
      child = spawn(command, rest, {
        stdio: ["ignore", "pipe", "ignore"],
        shell: false,
        env: {
          ...process.env,
          HOME: home,
          PATH: [...new Set(pathDirs)].join(":"),
        },
      });
    } catch {
      resolve({ status: "spawn-error", exitCode: null, cacheStatus: null });
      return;
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 4096) stdout += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3_000).unref?.();
      finish("timeout");
    }, timeoutMs);
    child.on("error", () => finish("spawn-error"));
    child.on("close", (code) =>
      finish(code === 0 ? "ok" : "failed", code),
    );
  });
}

async function synthesizeViaWrapper(
  args: SynthArgs,
  deadline: number,
): Promise<SynthResult> {
  const resolved = await resolveTtsCommand();
  if (!resolved.command) return { ok: false, detail: resolved.detail };
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { ok: false, detail: "timeout" };
  const command = resolved.command;
  // Fresh private temp directory per call; removed in finally
  // whatever happens, so generated audio never accumulates on
  // the VM or leaks into git.
  const dir = await mkdtemp(join(tmpdir(), "home-tts-"));
  try {
    const out = join(dir, "voice.wav");
    const baseArgv = [
      ...command.argv,
      "--lang",
      args.lang,
      "--text",
      args.text,
      "--out",
      out,
    ];
    let run = await runArgv(
      [...baseArgv, "--cache-class", args.cacheClass ?? "transient"],
      remaining,
      command.home,
    );
    if (run.status === "failed" && run.exitCode === 2 && !run.cacheStatus) {
      // A wrapper from before the two-class cache rejects
      // --cache-class as an unknown argument (exit 2). Retry
      // once without it so synthesis keeps working until the
      // wrapper is updated; the outcome is bypass (its single
      // bounded cache, class unmeasured).
      const retryRemaining = deadline - Date.now();
      if (retryRemaining > 0) {
        run = await runArgv(baseArgv, retryRemaining, command.home);
        if (run.status === "ok" && !run.cacheStatus)
          run = { ...run, cacheStatus: "bypass" };
      }
    }
    if (run.status !== "ok") {
      return {
        ok: false,
        detail:
          run.status === "timeout"
            ? "timeout"
            : run.status === "spawn-error"
              ? "spawn-error"
              : "exit-nonzero",
      };
    }
    const info = await stat(out).catch(() => null);
    if (!info || info.size < 100 || info.size > TTS_MAX_AUDIO_BYTES) {
      return { ok: false, detail: "no-output" };
    }
    const bytes = new Uint8Array(await readFile(out));
    return acceptAudio(bytes, "invalid-audio", run.cacheStatus);
  } catch {
    return { ok: false, detail: "error" };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export const handlers = definePrivilegedHandlers(contracts, {
  async synthesizeHomeVoice(args) {
    // One shared deadline across all legs, so a slow leg cannot
    // push the fallbacks past the overall cap. Order: Unix
    // socket (main), explicitly configured HTTP, wrapper.
    const deadline = Date.now() + TTS_TIMEOUT_MS;
    const socket = await synthesizeViaSocket(args, deadline);
    if (socket?.ok) {
      return {
        ok: true,
        reason: "ok" as const,
        detail: null,
        contentType: socket.contentType,
        audioBase64: Buffer.from(socket.bytes).toString("base64"),
        cacheStatus: socket.cacheStatus,
      };
    }
    const http = await synthesizeViaHttp(args, deadline);
    if (http?.ok) {
      return {
        ok: true,
        reason: "ok" as const,
        detail: null,
        contentType: http.contentType,
        audioBase64: Buffer.from(http.bytes).toString("base64"),
        cacheStatus: http.cacheStatus,
      };
    }
    const wrapper = await synthesizeViaWrapper(args, deadline);
    if (wrapper.ok) {
      return {
        ok: true,
        reason: "ok" as const,
        detail: null,
        contentType: wrapper.contentType,
        audioBase64: Buffer.from(wrapper.bytes).toString("base64"),
        cacheStatus: wrapper.cacheStatus,
      };
    }
    // Every attempted leg failed: report their stage codes so
    // the next real-device failure can be split into "service
    // not reachable" vs "wrapper not found / not accessible" vs
    // "ran but produced nothing usable" without guessing.
    const details = [socket?.detail, http?.detail, wrapper.detail].filter(
      (detail): detail is string => Boolean(detail),
    );
    const timedOut = details.some((detail) => detail.includes("timeout"));
    const unavailable = details.every(
      (detail) =>
        detail === "socket-unreachable" ||
        detail === "http-unreachable" ||
        detail === "no-command" ||
        detail === "not-accessible",
    );
    return {
      ok: false,
      reason: timedOut
        ? ("timeout" as const)
        : unavailable
          ? ("unavailable" as const)
          : ("failed" as const),
      detail: details.join("+") || "error",
      contentType: null,
      audioBase64: null,
      cacheStatus: null,
    };
  },

  // Optional cold-start overlap: started while inference is still
  // deciding the reply, so a stopped resident TTS server comes up
  // in parallel instead of serially after the reply. Warmup is
  // the socket route's /health check, then the HTTP route's
  // (explicit configuration only); when neither answers, the
  // wrapper's --warmup runs instead, since starting the service
  // is the one thing only the wrapper can do. Failure is silent
  // — synthesis itself reports the stage codes later.
  async warmupHomeVoice() {
    if (await socketHealthOk()) return { ok: true };
    if (await httpHealthOk()) return { ok: true };
    const resolved = await resolveTtsCommand();
    if (!resolved.command) return { ok: false };
    const command = resolved.command;
    const run = await runArgv(
      [...command.argv, "--warmup"],
      TTS_TIMEOUT_MS,
      command.home,
    );
    return { ok: run.status === "ok" };
  },
});
