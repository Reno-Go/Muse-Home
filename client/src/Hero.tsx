import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSun,
  Snowflake,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { RoomScene, type RoomLightCircuit, type RoomLights } from "./room3d";
import {
  pickDanceLine,
  pickLine,
  pickPetLine,
  type WeatherKind,
} from "./scene";
import { INTERACTION_LINES } from "./lines";
import { UI } from "./i18n";
import { diagNoteRender } from "./reloadDiag";

export interface HeroWeather {
  kind: Exclude<WeatherKind, null>;
  temp: number;
  max: number | null;
  min: number | null;
}

/**
 * Weather fetch state. The failure states are kept apart so the
 * weather button can say what went wrong (and stays tappable to
 * retry): permission denied, position unavailable, position
 * timeout, or the weather request itself failing.
 */
export type WeatherState =
  | "idle"
  | "loading"
  | "denied"
  | "unavailable"
  | "timeout"
  | "fetch-failed";

export interface HeroHandle {
  poke: () => void;
  /** room camera liftCurrent, for the keyboard diagnostic readout */
  getCameraLift: () => number;
  /**
   * Hold WebGL quality-tier changes while a window is open or a
   * light job runs: stepping the tier reallocates the drawing
   * buffer, a whole-room flicker that reads as a page reload.
   * Imperative (like setLights) so it never re-renders Hero.
   */
  setQualityHold: (held: boolean) => void;
}

// Button label per failure state (each already says "retry": the
// button itself re-runs the fetch when tapped).
const WEATHER_FAILURE_LABEL: Record<
  Exclude<WeatherState, "idle" | "loading">,
  string
> = {
  denied: UI.weatherDenied,
  unavailable: UI.weatherUnavailable,
  timeout: UI.weatherTimeout,
  "fetch-failed": UI.weatherFetchFailed,
};

const WEATHER_ICON: Record<HeroWeather["kind"], LucideIcon> = {
  clear: Sun,
  cloudy: Cloud,
  rain: CloudRain,
  snow: Snowflake,
  fog: CloudFog,
  thunder: CloudLightning,
};

interface HeroProps {
  now: Date;
  weather: HeroWeather | null;
  weatherState: WeatherState;
  onReloadWeather: () => void;
  speech: { text: string; key: number } | null;
  onSpeak: (text: string) => void;
  // idle/activity chatter from the scene; kept separate so it never
  // overwrites a talk reply the user just triggered
  onActivitySpeak: (text: string) => void;
  onInteract: () => void;
  hintVisible: boolean;
  // wide layout: the talk bar is always open at the bottom, so the
  // hint strip sits above it instead of along the foot
  hintRaised: boolean;
  // while the talk bar is up: screen-Y fraction (from the top) of
  // the bar's top edge, which the desk legs' bottom edge is kept
  // at by sliding the room up just enough; null = resting framing
  anchorScreenY: number | null;
  // while the talk bar is up: screen-Y fraction of the bar's bottom
  // edge, the line the temporarily stretched floor's front edge is
  // kept at (never past it, so no floor tongue covers the accessory
  // bar); null = resting framing
  floorScreenY: number | null;
  // frozen keyboard-free height, same as the App root, so the room
  // canvas and the root never disagree about the screen foot
  fullHeight: number | null;
  // the room's four light circuits (bed / sofa / floor / main),
  // switched from the light window and by bidirectional HomeKit sync
  lights: RoomLights;
  // tapping a lamp in the room (the sphere lamp = sofa circuit,
  // the floor lamp in front of it = floor circuit) toggles that
  // circuit through the same path as the light window (incl. real link)
  onToggleLight: (circuit: RoomLightCircuit) => void;
}


// Partial-update leaves inside the room overlay: the clock /
// weather, the speech bubble, and the hint each re-render only
// when their own props change, so e.g. a new speech line (every
// few seconds of idle chatter) updates the bubble's text alone
// and never touches the clock, the hint, or the canvas section.
const ClockWeather = memo(function ClockWeather({
  now,
  weather,
  weatherState,
  onReloadWeather,
}: {
  now: Date;
  weather: HeroWeather | null;
  weatherState: WeatherState;
  onReloadWeather: () => void;
}) {
  diagNoteRender("heroClock");
  const WeatherIcon = weather ? WEATHER_ICON[weather.kind] : CloudSun;
  const dateLabel = `${now.getFullYear()}.${now.getMonth() + 1}.${now.getDate()}`;
  const timeLabel = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return (
    <>
      <div
        className="absolute left-5 flex flex-col items-start text-white [text-shadow:0_1px_10px_rgba(40,70,100,0.6)]"
        style={{
          top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 1.3125rem)",
        }}
      >
        <span className="text-[11px] font-light tracking-[0.22em]">{dateLabel}</span>
        <span className="mt-1 text-[64px] font-extralight leading-none tracking-[0.04em] tabular-nums">{timeLabel}</span>
        {weather && (
          <span className="mt-2 flex items-center gap-1.5 text-xs font-light tracking-[0.12em]">
            <WeatherIcon size={14} strokeWidth={1.5} aria-hidden />
            {UI.weather[weather.kind]} {weather.temp}°
            {weather.max !== null && weather.min !== null && (
              <span className="text-white/75">
                {weather.max}° / {weather.min}°
              </span>
            )}
          </span>
        )}
      </div>

      {!weather && (
        <button
          type="button"
          data-chrome-interactive
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onReloadWeather}
          disabled={weatherState === "loading"}
          aria-busy={weatherState === "loading"}
          className="pointer-events-auto absolute left-5 flex h-8 max-w-[calc(100%-2.5rem)] items-center gap-1.5 whitespace-nowrap rounded-full bg-white/25 px-3.5 text-xs font-light tracking-[0.12em] text-white disabled:opacity-70"
          style={{
            // under the clock (date + big time end ~8.2rem down), so
            // it never collides with the top-right task card / BGM;
            // fixed 2rem height, so its bottom edge is at 10.625rem
            // and the diagnostic chip below (11.5rem) keeps a clear gap
            top: "calc(var(--header-height, 0px) + var(--twsa-safe-area-inset-top, 0px) + 8.625rem)",
          }}
          aria-label={
            weatherState === "idle" || weatherState === "loading"
              ? UI.weatherShowAria
              : `${WEATHER_FAILURE_LABEL[weatherState]} — ${UI.weatherRetryAria}`
          }
        >
          <CloudSun size={15} strokeWidth={1.5} aria-hidden className="shrink-0" />
          <span className="truncate">
            {weatherState === "loading"
              ? UI.weatherLoading
              : weatherState === "idle"
                ? UI.weatherHere
                : WEATHER_FAILURE_LABEL[weatherState]}
          </span>
        </button>
      )}
    </>
  );
});

// The bubble element is never remounted for a new line (no key):
// the text updates in place, so the character-following position
// the scene writes directly into its style is kept instead of
// snapping back to the centre and jumping to the character on
// the next frame — a visible screen switch on every line. The
// pop animation plays only when the bubble first appears.
const SpeechBubble = memo(function SpeechBubble({
  text,
  bubbleRef,
}: {
  text: string | null;
  bubbleRef: RefObject<HTMLDivElement | null>;
}) {
  diagNoteRender("heroBubble");
  if (!text) return null;
  return (
        <div
          ref={bubbleRef}
          style={{ left: "50%", top: "52%" }}
          className="hero-speech pointer-events-none absolute w-max min-w-16 max-w-[80%] -translate-x-1/2 -translate-y-full rounded-[20px] bg-white/85 px-4 py-2.5 text-center text-sm font-normal leading-relaxed text-[#43566a] shadow-[0_8px_28px_rgba(70,105,140,0.3)]"
          role="status"
        >
          {text}
          <span className="absolute -bottom-1.5 left-1/2 h-3 w-3 -translate-x-1/2 rotate-45 bg-white/85" aria-hidden />
        </div>
  );
});

const HintStrip = memo(function HintStrip({
  visible,
  raised,
}: {
  visible: boolean;
  raised: boolean;
}) {
  diagNoteRender("heroHint");
  if (!visible) return null;
  return (
        <div
          className={`absolute left-3 rounded-2xl bg-white/20 px-2 py-1.5 text-center text-[clamp(8.5px,2.7vw,11px)] font-light leading-[1.55] tracking-[0.02em] text-white ${
            raised ? "right-4" : "right-20 translate-y-1/2"
          }`}
          style={{
            // Along the foot of the room, clear of the round chat
            // button at the bottom right (right-20 reserves its
            // 56px circle plus a small gap). Vertically the hint is
            // centred on the centre of the whole chat button block
            // (circle + label): the block sits 0.75rem above the
            // safe bottom and is 76px tall (56px circle + 4px gap +
            // 16px label), so its centre is safe + 12px + 38px =
            // safe + 50px; bottom points there and translate-y-1/2
            // drops the hint by half its own height onto it. At wide width
            // there is no chat button, so the hint instead sits
            // above the always-open talk bar. The hint is two fixed
            // lines (i18n hintLines) sized with the viewport so
            // each line fits without wrapping to a third line on a
            // phone; at wide width they join back into one line.
            bottom: raised
              ? "calc(max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) + 5.5rem)"
              : "calc(max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)) + 50px)",
          }}
        >
          {UI.hintLines.map((line, i) => (
            <span key={line} className={raised ? "inline" : "block"}>
              {raised && i > 0 ? UI.hintSeparator : null}
              {line}
            </span>
          ))}
        </div>
  );
});

// Memoised: status updates elsewhere on the page (task card,
// lights polling, talk state) must not re-render — let alone
// remount — the 3D room. App passes stable callbacks and only
// changes these props when the room itself should change.
export const Hero = memo(
  forwardRef<HeroHandle, HeroProps>(function Hero(
  { now, weather, weatherState, onReloadWeather, speech, onSpeak, onActivitySpeak, onInteract, hintVisible, hintRaised, anchorScreenY, floorScreenY, fullHeight, lights, onToggleLight },
  ref,
) {
  diagNoteRender("hero");
  const mountRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<RoomScene | null>(null);
  const onSpeakRef = useRef(onSpeak);
  onSpeakRef.current = onSpeak;
  const onActivitySpeakRef = useRef(onActivitySpeak);
  onActivitySpeakRef.current = onActivitySpeak;
  const [webglFailed, setWebglFailed] = useState(false);
  const [modelMissing, setModelMissing] = useState(false);

  useEffect(() => {
    if (!mountRef.current) return;
    let room: RoomScene;
    try {
      room = new RoomScene(mountRef.current);
    } catch {
      setWebglFailed(true);
      return;
    }
    roomRef.current = room;
    // activity lines (work / rest / sleep) spoken when the character settles in
    room.onActivityLine = (line) => onActivitySpeakRef.current(line);
    // model file absent/unreadable (e.g. fresh clone): show guidance
    room.onModelMissing = () => setModelMissing(true);
    // speech bubble follows the character as it wanders (direct style writes, no rerender)
    room.onCharScreen = (xPct, yPct) => {
      const el = bubbleRef.current;
      if (el && el.parentElement) {
        const parentW = el.parentElement.clientWidth || 1;
        const halfPct = ((el.offsetWidth / 2 + 8) / parentW) * 100;
        const clampedX = Math.min(100 - halfPct, Math.max(halfPct, xPct));
        el.style.left = `${clampedX}%`;
        el.style.top = `${yPct}%`;
      }
    };
    room.start();
    return () => {
      room.destroy();
      roomRef.current = null;
    };
  }, []);

  useEffect(() => {
    roomRef.current?.setWeather(weather?.kind ?? null);
  }, [weather]);

  // Lighting reaches the 3D room only through this imperative
  // call — never through a re-render of the canvas section —
  // and the scene eases lamp intensity toward the new state
  // over a few hundred ms instead of switching in one frame.
  useEffect(() => {
    roomRef.current?.setLights(lights);
  }, [lights]);

  // light follows the real clock (App ticks `now` every 20s)
  useEffect(() => {
    roomRef.current?.applyTime(now);
  }, [now]);

  // talk bar up: the scene slides the room up just enough to keep
  // the desk legs' bottom edge at the bar's top edge (camera view
  // offset inside the scene), so the character stays visible above it.
  // Layout effects, not passive ones: when the chat closes the
  // anchor clears in the same frame the pill disappears, and the
  // scene then eases the room's lift back to resting slowly —
  // the retarget must land before the next paint, not a frame
  // later, so the return motion starts from the right place.
  useLayoutEffect(() => {
    roomRef.current?.setAnchorScreenY(anchorScreenY);
  }, [anchorScreenY]);

  useLayoutEffect(() => {
    roomRef.current?.setFloorScreenY(floorScreenY);
  }, [floorScreenY]);

  useImperativeHandle(ref, () => ({
    poke() {
      roomRef.current?.poke();
    },
    getCameraLift() {
      return roomRef.current?.getLiftCurrent() ?? 0;
    },
    setQualityHold(held: boolean) {
      roomRef.current?.setQualityHold(held);
    },
  }));

  // ---- pointer interaction: tap a spot/furniture and the character walks
  // there (primary move); drag to orbit, drag the character to push/throw,
  // double-tap the character to dance, long-press the character to pet ----
  const gesture = useRef<{
    downAt: number;
    x: number;
    y: number;
    dragging: boolean;
    grabbed: boolean;
    petted: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    lastCharTapAt: number;
  }>({ downAt: 0, x: 0, y: 0, dragging: false, grabbed: false, petted: false, timer: null, lastCharTapAt: 0 });

  const toNdc = (e: ReactPointerEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
      y: -(((e.clientY - rect.top) / rect.height) * 2 - 1),
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    onInteract();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // pointer capture is a nicety, not a requirement
    }
    const g = gesture.current;
    g.downAt = performance.now();
    g.x = e.clientX;
    g.y = e.clientY;
    g.dragging = false;
    g.petted = false;
    const ndc = toNdc(e);
    g.grabbed = roomRef.current?.beginGrab(ndc.x, ndc.y) ?? false;
    g.timer = setTimeout(() => {
      if (!g.dragging && g.downAt !== 0 && g.grabbed) {
        g.petted = true;
        if (g.grabbed) roomRef.current?.cancelGrab();
        onSpeak(pickPetLine());
        roomRef.current?.pet();
      }
    }, 480);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (g.downAt === 0 || g.petted) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.dragging && Math.hypot(dx, dy) > 5) {
      g.dragging = true;
      if (g.timer) clearTimeout(g.timer);
    }
    if (!g.dragging) return;
    if (g.grabbed) {
      const ndc = toNdc(e);
      roomRef.current?.dragCharacter(ndc.x, ndc.y);
    } else {
      roomRef.current?.setDrag(dx, dy, true);
    }
  };

  const endGesture = (e: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    const g = gesture.current;
    if (g.timer) clearTimeout(g.timer);
    if (g.downAt === 0) return;
    const quick = performance.now() - g.downAt < 450;
    const wasDragging = g.dragging;
    const wasGrabbed = g.grabbed;
    const wasPetted = g.petted;
    g.downAt = 0;
    g.dragging = false;
    g.grabbed = false;
    g.petted = false;
    if (wasDragging && !wasGrabbed) roomRef.current?.setDrag(0, 0, false);
    if (wasGrabbed && wasDragging) {
      // slow drag pushes the character to a spot (or onto furniture); a fast
      // release throws and physics takes over (slide, collisions)
      const speed = cancelled ? 0 : (roomRef.current?.endGrab() ?? 0);
      if (cancelled) roomRef.current?.cancelGrab();
      else if (speed > 2.0) onSpeak(INTERACTION_LINES.thrown);
      else if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 60) onSpeak(INTERACTION_LINES.placed);
      return;
    }
    if (wasGrabbed) roomRef.current?.cancelGrab();
    if (cancelled || wasDragging || wasPetted || !quick) return;

    const ndc = toNdc(e);
    const room = roomRef.current;
    if (!room) return;
    // tap-to-walk: floor taps and furniture taps are executed inside
    // the scene (pathfinding + sit/lie); the rest come back here
    const result = room.commandTap(ndc.x, ndc.y);
    const nowMs = performance.now();
    const isDoubleChar =
      result.kind === "character" && nowMs - g.lastCharTapAt < 380;
    g.lastCharTapAt = result.kind === "character" && !isDoubleChar ? nowMs : 0;

    if (result.kind === "lamp") {
      // a tapped lamp's circuit (sphere = sofa, floor lamp = floor);
      // App flips it (and the linked real lights, when real link is
      // on) and the new state flows back in through the lights prop
      const circuit = result.circuit ?? "sofa";
      onSpeak(!lights[circuit] ? INTERACTION_LINES.lampOn : INTERACTION_LINES.lampOff);
      onToggleLight(circuit);
      return;
    }
    if (result.kind === "plant") {
      room.wigglePlant();
      onSpeak(INTERACTION_LINES.plant);
      return;
    }
    if (result.kind === "seat") {
      if (!result.moved) {
        onSpeak(INTERACTION_LINES.cannotGo);
      } else {
        onSpeak(INTERACTION_LINES.seatGo[result.seat ?? "cushion"]);
      }
      return;
    }
    if (result.kind === "floor") {
      onSpeak(result.moved ? INTERACTION_LINES.goFloor : INTERACTION_LINES.cannotGo);
      return;
    }
    if (isDoubleChar) {
      onSpeak(pickDanceLine());
      room.dance();
    } else if (result.kind === "character") {
      onSpeak(pickLine(weather?.kind ?? null));
      room.poke();
    }
  };

  return (
    <section
      aria-label={UI.roomAria}
      // The room canvas is fixed to the whole screen: inset-x-0,
      // top-0, height 100lvh (the large viewport, which the
      // keyboard never shrinks), outside any background colour or
      // keyboard transform, with every page layer behind it
      // transparent. The window, walls, and sky therefore reach
      // the very top edge of the webview — behind the host's
      // back/title/menu buttons where the webview underlaps them,
      // and flush to the top edge where it does not — instead of
      // ending below a solid background band. The floor stretches
      // toward the viewer in the front view so the room likewise
      // continues to the bottom edge, behind the host's bottom
      // navigation bar. Only the round chat button floats over
      // the room's foot normally; the talk input appears above
      // the keyboard when it is tapped, and the room slides up a
      // little so the character stays visible.
      className="fixed inset-x-0 top-0 z-0 touch-none select-none overflow-hidden"
      style={{ height: fullHeight !== null ? `${fullHeight}px` : "100lvh" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endGesture(e, false)}
      onPointerCancel={(e) => endGesture(e, true)}
    >
      {/* Three.js diorama: room, sea window, character (3D model) */}
      <div ref={mountRef} className="absolute inset-0" role="img"
        aria-label={UI.roomCanvasAria} />
      {webglFailed && (
        <div className="absolute inset-0 flex items-center justify-center px-8 text-center text-sm font-light leading-relaxed text-[#43566a]">
          {UI.webglFailed}
        </div>
      )}
      {modelMissing && !webglFailed && (
        <div
          role="status"
          className="pointer-events-none absolute left-1/2 top-[58%] w-max max-w-[86%] -translate-x-1/2 -translate-y-1/2 rounded-[20px] bg-white/85 px-4 py-2.5 text-center text-sm font-normal leading-relaxed text-[#43566a] shadow-[0_8px_28px_rgba(70,105,140,0.3)]"
        >
          {UI.modelMissing}
          <br />
          {UI.modelMissingBeforePath}
          <code className="mx-1 text-[13px]">client/src/assets/character.glb</code>
          {UI.modelMissingAfterPath}
        </div>
      )}

      {/* Dreamy blue grade: deep-blue vignette, pale centre bloom, and
          legibility gradients. Pure CSS over the canvas, so the 3D scene
          keeps its frame rate while highlights feel softly diffused. */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(115% 88% at 50% 42%, rgba(210,236,255,0.10) 0%, rgba(120,170,215,0.05) 42%, rgba(24,54,92,0.34) 100%), linear-gradient(180deg, rgba(30,68,112,0.20) 0%, rgba(120,175,220,0.04) 34%, rgba(38,82,128,0.16) 78%, rgba(20,48,84,0.34) 100%)",
        }}
        aria-hidden
      />
      {/* legibility gradients: tall, multi-stop and soft, so they
          melt into the room instead of ending in a visible line
          across the top (the old h-28 gradient's lower edge sat
          right where the ceiling line showed) */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-56"
        style={{
          background:
            "linear-gradient(180deg, rgba(29,61,95,0.16) 0%, rgba(29,61,95,0.10) 38%, rgba(29,61,95,0.04) 68%, rgba(29,61,95,0) 100%)",
        }}
        aria-hidden
      />
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-44"
        style={{
          background:
            "linear-gradient(0deg, rgba(29,61,95,0.34) 0%, rgba(29,61,95,0.16) 45%, rgba(29,61,95,0) 100%)",
        }}
        aria-hidden
      />

      {/* minimal chrome over the room */}
      <div className="pointer-events-none absolute inset-0">
        {/* date / time / weather in the original large-clock
            design: small date line, big thin time below it,
            weather under the time — near the top of the room,
            below the host's overlaying navigation buttons */}
        <ClockWeather
          now={now}
          weather={weather}
          weatherState={weatherState}
          onReloadWeather={onReloadWeather}
        />
        <SpeechBubble text={speech?.text ?? null} bubbleRef={bubbleRef} />
        <HintStrip visible={hintVisible} raised={hintRaised} />
      </div>
    </section>
  );
  }),
);
