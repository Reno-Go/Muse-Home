import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  ChevronDown,
  History,
  Lightbulb,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Waves,
  X,
} from "lucide-react";
import {
  Hero,
  type HeroHandle,
  type HeroWeather,
  type WeatherState,
} from "./Hero";
import { PHASE_LABEL, dominantPhase, pickLine } from "./scene";
import {
  INTERACTION_LINES,
  TALK_FAILURE_LINE,
  VOICE_ON_LINE,
} from "./lines";
import {
  beginVoiceSession,
  isCurrentVoiceSession,
  playAudioChunk,
  preloadAudioChunk,
  primeDeviceVoice,
  primeVoiceAudio,
  readVoicePreference,
  saveVoicePreference,
  speakAloud,
  stopSpeaking,
  stopVoicePlayback,
} from "./voice";
import { LANG, UI, formatMonthDay, formatNowLabel, formatTime } from "./i18n";
import { api } from "./api";
import type { RoomLightCircuit, RoomLights } from "./room3d";
import { CHARACTER_NAME, USER_NAME } from "./config";
import {
  computeKeyboardGeometry,
  resolveLiftPx,
  scrollDrift,
  type LiftSource,
  type ScrollOffsets,
} from "./keyboard";
import {
  KEYBOARD_DIAG,
  KEYBOARD_DIAG_STORAGE_KEY,
  diagEvent,
  diagNoteFull0,
  diagNotePeak,
  diagNoteReset,
  diagObserve,
  diagResetJitter,
  diagUpdate,
  formatKeyboardDiag,
} from "./keyboardDiag";
import {
  diagExperimentBGate,
  diagExperimentOn,
  diagNoteAgentSeen,
  diagNoteAgentStart,
  diagNoteAlive,
  diagNoteDiagTextUpdate,
  diagNoteEvent,
  diagNoteFetch,
  diagNoteLocalRefetch,
  diagNoteLightApproval,
  diagNoteLightFinish,
  diagNoteLightJobStart,
  diagNoteLightLastResult,
  diagNoteLightOpStart,
  diagNoteRender,
  diagNoteTalkAgentSnapshot,
  diagNoteTaskAgentSnapshot,
  diagSetExperiment,
  formatReloadDiag,
} from "./reloadDiag";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import wavesUrl from "./assets/waves.mp3";

const FIELDS = actionFields<typeof Actions>();

// Round-trip timings for the latest talk reply, as returned by
// getTalkReply / getPendingTalk / markTalkVoiceStarted, split
// per route so a slow reply can be attributed to the part
// that was actually slow on that route: inference direct
// (inference → TTS → save → playback), chat light fast
// (job start → reply save, HomeKit job completing after the
// reply), chat light choice (choice shown → pick wait →
// pick → save, the wait never read as processing),
// background agent (spawn → agent → TTS → save → playback),
// and button light on/off (tap → room flip + real-light
// job start → fixed-line save, the same spans as chat
// light fast; "send" there is the tap).
// Voice spans (privileged TTS daemon route, worker wait 0;
// insurance queue claim/write-back; device-voice fallback
// failure code) ride on every route alike. Unmeasured spans
// are null and shown as "—", never estimated; a still-running
// real-light job shows as running, never as finished.
interface TalkTimings {
  route:
    | "inference"
    | "chat-light-fast"
    | "chat-light-choice"
    | "agent"
    | "button-light-on"
    | "button-light-off"
    | null;
  voiceRequested: boolean;
  sentAt: string;
  spawnedAt: string | null;
  inferenceStartedAt: string | null;
  inferenceDoneAt: string | null;
  inferenceMs: number | null;
  ttsStartedAt: string | null;
  ttsDoneAt: string | null;
  voiceRequestedAt: string | null;
  voiceClaimedAt: string | null;
  voiceCompletedAt: string | null;
  workerWaitMs: number | null;
  workerGenerateMs: number | null;
  replySavedAt: string | null;
  voiceStartedAt: string | null;
  agentMs: number | null;
  ttsMs: number | null;
  sendToSpawnMs: number | null;
  sendToSaveMs: number | null;
  saveToPlaybackMs: number | null;
  voiceReadyToPlaybackMs: number | null;
  sendToPlaybackMs: number | null;
  totalMs: number | null;
  sendToChoiceMs: number | null;
  choiceWaitMs: number | null;
  choiceToSaveMs: number | null;
  sendToLightJobMs: number | null;
  lightJobMs: number | null;
  lightJobPending: boolean;
  lightJobOk: boolean | null;
  voiceFailReason: string | null;
  // two-class voice cache (pinned = fixed phrase, unlimited;
  // transient = ordinary reply, bounded) and its reported
  // outcome; status null = unmeasured, never inferred
  voiceCacheClass: "pinned" | "transient" | null;
  voiceCacheStatus:
    | "pinned-hit"
    | "pinned-miss"
    | "transient-hit"
    | "transient-miss"
    | "bypass"
    | null;
  // which voice path produced the audio, judged server-side
  // from the stored stamps (daemon = privileged TTS at reply
  // save and never enqueued, insurance = enqueued → claimed
  // → written back, device-fallback = generation failed;
  // the settled stamp alone is not insurance evidence — see
  // voicePathForRow in server/src/actions.ts), so a
  // succeeding path stays traceable in the readout
  voicePath:
    | "none"
    | "daemon"
    | "insurance"
    | "device-fallback"
    | "pending"
    | "unmeasured";
}

function formatTalkTimings(
  timings: TalkTimings | null,
  clientTotalMs: number | null,
): string {
  const sec = (ms: number | null) =>
    ms === null ? "—" : `${(ms / 1000).toFixed(1)}s`;
  if (!timings && clientTotalMs === null)
    return `${UI.talkTimingTitle}: ${UI.talkTimingNone}`;
  if (!timings)
    return `${UI.talkTimingTitle}: ${UI.talkTimingClientTotal} ${sec(clientTotalMs)}`;
  const routeLabel =
    timings.route === "inference"
      ? UI.talkTimingRouteInference
      : timings.route === "chat-light-fast"
        ? UI.talkTimingRouteFast
        : timings.route === "chat-light-choice"
          ? UI.talkTimingRouteChoice
          : timings.route === "agent"
            ? UI.talkTimingRouteAgent
            : timings.route === "button-light-on"
              ? UI.talkTimingRouteButtonOn
              : timings.route === "button-light-off"
                ? UI.talkTimingRouteButtonOff
                : UI.talkTimingRouteUnknown;
  const parts: string[] = [];
  // Route-specific head spans: only the spans this route
  // actually has, so a fast-route reply is not a row of "—"
  // for inference/agent it never ran (and vice versa).
  if (timings.route === "chat-light-choice") {
    parts.push(
      `${UI.talkTimingChoiceShown} ${sec(timings.sendToChoiceMs)}`,
      `${UI.talkTimingChoiceWait} ${sec(timings.choiceWaitMs)}`,
      `${UI.talkTimingChoiceToSave} ${sec(timings.choiceToSaveMs)}`,
    );
  }
  if (
    timings.route === "chat-light-fast" ||
    timings.route === "chat-light-choice" ||
    timings.route === "button-light-on" ||
    timings.route === "button-light-off"
  ) {
    // real-light job: start span, then its own span once it
    // lands — "running" (span still null) until then, and a
    // failed job says so instead of looking merely slow
    if (timings.sendToLightJobMs !== null || timings.lightJobPending) {
      parts.push(
        `${UI.talkTimingLightJobStart} ${sec(timings.sendToLightJobMs)}`,
        timings.lightJobPending
          ? `${UI.talkTimingLightJob} ${UI.talkTimingLightJobPending}`
          : `${UI.talkTimingLightJob} ${sec(timings.lightJobMs)}${timings.lightJobOk === false ? ` (${UI.talkTimingLightJobFailed})` : ""}`,
      );
    }
  }
  if (timings.route === "inference" || timings.route === null) {
    parts.push(`${UI.talkTimingInference} ${sec(timings.inferenceMs)}`);
  }
  if (timings.route === "agent" || timings.route === null) {
    // an agent reply may still carry the routing inference
    // stamps; show them when measured
    if (timings.inferenceMs !== null)
      parts.push(`${UI.talkTimingInference} ${sec(timings.inferenceMs)}`);
    parts.push(
      `${UI.talkTimingSpawn} ${sec(timings.sendToSpawnMs)}`,
      `${UI.talkTimingAgent} ${sec(timings.agentMs)}`,
    );
  }
  // Voice + save + total, common to every route. With voice
  // off the TTS/worker/playback spans stay "—" (nothing was
  // generated or played) while send→save and the total
  // (send→save then) still measure the round trip.
  // Cache class/outcome right after the TTS span it explains:
  // 定型hit / 通常miss / bypass / 定型・未計測. Shown only
  // when voice was requested; a missing status is unmeasured,
  // not a hit guessed from a short span.
  const cacheLabel = !timings.voiceRequested
    ? null
    : timings.voiceCacheStatus === "bypass"
      ? UI.talkTimingCacheBypass
      : timings.voiceCacheStatus
        ? `${timings.voiceCacheStatus.startsWith("pinned") ? UI.talkTimingCachePinned : UI.talkTimingCacheTransient}${timings.voiceCacheStatus.endsWith("hit") ? UI.talkTimingCacheHit : UI.talkTimingCacheMiss}`
        : timings.voiceCacheClass
          ? `${timings.voiceCacheClass === "pinned" ? UI.talkTimingCachePinned : UI.talkTimingCacheTransient}・${UI.talkTimingCacheUnmeasured}`
          : UI.talkTimingCacheUnmeasured;
  const voicePathLabel =
    timings.voicePath === "daemon"
      ? UI.talkTimingVoiceDaemon
      : timings.voicePath === "insurance"
        ? UI.talkTimingVoiceInsurance
        : timings.voicePath === "device-fallback"
          ? UI.talkTimingVoiceDevice
          : timings.voicePath === "pending"
            ? UI.talkTimingVoicePending
            : timings.voicePath === "none"
              ? UI.talkTimingVoiceNone
              : UI.talkTimingCacheUnmeasured;
  parts.push(
    `${UI.talkTimingVoicePath} ${voicePathLabel}`,
    `${UI.talkTimingTts} ${sec(timings.ttsMs)}`,
    ...(cacheLabel
      ? [`${UI.talkTimingVoiceCache} ${cacheLabel}`]
      : []),
    `${UI.talkTimingWorkerWait} ${sec(timings.workerWaitMs)}`,
    `${UI.talkTimingWorkerGenerate} ${sec(timings.workerGenerateMs)}`,
    `${UI.talkTimingSave} ${sec(timings.sendToSaveMs)}`,
    `${UI.talkTimingPlayback} ${sec(timings.saveToPlaybackMs)}`,
    `${UI.talkTimingVoiceReady} ${sec(timings.voiceReadyToPlaybackMs)}`,
    `${UI.talkTimingTotal} ${sec(timings.totalMs)}`,
  );
  if (clientTotalMs !== null)
    parts.push(`${UI.talkTimingClientTotal} ${sec(clientTotalMs)}`);
  if (timings.voiceFailReason)
    parts.push(`${UI.talkTimingVoiceFail} ${timings.voiceFailReason}`);
  return `${UI.talkTimingTitle}（${routeLabel}）: ${parts.join(" / ")}`;
}

// Light-button (and discovery / sync) job round trip, shown
// on its own line apart from the talk timings: it is not a
// conversation, but it pays the same HomeKit write, so
// start → approval report → command return → result save
// splits agent round trip from the write itself. Spans are
// server-measured; unmeasured ends stay "—".
interface LightJobTimings {
  kind: "discover" | "set" | "sync";
  auto: boolean;
  running: boolean;
  ok: boolean | null;
  startToApprovalMs: number | null;
  approvalToClearMs: number | null;
  startToFinishMs: number | null;
}

function formatLightJobTimings(timings: LightJobTimings | null): string {
  const sec = (ms: number | null) =>
    ms === null ? "—" : `${(ms / 1000).toFixed(1)}s`;
  if (!timings)
    return `${UI.lightJobTimingTitle}: ${UI.talkTimingNone}`;
  const kindLabel =
    timings.kind === "set"
      ? UI.lightJobTimingSet
      : timings.kind === "discover"
        ? UI.lightJobTimingDiscover
        : timings.auto
          ? UI.lightJobTimingAutoSync
          : UI.lightJobTimingSync;
  const parts = [
    `${UI.lightJobTimingApproval} ${sec(timings.startToApprovalMs)}`,
    `${UI.lightJobTimingCommand} ${sec(timings.approvalToClearMs)}`,
    timings.running
      ? `${UI.lightJobTimingFinish} ${UI.lightJobTimingRunning}`
      : `${UI.lightJobTimingFinish} ${sec(timings.startToFinishMs)}${timings.ok === false ? ` (${UI.talkTimingLightJobFailed})` : ""}`,
  ];
  return `${UI.lightJobTimingTitle}（${kindLabel}）: ${parts.join(" / ")}`;
}

// Talk-reply updates split by who saves (the update policy
// in actions.ts — measures 1+2 scope, not a claimed root
// fix for the same-session restart). Foreground saves
// (send, direct inference, chat-light fast/choice, the
// pick, playback-start marking) invalidate this query (and
// the history) from the server, so the page refetches at
// once. Background write-backs (agent reply, approval
// reports, insurance voice) send no invalidation at all;
// the page picks them up by long polling: while the cached
// snapshot says the page is still waiting — reply pending
// (approval report and light-choice wait inside it), or
// reply done with voice still pending — each fetch asks
// the server to hold up to LONG_POLL_WAIT_MS and return on
// the next related change, and the query re-issues about
// LONG_POLL_REISSUE_MS after a still-waiting answer. The
// moment the reply and voice settle (ready/failed/none, or
// failed/none outright) the interval stops — no polling at
// rest, ever. Detection is therefore as fast as the old
// 700ms short poll (the hold returns on the change itself)
// without its steady no-change reads, and no bridge event
// fires at the write-back moment. The first fetch for a
// request never holds (nothing cached yet, so the latest
// state reads at once after a send or a reopen); a fetch
// after a settled snapshot never holds either. Approval
// guidance is unaffected by arrival timing: its grace is
// measured from the server report stamp with a client
// timer (scheduleApprovalWindow), never from when a
// snapshot happened to land. The waiting loops wake on
// each fresh snapshot; fetchTalkReply shares this query
// key, so a loop fetch and the watcher's hold are one
// in-flight request, never two long polls. Nothing
// refetches the whole query client, so partial updates
// stay partial. Generation itself is server-side (daemon
// at reply save, insurance queue via the VM supervisor /
// agent), so closing the page neither pauses nor restarts
// it: reopening reads the latest state fresh
// (getPendingTalk, then this query's first fetch) and
// resumes behind "…" until playback actually starts.
type TalkReplyData = Awaited<ReturnType<typeof api.getTalkReply>>;
// Long-poll hold for write-back pickup (talk / light job /
// task status alike): the server holds a waiting read up
// to this long and returns on the next related change.
const LONG_POLL_WAIT_MS = 15000;
// Gap before re-issuing a long poll that answered still
// waiting: short enough that a change landing in the gap
// is read at once by the next hold's first snapshot.
const LONG_POLL_REISSUE_MS = 100;
// The waiting loops wake on a fresh snapshot, or after this
// long without one they fetch once themselves (joining the
// watcher's in-flight hold on the same query key, so never
// a second long poll). Longer than one hold, so the watcher
// normally delivers first; bounded, so a wedged watcher
// still lets the loops re-check their deadlines.
const TALK_REPLY_WAKE_MS = LONG_POLL_WAIT_MS + 1000;
// A reply voice parked behind "…" (autoplay blocked after a
// reload) reveals its text after this long without a tap, so
// the dots never stop the conversation permanently; the voice
// itself stays parked for a later tap.
const PARKED_REVEAL_MS = 30000;
// The client-side "heard" record (which stops a reload from
// replaying a reply) is written only once playback has
// actually continued this long, or finished — not at the
// first audible instant. A reload landing right at playback
// start therefore still resumes the reply as unheard.
const HEARD_AFTER_MS = 3000;
function talkReplyWaiting(data: TalkReplyData | undefined): boolean {
  return (
    data !== undefined &&
    (data.state === "pending" ||
      (data.state === "done" && data.voice.state === "pending"))
  );
}

// ---------- weather (client-only; coordinates never leave the device) ----------
function kindFromCode(code: number): HeroWeather["kind"] {
  if (code === 0 || code === 1) return "clear";
  if (code === 2 || code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 71 && code <= 77) return "snow";
  if (code === 85 || code === 86) return "snow";
  if (code >= 95) return "thunder";
  return "rain";
}

const CACHE_KEY = "home-weather-cache"; // temp/kind/time only — no location

function readCache(): HeroWeather | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as HeroWeather & { at: number };
    if (Date.now() - c.at > 30 * 60 * 1000) return null;
    return { kind: c.kind, temp: c.temp, max: c.max ?? null, min: c.min ?? null };
  } catch {
    return null;
  }
}

/**
 * One Open-Meteo request for the given coordinates. Coordinates are
 * rounded to 1 decimal (~11 km grid — plenty for weather, and far
 * coarser than the device reported, so no precise location leaves
 * the browser) and sent as latitude/longitude
 * in that order, signs untouched. timezone=auto makes the daily
 * max/min follow the local date at the location instead of UTC.
 * Throws on HTTP errors, a missing/invalid current reading, or the
 * 10 s abort, so the caller can retry once.
 */
async function fetchWeather(latitude: number, longitude: number): Promise<HeroWeather> {
  const params = new URLSearchParams({
    latitude: latitude.toFixed(1),
    longitude: longitude.toFixed(1),
    current: "temperature_2m,weather_code",
    daily: "temperature_2m_max,temperature_2m_min",
    forecast_days: "1",
    timezone: "auto",
  });
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`weather request failed: ${res.status}`);
    const data = (await res.json()) as {
      current?: { temperature_2m: number; weather_code: number };
      daily?: { temperature_2m_max?: number[]; temperature_2m_min?: number[] };
    };
    if (
      !data.current ||
      !Number.isFinite(data.current.temperature_2m) ||
      !Number.isFinite(data.current.weather_code)
    ) {
      throw new Error("no current weather in response");
    }
    const max = data.daily?.temperature_2m_max?.[0];
    const min = data.daily?.temperature_2m_min?.[0];
    return {
      kind: kindFromCode(data.current.weather_code),
      temp: Math.round(data.current.temperature_2m),
      max: typeof max === "number" && Number.isFinite(max) ? Math.round(max) : null,
      min: typeof min === "number" && Number.isFinite(min) ? Math.round(min) : null,
    };
  } finally {
    clearTimeout(abortTimer);
  }
}

function useWeather() {
  const [weather, setWeather] = useState<HeroWeather | null>(() => readCache());
  const [state, setState] = useState<WeatherState>("idle");
  // a load already in flight (position wait or fetch) is never doubled
  const loadingRef = useRef(false);

  const load = useCallback(() => {
    if (loadingRef.current) return;
    if (!("geolocation" in navigator)) {
      setState("unavailable");
      return;
    }
    loadingRef.current = true;
    setState("loading");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { latitude, longitude } = pos.coords;
          if (
            !Number.isFinite(latitude) ||
            !Number.isFinite(longitude) ||
            Math.abs(latitude) > 90 ||
            Math.abs(longitude) > 180
          ) {
            setState("unavailable");
            return;
          }
          let w: HeroWeather;
          try {
            w = await fetchWeather(latitude, longitude);
          } catch {
            // one retry after a short pause (transient network/API hiccup)
            await new Promise((resolve) => setTimeout(resolve, 800));
            w = await fetchWeather(latitude, longitude);
          }
          // unchanged readings keep the same object, so a refresh
          // never re-renders the room for nothing
          setWeather((prev) =>
            prev &&
            prev.kind === w.kind &&
            prev.temp === w.temp &&
            prev.max === w.max &&
            prev.min === w.min
              ? prev
              : w,
          );
          setState("idle");
          try {
            // temp/kind/time only — the coordinates are never stored
            localStorage.setItem(CACHE_KEY, JSON.stringify({ ...w, at: Date.now() }));
          } catch {
            // cache is optional
          }
        } catch {
          setState("fetch-failed");
        } finally {
          loadingRef.current = false;
        }
      },
      (err) => {
        loadingRef.current = false;
        // keep the reasons apart so the button can say which one it was:
        // 1 = permission denied, 3 = timeout, anything else unavailable
        setState(
          err.code === err.PERMISSION_DENIED
            ? "denied"
            : err.code === err.TIMEOUT
              ? "timeout"
              : "unavailable",
        );
      },
      {
        // On a PC the permission prompt plus Wi-Fi/IP positioning can
        // take well over the old 8 s, so granting permission still
        // ended in a timeout. 30 s, and no high accuracy (weather
        // needs a rough fix; GPS-grade waits only slow PCs down).
        enableHighAccuracy: false,
        timeout: 30_000,
        maximumAge: 30 * 60 * 1000,
      },
    );
  }, []);

  useEffect(() => {
    if (!weather) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { weather, state, reload: load };
}

// ---------- keyboard measurement + chat open/close state ----------
// Normally only a round chat button shows at the bottom right — but
// the talk input itself is always mounted, laid transparently over
// that button, so the user's tap lands directly on the input and
// the browser's own focus handling raises the keyboard and reveals
// the input above it. (Programmatic focus on a hidden input never
// triggered WKWebView's reveal: the visual viewport did not
// shrink and the input stayed behind the keyboard.)
//
// The old code expanded the pill bar on focus, in the same gesture
// as the tap: the tap's trailing click was then hit-tested
// against the expanded layout, and a tap on the lower half of the
// round button landed on the send button that had appeared under
// the finger, blurring the input. The blur handler tried to take
// focus back with a timer focus() — outside the gesture, so
// WKWebView never ran its reveal, the visual viewport never
// shrank, and the bar stayed behind the keyboard. Tapping the
// upper half of the circle worked; the lower half did not.
//
// So opening is a phase machine (chatPhase below), the single
// source of truth for open/close:
//  - closed → opening on the input's pointerdown (no focus() call;
//    the tap itself focuses the input). The layout does not change
//    at all during opening — the resting 56×76 box over the button
//    stays, send/close stay hidden — so the trailing click lands
//    on the input wherever on the circle the tap began.
//  - opening → open on a 400ms timer (700ms watchdog), whatever
//    the geometry says: on this host visualViewport never shrinks
//    while the keyboard is up (measured vv=758, covered=0 in
//    steady state), so geometry must not decide the phase — a
//    transient reveal flipping it open, then a scroll reset
//    flipping it back, closed the chat while the input stayed
//    focused (keyboard up, no pill). At commit, the total lift
//    (CSS bottom: keyboard body + accessory bar + gap, see
//    keyboard.ts) is resolved once and held fixed while open.
//  - open/opening → closing on send, the close button, Escape, or
//    a genuine blur (no blur delay). The pill hides in that same
//    frame, while the room's lift/floor stretch ease back to
//    resting at the damped pace they rose (see room3d) — closing
//    is a bookkeeping phase only (it holds the lift for a rapid
//    reopen and finishes on a timer), never a state where the
//    pill lingers after the keyboard is gone. Closing
//    always blurs immediately, whatever the reason. The host's
//    reveal pan is undone by the drift pin
//    (useScrollDriftPin), independently of the phase: resetting
//    once, 280ms after closing, missed pans the host applied
//    later in its close animation, and repeated open/close left
//    the whole page — room, pill, readout — panned up above the
//    keyboard. The pin never dispatches a phase change.
// Invariant: while closed the input is not focused; while focus
// remains, the phase is opening or open and the pill shows.
// The root keeps the full (keyboard-free) height, so the 3D room
// never resizes; while the bar is up the room slides up just
// enough to keep the desk legs' bottom edge at the bar's top
// edge (see room3d's setAnchorScreenY). No ancestor of the input
// carries a transform, opacity, or visibility hiding.

/** Measure every offset the host's reveal pan can hide in. */
function readScrollOffsets(): ScrollOffsets & {
  scroller: HTMLElement | null;
} {
  const scroller = document.querySelector<HTMLElement>(
    "[data-generated-space-root]",
  );
  return {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    docTop: document.documentElement.scrollTop,
    bodyTop: document.body?.scrollTop ?? 0,
    scrollerTop: scroller?.scrollTop ?? 0,
    vvOffsetTop: window.visualViewport?.offsetTop ?? 0,
    scroller,
  };
}

/**
 * Undo any scroll the host applied to reveal the input. Whenever
 * there is drift, scrollTo(0, 0) runs unconditionally — the old
 * version skipped it when scrollY was already 0, so a pan living
 * only in visualViewport.offsetTop was never undone and repeated
 * open/close left the whole page above the keyboard. The phase is
 * never touched here; the drift pin below decides when to call.
 */
function resetScroll() {
  diagNoteReset();
  const offsets = readScrollOffsets();
  if (!scrollDrift(offsets)) return;
  window.scrollTo(0, 0);
  const { scroller } = offsets;
  if (scroller && (scroller.scrollTop !== 0 || scroller.scrollLeft !== 0)) {
    scroller.scrollTop = 0;
    scroller.scrollLeft = 0;
  }
  if (document.documentElement.scrollTop !== 0) {
    document.documentElement.scrollTop = 0;
  }
  if (document.body && document.body.scrollTop !== 0) {
    document.body.scrollTop = 0;
  }
}

/**
 * Drift pin: keep every scroll offset at zero, in every phase.
 * Any drift over 0.5px schedules one rAF-batched resetScroll
 * (window / visualViewport / space-root scroll events all feed
 * it); after a blur it keeps following for at least 700ms and
 * until the offsets read zero two frames running, because the
 * host's keyboard-close pan can land after the phase is already
 * closed. Eight resets in a row without reaching zero stops the
 * burst and leaves pin=stuck in the readout; the next scroll
 * event retries. It never dispatches a phase change — geometry
 * deciding the phase is what stranded a focused input before.
 */
function useScrollDriftPin(rootRef: { current: HTMLDivElement | null }) {
  useEffect(() => {
    let raf: number | null = null;
    let consecutive = 0;
    let zeroFrames = 0;
    let followUntil = 0;
    let stuck = false;
    const samplePeak = (offsets: ScrollOffsets) => {
      diagNotePeak({
        scrollY: offsets.scrollY,
        offTop: offsets.vvOffsetTop,
        rootTop: rootRef.current?.getBoundingClientRect().top ?? 0,
        sdkScroll: offsets.scrollerTop,
      });
    };
    const tick = () => {
      raf = null;
      const offsets = readScrollOffsets();
      samplePeak(offsets);
      if (scrollDrift(offsets)) {
        zeroFrames = 0;
        if (consecutive >= 8) {
          if (!stuck) {
            stuck = true;
            diagUpdate({ pin: "stuck" });
          }
          return;
        }
        consecutive += 1;
        resetScroll();
        schedule();
        return;
      }
      consecutive = 0;
      if (stuck) {
        stuck = false;
        diagUpdate({ pin: "ok" });
      }
      zeroFrames += 1;
      if (Date.now() < followUntil || zeroFrames < 2) schedule();
    };
    const schedule = () => {
      if (raf === null) raf = requestAnimationFrame(tick);
    };
    const onScroll = () => {
      samplePeak(readScrollOffsets());
      // a fresh event after a stuck burst retries the pin
      if (stuck) consecutive = 0;
      schedule();
    };
    const onFocusOut = (e: FocusEvent) => {
      if (
        !(e.target instanceof HTMLElement) ||
        e.target.closest("[data-talk-input]") === null
      ) {
        return;
      }
      followUntil = Date.now() + 700;
      zeroFrames = 0;
      schedule();
    };
    const vv = window.visualViewport;
    const scroller = document.querySelector<HTMLElement>(
      "[data-generated-space-root]",
    );
    window.addEventListener("scroll", onScroll, { passive: true });
    vv?.addEventListener("scroll", onScroll);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("focusout", onFocusOut);
    schedule();
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      vv?.removeEventListener("scroll", onScroll);
      scroller?.removeEventListener("scroll", onScroll);
      document.removeEventListener("focusout", onFocusOut);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/**
 * Measurement only: the frozen keyboard-free height for the root /
 * canvas, plus diagnostic readings. It owns no chat state and
 * publishes no placement values — the pill's lift is resolved once
 * at open (resolveLiftPx) and never follows per-frame measurement,
 * which is what stops the trembling. `chatClosed` gates re-deriving
 * the full height: it is frozen while the input is focused or the
 * phase is not closed, so a host that resizes its webview for the
 * keyboard cannot shrink the room under the pill.
 */
function useKeyboardInset(
  chatClosed: boolean,
  rootRef: { current: HTMLDivElement | null },
) {
  // full keyboard-free height; null until first measure (CSS 100lvh)
  const [fullHeight, setFullHeight] = useState<number | null>(null);
  const fullRef = useRef(0);
  const widthRef = useRef(0);
  const talkFocusedRef = useRef(false);
  // geometric reading only (diagnostics + hysteresis input)
  const geoOpenRef = useRef(false);
  const closedRef = useRef(chatClosed);
  // when the phase last became closed (0 = closed since mount):
  // full-height re-derivation waits 700ms past it, so a sample
  // taken mid keyboard-close animation cannot ratchet the height
  const closedSinceRef = useRef(0);
  const prevClosedRef = useRef(chatClosed);
  useEffect(() => {
    closedRef.current = chatClosed;
    if (chatClosed && !prevClosedRef.current) {
      closedSinceRef.current = Date.now();
    }
    prevClosedRef.current = chatClosed;
  }, [chatClosed]);
  // last full height pushed to React state: the rAF loop runs every
  // frame while focused, but must only re-render on a real change
  const pushedFullRef = useRef(-1);

  useEffect(() => {
    const vv = window.visualViewport;
    // 100lvh probe: the large-viewport height the keyboard never
    // shrinks, used (with innerHeight and the root's own height)
    // to freeze the full height while closed — see update().
    const probeLvh = () => {
      const probe = document.createElement("div");
      probe.style.cssText =
        "position:fixed;top:0;left:0;width:1px;height:100lvh;visibility:hidden;pointer-events:none";
      document.body.appendChild(probe);
      const h = probe.getBoundingClientRect().height;
      probe.remove();
      return h;
    };
    const update = () => {
      const layoutH = window.innerHeight;
      const layoutW = window.innerWidth;
      const vvH = vv?.height ?? layoutH;
      const vvTop = vv?.offsetTop ?? 0;
      const root = rootRef.current;
      const rootRect = root?.getBoundingClientRect();
      // Freeze the full height: written only while the talk input
      // is unfocused AND the phase is closed, from the largest of
      // innerHeight, the 100lvh probe, and the root's own
      // clientHeight, so the root and the Hero canvas share exactly
      // one height in px. Rotation while closed re-derives it
      // (width change allows shrinking too). After the first
      // sample, updates additionally require zero scroll drift and
      // 700ms since closing: blur unfreezes the gate while the
      // keyboard is still animating down, and a panned or
      // mid-animation sample must not ratchet the height up.
      const offsets = readScrollOffsets();
      diagNotePeak({
        scrollY: offsets.scrollY,
        offTop: offsets.vvOffsetTop,
        rootTop: rootRect?.top ?? 0,
        sdkScroll: offsets.scrollerTop,
      });
      if (!talkFocusedRef.current && closedRef.current) {
        const lvh = probeLvh();
        const candidate = Math.max(layoutH, lvh, root?.clientHeight ?? 0);
        diagUpdate({ lvh });
        const settled =
          !scrollDrift(offsets) &&
          Date.now() - closedSinceRef.current >= 700;
        if (settled) {
          if (Math.abs(layoutW - widthRef.current) > 2) {
            widthRef.current = layoutW;
            fullRef.current = candidate;
          } else if (candidate > fullRef.current + 16) {
            // only a large growth (>16px: a real chrome change,
            // not host-bar animation steps) re-derives the
            // height: pushing each small step into React state
            // resized the root and the room canvas again and
            // again, and every canvas resize clears and redraws
            // the whole room — repeated flicker that reads as
            // the page switching/reloading
            fullRef.current = candidate;
          }
        }
      }
      const geo = computeKeyboardGeometry({
        fullHeight: fullRef.current,
        vvHeight: vvH,
        vvOffsetTop: vvTop,
        rootBottom: rootRect?.bottom ?? fullRef.current,
        wasOpen: geoOpenRef.current,
      });
      geoOpenRef.current = geo.open;
      // Diagnostics only from here: no placement setState, so
      // measurement wobble can never move the pill (trembling).
      diagUpdate({
        geoOpen: geo.open,
        focused: talkFocusedRef.current,
        full: fullRef.current,
        inner: layoutH,
        vvH,
        offTop: vvTop,
        scrollY: window.scrollY,
        rootTop: rootRect?.top ?? 0,
        rootH: rootRect?.height ?? 0,
        rootBottom: rootRect?.bottom ?? 0,
        covered: geo.covered,
        extend: geo.extend,
      });
      // jitter ranges for the whole focused stretch, not only while
      // the geometry happens to read open (on this host it usually
      // does not, which hid exactly the values worth seeing)
      if (talkFocusedRef.current) {
        diagObserve({ vvH, offTop: vvTop, rootTop: rootRect?.top ?? 0 });
      }
      if (pushedFullRef.current !== fullRef.current) {
        pushedFullRef.current = fullRef.current;
        setFullHeight(fullRef.current);
      }
    };
    fullRef.current = Math.max(
      window.innerHeight,
      probeLvh(),
      rootRef.current?.clientHeight ?? 0,
    );
    diagNoteFull0(fullRef.current);
    widthRef.current = window.innerWidth;
    update();

    // Track frame by frame while the talk input is focused, and for
    // a moment after it blurs (diagnostics + full-height freeze
    // bookkeeping). resetScroll is NOT called here: the drift pin
    // owns it, in every phase, without touching the phase.
    let raf: number | null = null;
    let stopAt = 0;
    const loop = () => {
      update();
      if (talkFocusedRef.current || Date.now() < stopAt) {
        raf = requestAnimationFrame(loop);
      } else {
        raf = null;
        update();
      }
    };
    const startLoop = () => {
      if (raf === null) raf = requestAnimationFrame(loop);
    };
    const isTalkInput = (e: FocusEvent) =>
      e.target instanceof HTMLElement &&
      e.target.closest("[data-talk-input]") !== null;
    const onFocusIn = (e: FocusEvent) => {
      if (!isTalkInput(e)) return;
      talkFocusedRef.current = true;
      diagEvent("focus");
      startLoop();
      update();
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!isTalkInput(e)) return;
      talkFocusedRef.current = false;
      diagEvent("blur");
      stopAt = Date.now() + 1500;
      startLoop();
    };
    const onOrientation = () => setTimeout(update, 300);
    const onVvResize = () => {
      diagEvent("vv-resize");
      update();
    };
    // vv scroll here is diagnostic only; undoing the pan is the
    // drift pin's job, and it never feeds back into the phase
    // (the old geometry-driven close is what stranded a focused
    // input with no pill).
    const onVvScroll = () => {
      update();
    };

    vv?.addEventListener("resize", onVvResize);
    vv?.addEventListener("scroll", onVvScroll);
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", onOrientation);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", onVvResize);
      vv?.removeEventListener("scroll", onVvScroll);
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", onOrientation);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { fullHeight };
}

// Chat open/close phases — the single source of truth (see the
// comment above). The phase is driven by focus and timers only,
// never by visualViewport geometry: on this host vv does not shrink
// while the keyboard is up, so a geometry-driven close stranded a
// focused input with no pill. liftPx is the total lift (CSS bottom)
// resolved once at commit-open and held fixed while open (and
// retained, undisplayed, through closing so a rapid reopen can
// bring the pill straight back at the same lift); it is 0 while
// opening from closed (layout unchanged, 56x76 resting box,
// send/close hidden) and while closed.
type ChatPhase = "closed" | "opening" | "open" | "closing";

type CloseReason = "user" | "blur";

interface ChatState {
  phase: ChatPhase;
  liftPx: number;
  liftSource: LiftSource | null;
  closeReason: CloseReason | null;
  closeStartedAt: number;
}

type ChatAction =
  | { type: "pointer-open" }
  | { type: "commit-open"; liftPx: number; liftSource: LiftSource }
  | { type: "close"; reason: CloseReason; now: number }
  | { type: "closed" }
  // wide layout took over: back to closed at once, without the
  // closing phase (which would blur the input)
  | { type: "reset" };

const CHAT_CLOSED: ChatState = {
  phase: "closed",
  liftPx: 0,
  liftSource: null,
  closeReason: null,
  closeStartedAt: 0,
};

function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "pointer-open":
      // the tap on the resting input starts opening from lift 0
      // (layout unchanged until commit-open); a tap on the pill
      // while it is still riding the keyboard down keeps the
      // lift, so the focused pill never drops under the keyboard
      // and provokes a host reveal pan
      if (state.phase === "closing") {
        return {
          ...state,
          phase: "opening",
          closeReason: null,
          closeStartedAt: 0,
        };
      }
      if (state.phase === "closed") {
        return { ...CHAT_CLOSED, phase: "opening" };
      }
      return state;
    case "commit-open":
      // opening timer fired: show the pill at the lift resolved
      // for this open, fixed until closed
      if (state.phase === "opening") {
        return {
          ...CHAT_CLOSED,
          phase: "open",
          liftPx: action.liftPx,
          liftSource: action.liftSource,
        };
      }
      return state;
    case "close":
      if (state.phase === "open" || state.phase === "opening") {
        return {
          ...state,
          phase: "closing",
          closeReason: action.reason,
          closeStartedAt: action.now,
        };
      }
      return state;
    case "closed":
      if (state.phase === "closing") return CHAT_CLOSED;
      return state;
    case "reset":
      return state.phase === "closed" ? state : CHAT_CLOSED;
  }
}

// Wide layout (PC): at 768px and up there is no round chat button
// and no open/close phase — the talk bar sits at the very bottom,
// always open, and sending leaves it open. Below that width the
// button + keyboard-following pill above is unchanged. Follows
// resizes across the boundary in both directions.
const WIDE_LAYOUT_QUERY = "(min-width: 768px)";

function useWideLayout(): boolean {
  const [wide, setWide] = useState<boolean>(
    () => window.matchMedia(WIDE_LAYOUT_QUERY).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia(WIDE_LAYOUT_QUERY);
    const onChange = () => setWide(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
}

// ---------- wave BGM: real recording (assets/waves.mp3) ----------
// "Gentle ocean waves fizzing bubbles 2.WAV" by jackmichaelking,
// CC0 — https://freesound.org/people/jackmichaelking/sounds/610325/
// Trimmed from the 30s preview and crossfaded at the seam into a
// ~26s loop. Decoded once and looped as a buffer source through a
// gain node, so the loop is seamless and toggling fades in/out.
// Created on the first tap (autoplay rules), suspended while off.
interface WaveBgm {
  ctx: AudioContext;
  master: GainNode;
}

function createWavePlayer(onError: () => void): WaveBgm | null {
  const AC =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AC) return null;
  const ctx = new AC();
  const master = ctx.createGain();
  master.gain.value = 0;
  master.connect(ctx.destination);

  // The gain stays at 0 until the toggle fades it in, so starting
  // the source as soon as decoding finishes is inaudible either way.
  fetch(wavesUrl)
    .then((res) => {
      if (!res.ok) throw new Error(`waves.mp3: HTTP ${res.status}`);
      return res.arrayBuffer();
    })
    .then((data) => ctx.decodeAudioData(data))
    .then((buffer) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(master);
      source.start();
    })
    .catch(() => {
      void ctx.close().catch(() => undefined);
      onError();
    });

  return { ctx, master };
}

const BGM_VOLUME = 0.4; // modest; the recording stays gentle

// The agent reports *before* an operation that may raise a
// permission card, because while the card is waiting the agent
// is blocked inside that operation and cannot report anything,
// and clears the report (clear=true) as soon as the operation
// returns — approved, denied, or failed — before moving on to
// work that needs no approval (for a light job: as soon as
// the HomeKit write itself returns, before saving the
// result, so the grace is judged against the write, not
// against the result save that follows it). The guidance
// window therefore opens only once the report is older than
// the grace period *by the server clock*
// (serverNow − awaitingApprovalAt, the stored report time):
// counting from the server stamp means reopening the page or
// a slow first poll shows an already-old report at once
// instead of restarting the grace, and a report cleared
// within the grace (no approval needed, or approved and ran)
// never shows the window.
//
// Two graces. A talk operation in general keeps 5 seconds:
// long enough to cover the agent turn between the report and
// the operation plus a no-approval operation returning and
// clearing, short enough that a real card is pointed out
// promptly; talk operations are varied, and the false
// windows actually observed were light switches. A manual
// light job (light button, chat fast route, choice-window
// pick, manual sync, accessory discovery for linking — all
// source="light" jobs) and a HomeKit light operation the
// background agent runs inside a talk (reported with
// lightOperation=true, awaitingApprovalLight) get 15
// seconds instead. Measured 2026-12-31 on the real setup: a
// single HomeKit write averaged ~2.40s (max ~3.32s), two
// lights in one steps call averaged ~2.00s (max ~2.21s), one
// accessory list fetch averaged ~2.85s (max ~3.75s), and a
// permission card, when one is needed, appears ~1s after the
// write starts. The old shared 5 seconds was sized as "the
// write's own max ~3.32s plus ~1.7s of slack", but it left
// out the agent turns on both sides of the write — report →
// actually issuing the HomeKit call, and the write returning
// → issuing the clear — and on 2026-12-31 the window duly
// appeared on the real device during an already-approved,
// merely slow light switch. 15 seconds is over 4x the
// write's measured max, absorbing that agent round-trip
// variance. The cost is symmetric: when a card really is
// waiting, the guidance can be up to 15 seconds late (the
// card itself is in the main chat; this window is only a
// reminder to go look).
//
// The one exception is the background automatic sync the
// page starts by itself (on open / at the configured
// interval): it never shows the window at all. A check the
// user did not start popping a modal over the room moments
// after launch — before they touched anything — read as a
// bug, and no grace length fixes that (a slow agent round
// trip outlasts any of them; unifying sync to the manual
// grace is what brought the launch-time window back). An
// automatic job stuck behind a card clears at its plain
// deadline server-side instead of blocking manual jobs.
// There is no hook or API that tells the space the card was
// approved (see README), so report-before + clear-after +
// this grace is the closest approximation. The final result
// also closes the window, stale flags on finished jobs are
// swept server-side, and a manual close is remembered per
// request so polling never reopens it.
const APPROVAL_GRACE_MS = 5000;
const LIGHT_APPROVAL_GRACE_MS = 15000;

/**
 * Right-side round buttons (wave BGM / voice / history / lights).
 * The off state is a dark glass disc, not a pale translucent one:
 * the room's lamps wash the wall behind these buttons almost
 * white, and a white-on-white button disappeared into the light.
 * Dark glass with a bright rim and shadow stays readable whatever
 * the room lighting does — the buttons ignore the light. The on
 * state flips to a bright disc with a dark icon.
 */
function sideButtonClass(on: boolean): string {
  return `pointer-events-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors ${
    on
      ? "border-white bg-white/90 text-[#36536e] shadow-[0_6px_20px_rgba(40,70,100,0.4)]"
      : "border-white/55 bg-[#2c4f73]/70 text-white shadow-[0_6px_20px_rgba(40,70,100,0.4)]"
  }`;
}

/** Glass toggle switch used by the light window. Memoised so a
 * section re-render does not redraw switches that did not move. */
const LightSwitch = memo(function LightSwitch({
  checked,
  mixed,
  label,
  disabled,
  onToggle,
}: {
  checked: boolean;
  // some but not all circuits on (the master "all" switch only):
  // the knob rests in the middle
  mixed?: boolean;
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={mixed ? "mixed" : checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors disabled:opacity-40 ${
        checked
          ? "border-amber-300/90 bg-amber-300/75"
          : mixed
            ? "border-amber-300/70 bg-amber-200/55"
            : "border-white/40 bg-white/15"
      }`}
    >
      <span
        aria-hidden
        className={`absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full shadow transition-all ${
          checked
            ? "left-[1.55rem] bg-white"
            : mixed
              ? "left-[0.8rem] bg-white"
              : "left-1 bg-white"
        }`}
      />
    </button>
  );
});


// ---------- partial-update leaf components ----------
// The page is React throughout; the point of splitting these out
// is that a status change re-renders only the leaf that shows it.
// Each leaf owns its own query subscription (task card, history
// window, light window, light-job watcher) or receives only
// primitive/stable props (side buttons, approval window), and
// all are memoised, so e.g. a light-job poll, a task-status
// check, or a voice chunk arriving never re-renders the room,
// the buttons, or the other windows. The windows are
// frosted glass (dark blue-grey gradient, thin white rim,
// white text — the look from before the white-based detour),
// a step more transparent than the right-side buttons so a
// window and the buttons beside it do not merge into one dark
// mass, with the room blurred behind them (.frosted-window in
// theme.css). The blur lives only on the window element and
// its amount is never animated, and state updates never
// remount a window, so the backdrop filter does not turn
// partial updates into full-screen recompositing flicker.
// The 3D room (Hero) is memoised the same way, and its clock /
// speech bubble / hint are separate memoised leaves inside it.

// Split light queries: config (settings / links / accessories),
// room (circuit on/off), job (running job + approval report +
// last result). Only the small job query long-polls while an
// agent job runs, and only in the LightJobWatcher leaf below, so a
// toggle or an approval report never refetches — or
// re-renders — the whole light window, let alone the page.
const LIGHT_CONFIG_KEY = ["lights", "config"] as const;
const LIGHT_ROOM_KEY = ["lights", "room"] as const;
const LIGHT_JOB_KEY = ["lights", "job"] as const;

type LightConfigData = Awaited<ReturnType<typeof api.getLightConfig>>;
type LightRoomData = Awaited<ReturnType<typeof api.getLightRoom>>;
type LightJobData = Awaited<ReturnType<typeof api.getLightJob>>;
type LightJobPending = NonNullable<LightJobData["pending"]>;
type LightJobResult = NonNullable<LightJobData["lastResult"]>;

/**
 * What App itself needs from the config query: whether the
 * owner features are available, the real-link/sync settings
 * (for the sync timer), and the linked-light count. The
 * select caches its last result and returns the same object
 * while those fields are unchanged, so an accessory/link
 * change re-renders the light window alone, not App.
 */
let lastConfigForApp: {
  available: boolean;
  realLink: boolean;
  syncEnabled: boolean;
  syncIntervalMin: number;
  linksCount: number;
} | null = null;
function selectLightConfigForApp(data: LightConfigData) {
  let linksCount = 0;
  for (const c of data.circuits) linksCount += c.links.length;
  const next = {
    available: data.available,
    realLink: data.realLink,
    syncEnabled: data.syncEnabled,
    syncIntervalMin: data.syncIntervalMin,
    linksCount,
  };
  if (
    lastConfigForApp &&
    lastConfigForApp.available === next.available &&
    lastConfigForApp.realLink === next.realLink &&
    lastConfigForApp.syncEnabled === next.syncEnabled &&
    lastConfigForApp.syncIntervalMin === next.syncIntervalMin &&
    lastConfigForApp.linksCount === next.linksCount
  ) {
    return lastConfigForApp;
  }
  lastConfigForApp = next;
  return next;
}

/** Room circuits for App, with the same reference stability. */
let lastRoomForApp: { available: boolean; circuitsOn: RoomLights } | null =
  null;
function selectLightRoomForApp(data: LightRoomData) {
  const circuitsOn: RoomLights = {
    bed: data.bed,
    sofa: data.sofa,
    floor: data.floor,
    main: data.main,
  };
  if (
    lastRoomForApp &&
    lastRoomForApp.available === data.available &&
    lastRoomForApp.circuitsOn.bed === circuitsOn.bed &&
    lastRoomForApp.circuitsOn.sofa === circuitsOn.sofa &&
    lastRoomForApp.circuitsOn.floor === circuitsOn.floor &&
    lastRoomForApp.circuitsOn.main === circuitsOn.main
  ) {
    return lastRoomForApp;
  }
  lastRoomForApp = { available: data.available, circuitsOn };
  return lastRoomForApp;
}

/**
 * Job view for the watcher / light window. serverNow changes
 * on every poll, so the select returns the previous object
 * while the pending job and last result are unchanged —
 * keeping the serverNow from the first sighting of that state,
 * which is exactly what the approval grace calculation needs.
 * Polls therefore re-render nothing until something changes.
 */
let lastJobView: LightJobData | null = null;
function selectLightJobView(data: LightJobData): LightJobData {
  const prev = lastJobView;
  const samePending =
    (prev?.pending ?? null) === null && data.pending === null
      ? true
      : prev?.pending != null &&
        data.pending != null &&
        prev.pending.requestId === data.pending.requestId &&
        prev.pending.kind === data.pending.kind &&
        prev.pending.circuit === data.pending.circuit &&
        prev.pending.auto === data.pending.auto &&
        prev.pending.awaitingApproval === data.pending.awaitingApproval &&
        prev.pending.awaitingApprovalAt === data.pending.awaitingApprovalAt &&
        prev.pending.approvalClearedAt === data.pending.approvalClearedAt;
  const sameResult =
    (prev?.lastResult ?? null) === null && data.lastResult === null
      ? true
      : prev?.lastResult != null &&
        data.lastResult != null &&
        prev.lastResult.requestId === data.lastResult.requestId &&
        prev.lastResult.ok === data.lastResult.ok &&
        prev.lastResult.note === data.lastResult.note &&
        prev.lastResult.at === data.lastResult.at &&
        prev.lastResult.finishedAt === data.lastResult.finishedAt;
  if (prev && prev.available === data.available && samePending && sameResult) {
    return prev;
  }
  lastJobView = data;
  return data;
}

/**
 * Reference-stable select for a leaf's own query (light
 * config, chat history, task status): a refetch that returns
 * the same content keeps the previous object, so the leaf
 * does not re-render — and its frosted backdrop does not
 * recomposite over the animated room — for a no-change wave.
 * Without this, every refetch of e.g. the config (a
 * discovery completing, a link change) re-rendered the whole
 * near-fullscreen light window even when nothing it shows
 * had changed, one of the stacked waves that read as the
 * screen reloading after a light operation. Content is
 * small (settings/links/accessories, ≤200 short messages),
 * so a JSON comparison per refetch is cheap; it runs only
 * when new data arrives, never per render.
 */
function makeStableSelect<T>(): (data: T) => T {
  let last: T | null = null;
  let lastJson = "";
  return (data: T) => {
    const json = JSON.stringify(data);
    if (last !== null && json === lastJson) return last;
    last = data;
    lastJson = json;
    return data;
  };
}
const selectLightConfigStable = makeStableSelect<LightConfigData>();
const selectChatHistoryStable =
  makeStableSelect<Awaited<ReturnType<typeof api.getChatHistory>>>();
const selectTaskStatusStable =
  makeStableSelect<Awaited<ReturnType<typeof api.getTaskStatus>>>();

/**
 * Reload-diagnostic label for a job first seen through the
 * watcher (kind / circuit only — no names, no ids): used
 * when this page never noted the operation start, e.g. the
 * job was already running at boot after a same-session
 * reboot, so the readout still names what was running.
 */
function lightJobDiagLabel(job: {
  kind: "discover" | "set" | "sync";
  circuit: RoomLightCircuit | null;
  auto: boolean;
}): string {
  return job.kind === "set"
    ? `${UI.lightJobTimingSet}:${job.circuit ?? "all"}`
    : job.kind === "discover"
      ? UI.lightJobTimingDiscover
      : job.auto
        ? UI.lightJobTimingAutoSync
        : UI.lightJobTimingSync;
}

/** Seed the job query from a mutation result (no refetch). */
function seedLightJobPending(
  queryClient: ReturnType<typeof useQueryClient>,
  pending: LightJobPending,
) {
  // reload-vs-redraw diagnostic stamp (ref sink, no render)
  diagNoteLightJobStart(pending.requestId, pending.startedAt);
  queryClient.setQueryData<LightJobData>(LIGHT_JOB_KEY, (old) =>
    old
      ? // same job already seeded/seen: keep the reference, so
        // the watcher and light window do not re-render for a
        // seed that changes nothing they show
        old.pending?.requestId === pending.requestId &&
        old.pending.kind === pending.kind &&
        old.pending.circuit === pending.circuit &&
        old.pending.auto === pending.auto &&
        old.pending.awaitingApproval === pending.awaitingApproval &&
        old.pending.awaitingApprovalAt === pending.awaitingApprovalAt
        ? old
        : { ...old, pending }
      : {
          available: true,
          serverNow: new Date().toISOString(),
          pending,
          lastResult: null,
        },
  );
}

/** Seed the room query from a toggle the client just made. */
function seedLightRoom(
  queryClient: ReturnType<typeof useQueryClient>,
  circuitsOn: RoomLights,
) {
  queryClient.setQueryData<LightRoomData>(LIGHT_ROOM_KEY, (old) =>
    old
      ? // no circuit actually changed: keep the reference so
        // App / Hero do not re-render for a no-change seed
        old.bed === circuitsOn.bed &&
        old.sofa === circuitsOn.sofa &&
        old.floor === circuitsOn.floor &&
        old.main === circuitsOn.main
        ? old
        : { ...old, ...circuitsOn }
      : { available: true, ...circuitsOn },
  );
}

/**
 * Watches the running light job (the only lights long
 * polling on the page) and reports transitions through
 * stable callbacks:
 * an approval report standing, the job finishing, and whether
 * a job is running at all (for the WebGL quality hold). It
 * renders nothing, and App does not subscribe to the job
 * query, so job updates re-render neither App nor the room.
 * While a job is pending each fetch long-polls (the job's
 * approval report and result save are silent write-backs);
 * settled, the interval stops and nothing polls at rest.
 */
const LightJobWatcher = memo(function LightJobWatcher({
  onApproval,
  onApprovalDone,
  onFinished,
  onPendingChange,
  onTimings,
}: {
  onApproval: (pending: LightJobPending, serverNow: string) => void;
  onApprovalDone: (requestId: number) => void;
  onFinished: (result: LightJobResult) => void;
  onPendingChange: (pending: boolean) => void;
  // latest job round-trip spans for the diagnostic readout
  // (running job, else the last finished one)
  onTimings: (timings: LightJobTimings | null) => void;
}) {
  diagNoteRender("jobWatcher");
  const queryClient = useQueryClient();
  const job = useQuery({
    queryKey: LIGHT_JOB_KEY,
    queryFn: async () => { await diagExperimentBGate("job"); diagNoteFetch("job"); return api.getLightJob({ waitMs: queryClient.getQueryData<LightJobData>(LIGHT_JOB_KEY)?.pending ? LONG_POLL_WAIT_MS : 0 }); },
    select: selectLightJobView,
    refetchInterval: (query) =>
      query.state.data?.pending ? LONG_POLL_REISSUE_MS : false,
    notifyOnChangeProps: ["data"],
  });
  const prevPendingRef = useRef<number | null>(null);
  const data = job.data;
  // reload-diagnostic: journal each changed job snapshot the
  // watcher actually sees (identity check — the stable select
  // already drops no-change polls), codes + times only
  const seenJobDataRef = useRef<LightJobData | null>(null);
  useEffect(() => {
    if (!data) return;
    if (seenJobDataRef.current !== data) {
      seenJobDataRef.current = data;
      diagNoteEvent("job-update");
    }
    onTimings(
      data.pending
        ? {
            kind: data.pending.kind,
            auto: data.pending.auto,
            running: true,
            ok: null,
            startToApprovalMs: data.pending.startToApprovalMs,
            approvalToClearMs: data.pending.approvalToClearMs,
            startToFinishMs: null,
          }
        : data.lastResult
          ? {
              kind: data.lastResult.kind,
              auto: data.lastResult.auto,
              running: false,
              ok: data.lastResult.ok,
              startToApprovalMs: data.lastResult.startToApprovalMs,
              approvalToClearMs: data.lastResult.approvalToClearMs,
              startToFinishMs: data.lastResult.startToFinishMs,
            }
          : null,
    );
    onPendingChange(data.pending !== null);
    if (data.pending) {
      prevPendingRef.current = data.pending.requestId;
      // reload-vs-redraw diagnostic stamps (ref sink, no
      // render). The label names the operation only when
      // this page has no record of it (job already running
      // at boot after a reboot); a restored record for this
      // job is adopted with its operation start intact.
      diagNoteLightJobStart(
        data.pending.requestId,
        data.pending.startedAt,
        lightJobDiagLabel(data.pending),
      );
      // the report stamp is recorded for the diagnostic even
      // after the agent cleared it (awaitingApprovalAt stays
      // on the row): a reboot between report and clear must
      // not lose when the report happened. The guidance
      // window itself still follows awaitingApproval alone.
      if (data.pending.awaitingApprovalAt) {
        diagNoteLightApproval(
          data.pending.requestId,
          data.pending.awaitingApprovalAt,
        );
      }
      if (data.pending.awaitingApproval) {
        onApproval(data.pending, data.serverNow);
      } else {
        // no report standing (not reported yet, or the agent
        // cleared it when the operation returned): any
        // candidate / open window for this job closes now, so
        // the guidance never lingers in the approved state
        onApprovalDone(data.pending.requestId);
      }
      return;
    }
    const finishedId = prevPendingRef.current;
    if (finishedId === null) {
      // Nothing was pending on this page, yet a finished job
      // exists: either the page rebooted around its finish
      // (the operation record restored from sessionStorage
      // may still lack the finish, which only the server
      // saw) or this boot's first fetch already found it
      // done. Feed the server stamps to the reload
      // diagnostic so the boot can be placed against the
      // operation; it fills/backfills only, never clobbers
      // a newer recorded operation, and the finished-job
      // reactions below (note, room follow) deliberately do
      // not replay for a job this page never watched.
      if (data.lastResult) {
        diagNoteLightLastResult({
          requestId: data.lastResult.requestId,
          label: lightJobDiagLabel(data.lastResult),
          startedAtIso: data.lastResult.startedAt,
          approvalAtIso: data.lastResult.approvalReportedAt,
          finishedAtIso: data.lastResult.finishedAt ?? data.lastResult.at,
          ok: data.lastResult.ok,
        });
      }
      return;
    }
    prevPendingRef.current = null;
    onApprovalDone(finishedId);
    if (data.lastResult && data.lastResult.requestId === finishedId) {
      if (data.lastResult.approvalReportedAt) {
        diagNoteLightApproval(
          data.lastResult.requestId,
          data.lastResult.approvalReportedAt,
        );
      }
      diagNoteLightFinish(
        data.lastResult.requestId,
        data.lastResult.finishedAt ?? data.lastResult.at,
        data.lastResult.ok,
      );
      // first sighting of the completed job (agent lifecycle)
      diagNoteAgentSeen("light");
      onFinished(data.lastResult);
    }
  }, [data, onApproval, onApprovalDone, onFinished, onPendingChange, onTimings]);
  return null;
});

/**
 * Active observer for the one talk reply the page is waiting
 * on (see the long-poll note at TalkReplyData). It renders
 * nothing and App does not subscribe to the query, so talk
 * updates re-render neither App nor the room; each fresh
 * snapshot is handed to the waiting loops through onData.
 * staleTime Infinity means only the waiting-only long-poll
 * re-issue, a foreground server invalidation, or an
 * explicit targeted local refetch (e.g. the light-job
 * watcher observing a chat job finish) refetches — never a
 * mount/focus refetch storm, and never at rest once
 * settled. The loops also fetch once themselves when they
 * start waiting, so reopening the page always reads the
 * latest state fresh.
 */
const TalkReplyWatcher = memo(function TalkReplyWatcher({
  requestId,
  onData,
}: {
  requestId: number | null;
  onData: (requestId: number, data: TalkReplyData) => void;
}) {
  diagNoteRender("talkWatcher");
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["talkReply", requestId ?? 0],
    queryFn: async () => { await diagExperimentBGate("talk"); diagNoteFetch("talk"); return api.getTalkReply({ requestId: requestId as number, waitMs: talkReplyWaiting(queryClient.getQueryData<TalkReplyData>(["talkReply", requestId ?? 0])) ? LONG_POLL_WAIT_MS : 0 }); },
    enabled: requestId !== null,
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: (q) =>
      talkReplyWaiting(q.state.data) ? LONG_POLL_REISSUE_MS : false,
    notifyOnChangeProps: ["data"],
  });
  const data = query.data;
  // reload-diagnostic: journal each changed talkReply
  // snapshot (a long-poll fetch lands as fetch-talk then
  // this; a bridge-inv precedes it only on foreground
  // invalidations, never on a write-back),
  // identity-deduped, no request id recorded
  const seenTalkDataRef = useRef<TalkReplyData | null>(null);
  useEffect(() => {
    if (requestId !== null && data) {
      if (seenTalkDataRef.current !== data) {
        seenTalkDataRef.current = data;
        diagNoteEvent("talk-update");
        // background-agent lifecycle (agent route only; the
        // helper ignores inference / chat-light snapshots)
        diagNoteTalkAgentSnapshot({
          requestId,
          state: data.state,
          route: data.timings?.route ?? null,
          spawnedAtIso: data.timings?.spawnedAt ?? null,
          replySavedAtIso: data.timings?.replySavedAt ?? null,
        });
      }
      onData(requestId, data);
    }
  }, [requestId, data, onData]);
  return null;
});

/**
 * Work running in the main chat / sub chats, right-aligned in
 * the card at the top of the right column. There is no API for
 * it, so the user's agent checks and saves a snapshot (see
 * actions.ts). The check is manual only: tapping the card
 * starts it (the server enforces a 5-minute minimum interval
 * between checks). Starting is a foreground mutation: it
 * invalidates exactly this query locally, so the checking
 * state shows at once; while checking, each fetch long-polls
 * and the agent's silent write-back (saveTaskStatus sends no
 * invalidation) returns the held read the moment it lands.
 * Settled, nothing polls. There is deliberately no automatic
 * check on open, however stale the snapshot is: opening the
 * page used to spawn a background agent for this
 * non-essential snapshot, and device restarts cluster after
 * background-agent completion saves (unproven either way —
 * an experiment in measures 1+2 scope, not a claimed root
 * fix; see the policy note in actions.ts). The card shows
 * the saved snapshot with its as-of time and the existing
 * tap-to-update wording, so the manual-only behaviour reads
 * from the card itself. Hidden for non-owners, whose
 * getTaskStatus returns available=false.
 */
const TaskStatusCard = memo(function TaskStatusCard() {
  diagNoteRender("taskCard");
  const queryClient = useQueryClient();
  const taskStatus = useQuery({
    queryKey: ["taskStatus"],
    queryFn: async () => { await diagExperimentBGate("task"); diagNoteFetch("task"); return api.getTaskStatus({ lang: LANG, waitMs: queryClient.getQueryData<{ state: string }>(["taskStatus"])?.state === "checking" ? LONG_POLL_WAIT_MS : 0 }); },
    select: selectTaskStatusStable,
    refetchInterval: (query) =>
      query.state.data?.state === "checking"
        ? LONG_POLL_REISSUE_MS
        : false,
    notifyOnChangeProps: ["data", "isPending", "isError"],
  });
  const requestTaskCheck = useMutation({
    // partial updates only, like every other mutation here:
    // without this the SDK mutation cache marks *every* query
    // stale on success, so the next window to mount refetched
    // unrelated domains (config/history/room) — a refetch wave
    // with nothing to do with the task card. The targeted
    // local invalidation below is the only refresh for the
    // check start (a foreground mutation; requestTaskStatus
    // sends no server invalidation for the same key, so the
    // two never double-fire — policy note in actions.ts)
    meta: { skipAutoInvalidate: true },
    mutationFn: () => api.requestTaskStatus({ lang: LANG }),
    onSuccess: (result) => {
      // background-agent lifecycle: a check actually started
      if (result.started) diagNoteAgentStart("task", Date.now());
      diagNoteLocalRefetch("task");
      void queryClient.invalidateQueries({ queryKey: ["taskStatus"], exact: true });
    },
    onError: () => {
      diagNoteLocalRefetch("task");
      void queryClient.invalidateQueries({ queryKey: ["taskStatus"], exact: true });
    },
  });
  // background-agent lifecycle: checking observed / the idle
  // snapshot that follows it (save + first sighting)
  useEffect(() => {
    const data = taskStatus.data;
    if (!data?.available) return;
    diagNoteTaskAgentSnapshot({
      state: data.state,
      updatedAtIso: data.updatedAt,
    });
  }, [taskStatus.data]);
  if (!taskStatus.data?.available) return null;
  return (
        <button
          type="button"
          onClick={() => requestTaskCheck.mutate()}
          disabled={
            taskStatus.data.state === "checking" || requestTaskCheck.isPending
          }
          aria-label={UI.taskCheckAria}
          className="pointer-events-auto w-[min(41vw,15rem,calc(100vw-13.5rem))] shrink-0 rounded-2xl border border-white/40 bg-[#2c4f73]/50 px-3.5 py-2.5 text-right text-white shadow-[0_8px_28px_rgba(40,70,100,0.25)] [text-shadow:0_1px_8px_rgba(40,70,100,0.6)] disabled:opacity-90"
        >
          <span className="flex items-center justify-end gap-1.5 text-[10px] font-light tracking-[0.14em] text-white/85">
            {UI.taskTitle}
            <RefreshCw
              size={11}
              strokeWidth={1.5}
              aria-hidden
              className={
                taskStatus.data.state === "checking" ? "animate-spin" : ""
              }
            />
          </span>
          {taskStatus.data.lines.length > 0 ? (
            taskStatus.data.lines.map((line, i) => (
              <span
                key={i}
                className="mt-1 block break-words text-[11.5px] font-light leading-snug tracking-[0.03em]"
              >
                {line}
              </span>
            ))
          ) : (
            <span className="mt-1 block text-[11.5px] font-light leading-snug tracking-[0.03em]">
              {taskStatus.data.state === "checking"
                ? UI.taskChecking
                : UI.taskNotChecked}
            </span>
          )}
          <span className="mt-1.5 block text-[10px] font-light tracking-[0.06em] text-white/75">
            {taskStatus.data.state === "checking"
              ? UI.taskChecking
              : taskStatus.data.note
                ? taskStatus.data.note
                : taskStatus.data.updatedAt
                  ? UI.taskAsOf(
                      formatTime(new Date(taskStatus.data.updatedAt)),
                    )
                  : UI.taskTapToCheck}
          </span>
        </button>
  );
});

/** The four round buttons under the task card (wave BGM / voice /
 * history / lights). Primitive props + stable callbacks only, so
 * status updates elsewhere never re-render them. */
const SideButtons = memo(function SideButtons({
  bgmOn,
  voiceOn,
  historyOpen,
  lightOpen,
  onToggleBgm,
  onToggleVoice,
  onToggleHistory,
  onToggleLightWindow,
}: {
  bgmOn: boolean;
  voiceOn: boolean;
  historyOpen: boolean;
  lightOpen: boolean;
  onToggleBgm: () => void;
  onToggleVoice: () => void;
  onToggleHistory: () => void;
  onToggleLightWindow: () => void;
}) {
  diagNoteRender("sideButtons");
  return (
    <>
      {/* wave BGM toggle: small glass button under the task card,
          right-aligned with it; tap to fade the waves in or out */}
      <button
        type="button"
        onClick={onToggleBgm}
        aria-pressed={bgmOn}
        aria-label={bgmOn ? UI.bgmStopAria : UI.bgmPlayAria}
        className={sideButtonClass(bgmOn)}
      >
        <Waves size={17} strokeWidth={1.5} aria-hidden />
      </button>

      {/* voice toggle: under the wave BGM button; while on, the
          character's speech-bubble lines are read aloud */}
      <button
        type="button"
        data-voice-toggle
        onClick={onToggleVoice}
        aria-pressed={voiceOn}
        aria-label={
          voiceOn
            ? UI.voiceOffAria(CHARACTER_NAME)
            : UI.voiceOnAria(CHARACTER_NAME)
        }
        className={sideButtonClass(voiceOn)}
      >
        <AudioLines size={17} strokeWidth={1.5} aria-hidden />
      </button>

      {/* chat history toggle: under the voice button. All four
          buttons stay contiguous at the top of the column and
          both windows open below them, so opening the chat
          history window never pushes the light button down. */}
      <button
        type="button"
        onClick={onToggleHistory}
        aria-pressed={historyOpen}
        aria-expanded={historyOpen}
        aria-label={historyOpen ? UI.historyCloseAria : UI.historyOpenAria}
        className={sideButtonClass(historyOpen)}
      >
        <History size={17} strokeWidth={1.5} aria-hidden />
      </button>

      {/* light toggle: under the chat-history button, above both
          windows, so it never moves when a window opens */}
      <button
        type="button"
        onClick={onToggleLightWindow}
        aria-pressed={lightOpen}
        aria-expanded={lightOpen}
        aria-label={lightOpen ? UI.lightCloseAria : UI.lightOpenAria}
        className={sideButtonClass(lightOpen)}
      >
        <Lightbulb size={17} strokeWidth={1.5} aria-hidden />
      </button>
    </>
  );
});

/**
 * Chat history window (frosted glass, like the other windows):
 * saved input/reply pairs (owner only on the server).
 * Mounted only while open. Send and playback-start are
 * foreground server invalidations, and a reply write-back is
 * picked up by one targeted local refetch when the talkReply
 * long poll observes it landing (notifyTalkReply in App), so
 * no in-flight poll is needed here. What remains is a
 * 5-second idle poll while open, only to pick up changes
 * this page did not make — an exchange from another device,
 * a reply-mask expiry — without reopening. Closed, it does
 * not poll at all, and reopening fetches fresh
 * (refetchOnMount "always") instead of trusting a cache from
 * before the last exchange.
 */
const ChatHistoryWindow = memo(function ChatHistoryWindow({
  talkPending,
  onClose,
}: {
  talkPending: boolean;
  onClose: () => void;
}) {
  diagNoteRender("historyWindow");
  const chatHistory = useQuery({
    queryKey: ["chatHistory"],
    queryFn: async () => { await diagExperimentBGate("history"); diagNoteFetch("history"); return api.getChatHistory({}); },
    select: selectChatHistoryStable,
    refetchOnMount: "always",
    refetchInterval: 5000,
    notifyOnChangeProps: ["data", "isPending", "isError"],
  });
  const historyScrollRef = useRef<HTMLDivElement>(null);
  const historyCount = chatHistory.data?.messages.length ?? 0;
  useEffect(() => {
    const el = historyScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [historyCount]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
        <section
          role="dialog"
          aria-label={UI.historyTitle}
          className="chat-history-window frosted-window pointer-events-auto flex min-h-0 w-[min(88vw,22rem)] flex-1 flex-col overflow-hidden rounded-3xl border border-white/35 bg-[linear-gradient(160deg,rgba(58,92,128,0.46),rgba(36,64,96,0.40))] text-white shadow-[0_8px_28px_rgba(40,70,100,0.25)]"
        >
          <div className="flex shrink-0 items-center justify-between py-2 pl-4 pr-2">
            <h2 className="text-[11px] font-light tracking-[0.14em] text-white/80">
              {UI.historyTitle}
            </h2>
            <button
              type="button"
              onClick={() => onClose()}
              aria-label={UI.historyWindowCloseAria}
              className="flex h-8 w-8 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/20"
            >
              <X size={16} strokeWidth={1.5} aria-hidden />
            </button>
          </div>
          <div
            ref={historyScrollRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-3.5"
          >
            {chatHistory.isPending ? (
              <p className="pt-6 text-center text-[12px] font-light tracking-[0.06em] text-white/80">
                {UI.historyLoading}
              </p>
            ) : chatHistory.isError ? (
              <div className="pt-6 text-center">
                <p className="text-[12px] font-light leading-relaxed tracking-[0.06em] text-white/80">
                  {UI.historyLoadFailed}
                </p>
                <button
                  type="button"
                  onClick={() => void chatHistory.refetch()}
                  className="mt-3 rounded-full border border-white/40 bg-white/15 px-4 py-1.5 text-[12px] font-light tracking-[0.06em] text-white"
                >
                  {UI.historyRetry}
                </button>
              </div>
            ) : !chatHistory.data?.available ? (
              <p className="pt-6 text-center text-[12px] font-light leading-relaxed tracking-[0.06em] text-white/80">
                {UI.historyOwnerOnly}
              </p>
            ) : chatHistory.data.messages.length === 0 && !talkPending ? (
              <p className="pt-6 text-center text-[12px] font-light leading-relaxed tracking-[0.06em] text-white/80">
                {UI.historyEmpty}
                <br />
                {UI.historyEmptyHint}
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {chatHistory.data.messages.map((m) => {
                  const at = new Date(m.createdAt);
                  const sameDay =
                    at.toDateString() === new Date().toDateString();
                  const timeLabel = sameDay
                    ? formatTime(at)
                    : `${formatMonthDay(at)} ${formatTime(at)}`;
                  const mine = m.role === "user";
                  return (
                    <div
                      key={m.id}
                      className={`max-w-[85%] ${mine ? "self-end" : "self-start"}`}
                    >
                      <p
                        className={`mb-0.5 text-[10px] font-light tracking-[0.06em] text-white/70 ${mine ? "text-right" : ""}`}
                      >
                        {mine ? USER_NAME : CHARACTER_NAME}{UI.nameTimeSeparator}{timeLabel}
                      </p>
                      <p
                        className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[13px] font-light leading-relaxed tracking-[0.03em] ${
                          mine
                            ? "rounded-br-md bg-white/92 text-[#36536e]"
                            : "rounded-bl-md border border-white/20 bg-[rgba(36,64,96,0.45)] text-white"
                        }`}
                      >
                        {m.text}
                      </p>
                    </div>
                  );
                })}
                {talkPending && (
                  <p className="self-start rounded-2xl rounded-bl-md border border-white/20 bg-[rgba(36,64,96,0.45)] px-3 py-2 text-[13px] font-light tracking-[0.2em] text-white/80">
                    …
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
  );
});

/**
 * Light window sections, split so a job/config change
 * re-renders only the section that shows it. The window is
 * near-fullscreen frosted glass: re-rendering the whole tree
 * (and recompositing its backdrop blur over the animated
 * room) on every job transition — start, approval report,
 * finish — was a stacked wave that read as the screen
 * reloading after a light operation. Each section below is
 * memoised and receives only primitives or stable callbacks
 * (the expanded lamp row alone receives the accessory/link
 * lists it displays), so e.g. a "set" job for one circuit
 * moves that lamp row, the header's disabled state, and the
 * sync button's disabled state, and nothing else. Design,
 * placement, wording, link dropdowns, and disabled states
 * are unchanged from the single-component window.
 */
type LightAccessory = LightConfigData["accessories"][number];
type LightLink = LightConfigData["circuits"][number]["links"][number];
const EMPTY_ACCESSORIES: LightAccessory[] = [];
const EMPTY_LINKS: LightLink[] = [];
const EMPTY_CIRCUITS: LightConfigData["circuits"] = [];

const LightWindowHeader = memo(function LightWindowHeader({
  discoverDisabled,
  discovering,
  onDiscover,
  onClose,
}: {
  discoverDisabled: boolean;
  discovering: boolean;
  onDiscover: () => void;
  onClose: () => void;
}) {
  diagNoteRender("lightHeader");
  return (
          <div className="flex shrink-0 items-center justify-between gap-2 py-2 pl-4 pr-2">
            {/* Window title as a real header: slightly larger
                and heavier than the "全部" row below it
                (14px normal), so the hierarchy reads
                title > all > lamps instead of the title
                shrinking to a caption. It truncates
                (min-w-0) while the buttons keep their size
                (shrink-0), so on a phone the title never
                overlaps "HomeKitを反映" or the close button. */}
            <h2 className="min-w-0 truncate text-[15px] font-medium tracking-[0.08em] text-white">
              {UI.lightTitle}
            </h2>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={onDiscover}
                disabled={discoverDisabled}
                className="flex items-center gap-1.5 rounded-full border border-white/40 bg-white/15 px-3 py-1.5 text-[12px] font-light tracking-[0.05em] text-white transition-colors hover:bg-white/25 disabled:opacity-50"
              >
                <RefreshCw
                  size={12}
                  strokeWidth={1.5}
                  aria-hidden
                  className={discovering ? "animate-spin" : ""}
                />
                {UI.lightReflectHomeKit}
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label={UI.lightWindowCloseAria}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/20"
              >
                <X size={16} strokeWidth={1.5} aria-hidden />
              </button>
            </div>
          </div>
  );
});

const LightAllRow = memo(function LightAllRow({
  allLightsOn,
  anyLightOn,
  operating,
  onToggleAll,
}: {
  allLightsOn: boolean;
  anyLightOn: boolean;
  operating: boolean;
  onToggleAll: () => void;
}) {
  diagNoteRender("lightAll");
  return (
                  <div className="flex items-center justify-between gap-3 border-b border-white/20 bg-white/16 px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-[14px] font-normal tracking-[0.05em]">
                        {UI.lightAll}
                      </p>
                      {operating && (
                          <p className="mt-0.5 text-[11px] font-light tracking-[0.04em] text-white/65">
                            {UI.lightOperating}
                          </p>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-12 whitespace-nowrap text-right text-[11px] font-light tracking-[0.06em] text-white/75">
                        {allLightsOn
                          ? UI.lightOn
                          : anyLightOn
                            ? UI.lightSomeOn
                            : UI.lightOff}
                      </span>
                      <LightSwitch
                        checked={allLightsOn}
                        mixed={!allLightsOn && anyLightOn}
                        label={UI.lightToggleAria(UI.lightAll)}
                        onToggle={onToggleAll}
                      />
                    </div>
                  </div>
  );
});

/** One HomeKit candidate inside an expanded lamp row. */
const LightLinkRow = memo(function LightLinkRow({
  circuit,
  circuitLabel,
  name,
  room,
  isOn,
  reachable,
  linkId,
  disabledReason,
  linkPending,
  onAddLink,
  onRemoveLink,
}: {
  circuit: RoomLightCircuit;
  circuitLabel: string;
  name: string;
  room: string | null;
  isOn: boolean | null;
  reachable: boolean | null;
  linkId: number | null;
  disabledReason: string | null;
  linkPending: boolean;
  onAddLink: (
    circuit: RoomLightCircuit,
    accessoryName: string,
    roomName: string | null,
  ) => void;
  onRemoveLink: (linkId: number) => void;
}) {
  diagNoteRender("lightLinkRow");
  const handleToggle = useCallback(() => {
    if (linkId !== null) onRemoveLink(linkId);
    else onAddLink(circuit, name, room);
  }, [circuit, linkId, name, onAddLink, onRemoveLink, room]);
  const accessoryState =
    reachable === false
      ? UI.lightAccessoryUnreachable
      : isOn === true
        ? UI.lightAccessoryOn
        : isOn === false
          ? UI.lightAccessoryOff
          : "";
  return (
                                    <li
                                      className={`flex items-center justify-between gap-3 border-b border-white/10 px-3 py-2 last:border-b-0 ${
                                        disabledReason ? "opacity-55" : ""
                                      }`}
                                    >
                                      <span className="min-w-0">
                                        <span className="block truncate text-[12.5px] font-light tracking-[0.04em]">
                                          {room
                                            ? `${name}（${room}）`
                                            : name}
                                        </span>
                                        <span className="mt-0.5 block text-[11px] font-light tracking-[0.04em] text-white/60">
                                          {[
                                            disabledReason,
                                            accessoryState,
                                          ]
                                            .filter(Boolean)
                                            .join("・")}
                                        </span>
                                      </span>
                                      <LightSwitch
                                        checked={linkId !== null}
                                        disabled={
                                          disabledReason !== null ||
                                          linkPending
                                        }
                                        label={
                                          disabledReason
                                            ? `${UI.lightLinkToggleAria(name, circuitLabel)}（${disabledReason}）`
                                            : UI.lightLinkToggleAria(
                                                name,
                                                circuitLabel,
                                              )
                                        }
                                        onToggle={handleToggle}
                                      />
                                    </li>
  );
});

/**
 * One lamp row (plus its expanded link list). Collapsed, it
 * receives only primitives, so a job/config change elsewhere
 * in the window does not re-render it; expanded, it also
 * receives the accessory/link lists it shows.
 */
const LightLampRow = memo(function LightLampRow({
  circuit,
  label,
  on,
  linkCount,
  operating,
  expanded,
  available,
  accessories,
  links,
  circuits,
  linkPending,
  onToggleExpanded,
  onToggleLight,
  onAddLink,
  onRemoveLink,
}: {
  circuit: RoomLightCircuit;
  label: string;
  on: boolean;
  linkCount: number;
  operating: boolean;
  expanded: boolean;
  available: boolean;
  accessories: LightAccessory[] | null;
  links: LightLink[] | null;
  circuits: LightConfigData["circuits"] | null;
  linkPending: boolean;
  onToggleExpanded: (circuit: RoomLightCircuit) => void;
  onToggleLight: (circuit: RoomLightCircuit) => void;
  onAddLink: (
    circuit: RoomLightCircuit,
    accessoryName: string,
    roomName: string | null,
  ) => void;
  onRemoveLink: (linkId: number) => void;
}) {
  diagNoteRender("lightLamp");
  const handleExpand = useCallback(
    () => onToggleExpanded(circuit),
    [circuit, onToggleExpanded],
  );
  const handleToggle = useCallback(
    () => onToggleLight(circuit),
    [circuit, onToggleLight],
  );
  // circuit labels by key, for the linked-elsewhere disabled reason
  // ("already linked to the bed light") in the expanded list
  const circuitLabels: Record<RoomLightCircuit, string> = {
    bed: UI.lightBed,
    sofa: UI.lightSofa,
    floor: UI.lightFloor,
    main: UI.lightMain,
  };
  const accessoryList = accessories ?? EMPTY_ACCESSORIES;
  const linkList = links ?? EMPTY_LINKS;
  return (
                      <div className="relative border-b border-white/10 last:border-b-0">
                        <span
                          aria-hidden
                          className="absolute left-0 top-[1.65rem] h-px w-2.5 bg-white/30"
                        />
                        <div className="flex items-center justify-between gap-3 py-2.5 pl-3.5 pr-3.5">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            aria-label={UI.lightLinkListAria(label)}
                            onClick={handleExpand}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <span className="min-w-0">
                              <span className="block text-[13.5px] font-light tracking-[0.05em]">
                                {label}
                              </span>
                              <span className="mt-0.5 block text-[11px] font-light tracking-[0.04em] text-white/65">
                                {operating
                                  ? UI.lightOperating
                                  : linkCount > 0
                                    ? UI.lightLinkedCount(linkCount)
                                    : UI.lightNoLink}
                              </span>
                            </span>
                            <ChevronDown
                              size={15}
                              strokeWidth={1.6}
                              aria-hidden
                              className={`shrink-0 text-white/70 transition-transform ${expanded ? "rotate-180" : ""}`}
                            />
                          </button>
                          <div className="flex items-center gap-2">
                            <span className="w-7 text-right text-[11px] font-light tracking-[0.06em] text-white/75">
                              {on ? UI.lightOn : UI.lightOff}
                            </span>
                            <LightSwitch
                              checked={on}
                              label={UI.lightToggleAria(label)}
                              onToggle={handleToggle}
                            />
                          </div>
                        </div>
                        {expanded && (
                          <div className="pb-3 pl-3.5 pr-3.5">
                            {!available ? (
                              <p className="text-[12px] font-light leading-relaxed tracking-[0.04em] text-white/70">
                                {UI.lightNoLink}
                                <span className="mt-0.5 block text-white/60">
                                  {UI.lightOwnerOnly}
                                </span>
                              </p>
                            ) : accessoryList.length === 0 ? (
                              <p className="text-[12px] font-light leading-relaxed tracking-[0.04em] text-white/70">
                                {UI.lightNoLink}
                                <span className="mt-0.5 block text-white/60">
                                  {UI.lightNoAccessories}
                                </span>
                              </p>
                            ) : (
                              <ul className="overflow-hidden rounded-2xl border border-white/12 bg-white/[0.08]">
                                {accessoryList.map((a) => {
                                  const link = linkList.find(
                                    (l) =>
                                      l.name === a.name && l.room === a.room,
                                  );
                                  // A circuit may link several
                                  // lights, but one light belongs
                                  // to one circuit only: a
                                  // candidate already linked to
                                  // another circuit is disabled
                                  // with the reason shown (the
                                  // server refuses it too). Rows
                                  // linked to this circuit stay
                                  // enabled so they can be
                                  // unlinked, which makes the
                                  // light selectable elsewhere.
                                  const linkedElsewhere = link
                                    ? undefined
                                    : (circuits ?? EMPTY_CIRCUITS).find(
                                        (c) =>
                                          c.circuit !== circuit &&
                                          c.links.some(
                                            (l) =>
                                              l.name === a.name &&
                                              l.room === a.room,
                                          ),
                                      );
                                  const disabledReason =
                                    !link && linkedElsewhere
                                      ? UI.lightLinkedTo(
                                          circuitLabels[
                                            linkedElsewhere.circuit
                                          ],
                                        )
                                      : null;
                                  return (
                                    <LightLinkRow
                                      key={a.id}
                                      circuit={circuit}
                                      circuitLabel={label}
                                      name={a.name}
                                      room={a.room}
                                      isOn={a.isOn}
                                      reachable={a.reachable}
                                      linkId={link?.id ?? null}
                                      disabledReason={disabledReason}
                                      linkPending={linkPending}
                                      onAddLink={onAddLink}
                                      onRemoveLink={onRemoveLink}
                                    />
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
  );
});

const LightRealLinkSection = memo(function LightRealLinkSection({
  available,
  realLink,
  pending,
  onSetRealLink,
}: {
  available: boolean;
  realLink: boolean;
  pending: boolean;
  onSetRealLink: (enabled: boolean) => void;
}) {
  diagNoteRender("lightRealLink");
  const handleToggle = useCallback(
    () => onSetRealLink(!realLink),
    [onSetRealLink, realLink],
  );
  return (
                <div className="flex items-start justify-between gap-3 pb-1 pt-4">
                  <div className="min-w-0">
                    <p className="text-[14px] font-light tracking-[0.05em]">
                      {UI.lightRealLink}
                    </p>
                    <p className="mt-0.5 text-[11px] font-light leading-relaxed tracking-[0.04em] text-white/65">
                      {UI.lightRealLinkHint}
                    </p>
                  </div>
                  <LightSwitch
                    checked={realLink}
                    label={UI.lightToggleAria(UI.lightRealLink)}
                    disabled={!available || pending}
                    onToggle={handleToggle}
                  />
                </div>
  );
});

const LightSyncSection = memo(function LightSyncSection({
  syncEnabled,
  syncIntervalMin,
  lastSyncAt,
  realLink,
  jobRunning,
  syncPending,
  togglePending,
  intervalPending,
  onSetSyncEnabled,
  onSetSyncInterval,
  onSyncNow,
}: {
  syncEnabled: boolean;
  syncIntervalMin: number;
  lastSyncAt: string | null;
  realLink: boolean;
  jobRunning: boolean;
  syncPending: boolean;
  togglePending: boolean;
  intervalPending: boolean;
  onSetSyncEnabled: (enabled: boolean) => void;
  onSetSyncInterval: (minutes: number) => void;
  onSyncNow: () => void;
}) {
  diagNoteRender("lightSync");
  const handleToggle = useCallback(
    () => onSetSyncEnabled(!syncEnabled),
    [onSetSyncEnabled, syncEnabled],
  );
  // the stored interval is normally one of the choices, but
  // keep a value set any other way visible instead of letting
  // the select silently show the first option
  const intervalOptions = [1, 3, 5, 10, 30].includes(syncIntervalMin)
    ? [1, 3, 5, 10, 30]
    : [syncIntervalMin, 1, 3, 5, 10, 30];
  return (
                <div className="pb-1 pt-2">
                  {/* title + hint on the left, toggle on the
                      right — the same shape as the real-link
                      row above. The hint stays under the title
                      whether the toggle is on or off, so
                      flipping it never moves the explanation;
                      only the controls below appear/disappear */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[14px] font-light tracking-[0.05em]">
                        {UI.lightSync}
                      </p>
                      <p className="mt-0.5 text-[11px] font-light leading-relaxed tracking-[0.04em] text-white/65">
                        {UI.lightSyncIntervalHint}
                      </p>
                    </div>
                    <LightSwitch
                      checked={syncEnabled}
                      label={UI.lightToggleAria(UI.lightSync)}
                      disabled={togglePending}
                      onToggle={handleToggle}
                    />
                  </div>
                  {/* interval select and the manual sync button
                      show only while the toggle is on, nested
                      under it along a guide line (like the
                      lamps under "all") so they read as the
                      toggle's own settings; the chosen
                      interval is kept while off, so turning
                      it back on restores it */}
                  {syncEnabled && (
                    <div className="ml-1 mt-3 border-l border-white/20 pl-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[12px] font-light tracking-[0.06em] text-white/85">
                      {UI.lightSyncInterval}
                    </p>
                    <select
                      aria-label={UI.lightSyncInterval}
                      value={syncIntervalMin}
                      disabled={intervalPending}
                      onChange={(e) =>
                        onSetSyncInterval(Number(e.target.value))
                      }
                      className="rounded-full border border-white/30 bg-white/85 px-3 py-1.5 text-[12px] font-light tracking-[0.03em] text-[#2c4f73] outline-none disabled:opacity-50"
                    >
                      {intervalOptions.map((n) => (
                        <option key={n} value={n}>
                          {UI.lightSyncMinutes(n)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <p className="min-w-0 text-[11px] font-light tracking-[0.04em] text-white/60">
                      {lastSyncAt
                        ? UI.lightLastSync(
                            formatTime(new Date(lastSyncAt)),
                          )
                        : UI.lightNotSynced}
                    </p>
                    <button
                      type="button"
                      onClick={onSyncNow}
                      disabled={syncPending || jobRunning || !realLink}
                      className="shrink-0 rounded-full border border-white/40 bg-white/15 px-3.5 py-1.5 text-[12px] font-light tracking-[0.05em] text-white transition-colors hover:bg-white/25 disabled:opacity-50"
                    >
                      {UI.lightSyncNow}
                    </button>
                  </div>
                    </div>
                  )}
                </div>
  );
});

/** Operating / failure note plus the owner-only and
 * nothing-fetched-yet lines at the foot of the window. */
const LightNoteSection = memo(function LightNoteSection({
  noteText,
  available,
  accessoriesEmpty,
}: {
  noteText: string;
  available: boolean;
  accessoriesEmpty: boolean;
}) {
  diagNoteRender("lightNote");
  return (
    <>
                {noteText && (
                  <p
                    role="status"
                    className="mb-1 rounded-2xl border border-white/20 bg-[rgba(36,64,96,0.45)] px-3 py-2 text-[12px] font-light leading-relaxed tracking-[0.04em] text-white/85"
                  >
                    {noteText}
                  </p>
                )}

                {!available ? (
                  <p className="pt-2 text-[12px] font-light leading-relaxed tracking-[0.04em] text-white/75">
                    {UI.lightOwnerOnly}
                  </p>
                ) : (
                  <>
                    {/* bottom of the window: only, while
                        nothing has been fetched yet, the note
                        pointing at the header's
                        "HomeKitを反映" button. There is no
                        "list as of …" label: the list has no
                        area of its own any more (candidates
                        live inside each lamp row), so an as-of
                        line at the bottom named nothing. The
                        last-sync time is a different thing and
                        stays in the sync area above. No
                        explanatory paragraph about linking
                        here, and no sync button — that lives
                        in the sync area under the real-link
                        toggle. */}
                    {accessoriesEmpty && (
                      <p className="mt-2.5 text-[12px] font-light leading-relaxed tracking-[0.04em] text-white/70">
                        {UI.lightNoAccessories}
                      </p>
                    )}
                  </>
                )}
    </>
  );
});

/**
 * Light window: near-fullscreen overlay (a small margin and the
 * safe areas remain), outside the right-hand button column so
 * opening it never moves the buttons. The room's four circuits
 * (plus the master "all" switch), each lamp row expanding to
 * its HomeKit link toggles, then the real-link toggle with
 * the bidirectional sync area under it (its own on/off
 * toggle with the explanation under its title in both
 * states; the interval select, last-sync time, and manual
 * sync button show only while that toggle is on). Accessory
 * discovery (pulling the HomeKit light list in) is the
 * header button instead.
 * Content scrolls inside the window; the header with the close
 * button stays put. Frosted glass like the other
 * windows. It
 * subscribes to the config query itself, plus the job view for
 * the "operating" labels (polling is driven by the
 * LightJobWatcher leaf; this observer receives the same
 * updates), so accessory/link/job changes re-render this
 * window alone — and inside it, only the memoised section
 * that shows the change (see the section components above).
 * No open animation: an update must never look
 * like the window — or the page — reloading.
 */
const LightWindow = memo(function LightWindow({
  roomLights,
  allLightsOn,
  anyLightOn,
  lightNote,
  onLightNote,
  onToggleLight,
  onToggleAll,
  onClose,
}: {
  roomLights: RoomLights;
  allLightsOn: boolean;
  anyLightOn: boolean;
  lightNote: string;
  onLightNote: (note: string) => void;
  onToggleLight: (circuit: RoomLightCircuit) => void;
  onToggleAll: () => void;
  onClose: () => void;
}) {
  diagNoteRender("lightWindow");
  const queryClient = useQueryClient();
  // Only the config part is ever refreshed from here (a link
  // added/removed — a foreground mutation, so it invalidates
  // exactly the config query locally; the server sends no
  // event for the same key, so they never double-fire).
  // Toggles and job starts seed their queries from the
  // mutation result instead of refetching anything.
  const refetchConfig = useCallback(() => {
    diagNoteLocalRefetch("config");
    void queryClient.invalidateQueries({ queryKey: LIGHT_CONFIG_KEY, exact: true });
  }, [queryClient]);
  const configQuery = useQuery({
    queryKey: LIGHT_CONFIG_KEY,
    queryFn: async () => { await diagExperimentBGate("config"); diagNoteFetch("config"); return api.getLightConfig({}); },
    select: selectLightConfigStable,
    notifyOnChangeProps: ["data", "isPending", "isError"],
  });
  const configData = configQuery.data;
  const jobQuery = useQuery({
    queryKey: LIGHT_JOB_KEY,
    // same key and same long-poll shape as the LightJobWatcher:
    // whichever observer's fetch runs, a pending job holds
    queryFn: async () => { await diagExperimentBGate("job"); diagNoteFetch("job"); return api.getLightJob({ waitMs: queryClient.getQueryData<LightJobData>(LIGHT_JOB_KEY)?.pending ? LONG_POLL_WAIT_MS : 0 }); },
    select: selectLightJobView,
    notifyOnChangeProps: ["data"],
  });
  const jobPending = jobQuery.data?.pending ?? null;
  // which lamp row's link dropdown is open (one at a time)
  const [expandedCircuit, setExpandedCircuit] =
    useState<RoomLightCircuit | null>(null);
  const lightJobNote = (status: string) => {
    if (status === "busy") onLightNote(UI.lightBusy);
    else if (status === "failed") onLightNote(UI.lightStartFailed);
    else onLightNote("");
  };
  const realLinkMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: (enabled: boolean) => api.setRealLink({ enabled }),
    onSuccess: (_result, enabled) => {
      queryClient.setQueryData<LightConfigData>(LIGHT_CONFIG_KEY, (old) =>
        old && old.realLink !== enabled ? { ...old, realLink: enabled } : old,
      );
    },
    onError: () => onLightNote(UI.lightStartFailed),
  });
  const syncEnabledMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: (enabled: boolean) => api.setSyncEnabled({ enabled }),
    onSuccess: (_result, enabled) => {
      queryClient.setQueryData<LightConfigData>(LIGHT_CONFIG_KEY, (old) =>
        old && old.syncEnabled !== enabled
          ? { ...old, syncEnabled: enabled }
          : old,
      );
    },
    onError: () => onLightNote(UI.lightStartFailed),
  });
  const syncIntervalMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: (minutes: number) => api.setSyncInterval({ minutes }),
    onSuccess: (_result, minutes) => {
      queryClient.setQueryData<LightConfigData>(LIGHT_CONFIG_KEY, (old) =>
        old && old.syncIntervalMin !== minutes
          ? { ...old, syncIntervalMin: minutes }
          : old,
      );
    },
    onError: () => onLightNote(UI.lightStartFailed),
  });
  const addLinkMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: (v: {
      circuit: RoomLightCircuit;
      accessoryName: string;
      roomName: string | null;
    }) => api.addLightLink(v),
    onSuccess: (result) => {
      // already-linked-elsewhere refusal from the server (a stale window can
      // still offer a candidate the UI would now disable):
      // say so instead of silently refreshing
      if (!result.ok) onLightNote(UI.lightLinkConflict);
      refetchConfig();
    },
    onError: () => onLightNote(UI.lightStartFailed),
  });
  const removeLinkMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: (linkId: number) => api.removeLightLink({ linkId }),
    onSuccess: refetchConfig,
    onError: () => onLightNote(UI.lightStartFailed),
  });
  const discoverMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: () => {
      diagNoteLightOpStart(UI.lightJobTimingDiscover);
      return api.discoverAccessories({});
    },
    onSuccess: (result) => {
      if (result.status === "pending" && result.requestId !== null) {
        seedLightJobPending(queryClient, {
          requestId: result.requestId,
          kind: "discover",
          circuit: null,
          auto: false,
          awaitingApproval: false,
          awaitingApprovalAt: null,
          startedAt: new Date().toISOString(),
          approvalClearedAt: null,
          startToApprovalMs: null,
          approvalToClearMs: null,
        });
      } else if (result.status === "busy") {
        // another job is running; read just the job state
        diagNoteLocalRefetch("job");
        void queryClient.invalidateQueries({ queryKey: LIGHT_JOB_KEY, exact: true });
      }
      lightJobNote(result.status);
    },
    onError: () => onLightNote(UI.lightStartFailed),
  });
  const syncNowMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: () => {
      diagNoteLightOpStart(UI.lightJobTimingSync);
      return api.requestLightSync({ auto: false });
    },
    onSuccess: (result) => {
      if (result.status === "pending" && result.requestId !== null) {
        seedLightJobPending(queryClient, {
          requestId: result.requestId,
          kind: "sync",
          circuit: null,
          auto: false,
          awaitingApproval: false,
          awaitingApprovalAt: null,
          startedAt: new Date().toISOString(),
          approvalClearedAt: null,
          startToApprovalMs: null,
          approvalToClearMs: null,
        });
      } else if (result.status === "busy") {
        diagNoteLocalRefetch("job");
        void queryClient.invalidateQueries({ queryKey: LIGHT_JOB_KEY, exact: true });
      }
      lightJobNote(result.status);
    },
    onError: () => onLightNote(UI.lightStartFailed),
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Stable callbacks for the memoised sections: a section
  // re-renders only when a value it shows actually changed,
  // never because a handler closure was recreated.
  const discover = discoverMut.mutate;
  const onDiscover = useCallback(() => discover(), [discover]);
  const setRealLink = realLinkMut.mutate;
  const onSetRealLink = useCallback(
    (enabled: boolean) => setRealLink(enabled),
    [setRealLink],
  );
  const setSyncEnabled = syncEnabledMut.mutate;
  const onSetSyncEnabled = useCallback(
    (enabled: boolean) => setSyncEnabled(enabled),
    [setSyncEnabled],
  );
  const setSyncInterval = syncIntervalMut.mutate;
  const onSetSyncInterval = useCallback(
    (minutes: number) => setSyncInterval(minutes),
    [setSyncInterval],
  );
  const addLink = addLinkMut.mutate;
  const onAddLink = useCallback(
    (
      circuit: RoomLightCircuit,
      accessoryName: string,
      roomName: string | null,
    ) => addLink({ circuit, accessoryName, roomName }),
    [addLink],
  );
  const removeLink = removeLinkMut.mutate;
  const onRemoveLink = useCallback(
    (linkId: number) => removeLink(linkId),
    [removeLink],
  );
  const syncNow = syncNowMut.mutate;
  const onSyncNow = useCallback(() => syncNow(), [syncNow]);
  const onToggleExpanded = useCallback((circuit: RoomLightCircuit) => {
    setExpandedCircuit((prev) => (prev === circuit ? null : circuit));
  }, []);
  const linkPending = addLinkMut.isPending || removeLinkMut.isPending;
  const noteText =
    jobPending?.kind === "discover"
      ? UI.lightDiscovering
      : jobPending?.kind === "sync"
        ? UI.lightSyncing
        : lightNote;
  return (
        <section
          role="dialog"
          aria-label={UI.lightTitle}
          className="frosted-window pointer-events-auto absolute z-30 flex min-h-0 flex-col overflow-hidden rounded-3xl border border-white/35 bg-[linear-gradient(160deg,rgba(58,92,128,0.46),rgba(36,64,96,0.40))] text-white shadow-[0_8px_28px_rgba(40,70,100,0.25)]"
          style={{
            left: "0.75rem",
            right: "0.75rem",
            top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 0.75rem)",
            bottom:
              "calc(max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) + 0.75rem)",
          }}
        >
          {/* Header: title left; the "HomeKitを反映" button sits
              immediately left of the close button, which stays
              at the top-right corner. This button is the
              discovery action — it pulls the light list in
              from HomeKit (fetch / refresh the accessories
              that linking picks from). It is NOT the manual
              bidirectional sync: syncing re-reads the linked
              lights' real state into the room, and its
              "今すぐ同期" button lives in the sync area
              under the real-link toggle, beside the interval
              setting. The two were briefly swapped (sync in
              the header, discovery below); keep them this
              way round. In the header the discovery button
              is always visible without scrolling, and because
              the header is outside the scroll area it never
              moves when content expands. Disabled while a
              job runs or for non-owners (discovery is
              owner-only). */}
          <LightWindowHeader
            discoverDisabled={
              discoverMut.isPending ||
              jobPending !== null ||
              !configData?.available
            }
            discovering={jobPending?.kind === "discover"}
            onDiscover={onDiscover}
            onClose={onClose}
          />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6 [&>*]:mx-auto [&>*]:w-full [&>*]:max-w-3xl">
            {configQuery.isPending ? (
              <p className="pt-4 text-center text-[12px] font-light tracking-[0.06em] text-white/80">
                {UI.historyLoading}
              </p>
            ) : configQuery.isError ? (
              <div className="pt-4 text-center">
                <p className="text-[12px] font-light leading-relaxed tracking-[0.06em] text-white/80">
                  {UI.lightLoadFailed}
                </p>
                <button
                  type="button"
                  onClick={() => void configQuery.refetch()}
                  className="mt-3 rounded-full border border-white/40 bg-white/15 px-4 py-1.5 text-[12px] font-light tracking-[0.06em] text-white"
                >
                  {UI.lightRetry}
                </button>
              </div>
            ) : (
              <>
                {/* lamp switches: the master "all" switch is the
                    parent of the four room circuits, nested in one
                    framed group so it does not read as a fifth lamp.
                    "All" has no HomeKit links of its own — it uses
                    each lamp's links — so it carries no link text,
                    only the operating note while a job runs. */}
                {/* No section headings/dividers: one undivided
                    window (the nested all → lamps group below
                    already reads as the lamp list, and the
                    real-link/sync controls follow it directly),
                    so the window is a single calm surface
                    instead of stacked labelled sections. */}
                <div
                  role="group"
                  aria-label={UI.lightAll}
                  className="mt-1 overflow-hidden rounded-2xl border border-white/20 bg-white/10"
                >
                  <LightAllRow
                    allLightsOn={allLightsOn}
                    anyLightOn={anyLightOn}
                    operating={
                      jobPending?.kind === "set" &&
                      jobPending.circuit === null
                    }
                    onToggleAll={onToggleAll}
                  />
                  {/* the four lamps, indented under "all" along a
                      guide line so the parent/child relation reads
                      at a glance. Each row expands (chevron) to the
                      HomeKit lights that can link to it, each with
                      its own link toggle; a lamp with nothing
                      linked reads "対象なし" (no target). */}
                  <div className="ml-[1.15rem] border-l border-white/20">
                  {(
                    [
                      ["bed", UI.lightBed],
                      ["sofa", UI.lightSofa],
                      ["floor", UI.lightFloor],
                      ["main", UI.lightMain],
                    ] as const
                  ).map(([circuit, label]) => {
                    const links =
                      configData?.circuits.find((c) => c.circuit === circuit)
                        ?.links ?? EMPTY_LINKS;
                    const expanded = expandedCircuit === circuit;
                    const operating =
                      jobPending?.kind === "set" &&
                      (jobPending.circuit === circuit ||
                        jobPending.circuit === null);
                    return (
                      <LightLampRow
                        key={circuit}
                        circuit={circuit}
                        label={label}
                        on={roomLights[circuit]}
                        linkCount={links.length}
                        operating={operating}
                        expanded={expanded}
                        available={configData?.available ?? false}
                        accessories={
                          expanded
                            ? (configData?.accessories ?? EMPTY_ACCESSORIES)
                            : null
                        }
                        links={expanded ? links : null}
                        circuits={
                          expanded
                            ? (configData?.circuits ?? EMPTY_CIRCUITS)
                            : null
                        }
                        linkPending={linkPending}
                        onToggleExpanded={onToggleExpanded}
                        onToggleLight={onToggleLight}
                        onAddLink={onAddLink}
                        onRemoveLink={onRemoveLink}
                      />
                    );
                  })}
                  </div>
                </div>

                {/* Real-link toggle, with the bidirectional
                    sync setting directly under it (below): the
                    interval only means anything while real link
                    is on, so the two belong together instead of
                    the interval sitting at the bottom under the
                    discovery settings. */}
                <LightRealLinkSection
                  available={configData?.available ?? false}
                  realLink={configData?.realLink ?? false}
                  pending={realLinkMut.isPending}
                  onSetRealLink={onSetRealLink}
                />

                {configData?.available && (
                <>
                {/* bidirectional sync area, directly under the
                    real-link toggle: its own on/off toggle
                    with the explanation under its title in
                    both states, and only while it is on, the
                    interval select, the last-sync time, and
                    the manual "今すぐ同期" button nested
                    below together here — not in the header,
                    whose button fetches the HomeKit light
                    list instead (see the header comment) */}
                <LightSyncSection
                  syncEnabled={configData.syncEnabled}
                  syncIntervalMin={configData.syncIntervalMin}
                  lastSyncAt={configData.lastSyncAt}
                  realLink={configData.realLink}
                  jobRunning={jobPending !== null}
                  syncPending={syncNowMut.isPending}
                  togglePending={syncEnabledMut.isPending}
                  intervalPending={syncIntervalMut.isPending}
                  onSetSyncEnabled={onSetSyncEnabled}
                  onSetSyncInterval={onSetSyncInterval}
                  onSyncNow={onSyncNow}
                />
                </>
                )}

                <LightNoteSection
                  noteText={noteText}
                  available={configData?.available ?? false}
                  accessoriesEmpty={
                    (configData?.accessories.length ?? 0) === 0
                  }
                />
              </>
            )}
          </div>
        </section>
  );
});

/**
 * Approval guidance window (frosted glass, no open
 * animation —
 * it appears over the room without a flicker): the agent's
 * pre-operation approval report outlasted the grace period,
 * so a permission card is very likely waiting in the main
 * chat (the card itself cannot be shown or answered here) —
 * ask the user to check the main chat. It closes by itself
 * when the operation returns (the agent clears the report)
 * or the job's final result lands; the button / Escape /
 * backdrop tap
 * dismiss it manually without cancelling the request.
 */
const ApprovalWindow = memo(function ApprovalWindow({
  onDismiss,
}: {
  onDismiss: () => void;
}) {
  diagNoteRender("approvalWindow");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);
  return (
        <div className="absolute inset-0 z-30 flex items-center justify-center px-5">
          <div
            aria-hidden
            onClick={onDismiss}
            className="absolute inset-0 bg-[#1d3d5c]/35"
          />
          <section
            role="dialog"
            aria-labelledby="approval-window-title"
            aria-describedby="approval-window-body"
            className="frosted-window relative w-full max-w-sm rounded-3xl border border-white/35 bg-[linear-gradient(160deg,rgba(58,92,128,0.52),rgba(36,64,96,0.46))] px-5 py-5 text-white shadow-[0_16px_44px_rgba(30,60,90,0.4)]"
          >
            <button
              type="button"
              onClick={onDismiss}
              aria-label={UI.approvalCloseAria}
              className="absolute right-2.5 top-2.5 flex h-8 w-8 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/20"
            >
              <X size={16} strokeWidth={1.5} aria-hidden />
            </button>
            <div className="flex items-center gap-2.5 pr-8">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/30 bg-white/15">
                <ShieldCheck size={19} strokeWidth={1.6} aria-hidden />
              </span>
              <h2
                id="approval-window-title"
                className="text-[15px] font-light tracking-[0.06em]"
              >
                {UI.approvalTitle}
              </h2>
            </div>
            <p
              id="approval-window-body"
              className="mt-3.5 text-[13px] font-light leading-relaxed tracking-[0.03em] text-white/90"
            >
              {UI.approvalBody}
            </p>
            <p className="mt-2 text-[12px] font-light leading-relaxed tracking-[0.03em] text-white/70">
              {UI.approvalAutoClose}
            </p>
            <button
              type="button"
              onClick={onDismiss}
              className="mt-4 w-full rounded-full border border-white/60 bg-white/90 px-4 py-2.5 text-[13px] font-light tracking-[0.08em] text-[#2c4f73] shadow-[0_6px_18px_rgba(30,60,90,0.35)] transition-colors hover:bg-white"
            >
              {UI.approvalClose}
            </button>
          </section>
        </div>
  );
});

/**
 * Light choice window (same frosted glass as the approval /
 * history / light windows): the chat asked for a light on/off
 * without naming a circuit, so instead of guessing which
 * real light to switch, the user picks here — all / bed /
 * sofa / floor / main / cancel. It is an absolute overlay, so
 * opening or closing it never moves the right-side buttons,
 * the diagnostic chip, or the chat bar, and no query refetch
 * rides along: the pick seeds the room/job queries from the
 * chooseTalkLight result alone (partial update). The wait
 * itself lives in the DB, so reopening the page resumes this
 * window from getPendingTalk / getTalkReply.
 */
type LightChoicePick = "all" | RoomLightCircuit | "cancel";
const LightChoiceWindow = memo(function LightChoiceWindow({
  targetOn,
  choosing,
  error,
  onChoose,
}: {
  targetOn: boolean;
  choosing: boolean;
  error: string;
  onChoose: (choice: LightChoicePick) => void;
}) {
  diagNoteRender("choiceWindow");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onChoose("cancel");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onChoose]);
  const options: { choice: LightChoicePick; label: string }[] = [
    { choice: "all", label: UI.lightAll },
    { choice: "bed", label: UI.lightBed },
    { choice: "sofa", label: UI.lightSofa },
    { choice: "floor", label: UI.lightFloor },
    { choice: "main", label: UI.lightMain },
  ];
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center px-5">
      <div aria-hidden className="absolute inset-0 bg-[#1d3d5c]/35" />
      <section
        role="dialog"
        aria-labelledby="light-choice-window-title"
        className="frosted-window relative w-full max-w-sm rounded-3xl border border-white/35 bg-[linear-gradient(160deg,rgba(58,92,128,0.52),rgba(36,64,96,0.46))] px-5 py-5 text-white shadow-[0_16px_44px_rgba(30,60,90,0.4)]"
      >
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/30 bg-white/15">
            <Lightbulb size={19} strokeWidth={1.6} aria-hidden />
          </span>
          <h2
            id="light-choice-window-title"
            className="text-[15px] font-light tracking-[0.06em]"
          >
            {targetOn ? UI.lightChoiceTitleOn : UI.lightChoiceTitleOff}
          </h2>
        </div>
        <div className="mt-4 flex flex-col gap-2">
          {options.map((option) => (
            <button
              key={option.choice}
              type="button"
              disabled={choosing}
              onClick={() => onChoose(option.choice)}
              className="w-full rounded-full border border-white/35 bg-white/10 px-4 py-2.5 text-[13px] font-light tracking-[0.08em] text-white transition-colors hover:bg-white/20 disabled:opacity-50"
            >
              {option.label}
            </button>
          ))}
          <button
            type="button"
            disabled={choosing}
            onClick={() => onChoose("cancel")}
            className="w-full rounded-full border border-white/60 bg-white/90 px-4 py-2.5 text-[13px] font-light tracking-[0.08em] text-[#2c4f73] shadow-[0_6px_18px_rgba(30,60,90,0.35)] transition-colors hover:bg-white disabled:opacity-50"
          >
            {UI.lightChoiceCancel}
          </button>
        </div>
        {error && (
          <p
            role="alert"
            className="mt-3 text-center text-[12px] font-light tracking-[0.03em] text-white/85"
          >
            {error}
          </p>
        )}
      </section>
    </div>
  );
});

/**
 * Measurement window + toggle chip as a memoised leaf: App
 * re-renders for speech / clock / job state, and the readout
 * must not be re-created with it — its text is written by
 * the 100ms timer straight into the <pre> (diagPreRef), so
 * this leaf re-renders only when diagOn itself flips. The
 * render count (diagWin in the readout) proves it on device.
 */
const DiagOverlay = memo(function DiagOverlay({
  diagOn,
  diagPreRef,
  diagTapAtRef,
  onToggleDiag,
  expB,
  expC,
  onToggleExperiment,
}: {
  diagOn: boolean;
  diagPreRef: RefObject<HTMLPreElement | null>;
  diagTapAtRef: RefObject<number>;
  onToggleDiag: () => void;
  // isolation experiments B/C (default off; reloadDiag.ts)
  expB: boolean;
  expC: boolean;
  onToggleExperiment: (which: "b" | "c") => void;
}) {
  diagNoteRender("diagWindow");
  // Manual three-way restart-isolation experiments (diag
  // window only, owner-pressed, never automatic; distinct
  // from the toggle experiments B/C above — see
  // runDiagExperimentA in actions.ts for the reading).
  // State lives in this leaf so App never re-renders for it.
  const [isoStatus, setIsoStatus] = useState("");
  const isoQueryClient = useQueryClient();
  const isoB = useQuery({
    queryKey: ["diagExperiment"],
    queryFn: () => api.getDiagExperiment({}),
    enabled: KEYBOARD_DIAG && diagOn,
    // no server invalidation marks this stale: enabling the
    // window (or the targeted refetch after starting B) must
    // always read the current experiment state
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data?.state === "pending" ? 2000 : false,
    notifyOnChangeProps: ["data"],
  });
  const isoBRunning = isoB.data?.state === "pending";
  const isoBPrevStateRef = useRef<string | null>(null);
  useEffect(() => {
    const state = isoB.data?.state;
    const condition = isoB.data?.condition;
    if (!state) return;
    if (
      isoBPrevStateRef.current === "pending" &&
      state === "done" &&
      condition
    ) {
      diagNoteEvent(`exp-b-save-${condition}` as const);
      setIsoStatus(UI.diagIsoDone);
    }
    isoBPrevStateRef.current = state;
  }, [isoB.data]);
  const [isoBusy, setIsoBusy] = useState(false);
  const isoBusyRef = useRef(false);
  const runIso = async (
    code:
      | "exp-a-lights"
      | "exp-a-chat-lights"
      | "exp-a-task"
      | "exp-b-none"
      | "exp-b-min"
      | "exp-b-current"
      | "exp-c-save",
    run: () => Promise<boolean>,
  ) => {
    if (isoBusyRef.current || isoBRunning) return;
    isoBusyRef.current = true;
    setIsoBusy(true);
    diagNoteEvent(code);
    setIsoStatus(UI.diagIsoRunning);
    try {
      const ok = await run();
      setIsoStatus(ok ? "" : UI.diagIsoFailed);
      if (code.startsWith("exp-b-")) {
        void isoQueryClient.refetchQueries({
          queryKey: ["diagExperiment"],
          exact: true,
        });
      }
    } catch {
      setIsoStatus(UI.diagIsoFailed);
    } finally {
      isoBusyRef.current = false;
      setIsoBusy(false);
    }
  };
  if (!KEYBOARD_DIAG) return null;
  return (
    <>
{/* keyboard diagnostic window: measured values for a
    screenshot on the real device (see keyboardDiag.ts).
    Placed from the top of the screen (just under the
    header / safe area), independent of the toggle chip's
    position, and stretched the full width inside the
    left/right safe areas with a 0.5rem margin. It stays
    in front (z-50) while open — it is the panel the user
    just asked for — with its own close button on the
    right, since at this height it can cover the chip
    underneath (the chip itself stays behind the
    right-side windows).
    The container itself is capped to the screen: its
    maxHeight subtracts the header, the top safe area and
    the 0.75rem top margin, plus the bottom safe area /
    shell bottom padding (the same max() the other
    windows use for their bottom edge) and a 0.5rem
    bottom margin, so the experiment controls plus the
    readout can never run past the bottom of the screen
    however tall their content is; the readout (and, on a
    very short screen, the controls region) scrolls
    inside instead. The height basis is 100lvh, not
    100dvh: every page layer is already pinned to 100lvh
    (theme.css, Hero), which the keyboard does not
    shrink, so the panel keeps one stable size instead
    of resizing and reflowing as the dynamic viewport
    changes — a resize here would also add exactly the
    kind of redraw this window exists to measure. */}
{KEYBOARD_DIAG && diagOn && (
  <div
    className="fixed z-50 box-border flex max-w-full min-w-0 flex-col overflow-hidden rounded-lg text-white"
    style={{
      left: "calc(var(--twsa-safe-area-inset-left, 0px) + 0.5rem)",
      right: "calc(var(--twsa-safe-area-inset-right, 0px) + 0.5rem)",
      top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 0.75rem)",
      maxHeight:
        "calc(100lvh - var(--header-height, 0px) - var(--twsa-safe-area-inset-top, 0px) - 0.75rem - max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) - 0.5rem)",
      background: "rgba(0,0,0,0.55)",
      pointerEvents: "auto",
    }}
    onPointerDown={(e) => {
      e.stopPropagation();
      diagTapAtRef.current = Date.now();
    }}
  >
    {/* Experiment controls region. Normally shown in full:
        the readout below absorbs the container's height
        cap first (its flexShrink is far larger), so this
        region only shrinks — and then scrolls internally,
        with the toggles at its top still reachable — on a
        screen too short for the controls alone (landscape
        and the like). The close button is positioned
        outside this region, so it never scrolls away. The
        pr-9 on the rows inside keeps every label clear of
        that button. */}
    <div className="min-h-0 min-w-0 max-w-full overflow-y-auto overscroll-contain">
    {/* isolation experiment toggles (default off, reversible;
        state persists across a same-session reboot and is
        journalled — see reloadDiag.ts). Small, inside the
        measurement window only; normal UI is untouched. */}
    <div className="flex min-w-0 max-w-full flex-wrap gap-1.5 px-2 pt-1.5 pr-9">
      {(
        [
          ["b", expB, UI.diagExpB],
          ["c", expC, UI.diagExpC],
        ] as const
      ).map(([which, on, label]) => (
        <button
          key={which}
          type="button"
          tabIndex={-1}
          aria-pressed={on}
          aria-label={label}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            diagTapAtRef.current = Date.now();
            onToggleExperiment(which);
          }}
          className={`min-h-0 min-w-0 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] rounded-full border px-2 py-0.5 font-mono text-[10px] leading-[1.4] ${
            on
              ? "border-amber-200/80 bg-amber-300/30 text-amber-50"
              : "border-white/40 bg-black/40 text-white/85"
          }`}
        >
          {label}: {on ? "ON" : "OFF"}
        </button>
      ))}
    </div>
    {isoB.data?.available && (
      <div className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] px-2 pt-1 pr-9 font-mono text-[10px] leading-[1.4] text-white/85">
        <div className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">{UI.diagIsoTitle}</div>
        <div className="mt-0.5 flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">{UI.diagIsoA}:</span>
          {(
            [
              ["lights", "exp-a-lights", UI.diagIsoALights],
              ["chat-lights", "exp-a-chat-lights", UI.diagIsoAChatLights],
              ["task", "exp-a-task", UI.diagIsoATask],
            ] as const
          ).map(([combo, code, label]) => (
            <button
              key={combo}
              type="button"
              tabIndex={-1}
              aria-label={label}
              disabled={isoBRunning || isoBusy}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                diagTapAtRef.current = Date.now();
                void runIso(code, async () =>
                  (await api.runDiagExperimentA({ combo })).ok,
                );
              }}
              className="min-h-0 min-w-0 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] rounded-full border border-white/40 bg-black/40 px-2 py-0.5 text-white/85 disabled:opacity-40"
            >
              {label}
            </button>
          ))}
          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-white/60">{UI.diagIsoANote}</span>
        </div>
        <div className="mt-0.5 flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">{UI.diagIsoB}:</span>
          {(
            [
              ["none", "exp-b-none", UI.diagIsoBNone],
              ["min", "exp-b-min", UI.diagIsoBMin],
              ["current", "exp-b-current", UI.diagIsoBCurrent],
            ] as const
          ).map(([condition, code, label]) => (
            <button
              key={condition}
              type="button"
              tabIndex={-1}
              aria-label={label}
              disabled={isoBRunning || isoBusy}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                diagTapAtRef.current = Date.now();
                void runIso(code, async () =>
                  (await api.startDiagExperimentB({ condition })).started,
                );
              }}
              className="min-h-0 min-w-0 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] rounded-full border border-white/40 bg-black/40 px-2 py-0.5 text-white/85 disabled:opacity-40"
            >
              {label}
            </button>
          ))}
          {isoBRunning && <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">{UI.diagIsoRunning}</span>}
        </div>
        <div className="mt-0.5 flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <button
            type="button"
            tabIndex={-1}
            aria-label={UI.diagIsoC}
            disabled={isoBRunning || isoBusy}
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              diagTapAtRef.current = Date.now();
              void runIso("exp-c-save", async () =>
                (await api.runDiagExperimentC({})).ok,
              );
            }}
            className="min-h-0 min-w-0 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] rounded-full border border-white/40 bg-black/40 px-2 py-0.5 text-white/85 disabled:opacity-40"
          >
            {UI.diagIsoC}
          </button>
          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-white/60">{UI.diagIsoCNote}</span>
          {isoStatus && <span aria-live="polite" className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">{isoStatus}</span>}
        </div>
      </div>
    )}
    </div>
    {/* Readout: takes whatever height the container's cap
        leaves after the controls and scrolls internally
        (min-h-0 + flex-1), instead of carrying its own
        maxHeight that did not subtract the controls above
        it. flexShrink is deliberately far larger than the
        controls region's default 1, so this readout
        absorbs the cap first and the controls stay fully
        shown; they only shrink and scroll once the readout
        has already collapsed on a very short screen.
        pr-9 keeps the text clear of the close button. */}
    <pre
      ref={diagPreRef}
      aria-hidden
      className="min-h-0 min-w-0 max-w-full flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap break-all px-2 py-1.5 pr-9 font-mono text-[10px] leading-[1.45]"
      style={{ flexShrink: 100 }}
    />
    <button
      type="button"
      tabIndex={-1}
      aria-label={UI.diagCloseAria}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggleDiag();
      }}
      className="absolute right-1 top-1 z-10 flex h-7 w-7 min-h-0 max-w-full shrink-0 items-center justify-center rounded-full border border-white/40 bg-black/55 text-white"
    >
      <X size={14} strokeWidth={1.5} aria-hidden />
    </button>
  </div>
)}

{/* keyboard diagnostic toggle chip: on the left, under the
    clock and the weather line/button (which end by
    10.625rem, so 11.5rem keeps a clear gap), aligned with
    their left edge. It sits behind the windows the
    right-side buttons open (z-[5]: above the room, below
    the right column z-10 and the light / approval windows
    z-30), so an open window is never poked through by the
    chip. Pointerdown is preventDefaulted so tapping it
    never blurs the talk input or focuses anything; the
    readout itself is the fixed panel at the top of the
    screen (see above). */}
{KEYBOARD_DIAG && (
  <button
    type="button"
    tabIndex={-1}
    aria-pressed={diagOn}
    aria-label={UI.diagToggleAria}
    onPointerDown={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onToggleDiag();
    }}
    className="fixed left-5 z-[5] flex h-[22px] min-h-0 w-10 items-center justify-center rounded-full border border-white/40 bg-black/55 text-[10px] font-light tracking-[0.08em] text-white"
    style={{
      top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 11.5rem)",
    }}
  >
    {diagOn ? UI.diagChipOn : UI.diagChipOff}
  </button>
)}
    </>
  );
});

export function App() {
  diagNoteRender("app");
  const heroRef = useRef<HeroHandle>(null);
  const [now, setNow] = useState(() => new Date());
  const [hintVisible, setHintVisible] = useState(true);
  const [talkInput, setTalkInput] = useState("");
  const [talkError, setTalkError] = useState("");
  const [talkPending, setTalkPending] = useState(false);
  const talkPendingRef = useRef(false);
  // The talk request whose ["talkReply", requestId] query the
  // TalkReplyWatcher leaf observes (waiting-only long poll;
  // see TalkReplyData). Kept on the latest request after it
  // settles: its re-issue interval is off then, and a chat light
  // job finishing after the reply locally refetches exactly
  // this query (onLightJobFinished) so its timings span
  // closes without polling at rest.
  const [talkReplyWatchId, setTalkReplyWatchId] = useState<number | null>(
    null,
  );
  const talkReplyWatchIdRef = useRef<number | null>(null);
  talkReplyWatchIdRef.current = talkReplyWatchId;
  // Approval guidance window: the background agent reports via
  // reportTalkAwaitingApproval / reportLightAwaitingApproval
  // immediately *before* an operation that may raise a
  // permission card in the main chat (while the card waits, the
  // agent is blocked inside the operation and cannot report),
  // and clears the report as soon as that operation returns.
  // The window opens only once the report is older than its
  // grace (APPROVAL_GRACE_MS, or LIGHT_APPROVAL_GRACE_MS for
  // a manual light job / a light operation inside a talk)
  // *by the server clock*
  // (serverNow − awaitingApprovalAt), so an operation that
  // needed no approval and finished quickly never shows it, a
  // slow first poll or a page reopen shows it at once instead
  // of restarting the grace period, and it closes by itself
  // when the final result returns, or manually — a manual
  // close is remembered per request so updates do not
  // reopen it.
  // source: which job the guidance is for (a talk reply, or a
  // light operation / discovery / sync); id: its request id
  const [approvalWindow, setApprovalWindow] = useState<{
    source: "talk" | "light";
    id: number;
  } | null>(null);
  // Light choice window: a chat light request whose target
  // circuit was ambiguous waits in the DB (see actions.ts);
  // this mirrors that stored wait for display. Set from the
  // talkToCharacter response, getTalkReply snapshots, and
  // getPendingTalk on reopen; cleared when the pick/cancel
  // lands, the request finishes, or it expires/is superseded.
  const [lightChoice, setLightChoice] = useState<{
    requestId: number;
    targetOn: boolean;
  } | null>(null);
  const [lightChoosing, setLightChoosing] = useState(false);
  const [lightChoiceError, setLightChoiceError] = useState("");
  const lightChoiceRef = useRef(lightChoice);
  lightChoiceRef.current = lightChoice;
  const lightChoosingRef = useRef(false);
  const approvalDismissedRef = useRef<string | null>(null);
  const approvalTimerRef = useRef<number | null>(null);
  const approvalCandidateRef = useRef<string | null>(null);
  // grace the standing candidate timer was set with, so a
  // report upgraded to a light operation mid-wait (talk
  // 5s → light 15s) reschedules instead of firing at 5s
  const approvalCandidateGraceRef = useRef<number | null>(null);
  const approvalWindowRef = useRef(approvalWindow);
  approvalWindowRef.current = approvalWindow;
  const cancelApprovalCandidate = (
    source?: "talk" | "light",
    id?: number,
  ) => {
    if (
      source !== undefined &&
      approvalCandidateRef.current !== `${source}:${id}`
    ) {
      return;
    }
    if (approvalTimerRef.current !== null) {
      window.clearTimeout(approvalTimerRef.current);
      approvalTimerRef.current = null;
    }
    approvalCandidateRef.current = null;
    approvalCandidateGraceRef.current = null;
  };
  const scheduleApprovalWindow = (
    source: "talk" | "light",
    id: number,
    reportedAt?: string | null,
    serverNow?: string | null,
    graceMs: number = APPROVAL_GRACE_MS,
  ) => {
    const key = `${source}:${id}`;
    if (approvalDismissedRef.current === key) return;
    // same candidate with the same grace: already counting.
    // A different grace (a talk report upgraded to a light
    // operation) falls through and reschedules from the
    // server report time with the new grace.
    if (
      approvalCandidateRef.current === key &&
      approvalCandidateGraceRef.current === graceMs
    )
      return;
    const open = approvalWindowRef.current;
    if (open?.source === source && open.id === id) return;
    // Remaining grace from the server timestamps; without them
    // (should not happen) fall back to the full grace period.
    let remainingMs = graceMs;
    if (reportedAt && serverNow) {
      const elapsedMs =
        new Date(serverNow).getTime() - new Date(reportedAt).getTime();
      if (Number.isFinite(elapsedMs)) {
        remainingMs = Math.max(0, graceMs - elapsedMs);
      }
    }
    cancelApprovalCandidate();
    if (remainingMs <= 0) {
      // the report is already older than the grace period (slow
      // first poll / page reopened): show it now, do not make
      // the user wait through a second grace period
      setApprovalWindow({ source, id });
      return;
    }
    approvalCandidateRef.current = key;
    approvalCandidateGraceRef.current = graceMs;
    approvalTimerRef.current = window.setTimeout(() => {
      approvalTimerRef.current = null;
      approvalCandidateRef.current = null;
      approvalCandidateGraceRef.current = null;
      if (approvalDismissedRef.current !== key) {
        setApprovalWindow({ source, id });
      }
    }, remainingMs);
  };
  const clearApprovalWindow = (source: "talk" | "light", id: number) => {
    cancelApprovalCandidate(source, id);
    if (approvalDismissedRef.current === `${source}:${id}`) {
      approvalDismissedRef.current = null;
    }
    setApprovalWindow((current) =>
      current?.source === source && current.id === id ? null : current,
    );
  };
  // Latest schedule/clear for the memoised LightJobWatcher
  // callbacks, so the watcher never re-subscribes on App renders
  const scheduleApprovalRef = useRef(scheduleApprovalWindow);
  scheduleApprovalRef.current = scheduleApprovalWindow;
  const clearApprovalRef = useRef(clearApprovalWindow);
  clearApprovalRef.current = clearApprovalWindow;
  // The last pointerdown-handled tap (send / close). Sending hides
  // the pill in the pointerdown itself, so the click that trails
  // the tap can land on whatever the pill was covering — the light
  // button sits at the same right edge and opened its window that
  // way. The root's click capture below swallows a trailing click
  // at (nearly) the same spot; a genuine later tap elsewhere, or
  // after the window, is untouched.
  const pointerHandledRef = useRef({ at: 0, x: 0, y: 0 });
  // chat open/close: the chatPhase reducer is the single source of
  // truth (see its comment). Normally only the round chat button
  // shows at the bottom right, with the always-mounted talk input
  // laid transparently over it so the tap focuses the input
  // directly; the pill bar replaces that resting box only once
  // the opening timer commits (lift resolved once, then fixed),
  // and sending/closing/blur returns through closing to the button.
  const [chat, dispatchChat] = useReducer(chatReducer, CHAT_CLOSED);
  const chatPhase = chat.phase;
  // opening from closed keeps the resting 56x76 box (lift 0, pill
  // hidden); opening back from closing brings the pill straight
  // back at its held lift. Closing itself never shows the pill:
  // the moment the chat closes (send / close button / Escape /
  // blur) the resting button is back and the room anchor clears,
  // so nothing lingers on screen while the closing timer runs.
  const pillVisible =
    chatPhase === "open" ||
    (chatPhase === "opening" && chat.liftPx > 0);
  // PC width: the bar is always open at the bottom (see
  // useWideLayout); the phase machine only runs below 768px
  const isWide = useWideLayout();
  const isWideRef = useRef(isWide);
  isWideRef.current = isWide;
  const barVisible = isWide || pillVisible;
  const talkInputRef = useRef<HTMLInputElement>(null);
  const talkBarRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // measured pill-bar height, for the desk-anchor screen position
  const [talkBarH, setTalkBarH] = useState(56);
  // Phase mirrors updated synchronously by the dispatch wrapper
  // below, in the same tick as the action — never by an effect
  // after render. Rapid open/close used to race the effect-synced
  // phaseRef: a focus/blur handler read a stale phase, took the
  // wrong branch, and the machine wedged with no pill.
  const chatRef = useRef<ChatState>(CHAT_CLOSED);
  const phaseRef = useRef<ChatPhase>("closed");
  const phaseSinceRef = useRef(Date.now());
  const closedAtRef = useRef(0);
  const openedAtRef = useRef(0);
  const pointerOpenAtRef = useRef(0);
  // keyboard diagnostic readout (see keyboardDiag.ts): off by
  // default; only an explicitly saved ON ("1", from the toggle
  // chip) turns it on
  const [diagOn, setDiagOn] = useState<boolean>(() => {
    if (!KEYBOARD_DIAG) return false;
    try {
      return localStorage.getItem(KEYBOARD_DIAG_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const diagOnRef = useRef(diagOn);
  diagOnRef.current = diagOn;
  // isolation experiments B/C: default off, restored from
  // sessionStorage so the condition survives a reboot
  const [expB, setExpB] = useState<boolean>(() => diagExperimentOn("b"));
  const [expC, setExpC] = useState<boolean>(() => diagExperimentOn("c"));
  const onToggleExperiment = useCallback(
    (which: "b" | "c") => {
      const next = which === "b" ? !expB : !expC;
      diagSetExperiment(which, next);
      if (which === "b") setExpB(next);
      else setExpC(next);
    },
    [expB, expC],
  );
  const diagPreRef = useRef<HTMLPreElement>(null);
  const diagTapAtRef = useRef(0);
  // latest talk round-trip timings for the diagnostic readout
  // (refs, so updating them never re-renders the room; the diag
  // timer below reads them into the readout text)
  const talkTimingsRef = useRef<TalkTimings | null>(null);
  const lightJobTimingsRef = useRef<LightJobTimings | null>(null);
  const onLightJobTimings = useCallback((timings: LightJobTimings | null) => {
    lightJobTimingsRef.current = timings;
  }, []);
  const talkClientTotalMsRef = useRef<number | null>(null);
  const talkSentAtMsRef = useRef<number | null>(null);
  // commit-open / closed counts for the diagnostic peak line
  const opensRef = useRef(0);
  const closesRef = useRef(0);
  // Single dispatch path: compute the next state, sync every ref
  // mirror immediately, then hand the action to React.
  const dispatch = (action: ChatAction) => {
    const prev = chatRef.current;
    const next = chatReducer(prev, action);
    if (next !== prev) {
      chatRef.current = next;
      phaseRef.current = next.phase;
      phaseSinceRef.current = Date.now();
      if (next.phase === "open" && prev.phase !== "open") {
        openedAtRef.current = Date.now();
        opensRef.current += 1;
      }
      if (next.phase === "closed" && prev.phase !== "closed") {
        closedAtRef.current = Date.now();
        closesRef.current += 1;
      }
      if (next.phase === "opening") diagResetJitter();
      diagUpdate({
        phase: next.phase,
        liftPx: next.liftPx,
        liftSource: next.liftSource ?? "none",
      });
      diagEvent(`${prev.phase}->${next.phase}`);
    }
    dispatchChat(action);
  };
  // Crossing the wide boundary on resize: entering wide drops any
  // mobile open/closing state at once (reset, so the input is not
  // blurred and no keyboard lift is left behind); leaving wide
  // with the input still focused opens the pill like a tap, so a
  // focused input never sits transparent over the round button.
  const prevWideRef = useRef(isWide);
  useEffect(() => {
    if (prevWideRef.current === isWide) return;
    prevWideRef.current = isWide;
    if (isWide) {
      if (phaseRef.current !== "closed") dispatch({ type: "reset" });
    } else if (document.activeElement === talkInputRef.current) {
      pointerOpenAtRef.current = Date.now();
      dispatch({ type: "pointer-open" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWide]);
  const queryClient = useQueryClient();
  // Waiting-loop plumbing for the waiting-only talkReply
  // long poll: the watcher (and each loop's own fetch)
  // publish snapshots here, and a loop waiting for the next
  // state change is woken with the fresh snapshot. A waiter
  // only resolves for a snapshot newer than the one it
  // already evaluated (identity check), or with null after
  // its bounded wake-up timeout, in which case the loop
  // fetches once itself — joining the watcher's in-flight
  // hold on the same query key, never a second long poll —
  // so even a wedged watcher never wedges the "…" bubble.
  const talkReplyWaitersRef = useRef(
    new Map<number, Set<(data: TalkReplyData | null) => void>>(),
  );
  // Requests whose agent-route reply landing already
  // refetched the history once (below), so repeated done
  // snapshots never refetch it again.
  const talkHistoryRefetchedRef = useRef(new Set<number>());
  const notifyTalkReply = useCallback(
    (requestId: number, data: TalkReplyData) => {
      if (data.timings) talkTimingsRef.current = data.timings;
      // A background-agent reply is a silent write-back: no
      // server invalidation reaches the history, so when the
      // talkReply long poll first observes it landed,
      // refetch exactly the chat-history query locally (a
      // no-op while its window is closed; reopening fetches
      // fresh). Foreground routes (inference / fast /
      // choice) already invalidated the history from the
      // server at save time, so they must not refetch again
      // here — one change, one history fetch. The reply
      // stays masked as "…" until playback starts either way.
      if (
        data.state === "done" &&
        data.timings?.route === "agent" &&
        !talkHistoryRefetchedRef.current.has(requestId)
      ) {
        talkHistoryRefetchedRef.current.add(requestId);
        diagNoteLocalRefetch("history");
        void queryClient.refetchQueries({
          queryKey: ["chatHistory"],
          exact: true,
        });
      }
      const waiters = talkReplyWaitersRef.current.get(requestId);
      if (!waiters) return;
      for (const wake of [...waiters]) wake(data);
    },
    [queryClient],
  );
  const fetchTalkReply = useCallback(
    async (requestId: number): Promise<TalkReplyData> => {
      const data = await queryClient.fetchQuery({
        queryKey: ["talkReply", requestId],
        queryFn: async () => { await diagExperimentBGate("talk"); diagNoteFetch("talk"); return api.getTalkReply({ requestId, waitMs: talkReplyWaiting(queryClient.getQueryData<TalkReplyData>(["talkReply", requestId])) ? LONG_POLL_WAIT_MS : 0 }); },
        // always read the server's latest state (the watcher's
        // staleTime Infinity must not serve a cached snapshot
        // here); an in-flight watcher long poll is deduped by
        // the query cache, so this never double-fetches and
        // never starts a second hold for the same request
        staleTime: 0,
      });
      notifyTalkReply(requestId, data);
      return data;
    },
    [queryClient, notifyTalkReply],
  );
  // No local history refetch for playback start: marking it
  // is a foreground action and the server invalidates
  // talkReply + chatHistory as one event, so a local refetch
  // here would only double-fire the history fetch.
  const waitTalkReplyChange = useCallback(
    (
      requestId: number,
      after: TalkReplyData | null,
      timeoutMs: number,
    ): Promise<TalkReplyData | null> =>
      new Promise((resolve) => {
        let waiters = talkReplyWaitersRef.current.get(requestId);
        if (!waiters) {
          waiters = new Set();
          talkReplyWaitersRef.current.set(requestId, waiters);
        }
        const timer = window.setTimeout(() => {
          waiters.delete(wake);
          resolve(null);
        }, Math.max(0, timeoutMs));
        const wake = (data: TalkReplyData | null) => {
          // the snapshot already evaluated (e.g. the watcher
          // echoing this loop's own fetch) is not a change
          if (data !== null && data === after) return;
          window.clearTimeout(timer);
          waiters.delete(wake);
          resolve(data);
        };
        waiters.add(wake);
      }),
    [],
  );
  // Window open state survives a host-side webview reload
  // (e.g. returning from approving a HomeKit permission card
  // in the main chat): sessionStorage restores the window the
  // user left open, so the screen comes back as it was
  // instead of looking like a full reload to the bare room.
  // Only a recent state is restored; a fresh visit starts
  // with both windows closed.
  const restoredWindow = (key: string): boolean => {
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return false;
      const at = Number(raw);
      return Number.isFinite(at) && Date.now() - at < 30 * 60 * 1000;
    } catch {
      return false;
    }
  };
  // chat history window open/closed; the window itself (a leaf
  // component above) owns the history query
  const [historyOpen, setHistoryOpen] = useState(() =>
    restoredWindow("home-history-open"),
  );
  // ---- lights: four room circuits + HomeKit real link ----
  // The room state lives here and flows into the 3D scene; the
  // server copy (owner only) is the durable one and also carries
  // the real-link toggle, the HomeKit links, and bidirectional
  // sync results, which flow back into the room. Non-owners only
  // switch the room locally.
  const [lightOpen, setLightOpen] = useState(() =>
    restoredWindow("home-light-open"),
  );
  useEffect(() => {
    try {
      if (lightOpen)
        sessionStorage.setItem("home-light-open", String(Date.now()));
      else sessionStorage.removeItem("home-light-open");
      if (historyOpen)
        sessionStorage.setItem("home-history-open", String(Date.now()));
      else sessionStorage.removeItem("home-history-open");
    } catch {
      // storage is optional
    }
  }, [lightOpen, historyOpen]);
  // Reload-diagnostic journal: window open/close transitions
  // (codes + times only, see reloadDiag.ts). Watching the
  // states here catches every path — toggle, auto-close on
  // send/finish, restored-then-closed — without touching the
  // leaves' props; the initial (possibly restored) state is
  // the baseline, not an event. No state is written, so this
  // cannot itself cause a render.
  const journalWindowsRef = useRef({
    light: lightOpen,
    history: historyOpen,
    approval: approvalWindow !== null,
    choice: lightChoice !== null,
    diag: diagOn,
  });
  useEffect(() => {
    const prev = journalWindowsRef.current;
    const next = {
      light: lightOpen,
      history: historyOpen,
      approval: approvalWindow !== null,
      choice: lightChoice !== null,
      diag: diagOn,
    };
    if (next.light !== prev.light)
      diagNoteEvent(next.light ? "win-light-open" : "win-light-close");
    if (next.history !== prev.history)
      diagNoteEvent(
        next.history ? "win-history-open" : "win-history-close",
      );
    if (next.approval !== prev.approval)
      diagNoteEvent(
        next.approval ? "win-approval-open" : "win-approval-close",
      );
    if (next.choice !== prev.choice)
      diagNoteEvent(next.choice ? "win-choice-open" : "win-choice-close");
    if (next.diag !== prev.diag)
      diagNoteEvent(next.diag ? "win-diag-open" : "win-diag-close");
    journalWindowsRef.current = next;
  }, [lightOpen, historyOpen, approvalWindow, lightChoice, diagOn]);
  // character voice toggle: the choice is remembered on
  // this device; the ref lets the light toggles and speak()
  // check it without stale closures. Declared here, before
  // the light toggles, because a light tap must know
  // synchronously (inside the gesture) whether to prime
  // the audio and ask the server for the fixed line.
  const [voiceOn, setVoiceOn] = useState<boolean>(() =>
    readVoicePreference(),
  );
  const voiceOnRef = useRef(voiceOn);
  // Light-button on/off fixed line, spoken exactly like a
  // chat fixed reply (see saveButtonLightVoice in
  // actions.ts): begin() runs inside the tap gesture —
  // new voice session (the latest operation wins over any
  // earlier reply voice), audio/device-voice priming, "…"
  // bubble — and returns the session; settle() then waits
  // on the talkReply long poll for the saved line + voice
  // and plays it through the same speakTalkResult path.
  // cancel() supersedes a still-pending/playing button
  // line when a later toggle speaks nothing (voice off /
  // lights unavailable), so a stale line never plays late
  // and "…" never lingers; a later speaking toggle
  // supersedes through begin()'s new session instead. The
  // handlers are assigned below, once the talk wait/play
  // helpers exist (the resumeTalkRef pattern).
  const buttonLightVoiceRef = useRef<{
    begin: () => number;
    settle: (talkRequestId: number | null, session: number) => void;
    cancel: () => void;
  } | null>(null);
  // the live button line's session / talk row, so a
  // non-speaking toggle can supersede exactly it
  const buttonVoiceSessionRef = useRef<number | null>(null);
  const buttonVoiceRequestIdRef = useRef<number | null>(null);
  const [roomLights, setRoomLights] = useState<RoomLights>({
    bed: true,
    sofa: true,
    floor: true,
    main: true,
  });
  const roomLightsRef = useRef(roomLights);
  roomLightsRef.current = roomLights;
  // a just-toggled circuit must not be reverted by a server read
  // that started before the toggle was saved
  const lastLocalLightAtRef = useRef(0);
  const [lightNote, setLightNote] = useState("");
  // App subscribes to the split config/room queries through
  // reference-stable selects (only the fields the sync timer
  // and the room need); the light window owns the full config
  // subscription and the LightJobWatcher leaf owns job
  // polling, so accessory/link/job changes re-render those
  // leaves alone instead of the whole page.
  const lightConfigQuery = useQuery({
    queryKey: LIGHT_CONFIG_KEY,
    queryFn: async () => { await diagExperimentBGate("config"); diagNoteFetch("config"); return api.getLightConfig({}); },
    select: selectLightConfigForApp,
    notifyOnChangeProps: ["data"],
  });
  const lightConfig = lightConfigQuery.data;
  const lightRoomQuery = useQuery({
    queryKey: LIGHT_ROOM_KEY,
    queryFn: async () => { await diagExperimentBGate("room"); diagNoteFetch("room"); return api.getLightRoom({}); },
    select: selectLightRoomForApp,
    notifyOnChangeProps: ["data"],
  });
  const lightRoom = lightRoomQuery.data;
  const lightsAvailable = lightConfig?.available ?? false;
  useEffect(() => {
    if (!lightRoom?.available) return;
    if (Date.now() - lastLocalLightAtRef.current < 4000) return;
    const next = lightRoom.circuitsOn;
    setRoomLights((prev) =>
      prev.bed === next.bed &&
      prev.sofa === next.sofa &&
      prev.floor === next.floor &&
      prev.main === next.main
        ? prev
        : { ...next },
    );
  }, [lightRoom]);
  // WebGL quality hold: while a window is open or a light job
  // runs, the room must not step its quality tier (that
  // reallocates the drawing buffer — a whole-room flicker that
  // reads as a reload). Held through refs + the Hero handle,
  // so job transitions never re-render App.
  const qualityHoldRef = useRef({ window: false, job: false });
  const applyQualityHold = useCallback(() => {
    heroRef.current?.setQualityHold(
      qualityHoldRef.current.window || qualityHoldRef.current.job,
    );
  }, []);
  useEffect(() => {
    qualityHoldRef.current.window =
      lightOpen ||
      historyOpen ||
      approvalWindow !== null ||
      lightChoice !== null;
    applyQualityHold();
  }, [lightOpen, historyOpen, approvalWindow, lightChoice, applyQualityHold]);
  const onLightJobPendingChange = useCallback(
    (pending: boolean) => {
      if (qualityHoldRef.current.job !== pending) {
        qualityHoldRef.current.job = pending;
        applyQualityHold();
      }
    },
    [applyQualityHold],
  );
  const setRoomLightMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: (v: {
      circuit: RoomLightCircuit;
      on: boolean;
      // voice session begun in the tap gesture for an
      // on/off fixed line; null = no line (voice off or
      // lights unavailable)
      voiceSession: number | null;
    }) =>
      api.setRoomLight({
        circuit: v.circuit,
        on: v.on,
        lang: LANG,
        voiceOn: v.voiceSession !== null,
      }),
    onSuccess: (result, variables) => {
      // partial update from the mutation result alone: the room
      // was already flipped optimistically, and a started job
      // seeds the small job query the watcher polls
      seedLightRoom(queryClient, roomLightsRef.current);
      if (result.realStatus === "pending" && result.requestId !== null) {
        seedLightJobPending(queryClient, {
          requestId: result.requestId,
          kind: "set",
          circuit: variables.circuit,
          auto: false,
          awaitingApproval: false,
          awaitingApprovalAt: null,
          startedAt: new Date().toISOString(),
          approvalClearedAt: null,
          startToApprovalMs: null,
          approvalToClearMs: null,
        });
      } else if (result.realStatus === "busy") {
        diagNoteLocalRefetch("job");
        void queryClient.invalidateQueries({ queryKey: LIGHT_JOB_KEY, exact: true });
        setLightNote(UI.lightBusy);
      } else if (result.realStatus === "failed")
        setLightNote(UI.lightStartFailed);
      else if (result.realStatus === "no-links")
        setLightNote(UI.lightNoLinksHint);
      // the on/off fixed line (when one was saved):
      // wait/play it through the chat reply path; a null id
      // drops the "…" the tap put up
      if (variables.voiceSession !== null)
        buttonLightVoiceRef.current?.settle(
          result.talkRequestId,
          variables.voiceSession,
        );
    },
    onError: (_error, variables) => {
      setLightNote(UI.lightStartFailed);
      if (variables.voiceSession !== null)
        buttonLightVoiceRef.current?.settle(
          null,
          variables.voiceSession,
        );
    },
  });
  // Decide the fixed-line voice for one toggle, inside the
  // tap gesture: switching on or off with the voice on
  // (and the lights available — a non-owner's local-only
  // toggle speaks nothing) begins a session and primes the
  // audio so the generated line can play when it arrives;
  // the new session supersedes any earlier button line
  // still pending or playing (rapid on→off / off→on), so
  // it never speaks late. Voice off (or lights
  // unavailable) begins nothing, shows no extra bubble,
  // and cancels any earlier button line so its "…" or
  // playback cannot outlive this toggle.
  const buttonLightVoiceSession = (): number | null => {
    if (!lightsAvailable || !voiceOnRef.current) {
      buttonLightVoiceRef.current?.cancel();
      return null;
    }
    return buttonLightVoiceRef.current?.begin() ?? null;
  };
  const toggleLightImpl = (circuit: RoomLightCircuit) => {
    diagNoteLightOpStart(`${UI.lightJobTimingSet}:${circuit}`);
    const on = !roomLightsRef.current[circuit];
    lastLocalLightAtRef.current = Date.now();
    setRoomLights((prev) => ({ ...prev, [circuit]: on }));
    setLightNote("");
    const voiceSession = buttonLightVoiceSession();
    if (lightsAvailable) {
      setRoomLightMut.mutate({ circuit, on, voiceSession });
    }
  };
  const toggleLightRef = useRef(toggleLightImpl);
  toggleLightRef.current = toggleLightImpl;
  const toggleLight = useCallback(
    (circuit: RoomLightCircuit) => toggleLightRef.current(circuit),
    [],
  );
  // Master switch: every circuit at once. All on → all off;
  // anything else (all off, or mixed) → all on. With real link
  // on, the server sets every linked HomeKit light in one job.
  const setAllRoomLightsMut = useMutation({
    // partial updates only: opt out of the SDK mutation cache
    // marking every query stale on success (that made the next
    // observer mount refetch unrelated windows)
    meta: { skipAutoInvalidate: true },
    mutationFn: (v: { on: boolean; voiceSession: number | null }) =>
      api.setAllRoomLights({
        on: v.on,
        lang: LANG,
        voiceOn: v.voiceSession !== null,
      }),
    onSuccess: (result, variables) => {
      seedLightRoom(queryClient, roomLightsRef.current);
      if (result.realStatus === "pending" && result.requestId !== null) {
        seedLightJobPending(queryClient, {
          requestId: result.requestId,
          kind: "set",
          circuit: null,
          auto: false,
          awaitingApproval: false,
          awaitingApprovalAt: null,
          startedAt: new Date().toISOString(),
          approvalClearedAt: null,
          startToApprovalMs: null,
          approvalToClearMs: null,
        });
      } else if (result.realStatus === "busy") {
        diagNoteLocalRefetch("job");
        void queryClient.invalidateQueries({ queryKey: LIGHT_JOB_KEY, exact: true });
        setLightNote(UI.lightBusy);
      } else if (result.realStatus === "failed")
        setLightNote(UI.lightStartFailed);
      else if (result.realStatus === "no-links")
        setLightNote(UI.lightNoLinksHint);
      if (variables.voiceSession !== null)
        buttonLightVoiceRef.current?.settle(
          result.talkRequestId,
          variables.voiceSession,
        );
    },
    onError: (_error, variables) => {
      setLightNote(UI.lightStartFailed);
      if (variables.voiceSession !== null)
        buttonLightVoiceRef.current?.settle(
          null,
          variables.voiceSession,
        );
    },
  });
  const allLightsOn =
    roomLights.bed && roomLights.sofa && roomLights.floor && roomLights.main;
  const anyLightOn =
    roomLights.bed || roomLights.sofa || roomLights.floor || roomLights.main;
  const toggleAllLightsImpl = () => {
    diagNoteLightOpStart(`${UI.lightJobTimingSet}:all`);
    const on = !allLightsOn;
    lastLocalLightAtRef.current = Date.now();
    setRoomLights({ bed: on, sofa: on, floor: on, main: on });
    setLightNote("");
    const voiceSession = buttonLightVoiceSession();
    if (lightsAvailable) {
      setAllRoomLightsMut.mutate({ on, voiceSession });
    }
  };
  const toggleAllLightsRef = useRef(toggleAllLightsImpl);
  toggleAllLightsRef.current = toggleAllLightsImpl;
  const toggleAllLights = useCallback(
    () => toggleAllLightsRef.current(),
    [],
  );
  // Chat light routes (fast route + choice pick): seed the
  // room/job queries from the action result alone — the same
  // partial update the light button makes, so a chat switch
  // never refetches config/history/task status or reloads.
  // A started real-light job seeds the small job query the
  // watcher polls (approval guidance and the failure note
  // then work exactly as for a button toggle); busy/failed/
  // no-links surface in the light window note, and the saved
  // reply already worded them honestly.
  const applyChatLightOutcome = (outcome: {
    room: RoomLights | null;
    realStatus: string | null;
    lightJobRequestId: number | null;
    lightJobCircuit: RoomLightCircuit | null;
  }) => {
    diagNoteLightOpStart(
      `${UI.lightJobTimingSet}:chat:${outcome.lightJobCircuit ?? "all"}`,
    );
    if (outcome.room) {
      lastLocalLightAtRef.current = Date.now();
      const room = outcome.room;
      // same circuits as already shown: keep the reference so
      // App / Hero do not re-render for a no-change outcome
      setRoomLights((prev) =>
        prev.bed === room.bed &&
        prev.sofa === room.sofa &&
        prev.floor === room.floor &&
        prev.main === room.main
          ? prev
          : room,
      );
      seedLightRoom(queryClient, room);
    }
    if (
      outcome.realStatus === "pending" &&
      outcome.lightJobRequestId !== null
    ) {
      seedLightJobPending(queryClient, {
        requestId: outcome.lightJobRequestId,
        kind: "set",
        circuit: outcome.lightJobCircuit,
        auto: false,
        awaitingApproval: false,
        awaitingApprovalAt: null,
        startedAt: new Date().toISOString(),
        approvalClearedAt: null,
        startToApprovalMs: null,
        approvalToClearMs: null,
      });
    } else if (outcome.realStatus === "busy") {
      diagNoteLocalRefetch("job");
      void queryClient.invalidateQueries({ queryKey: LIGHT_JOB_KEY, exact: true });
      setLightNote(UI.lightBusy);
    } else if (outcome.realStatus === "failed")
      setLightNote(UI.lightStartFailed);
    else if (outcome.realStatus === "no-links")
      setLightNote(UI.lightNoLinksHint);
  };
  const applyChatLightOutcomeRef = useRef(applyChatLightOutcome);
  applyChatLightOutcomeRef.current = applyChatLightOutcome;
  // Pick (or cancel) in the light choice window. The reply
  // itself arrives through the waiting talkReply loop as
  // usual; this only runs the operation, seeds room/job, and
  // closes the window. An expired/superseded pick operates
  // nothing server-side and just closes; a transport failure
  // keeps the window open with a retry note.
  const chooseLightChoice = useCallback(
    async (choice: LightChoicePick) => {
      const current = lightChoiceRef.current;
      if (!current || lightChoosingRef.current) return;
      lightChoosingRef.current = true;
      setLightChoosing(true);
      setLightChoiceError("");
      try {
        const result = await api.chooseTalkLight({
          requestId: current.requestId,
          choice,
        });
        if (result.status === "ok" || result.status === "cancelled") {
          applyChatLightOutcomeRef.current(result);
          setLightChoice((prev) =>
            prev?.requestId === current.requestId ? null : prev,
          );
        } else if (
          result.status === "expired" ||
          result.status === "superseded"
        ) {
          setLightChoice((prev) =>
            prev?.requestId === current.requestId ? null : prev,
          );
        } else {
          setLightChoiceError(UI.lightChoiceFailed);
        }
      } catch {
        setLightChoiceError(UI.lightChoiceFailed);
      } finally {
        lightChoosingRef.current = false;
        setLightChoosing(false);
      }
    },
    [],
  );
  // stable open/close callbacks for the memoised leaves
  const toggleHistoryWindow = useCallback(() => {
    setHistoryOpen((open) => !open);
    setLightOpen(false);
  }, []);
  const toggleLightWindow = useCallback(() => {
    setLightOpen((open) => !open);
    setHistoryOpen(false);
  }, []);
  const closeHistoryWindow = useCallback(() => setHistoryOpen(false), []);
  const closeLightWindow = useCallback(() => setLightOpen(false), []);
  // Bidirectional sync while the page is open: only while its
  // own toggle is on, at the configured interval (and once on
  // open / when real link or the sync toggle turns on, if the
  // last sync is older than the interval — the server
  // decides), ask the agent to re-read the linked HomeKit
  // lights so the room follows the real state. Skipped while
  // hidden.
  const lightLinksCount = lightConfig?.linksCount ?? 0;
  const syncAvailable = lightConfig?.available ?? false;
  const syncRealLink = lightConfig?.realLink ?? false;
  const syncEnabled = lightConfig?.syncEnabled ?? false;
  const syncIntervalMin = lightConfig?.syncIntervalMin ?? 0;
  useEffect(() => {
    if (!syncAvailable || !syncRealLink || !syncEnabled) return;
    if (syncIntervalMin <= 0) return;
    if (lightLinksCount === 0) return;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      void api
        .requestLightSync({ auto: true })
        .then((result) => {
          if (result.status === "pending" && result.requestId !== null) {
            diagNoteLightOpStart(UI.lightJobTimingAutoSync);
            seedLightJobPending(queryClient, {
              requestId: result.requestId,
              kind: "sync",
              circuit: null,
              auto: true,
              awaitingApproval: false,
              awaitingApprovalAt: null,
              startedAt: new Date().toISOString(),
              approvalClearedAt: null,
              startToApprovalMs: null,
              approvalToClearMs: null,
            });
          }
        })
        .catch(() => undefined);
    };
    tick();
    const id = setInterval(tick, syncIntervalMin * 60 * 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncAvailable, syncRealLink, syncEnabled, syncIntervalMin, lightLinksCount]);
  const [speech, setSpeech] = useState<{ text: string; key: number } | null>(null);
  const { weather, state: weatherState, reload: reloadWeather } = useWeather();
  const hideHint = useCallback(() => setHintVisible(false), []);
  const { fullHeight } = useKeyboardInset(chatPhase === "closed", rootRef);
  // keep the host's reveal pan at zero in every phase, so repeated
  // open/close cannot accumulate a whole-page shift
  useScrollDriftPin(rootRef);
  // The pill's CSS bottom is the total lift itself, resolved once
  // at commit-open (keyboard body + accessory bar + gap; see
  // keyboard.ts) and fixed while open — no per-frame measurement
  // feeds it, so it cannot tremble or double-count. (Through
  // closing the value is only retained for a rapid reopen; the
  // pill itself is already gone.)
  const liftPx = chat.liftPx;
  // the lift only ever applies to the mobile pill; the wide bar
  // rests at the bottom edge
  const barLiftPx = isWide ? 0 : liftPx;
  // Screen-Y fractions of the pill bar's top edge (desk anchor) and
  // bottom edge (floor-stretch target), measured from the pill's
  // actual rect over the root height once per open. The room slides
  // up just enough to keep the desk legs' bottom edge at the top
  // edge, and the floor stretch stops at the bottom edge (see
  // room3d). Sub-0.001 changes are dropped so measurement wobble
  // cannot feed back into the room.
  const [anchorScreenY, setAnchorScreenY] = useState<number | null>(null);
  const [floorScreenY, setFloorScreenY] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!pillVisible || liftPx <= 0) {
      setAnchorScreenY((prev) => (prev === null ? prev : null));
      setFloorScreenY((prev) => (prev === null ? prev : null));
      return;
    }
    const bar = talkBarRef.current;
    const root = rootRef.current;
    if (!bar || !root) return;
    const barRect = bar.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    if (rootRect.height <= 0) return;
    const frac = (y: number) =>
      Math.min(1, Math.max(0, (y - rootRect.top) / rootRect.height));
    const nextAnchor = frac(barRect.top);
    const nextFloor = frac(barRect.bottom);
    setAnchorScreenY((prev) =>
      prev !== null && Math.abs(prev - nextAnchor) < 0.001 ? prev : nextAnchor,
    );
    setFloorScreenY((prev) =>
      prev !== null && Math.abs(prev - nextFloor) < 0.001 ? prev : nextFloor,
    );
  }, [pillVisible, liftPx, talkBarH]);
  useLayoutEffect(() => {
    if (!barVisible) return;
    const h = talkBarRef.current?.offsetHeight ?? 0;
    if (h > 0 && Math.abs(h - talkBarH) > 0.5) setTalkBarH(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [barVisible]);

  // Opening commits on a timer, unconditionally: 400ms after the
  // tap (700ms watchdog), whatever the geometry reads. The lift is
  // resolved exactly once here and fixed for this open, so the pill
  // appears on every open — transient reveal or not — at the same
  // place on the first and every later open.
  const fullHeightRef = useRef<number | null>(null);
  useEffect(() => {
    fullHeightRef.current = fullHeight;
  }, [fullHeight]);
  useEffect(() => {
    if (chatPhase !== "opening") return;
    const commit = () => {
      if (phaseRef.current !== "opening") return;
      const { liftPx: resolved, source } = resolveLiftPx(
        fullHeightRef.current ?? window.innerHeight,
      );
      diagEvent(`commit ${resolved} ${source}`);
      dispatch({ type: "commit-open", liftPx: resolved, liftSource: source });
    };
    const id = setTimeout(commit, 400);
    // watchdog: opening must never persist past 700ms, whatever
    // happened to the first timer during rapid open/close
    const watchdog = setTimeout(commit, 700);
    return () => {
      clearTimeout(id);
      clearTimeout(watchdog);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatPhase]);

  // Closing: the pill is already hidden (pillVisible excludes
  // closing) while the room eases back to resting framing on its
  // own damped motion (anchor clearing retargets the lift to 0 —
  // see room3d). This phase
  // only blurs the input immediately, whatever the reason (the old
  // geometry-close exception kept focus, which is how a closed
  // phase ended up with the keyboard still up and no pill), holds
  // the lift in state for a rapid reopen, and finishes on a fixed
  // 280ms timer (1200ms watchdog) — never gated on geometry.
  useEffect(() => {
    if (chatPhase !== "closing") return;
    talkInputRef.current?.blur();
    let rafId: number | null = null;
    let id: ReturnType<typeof setTimeout>;
    let watchdog: ReturnType<typeof setTimeout>;
    const finish = () => {
      clearTimeout(id);
      clearTimeout(watchdog);
      if (phaseRef.current !== "closing") return;
      dispatch({ type: "closed" });
      // One reset attempt after the resting layout is back; the
      // drift pin keeps following from the blur for 700ms, so
      // cancelling this rAF on the way out of closing (normal
      // close or a rapid reopen) loses nothing. It must not blur
      // or reopen: the old version blurred a genuine refocus
      // within 600ms with no pointer-tap exception, killing the
      // reopen — that judgement belongs to onTalkFocus alone.
      rafId = requestAnimationFrame(() => {
        rafId = null;
        resetScroll();
      });
    };
    id = setTimeout(finish, 280);
    watchdog = setTimeout(finish, 1200);
    return () => {
      clearTimeout(id);
      clearTimeout(watchdog);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatPhase]);
  useEffect(() => {
    if (chatPhase !== "open" && chatPhase !== "opening") return;
    const onKey = (e: KeyboardEvent) => {
      // the wide bar is always open; Escape never closes it
      if (e.key === "Escape" && !isWideRef.current)
        dispatch({ type: "close", reason: "user", now: Date.now() });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatPhase]);

  // no-op at wide width, so sending there leaves the bar open
  const closeChat = () => {
    if (isWideRef.current) return;
    dispatch({ type: "close", reason: "user", now: Date.now() });
  };
  // The opening tap: pointerdown on the resting input starts the
  // opening phase and nothing else — no focus() call (the tap
  // itself focuses the input, which is what makes WKWebView raise
  // and reveal it) and no layout change, so the trailing click
  // lands on the input wherever on the circle it began.
  const onTalkPointerDown = () => {
    if (isWideRef.current) return; // bar already open; plain focus
    if (phaseRef.current === "closed" || phaseRef.current === "closing") {
      pointerOpenAtRef.current = Date.now();
      dispatch({ type: "pointer-open" });
      setHintVisible(false);
      setHistoryOpen(false);
      setLightOpen(false);
      setTalkError("");
    }
  };
  const onTalkFocus = () => {
    if (isWideRef.current) return; // no phase machine at wide width
    if (phaseRef.current === "closed") {
      // A focus with no preceding pointerdown on the input: within
      // 600ms of closing it is the trailing click of the send/
      // close tap landing on the resting input — blur it straight
      // back so the chat does not instantly reopen. Later than
      // that it is a genuine keyboard/assistive focus, which opens
      // like a tap (the opening timer will raise the pill).
      // Exception: a focus within 700ms of a pointerdown-open is
      // that tap's own focus arriving late (rapid close→reopen) —
      // the 600ms guard must not blur it, or the reopen dies.
      const fromPointerTap = Date.now() - pointerOpenAtRef.current < 700;
      if (!fromPointerTap && Date.now() - closedAtRef.current < 600) {
        setTimeout(() => {
          if (phaseRef.current === "closed") talkInputRef.current?.blur();
        }, 0);
        return;
      }
      dispatch({ type: "pointer-open" });
      setHintVisible(false);
      setHistoryOpen(false);
      setLightOpen(false);
      setTalkError("");
    } else if (phaseRef.current === "closing") {
      // focus arriving while closing without a pointerdown on the
      // input is a trailing click, not a reopen intent — unless it
      // is the pointerdown-open tap's own focus, which reopens
      if (Date.now() - pointerOpenAtRef.current < 700) {
        dispatch({ type: "pointer-open" });
        return;
      }
      setTimeout(() => {
        if (phaseRef.current === "closing") talkInputRef.current?.blur();
      }, 0);
    }
  };
  const onTalkBlur = () => {
    // A genuine dismissal (tap outside, accessory check button,
    // swipe the keyboard down): close back to the button in this
    // same frame — no delay. The old 350ms wait (plus the pill
    // staying up through closing) left the pill and the expanded
    // room on screen for ~0.6s after the keyboard was gone. A
    // transient blur whose focus bounces straight back is still
    // covered: onTalkFocus reopens from closing when the focus
    // belongs to the opening tap, and otherwise blurs again, so
    // the state stays consistent either way. No focus() is ever
    // issued here — refocusing outside the tap gesture is what
    // stranded the bar behind the keyboard.
    if (isWideRef.current) return; // the wide bar stays open on blur
    if (phaseRef.current !== "open" && phaseRef.current !== "opening") return;
    // tapping the diagnostic readout must not close the chat it is
    // measuring (only while the readout is enabled)
    if (diagOnRef.current && Date.now() - diagTapAtRef.current < 500) return;
    dispatch({ type: "close", reason: "blur", now: Date.now() });
  };
  // Diagnostic readout refresh: 100ms timer writing textContent
  // directly (no React state), only when the text changed, so
  // measuring cannot itself shake the layout. Rects are read here
  // at the same cadence, not per frame.
  useEffect(() => {
    if (!diagOn) return;
    let lastText = "";
    // experiment C: after the first write (so the condition
    // itself is readable), the readout text stops updating
    // while journal recording continues — isolating the
    // readout's own footprint. Turning C off resumes writes
    // on the next tick (lastText is stale by then).
    let wroteOnce = false;
    const tick = () => {
      const vv = window.visualViewport;
      const rootRect = rootRef.current?.getBoundingClientRect();
      const barRect = talkBarRef.current?.getBoundingClientRect();
      const vvH = vv?.height ?? window.innerHeight;
      const offsets = readScrollOffsets();
      diagNotePeak({
        scrollY: offsets.scrollY,
        offTop: offsets.vvOffsetTop,
        rootTop: rootRect?.top ?? 0,
        sdkScroll: offsets.scrollerTop,
      });
      diagUpdate({
        phase: phaseRef.current,
        liftPx: chatRef.current.liftPx,
        liftSource: chatRef.current.liftSource ?? "none",
        anchor: anchorScreenY,
        opens: opensRef.current,
        closes: closesRef.current,
        camLift: heroRef.current?.getCameraLift() ?? 0,
        floor: floorScreenY,
        phaseAgeMs: Date.now() - phaseSinceRef.current,
        cssBottom: barVisible && barLiftPx > 0 ? barLiftPx : 0,
        pillTop: barRect?.top ?? 0,
        pillBottom: barRect?.bottom ?? 0,
        clearance: barRect ? vvH - barRect.bottom : 0,
        scrollY: window.scrollY,
        ...(rootRect
          ? {
              rootTop: rootRect.top,
              rootH: rootRect.height,
              rootBottom: rootRect.bottom,
            }
          : {}),
      });
      if (pillVisible && barRect) {
        diagObserve({ pillTop: barRect.top, pillBottom: barRect.bottom });
      }
      // experiment C frozen: skip formatting and the write
      if (diagExperimentOn("c") && wroteOnce) return;
      const text =
        formatKeyboardDiag() +
        "\n" +
        formatTalkTimings(
          talkTimingsRef.current,
          talkClientTotalMsRef.current,
        ) +
        "\n" +
        formatLightJobTimings(lightJobTimingsRef.current) +
        "\n" +
        formatReloadDiag();
      const el = diagPreRef.current;
      if (el && text !== lastText) {
        lastText = text;
        wroteOnce = true;
        el.textContent = text;
        // count the readout's own writes in the mutable sink
        // (shown as diagText= beside the render counts)
        diagNoteDiagTextUpdate();
      }
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [diagOn, pillVisible, liftPx, anchorScreenY, floorScreenY]);
  const toggleDiag = useCallback(() => {
    diagTapAtRef.current = Date.now();
    setDiagOn((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(KEYBOARD_DIAG_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // storage is optional
      }
      return next;
    });
  }, []);
  const speechTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // character voice: speech-bubble lines read aloud
  // (voice.ts); the toggle state/ref are declared above,
  // before the light toggles that read them at tap time.
  // While generated reply audio is on its way there is no extra
  // window or chip: the speech bubble stays on "…" until the
  // audio can play (or the device-voice fallback starts).
  // A reply voice that could not start because the browser had
  // no user gesture yet (the page was reloaded before the voice
  // could be heard): parked here and played on the next tap
  // anywhere on the screen, instead of being lost. The request
  // id of the last reply voice actually heard is remembered on
  // this device so a reload does not replay a heard reply, while
  // an unheard one is offered again by getPendingTalk's resume.
  type ParkedVoice = {
    requestId: number;
    reply: string;
    voice: {
      state: "none" | "pending" | "ready" | "failed";
      total: number | null;
      chunks: { seq: number; text: string; url: string }[];
    };
    timings?: TalkTimings | null;
  };
  const parkedVoiceRef = useRef<ParkedVoice | null>(null);
  // While a voice is parked the bubble stays on "…", so a small
  // "tap to play" hint shows instead of silent dots. If no tap
  // comes within PARKED_REVEAL_MS the reply text is revealed and
  // the history mask lifted anyway (the voice stays parked, so a
  // later tap can still play it) — "…" is never permanent just
  // because the page reloaded before playback could start.
  const [parkedVoiceHint, setParkedVoiceHint] = useState(false);
  const parkedRevealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // Which request the reveal timer / an already-fired reveal
  // belongs to, so a blocked retry (pageshow/focus without a
  // gesture) re-parking the same reply neither restarts the
  // 30-second deadline nor re-reveals the text a second time.
  const parkedTimerForRef = useRef<number | null>(null);
  const parkedRevealedForRef = useRef<number | null>(null);
  const clearParkedVoice = useCallback(() => {
    parkedVoiceRef.current = null;
    setParkedVoiceHint(false);
    if (parkedRevealTimerRef.current) {
      clearTimeout(parkedRevealTimerRef.current);
      parkedRevealTimerRef.current = null;
    }
    parkedTimerForRef.current = null;
    parkedRevealedForRef.current = null;
  }, []);
  // Late-bound helpers (defined below, once speak / the talk
  // loops exist) that earlier callbacks need: re-fetching an
  // unheard resume when the voice is toggled on, and retrying a
  // parked voice when the page becomes visible/focused again.
  const resumeTalkRef = useRef<(() => Promise<void>) | null>(null);
  const tryPlayParkedVoiceRef = useRef<(() => void) | null>(null);
  // A reply whose voice has not started yet: its text stays
  // hidden ("…" in the bubble, masked in the history) until
  // playback actually begins. Turning the voice off reveals it
  // as plain text instead of leaving "…" up.
  const pendingRevealRef = useRef<{
    requestId: number;
    reply: string;
    ms: number;
  } | null>(null);
  const markVoiceHeard = (requestId: number) => {
    try {
      localStorage.setItem("home-voice-heard-request", String(requestId));
    } catch {
      // storage is optional; worst case a heard reply replays once
    }
  };
  const voiceHeard = (requestId: number): boolean => {
    try {
      return (
        localStorage.getItem("home-voice-heard-request") ===
        String(requestId)
      );
    } catch {
      return false;
    }
  };
  // Deliberately separate from the server's markTalkVoiceStarted
  // (which lifts the history mask the moment playback starts, so
  // the words are readable while they are heard): this device
  // record decides whether a reload may replay the reply, so it
  // is written only after playback has continued for
  // HEARD_AFTER_MS or finished outright. A reload interrupting
  // the first instants of playback leaves the reply unheard and
  // getPendingTalk's resume offers it again.
  const heardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHeardTimer = useCallback(() => {
    if (heardTimerRef.current) {
      clearTimeout(heardTimerRef.current);
      heardTimerRef.current = null;
    }
  }, []);
  const scheduleMarkVoiceHeard = useCallback(
    (requestId: number | null) => {
      if (requestId === null) return;
      cancelHeardTimer();
      heardTimerRef.current = setTimeout(() => {
        heardTimerRef.current = null;
        if (voiceOnRef.current) markVoiceHeard(requestId);
      }, HEARD_AFTER_MS);
    },
    [cancelHeardTimer],
  );
  useEffect(
    () => () => {
      stopSpeaking();
      cancelHeardTimer();
      if (parkedRevealTimerRef.current)
        clearTimeout(parkedRevealTimerRef.current);
    },
    [cancelHeardTimer],
  );
  // wave BGM (recorded waves.mp3 loop; starts only on tap)
  const [bgmOn, setBgmOn] = useState(false);
  const bgmRef = useRef<WaveBgm | null>(null);
  const bgmSuspendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (bgmSuspendTimer.current) clearTimeout(bgmSuspendTimer.current);
      void bgmRef.current?.ctx.close().catch(() => undefined);
    },
    [],
  );

  const bgmOnRef = useRef(false);
  bgmOnRef.current = bgmOn;
  const toggleBgm = useCallback(() => {
    if (!bgmRef.current) {
      bgmRef.current = createWavePlayer(() => {
        // load/decode failed: forget it so the next tap retries
        bgmRef.current = null;
        setBgmOn(false);
      });
    }
    const bgm = bgmRef.current;
    if (!bgm) return;
    const { ctx, master } = bgm;
    if (bgmSuspendTimer.current) clearTimeout(bgmSuspendTimer.current);
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    if (bgmOnRef.current) {
      master.gain.linearRampToValueAtTime(0, now + 0.8);
      bgmSuspendTimer.current = setTimeout(() => {
        void ctx.suspend().catch(() => undefined);
      }, 900);
      setBgmOn(false);
    } else {
      void ctx.resume().catch(() => undefined);
      master.gain.linearRampToValueAtTime(BGM_VOLUME, now + 1.2);
      setBgmOn(true);
    }
  }, []);

  // Show a line in the speech bubble. Fixed lines (greetings,
  // idle/interaction lines, the voice-on line, failure lines)
  // are bubble-only: they are never read in the device voice, so
  // without VM-side TTS audio they stay silent instead of the
  // character switching voices for stock phrases — and they do
  // not interrupt a talk reply's generated audio that is still
  // playing. opts.deviceVoice is only for a talk reply whose
  // generated audio is unavailable (the device-voice fallback):
  // that replaces whatever is being read. A talk reply with
  // generated audio on its way is shown with no opts; the chunk
  // player owns the voice session then. The thinking dots never
  // reach here — startThinking sets the bubble directly.
  const speak = useCallback((
    text: string,
    ms = 3800,
    opts?: { deviceVoice?: boolean },
  ) => {
    setSpeech({ text, key: Date.now() });
    if (speechTimer.current) clearTimeout(speechTimer.current);
    speechTimer.current = setTimeout(() => setSpeech(null), ms);
    if (opts?.deviceVoice) {
      stopVoicePlayback();
      if (voiceOnRef.current) speakAloud(text);
    }
  }, []);

  const toggleVoice = useCallback(() => {
    const next = !voiceOnRef.current;
    voiceOnRef.current = next;
    setVoiceOn(next);
    saveVoicePreference(next);
    if (next) {
      primeVoiceAudio();
      primeDeviceVoice();
      // fixed line: bubble only, no device voice (see speak)
      speak(VOICE_ON_LINE);
      // A reply that landed while the voice was off (or whose
      // resume fetch failed at open) is picked up now: re-read
      // getPendingTalk and play an unheard resume instead of
      // leaving it lost until the next reload.
      void resumeTalkRef.current?.();
    } else {
      clearParkedVoice();
      cancelHeardTimer();
      stopSpeaking();
      // a reply still hidden behind "…" waiting for its voice:
      // with the voice off it is just text now, so show it (and
      // unmask it in the history)
      const pending = pendingRevealRef.current;
      if (pending) {
        pendingRevealRef.current = null;
        replyLockUntil.current = Date.now() + pending.ms;
        diagNoteEvent("reply-shown");
        speak(pending.reply, pending.ms);
        void api
          .markTalkVoiceStarted({ requestId: pending.requestId })
          .then((r) => {
            if (r.timings) talkTimingsRef.current = r.timings;
            // mask lifted server-side; the foreground mark
            // invalidates the history from the server, so no
            // local refetch here (it would double-fire)
          })
          .catch(() => undefined);
      }
    }
  }, [speak, clearParkedVoice, cancelHeardTimer]);

  // While a talk reply (or the thinking bubble) is showing, idle
  // chatter (sleep talk etc.) must not overwrite it.
  const replyLockUntil = useRef(0);
  const speakActivity = useCallback(
    (text: string) => {
      if (Date.now() < replyLockUntil.current) return;
      speak(text);
    },
    [speak],
  );

  // Park a reply voice that could not start for lack of a user
  // gesture (the page reloaded before it was heard): the bubble
  // stays on "…" with a small tap-to-play hint, and any tap —
  // or the page becoming visible/focused again — retries
  // playback. If nothing retries it within PARKED_REVEAL_MS,
  // the reply text is revealed and the history mask lifted so
  // "…" never stops the conversation for good; the voice stays
  // parked (audio blobs live until the next talk), so a later
  // tap can still play it, and it is not marked heard until it
  // actually plays. Re-parking the same reply after a blocked
  // retry keeps the original deadline instead of restarting it.
  const parkVoice = useCallback(
    (parked: ParkedVoice) => {
      parkedVoiceRef.current = parked;
      setParkedVoiceHint(true);
      if (parkedRevealedForRef.current === parked.requestId) return;
      if (
        parkedTimerForRef.current === parked.requestId &&
        parkedRevealTimerRef.current
      )
        return;
      if (parkedRevealTimerRef.current)
        clearTimeout(parkedRevealTimerRef.current);
      parkedTimerForRef.current = parked.requestId;
      parkedRevealTimerRef.current = setTimeout(() => {
        parkedRevealTimerRef.current = null;
        parkedTimerForRef.current = null;
        const current = parkedVoiceRef.current;
        if (!current || current.requestId !== parked.requestId) return;
        parkedRevealedForRef.current = current.requestId;
        if (pendingRevealRef.current?.requestId === current.requestId)
          pendingRevealRef.current = null;
        replyLockUntil.current = Date.now() + 16000;
        diagNoteEvent("reply-shown");
        speak(current.reply, 16000);
        void api
          .markTalkVoiceStarted({ requestId: current.requestId })
          .then((r) => {
            if (r.timings) talkTimingsRef.current = r.timings;
            // mask lifted server-side; the foreground mark
            // invalidates the history from the server, so no
            // local refetch here (it would double-fire)
          })
          .catch(() => undefined);
      }, PARKED_REVEAL_MS);
    },
    [speak],
  );

  // Light job transitions, reported by the LightJobWatcher
  // leaf (App itself does not subscribe to the job query, so
  // job updates never re-render the page): an approval report
  // schedules the same guidance window as talk (opening only
  // once the report is older than the grace period by the
  // server clock); the final result closes it, surfaces
  // failures in the light window, and lets the character
  // react to a finished switch.
  const onLightApproval = useCallback(
    (pending: LightJobPending, serverNow: string) => {
      // Background automatic sync (started by the page itself
      // on open / at the interval) never shows the guidance
      // window: the user did not start it, and its report
      // standing past any grace popped the window up moments
      // after launch. Every manual light job — button, chat
      // fast route, choice pick, manual sync, discovery —
      // guides with the 15-second light grace (see
      // LIGHT_APPROVAL_GRACE_MS).
      if (pending.kind === "sync" && pending.auto) return;
      scheduleApprovalRef.current(
        "light",
        pending.requestId,
        pending.awaitingApprovalAt,
        serverNow,
        LIGHT_APPROVAL_GRACE_MS,
      );
    },
    [],
  );
  const onLightApprovalDone = useCallback((requestId: number) => {
    clearApprovalRef.current("light", requestId);
  }, []);
  const onLightJobFinished = useCallback(
    (last: LightJobResult) => {
      // A chat-started job finishing after its reply settled:
      // the talkReply long poll has already stopped, so refresh
      // exactly that one query locally to close its HomeKit
      // timings span (success or failure alike). Only when
      // the cached snapshot still shows the job pending —
      // a button-only job never touches the talk query.
      const watchId = talkReplyWatchIdRef.current;
      if (
        watchId !== null &&
        queryClient.getQueryData<TalkReplyData>(["talkReply", watchId])
          ?.timings?.lightJobPending
      ) {
        diagNoteLocalRefetch("talk");
        void queryClient.refetchQueries({
          queryKey: ["talkReply", watchId],
          exact: true,
        });
      }
      if (last.ok === false) {
        if (last.note) setLightNote(last.note);
        return;
      }
      // Completion refreshes are local (write-backs send no
      // server invalidation — policy in actions.ts): the
      // watcher observed this finish through its job long
      // poll returning on the save, so exactly the queries
      // the finish changes are refetched here instead of
      // over the bridge. A sync (manual or
      // automatic) refreshes the room circuits, which then
      // follow the real state the sync saved, and the config
      // (last-sync time / accessory states); a discovery
      // refreshes only the config (the accessory list). A
      // set finish changes nothing the page has not already
      // seeded/observed.
      if (last.kind === "sync") {
        diagNoteLocalRefetch("room");
        void queryClient.refetchQueries({ queryKey: LIGHT_ROOM_KEY, exact: true });
        diagNoteLocalRefetch("config");
        void queryClient.refetchQueries({ queryKey: LIGHT_CONFIG_KEY, exact: true });
      } else if (last.kind === "discover") {
        diagNoteLocalRefetch("config");
        void queryClient.refetchQueries({ queryKey: LIGHT_CONFIG_KEY, exact: true });
      }
      if (last.kind === "set") {
        // a single circuit, or every circuit at once (circuit null)
        const on = last.circuit
          ? roomLightsRef.current[last.circuit]
          : Object.values(roomLightsRef.current).some(Boolean);
        // activity line: never overwrites a talk reply / its voice
        speakActivity(
          on ? INTERACTION_LINES.lampOn : INTERACTION_LINES.lampOff,
        );
      }
    },
    [speakActivity, queryClient],
  );
  // greeting shortly after opening
  useEffect(() => {
    const id = setTimeout(() => {
      // speakActivity, not speak: a resumed reply voice after a
      // reload sets the reply lock, and the greeting must not
      // overwrite its bubble (or, before, cut its audio)
      if (!talkPendingRef.current) speakActivity(pickLine(null));
    }, 800);
    return () => {
      clearTimeout(id);
      if (speechTimer.current) clearTimeout(speechTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = setInterval(
      () => {
        // reload-diagnostic last-alive stamp, on this existing
        // timer: bounds when this page was last certainly
        // running if the host reboots it (see reloadDiag.ts)
        diagNoteAlive();
        setNow((prev) => {
          const next = new Date();
          return prev.getHours() === next.getHours() &&
            prev.getMinutes() === next.getMinutes()
            ? prev
            : next;
        });
      },
      20000,
    );
    return () => clearInterval(id);
  }, []);

  // talk box: the owner's background agent answers as the character
  // (CHARACTER_NAME in config.ts), spoken in the room's speech
  // bubble only. The agent can use tools (memory, HomeKit lights,
  // …), so a reply can take a while: the bubble shows only "…"
  // while waiting — through the reply being written and, when the
  // voice is on, through the daemon (or, on its failure, the
  // insurance queue) generating the whole reply's audio. The
  // client long-polls ["talkReply", requestId] while waiting
  // (foreground saves invalidate it from the server; agent /
  // insurance write-backs return the held read), until the
  // reply + audio, or the device-voice fallback, is ready;
  // the long poll stops the moment it settles.
  // No separate "making my voice" window. On failure or timeout
  // the bubble says so instead of going silent.
  const startThinking = () => {
    setSpeech({ text: "…", key: Date.now() });
    if (speechTimer.current) clearTimeout(speechTimer.current);
    // a reply may take minutes (agent + tools); the "…" stays up
    // for the whole wait, a little past the server's 5-minute cap
    speechTimer.current = setTimeout(() => setSpeech(null), 330000);
    replyLockUntil.current = Date.now() + 330000;
  };
  const stopThinking = () => {
    // the "…" is replaced by the reply/failure line itself; there
    // is no dot timer to stop any more
  };
  type TalkVoiceSnapshot = {
    state: "none" | "pending" | "ready" | "failed";
    total: number | null;
    chunks: { seq: number; text: string; url: string }[];
  };
  // The part of the reply that generated audio has not played yet,
  // for the device-voice fallback: strip the chunk texts already
  // heard from the front (chunks are progressive phrases, not
  // whole sentences, so sentence splitting would misalign).
  const remainingReplyText = (reply: string, playedTexts: string[]) => {
    let rest = reply;
    for (const text of playedTexts) {
      const at = rest.indexOf(text);
      if (at >= 0 && at <= 2) rest = rest.slice(at + text.length);
    }
    return rest.trim() ? rest : "";
  };
  // Play a reply's generated audio: one file for the whole reply
  // on the normal path, saved with the reply by the daemon
  // route (or written back by the insurance worker; several
  // rows only from older multi-chunk saves, played in order
  // as they arrive). While it is still pending this waits on
  // the waiting-only talkReply long poll for the write-back,
  // with the bounded wake-up fetch. The reply text
  // stays hidden ("…" only) until onAudible fires at the moment
  // playback actually starts (or the device-voice fallback
  // starts); the caller reveals it then.
  // Falls back to the device voice for the unplayed remainder when
  // generation fails, a chunk cannot play, or audio takes too long
  // (a late reply is not spoken). A newer utterance invalidates
  // the session and this loop quietly stops. Resolves "blocked"
  // when the browser refused the first chunk for lack of a user
  // gesture (page reloaded before the voice was heard): the
  // caller parks the voice for the next tap instead of losing it
  // or falling back to a device voice that is blocked the same
  // way. onAudible fires once sound actually starts (first chunk
  // played, or the device-voice fallback), so the caller can
  // remember this reply as heard.
  const playReplyVoice = async (
    requestId: number,
    reply: string,
    initial: TalkVoiceSnapshot,
    session: number,
    onAudible: () => void,
  ): Promise<"done" | "blocked" | "stale" | "fallback"> => {
    let state = initial.state;
    let total = initial.total;
    const chunks = new Map(initial.chunks.map((c) => [c.seq, c]));
    let nextSeq = 0;
    let audibleFired = false;
    const fireAudible = () => {
      if (audibleFired) return;
      audibleFired = true;
      onAudible();
    };
    const playedTexts: string[] = [];
    const displayedAt = Date.now();
    let lastProgressAt = displayedAt;
    // waiting-only long poll for a still-pending write-back
    // (also the resume-after-reload path, where no wait loop
    // ran); it stops by itself once the voice settles
    setTalkReplyWatchId(requestId);
    let lastSnapshot: TalkReplyData | null = null;
    let pendingSnapshot: TalkReplyData | null = null;
    try {
      for (;;) {
        if (!isCurrentVoiceSession(session) || !voiceOnRef.current)
          return "stale";
        // keep idle chatter from interrupting the reply voice
        replyLockUntil.current = Math.max(
          replyLockUntil.current,
          Date.now() + 4000,
        );
        const chunk = chunks.get(nextSeq);
        if (chunk) {
          // fetch the following chunk(s) during this one
          for (const later of chunks.values()) {
            if (later.seq > nextSeq) preloadAudioChunk(later.url, session);
          }
          const result = await playAudioChunk(
            chunk.url,
            session,
            nextSeq === 0 ? fireAudible : undefined,
          );
          if (!isCurrentVoiceSession(session) || !voiceOnRef.current)
            return "stale";
          if (result === "blocked" && nextSeq === 0) return "blocked";
          if (result !== "played") break; // cannot play: device fallback
          // the "playing" event normally revealed the text at
          // the start; if it never fired, reveal now rather than
          // leaving "…" up after the voice was heard
          if (nextSeq === 0) fireAudible();
          playedTexts.push(chunk.text);
          nextSeq += 1;
          lastProgressAt = Date.now();
          continue;
        }
        if (total !== null && nextSeq >= total) return "done";
        if (state === "ready" && total === null) return "done";
        if (state === "failed") break;
        const now = Date.now();
        // Insurance route: the audio write-back is bounded by
        // the server's 180s voice deadline, so wait a little
        // past it (the next snapshot then reports
        // failed/worker-timeout) before the device voice takes
        // over — never unbounded. Legacy chunk rows: later
        // chunks within 25s of the previous progress.
        const deadline =
          nextSeq === 0 ? displayedAt + 190000 : lastProgressAt + 25000;
        if (now > deadline) break;
        // One fresh read first (the latest state after a
        // reopen, or the wake-up fetch), then wait for the
        // next long-poll snapshot; a snapshot delivered by the
        // watcher is evaluated without fetching again.
        try {
          const result =
            pendingSnapshot ?? (await fetchTalkReply(requestId));
          pendingSnapshot = null;
          lastSnapshot = result;
          if (!isCurrentVoiceSession(session)) return "stale";
          if (result.state === "failed" || result.state === "none") {
            state = "failed";
          } else {
            state = result.voice.state;
            total = result.voice.total;
            for (const c of result.voice.chunks) {
              if (!chunks.has(c.seq)) {
                chunks.set(c.seq, c);
                lastProgressAt = Date.now();
                if (c.seq > nextSeq) preloadAudioChunk(c.url, session);
              }
            }
          }
        } catch {
          // transient fetch error: the long-poll/wake-up wait
          // below and the deadline above still bound it
          pendingSnapshot = null;
        }
        if (
          chunks.has(nextSeq) ||
          state === "failed" ||
          (total !== null && nextSeq >= total)
        ) {
          continue;
        }
        pendingSnapshot = await waitTalkReplyChange(
          requestId,
          lastSnapshot,
          Math.min(TALK_REPLY_WAKE_MS, Math.max(0, deadline - Date.now())),
        );
      }
      // fallback: read whatever was not played with the device
      // voice; the reply text is revealed when that voice
      // actually starts (or at once if it cannot speak at all)
      if (!isCurrentVoiceSession(session) || !voiceOnRef.current)
        return "stale";
      const rest = remainingReplyText(reply, playedTexts);
      if (rest) {
        if (!speakAloud(rest, fireAudible)) fireAudible();
        // the device voice is only queued here, not finished:
        // the caller must not record the reply as heard yet —
        // the audible-start timer does that once it has
        // actually been speaking for a while
        return "fallback";
      }
      return "done";
    } finally {
      // nothing to clear: the bubble itself is the only indicator
    }
  };
  const speakTalkResult = (
    requestId: number | null,
    reply: string | null,
    voice: TalkVoiceSnapshot | null,
    session: number,
    timings?: TalkTimings | null,
  ) => {
    // A newer operation (a chat send, a button light toggle,
    // a parked-voice retry) began a new voice session while
    // this reply was on its way: the latest operation owns
    // the bubble and the voice, so this result neither
    // plays late nor overwrites the newer "…"/line. The
    // reply itself is still in the history (a button line
    // has no history row and is simply dropped).
    if (!isCurrentVoiceSession(session)) return;
    if (timings) talkTimingsRef.current = timings;
    if (!reply) {
      const ms = 5200;
      replyLockUntil.current = Date.now() + ms;
      // fixed failure line: bubble only, no device voice
      speak(TALK_FAILURE_LINE, ms);
      return;
    }
    const voiceComing =
      requestId !== null &&
      voice !== null &&
      (voice.state === "pending" || voice.state === "ready") &&
      voiceOnRef.current &&
      isCurrentVoiceSession(session);
    const ms = Math.min(
      22000,
      Math.max(5200, 2600 + reply.length * 110, voiceComing ? 16000 : 0),
    );
    replyLockUntil.current = Date.now() + ms;
    heroRef.current?.poke();
    // Reveal the reply text only once its voice actually starts
    // (first generated chunk, or the device-voice fallback):
    // until then the bubble stays on "…" and the history masks
    // the reply, so the words are never read before they are
    // heard. The start is reported to the server, which lifts
    // the history mask.
    let revealed = false;
    let held = false;
    const reveal = () => {
      if (revealed) return;
      // the voice was turned off while waiting and the text was
      // already shown as plain text: do not show it again
      if (held && pendingRevealRef.current?.requestId !== requestId) return;
      revealed = true;
      diagNoteEvent("reply-shown");
      if (pendingRevealRef.current?.requestId === requestId) {
        pendingRevealRef.current = null;
      }
      replyLockUntil.current = Date.now() + ms;
      speak(reply, ms);
      if (requestId !== null) {
        // Not markVoiceHeard: revealing the text (and lifting
        // the server history mask below) happens at playback
        // start, but the device "heard" record waits until the
        // voice has actually continued or finished — a reload
        // right at the start must still resume as unheard.
        if (parkedVoiceRef.current?.requestId === requestId)
          clearParkedVoice();
        // client-measured total: send tap → playback/reveal start
        if (talkSentAtMsRef.current !== null) {
          talkClientTotalMsRef.current =
            performance.now() - talkSentAtMsRef.current;
          talkSentAtMsRef.current = null;
        }
        void api
          .markTalkVoiceStarted({ requestId })
          .then((r) => {
            if (r.timings) talkTimingsRef.current = r.timings;
            // mask lifted server-side; the foreground mark
            // invalidates the history from the server, so no
            // local refetch here (it would double-fire)
          })
          .catch(() => undefined);
      }
    };
    const holdDots = () => {
      held = true;
      // "…" only while the voice is on its way / parked
      setSpeech({ text: "…", key: Date.now() });
      if (speechTimer.current) clearTimeout(speechTimer.current);
      speechTimer.current = setTimeout(() => setSpeech(null), 330000);
      replyLockUntil.current = Date.now() + 330000;
      if (requestId !== null) {
        pendingRevealRef.current = { requestId, reply, ms };
      }
    };
    // Playback actually became audible: reveal the text now, and
    // record the reply as heard on this device only once it has
    // kept playing for a while (or finishes — see the "done"
    // outcome below), so a reload at the very start resumes it.
    const noteAudible = () => {
      diagNoteEvent("voice-start");
      reveal();
      scheduleMarkVoiceHeard(requestId);
    };
    if (voiceComing && requestId !== null && voice !== null) {
      // The audio is ready or still being generated (insurance
      // queue); either way the text waits for playback to
      // actually start, and the device voice is the fallback if
      // generation fails or times out. If playback is
      // blocked for lack of a gesture (reload before hearing
      // it), park the voice behind "…": the next tap plays it,
      // and only then does the text appear.
      holdDots();
      void playReplyVoice(requestId, reply, voice, session, noteAudible).then(
        (outcome) => {
          if (outcome === "done") {
            diagNoteEvent("voice-end");
            // playback finished: heard for certain, even if the
            // start event never fired — and the text must not
            // stay behind "…" forever
            cancelHeardTimer();
            markVoiceHeard(requestId);
            reveal();
          }
          if (outcome === "fallback") {
            // device voice queued for the unplayed remainder;
            // heard is recorded by the audible-start timer once
            // it has actually been speaking
            reveal();
          }
          if (outcome === "blocked" && voiceOnRef.current) {
            diagNoteEvent("voice-blocked");
            parkVoice({
              requestId,
              reply,
              voice,
              timings: talkTimingsRef.current,
            });
            holdDots();
          }
        },
      );
    } else if (
      requestId !== null &&
      voice !== null &&
      voice.state === "failed" &&
      voiceOnRef.current &&
      isCurrentVoiceSession(session)
    ) {
      // daemon/TTS generation already failed: device voice now,
      // text revealed when that voice starts
      holdDots();
      stopVoicePlayback();
      if (!speakAloud(reply, noteAudible)) reveal();
      // speakAloud already watchdogs its start event; this is
      // the belt-and-braces so "…" can never be permanent
      setTimeout(reveal, 4000);
    } else {
      // no voice coming (toggle off, or voice not requested):
      // plain text, and unmask the history right away
      reveal();
    }
  };
  const closeApprovalWindow = (requestId: number) => {
    clearApprovalWindow("talk", requestId);
  };
  const dismissApprovalWindow = useCallback(() => {
    const current = approvalWindowRef.current;
    if (current !== null) {
      approvalDismissedRef.current = `${current.source}:${current.id}`;
    }
    cancelApprovalCandidate();
    setApprovalWindow(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Wait until the agent's saved reply lands, the request
  // fails, or the wait runs out (just past the server's
  // 5-minute timeout, so the server's own "failed" is what
  // normally ends the wait). Long-poll-driven, waiting only:
  // one fresh fetch up front (the latest state after a
  // reopen — state changes while the page was closed are
  // read, not replayed), then the loop sleeps until the
  // watcher's long poll of ["talkReply", requestId] delivers
  // a fresh snapshot (reply saved, voice ready/failed,
  // approval report started/cleared, choice wait) — a
  // foreground save wakes it by server invalidation, a
  // write-back by returning the held read. The bounded
  // wake-up (TALK_REPLY_WAKE_MS, with the watcher normally
  // delivering first) covers a wedged watcher, so the
  // deadlines below are still checked and "…" is never
  // permanent. While the agent's pre-operation approval
  // report is standing, the approval guidance window is
  // scheduled (opening only once the report outlasts the
  // grace period by the server clock — a card really is
  // waiting) and the wait stretches (the server extends its
  // deadline the same way); when the final reply returns, the
  // window closes by itself.
  // When the voice was requested, the daemon route normally
  // saves reply + audio together; only its failure leaves
  // voice pending in the insurance queue, whose write-back
  // the long poll then observes. The bubble stays on "…"
  // (no voice-making window) through both. That wait is
  // bounded a little past the server's 180s voice deadline —
  // past it the server reports failed/worker-timeout and the
  // device voice takes over. The text itself appears only
  // when playback actually starts (speakTalkResult).
  // Generation never depends on this loop running: closing
  // the page leaves the daemon/insurance generation to finish
  // server-side, and reopening resumes here from
  // getPendingTalk without re-generating or double-saving.
  const pollTalkReply = async (
    requestId: number,
    voiceRequested: boolean,
  ): Promise<{
    reply: string | null;
    voice: TalkVoiceSnapshot | null;
    timings: TalkTimings | null;
  }> => {
    setTalkReplyWatchId(requestId);
    let deadline = Date.now() + 315000;
    let voiceDeadline: number | null = null;
    let result: TalkReplyData | null = null;
    // last done-but-voice-pending snapshot, so the voice
    // deadline can still end the wait (device-voice fallback)
    // even if later fetches keep failing
    let lastDone: TalkReplyData | null = null;
    for (;;) {
      if (result === null) {
        try {
          result = await fetchTalkReply(requestId);
        } catch {
          result = null;
        }
      }
      if (result !== null) {
        // Light choice wait: show the pick window (the stored
        // wait, resumed after a reopen the same way) and keep
        // waiting behind "…" until the pick's reply lands.
        // The wait deadline stretches to the choice expiry;
        // past it the server fails the request and the failure
        // line ends the wait. Any other snapshot for this
        // request (picked, cancelled, expired, superseded)
        // closes the window.
        if (result.lightChoice) {
          const choice = result.lightChoice;
          if (lightChoiceRef.current?.requestId !== requestId) {
            setLightChoiceError("");
            setSpeech({ text: "…", key: Date.now() });
          }
          setLightChoice((prev) =>
            prev?.requestId === requestId &&
            prev.targetOn === choice.targetOn
              ? prev
              : { requestId, targetOn: choice.targetOn },
          );
          const expiryMs = new Date(choice.expiresAt).getTime();
          if (Number.isFinite(expiryMs)) {
            deadline = Math.max(deadline, expiryMs + 15000);
            replyLockUntil.current = Math.max(
              replyLockUntil.current,
              expiryMs + 15000,
            );
          }
        } else {
          setLightChoice((prev) =>
            prev?.requestId === requestId ? null : prev,
          );
        }
        if (result.state === "done") {
          closeApprovalWindow(requestId);
          const voice = result.voice;
          const firstChunkReady = voice.chunks.some((c) => c.seq === 0);
          if (
            !voiceRequested ||
            !voiceOnRef.current ||
            voice.state !== "pending" ||
            firstChunkReady
          ) {
            return { reply: result.reply, voice, timings: result.timings };
          }
          // reply landed, insurance audio still generating: "…"
          lastDone = result;
          if (voiceDeadline === null) voiceDeadline = Date.now() + 190000;
          if (Date.now() >= voiceDeadline) {
            // too slow (no snapshot ever saw the server's own
            // expiry): device voice reads the reply instead,
            // with the same worker-timeout code the server
            // would have reported
            const timings = result.timings
              ? { ...result.timings, voiceFailReason: "worker-timeout" }
              : result.timings;
            if (timings) talkTimingsRef.current = timings;
            return {
              reply: result.reply,
              voice: { ...voice, state: "failed" },
              timings,
            };
          }
        } else if (result.state === "failed" || result.state === "none") {
          closeApprovalWindow(requestId);
          return { reply: null, voice: null, timings: talkTimingsRef.current };
        } else if (result.awaitingApproval) {
          // a HomeKit light operation inside this talk gets
          // the 15-second light grace; any other talk
          // operation keeps 5 seconds
          scheduleApprovalWindow(
            "talk",
            requestId,
            result.awaitingApprovalAt,
            result.serverNow,
            result.awaitingApprovalLight
              ? LIGHT_APPROVAL_GRACE_MS
              : APPROVAL_GRACE_MS,
          );
          // give the user time to notice the card and approve
          deadline = Math.max(deadline, Date.now() + 30 * 60 * 1000);
          replyLockUntil.current = Math.max(
            replyLockUntil.current,
            Date.now() + 30 * 60 * 1000,
          );
        } else {
          // still pending and no report standing (not reported
          // yet, or cleared when the operation returned): no
          // window, and an open one closes right away
          clearApprovalWindow("talk", requestId);
        }
      }
      if (voiceDeadline === null && Date.now() >= deadline) {
        closeApprovalWindow(requestId);
        return { reply: null, voice: null, timings: talkTimingsRef.current };
      }
      if (
        voiceDeadline !== null &&
        Date.now() >= voiceDeadline &&
        lastDone !== null
      ) {
        const timings = lastDone.timings
          ? { ...lastDone.timings, voiceFailReason: "worker-timeout" }
          : lastDone.timings;
        if (timings) talkTimingsRef.current = timings;
        return {
          reply: lastDone.reply,
          voice: { ...lastDone.voice, state: "failed" },
          timings,
        };
      }
      // Sleep until the next poll snapshot; null means the
      // wake-up timeout elapsed, so fetch once at the top.
      result = await waitTalkReplyChange(
        requestId,
        result,
        TALK_REPLY_WAKE_MS,
      );
    }
  };
  const waitForTalkReply = async (
    requestId: number,
    session: number,
    voiceRequested: boolean,
  ) => {
    try {
      const { reply, voice, timings } = await pollTalkReply(
        requestId,
        voiceRequested,
      );
      if (reply !== null) {
        // A background-agent chat switch flips the room
        // circuits server-side (applyAgentLightResults) with
        // no notification; the talkReply long poll observed
        // the reply landing, so refresh exactly the room
        // query locally and the room follows the result.
        // Fast/choice routes already seeded it from their
        // result — this one small refetch just confirms the
        // server copy, and nothing else refetches.
        diagNoteLocalRefetch("room");
        void queryClient.refetchQueries({
          queryKey: LIGHT_ROOM_KEY,
          exact: true,
        });
      }
      speakTalkResult(requestId, reply, voice, session, timings);
    } finally {
      // the result is back (or the wait gave up): guidance window off
      closeApprovalWindow(requestId);
      stopThinking();
      talkPendingRef.current = false;
      setTalkPending(false);
      // History needs no refresh here: send and the
      // foreground saves invalidated it from the server, an
      // agent write-back refetched it locally when the long
      // poll observed the reply (notifyTalkReply), and the
      // playback-start mark invalidates it again to lift the
      // mask; closed, reopening fetches fresh.
    }
  };
  // Light-button on/off fixed line: the handlers the
  // toggles call through buttonLightVoiceRef (declared
  // with the light state above, assigned here once the
  // talk wait/play helpers exist). begin runs inside the
  // tap gesture; settle waits on the same talkReply long
  // poll and plays through the same speakTalkResult as a
  // chat reply — daemon audio, insurance-queue wait,
  // device-voice fallback, parked-on-blocked, heard record
  // and timings all included — without touching
  // talkPending, so a chat send during the line supersedes
  // it instead of answering busy. cancel (a later toggle
  // that speaks nothing) supersedes only a still-current
  // button line; a later speaking toggle supersedes via
  // begin's new session.
  buttonLightVoiceRef.current = {
    begin: () => {
      const session = beginVoiceSession();
      buttonVoiceSessionRef.current = session;
      buttonVoiceRequestIdRef.current = null;
      // the newest operation supersedes a parked unheard
      // voice and any pending "heard" record, as a send does
      clearParkedVoice();
      cancelHeardTimer();
      // prime inside the gesture so the generated audio
      // arriving later (or the device-voice fallback) can
      // actually play
      primeVoiceAudio();
      primeDeviceVoice();
      talkSentAtMsRef.current = performance.now();
      talkClientTotalMsRef.current = null;
      // "…" only until playback starts, as for chat
      startThinking();
      return session;
    },
    settle: (talkRequestId, session) => {
      // superseded while the toggle request was in flight
      // (another toggle either way, a chat send):
      // the stale line never plays and never touches the
      // bubble the newer operation owns
      if (!isCurrentVoiceSession(session)) return;
      if (talkRequestId === null) {
        // no line was saved (voice-save failure): drop the
        // "…" instead of leaving it up
        buttonVoiceSessionRef.current = null;
        if (speech?.text === "…") {
          setSpeech(null);
          if (speechTimer.current) clearTimeout(speechTimer.current);
          replyLockUntil.current = 0;
        }
        return;
      }
      buttonVoiceRequestIdRef.current = talkRequestId;
      void (async () => {
        const { reply, voice, timings } = await pollTalkReply(
          talkRequestId,
          true,
        );
        if (!isCurrentVoiceSession(session)) return;
        speakTalkResult(talkRequestId, reply, voice, session, timings);
      })();
    },
    cancel: () => {
      const session = buttonVoiceSessionRef.current;
      if (session === null || !isCurrentVoiceSession(session)) return;
      buttonVoiceSessionRef.current = null;
      const requestId = buttonVoiceRequestIdRef.current;
      buttonVoiceRequestIdRef.current = null;
      // stop a pending/playing line; the settle/poll loops
      // see the stale session and drop their result
      beginVoiceSession();
      clearParkedVoice();
      cancelHeardTimer();
      if (
        requestId !== null &&
        pendingRevealRef.current?.requestId === requestId
      )
        pendingRevealRef.current = null;
      if (speech?.text === "…") {
        // not yet revealed: the dots go with the line
        setSpeech(null);
        if (speechTimer.current) clearTimeout(speechTimer.current);
        replyLockUntil.current = 0;
      } else if (requestId !== null) {
        // already revealed (playback had started): the text
        // stays until its timer, and the line counts as
        // heard so a reload/resume never replays it
        markVoiceHeard(requestId);
      }
    },
  };
  // Reopening the page while the agent is still working (sent from
  // an earlier visit): resume the thinking bubble and the
  // talkReply waiting long poll instead of leaving the reply
  // found only in the history. Generation continued server-side
  // while the page was closed (daemon at save time, insurance
  // queue via the supervisor/agent); getPendingTalk plus the
  // watcher's first fetch read the latest state, so a
  // reply saved, a voice ready/failed, or an approval report
  // from while the page was closed is picked up at once and
  // nothing is re-generated or double-saved. A voice already
  // heard on this device is not replayed (voiceHeard), and a
  // blocked autoplay parks behind "…" for the next tap.
  // If the reply already landed but its voice was never heard on
  // this device (the page was reloaded before the audio played),
  // resume the reply bubble and its voice instead of losing it;
  // a voice already heard here is not replayed.
  // The resume read itself must not be a single point of
  // failure: a transient getPendingTalk error right after a
  // reload used to drop the unheard reply for good (the bubble
  // then stopped on "…" or the voice simply never came). Retry
  // a few times with backoff, and run the same resume again
  // when the voice is toggled on later (toggleVoice), so a
  // reply that landed while the voice was off is still picked
  // up. One resume at a time; a talk already in flight or a
  // voice already parked owns the bubble.
  const resumeInFlightRef = useRef(false);
  const resumeTalk = async () => {
    if (
      resumeInFlightRef.current ||
      talkPendingRef.current ||
      parkedVoiceRef.current
    )
      return;
    resumeInFlightRef.current = true;
    try {
      let pending: Awaited<ReturnType<typeof api.getPendingTalk>> | null =
        null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          pending = await api.getPendingTalk({});
          break;
        } catch {
          if (attempt === 4) return;
          await new Promise((resolve) =>
            setTimeout(resolve, 800 * 2 ** attempt),
          );
          if (talkPendingRef.current || parkedVoiceRef.current) return;
        }
      }
      if (!pending) return;
      const {
        requestId,
        awaitingApproval,
        awaitingApprovalAt,
        awaitingApprovalLight,
        serverNow,
        timings,
        lightChoice: pendingLightChoice,
        resume,
      } = pending;
      if (timings) talkTimingsRef.current = timings;
      if (talkPendingRef.current || parkedVoiceRef.current) return;
      if (requestId !== null) {
        talkPendingRef.current = true;
        setTalkPending(true);
        // reopened while an approval report is standing: the
        // grace period is measured from the server report
        // time, so an old report shows the window at once and
        // a fresh one still waits out only its remainder
        // (15 seconds for a light operation, 5 otherwise)
        if (awaitingApproval)
          scheduleApprovalWindow(
            "talk",
            requestId,
            awaitingApprovalAt,
            serverNow,
            awaitingApprovalLight
              ? LIGHT_APPROVAL_GRACE_MS
              : APPROVAL_GRACE_MS,
          );
        // reopened during a light-choice wait: resume the
        // pick window from the stored state (the talkReply
        // loop below keeps it in sync from there)
        if (pendingLightChoice) {
          setLightChoiceError("");
          setLightChoice({
            requestId,
            targetOn: pendingLightChoice.targetOn,
          });
        }
        setHintVisible(false);
        startThinking();
        await waitForTalkReply(
          requestId,
          beginVoiceSession(),
          voiceOnRef.current,
        );
        return;
      }
      if (
        resume !== null &&
        voiceOnRef.current &&
        !voiceHeard(resume.requestId)
      ) {
        setHintVisible(false);
        if (resume.voice.state === "failed") {
          // device-voice fallback needs a gesture after a
          // reload too: park it for the next tap behind "…" —
          // the text appears only when the voice starts (or
          // after the parked reveal deadline, so it never
          // stops on the dots)
          diagNoteEvent("voice-blocked");
          parkVoice(resume);
          pendingRevealRef.current = {
            requestId: resume.requestId,
            reply: resume.reply,
            ms: 16000,
          };
          startThinking();
        } else if (
          resume.voice.state === "pending" &&
          !resume.voice.chunks.some((c) => c.seq === 0)
        ) {
          // insurance audio still generating after a reload: "…"
          // only, until it can play (or the fallback starts)
          talkPendingRef.current = true;
          setTalkPending(true);
          startThinking();
          await waitForTalkReply(
            resume.requestId,
            beginVoiceSession(),
            true,
          );
        } else {
          speakTalkResult(
            resume.requestId,
            resume.reply,
            resume.voice,
            beginVoiceSession(),
            resume.timings,
          );
        }
      }
    } catch {
      // no pending talk to resume (or not the owner); stay quiet
    } finally {
      resumeInFlightRef.current = false;
    }
  };
  resumeTalkRef.current = resumeTalk;
  useEffect(() => {
    void resumeTalkRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A parked reply voice (blocked for lack of a gesture after a
  // reload) retries on the next tap anywhere — buttons included,
  // in the capture phase without preventing or stopping the
  // tap's own action, so the control still does its job — and
  // also when the page is shown/focused again (pageshow,
  // visibilitychange back to visible, window focus), in case
  // audio was unlocked in the meantime. The one tap that does
  // not retry is the voice toggle itself: that tap turns the
  // voice off, which cancels the parked voice, so starting
  // playback first would only race the toggle.
  const tryPlayParkedVoice = () => {
    const parked = parkedVoiceRef.current;
    if (!parked || !voiceOnRef.current) return;
    // Consume the parked slot but leave the reveal timer
    // running: if this attempt blocks again, re-parking the
    // same reply keeps the original reveal deadline; if it
    // plays, reveal/done clears the timer via clearParkedVoice.
    parkedVoiceRef.current = null;
    setParkedVoiceHint(false);
    // begin the session first: it stops chunk audio, so priming
    // before it (the old order) cancelled the very unlock this
    // tap was supposed to provide
    const session = beginVoiceSession();
    primeVoiceAudio();
    primeDeviceVoice();
    speakTalkResult(
      parked.requestId,
      parked.reply,
      parked.voice,
      session,
      parked.timings ?? null,
    );
  };
  tryPlayParkedVoiceRef.current = tryPlayParkedVoice;
  const playParkedVoice = (e: ReactPointerEvent) => {
    if (
      e.target instanceof HTMLElement &&
      e.target.closest("[data-voice-toggle]") !== null
    ) {
      return;
    }
    tryPlayParkedVoice();
  };
  useEffect(() => {
    const retry = () => {
      if (document.visibilityState === "visible")
        tryPlayParkedVoiceRef.current?.();
    };
    window.addEventListener("pageshow", retry);
    window.addEventListener("focus", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("pageshow", retry);
      window.removeEventListener("focus", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, []);
  const doSubmitTalk = async () => {
    const text = talkInput.trim();
    if (!text) {
      setTalkError(UI.talkEmptyError);
      return;
    }
    if (talkPendingRef.current) return;
    diagNoteEvent("chat-send");
    talkPendingRef.current = true;
    approvalDismissedRef.current = null;
    cancelApprovalCandidate();
    setApprovalWindow(null);
    setTalkError("");
    setTalkInput("");
    setHintVisible(false);
    // sending never leaves (or opens) a side window behind the "…"
    setLightOpen(false);
    setHistoryOpen(false);
    // sending closes the keyboard and input back to the round chat
    // button (at wide width closeChat is a no-op and the bar stays
    // open); the "…" and reply play in the speech bubble
    closeChat();
    setTalkPending(true);
    heroRef.current?.poke();
    startThinking();
    // No spoken acknowledgement: it is a fixed line, and fixed
    // lines are never read in the device voice (without VM-side
    // TTS audio they stay silent — only "…" shows the wait). The
    // send tap still primes the shared audio element
    // so the generated audio arriving later can play.
    const session = beginVoiceSession();
    talkSentAtMsRef.current = performance.now();
    talkClientTotalMsRef.current = null;
    const voiceOnAtSend = voiceOnRef.current;
    // a new talk supersedes any parked unheard voice and any
    // pending "heard" record for the interrupted playback
    clearParkedVoice();
    cancelHeardTimer();
    if (voiceOnAtSend) {
      primeVoiceAudio();
      // also unlock the device voice in this tap, so the
      // fallback can actually speak if generation fails
      primeDeviceVoice();
    }
    const at = new Date();
    const nowLabel = formatNowLabel(at, PHASE_LABEL[dominantPhase(at)]);
    try {
      const result = await api.talkToCharacter({
        lang: LANG,
        voiceOn: voiceOnAtSend,
        message: text,
        nowLabel,
        weatherLabel: weather
          ? `${UI.weather[weather.kind]} ${weather.temp}°`
          : null,
      });
      if (result.status === "pending" && result.requestId !== null) {
        // The message was saved server-side and the send
        // invalidated the history from the server (foreground
        // path). Sending closed the history window, so
        // nothing refetches it here: reopening fetches fresh.
        // Chat light routes: a fast-route switch seeds the
        // room/job queries from this result (partial update,
        // no refetch), and an ambiguous target opens the pick
        // window at once (the talkReply loop keeps it synced).
        applyChatLightOutcomeRef.current(result);
        if (result.lightChoice) {
          setLightChoiceError("");
          setLightChoice({
            requestId: result.requestId,
            targetOn: result.lightChoice.targetOn,
          });
        }
        await waitForTalkReply(result.requestId, session, voiceOnAtSend);
        return;
      }
      // busy / unavailable carry a character-toned line from the
      // server; a failed start uses the usual failure line
      if (result.message) {
        const ms = 5200;
        replyLockUntil.current = Date.now() + ms;
        speak(result.message, ms);
      } else {
        speakTalkResult(null, null, null, session);
      }
    } catch {
      speakTalkResult(null, null, null, session);
    } finally {
      // waitForTalkReply already cleared these on the pending path;
      // clearing again is harmless
      stopThinking();
      talkPendingRef.current = false;
      setTalkPending(false);
    }
  };
  const submitTalk = (e: FormEvent) => {
    e.preventDefault();
    void doSubmitTalk();
  };
  // Send/close act on pointerdown, not click: tapping them first
  // blurs the input, the keyboard starts closing, and the chat
  // closes back to the round button — which can swallow the click
  // that follows, so the tap appeared to do nothing. preventDefault
  // also keeps the input focused until we close it ourselves. The
  // click handlers remain for keyboard/assistive activation and
  // ignore the click that trails a pointerdown-handled tap.
  const pointerTap = (action: () => void) => ({
    onPointerDown: (e: ReactPointerEvent) => {
      e.preventDefault();
      pointerHandledRef.current = {
        at: Date.now(),
        x: e.clientX,
        y: e.clientY,
      };
      action();
    },
    onClick: () => {
      if (Date.now() - pointerHandledRef.current.at < 700) return;
      // The pill only appears once the keyboard is measured open,
      // after the opening tap has ended, so its click cannot land
      // here; this guard is belt-and-braces for a click trailing
      // the pill's appearance, which is not a send/close intent.
      if (Date.now() - openedAtRef.current < 700) return;
      action();
    },
  });

  // Swallow the click trailing a send/close pointerdown tap when
  // it lands at the same spot on some other control: sending hides
  // the pill during pointerdown, so on pointerup the browser can
  // deliver the click to whatever was under the pill (the light
  // button at the right edge opened its window exactly that way).
  // Capture phase on the root runs before any button's own click
  // handler. Keyboard/assistive clicks carry no coordinates and
  // are never swallowed; neither is a genuine tap a moment later
  // or at a different place.
  // A long press on send/close must not outrun the guard window:
  // refresh the tap time when the finger lifts at the same spot,
  // so the 700ms is measured from release, not from pointerdown.
  const refreshPointerTap = (e: ReactPointerEvent) => {
    const tap = pointerHandledRef.current;
    if (tap.at === 0 || Date.now() - tap.at >= 5000) return;
    if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 64) return;
    tap.at = Date.now();
  };
  const suppressTrailingClick = (e: ReactMouseEvent) => {
    const tap = pointerHandledRef.current;
    if (tap.at === 0 || Date.now() - tap.at >= 700) return;
    if (e.clientX === 0 && e.clientY === 0) return;
    if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 64) return;
    if (
      e.target instanceof HTMLElement &&
      e.target.closest("[data-talk-button]") !== null
    ) {
      return; // the send/close button's own trailing click
    }
    e.preventDefault();
    e.stopPropagation();
  };

  // No scrolling. The room (Hero) is fixed to the whole screen:
  // from the very top of the webview — safe area cancelled,
  // viewport-fit=cover, every page layer behind it transparent so
  // no solid band can show at the top — to the very bottom, behind
  // the host's bottom navigation bar as well. (If the host's top
  // bar is an opaque native view the webview does not underlap,
  // nothing inside the space can paint behind it; the room then
  // starts at the webview's top edge, window and walls reaching
  // that edge with no background strip of ours in between.) In the
  // front view the floor stretches toward the viewer so the room
  // continues naturally to the bottom edge. Normally the only
  // chrome at the foot is the round chat button at the bottom
  // right, with the talk input laid transparently over it; tapping
  // it focuses the input directly, the keyboard opens with the
  // input just above it, and the room slides up a little so the character
  // stays visible. This root carries no background colour and no
  // transform: a transformed or tinted ancestor is exactly what
  // broke the keyboard reveal and painted the solid top band.
  return (
    <div
      ref={rootRef}
      onPointerDownCapture={playParkedVoice}
      onClickCapture={suppressTrailingClick}
      onPointerUpCapture={refreshPointerTap}
      onPointerCancelCapture={refreshPointerTap}
      className="fixed inset-x-0 top-0 overflow-hidden text-[var(--text)]"
      style={{
        // Exactly the measured full keyboard-free height in px —
        // the same value the Hero canvas uses. The old
        // max(100lvh, fullHeight) could make this root taller
        // than the height the pill offset was computed from,
        // dropping the pill behind the accessory bar by the
        // difference. The pill offset is the total lift resolved
        // once at open from this root's height (see keyboard.ts).
        height: fullHeight !== null ? `${fullHeight}px` : "100lvh",
      }}
    >
      <Hero
        ref={heroRef}
        now={now}
        weather={weather}
        weatherState={weatherState}
        onReloadWeather={reloadWeather}
        speech={speech}
        onSpeak={speak}
        onActivitySpeak={speakActivity}
        onInteract={hideHint}
        hintVisible={hintVisible && (isWide || chatPhase === "closed")}
        hintRaised={isWide}
        anchorScreenY={anchorScreenY}
        floorScreenY={floorScreenY}
        fullHeight={fullHeight}
        lights={roomLights}
        onToggleLight={toggleLight}
      />

      <DiagOverlay
        diagOn={diagOn}
        diagPreRef={diagPreRef}
        diagTapAtRef={diagTapAtRef}
        onToggleDiag={toggleDiag}
        expB={expB}
        expC={expC}
        onToggleExperiment={onToggleExperiment}
      />

      {/* Top-right column: the task-status card (案B) with the wave
          BGM, voice, chat-history and light toggles under it.
          The card is a semi-transparent glass card aligned to the
          right edge, starting level with the clock's date line; its
          width is capped so it can never reach the big clock on the
          left (the calc reserves the clock's ~12.5rem plus the right
          margin), and the buttons flow below whatever height the
          card takes instead of sitting at a fixed offset. The four
          buttons stay contiguous under the card and the history
          window opens below them (the light window is a
          near-fullscreen overlay outside the column), so opening
          a window never moves a button. The column stretches down
          to just above the chat button so the history window can
          flex into the remaining height; the column itself lets
          touches through to the room, only its children receive
          them. Each piece is a memoised leaf (see above), so a
          status change re-renders only the piece that shows it. */}
      <div
        className="pointer-events-none absolute right-4 z-10 flex flex-col items-end gap-2"
        style={{
          top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 1.3125rem)",
          bottom:
            "calc(max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) + 5.75rem)",
        }}
      >
      <TaskStatusCard />
      <SideButtons
        bgmOn={bgmOn}
        voiceOn={voiceOn}
        historyOpen={historyOpen}
        lightOpen={lightOpen}
        onToggleBgm={toggleBgm}
        onToggleVoice={toggleVoice}
        onToggleHistory={toggleHistoryWindow}
        onToggleLightWindow={toggleLightWindow}
      />
      {historyOpen && (
        <ChatHistoryWindow
          talkPending={talkPending}
          onClose={closeHistoryWindow}
        />
      )}
      </div>

      {/* light-job long-polling leaf: renders nothing, keeps
          job updates out of App's render path entirely */}
      <LightJobWatcher
        onApproval={onLightApproval}
        onApprovalDone={onLightApprovalDone}
        onFinished={onLightJobFinished}
        onPendingChange={onLightJobPendingChange}
        onTimings={onLightJobTimings}
      />

      {/* talk-reply event observer leaf: renders nothing, keeps
          talkReply refetches out of App's render path */}
      <TalkReplyWatcher
        requestId={talkReplyWatchId}
        onData={notifyTalkReply}
      />

      {lightOpen && (
        <LightWindow
          roomLights={roomLights}
          allLightsOn={allLightsOn}
          anyLightOn={anyLightOn}
          lightNote={lightNote}
          onLightNote={setLightNote}
          onToggleLight={toggleLight}
          onToggleAll={toggleAllLights}
          onClose={closeLightWindow}
        />
      )}

      {/* round chat button at the bottom right (the resting state,
          below wide width only — at PC width the bar below is
          always open instead): pure decoration now — the talk
          input itself lies over it and takes the tap, so the
          button never receives touches */}
      {!isWide && (
      <div
        aria-hidden
        className={`pointer-events-none absolute right-4 z-10 flex flex-col items-center gap-1 ${
          pillVisible ? "opacity-0" : "opacity-100"
        }`}
        style={{
          bottom:
            "calc(max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) + 0.75rem)",
        }}
      >
        <span className="flex h-14 w-14 items-center justify-center rounded-full border border-white/60 bg-white/90 text-[#3f7ea6] shadow-[0_10px_30px_rgba(60,100,140,0.35)]">
          <MessageCircle
            size={27}
            strokeWidth={1.8}
            fill="rgba(111,163,200,0.28)"
            aria-hidden
          />
        </span>
        {/* leading-4 fixes the label at 16px so the block is exactly
            76px tall (56 circle + 4 gap + 16 label) and the whole
            block's centre sits 38px above its bottom edge — the
            hint in Hero centres itself on that point */}
        <span className="text-[11px] font-light leading-4 tracking-[0.14em] text-white [text-shadow:0_1px_8px_rgba(40,70,100,0.7)]">
          {UI.chatLabel}
        </span>
      </div>
      )}

      {/* talk input: one always-mounted input. At wide width it is
          simply the always-open bar at the bottom. Below that,
          while closed — and
          throughout opening, until the keyboard is measured open —
          it is a transparent 56px-wide, 76px-tall box laid exactly
          over the chat button (circle + label) and is the only
          part of the bar that takes touches, so the tap focuses
          the input directly and WKWebView reveals it above the
          keyboard; the send/close buttons stay hidden meanwhile,
          so the opening tap's trailing click cannot land on them
          and blur the input (the old intermittent failure). No
          ancestor hides it (no invisible / opacity-0 / transform /
          aria-hidden): that hiding is what made programmatic focus
          skip the reveal. Once open it is the full pill bar with
          CSS bottom = the total lift resolved once at commit
          (keyboard body + accessory bar + gap), fixed while open,
          so it sits just above the accessory bar on this host
          where visualViewport never shrinks. No bottom transition:
          the lift is decided in one step at commit, and closing
          hides the pill in one step too — the resting box and
          button are back the instant the chat closes. */}
      <div
        className="pointer-events-none absolute inset-x-0 z-20 px-4"
        style={{
          bottom:
            barVisible && barLiftPx > 0
              ? `${barLiftPx}px`
              : "max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px))",
        }}
      >
        {/* while closed the column is full-width so the transparent
            input's right edge lands exactly over the chat button at
            the screen's right edge, even on wide screens where the
            open pill bar is centred with a max width */}
        <div
          className={
            barVisible
              ? `mx-auto w-full max-w-xl sm:max-w-2xl ${barLiftPx > 0 ? "" : "pb-3"}`
              : "w-full pb-3"
          }
        >
          {talkError && barVisible && (
            <p
              className="mb-2 text-center text-xs font-light tracking-[0.06em] text-white [text-shadow:0_1px_8px_rgba(40,70,100,0.7)]"
              role="alert"
            >
              {talkError}
            </p>
          )}
          <div ref={talkBarRef} className="flex items-center justify-end gap-2">
            <button
              type="button"
              {...pointerTap(closeChat)}
              // not a tab stop, like the send button, so the iOS
              // keyboard accessory bar's prev/next stay disabled
              tabIndex={-1}
              data-talk-button
              aria-label={UI.talkCloseAria}
              className={`pointer-events-auto h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/50 bg-[var(--surface)] text-[var(--text)] shadow-[0_10px_36px_rgba(60,100,140,0.35)] ${
                // no close button at wide width: the bar stays open
                pillVisible && !isWide ? "flex" : "hidden"
              }`}
            >
              <X size={17} strokeWidth={1.5} aria-hidden />
            </button>
            <form
              onSubmit={submitTalk}
              aria-label={UI.talkFormAria(CHARACTER_NAME)}
              className={
                barVisible
                  ? "pointer-events-none flex min-w-0 flex-1 items-center gap-2 rounded-full border border-white/50 bg-[var(--surface)] p-1.5 shadow-[0_10px_36px_rgba(60,100,140,0.35)] transition-colors focus-within:border-white/85"
                  : "pointer-events-none flex h-[4.75rem] w-14 shrink-0 items-center"
              }
            >
              <input
                {...FIELDS.talkToCharacter.message}
                ref={talkInputRef}
                value={talkInput}
                onChange={(e) => {
                  setTalkInput(e.target.value);
                  if (talkError) setTalkError("");
                }}
                onFocus={onTalkFocus}
                onBlur={onTalkBlur}
                onPointerDown={onTalkPointerDown}
                data-talk-input
                required={false}
                autoCapitalize="off"
                spellCheck={false}
                placeholder={UI.talkPlaceholder(CHARACTER_NAME)}
                aria-label={
                  barVisible
                    ? UI.talkMessageAria(CHARACTER_NAME)
                    : UI.talkOpenAria(CHARACTER_NAME)
                }
                enterKeyHint="send"
                autoComplete="off"
                autoCorrect="off"
                className={
                  barVisible
                    ? "talk-input pointer-events-auto min-w-0 flex-1 bg-transparent px-3.5 py-2 text-[16px] font-light tracking-[0.03em] text-[var(--text)] opacity-100 outline-none placeholder:text-[var(--dim)]"
                    : "talk-input pointer-events-auto h-full w-full bg-transparent px-0 text-[16px] text-transparent opacity-[0.02] caret-transparent outline-none placeholder:text-transparent"
                }
              />
              <button
                type="button"
                {...pointerTap(() => void doSubmitTalk())}
                // not a tab stop on mobile: the input stays the only
                // form field, so the iOS keyboard accessory bar's
                // prev/next stay disabled; tabbable at wide width
                tabIndex={isWide ? 0 : -1}
                disabled={talkPending}
                className={`pointer-events-auto h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] shadow-[0_6px_18px_rgba(100,140,175,0.35)] outline-none transition-opacity disabled:opacity-50 ${
                  barVisible ? "flex" : "hidden"
                }`}
                data-talk-button
                aria-label={UI.talkSendAria(CHARACTER_NAME)}
              >
                <Send size={17} strokeWidth={1.5} aria-hidden />
              </button>
            </form>
          </div>
        </div>
      </div>

      {/* parked reply voice: the bubble is on "…" until a tap
          unlocks playback, so say so instead of stopping
          silently on the dots (the text itself still appears
          only when the voice starts, or after the parked
          reveal deadline) */}
      {parkedVoiceHint && (
        <div
          aria-live="polite"
          className="frosted-window pointer-events-none absolute left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/40 px-3 py-1 text-[11px] font-light tracking-[0.08em] text-white"
          style={{
            bottom:
              "calc(max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) + 5.75rem)",
            background: "rgba(38, 64, 92, 0.55)",
          }}
        >
          {UI.parkedVoiceHint}
        </div>
      )}

      {lightChoice !== null && (
        <LightChoiceWindow
          targetOn={lightChoice.targetOn}
          choosing={lightChoosing}
          error={lightChoiceError}
          onChoose={chooseLightChoice}
        />
      )}

      {approvalWindow !== null && (
        <ApprovalWindow onDismiss={dismissApprovalWindow} />
      )}
    </div>
  );
}
