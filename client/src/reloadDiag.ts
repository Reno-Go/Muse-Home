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
// - event journal: the last 48 events before/after this boot
//   (fixed event codes, allow-listed bridge-inv query heads,
//   and clock times only, kept in sessionStorage as a ring
//   buffer), so after a same-session
//   reboot the sequence that led into it — light finish,
//   visibility change, blur, resize, error, window open/close,
//   chat send, reply shown, voice start/blocked/end, then
//   boot — can be read in order with each event's offset from
//   this boot. Host bridge notifications are journalled as
//   they arrive (bridge-inv:<heads> for a targeted
//   server-side invalidation, bridge-inv-all when it
//   invalidates every query, bridge-auth-refresh when an
//   auth-refresh round trip answers; any other host bridge
//   message is journalled as bridge-other — its type string
//   is never recorded, only that an unrecognised host message
//   arrived, so a host notification kind this diagnostic does
//   not know about still shows in the pre-reboot sequence),
//   alongside client
//   invalidations (inv-config / inv-job / inv-task), actual
//   refetches (fetch-config / fetch-room / fetch-job /
//   fetch-history / fetch-task / fetch-talk) and watcher
//   sightings of a changed snapshot (talk-update /
//   job-update), so a server invalidation, the refetch it
//   caused, and the changed snapshot the watcher then saw
//   can be matched in that order — including which query
//   domain the invalidation named, which the bare bridge-inv
//   code could not distinguish. The bridge listener is
//   passive observation only. For an invalidation it reads
//   each effective key's first element only and keeps it
//   solely when it is one of this space's known query heads
//   (talkReply / chatHistory / lights / taskStatus — the
//   only first elements the client or server uses); any
//   other or non-string head is rounded to the fixed label
//   "other". The deduplicated head set is shown in a stable
//   order (bridge-inv:lights, or bridge-inv:lights+talkReply
//   for one batched notification). The second and later key
//   elements — a talkReply request id, the lights
//   config/room/job detail — are never read into the
//   journal, shown, or persisted, and neither are origin
//   action call ids, tokens, or any other payload value.
//   The SDK's own listener is untouched (no preventDefault /
//   stopPropagation). The measurement window's own text
//   updates are counted (not journalled — at a 100ms cadence
//   they would flood the ring) and shown beside the render
//   counts, so the readout's own footprint is visible
//   without the counting causing a render. The reboot itself
//   is a host-side event; this journal does not suppress it
//   and is not a root-cause fix for any one trigger (a
//   reboot can also happen away from a light finish) — it
//   only makes the moments before it traceable. Consecutive
//   repeats of one code (resize storms, error repeats)
//   coalesce into one entry with a count — for bridge-inv
//   only when the head set is also identical, so a change of
//   invalidated domain stays a separate entry — and
//   coalesced updates persist at most once a second, so the
//   journal cannot turn into a storage-write storm. No
//   personal data, location, accessory id, request id, chat
//   text, or error message/stack is ever recorded: codes and
//   bridge-inv heads are fixed allow-lists, validated again
//   on restore.
// - last alive: the previous page's last known-alive time
//   (updated by journal events and by App's existing 20-second
//   clock timer — no new polling, no extra render), so the
//   gap between "the old page was certainly alive" and this
//   boot bounds when the reboot happened.
// - boot detail: document.wasDiscarded where the host
//   exposes it (the browser discarded this document and
//   later restored it), a coarse navigation-timing summary
//   (type, and only whether transferSize was zero or not —
//   never a URL or query string), and longtask count /
//   longest duration where PerformanceObserver exposes
//   longtask entries, and the JS heap size in whole MB
//   where performance.memory is exposed (previous page's
//   last sample, this page's current and peak): a heap that
//   had grown large before a reboot is a candidate webview-
//   reclaim signal, and its absence (shown as -) says the
//   host does not expose it. All of these land in the mutable sink
//   only; the observer callback touches no React state, so
//   measuring adds no render, no refetch, and no polling.
//
// What is known about the host side (checked 2026-12-31;
// keep the three kinds apart — do not upgrade a guess into
// a spec):
// - Officially documented: Meta's help article "How to use
//   Muse Spaces" covers creating / changing / sharing /
//   deleting a Space in general terms only; it says nothing
//   about page reloads, webview recreation, or
//   invalidateQueries behaviour. The local official docs
//   (~/docs/spaces.md, ~/docs/artifacts.md) likewise have no
//   reload specification — only that data persists across
//   restarts and updates.
// - Confirmed in the SDK client implementation
//   (@hatch/space-sdk): a server-side ctx.invalidateQueries
//   reaches the client as a host postMessage
//   (query-invalidated) and the SDK only calls React Query's
//   invalidateQueries in response; there is no
//   location.reload or other page-reload path in the SDK
//   client. An empty queryKeys list invalidates every
//   query. An expired credential is handled by an
//   auth-refresh postMessage round trip that updates the
//   viewer assertion and retries — also not a page reload.
// - Third-party reports (not official, other people's
//   environments and dates — not evidence that the same
//   thing happens in this Space): a Zenn article reports
//   that Space delivery differs by platform (web via blob,
//   Android over https, macOS/iOS in a hatch-spaces://
//   custom-scheme webview where e.g. <base> does not take
//   effect), that the in-app browser reloaded on its own
//   URL / auto-reloaded in some cases, and that automated
//   checks only ran over the https delivery, leaving the
//   in-app webview path to on-device confirmation
//   (https://zenn.dev/daisuke7/articles/d0cef064a2ea47).
//   A GitHub Gist spec reports that a Space update, a
//   reload, or webview recreation after app switching can
//   rebuild the screen with sessionStorage empty, and
//   suggests dual localStorage (with expiry) +
//   sessionStorage persistence for display state
//   (https://gist.github.com/juner/7bc74d8c73b1c98aca37028a1b85120b).
//   Reprints of the Spaces spec on Medium/Substack appear
//   to copy the local official docs, so the docs themselves
//   are the official source, never the reprints.
// - Guess, with no official backing: the same-session
//   reboot is most likely the host (the iOS app's webview /
//   iframe) recreating or reloading the page, but the host
//   behaviour is not published, so this cannot be asserted.
//   The third-party hatch-spaces:// webview report is
//   material for considering that possibility, not grounds
//   for asserting it. Nothing official says an
//   invalidation notification itself causes a reboot
//   either. The bridge-* journal codes exist to test that
//   correlation on device, not to presume it.
//
// Known limit of this diagnostic: the boot count, journal,
// operation record, and last-alive all live in
// sessionStorage. If the host recreates the webview as a
// new browsing context (the third-party report above says
// sessionStorage can come back empty), the boot count
// resets to 1 and the pre-reboot journal is gone, so that
// reboot reads as an ordinary first boot. Moving to
// localStorage or dual storage is deliberately not done
// here (beyond this measurement-only change); it stays a
// candidate follow-up if a device reboot ever shows boot
// #1 with no journal behind it.

import { UI } from "./i18n";

export type ReloadDiagRenderName =
  | "app"
  | "hero"
  | "heroClock"
  | "heroBubble"
  | "heroHint"
  | "sideButtons"
  | "taskCard"
  | "historyWindow"
  | "approvalWindow"
  | "choiceWindow"
  | "jobWatcher"
  | "talkWatcher"
  | "lightWindow"
  | "lightHeader"
  | "lightAll"
  | "lightLamp"
  | "lightLinkRow"
  | "lightRealLink"
  | "lightSync"
  | "lightNote"
  | "diagWindow";

// Fixed journal event codes (see the header note). Producers
// pass only one of these; nothing free-form can enter the
// journal, so no text/id can leak into storage or the readout.
export type ReloadDiagEventCode =
  | "boot"
  | "visibility-hidden"
  | "visibility-visible"
  | "pagehide"
  | "beforeunload"
  | "pageshow"
  | "pageshow-persisted"
  | "blur"
  | "focus"
  | "online"
  | "offline"
  | "freeze"
  | "resume"
  | "resize"
  | "vv-resize"
  | "error"
  | "unhandledrejection"
  | "win-light-open"
  | "win-light-close"
  | "win-history-open"
  | "win-history-close"
  | "win-approval-open"
  | "win-approval-close"
  | "win-choice-open"
  | "win-choice-close"
  | "win-diag-open"
  | "win-diag-close"
  | "chat-send"
  | "reply-shown"
  | "voice-start"
  | "voice-blocked"
  | "voice-end"
  | "light-op"
  | "light-job"
  | "light-approval"
  | "light-finish"
  | "fetch-config"
  | "fetch-room"
  | "fetch-job"
  | "fetch-history"
  | "fetch-task"
  | "fetch-talk"
  | "inv-config"
  | "inv-job"
  | "inv-task"
  | "talk-update"
  | "job-update"
  | "bridge-inv"
  | "bridge-inv-all"
  | "bridge-auth-refresh"
  | "bridge-other";

const EVENT_CODES: ReadonlySet<string> = new Set<ReloadDiagEventCode>([
  "boot",
  "visibility-hidden",
  "visibility-visible",
  "pagehide",
  "beforeunload",
  "pageshow",
  "pageshow-persisted",
  "blur",
  "focus",
  "online",
  "offline",
  "freeze",
  "resume",
  "resize",
  "vv-resize",
  "error",
  "unhandledrejection",
  "win-light-open",
  "win-light-close",
  "win-history-open",
  "win-history-close",
  "win-approval-open",
  "win-approval-close",
  "win-choice-open",
  "win-choice-close",
  "win-diag-open",
  "win-diag-close",
  "chat-send",
  "reply-shown",
  "voice-start",
  "voice-blocked",
  "voice-end",
  "light-op",
  "light-job",
  "light-approval",
  "light-finish",
  "fetch-config",
  "fetch-room",
  "fetch-job",
  "fetch-history",
  "fetch-task",
  "fetch-talk",
  "inv-config",
  "inv-job",
  "inv-task",
  "talk-update",
  "job-update",
  "bridge-inv",
  "bridge-inv-all",
  "bridge-auth-refresh",
  "bridge-other",
]);

// Query-key first elements a bridge-inv entry may name: the
// only heads this space's client queries and server
// invalidations actually use, plus the fixed "other" label
// every unknown or non-string head is rounded to. Nothing
// beyond a key's first element is ever read (see the header
// note), so a request id or a lights config/room/job detail
// cannot enter the journal. The order below is the stable
// display/persistence order for a batched notification's
// deduplicated head set.
export type ReloadDiagBridgeInvHead =
  | "chatHistory"
  | "lights"
  | "talkReply"
  | "taskStatus"
  | "other";

const BRIDGE_INV_HEAD_ORDER: readonly ReloadDiagBridgeInvHead[] = [
  "chatHistory",
  "lights",
  "talkReply",
  "taskStatus",
  "other",
];

const BRIDGE_INV_HEADS: ReadonlySet<string> = new Set(
  BRIDGE_INV_HEAD_ORDER,
);

/**
 * Round raw head values to the allow-list, deduplicate, and
 * return them in the stable order. Applied to a live
 * notification's first elements and again to a restored
 * journal entry, so an unknown string can never be shown
 * even if storage was written by something else.
 */
function sanitizeBridgeInvHeads(
  values: Iterable<unknown>,
): ReloadDiagBridgeInvHead[] {
  const seen = new Set<ReloadDiagBridgeInvHead>();
  for (const value of values) {
    seen.add(
      typeof value === "string" && BRIDGE_INV_HEADS.has(value)
        ? (value as ReloadDiagBridgeInvHead)
        : "other",
    );
  }
  return BRIDGE_INV_HEAD_ORDER.filter((head) => seen.has(head));
}

/**
 * The head set of one invalidation notification. Only array
 * keys count (mirroring the SDK, which ignores non-array
 * entries and invalidates every query when no array key
 * remains), and only each key's first element is read — the
 * rest of the key is never touched. An empty result means
 * the notification invalidates every query (bridge-inv-all).
 */
function bridgeInvHeadsFromQueryKeys(
  queryKeys: readonly unknown[],
): ReloadDiagBridgeInvHead[] {
  const heads: unknown[] = [];
  for (const key of queryKeys) {
    if (Array.isArray(key)) heads.push(key[0]);
  }
  return sanitizeBridgeInvHeads(heads);
}

function sameBridgeInvHeads(
  a: readonly ReloadDiagBridgeInvHead[] | undefined,
  b: readonly ReloadDiagBridgeInvHead[] | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((head, i) => head === b[i]);
}

interface JournalEntry {
  code: ReloadDiagEventCode;
  at: number;
  /** coalesced repeats of this code (1 = single occurrence) */
  n: number;
  /**
   * bridge-inv only: the notification's deduplicated,
   * allow-listed query-head set. Absent on every other code
   * and on bridge-inv entries restored from the old
   * persisted form, which recorded no heads.
   */
  bridgeHeads?: readonly ReloadDiagBridgeInvHead[];
}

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
  /** document.wasDiscarded at boot; null where not exposed */
  wasDiscarded: boolean | null;
  /** navigation transferSize was non-zero; null if unmeasured.
   *  Coarse on purpose: the byte count itself is not shown. */
  navTransferred: boolean | null;
  /** longtask entries observed on this page (mutable sink
   *  only); longTaskSupported separates "none yet" from
   *  "the host does not expose longtask entries" */
  longTaskSupported: boolean;
  longTaskCount: number;
  longTaskMaxMs: number;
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
  // event journal (ring buffer, oldest first) and last-alive
  // stamps: prevLastAliveAt is the previous page's final
  // known-alive time as read at this boot (null on the first
  // boot of a session), lastAliveAt is this page's latest.
  journal: JournalEntry[];
  /** measurement-window textContent writes (see header) */
  diagTextUpdates: number;
  prevLastAliveAt: number | null;
  lastAliveAt: number;
  /** JS heap MB (whole, performance.memory): previous page's
   *  last sample as read at boot, this page's latest and
   *  peak; null where the host does not expose it */
  prevHeapMb: number | null;
  heapMb: number | null;
  heapPeakMb: number | null;
}

const BOOT_COUNT_KEY = "home-boot-count";
const BOOT_AT_KEY = "home-boot-at";
const OP_KEY = "home-reload-diag-op";
const JOURNAL_KEY = "home-reload-diag-journal";
const ALIVE_KEY = "home-reload-diag-alive";
const HEAP_KEY = "home-reload-diag-heap";

// Journal bounds: the last 48 entries are kept; consecutive
// repeats of one code within the coalesce window fold into
// the last entry (count + latest time), and a coalesced
// update is written to storage at most once a second — a
// resize/error storm therefore costs neither ring slots nor
// a write per event, while a distinct event always persists
// at once (it may be the last thing before a reboot).
const JOURNAL_MAX = 48;
const JOURNAL_COALESCE_MS = 2000;
const JOURNAL_PERSIST_MIN_MS = 1000;

function readBoot(now: number): { count: number; prevAt: number | null } {
  try {
    const prevCount = Number(sessionStorage.getItem(BOOT_COUNT_KEY));
    const prevAt = Number(sessionStorage.getItem(BOOT_AT_KEY));
    const count =
      Number.isFinite(prevCount) && prevCount > 0 ? prevCount + 1 : 1;
    sessionStorage.setItem(BOOT_COUNT_KEY, String(count));
    sessionStorage.setItem(BOOT_AT_KEY, String(now));
    return {
      count,
      prevAt: Number.isFinite(prevAt) && prevAt > 0 ? prevAt : null,
    };
  } catch {
    // storage is optional; the navigation type still reports
    return { count: 1, prevAt: null };
  }
}

// Coarse boot detail, read once at module load: navigation
// type, whether anything was transferred for the document
// (zero vs non-zero only — a cached / restored document
// reads differently from a fresh fetch, and the byte count
// itself says nothing more), and document.wasDiscarded
// where exposed. No URL or query string is ever read.
function readBootDetail(): {
  navType: string;
  wasDiscarded: boolean | null;
  navTransferred: boolean | null;
} {
  let navType = "-";
  let navTransferred: boolean | null = null;
  try {
    const entry = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    if (entry) {
      navType = entry.type || "-";
      navTransferred =
        typeof entry.transferSize === "number"
          ? entry.transferSize > 0
          : null;
    }
  } catch {
    // navigation timing is optional
  }
  let wasDiscarded: boolean | null = null;
  try {
    const value = (
      document as Document & { wasDiscarded?: unknown }
    ).wasDiscarded;
    wasDiscarded = typeof value === "boolean" ? value : null;
  } catch {
    // not exposed in this host
  }
  return { navType, wasDiscarded, navTransferred };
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

// Persisted journal: [code, atMs, count] tuples, with a
// fourth element — the allow-listed bridge-inv head set —
// only on bridge-inv entries that have one. The old
// three-element form restores as before (a plain bridge-inv
// with no heads). Codes and heads are re-validated against
// their allow-lists on restore (unknown heads round to
// "other", heads on any other code are dropped), so nothing
// but a known code/head + times can ever be displayed.
function readPersistedJournal(): JournalEntry[] {
  try {
    const raw = sessionStorage.getItem(JOURNAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const entries: JournalEntry[] = [];
    for (const item of parsed) {
      if (!Array.isArray(item)) continue;
      const [code, at, n, heads] = item as [
        unknown,
        unknown,
        unknown,
        unknown,
      ];
      if (typeof code !== "string" || !EVENT_CODES.has(code)) continue;
      if (typeof at !== "number" || !Number.isFinite(at) || at <= 0)
        continue;
      const bridgeHeads =
        code === "bridge-inv" && Array.isArray(heads)
          ? sanitizeBridgeInvHeads(heads)
          : [];
      entries.push({
        code: code as ReloadDiagEventCode,
        at,
        n:
          typeof n === "number" && Number.isFinite(n) && n >= 1
            ? Math.floor(n)
            : 1,
        ...(bridgeHeads.length > 0 ? { bridgeHeads } : {}),
      });
    }
    return entries.slice(-JOURNAL_MAX);
  } catch {
    return [];
  }
}

let journalPersistedAt = 0;
let journalDirty = false;

function persistJournal(force: boolean): void {
  const now = Date.now();
  if (!force && now - journalPersistedAt < JOURNAL_PERSIST_MIN_MS) {
    journalDirty = true;
    return;
  }
  try {
    sessionStorage.setItem(
      JOURNAL_KEY,
      JSON.stringify(
        reloadDiag.journal.map((e) =>
          e.code === "bridge-inv" && e.bridgeHeads?.length
            ? [e.code, e.at, e.n, [...e.bridgeHeads]]
            : [e.code, e.at, e.n],
        ),
      ),
    );
    journalPersistedAt = now;
    journalDirty = false;
  } catch {
    // storage is optional; the in-memory journal still reports
  }
}

function persistAlive(): void {
  try {
    sessionStorage.setItem(ALIVE_KEY, String(reloadDiag.lastAliveAt));
    if (reloadDiag.heapMb !== null)
      sessionStorage.setItem(HEAP_KEY, String(reloadDiag.heapMb));
  } catch {
    // storage is optional
  }
}

// Whole-MB JS heap where performance.memory is exposed
// (Chromium-family hosts); null elsewhere. Sampled on
// journal events and the alive tick only — no timer, no
// render — and persisted with the alive stamp so the next
// boot can show the previous page's last sample.
function sampleHeapMb(): number | null {
  try {
    const used = (
      performance as Performance & {
        memory?: { usedJSHeapSize?: unknown };
      }
    ).memory?.usedJSHeapSize;
    return typeof used === "number" && Number.isFinite(used) && used > 0
      ? Math.round(used / 1048576)
      : null;
  } catch {
    return null;
  }
}

const bootAtMs = Date.now();
const bootDetail = readBootDetail();
const boot = readBoot(bootAtMs);
const restoredOp = readPersistedOp();
const restoredJournal = readPersistedJournal();
const prevLastAliveAt = ((): number | null => {
  try {
    const at = Number(sessionStorage.getItem(ALIVE_KEY));
    return Number.isFinite(at) && at > 0 && at <= bootAtMs ? at : null;
  } catch {
    return null;
  }
})();

const prevHeapMb = ((): number | null => {
  try {
    const mb = Number(sessionStorage.getItem(HEAP_KEY));
    return Number.isFinite(mb) && mb > 0 ? mb : null;
  } catch {
    return null;
  }
})();
const bootHeapMb = sampleHeapMb();

export const reloadDiag: ReloadDiagState = {
  bootCount: boot.count,
  bootAt: bootAtMs,
  prevBootAt: boot.prevAt,
  navType: bootDetail.navType,
  wasDiscarded: bootDetail.wasDiscarded,
  navTransferred: bootDetail.navTransferred,
  longTaskSupported: false,
  longTaskCount: 0,
  longTaskMaxMs: 0,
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
    heroClock: 0,
    heroBubble: 0,
    heroHint: 0,
    sideButtons: 0,
    taskCard: 0,
    historyWindow: 0,
    approvalWindow: 0,
    choiceWindow: 0,
    jobWatcher: 0,
    talkWatcher: 0,
    lightWindow: 0,
    lightHeader: 0,
    lightAll: 0,
    lightLamp: 0,
    lightLinkRow: 0,
    lightRealLink: 0,
    lightSync: 0,
    lightNote: 0,
    diagWindow: 0,
  },
  qualityTier: null,
  qualityChangedAt: null,
  contextLostCount: 0,
  contextLostAt: null,
  contextRestoredAt: null,
  journal: restoredJournal,
  diagTextUpdates: 0,
  prevLastAliveAt,
  lastAliveAt: bootAtMs,
  prevHeapMb,
  heapMb: bootHeapMb,
  heapPeakMb: bootHeapMb,
};

/**
 * Record one journal event (fixed code + time, plus the
 * allow-listed head set for bridge-inv). `atMs` is for
 * stamps learned after the fact (a light job's server
 * start/approval/finish times): the entry keeps that time so
 * the sequence stays chronological even when this page only
 * saw the result after a reboot; an identical code+time
 * already journalled is not duplicated. Consecutive repeats
 * of one code coalesce (see JOURNAL_COALESCE_MS) — for
 * bridge-inv only when the head set matches too, so
 * invalidations of different query domains stay separate
 * entries even back to back. Heads passed here are
 * re-sanitized against the allow-list and ignored for every
 * code but bridge-inv, so no caller can journal a free-form
 * string. Writing here touches no React state, so recording
 * cannot itself cause a render or a refetch.
 */
export function diagNoteEvent(
  code: ReloadDiagEventCode,
  atMs?: number,
  options?: { bridgeHeads?: readonly unknown[] },
): void {
  const at =
    atMs !== undefined && Number.isFinite(atMs) && atMs > 0
      ? atMs
      : Date.now();
  const sanitizedHeads =
    code === "bridge-inv" && options?.bridgeHeads
      ? sanitizeBridgeInvHeads(options.bridgeHeads)
      : [];
  const bridgeHeads =
    sanitizedHeads.length > 0 ? sanitizedHeads : undefined;
  if (at > reloadDiag.lastAliveAt && at <= Date.now()) {
    reloadDiag.lastAliveAt = at;
  }
  const heapMb = sampleHeapMb();
  if (heapMb !== null) {
    reloadDiag.heapMb = heapMb;
    if (reloadDiag.heapPeakMb === null || heapMb > reloadDiag.heapPeakMb)
      reloadDiag.heapPeakMb = heapMb;
  }
  const journal = reloadDiag.journal;
  const last = journal[journal.length - 1];
  if (
    code !== "boot" &&
    atMs !== undefined &&
    journal.some(
      (e) =>
        e.code === code &&
        sameBridgeInvHeads(e.bridgeHeads, bridgeHeads) &&
        Math.abs(at - e.at) <= 1000,
    )
  ) {
    // the same server-stamped event seen again (watcher poll /
    // last-result backfill after a reboot): already in the
    // sequence at that time, wherever the boot entry sits
    return;
  }
  if (
    code !== "boot" &&
    last &&
    last.code === code &&
    sameBridgeInvHeads(last.bridgeHeads, bridgeHeads) &&
    at >= last.at &&
    at - last.at <= JOURNAL_COALESCE_MS
  ) {
    last.at = at;
    last.n += 1;
    persistJournal(false);
    return;
  }
  journal.push({
    code,
    at,
    n: 1,
    ...(bridgeHeads ? { bridgeHeads } : {}),
  });
  if (journal.length > JOURNAL_MAX) {
    journal.splice(0, journal.length - JOURNAL_MAX);
  }
  persistJournal(true);
  persistAlive();
}

/**
 * This page is still alive: advance the last-alive stamp and
 * flush any coalesced journal update that was throttled.
 * Called from App's existing 20-second clock timer (and the
 * journal events above), so it adds no polling and no render;
 * after a reboot, prevLastAliveAt bounds when the old page
 * was last certainly running.
 */
export function diagNoteAlive(): void {
  reloadDiag.lastAliveAt = Date.now();
  const heapMb = sampleHeapMb();
  if (heapMb !== null) {
    reloadDiag.heapMb = heapMb;
    if (reloadDiag.heapPeakMb === null || heapMb > reloadDiag.heapPeakMb)
      reloadDiag.heapPeakMb = heapMb;
  }
  persistAlive();
  if (journalDirty) persistJournal(true);
}

// This boot is itself the journal's anchor: everything
// restored before it is the pre-reboot sequence, everything
// after it happened on this page.
diagNoteEvent("boot", bootAtMs);

// Lifecycle listeners: the moments around a host-side reboot
// (permission-card round trip, webview reclaim, keyboard
// resize) show up here even when no app code ran. Codes
// only — an error's message/stack is never read.
try {
  // A back/forward-cache restore brings the same page back
  // without re-running this module: count it separately so it
  // is never mistaken for a reload (boot count does not move).
  window.addEventListener("pageshow", (e) => {
    diagNoteEvent(e.persisted ? "pageshow-persisted" : "pageshow");
    if (!e.persisted) return;
    reloadDiag.restores += 1;
    reloadDiag.lastRestoreAt = Date.now();
  });
  window.addEventListener("pagehide", () => diagNoteEvent("pagehide"));
  window.addEventListener("beforeunload", () =>
    diagNoteEvent("beforeunload"),
  );
  document.addEventListener("visibilitychange", () =>
    diagNoteEvent(
      document.visibilityState === "hidden"
        ? "visibility-hidden"
        : "visibility-visible",
    ),
  );
  window.addEventListener("blur", () => diagNoteEvent("blur"));
  window.addEventListener("focus", () => diagNoteEvent("focus"));
  window.addEventListener("online", () => diagNoteEvent("online"));
  window.addEventListener("offline", () => diagNoteEvent("offline"));
  window.addEventListener("resize", () => diagNoteEvent("resize"));
  window.visualViewport?.addEventListener("resize", () =>
    diagNoteEvent("vv-resize"),
  );
  window.addEventListener("error", () => diagNoteEvent("error"));
  window.addEventListener("unhandledrejection", () =>
    diagNoteEvent("unhandledrejection"),
  );
  // Page Lifecycle API, where the host exposes it
  document.addEventListener("freeze", () => diagNoteEvent("freeze"));
  document.addEventListener("resume", () => diagNoteEvent("resume"));
  // Host bridge notifications, observed passively so a
  // server-side invalidation can be timed against the
  // refetch it causes and told apart by query domain (the
  // bare bridge-inv code could not say whether lights,
  // talkReply, chatHistory, or taskStatus was invalidated
  // just before a reboot). Only the message type is
  // matched; for an invalidation, each effective key's
  // first element is read and kept only when it is a known
  // query head (unknown/non-string heads round to "other";
  // see bridgeInvHeadsFromQueryKeys). A message whose
  // query-key list is not an array is ignored, and a list
  // with no array key is bridge-inv-all — both mirroring
  // the SDK, so the journal records what actually took
  // effect. The second and later key elements (request
  // ids, lights config/room/job detail), origin action call
  // ids, tokens, and every other payload value stay unread:
  // nothing but the fixed code, the allow-listed head set,
  // and the clock time enters the journal. The source check
  // mirrors the SDK's own (only the framing host, or
  // same-origin when top-level), and nothing is prevented
  // or stopped, so the SDK listener behaves exactly as
  // without this. The auth-refresh request itself is posted
  // to the parent and is not observable here; its result
  // message arriving is the observable evidence the round
  // trip happened.
  window.addEventListener(
    "message",
    (event) => {
      if (window.parent !== window) {
        if (event.source !== window.parent) return;
      } else if (event.origin !== window.location.origin) {
        return;
      }
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const type = (data as { type?: unknown }).type;
      if (type === "hatch:space:query-invalidated") {
        const payload = (data as { payload?: unknown }).payload;
        const queryKeys =
          typeof payload === "object" && payload !== null
            ? (payload as { queryKeys?: unknown }).queryKeys
            : undefined;
        if (!Array.isArray(queryKeys)) return;
        const bridgeHeads = bridgeInvHeadsFromQueryKeys(queryKeys);
        if (bridgeHeads.length === 0) {
          diagNoteEvent("bridge-inv-all");
        } else {
          diagNoteEvent("bridge-inv", undefined, { bridgeHeads });
        }
      } else if (
        type === "hatch:space-action-auth-refresh-result"
      ) {
        diagNoteEvent("bridge-auth-refresh");
      } else if (
        typeof type === "string" &&
        type.startsWith("hatch:")
      ) {
        // an unrecognised host bridge message: journal that
        // one arrived, never its type string or payload, so
        // a host notification kind unknown here still shows
        // in the sequence before a reboot
        diagNoteEvent("bridge-other");
      }
    },
    { passive: true },
  );
  // Long tasks on the main thread, where the host exposes
  // them: count and longest duration only, into the mutable
  // sink. A long task just before a reboot (or a burst of
  // them around a light finish) is a candidate pressure
  // signal; the callback itself does no rendering, no
  // fetching, and no journal write, so it cannot add to the
  // load it measures. Buffered entries cover tasks that ran
  // before this module loaded.
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        reloadDiag.longTaskCount += 1;
        if (entry.duration > reloadDiag.longTaskMaxMs) {
          reloadDiag.longTaskMaxMs = entry.duration;
        }
      }
    });
    observer.observe({ type: "longtask", buffered: true });
    reloadDiag.longTaskSupported = true;
  } catch {
    // longtask entries are not exposed in this host
  }
} catch {
  // no window (should not happen in the client bundle)
}

/** Count one render of App / Hero / the light window or a section. */
export function diagNoteRender(name: ReloadDiagRenderName): void {
  reloadDiag.renders[name] += 1;
}

/**
 * Count one actual query fetch (queryFn execution) and
 * journal it under its fixed fetch-* code. A server-side
 * invalidation is journalled on arrival as
 * bridge-inv:<heads> / bridge-inv-all (see the bridge
 * listener), so the pair bridge-inv:<heads> → fetch-*
 * times the notification against the
 * refetch it caused; consecutive polls of one query
 * coalesce in the journal, so a 1-second job poll costs
 * one ring slot, not one per poll.
 */
export function diagNoteFetch(name: ReloadDiagFetchName): void {
  reloadDiag.fetches[name] += 1;
  diagNoteEvent(`fetch-${name}` as ReloadDiagEventCode);
}

/**
 * A client-side query invalidation, by domain only (config /
 * job / task — the only keys client code invalidates; the
 * request id inside a talkReply key is never recorded).
 * Journalled before the refetch it triggers, so the pair
 * reads inv-* → fetch-* in the sequence.
 */
export function diagNoteInvalidate(
  name: "config" | "job" | "task",
): void {
  diagNoteEvent(`inv-${name}` as ReloadDiagEventCode);
}

/**
 * One measurement-window text update (the 100ms readout tick
 * actually changed the text). Counted in the mutable sink
 * only — no journal entry, no state — so the readout's own
 * footprint can be read beside the render counts.
 */
export function diagNoteDiagTextUpdate(): void {
  reloadDiag.diagTextUpdates += 1;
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
  diagNoteEvent("light-op", reloadDiag.opStartAt ?? undefined);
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
    if (serverAt !== null) diagNoteEvent("light-job", serverAt);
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
  diagNoteEvent("light-job", reloadDiag.jobStartAt);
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
  diagNoteEvent("light-approval", reloadDiag.approvalAt);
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
  diagNoteEvent("light-finish", reloadDiag.finishAt);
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
      diagNoteEvent("light-job", jobStartAt);
    }
    if (reloadDiag.approvalAt === null && approvalAt !== null) {
      reloadDiag.approvalAt = approvalAt;
      changed = true;
      diagNoteEvent("light-approval", approvalAt);
    }
    if (reloadDiag.finishAt === null && finishAt !== null) {
      reloadDiag.finishAt = finishAt;
      reloadDiag.finishOk = args.ok;
      changed = true;
      diagNoteEvent("light-finish", finishAt);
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
  if (jobStartAt !== null) diagNoteEvent("light-job", jobStartAt);
  if (approvalAt !== null) diagNoteEvent("light-approval", approvalAt);
  if (finishAt !== null) diagNoteEvent("light-finish", finishAt);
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

// The journal in chronological order (entries learned after
// the fact carry their server stamp, so insertion order is
// not always time order), each with its offset from this
// boot: negative before the reboot, positive on this page.
// A coalesced entry shows its repeat count. A bridge-inv
// entry names its allow-listed head set after a colon
// (bridge-inv:lights, bridge-inv:lights+talkReply); a
// restored old-form entry with no heads stays plain
// bridge-inv.
function formatJournal(s: ReloadDiagState): string {
  if (s.journal.length === 0) return `${UI.reloadDiagJournal}: -`;
  const parts = [...s.journal]
    .sort((a, b) => a.at - b.at)
    .map((e) => {
      const deltaSec = Math.round(((e.at - s.bootAt) / 1000) * 10) / 10;
      const delta =
        e.code === "boot" && e.at === s.bootAt
          ? ""
          : ` (${deltaSec > 0 ? "+" : deltaSec < 0 ? "-" : ""}${Math.abs(deltaSec).toFixed(1)}s)`;
      const label =
        e.code === "bridge-inv" && e.bridgeHeads?.length
          ? `bridge-inv:${e.bridgeHeads.join("+")}`
          : e.code;
      const count = e.n > 1 ? ` x${e.n}` : "";
      return `${clock(e.at)} ${label}${count}${delta}`;
    });
  return `${UI.reloadDiagJournal}: ${parts.join(" → ")}`;
}

function formatLastAlive(s: ReloadDiagState): string {
  const prev =
    s.prevLastAliveAt === null
      ? "-"
      : `${clock(s.prevLastAliveAt)} (${UI.reloadDiagBoot}-${((s.bootAt - s.prevLastAliveAt) / 1000).toFixed(1)}s)`;
  return `${UI.reloadDiagLastAlive}: ${UI.reloadDiagPrevAlive} ${prev} / ${clock(s.lastAliveAt)}`;
}

function formatBootDetail(s: ReloadDiagState): string {
  const flag = (v: boolean | null) =>
    v === null ? "-" : v ? "1" : "0";
  const transfer =
    s.navTransferred === null ? "-" : s.navTransferred ? ">0" : "0";
  const longTask = s.longTaskSupported
    ? `${s.longTaskCount} max=${Math.round(s.longTaskMaxMs)}ms`
    : "-";
  const heap =
    s.heapMb === null && s.prevHeapMb === null
      ? "-"
      : `${s.prevHeapMb ?? "-"}->${s.heapMb ?? "-"}MB max=${s.heapPeakMb ?? "-"}MB`;
  return `${UI.reloadDiagBootDetail}: discarded=${flag(s.wasDiscarded)} transfer=${transfer} longtask=${longTask} heap=${heap}`;
}

export function formatReloadDiag(s: ReloadDiagState = reloadDiag): string {
  const f = s.fetches;
  const r = s.renders;
  return [
    `${UI.reloadDiagTitle}: ${UI.reloadDiagBoot}#${s.bootCount} ${clock(s.bootAt)} nav=${s.navType} ${verdict(s)} ${UI.reloadDiagPrevBoot} ${clock(s.prevBootAt)} restore=${s.restores}${s.lastRestoreAt ? ` ${clock(s.lastRestoreAt)}` : ""}`,
    formatBootDetail(s),
    `${s.opLabel}: ${UI.reloadDiagOpStart} ${clock(s.opStartAt)} / ${UI.reloadDiagJobStart} ${clock(s.jobStartAt)} / ${UI.reloadDiagApproval} ${clock(s.approvalAt)} / ${UI.reloadDiagFinish} ${clock(s.finishAt)}${s.finishOk === null ? "" : s.finishOk ? " ok" : " ng"}${s.opRestored ? ` (${UI.reloadDiagRestored})` : ""}`,
    bootRelation(s),
    formatJournal(s),
    formatLastAlive(s),
    `${UI.reloadDiagRefetch}: config=${f.config} room=${f.room} job=${f.job} history=${f.history} task=${f.task} talk=${f.talk}`,
    `${UI.reloadDiagRenders}: app=${r.app} diagText=${s.diagTextUpdates} hero=${r.hero} clock=${r.heroClock} bubble=${r.heroBubble} hint=${r.heroHint} side=${r.sideButtons} task=${r.taskCard} hist=${r.historyWindow} appr=${r.approvalWindow} choice=${r.choiceWindow} jobW=${r.jobWatcher} talkW=${r.talkWatcher} light=${r.lightWindow} hdr=${r.lightHeader} all=${r.lightAll} lamp=${r.lightLamp} link=${r.lightLinkRow} real=${r.lightRealLink} sync=${r.lightSync} note=${r.lightNote} diagWin=${r.diagWindow}`,
    `${UI.reloadDiagQuality}=${s.qualityTier ?? "-"} ${UI.reloadDiagQualityChanged} ${clock(s.qualityChangedAt)} / ${UI.reloadDiagContextLost}=${s.contextLostCount} ${clock(s.contextLostAt)}`,
  ].join("\n");
}
