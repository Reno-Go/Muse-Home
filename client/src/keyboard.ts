// Keyboard placement for the talk input, kept separate from the
// React hook so it can be simulated against iOS webview behaviours.
//
// Measured on the real device (2026-12-28): in this host
// (iOS WKWebView) visualViewport does NOT shrink while the keyboard
// is up — steady state vv=758 (= the full root height), covered=0,
// extend=0, offsetTop=0. So visualViewport geometry cannot position
// the pill, and a transient reveal must never decide the phase:
// the phase is driven by focus (App's chatReducer), and the pill
// placement is decided once, at the moment the chat opens, then
// held fixed until it closes. computeKeyboardGeometry below is
// diagnostics only; its `open` is a geometric reading, never a
// phase input.
//
// The saved value is the TOTAL lift: CSS `bottom` itself, i.e. the
// distance from the root's bottom edge to the pill's bottom edge,
// already including the keyboard body, the iOS form accessory bar
// (check / prev-next), and the gap above that bar. Nothing is added
// on top of it afterwards — the old code stored ~404 (already the
// total) and then added +72+10 again, landing at cssB=486 with the
// pill floating far above the accessory bar and the desk out of
// view, while the first open (nothing stored) landed at 359,
// overlapping the bar. First and later opens now share one path.
//
// Estimate basis (screenshot pixel measurement, root height 758):
// accessory bar top at root Y≈366, keyboard top at root Y≈422, so
// keyboard body ≈336 (=0.443×758), accessory bar ≈56, and the pill
// bottom sits PILL_GAP=10 above the accessory bar:
//   estimateLiftPx(758) = round(758×0.443) + 56 + 10 = 402
// Each component is counted exactly once. The ratio scales the
// keyboard body with the root height, so other devices follow the
// same formula instead of a baked-in device number.

export const PILL_GAP = 10;
/** iOS form accessory bar height (measured ≈56px on device) */
export const ACCESSORY_PX = 56;
/** keyboard body height as a share of the full root height (336/758) */
export const KEYBOARD_BODY_RATIO = 0.443;

const LIFT_KEY = "homu-kb-lift";
const LEGACY_EXTEND_KEY = "homu-last-extend";
/** a stored lift is trusted only within this of the estimate */
const LIFT_TRUST_RANGE = 48;

export type LiftSource = "estimate" | "saved" | "migrated";

/** Total lift estimate for a root of height `full` (CSS bottom px). */
export function estimateLiftPx(full: number): number {
  return Math.round(full * KEYBOARD_BODY_RATIO) + ACCESSORY_PX + PILL_GAP;
}

/**
 * Resolve the total lift once, at open time. A stored value within
 * ±48 of the estimate is adopted as the total lift as-is; the legacy
 * `homu-last-extend` value migrates the same way (404 is adopted,
 * 486 and 336 are rejected as the double-counted / body-only values
 * they are). Anything else falls back to the estimate, which is
 * written back so the next open reads the new key. Never derived
 * from extend/offsetTop — those are 0 in steady state on this host.
 */
export function resolveLiftPx(full: number): {
  liftPx: number;
  source: LiftSource;
} {
  const estimate = estimateLiftPx(full);
  const trusted = (raw: string | null): number | null => {
    if (raw === null) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.abs(value - estimate) <= LIFT_TRUST_RANGE
      ? Math.round(value)
      : null;
  };
  try {
    const savedRaw = localStorage.getItem(LIFT_KEY);
    if (savedRaw !== null) {
      const saved = trusted(savedRaw);
      if (saved !== null) return { liftPx: saved, source: "saved" };
    } else {
      const legacy = trusted(localStorage.getItem(LEGACY_EXTEND_KEY));
      if (legacy !== null) {
        localStorage.setItem(LIFT_KEY, String(legacy));
        localStorage.removeItem(LEGACY_EXTEND_KEY);
        return { liftPx: legacy, source: "migrated" };
      }
    }
    localStorage.setItem(LIFT_KEY, String(estimate));
  } catch {
    // storage is optional; the estimate still places the pill
  }
  return { liftPx: estimate, source: "estimate" };
}

/** Every scroll offset the host's reveal pan can hide in. */
export interface ScrollOffsets {
  scrollX: number;
  scrollY: number;
  docTop: number;
  bodyTop: number;
  /** [data-generated-space-root].scrollTop */
  scrollerTop: number;
  vvOffsetTop: number;
}

/**
 * True when any offset is off zero by more than 0.5px — including
 * the case where only visualViewport.offsetTop is nonzero, which
 * the old resetScroll (scrollY-gated) silently left in place, so
 * repeated open/close could leave the whole page panned up above
 * the keyboard. Pure: reads nothing, the caller measures.
 */
export function scrollDrift(offsets: ScrollOffsets): boolean {
  return (
    Math.abs(offsets.scrollX) > 0.5 ||
    Math.abs(offsets.scrollY) > 0.5 ||
    Math.abs(offsets.docTop) > 0.5 ||
    Math.abs(offsets.bodyTop) > 0.5 ||
    Math.abs(offsets.scrollerTop) > 0.5 ||
    Math.abs(offsets.vvOffsetTop) > 0.5
  );
}

/** Session-monotone peaks of the drift values (diagnostics). */
export interface ScrollPeaks {
  maxScrollY: number;
  maxOffTop: number;
  minRootTop: number;
  maxSdkScroll: number;
}

/** Fold one sample into the peaks; peaks never move back. */
export function notePeak(
  prev: ScrollPeaks,
  sample: {
    scrollY: number;
    offTop: number;
    rootTop: number;
    sdkScroll: number;
  },
): ScrollPeaks {
  return {
    maxScrollY: Math.max(prev.maxScrollY, sample.scrollY),
    maxOffTop: Math.max(prev.maxOffTop, Math.abs(sample.offTop)),
    minRootTop: Math.min(prev.minRootTop, sample.rootTop),
    maxSdkScroll: Math.max(prev.maxSdkScroll, sample.sdkScroll),
  };
}

export interface KeyboardGeometry {
  /** measured extension: rootRect.bottom - vv.height (layout px) */
  extend: number;
  /** covered strip vs the frozen full height; diagnostics only */
  covered: number;
  /** host visual-viewport scroll (offsetTop); diagnostics only */
  shift: number;
  /** geometric reading only — must NOT drive the chat phase */
  open: boolean;
}

/**
 * Diagnostics only. On this host the steady state while typing is
 * extend=0 / covered=0 / open=false (vv never shrinks); a transient
 * reveal can flip `open` true for a frame. Nothing here may open or
 * close the chat — focus does that (see App.tsx).
 */
export function computeKeyboardGeometry(args: {
  fullHeight: number;
  vvHeight: number;
  vvOffsetTop: number;
  /** root element's rect.bottom measured in the same frame */
  rootBottom: number;
  wasOpen: boolean;
}): KeyboardGeometry {
  const { fullHeight, vvHeight, vvOffsetTop, rootBottom, wasOpen } = args;
  const covered = Math.max(0, fullHeight - vvHeight);
  const extend = Math.max(0, rootBottom - vvHeight);
  const open = wasOpen ? covered > 10 : covered > 60;
  if (!open) return { extend: 0, covered, shift: 0, open: false };
  return {
    extend: Math.round(extend),
    covered: Math.round(covered),
    shift: Math.round(vvOffsetTop),
    open: true,
  };
}
