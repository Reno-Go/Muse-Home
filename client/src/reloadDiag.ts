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
// recorded: no names, no accessory ids, no location, and no
// request id is shown or persisted — only counts, clock
// times, the job kind/circuit label, and the WebGL quality
// tier. (A job id is held in memory only, to dedupe stamps
// for one job; it never reaches the readout or storage.)
//
// How to read it after a light operation that felt like a
// reload:
// - boot count / time / verdict: if the boot time is after the
//   operation start (or the verdict says reload / same-session
//   reboot), the page really was re-read. A restore is a
//   back/forward-cache return, not a fresh load.
// - op start → job start → approval report → finished: where
//   the operation spent its time, on the same clock line.
// - boot relation: where this boot sits against that
//   operation — before it, during it (started, not yet
//   finished at boot), or after its finish — with the
//   differences in seconds, so "the page re-read itself
//   around the operation" is a measured statement, not a
//   feeling. The latest operation record is kept in
//   sessionStorage (label + stamps only) and restored on the
//   next boot of the same session: measured on device
//   2026-12-31, the page rebooted in the same session just
//   after a chat light job finished (boot #8 seconds after
//   the finish, nav=navigate, restore=0), and with the
//   record only in memory every operation time was lost, so
//   the reboot could be seen but not placed against the
//   operation. If the finish itself was never seen on this
//   page (reboot before the job watcher polled it), the
//   server's last-result stamps fill it in
//   (diagNoteLightLastResult) instead of leaving it blank.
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
  // never shown or persisted (see the header note).
  opLabel: string;
  opStartAt: number | null;
  jobRequestId: number | null;
  jobStartAt: number | null;
  approvalAt: number | null;
  finishAt: number | null;
  finishOk: boolean | null;
  // the operation record above was restored from
  // sessionStorage at this boot (recorded before a reboot),
  // not noted on this page yet; cleared when a new operation
  // or a different job replaces it
  opRestored: boolean;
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
const OP_KEY = "home-reload-diag-op";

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

// The persisted latest-operation record: label + stamps only.
// Deliberately no request id (not shown, not stored — the
// restored record is matched back to a job by its stamps,
// see diagNoteLightJobStart / diagNoteLightLastResult), no
// names, no accessory ids, no location.
interface PersistedOp {
  label: string;
  opStartAt: number | null;
  jobStartAt: number | null;
  approvalAt: number | null;
  finishAt: number | null;
  finishOk: boolean | null;
}

const stampOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

function readPersistedOp(): PersistedOp | null {
  try {
    const raw = sessionStorage.getItem(OP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedOp>;
    const op: PersistedOp = {
      label:
        typeof parsed.label === "string" && parsed.label
          ? parsed.label.slice(0, 60)
          : "-",
      opStartAt: stampOrNull(parsed.opStartAt),
      jobStartAt: stampOrNull(parsed.jobStartAt),
      approvalAt: stampOrNull(parsed.approvalAt),
      finishAt: stampOrNull(parsed.finishAt),
      finishOk:
        parsed.finishOk === true || parsed.finishOk === false
          ? parsed.finishOk
          : null,
    };
    // an all-empty record restores nothing
    if (
      op.opStartAt === null &&
      op.jobStartAt === null &&
      op.approvalAt === null &&
      op.finishAt === null
    )
      return null;
    return op;
  } catch {
    return null;
  }
}

function persistOp(): void {
  try {
    const op: PersistedOp = {
      label: reloadDiag.opLabel,
      opStartAt: reloadDiag.opStartAt,
      jobStartAt: reloadDiag.jobStartAt,
      approvalAt: reloadDiag.approvalAt,
      finishAt: reloadDiag.finishAt,
      finishOk: reloadDiag.finishOk,
    };
    sessionStorage.setItem(OP_KEY, JSON.stringify(op));
  } catch {
    // storage is optional; the in-memory record still reports
  }
}

const boot = readBoot();
const restoredOp = readPersistedOp();

export const reloadDiag: ReloadDiagState = {
  bootCount: boot.count,
  bootAt: Date.now(),
  prevBootAt: boot.prevAt,
  navType: navigationType(),
  restores: 0,
  lastRestoreAt: null,
  opLabel: restoredOp?.label ?? "-",
  opStartAt: restoredOp?.opStartAt ?? null,
  jobRequestId: null,
  jobStartAt: restoredOp?.jobStartAt ?? null,
  approvalAt: restoredOp?.approvalAt ?? null,
  finishAt: restoredOp?.finishAt ?? null,
  finishOk: restoredOp?.finishOk ?? null,
  opRestored: restoredOp !== null,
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
 * the line always describes the latest operation, and
 * persists the record so a reboot during/just after the
 * operation does not lose it.
 */
export function diagNoteLightOpStart(label: string): void {
  reloadDiag.opLabel = label;
  reloadDiag.opStartAt = Date.now();
  reloadDiag.jobRequestId = null;
  reloadDiag.jobStartAt = null;
  reloadDiag.approvalAt = null;
  reloadDiag.finishAt = null;
  reloadDiag.finishOk = null;
  reloadDiag.opRestored = false;
  persistOp();
}

const parseStamp = (iso: string | null): number | null => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

// How close a server job-start stamp must be to the recorded
// job start to be read as the same job when no id is held
// (a restored record, whose id is deliberately not stored).
// The recorded stamp is either the server stamp itself
// (watcher poll, exact) or the client time a mutation result
// seeded it (normally within a second or two of the server
// creating the job); 15s covers a slow round trip without
// reaching the next operation — a second job cannot start
// while this one is unfinished (the server answers busy),
// so an unfinished record this close can only be this job.
const SAME_JOB_MS = 15_000;

const hasOpRecord = (): boolean =>
  reloadDiag.opStartAt !== null ||
  reloadDiag.jobStartAt !== null ||
  reloadDiag.approvalAt !== null ||
  reloadDiag.finishAt !== null;

/**
 * A real-light job exists (seeded from a mutation result or
 * first seen pending). The server start stamp wins over the
 * client sighting time when both arrive. `label` (kind /
 * circuit, from the watcher) names the operation only when
 * this page has no operation record for it — e.g. the job
 * was already running at boot after a reboot, or a chat job
 * the watcher saw before the reply outcome landed; an
 * operation noted on this page keeps its own label/start.
 * A restored unfinished record whose job start matches is
 * adopted as-is (operation start and approval report kept),
 * so the reboot stays placed against the same operation.
 */
export function diagNoteLightJobStart(
  requestId: number,
  startedAtIso: string | null,
  label?: string,
): void {
  const serverAt = parseStamp(startedAtIso);
  if (reloadDiag.jobRequestId === requestId) {
    if (serverAt !== null && reloadDiag.jobStartAt !== serverAt) {
      reloadDiag.jobStartAt = serverAt;
      persistOp();
    }
    return;
  }
  const sameRestoredJob =
    reloadDiag.jobRequestId === null &&
    reloadDiag.finishAt === null &&
    reloadDiag.jobStartAt !== null &&
    serverAt !== null &&
    Math.abs(serverAt - reloadDiag.jobStartAt) <= SAME_JOB_MS;
  if (sameRestoredJob) {
    reloadDiag.jobRequestId = requestId;
    reloadDiag.jobStartAt = serverAt;
    persistOp();
    return;
  }
  // A different job than the recorded one. If the recorded
  // operation already finished and this job started after
  // that finish, it is a new operation this page did not
  // note a start for (watcher-first sighting): its own
  // start is unknown, never borrowed from the previous
  // operation. Otherwise (the operation was noted on this
  // page and this is its job, or a job superseding an
  // unfinished one) the operation label/start stand and
  // only the job stamps reset, as before.
  const newOpAfterFinish =
    reloadDiag.finishAt !== null &&
    serverAt !== null &&
    serverAt > reloadDiag.finishAt;
  if (newOpAfterFinish) {
    reloadDiag.opLabel = label ?? "-";
    reloadDiag.opStartAt = null;
    reloadDiag.opRestored = false;
  } else if (!hasOpRecord() && label) {
    reloadDiag.opLabel = label;
  }
  reloadDiag.jobRequestId = requestId;
  reloadDiag.approvalAt = null;
  reloadDiag.finishAt = null;
  reloadDiag.finishOk = null;
  reloadDiag.jobStartAt = serverAt ?? Date.now();
  persistOp();
}

/** The agent reported that a permission card may be waiting. */
export function diagNoteLightApproval(
  requestId: number,
  reportedAtIso: string | null,
): void {
  if (
    reloadDiag.jobRequestId !== null &&
    reloadDiag.jobRequestId !== requestId
  ) {
    diagNoteLightJobStart(requestId, null);
  } else if (reloadDiag.jobRequestId === null) {
    // first sighting on this page (e.g. restored record):
    // adopt the job without wiping the recorded stamps
    reloadDiag.jobRequestId = requestId;
  }
  if (reloadDiag.approvalAt !== null) return;
  reloadDiag.approvalAt = parseStamp(reportedAtIso) ?? Date.now();
  persistOp();
}

/** The job's final result landed. */
export function diagNoteLightFinish(
  requestId: number,
  finishedAtIso: string | null,
  ok: boolean | null,
): void {
  if (
    reloadDiag.jobRequestId !== null &&
    reloadDiag.jobRequestId !== requestId
  ) {
    diagNoteLightJobStart(requestId, null);
  } else if (reloadDiag.jobRequestId === null) {
    reloadDiag.jobRequestId = requestId;
  }
  if (reloadDiag.finishAt !== null) return;
  reloadDiag.finishAt = parseStamp(finishedAtIso) ?? Date.now();
  reloadDiag.finishOk = ok;
  persistOp();
}

// How stale a server last-result may be and still backfill an
// empty operation record at boot. The point is a reboot
// around the operation (finish just before this boot, or a
// job that finished after boot before the watcher ever saw
// it pending); a result from long before the boot is not
// this boot's story and must not pose as the latest
// operation. Ten minutes either side of the boot covers the
// measured case (seconds) with room for a slow approval.
const LAST_RESULT_FRESH_MS = 10 * 60 * 1000;

/**
 * The server's last finished job, seen with nothing pending
 * (the watcher's first fetch after a boot, or a finish the
 * watcher never saw pending because the page rebooted in
 * between). Fills in what this page missed, never overwrites
 * a newer/different recorded operation:
 * - the recorded job (matched by id, or by stamps for a
 *   restored record): approval/finish stamps fill in if
 *   missing — this is the reboot-after-finish case, where
 *   the operation start/report survived in sessionStorage
 *   but the finish was only ever on the server;
 * - no operation record at all: backfill job/approval/
 *   finish from the server stamps (operation start stays
 *   unknown — it was a client tap nobody recorded), but
 *   only when the result is fresh against this boot;
 * - anything else (an older job behind a newer recorded
 *   operation): ignored.
 */
export function diagNoteLightLastResult(args: {
  requestId: number;
  label: string;
  startedAtIso: string | null;
  approvalAtIso: string | null;
  finishedAtIso: string | null;
  ok: boolean | null;
}): void {
  const jobStartAt = parseStamp(args.startedAtIso);
  const approvalAt = parseStamp(args.approvalAtIso);
  const finishAt = parseStamp(args.finishedAtIso);
  if (finishAt === null && jobStartAt === null) return;
  const fillMissing = () => {
    let changed = false;
    if (reloadDiag.jobStartAt === null && jobStartAt !== null) {
      reloadDiag.jobStartAt = jobStartAt;
      changed = true;
    }
    if (reloadDiag.approvalAt === null && approvalAt !== null) {
      reloadDiag.approvalAt = approvalAt;
      changed = true;
    }
    if (reloadDiag.finishAt === null && finishAt !== null) {
      reloadDiag.finishAt = finishAt;
      reloadDiag.finishOk = args.ok;
      changed = true;
    }
    if (changed) persistOp();
  };
  if (reloadDiag.jobRequestId === args.requestId) {
    fillMissing();
    return;
  }
  if (hasOpRecord()) {
    // restored (or noted) record with no id held: same job
    // when the stamps line up — job start within the seed
    // tolerance, or an identical approval report, or (job
    // start never recorded, e.g. reboot between the tap and
    // the mutation returning) a finish after the operation
    // start with the job started no earlier than the tap
    // minus a minute of chat-route head start (the job
    // starts on the server before the reply outcome notes
    // the operation; measured seconds). Anything else is a
    // different, older job and must not clobber the record.
    const sameJob =
      reloadDiag.jobRequestId === null &&
      ((reloadDiag.jobStartAt !== null &&
        jobStartAt !== null &&
        Math.abs(jobStartAt - reloadDiag.jobStartAt) <= SAME_JOB_MS) ||
        (reloadDiag.approvalAt !== null &&
          approvalAt !== null &&
          approvalAt === reloadDiag.approvalAt) ||
        (reloadDiag.jobStartAt === null &&
          reloadDiag.opStartAt !== null &&
          jobStartAt !== null &&
          finishAt !== null &&
          finishAt >= reloadDiag.opStartAt &&
          jobStartAt >= reloadDiag.opStartAt - 60_000 &&
          jobStartAt <= finishAt));
    if (!sameJob) return;
    reloadDiag.jobRequestId = args.requestId;
    fillMissing();
    return;
  }
  const freshAt = finishAt ?? jobStartAt;
  if (
    freshAt === null ||
    freshAt < reloadDiag.bootAt - LAST_RESULT_FRESH_MS
  )
    return;
  reloadDiag.opLabel = args.label;
  reloadDiag.opStartAt = null;
  reloadDiag.jobRequestId = args.requestId;
  reloadDiag.jobStartAt = jobStartAt;
  reloadDiag.approvalAt = approvalAt;
  reloadDiag.finishAt = finishAt;
  reloadDiag.finishOk = args.ok;
  reloadDiag.opRestored = false;
  persistOp();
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

// Where this boot sits against the latest operation, with
// the differences. The operation reference is the earliest
// known start (a chat job can start on the server before
// the client notes the operation from the reply), so a boot
// between job start and operation note still reads as
// during the operation, never as before it.
function bootRelation(s: ReloadDiagState): string {
  const starts = [s.opStartAt, s.jobStartAt].filter(
    (v): v is number => v !== null,
  );
  const opAt = starts.length ? Math.min(...starts) : null;
  if (opAt === null && s.finishAt === null)
    return `${UI.reloadDiagRelation}: ${UI.reloadDiagNoOp}`;
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  if (s.finishAt !== null && s.bootAt > s.finishAt) {
    const parts = [
      `${UI.reloadDiagFinishToBoot} +${sec(s.bootAt - s.finishAt)}`,
    ];
    if (opAt !== null)
      parts.push(`${UI.reloadDiagOpToBoot} +${sec(s.bootAt - opAt)}`);
    return `${UI.reloadDiagRelation}: ${UI.reloadDiagAfterFinish} (${parts.join(" / ")})`;
  }
  if (opAt !== null && s.bootAt >= opAt) {
    const parts = [
      `${UI.reloadDiagOpToBoot} +${sec(s.bootAt - opAt)}`,
      s.finishAt !== null
        ? `${UI.reloadDiagBootToFinish} +${sec(s.finishAt - s.bootAt)}`
        : UI.reloadDiagUnfinished,
    ];
    return `${UI.reloadDiagRelation}: ${UI.reloadDiagDuringOp} (${parts.join(" / ")})`;
  }
  // boot before the operation (the ordinary case: this page
  // started, then the operation ran on it)
  const parts: string[] = [];
  if (opAt !== null)
    parts.push(`${UI.reloadDiagBootToOp} +${sec(opAt - s.bootAt)}`);
  if (s.finishAt !== null)
    parts.push(
      `${UI.reloadDiagBootToFinish} +${sec(s.finishAt - s.bootAt)}`,
    );
  return `${UI.reloadDiagRelation}: ${UI.reloadDiagBeforeOp} (${parts.join(" / ")})`;
}

export function formatReloadDiag(s: ReloadDiagState = reloadDiag): string {
  const f = s.fetches;
  const r = s.renders;
  return [
    `${UI.reloadDiagTitle}: ${UI.reloadDiagBoot}#${s.bootCount} ${clock(s.bootAt)} nav=${s.navType} ${verdict(s)} ${UI.reloadDiagPrevBoot} ${clock(s.prevBootAt)} restore=${s.restores}${s.lastRestoreAt ? ` ${clock(s.lastRestoreAt)}` : ""}`,
    `${s.opLabel}: ${UI.reloadDiagOpStart} ${clock(s.opStartAt)} / ${UI.reloadDiagJobStart} ${clock(s.jobStartAt)} / ${UI.reloadDiagApproval} ${clock(s.approvalAt)} / ${UI.reloadDiagFinish} ${clock(s.finishAt)}${s.finishOk === null ? "" : s.finishOk ? " ok" : " ng"}${s.opRestored ? ` (${UI.reloadDiagRestored})` : ""}`,
    bootRelation(s),
    `${UI.reloadDiagRefetch}: config=${f.config} room=${f.room} job=${f.job} history=${f.history} task=${f.task} talk=${f.talk}`,
    `${UI.reloadDiagRenders}: app=${r.app} hero=${r.hero} light=${r.lightWindow} hdr=${r.lightHeader} all=${r.lightAll} lamp=${r.lightLamp} link=${r.lightLinkRow} real=${r.lightRealLink} sync=${r.lightSync} note=${r.lightNote}`,
    `${UI.reloadDiagQuality}=${s.qualityTier ?? "-"} ${UI.reloadDiagQualityChanged} ${clock(s.qualityChangedAt)} / ${UI.reloadDiagContextLost}=${s.contextLostCount} ${clock(s.contextLostAt)}`,
  ].join("\n");
}
