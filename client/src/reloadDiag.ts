// Reload-vs-redraw diagnostic: tells an actual page reload
// (host webview re-reading the page, e.g. around a HomeKit
// permission card) apart from an in-page redraw wave that only
// reads as a reload after a light operation.
//
// Same contract as keyboardDiag.ts: producers write into this
// mutable sink (plain counters and timestamps, no React state),
// and App's diagnostic timer formats it into the readout only
// while the measurement window is open, so measuring cannot
// itself cause a re-render or a refetch. Nothing personal is
// recorded: no names, no accessory ids, no location — only
// counts, clock times, the job kind/circuit, and the WebGL
// quality tier.
//
// How to read it after a light operation that felt like a
// reload:
// - boot count / time / verdict: if the boot time is after the
//   operation start (or the verdict says reload / same-session
//   reboot), the page really was re-read. A restore is a
//   back/forward-cache return, not a fresh load.
// - op start → job start → approval report → finished: where
//   the operation spent its time, on the same clock line.
// - refetch counts: how many times each split query actually
//   fetched (queryFn executions; shared observers dedupe).
// - render counts: App / Hero / light window and its sections.
//   A job starting or finishing should move only the section
//   that shows it (header / one lamp row / sync / note), not
//   the whole window, and never Hero.
// - quality tier + changed time and GL context loss: a tier
//   step reallocates the drawing buffer (whole-room flicker),
//   and a lost context blanks the canvas; both are stamped so
//   they can be matched against the operation times.

import { UI } from "./i18n";

export type ReloadDiagRenderName =
  | "app"
  | "hero"
  | "lightWindow"
  | "lightHeader"
  | "lightAll"
  | "lightLamp"
  | "lightLinkRow"
  | "lightRealLink"
  | "lightSync"
  | "lightNote";

export type ReloadDiagFetchName =
  | "config"
  | "room"
  | "job"
  | "history"
  | "task"
  | "talk";

interface ReloadDiagState {
  bootCount: number;
  bootAt: number;
  prevBootAt: number | null;
  navType: string;
  /** back/forward-cache restores (pageshow persisted) */
  restores: number;
  lastRestoreAt: number | null;
  // latest light operation (button / chat / discovery / sync):
  // client tap, server job start, approval report, finish.
  // requestId is kept only to dedupe stamps for one job and is
  // never shown.
  opLabel: string;
  opStartAt: number | null;
  jobRequestId: number | null;
  jobStartAt: number | null;
  approvalAt: number | null;
  finishAt: number | null;
  finishOk: boolean | null;
  fetches: Record<ReloadDiagFetchName, number>;
  renders: Record<ReloadDiagRenderName, number>;
  qualityTier: number | null;
  qualityChangedAt: number | null;
  contextLostCount: number;
  contextLostAt: number | null;
  contextRestoredAt: number | null;
}

const BOOT_COUNT_KEY = "home-boot-count";
const BOOT_AT_KEY = "home-boot-at";

function readBoot(): { count: number; prevAt: number | null } {
  try {
    const prevCount = Number(sessionStorage.getItem(BOOT_COUNT_KEY));
    const prevAt = Number(sessionStorage.getItem(BOOT_AT_KEY));
    const count =
      Number.isFinite(prevCount) && prevCount > 0 ? prevCount + 1 : 1;
    sessionStorage.setItem(BOOT_COUNT_KEY, String(count));
    sessionStorage.setItem(BOOT_AT_KEY, String(Date.now()));
    return {
      count,
      prevAt: Number.isFinite(prevAt) && prevAt > 0 ? prevAt : null,
    };
  } catch {
    // storage is optional; the navigation type still reports
    return { count: 1, prevAt: null };
  }
}

function navigationType(): string {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    return entry?.type ?? "-";
  } catch {
    return "-";
  }
}

const boot = readBoot();

export const reloadDiag: ReloadDiagState = {
  bootCount: boot.count,
  bootAt: Date.now(),
  prevBootAt: boot.prevAt,
  navType: navigationType(),
  restores: 0,
  lastRestoreAt: null,
  opLabel: "-",
  opStartAt: null,
  jobRequestId: null,
  jobStartAt: null,
  approvalAt: null,
  finishAt: null,
  finishOk: null,
  fetches: { config: 0, room: 0, job: 0, history: 0, task: 0, talk: 0 },
  renders: {
    app: 0,
    hero: 0,
    lightWindow: 0,
    lightHeader: 0,
    lightAll: 0,
    lightLamp: 0,
    lightLinkRow: 0,
    lightRealLink: 0,
    lightSync: 0,
    lightNote: 0,
  },
  qualityTier: null,
  qualityChangedAt: null,
  contextLostCount: 0,
  contextLostAt: null,
  contextRestoredAt: null,
};

// A back/forward-cache restore brings the same page back
// without re-running this module: count it separately so it is
// never mistaken for a reload (boot count does not move).
try {
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    reloadDiag.restores += 1;
    reloadDiag.lastRestoreAt = Date.now();
  });
} catch {
  // no window (should not happen in the client bundle)
}

/** Count one render of App / Hero / the light window or a section. */
export function diagNoteRender(name: ReloadDiagRenderName): void {
  reloadDiag.renders[name] += 1;
}

/** Count one actual query fetch (queryFn execution). */
export function diagNoteFetch(name: ReloadDiagFetchName): void {
  reloadDiag.fetches[name] += 1;
}

/**
 * A light operation started on this device (lamp / all toggle,
 * discovery, manual sync, chat pick). Resets the job stamps so
 * the line always describes the latest operation.
 */
export function diagNoteLightOpStart(label: string): void {
  reloadDiag.opLabel = label;
  reloadDiag.opStartAt = Date.now();
  reloadDiag.jobRequestId = null;
  reloadDiag.jobStartAt = null;
  reloadDiag.approvalAt = null;
  reloadDiag.finishAt = null;
  reloadDiag.finishOk = null;
}

/**
 * A real-light job exists (seeded from a mutation result or
 * first seen pending). The server start stamp wins over the
 * client sighting time when both arrive.
 */
export function diagNoteLightJobStart(
  requestId: number,
  startedAtIso: string | null,
): void {
  if (reloadDiag.jobRequestId !== requestId) {
    reloadDiag.jobRequestId = requestId;
    reloadDiag.approvalAt = null;
    reloadDiag.finishAt = null;
    reloadDiag.finishOk = null;
    reloadDiag.jobStartAt = Date.now();
  }
  const serverAt = startedAtIso ? Date.parse(startedAtIso) : Number.NaN;
  if (Number.isFinite(serverAt)) reloadDiag.jobStartAt = serverAt;
}

/** The agent reported that a permission card may be waiting. */
export function diagNoteLightApproval(
  requestId: number,
  reportedAtIso: string | null,
): void {
  if (reloadDiag.jobRequestId !== requestId) {
    diagNoteLightJobStart(requestId, null);
  }
  if (reloadDiag.approvalAt !== null) return;
  const serverAt = reportedAtIso ? Date.parse(reportedAtIso) : Number.NaN;
  reloadDiag.approvalAt = Number.isFinite(serverAt) ? serverAt : Date.now();
}

/** The job's final result landed. */
export function diagNoteLightFinish(
  requestId: number,
  finishedAtIso: string | null,
  ok: boolean | null,
): void {
  if (reloadDiag.jobRequestId !== requestId) {
    diagNoteLightJobStart(requestId, null);
  }
  if (reloadDiag.finishAt !== null) return;
  const serverAt = finishedAtIso ? Date.parse(finishedAtIso) : Number.NaN;
  reloadDiag.finishAt = Number.isFinite(serverAt) ? serverAt : Date.now();
  reloadDiag.finishOk = ok;
}

/** WebGL quality tier (initial tier included; changes stamped). */
export function diagNoteQuality(tier: number): void {
  if (reloadDiag.qualityTier === tier) return;
  const initial = reloadDiag.qualityTier === null;
  reloadDiag.qualityTier = tier;
  if (!initial) reloadDiag.qualityChangedAt = Date.now();
}

export function diagNoteContextLost(): void {
  reloadDiag.contextLostCount += 1;
  reloadDiag.contextLostAt = Date.now();
}

export function diagNoteContextRestored(): void {
  reloadDiag.contextRestoredAt = Date.now();
}

const clock = (at: number | null): string => {
  if (at === null) return "-";
  const t = new Date(at);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
};

function verdict(s: ReloadDiagState): string {
  if (s.navType === "reload") return UI.reloadDiagVerdictReload;
  if (s.navType === "back_forward" || s.restores > 0)
    return UI.reloadDiagVerdictRestore;
  if (s.bootCount > 1) return UI.reloadDiagVerdictReboot;
  return UI.reloadDiagVerdictNavigate;
}

export function formatReloadDiag(s: ReloadDiagState = reloadDiag): string {
  const f = s.fetches;
  const r = s.renders;
  return [
    `${UI.reloadDiagTitle}: ${UI.reloadDiagBoot}#${s.bootCount} ${clock(s.bootAt)} nav=${s.navType} ${verdict(s)} ${UI.reloadDiagPrevBoot} ${clock(s.prevBootAt)} restore=${s.restores}${s.lastRestoreAt ? ` ${clock(s.lastRestoreAt)}` : ""}`,
    `${s.opLabel}: ${UI.reloadDiagOpStart} ${clock(s.opStartAt)} / ${UI.reloadDiagJobStart} ${clock(s.jobStartAt)} / ${UI.reloadDiagApproval} ${clock(s.approvalAt)} / ${UI.reloadDiagFinish} ${clock(s.finishAt)}${s.finishOk === null ? "" : s.finishOk ? " ok" : " ng"}`,
    `${UI.reloadDiagRefetch}: config=${f.config} room=${f.room} job=${f.job} history=${f.history} task=${f.task} talk=${f.talk}`,
    `${UI.reloadDiagRenders}: app=${r.app} hero=${r.hero} light=${r.lightWindow} hdr=${r.lightHeader} all=${r.lightAll} lamp=${r.lightLamp} link=${r.lightLinkRow} real=${r.lightRealLink} sync=${r.lightSync} note=${r.lightNote}`,
    `${UI.reloadDiagQuality}=${s.qualityTier ?? "-"} ${UI.reloadDiagQualityChanged} ${clock(s.qualityChangedAt)} / ${UI.reloadDiagContextLost}=${s.contextLostCount} ${clock(s.contextLostAt)}`,
  ].join("\n");
}
