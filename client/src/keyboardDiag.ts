// Keyboard diagnostic readout: live measured values shown in a
// corner of the room so the user can screenshot them on the real
// device (the iOS accessory bar / visualViewport behaviour cannot
// be reproduced off-device). Values are only ever measured on the
// device showing them; nothing here feeds back into positioning.
//
// React state is not involved: producers write into this mutable
// sink, and App's 100ms timer formats it into a <pre> via
// textContent only when the text changed, so the readout itself
// cannot cause re-render jitter. Set KEYBOARD_DIAG to false (or
// use the on-screen toggle, persisted in localStorage) to remove
// it once the keyboard placement is confirmed on device.

import { notePeak } from "./keyboard";

export const KEYBOARD_DIAG = true;
export const KEYBOARD_DIAG_STORAGE_KEY = "homu-kb-diag";

export interface KeyboardDiagState {
  phase: string;
  /** geometric reading only (vv shrank) — not the chat phase */
  geoOpen: boolean;
  focused: boolean;
  phaseAgeMs: number;
  full: number;
  lvh: number;
  inner: number;
  vvH: number;
  offTop: number;
  scrollY: number;
  rootTop: number;
  rootH: number;
  rootBottom: number;
  covered: number;
  extend: number;
  /** vv.height - pill bottom (screen Y); on this host vv never
   *  shrinks, so clr === cssB is the expected reading */
  clearance: number;
  /** pill bottom style offset from the root's foot (css bottom) */
  cssBottom: number;
  pillTop: number;
  pillBottom: number;
  /** total lift decided at open (CSS bottom), 0 while closed */
  liftPx: number;
  liftSource: string;
  /** pill top edge as a screen-Y fraction (desk anchor), or null */
  anchor: number | null;
  resets: number;
  /** commit-open count / closed count this session */
  opens: number;
  closes: number;
  // session-monotone drift peaks: evidence a pan happened even
  // after the readout is back at zero (see notePeak)
  maxScrollY: number;
  maxOffTop: number;
  minRootTop: number;
  maxSdkScroll: number;
  /** room3d camera liftCurrent at readout time */
  camLift: number;
  /** floor-stretch target fraction, or null while resting */
  floor: number | null;
  /** first frozen full height of the session */
  full0: number;
  /** drift pin state: stuck = 8 resets could not zero the offsets */
  pin: "ok" | "stuck";
  events: string[];
  // jitter ranges observed since the current opening began
  jVv: [number, number];
  jOff: [number, number];
  jRootTop: [number, number];
  jPillTop: [number, number];
  jPillBottom: [number, number];
}

const range = (): [number, number] => [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

export const keyboardDiag: KeyboardDiagState = {
  phase: "closed",
  geoOpen: false,
  focused: false,
  phaseAgeMs: 0,
  full: 0,
  lvh: 0,
  inner: 0,
  vvH: 0,
  offTop: 0,
  scrollY: 0,
  rootTop: 0,
  rootH: 0,
  rootBottom: 0,
  covered: 0,
  extend: 0,
  clearance: 0,
  cssBottom: 0,
  pillTop: 0,
  pillBottom: 0,
  liftPx: 0,
  liftSource: "none",
  anchor: null,
  resets: 0,
  opens: 0,
  closes: 0,
  maxScrollY: 0,
  maxOffTop: 0,
  minRootTop: 0,
  maxSdkScroll: 0,
  camLift: 0,
  floor: null,
  full0: 0,
  pin: "ok",
  events: [],
  jVv: range(),
  jOff: range(),
  jRootTop: range(),
  jPillTop: range(),
  jPillBottom: range(),
};

export function diagUpdate(partial: Partial<KeyboardDiagState>): void {
  if (!KEYBOARD_DIAG) return;
  Object.assign(keyboardDiag, partial);
}

/** Count one actual resetScroll call (rst in the readout). */
export function diagNoteReset(): void {
  if (!KEYBOARD_DIAG) return;
  keyboardDiag.resets += 1;
}

/** Record the session's first frozen full height (f0), once. */
export function diagNoteFull0(full: number): void {
  if (!KEYBOARD_DIAG) return;
  if (keyboardDiag.full0 === 0 && full > 0) keyboardDiag.full0 = full;
}

let lastPeakWriteAt = 0;

/**
 * Fold a drift sample into the session peaks and mirror them to
 * sessionStorage (at most once a second) so the evidence survives
 * even if the readout itself is panned off screen.
 */
export function diagNotePeak(sample: {
  scrollY: number;
  offTop: number;
  rootTop: number;
  sdkScroll: number;
}): void {
  if (!KEYBOARD_DIAG) return;
  const next = notePeak(keyboardDiag, sample);
  keyboardDiag.maxScrollY = next.maxScrollY;
  keyboardDiag.maxOffTop = next.maxOffTop;
  keyboardDiag.minRootTop = next.minRootTop;
  keyboardDiag.maxSdkScroll = next.maxSdkScroll;
  const now = Date.now();
  if (now - lastPeakWriteAt < 1000) return;
  lastPeakWriteAt = now;
  try {
    sessionStorage.setItem(
      "homu-kb-peaks",
      JSON.stringify({
        maxScrollY: next.maxScrollY,
        maxOffTop: next.maxOffTop,
        minRootTop: next.minRootTop,
        maxSdkScroll: next.maxSdkScroll,
        opens: keyboardDiag.opens,
        closes: keyboardDiag.closes,
        resets: keyboardDiag.resets,
        full0: keyboardDiag.full0,
        pin: keyboardDiag.pin,
        at: now,
      }),
    );
  } catch {
    // storage is optional; the on-screen readout still shows them
  }
}

export function diagEvent(name: string): void {
  if (!KEYBOARD_DIAG) return;
  const t = new Date();
  const stamp =
    `${String(t.getMinutes()).padStart(2, "0")}:` +
    `${String(t.getSeconds()).padStart(2, "0")}.` +
    `${String(Math.floor(t.getMilliseconds() / 100))}`;
  keyboardDiag.events = [...keyboardDiag.events.slice(-4), `${stamp} ${name}`];
}

function observe(r: [number, number], v: number): void {
  if (v < r[0]) r[0] = v;
  if (v > r[1]) r[1] = v;
}

/** Track min/max of the jitter-prone values while the pill is up. */
export function diagObserve(v: {
  vvH?: number;
  offTop?: number;
  rootTop?: number;
  pillTop?: number;
  pillBottom?: number;
}): void {
  if (!KEYBOARD_DIAG) return;
  if (v.vvH !== undefined) observe(keyboardDiag.jVv, v.vvH);
  if (v.offTop !== undefined) observe(keyboardDiag.jOff, v.offTop);
  if (v.rootTop !== undefined) observe(keyboardDiag.jRootTop, v.rootTop);
  if (v.pillTop !== undefined) observe(keyboardDiag.jPillTop, v.pillTop);
  if (v.pillBottom !== undefined) observe(keyboardDiag.jPillBottom, v.pillBottom);
}

export function diagResetJitter(): void {
  keyboardDiag.jVv = range();
  keyboardDiag.jOff = range();
  keyboardDiag.jRootTop = range();
  keyboardDiag.jPillTop = range();
  keyboardDiag.jPillBottom = range();
}

const n = (v: number) => String(Math.round(v));
const span = (r: [number, number]) =>
  Number.isFinite(r[0]) ? n(r[1] - r[0]) : "-";

export function formatKeyboardDiag(s: KeyboardDiagState = keyboardDiag): string {
  const predicted = s.rootBottom - s.cssBottom; // pill bottom screen Y
  return [
    `ph=${s.phase} geo=${s.geoOpen ? 1 : 0} foc=${s.focused ? 1 : 0} age=${n(s.phaseAgeMs)}`,
    `full=${n(s.full)} lvh=${n(s.lvh)} in=${n(s.inner)} vv=${n(s.vvH)} off=${n(s.offTop)} sc=${n(s.scrollY)}`,
    `rootT=${n(s.rootTop)} rootH=${n(s.rootH)} bot=${n(s.rootBottom)}`,
    `cov=${n(s.covered)} ext=${n(s.extend)} clr=${n(s.clearance)} cssB=${n(s.cssBottom)}`,
    `pillT=${n(s.pillTop)} pillB=${n(s.pillBottom)} dRF=${n(s.rootBottom - s.full)} pred=${n(predicted)}`,
    `lift=${n(s.liftPx)} src=${s.liftSource} anc=${s.anchor === null ? "-" : s.anchor.toFixed(3)}`,
    `jVV=${span(s.jVv)} jOff=${span(s.jOff)} jTop=${span(s.jRootTop)} jBot=${span(s.jPillBottom)} rst=${s.resets}`,
    `evt ${s.events.join(" | ") || "-"}`,
    `n=${s.opens} c=${s.closes} scM=${n(s.maxScrollY)} offM=${n(s.maxOffTop)} rtM=${n(s.minRootTop)} sdkM=${n(s.maxSdkScroll)} cam=${s.camLift.toFixed(3)} fl=${s.floor === null ? "-" : s.floor.toFixed(3)} f0=${n(s.full0)} pin=${s.pin}`,
  ].join("\n");
}
