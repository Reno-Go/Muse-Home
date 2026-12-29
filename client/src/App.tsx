import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, MessageCircle, RefreshCw, Send, Waves, X } from "lucide-react";
import {
  Hero,
  type HeroHandle,
  type HeroWeather,
  type WeatherState,
} from "./Hero";
import { PHASE_LABEL, dominantPhase, pickLine } from "./scene";
import { TALK_FAILURE_LINE } from "./lines";
import { LANG, UI, formatMonthDay, formatNowLabel, formatTime } from "./i18n";
import { api } from "./api";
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
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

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
 * rounded to 3 decimals (~100 m — plenty for weather, and less
 * precise than the device reported) and sent as latitude/longitude
 * in that order, signs untouched. timezone=auto makes the daily
 * max/min follow the local date at the location instead of UTC.
 * Throws on HTTP errors, a missing/invalid current reading, or the
 * 10 s abort, so the caller can retry once.
 */
async function fetchWeather(latitude: number, longitude: number): Promise<HeroWeather> {
  const params = new URLSearchParams({
    latitude: latitude.toFixed(3),
    longitude: longitude.toFixed(3),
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

  const load = () => {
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
          setWeather(w);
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
  };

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
          } else if (candidate > fullRef.current) {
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

type TalkTurn = { role: "user" | "character"; text: string };

// ---------- wave BGM: generated with Web Audio, no audio file ----------
// Looped filtered noise whose brightness and volume swell slowly on
// incommensurate LFOs, so it reads as waves washing in and out rather
// than a repeating sample. Created on the first tap (autoplay rules),
// faded in/out on toggle, and suspended while off.
interface WaveBgm {
  ctx: AudioContext;
  master: GainNode;
}

function createWaveBgm(): WaveBgm | null {
  const AC =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AC) return null;
  const ctx = new AC();
  const master = ctx.createGain();
  master.gain.value = 0;
  master.connect(ctx.destination);

  // 4s of white noise, ends crossfaded so the loop has no seam
  const len = ctx.sampleRate * 4;
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const fade = Math.floor(ctx.sampleRate * 0.5);
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    const idx = len - fade + i;
    data[idx] = (data[idx] ?? 0) * (1 - t) + (data[i] ?? 0) * t;
  }
  const noise = ctx.createBufferSource();
  noise.buffer = buffer;
  noise.loop = true;

  // main wash: low-passed noise, brightness and volume swelling
  const wash = ctx.createBiquadFilter();
  wash.type = "lowpass";
  wash.frequency.value = 520;
  wash.Q.value = 0.4;
  const swell = ctx.createGain();
  swell.gain.value = 0.55;
  noise.connect(wash).connect(swell).connect(master);

  // foam hiss on top, swelling on its own slower cycle
  const foam = ctx.createBiquadFilter();
  foam.type = "bandpass";
  foam.frequency.value = 1800;
  foam.Q.value = 0.6;
  const foamGain = ctx.createGain();
  foamGain.gain.value = 0.05;
  noise.connect(foam).connect(foamGain).connect(master);

  const lfo = (hz: number, depth: number, target: AudioParam) => {
    const osc = ctx.createOscillator();
    osc.frequency.value = hz;
    const amount = ctx.createGain();
    amount.gain.value = depth;
    osc.connect(amount).connect(target);
    osc.start();
  };
  lfo(0.09, 260, wash.frequency); // ~11s brightness swell
  lfo(0.07, 0.3, swell.gain); // ~14s volume swell
  lfo(0.11, 0.035, foamGain.gain); // ~9s foam swell

  noise.start();
  return { ctx, master };
}

const BGM_VOLUME = 0.4; // modest; the swell peaks stay gentle

export function App() {
  const heroRef = useRef<HeroHandle>(null);
  const [now, setNow] = useState(() => new Date());
  const [hintVisible, setHintVisible] = useState(true);
  const [talkInput, setTalkInput] = useState("");
  const [talkError, setTalkError] = useState("");
  const [talkPending, setTalkPending] = useState(false);
  const talkPendingRef = useRef(false);
  // suppresses the click that follows a pointerdown-handled tap
  const pointerHandledAtRef = useRef(0);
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
  const diagPreRef = useRef<HTMLPreElement>(null);
  const diagTapAtRef = useRef(0);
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
  // Work running in the main chat / sub chats, shown right-aligned
  // at the right edge beside the clock. There is no API for it, so
  // the user's agent checks and saves a snapshot (see actions.ts).
  // Token use is bounded: an automatic check only when the snapshot
  // is over 10 minutes old (server enforces a 5-minute minimum
  // interval between checks), tapping the area checks manually, and
  // while a check runs the client only re-reads the saved snapshot.
  const queryClient = useQueryClient();
  const taskStatus = useQuery({
    queryKey: ["taskStatus"],
    queryFn: () => api.getTaskStatus({ lang: LANG }),
    refetchInterval: (query) =>
      query.state.data?.state === "checking" ? 4000 : false,
  });
  const requestTaskCheck = useMutation({
    mutationFn: () => api.requestTaskStatus({ lang: LANG }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["taskStatus"] });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ["taskStatus"] });
    },
  });
  const autoCheckedRef = useRef(false);
  useEffect(() => {
    const data = taskStatus.data;
    if (!data?.available || autoCheckedRef.current) return;
    if (data.state === "checking") return;
    const staleMs = data.updatedAt
      ? Date.now() - new Date(data.updatedAt).getTime()
      : Number.POSITIVE_INFINITY;
    if (staleMs > 10 * 60 * 1000) {
      autoCheckedRef.current = true;
      requestTaskCheck.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskStatus.data]);
  // chat history window: saved input/reply pairs (owner only on the
  // server), fetched when the window is first opened and refreshed
  // after each new exchange
  const [historyOpen, setHistoryOpen] = useState(false);
  const chatHistory = useQuery({
    queryKey: ["chatHistory"],
    queryFn: () => api.getChatHistory({}),
    enabled: historyOpen,
  });
  const historyScrollRef = useRef<HTMLDivElement>(null);
  const historyCount = chatHistory.data?.messages.length ?? 0;
  useEffect(() => {
    if (!historyOpen) return;
    const el = historyScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [historyOpen, historyCount]);
  useEffect(() => {
    if (!historyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [historyOpen]);
  const [speech, setSpeech] = useState<{ text: string; key: number } | null>(null);
  const { weather, state: weatherState, reload: reloadWeather } = useWeather();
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
      const text = formatKeyboardDiag();
      const el = diagPreRef.current;
      if (el && text !== lastText) {
        lastText = text;
        el.textContent = text;
      }
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [diagOn, pillVisible, liftPx, anchorScreenY, floorScreenY]);
  const toggleDiag = () => {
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
  };
  const speechTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // recent conversation for the AI reply; page-local, never stored
  const historyRef = useRef<TalkTurn[]>([]);
  // wave BGM (Web Audio, generated in-page; starts only on tap)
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

  const toggleBgm = () => {
    if (!bgmRef.current) bgmRef.current = createWaveBgm();
    const bgm = bgmRef.current;
    if (!bgm) return;
    const { ctx, master } = bgm;
    if (bgmSuspendTimer.current) clearTimeout(bgmSuspendTimer.current);
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    if (bgmOn) {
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
  };

  const speak = (text: string, ms = 3800) => {
    setSpeech({ text, key: Date.now() });
    if (speechTimer.current) clearTimeout(speechTimer.current);
    speechTimer.current = setTimeout(() => setSpeech(null), ms);
  };

  // While a talk reply (or the thinking bubble) is showing, idle
  // chatter (sleep talk etc.) must not overwrite it.
  const replyLockUntil = useRef(0);
  const speakActivity = (text: string) => {
    if (Date.now() < replyLockUntil.current) return;
    speak(text);
  };

  // greeting shortly after opening
  useEffect(() => {
    const id = setTimeout(() => speak(pickLine(null)), 800);
    return () => {
      clearTimeout(id);
      if (speechTimer.current) clearTimeout(speechTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 20000);
    return () => clearInterval(id);
  }, []);

  // talk box: Muse's AI answers as the character (CHARACTER_NAME in
  // config.ts), spoken in the room's speech
  // bubble only. A thinking bubble shows while waiting; on failure the
  // bubble says so instead of going silent.
  const doSubmitTalk = async () => {
    const text = talkInput.trim();
    if (!text) {
      setTalkError(UI.talkEmptyError);
      return;
    }
    if (talkPendingRef.current) return;
    talkPendingRef.current = true;
    setTalkError("");
    setTalkInput("");
    setHintVisible(false);
    // sending closes the keyboard and input back to the round chat
    // button (at wide width closeChat is a no-op and the bar stays
    // open); the thinking dots and reply play in the speech bubble
    closeChat();
    setTalkPending(true);
    heroRef.current?.poke();
    replyLockUntil.current = Date.now() + 60000;
    // thinking bubble: dots cycling . → .. → … until the reply lands.
    // Same speech key throughout so the bubble doesn't re-pop each step.
    const thinkKey = Date.now();
    const frames = [".", "..", "…"];
    let frame = 0;
    setSpeech({ text: frames[0] ?? ".", key: thinkKey });
    if (speechTimer.current) clearTimeout(speechTimer.current);
    speechTimer.current = setTimeout(() => setSpeech(null), 60000);
    const dotTimer = setInterval(() => {
      frame = (frame + 1) % frames.length;
      setSpeech({ text: frames[frame] ?? "…", key: thinkKey });
    }, 400);
    const at = new Date();
    const nowLabel = formatNowLabel(at, PHASE_LABEL[dominantPhase(at)]);
    try {
      const { reply } = await api.talkToCharacter({
        lang: LANG,
        message: text,
        history: historyRef.current.slice(-8),
        nowLabel,
        weatherLabel: weather
          ? `${UI.weather[weather.kind]} ${weather.temp}°`
          : null,
      });
      historyRef.current = [
        ...historyRef.current,
        { role: "user" as const, text },
        { role: "character" as const, text: reply },
      ].slice(-8);
      // the pair was saved server-side (owner); refresh the window
      void queryClient.invalidateQueries({ queryKey: ["chatHistory"] });
      const ms = Math.min(14000, Math.max(5200, 2600 + reply.length * 110));
      replyLockUntil.current = Date.now() + ms;
      speak(reply, ms);
      heroRef.current?.poke();
    } catch {
      const ms = 5200;
      replyLockUntil.current = Date.now() + ms;
      speak(TALK_FAILURE_LINE, ms);
    } finally {
      clearInterval(dotTimer);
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
      pointerHandledAtRef.current = Date.now();
      action();
    },
    onClick: () => {
      if (Date.now() - pointerHandledAtRef.current < 700) return;
      // The pill only appears once the keyboard is measured open,
      // after the opening tap has ended, so its click cannot land
      // here; this guard is belt-and-braces for a click trailing
      // the pill's appearance, which is not a send/close intent.
      if (Date.now() - openedAtRef.current < 700) return;
      action();
    },
  });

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
        onInteract={() => setHintVisible(false)}
        hintVisible={hintVisible && (isWide || chatPhase === "closed")}
        hintRaised={isWide}
        anchorScreenY={anchorScreenY}
        floorScreenY={floorScreenY}
        fullHeight={fullHeight}
      />

      {/* keyboard diagnostic readout: measured values for a
          screenshot on the real device (see keyboardDiag.ts).
          The chip toggles it (persisted); pointerdown is
          preventDefaulted so tapping it never blurs the talk
          input or focuses anything. The toggle chip sits at the
          left edge under the clock and the weather button; the
          readout window opens to the right of the chip (never
          over it, so the chip stays tappable) and stays at the
          very top of the screen so the open keyboard can never
          cover the measured values in the screenshot. */}
      {KEYBOARD_DIAG && (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-pressed={diagOn}
            aria-label={UI.diagToggleAria}
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              toggleDiag();
            }}
            className="absolute z-[60] flex h-[22px] min-h-0 w-10 items-center justify-center rounded-full border border-white/40 bg-black/35 text-[10px] font-light tracking-[0.08em] text-white backdrop-blur-md"
            style={{
              // left edge aligned with the clock / weather button
              // (left-5 = 1.25rem), and low enough to clear the
              // weather button shown while no weather is loaded:
              // that button spans 8.625rem–10.625rem, so 11.5rem
              // leaves a 14px gap; with weather loaded the weather
              // line ends around 8.1rem, well clear of the chip
              left: "1.25rem",
              top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 11.5rem)",
            }}
          >
            {diagOn ? UI.diagChipOn : UI.diagChipOff}
          </button>
          {diagOn && (
            <pre
              ref={diagPreRef}
              aria-hidden
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                diagTapAtRef.current = Date.now();
              }}
              className="fixed z-50 whitespace-pre-wrap break-all rounded-lg px-2 py-1.5 font-mono text-[10px] leading-[1.45] text-white"
              style={{
                // right of the toggle chip (1.25rem offset + 2.5rem
                // chip + 0.5rem gap) and stretched to the right
                // edge (0.5rem margin) so the readout uses the
                // full available width instead of wrapping tall
                left: "4.25rem",
                right: "0.5rem",
                top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 0.5rem)",
                background: "rgba(0,0,0,0.55)",
                pointerEvents: "auto",
              }}
            />
          )}
        </>
      )}

      {/* Top-right column: the task-status card (案B) with the wave
          BGM toggle under it and the chat-history toggle under that.
          The card is a semi-transparent glass card aligned to the
          right edge, starting level with the clock's date line; its
          width is capped so it can never reach the big clock on the
          left (the calc reserves the clock's ~12.5rem plus the right
          margin), and the buttons flow below whatever height the
          card takes instead of sitting at a fixed offset. The column
          stretches down to just above the chat button so the history
          window can flex into the remaining height; the column
          itself lets touches through to the room, only its children
          receive them. */}
      <div
        className="pointer-events-none absolute right-4 z-10 flex flex-col items-end gap-2"
        style={{
          top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 1.3125rem)",
          bottom:
            "calc(max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) + 5.75rem)",
        }}
      >
      {/* work running in the main chat / sub chats, right-aligned in
          the card. Tap to ask the agent to re-check (throttled
          server-side to once per 5 minutes); the footer shows when
          the snapshot was taken. Hidden for non-owners, whose
          getTaskStatus returns available=false. */}
      {taskStatus.data?.available && (
        <button
          type="button"
          onClick={() => requestTaskCheck.mutate()}
          disabled={
            taskStatus.data.state === "checking" || requestTaskCheck.isPending
          }
          aria-label={UI.taskCheckAria}
          className="pointer-events-auto w-[min(41vw,15rem,calc(100vw-13.5rem))] shrink-0 rounded-2xl border border-white/40 bg-[#2c4f73]/30 px-3.5 py-2.5 text-right text-white shadow-[0_8px_28px_rgba(40,70,100,0.25)] backdrop-blur-md [text-shadow:0_1px_8px_rgba(40,70,100,0.6)] disabled:opacity-90"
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
      )}

      {/* wave BGM toggle: small glass button under the task card,
          right-aligned with it; tap to fade the waves in or out */}
      <button
        type="button"
        onClick={toggleBgm}
        aria-pressed={bgmOn}
        aria-label={bgmOn ? UI.bgmStopAria : UI.bgmPlayAria}
        className={`pointer-events-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-full border backdrop-blur-md transition-colors ${
          bgmOn
            ? "border-white/70 bg-white/70 text-[#36536e]"
            : "border-white/35 bg-white/20 text-white/85"
        }`}
      >
        <Waves size={17} strokeWidth={1.5} aria-hidden />
      </button>

      {/* chat history toggle: under the wave BGM button */}
      <button
        type="button"
        onClick={() => setHistoryOpen((open) => !open)}
        aria-pressed={historyOpen}
        aria-expanded={historyOpen}
        aria-label={historyOpen ? UI.historyCloseAria : UI.historyOpenAria}
        className={`pointer-events-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-full border backdrop-blur-md transition-colors ${
          historyOpen
            ? "border-white/70 bg-white/70 text-[#36536e]"
            : "border-white/35 bg-white/20 text-white/85"
        }`}
      >
        <History size={17} strokeWidth={1.5} aria-hidden />
      </button>

      {/* chat history window: translucent glass over the room (the
          room stays visible through it), scrollable, with a close
          button. Fills the column height left below the buttons,
          stopping above the chat button. */}
      {historyOpen && (
        <section
          role="dialog"
          aria-label={UI.historyTitle}
          className="chat-history-window pointer-events-auto flex min-h-0 w-[min(88vw,22rem)] flex-1 flex-col overflow-hidden rounded-3xl border border-white/40 bg-[#2c4f73]/30 text-white shadow-[0_8px_28px_rgba(40,70,100,0.25)] backdrop-blur-md"
        >
          <div className="flex shrink-0 items-center justify-between py-2 pl-4 pr-2">
            <h2 className="text-[11px] font-light tracking-[0.14em] text-white/85 [text-shadow:0_1px_8px_rgba(40,70,100,0.6)]">
              {UI.historyTitle}
            </h2>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              aria-label={UI.historyWindowCloseAria}
              className="flex h-8 w-8 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/20"
            >
              <X size={16} strokeWidth={1.5} aria-hidden />
            </button>
          </div>
          <div
            ref={historyScrollRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-3.5"
          >
            {chatHistory.isPending ? (
              <p className="pt-6 text-center text-[12px] font-light tracking-[0.06em] text-white/85">
                {UI.historyLoading}
              </p>
            ) : chatHistory.isError ? (
              <div className="pt-6 text-center">
                <p className="text-[12px] font-light leading-relaxed tracking-[0.06em] text-white/85">
                  {UI.historyLoadFailed}
                </p>
                <button
                  type="button"
                  onClick={() => void chatHistory.refetch()}
                  className="mt-3 rounded-full border border-white/50 bg-white/20 px-4 py-1.5 text-[12px] font-light tracking-[0.06em] text-white"
                >
                  {UI.historyRetry}
                </button>
              </div>
            ) : !chatHistory.data?.available ? (
              <p className="pt-6 text-center text-[12px] font-light leading-relaxed tracking-[0.06em] text-white/85">
                {UI.historyOwnerOnly}
              </p>
            ) : chatHistory.data.messages.length === 0 && !talkPending ? (
              <p className="pt-6 text-center text-[12px] font-light leading-relaxed tracking-[0.06em] text-white/85">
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
                        className={`mb-0.5 text-[10px] font-light tracking-[0.06em] text-white/75 [text-shadow:0_1px_8px_rgba(40,70,100,0.6)] ${mine ? "text-right" : ""}`}
                      >
                        {mine ? USER_NAME : CHARACTER_NAME}{UI.nameTimeSeparator}{timeLabel}
                      </p>
                      <p
                        className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[13px] font-light leading-relaxed tracking-[0.03em] ${
                          mine
                            ? "rounded-br-md bg-white/80 text-[#36536e]"
                            : "rounded-bl-md border border-white/25 bg-[#2c4f73]/45 text-white"
                        }`}
                      >
                        {m.text}
                      </p>
                    </div>
                  );
                })}
                {talkPending && (
                  <p className="self-start rounded-2xl rounded-bl-md border border-white/25 bg-[#2c4f73]/45 px-3 py-2 text-[13px] font-light tracking-[0.2em] text-white/85">
                    …
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
      )}
      </div>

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
        <span className="flex h-14 w-14 items-center justify-center rounded-full border border-white/60 bg-white/80 text-[#3f7ea6] shadow-[0_10px_30px_rgba(60,100,140,0.35)] backdrop-blur-md">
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
              className={`pointer-events-auto h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/50 bg-[var(--surface)] text-[var(--text)] shadow-[0_10px_36px_rgba(60,100,140,0.35)] backdrop-blur-md ${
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
                  ? "pointer-events-none flex min-w-0 flex-1 items-center gap-2 rounded-full border border-white/50 bg-[var(--surface)] p-1.5 shadow-[0_10px_36px_rgba(60,100,140,0.35)] backdrop-blur-md transition-colors focus-within:border-white/85"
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
    </div>
  );
}
