// Performance governor for the 3D room (audit-timeout countermeasure,
// stage 1). Pure logic only: no DOM, no React state, no timers, so the
// classification and step-down rules can be verified synthetically and
// measuring can never itself cause a re-render or a refetch. The room
// (room3d.ts) feeds it frame intervals and applies the plan; the
// diagnostic sink (reloadDiag.ts) only receives fixed reason codes and
// rounded numbers — never a raw renderer string or any identifier.
//
// Operating rules this module encodes (see DATA-PLAN.md, "監査
// タイムアウト対策・第一段階"):
// - An audit timeout is never a pass. Audit, probe, typecheck,
//   synthetic checks, and on-device checks are reported separately.
// - Performance changes are judged one variable at a time from
//   measurements (init, first frame, frame time, quality tier,
//   longtask, heap, refetch/render counts), not from feel.
// - On software WebGL / clearly low-end signals, startup, input, and
//   audit completion outrank looks; on a normal GPU the existing
//   quality is kept. Only certain signals lower the initial tier, so
//   a normal environment is never misclassified as low-end. The
//   classification is the renderer's own capability signal only —
//   never an audit/headless-environment test — so any software-
//   rendered or genuinely low-end device gets the same lightweight
//   mode a capture does, and a normal GPU is never lightened.
// - Quality only ever steps down, one tier at a time, after a
//   sustained slow stretch, and never while a window is open, a light
//   job runs, or a lamp fade settles (the caller passes `held`), so a
//   tier change cannot flicker the whole room mid-interaction. It
//   never steps back up within a session (no oscillation).
// - Generated/audit artifacts are inventoried, not deleted ad hoc;
//   deletion follows the formal route and retention rules, and real
//   data, version records, backups, the model, and audio are never
//   removed by a performance change. Push stays behind the owner's
//   three-way confirmation; nothing is pushed to public without it.

/** Fixed classification codes; the only reason ever recorded/shown. */
export type PerfReasonCode =
  | "normal"
  | "software-gl"
  | "low-memory"
  | "low-cpu"
  | "low-memory-cpu"
  | "slow-frames";

export interface PerfSignals {
  /** renderer name matched a software rasteriser (checked by caller;
   *  the raw string itself never leaves the caller) */
  softwareGL: boolean;
  /** navigator.deviceMemory in GiB where exposed, else null */
  deviceMemoryGb: number | null;
  /** navigator.hardwareConcurrency where exposed, else null */
  hardwareConcurrency: number | null;
}

export interface PerfPlan {
  tier: number;
  reason: PerfReasonCode;
  /** render-loop cap while the user is interacting (or just did);
   *  the loop skips rAF ticks above this rate */
  targetFps: number;
  /** render-loop cap with no recent interaction and no character
   *  action in flight; equal to targetFps except at the
   *  lightweight tier, where idle rendering drops to a
   *  still-image-like ~5fps so the main thread stays free */
  idleFps: number;
  /** upper bound for renderer pixel ratio (never raises it) */
  pixelRatioCap: number;
  /** cast shadows; only honoured at construction — toggling the
   *  shadow map mid-session recompiles every material, so a later
   *  step-down sheds resolution/fps/pixels instead */
  shadows: boolean;
  /** antialiasing; construction only, like shadows */
  antialias: boolean;
  /** shell-fur layers kept (0 = none built/shown) */
  furShells: number;
  /** decorative animation (curtains, clouds, particles, weather,
   *  sea glitter, lamp flicker, camera idle drift) runs at all;
   *  false freezes decor in place at the lightweight tier */
  decorAnimation: boolean;
  /** decorative updates (curtains, clouds, particles, weather) run
   *  every Nth rendered frame with the accumulated dt */
  decorEvery: number;
}

const PLANS: ReadonlyArray<Omit<PerfPlan, "tier" | "reason">> = [
  // tier 0: existing full quality on a normal GPU
  {
    targetFps: 60, idleFps: 60, pixelRatioCap: 1.25, shadows: true,
    antialias: true, furShells: 12, decorAnimation: true, decorEvery: 1,
  },
  // tier 1: gentle pixel step + fps cap
  {
    targetFps: 45, idleFps: 45, pixelRatioCap: 1.1, shadows: true,
    antialias: true, furShells: 10, decorAnimation: true, decorEvery: 1,
  },
  // tier 2: pixel ratio 1, 30fps, decor every other frame
  // (shadow resolution is also halved by the caller at this tier)
  {
    targetFps: 30, idleFps: 30, pixelRatioCap: 1.0, shadows: true,
    antialias: true, furShells: 8, decorAnimation: true, decorEvery: 2,
  },
  // tier 3: measured-slow step — sub-1 pixel ratio bounds the
  // fragment cost, 20fps leaves main-thread gaps for input and
  // probes between frames, fur thins to 5 shells
  {
    targetFps: 20, idleFps: 20, pixelRatioCap: 0.75, shadows: false,
    antialias: false, furShells: 5, decorAnimation: true, decorEvery: 3,
  },
  // tier 4: lightweight mode, where software WebGL starts and a
  // measured-slow session can still step down to. Pixel ratio 0.5
  // quarters the fragment work of ratio 1, shadows/antialias/fur
  // are off, decor animation is frozen, and idle rendering drops
  // to ~5fps (still-image-like; the character and clock keep
  // real time, they just repaint rarely). Interaction raises the
  // cap to 15fps so taps/drags stay responsive. Startup, input,
  // and capture completion outrank looks here; a normal GPU
  // never reaches this tier from classification alone.
  {
    targetFps: 15, idleFps: 5, pixelRatioCap: 0.5, shadows: false,
    antialias: false, furShells: 0, decorAnimation: false, decorEvery: 1,
  },
];

/** The lightweight tier: software WebGL starts here. */
export const PERF_LIGHTWEIGHT_TIER = 4;

export const PERF_MAX_TIER = PLANS.length - 1;

export function planForTier(tier: number, reason: PerfReasonCode): PerfPlan {
  const t = Math.min(Math.max(Math.trunc(tier), 0), PERF_MAX_TIER);
  return { tier: t, reason, ...(PLANS[t] as Omit<PerfPlan, "tier" | "reason">) };
}

/**
 * Initial quality from certain signals only. Software WebGL starts
 * at the lightweight tier 4 (operability/capturability over
 * looks). Low memory
 * (<=2 GiB reported) or low CPU (<=2 logical cores) each cost one
 * tier; both together cost two. Missing signals are neutral: an
 * environment that reports nothing keeps full quality and is judged
 * later by measured frame times instead.
 */
export function classifyInitialQuality(signals: PerfSignals): PerfPlan {
  if (signals.softwareGL) return planForTier(PERF_LIGHTWEIGHT_TIER, "software-gl");
  const lowMemory =
    signals.deviceMemoryGb !== null && signals.deviceMemoryGb <= 2;
  const lowCpu =
    signals.hardwareConcurrency !== null && signals.hardwareConcurrency <= 2;
  if (lowMemory && lowCpu) return planForTier(2, "low-memory-cpu");
  if (lowMemory) return planForTier(1, "low-memory");
  if (lowCpu) return planForTier(1, "low-cpu");
  return planForTier(0, "normal");
}

export interface PerfFrameSummary {
  /** exponential moving average of frame interval, ms */
  avgMs: number;
  /** p95 of the recent frame-interval ring, ms */
  p95Ms: number;
  samples: number;
}

const RING_MAX = 120;
const EMA_ALPHA = 0.05;
/** sustained-slow thresholds: average and tail both bad, for seconds */
const SLOW_AVG_MS = 50;
const SLOW_P95_MS = 66;
const SLOW_SUSTAIN_SEC = 5;
const MIN_SAMPLES = 30;

/**
 * Frame-time governor: collects frame intervals in a bounded ring,
 * and asks for a one-tier step-down only after the average and the
 * p95 have both stayed slow for a sustained stretch. While `held`
 * (window open / light job / lamp fade) the slow evidence is
 * discarded, so a step after the hold needs a fresh slow stretch.
 * Intervals over 2s (tab switch, debugger pause) are not evidence.
 */
export class FrameGovernor {
  tier: number;
  private ring: number[] = [];
  private emaMs = 0;
  private slowSec = 0;
  private p95CacheMs = 0;
  private sinceP95 = 0;

  constructor(initialTier: number) {
    this.tier = Math.min(Math.max(Math.trunc(initialTier), 0), PERF_MAX_TIER);
  }

  /**
   * Note one rendered frame's interval. Returns the new plan when a
   * step-down is due, else null. Never steps up.
   */
  noteFrame(intervalMs: number, held: boolean): PerfPlan | null {
    if (!(intervalMs > 0) || intervalMs > 2000) return null;
    this.ring.push(intervalMs);
    if (this.ring.length > RING_MAX) this.ring.shift();
    this.emaMs =
      this.emaMs === 0
        ? intervalMs
        : this.emaMs + (intervalMs - this.emaMs) * EMA_ALPHA;
    this.sinceP95++;
    if (this.sinceP95 >= 30) {
      this.sinceP95 = 0;
      this.p95CacheMs = this.computeP95();
    }
    if (held || this.tier >= PERF_MAX_TIER) {
      // held: discard slow evidence (see header). At max tier there
      // is nothing left to shed; stats still update for the readout.
      this.slowSec = 0;
      return null;
    }
    const slow =
      this.ring.length >= MIN_SAMPLES &&
      this.emaMs > SLOW_AVG_MS &&
      this.p95CacheMs > SLOW_P95_MS;
    if (slow) this.slowSec += intervalMs / 1000;
    else this.slowSec = Math.max(0, this.slowSec - (intervalMs / 1000) * 2);
    if (this.slowSec < SLOW_SUSTAIN_SEC) return null;
    this.slowSec = 0;
    this.tier++;
    return planForTier(this.tier, "slow-frames");
  }

  /** Discard accumulated slow evidence (hold set/released, lamp
   *  switch): the next step needs a fresh sustained slow stretch. */
  resetSlowEvidence(): void {
    this.slowSec = 0;
  }

  summary(): PerfFrameSummary {
    return {
      avgMs: this.emaMs,
      p95Ms: this.ring.length ? this.computeP95() : 0,
      samples: this.ring.length,
    };
  }

  private computeP95(): number {
    if (this.ring.length === 0) return 0;
    const sorted = [...this.ring].sort((a, b) => a - b);
    const idx = Math.min(
      sorted.length - 1,
      Math.floor(sorted.length * 0.95),
    );
    return sorted[idx] as number;
  }
}
