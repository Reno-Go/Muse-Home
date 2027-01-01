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
// - performance governor (perfGovernor.ts): the fixed reason
//   code for the initial tier (normal / software-gl /
//   low-memory / low-cpu / low-memory-cpu; slow-frames after a
//   measured step-down), initial and current tier, target fps,
//   recent frame-interval average/p95, room init duration, and
//   time from navigation start to the first rendered frame.
//   Only fixed codes and rounded numbers are recorded — never
//   the raw renderer string, a URL, or any identifier — so an
//   audit timeout can be split into init cost vs sustained
//   frame cost vs environment class on the next run. Frame
//   summaries are written at most once a second into this sink;
//   they touch no React state and cause no refetch.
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
//   not know about still shows in the pre-reboot sequence).
//   Foreground paths send targeted server invalidations
//   again, while background write-backs send none and are
//   picked up by 15-second long polling (the update policy
//   in actions.ts), so a bridge-inv reads by timing: right
//   after a foreground action it is the normal path; at a
//   write-back moment (agent completion save) it is the
//   anomaly. The manual three-way experiment in the
//   measurement window also sends one on purpose. Alongside
//   it sit the client's targeted local refetches (inv-config /
//   inv-job / inv-task / inv-room / inv-history / inv-talk —
//   the inv-* codes keep their historical spelling), actual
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
// - background-agent lifecycle: the hypothesis under test
//   is that the background agent (spawnTask) finishing is
//   itself the trigger — the host recreating/reloading the
//   Space's webview/iframe when the agent's final turn ends.
//   The agent saves its result first (saveLightJobResult /
//   saveAgentReply / saveTaskStatus and friends) and only
//   then ends, so that hypothesis predicts a reboot a beat
//   after result save → invalidation → refetch → on-screen
//   reflection (the measured light cases rebooted about
//   1.6-1.7s after the job finished), while the rival
//   hypotheses (the invalidation notification's arrival
//   itself, the refetch/redraw wave, returning to the
//   screen, memory pressure, the measurement readout's own
//   footprint) predict different orderings. To tell them
//   apart the journal now also records, per agent kind
//   (light job / chat reply / running-work check), fixed
//   codes only: agent start (agent-start-chat /
//   agent-start-task; a light job's start is the existing
//   light-job entry and is not journalled twice), the
//   result-save stamp learned from the server
//   (agent-save-chat / agent-save-task; a light job's save
//   is the existing light-finish entry), and the moment
//   this client first saw the completed result
//   (agent-seen-light / agent-seen-chat / agent-seen-task —
//   the watcher sighting, which is also when the result
//   starts reflecting on screen). The latest record per
//   kind (kind + start/save/seen stamps + the last
//   bridge-inv arrival that named that kind's query domain
//   while the run was still unseen) is kept in
//   sessionStorage, so after a reboot the "agent completion
//   vs boot" line can place this boot against the latest
//   completion: (a) boot after the bridge-inv arrival but
//   before the result was seen — the invalidation arrived
//   and the page died before reflecting it, which rules
//   out the reflection/redraw wave as the trigger and
//   narrows the window to save → notification → (refetch
//   not yet seen); the agent's final turn also falls in
//   that window (it ends after the save), so (a) alone
//   does not separate notification arrival from agent
//   completion — the save/bridge → boot gaps do, a boot
//   hard on the bridge arrival favouring the notification
//   side; (b) boot
//   after the result was seen/reflected, with save →
//   bridge-inv → seen all before the boot and the boot a
//   beat after them — the ordering the agent-completion
//   hypothesis predicts, though a redraw wave or memory
//   pressure after reflection predicts it too, so it is
//   consistency, not proof; (c) no agent completion near
//   the boot at all — the reboot then belongs to the other
//   candidates (screen return, memory, host reclaim), and
//   the journal's visibility/focus/last-alive/heap entries
//   are the place to look. A bridge-inv with no confirmed
//   result save is labelled as such (it may be an approval
//   report's invalidation, not a completion). None of this
//   has official backing: no published host behaviour says
//   an agent finishing, or an invalidation arriving,
//   recreates the webview (see below), so every reading
//   above is inference from ordering, never a spec. No new
//   server invalidation or agent round trip was added for
//   this measurement — a diag-only completion notification
//   would itself become a trigger candidate and pollute
//   the very ordering being measured — and the agent
//   instructions (prompts.ts) gained no extra step. Only
//   fixed codes, the kind, and clock times are recorded:
//   no request id (a run token is held in memory only to
//   dedupe sightings of one run, like the light job id),
//   no chat text, no task names, no accessory id, no
//   personal or location data, no error text.
//
//
// Isolation experiments (all reversible, all journalled so
// the condition a reboot happened under is readable after
// it; none of these is a permanent countermeasure — in
// particular they are not the deferred measures 3-6:
// no frosted-glass change, no completion-line delay or
// suppression, no WebGL quality hold/fix, and no permanent
// reduction of job-state reflections):
// - Experiment A is the agent-lifecycle measurement above
//   itself: always on, no behaviour change.
// - Experiment B (default OFF; off = exactly the previous
//   behaviour): foreground paths send server invalidations
//   and write-backs send none (the update policy in
//   actions.ts), so this gate bites on foreground
//   invalidations and the manual three-way experiments,
//   never on a write-back long poll. While on,
//   a refetch that follows a server invalidation
//   notification for its query domain is held
//   at the queryFn gate until 2 seconds after that
//   notification arrived, so a burst of invalidations for
//   one domain coalesces into the one held fetch instead
//   of a refetch wave. The delay is bounded (never past
//   arrival + 2s, and turning the toggle off releases a
//   held fetch at once), so the screen can never stay
//   stale. The SDK's own invalidation listener is not
//   touched — no preventDefault/stopPropagation, nothing
//   swallowed: the notification still invalidates exactly
//   as before, only this page's fetch start waits. (The
//   bridge path calls the SDK's raw invalidateQueries, so
//   delaying at the queryClient method would not even
//   reach server notifications; the queryFn gate is the
//   client-side point that does.) If reboots stop while B
//   is on and return when it is off, the refetch/reflection
//   wave right after the notification is implicated; if
//   they continue at the same offset from the save, the
//   agent's ending itself stays the candidate.
// - Experiment C (default OFF): while on, the measurement
//   window's 100ms textContent updates stop after the
//   first write (journal recording continues; only the
//   readout display freezes), isolating the readout's own
//   footprint. The toggle buttons still show the state.
// Both toggles live in the measurement window only, persist
// in sessionStorage across a same-session reboot, and are
// shown in the readout (expB=/expC=) and journalled on
// every flip (exp-b-on/off, exp-c-on/off; exp-b-hold marks
// a fetch B actually held).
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
  | "inv-room"
  | "inv-history"
  | "inv-talk"
  | "talk-update"
  | "job-update"
  | "bridge-inv"
  | "bridge-inv-all"
  | "bridge-auth-refresh"
  | "bridge-other"
  // background-agent lifecycle by kind (see the header
  // note): a light job's start/save are the existing
  // light-job / light-finish entries, never duplicated
  | "agent-start-chat"
  | "agent-start-task"
  | "agent-save-chat"
  | "agent-save-task"
  | "agent-seen-light"
  | "agent-seen-chat"
  | "agent-seen-task"
  // reversible isolation experiments B/C (default off, see
  // the header note): toggle flips and each fetch experiment
  // B actually held back
  | "exp-b-on"
  | "exp-b-off"
  | "exp-b-hold"
  | "exp-c-on"
  | "exp-c-off"
  // manual three-way restart-isolation experiments (diag
  // window buttons only, owner-pressed, never automatic;
  // distinct from the exp-b/exp-c toggles above): A =
  // foreground invalidation only, B = minimal background
  // agent callback under none/min/current invalidation
  // (start code, then the save-observed code), C =
  // foreground DB write + current keys, no agent. Fixed
  // codes + condition only; no ids or text. Experiment B
  // deliberately stays out of the agent-lifecycle records
  // so it never mixes with real light/chat/task runs.
  | "exp-a-lights"
  | "exp-a-chat-lights"
  | "exp-a-task"
  | "exp-b-none"
  | "exp-b-min"
  | "exp-b-current"
  | "exp-b-save-none"
  | "exp-b-save-min"
  | "exp-b-save-current"
  | "exp-c-save";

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
  "inv-room",
  "inv-history",
  "inv-talk",
  "talk-update",
  "job-update",
  "bridge-inv",
  "bridge-inv-all",
  "bridge-auth-refresh",
  "bridge-other",
  "agent-start-chat",
  "agent-start-task",
  "agent-save-chat",
  "agent-save-task",
  "agent-seen-light",
  "agent-seen-chat",
  "agent-seen-task",
  "exp-b-on",
  "exp-b-off",
  "exp-b-hold",
  "exp-c-on",
  "exp-c-off",
  "exp-a-lights",
  "exp-a-chat-lights",
  "exp-a-task",
  "exp-b-none",
  "exp-b-min",
  "exp-b-current",
  "exp-b-save-none",
  "exp-b-save-min",
  "exp-b-save-current",
  "exp-c-save",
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

// Background-agent kinds whose lifecycle is tracked against
// a reboot (see the header note): a real-light job, a chat
// reply the background agent produced, and a running-work
// check. Fixed labels only — nothing about the run's
// content is ever recorded.
export type ReloadDiagAgentKind = "light" | "chat" | "task";

const AGENT_KINDS: readonly ReloadDiagAgentKind[] = [
  "light",
  "chat",
  "task",
];

// The latest run of one agent kind: when it started (server
// stamp where one exists), when its result was saved on the
// server (learned after the fact from the result snapshot),
// when this client first saw the completed result, and the
// last bridge-inv arrival that named this kind's query
// domain while the run was still unseen (bridgeAll for a
// bridge-inv-all). Kept in sessionStorage so the ordering
// survives the reboot it is meant to explain.
export interface ReloadDiagAgentRecord {
  kind: ReloadDiagAgentKind;
  startAt: number | null;
  saveAt: number | null;
  seenAt: number | null;
  bridgeAt: number | null;
  bridgeHeads: readonly ReloadDiagBridgeInvHead[] | null;
  bridgeAll: boolean;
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
  // performance governor (perfGovernor.ts): fixed reason code
  // only, tiers, target fps, frame-interval summary, room init
  // duration, and navigation-start → first rendered frame.
  // Null until the room reports; never a raw renderer string.
  perfReason: string | null;
  perfInitialTier: number | null;
  perfTargetFps: number | null;
  // lightweight tier (perfGovernor tier 4) currently active:
  // pixel ratio 0.5, no shadows/antialias/fur, decor frozen,
  // idle ~5fps. Derived from the quality tier the room reports.
  perfLightweight: boolean;
  perfFrameAvgMs: number | null;
  perfFrameP95Ms: number | null;
  perfInitMs: number | null;
  perfFirstFrameMs: number | null;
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
  // latest background-agent run per kind, plus the latest
  // bridge-inv arrival overall (kept even when no run record
  // existed to attach it to, so a run backfilled after a
  // reboot can still adopt the arrival that preceded it)
  agents: Record<ReloadDiagAgentKind, ReloadDiagAgentRecord | null>;
  lastBridgeAt: number | null;
  lastBridgeHeads: readonly ReloadDiagBridgeInvHead[] | null;
  lastBridgeAll: boolean;
  // isolation experiments B/C (default off, sessionStorage
  // across a reboot; see the header note)
  expB: boolean;
  expC: boolean;
}

const BOOT_COUNT_KEY = "home-boot-count";
const BOOT_AT_KEY = "home-boot-at";
const OP_KEY = "home-reload-diag-op";
const JOURNAL_KEY = "home-reload-diag-journal";
const ALIVE_KEY = "home-reload-diag-alive";
const HEAP_KEY = "home-reload-diag-heap";
const AGENT_KEY = "home-reload-diag-agent";
const EXP_B_KEY = "home-reload-diag-exp-b";
const EXP_C_KEY = "home-reload-diag-exp-c";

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

// Persisted background-agent records: per kind, stamps and
// the allow-listed bridge-inv head set only (kind is the
// fixed key, re-validated against AGENT_KINDS on restore;
// heads re-sanitized like the journal's). No run token, no
// request id, no content — the minimum that lets the
// completion-vs-boot ordering be read after a reboot.
interface PersistedAgents {
  agents: Partial<
    Record<
      ReloadDiagAgentKind,
      {
        startAt: number | null;
        saveAt: number | null;
        seenAt: number | null;
        bridgeAt: number | null;
        bridgeHeads: ReloadDiagBridgeInvHead[] | null;
        bridgeAll: boolean;
      }
    >
  >;
  lastBridgeAt: number | null;
  lastBridgeHeads: ReloadDiagBridgeInvHead[] | null;
  lastBridgeAll: boolean;
}

function readPersistedAgents(): {
  agents: Record<ReloadDiagAgentKind, ReloadDiagAgentRecord | null>;
  lastBridgeAt: number | null;
  lastBridgeHeads: readonly ReloadDiagBridgeInvHead[] | null;
  lastBridgeAll: boolean;
} {
  const empty = {
    agents: { light: null, chat: null, task: null } as Record<
      ReloadDiagAgentKind,
      ReloadDiagAgentRecord | null
    >,
    lastBridgeAt: null,
    lastBridgeHeads: null,
    lastBridgeAll: false,
  };
  try {
    const raw = sessionStorage.getItem(AGENT_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<PersistedAgents>;
    const agents = { ...empty.agents };
    for (const kind of AGENT_KINDS) {
      const rec = parsed.agents?.[kind];
      if (!rec || typeof rec !== "object") continue;
      const record: ReloadDiagAgentRecord = {
        kind,
        startAt: stampOrNull(rec.startAt),
        saveAt: stampOrNull(rec.saveAt),
        seenAt: stampOrNull(rec.seenAt),
        bridgeAt: stampOrNull(rec.bridgeAt),
        bridgeHeads: Array.isArray(rec.bridgeHeads)
          ? sanitizeBridgeInvHeads(rec.bridgeHeads)
          : null,
        bridgeAll: rec.bridgeAll === true,
      };
      if (
        record.startAt === null &&
        record.saveAt === null &&
        record.seenAt === null &&
        record.bridgeAt === null
      )
        continue;
      agents[kind] = record;
    }
    return {
      agents,
      lastBridgeAt: stampOrNull(parsed.lastBridgeAt),
      lastBridgeHeads: Array.isArray(parsed.lastBridgeHeads)
        ? sanitizeBridgeInvHeads(parsed.lastBridgeHeads)
        : null,
      lastBridgeAll: parsed.lastBridgeAll === true,
    };
  } catch {
    return empty;
  }
}

function persistAgents(): void {
  try {
    const agents: PersistedAgents["agents"] = {};
    for (const kind of AGENT_KINDS) {
      const rec = reloadDiag.agents[kind];
      if (!rec) continue;
      agents[kind] = {
        startAt: rec.startAt,
        saveAt: rec.saveAt,
        seenAt: rec.seenAt,
        bridgeAt: rec.bridgeAt,
        bridgeHeads: rec.bridgeHeads ? [...rec.bridgeHeads] : null,
        bridgeAll: rec.bridgeAll,
      };
    }
    const persisted: PersistedAgents = {
      agents,
      lastBridgeAt: reloadDiag.lastBridgeAt,
      lastBridgeHeads: reloadDiag.lastBridgeHeads
        ? [...reloadDiag.lastBridgeHeads]
        : null,
      lastBridgeAll: reloadDiag.lastBridgeAll,
    };
    sessionStorage.setItem(AGENT_KEY, JSON.stringify(persisted));
  } catch {
    // storage is optional; the in-memory records still report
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
const restoredAgents = readPersistedAgents();
const readExperiment = (key: string): boolean => {
  try {
    return sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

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
  perfReason: null,
  perfInitialTier: null,
  perfTargetFps: null,
  perfLightweight: false,
  perfFrameAvgMs: null,
  perfFrameP95Ms: null,
  perfInitMs: null,
  perfFirstFrameMs: null,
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
  agents: restoredAgents.agents,
  lastBridgeAt: restoredAgents.lastBridgeAt,
  lastBridgeHeads: restoredAgents.lastBridgeHeads,
  lastBridgeAll: restoredAgents.lastBridgeAll,
  expB: readExperiment(EXP_B_KEY),
  expC: readExperiment(EXP_C_KEY),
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
  // Host bridge notifications, observed passively. Normal
  // paths send no server invalidation any more, so this
  // listener now mostly proves a negative — bridge-inv
  // should not arrive outside the manual experiments — and
  // if one does arrive, it can be timed against the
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
          noteBridgeArrival(null, true);
        } else {
          diagNoteEvent("bridge-inv", undefined, { bridgeHeads });
          noteBridgeArrival(bridgeHeads, false);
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
 * invalidation (foreground paths and the manual experiments;
 * write-backs send none) is journalled on arrival as
 * bridge-inv:<heads> / bridge-inv-all (see the bridge
 * listener), so the pair bridge-inv:<heads> → fetch-* times
 * the notification against the refetch it caused, while a
 * fetch-talk / fetch-history / fetch-job with no bridge-inv
 * before it is the waiting-only long poll doing its job;
 * consecutive fetches of one query coalesce in the journal,
 * so repeated long-poll re-issues cost one ring slot.
 */
export function diagNoteFetch(name: ReloadDiagFetchName): void {
  reloadDiag.fetches[name] += 1;
  diagNoteEvent(`fetch-${name}` as ReloadDiagEventCode);
}

/**
 * A client-side targeted local refresh (invalidateQueries or
 * refetchQueries on exactly one query), by domain only
 * (config / job / task / room / history / talk; the request
 * id inside a talkReply key is never recorded). Foreground
 * mutations invalidate locally where the server sends no
 * event for that key, and write-back completions refetch
 * locally when the long poll observes them; either way the
 * journal separates them from bridge-inv: inv-* → fetch-*
 * with no bridge-inv before it is the local update working
 * as designed. The inv-* spelling is historical and kept so
 * old and new journals read alike. Journalled before the
 * refresh it triggers.
 */
export function diagNoteLocalRefetch(
  name: "config" | "job" | "task" | "room" | "history" | "talk",
): void {
  diagNoteEvent(`inv-${name}` as ReloadDiagEventCode);
}

// ---- background-agent lifecycle (experiment A) ----
//
// One latest-run record per kind in the mutable sink,
// persisted to sessionStorage on every stamp so the
// ordering survives the reboot it explains. `runToken`
// (a light/talk request id) is held in memory only to tell
// sightings of one run from the next run; it is never
// shown or persisted, exactly like jobRequestId above.
const agentRunTokens: Record<ReloadDiagAgentKind, number | null> = {
  light: null,
  chat: null,
  task: null,
};

// Query domains whose invalidation can carry each kind's
// result (the bridge-inv heads; bridge-inv-all matches all).
const AGENT_BRIDGE_HEADS: Record<
  ReloadDiagAgentKind,
  readonly ReloadDiagBridgeInvHead[]
> = {
  light: ["lights"],
  chat: ["talkReply", "chatHistory"],
  task: ["taskStatus"],
};

function bridgeMatchesKind(
  kind: ReloadDiagAgentKind,
  heads: readonly ReloadDiagBridgeInvHead[] | null,
  all: boolean,
): boolean {
  if (all) return true;
  if (!heads) return false;
  return AGENT_BRIDGE_HEADS[kind].some((head) => heads.includes(head));
}

function ensureAgentRecord(
  kind: ReloadDiagAgentKind,
): ReloadDiagAgentRecord {
  let rec = reloadDiag.agents[kind];
  if (!rec) {
    rec = {
      kind,
      startAt: null,
      saveAt: null,
      seenAt: null,
      bridgeAt: null,
      bridgeHeads: null,
      bridgeAll: false,
    };
    reloadDiag.agents[kind] = rec;
  }
  return rec;
}

function resetAgentRecord(
  kind: ReloadDiagAgentKind,
): ReloadDiagAgentRecord {
  reloadDiag.agents[kind] = null;
  return ensureAgentRecord(kind);
}

// A run backfilled after a reboot (its start was never seen
// on the previous page) can still adopt the last bridge-inv
// arrival overall, when that arrival names this kind's
// domain and sits inside the run (at/after the save, within
// clock slack, or at/after the start) and no later than the
// first sighting. Anything else stays unattached rather
// than posing as this run's notification.
function adoptLastBridge(rec: ReloadDiagAgentRecord): void {
  if (rec.bridgeAt !== null || reloadDiag.lastBridgeAt === null) return;
  const at = reloadDiag.lastBridgeAt;
  if (
    !bridgeMatchesKind(
      rec.kind,
      reloadDiag.lastBridgeHeads,
      reloadDiag.lastBridgeAll,
    )
  )
    return;
  const floor =
    rec.saveAt !== null
      ? rec.saveAt - 2000
      : rec.startAt !== null
        ? rec.startAt
        : null;
  if (floor === null || at < floor) return;
  if (rec.seenAt !== null && at > rec.seenAt) return;
  rec.bridgeAt = at;
  rec.bridgeHeads = reloadDiag.lastBridgeHeads;
  rec.bridgeAll = reloadDiag.lastBridgeAll;
}

/**
 * A bridge-inv / bridge-inv-all arrival (from the passive
 * bridge listener, after the journal entry): remember it
 * overall, attach it to each matching kind's run while that
 * run is still unseen (the last such arrival before the
 * sighting is the one the ordering reads — an approval
 * report's invalidation is overwritten by the completion's),
 * and stamp the domain arrival experiment B's gate reads.
 * Heads are already allow-listed by the listener.
 */
const bridgeDomainAt = new Map<ReloadDiagBridgeInvHead, number>();
let bridgeAllAt: number | null = null;

function noteBridgeArrival(
  heads: readonly ReloadDiagBridgeInvHead[] | null,
  all: boolean,
): void {
  const now = Date.now();
  reloadDiag.lastBridgeAt = now;
  reloadDiag.lastBridgeHeads = heads;
  reloadDiag.lastBridgeAll = all;
  if (all) {
    bridgeAllAt = now;
  } else if (heads) {
    for (const head of heads) bridgeDomainAt.set(head, now);
  }
  for (const kind of AGENT_KINDS) {
    const rec = reloadDiag.agents[kind];
    if (!rec || rec.seenAt !== null) continue;
    if (!bridgeMatchesKind(kind, heads, all)) continue;
    rec.bridgeAt = now;
    rec.bridgeHeads = heads;
    rec.bridgeAll = all;
  }
  persistAgents();
}

/**
 * A background-agent run started. `atMs` is the server start
 * stamp where one exists (light job start, talk spawnedAt),
 * the client request time for a running-work check, or null
 * when the run was first seen already running (a check
 * observed after a reboot — the record exists so its save /
 * sighting / bridge arrival still land, but no start time
 * is invented and nothing is journalled). A light job's
 * start is journalled as the existing light-job entry by
 * diagNoteLightJobStart, never twice.
 */
export function diagNoteAgentStart(
  kind: ReloadDiagAgentKind,
  atMs: number | null,
  runToken?: number,
): void {
  let rec = ensureAgentRecord(kind);
  if (runToken !== undefined) {
    if (
      agentRunTokens[kind] !== null &&
      agentRunTokens[kind] !== runToken
    ) {
      rec = resetAgentRecord(kind);
    }
    agentRunTokens[kind] = runToken;
  }
  if (atMs === null || !Number.isFinite(atMs) || atMs <= 0) {
    persistAgents();
    return;
  }
  const finishedAt = rec.seenAt ?? rec.saveAt;
  if (finishedAt !== null && atMs > finishedAt) {
    // a later run whose start this page did see, after a
    // finished record (no token to tell them apart)
    rec = resetAgentRecord(kind);
  } else if (
    rec.startAt !== null &&
    runToken === undefined &&
    rec.seenAt === null &&
    rec.saveAt === null &&
    atMs - rec.startAt > SAME_JOB_MS
  ) {
    // an unfinished record and a much later start with no
    // token: a superseding run, not a re-sighting
    rec = resetAgentRecord(kind);
  }
  if (rec.startAt === null) {
    rec.startAt = atMs;
    if (kind === "chat") diagNoteEvent("agent-start-chat", atMs);
    if (kind === "task") diagNoteEvent("agent-start-task", atMs);
  } else if (rec.startAt !== atMs && rec.saveAt === null) {
    // same run, better stamp (a client-seeded light job
    // start refined by the server stamp): refine silently,
    // the journal already holds the start entry
    rec.startAt = atMs;
  }
  persistAgents();
}

/**
 * The run's result was saved on the server (stamp learned
 * from the result snapshot). A light job's save is
 * journalled as the existing light-finish entry, never
 * twice; chat/task saves journal as agent-save-* at the
 * server stamp, so the sequence stays chronological even
 * when this page only learned of it after a reboot.
 */
export function diagNoteAgentSave(
  kind: ReloadDiagAgentKind,
  atMs: number,
): void {
  if (!Number.isFinite(atMs) || atMs <= 0) return;
  let rec = ensureAgentRecord(kind);
  if (rec.saveAt === atMs) return;
  if (rec.seenAt !== null && atMs > rec.seenAt) {
    rec = resetAgentRecord(kind);
  } else if (rec.saveAt !== null) {
    return; // same run's save already recorded
  }
  rec.saveAt = atMs;
  adoptLastBridge(rec);
  if (kind === "chat") diagNoteEvent("agent-save-chat", atMs);
  if (kind === "task") diagNoteEvent("agent-save-task", atMs);
  persistAgents();
}

/**
 * This client first saw the run's completed result (the
 * watcher sighting — also when it starts reflecting on
 * screen). First sighting only; repeats change nothing.
 */
export function diagNoteAgentSeen(
  kind: ReloadDiagAgentKind,
  atMs: number = Date.now(),
): void {
  const rec = ensureAgentRecord(kind);
  if (rec.seenAt !== null) return;
  rec.seenAt = atMs;
  adoptLastBridge(rec);
  diagNoteEvent(`agent-seen-${kind}` as ReloadDiagEventCode, atMs);
  persistAgents();
}

/**
 * One talkReply snapshot, reduced to the agent lifecycle:
 * only the background-agent route counts (inference and the
 * chat-light routes spawn no chat agent; the fast/choice
 * real-light job is the light kind). The reply save is the
 * save stamp; the watcher sighting of the done snapshot is
 * the seen stamp, even while the text still sits behind
 * "…" waiting for playback — what is timed is the result
 * reaching this client, not the reveal.
 */
export function diagNoteTalkAgentSnapshot(args: {
  requestId: number;
  state: string;
  route: string | null;
  spawnedAtIso: string | null;
  replySavedAtIso: string | null;
}): void {
  const spawnedAt = parseStamp(args.spawnedAtIso);
  if (args.route !== "agent" && spawnedAt === null) return;
  diagNoteAgentStart("chat", spawnedAt, args.requestId);
  if (args.state !== "done") return;
  const savedAt = parseStamp(args.replySavedAtIso);
  if (savedAt !== null) diagNoteAgentSave("chat", savedAt);
  diagNoteAgentSeen("chat");
}

/**
 * One running-work snapshot: a check observed running keeps
 * a record open (start unknown unless the request itself
 * noted it); the idle snapshot that follows it — on this
 * page, or the first one after a reboot during the check —
 * is the save (server updatedAt) and the sighting. An idle
 * snapshot with no open record is the ordinary card state
 * and records nothing.
 */
export function diagNoteTaskAgentSnapshot(args: {
  state: string;
  updatedAtIso: string | null;
}): void {
  if (args.state === "checking") {
    const rec = reloadDiag.agents.task;
    if (rec && rec.seenAt !== null) resetAgentRecord("task");
    else ensureAgentRecord("task");
    persistAgents();
    return;
  }
  const rec = reloadDiag.agents.task;
  if (!rec || rec.seenAt !== null) return;
  const savedAt = parseStamp(args.updatedAtIso);
  if (savedAt === null) return;
  if (rec.startAt !== null && savedAt < rec.startAt - 60_000) return;
  diagNoteAgentSave("task", savedAt);
  diagNoteAgentSeen("task");
}

// ---- isolation experiments B/C (default off) ----

export function diagExperimentOn(which: "b" | "c"): boolean {
  return which === "b" ? reloadDiag.expB : reloadDiag.expC;
}

/**
 * Flip experiment B or C from the measurement window:
 * persisted in sessionStorage (the condition survives the
 * reboot it may explain) and journalled, so the sequence
 * shows which condition each reboot happened under.
 */
export function diagSetExperiment(which: "b" | "c", on: boolean): void {
  if (which === "b") reloadDiag.expB = on;
  else reloadDiag.expC = on;
  try {
    sessionStorage.setItem(
      which === "b" ? EXP_B_KEY : EXP_C_KEY,
      on ? "1" : "0",
    );
  } catch {
    // storage is optional; the in-memory state still applies
  }
  diagNoteEvent(
    which === "b"
      ? on
        ? "exp-b-on"
        : "exp-b-off"
      : on
        ? "exp-c-on"
        : "exp-c-off",
  );
}

// Which bridge-inv head carries each fetch's domain.
const FETCH_BRIDGE_HEAD: Record<
  ReloadDiagFetchName,
  ReloadDiagBridgeInvHead
> = {
  config: "lights",
  room: "lights",
  job: "lights",
  history: "chatHistory",
  task: "taskStatus",
  talk: "talkReply",
};

const EXP_B_HOLD_MS = 2000;
const EXP_B_RECENT_MS = 600;

/**
 * Experiment B's queryFn gate (see the header note). Off:
 * returns at once and the fetch behaves exactly as before.
 * On but no bridge notification has arrived recently (the
 * normal state while a write-back long poll waits): also a
 * no-op beyond the brief yield below, so long polls are
 * never held by it. On with a notification (a foreground
 * invalidation or the manual experiments): yields briefly
 * so the passive bridge listener (the
 * SDK's listener was registered first, so a fetch it
 * triggers can start before the arrival is recorded here)
 * has stamped any notification that caused this fetch, then
 * holds a fetch that follows a notification for its domain
 * until arrival + 2s. The deadline never extends, turning
 * B off releases the fetch, and no invalidation is ever
 * swallowed — the SDK listener and React Query state are
 * untouched; only this fetch's start waits, bounded.
 */
export async function diagExperimentBGate(
  name: ReloadDiagFetchName,
): Promise<void> {
  if (!reloadDiag.expB) return;
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (!reloadDiag.expB) return;
  const head = FETCH_BRIDGE_HEAD[name];
  const bridgeAt = Math.max(
    bridgeDomainAt.get(head) ?? 0,
    bridgeAllAt ?? 0,
  );
  if (bridgeAt === 0) return;
  const now = Date.now();
  if (now - bridgeAt > EXP_B_RECENT_MS) return;
  const deadline = bridgeAt + EXP_B_HOLD_MS;
  if (now >= deadline) return;
  diagNoteEvent("exp-b-hold");
  while (reloadDiag.expB && Date.now() < deadline) {
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(100, deadline - Date.now())),
    );
  }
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
  // background-agent lifecycle: this job is the light kind;
  // its start journals as light-job below, never twice
  diagNoteAgentStart(
    "light",
    serverAt ??
      (reloadDiag.jobRequestId === requestId
        ? reloadDiag.jobStartAt
        : null),
    requestId,
  );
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
  // the light kind's result save (journals as light-finish
  // above); the sighting is noted by the watcher transition
  diagNoteAgentSave("light", reloadDiag.finishAt);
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
    // background-agent lifecycle for this job (start/save
    // journal as light-job / light-finish, never twice); a
    // finish filled in here is first seen by this client
    // now, which is exactly the sighting stamp
    diagNoteAgentStart("light", jobStartAt, args.requestId);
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
      diagNoteAgentSave("light", finishAt);
      diagNoteAgentSeen("light");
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
  diagNoteAgentStart("light", jobStartAt, args.requestId);
  if (finishAt !== null) {
    diagNoteAgentSave("light", finishAt);
    diagNoteAgentSeen("light");
  }
}

/** WebGL quality tier (initial tier included; changes stamped). */
export function diagNoteQuality(tier: number): void {
  // lightweight state follows every report, even a repeat tier
  // after a room recreate in the same page
  reloadDiag.perfLightweight = tier >= 4;
  if (reloadDiag.qualityTier === tier) return;
  const initial = reloadDiag.qualityTier === null;
  reloadDiag.qualityTier = tier;
  if (!initial) reloadDiag.qualityChangedAt = Date.now();
}

/**
 * Performance-governor initial classification (perfGovernor.ts).
 * `reason` is a fixed code from the governor's allow-list; the
 * caller never passes a raw renderer string. Re-initialisation
 * (destroy + recreate in the same page) replaces the record, but
 * the first-frame stamp below is kept from the first room.
 */
const PERF_REASON_CODES = new Set([
  "normal",
  "software-gl",
  "low-memory",
  "low-cpu",
  "low-memory-cpu",
  "slow-frames",
]);

export function diagNotePerfInit(args: {
  reason: string;
  initialTier: number;
  targetFps: number;
  initMs: number;
}): void {
  reloadDiag.perfReason = PERF_REASON_CODES.has(args.reason)
    ? args.reason
    : "normal";
  reloadDiag.perfInitialTier = args.initialTier;
  reloadDiag.perfTargetFps = args.targetFps;
  reloadDiag.perfInitMs = Math.round(args.initMs);
}

/** A measured step-down: reason becomes slow-frames, fps follows. */
export function diagNotePerfStep(targetFps: number): void {
  reloadDiag.perfReason = "slow-frames";
  reloadDiag.perfTargetFps = targetFps;
}

/** Frame-interval summary, written by the room at most 1/second. */
export function diagNotePerfFrame(args: {
  avgMs: number;
  p95Ms: number;
  targetFps: number;
}): void {
  reloadDiag.perfFrameAvgMs = Math.round(args.avgMs);
  reloadDiag.perfFrameP95Ms = Math.round(args.p95Ms);
  reloadDiag.perfTargetFps = args.targetFps;
}

/** Navigation start → first rendered room frame; first room only. */
export function diagNotePerfFirstFrame(msSinceNavStart: number): void {
  if (reloadDiag.perfFirstFrameMs !== null) return;
  reloadDiag.perfFirstFrameMs = Math.round(msSinceNavStart);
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

// How near a completion must be to this boot to count as
// "recent" for the ordering below. The measured reboots
// landed ~1.6s after a finish; two minutes is generous
// headroom for a delayed host reaction while still
// separating an unrelated completion minutes earlier
// (which reads as no-recent, with its stamps still shown).
const AGENT_RECENT_MS = 120_000;

export type ReloadDiagAgentRelation =
  | "before-seen"
  | "save-before-seen"
  | "after-seen"
  | "bridge-only"
  | "no-recent";

/**
 * Place this boot against the latest background-agent
 * completion (see the header note for how each ordering
 * reads): (a) before-seen / save-before-seen — the result
 * was saved (and, for before-seen, its invalidation
 * arrived) before the boot but first seen after it;
 * (b) after-seen — seen/reflected before the boot;
 * bridge-only — an invalidation arrived near the boot with
 * no confirmed result save (may be an approval report);
 * (c) no-recent — no completion near the boot. The record
 * returned is the one the verdict is about (the latest
 * overall when nothing is recent, so its stamps and boot
 * offsets still show).
 */
export function classifyAgentBootRelation(
  agents: Record<ReloadDiagAgentKind, ReloadDiagAgentRecord | null>,
  bootAt: number,
): {
  relation: ReloadDiagAgentRelation;
  record: ReloadDiagAgentRecord | null;
} {
  const recentFloor = bootAt - AGENT_RECENT_MS;
  let best: ReloadDiagAgentRecord | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  let latest: ReloadDiagAgentRecord | null = null;
  let latestAt = Number.NEGATIVE_INFINITY;
  for (const kind of AGENT_KINDS) {
    const rec = agents[kind];
    if (!rec) continue;
    const stamps = [rec.startAt, rec.saveAt, rec.seenAt, rec.bridgeAt]
      .filter((v): v is number => v !== null);
    if (stamps.length > 0 && Math.max(...stamps) > latestAt) {
      latestAt = Math.max(...stamps);
      latest = rec;
    }
    const preRecent = [rec.saveAt, rec.seenAt, rec.bridgeAt].filter(
      (v): v is number => v !== null && v <= bootAt && v >= recentFloor,
    );
    if (preRecent.length === 0) continue;
    // latest pre-boot stamp wins; a confirmed save/sighting
    // breaks a tie against a bare bridge arrival
    const score =
      Math.max(...preRecent) +
      (rec.saveAt !== null || rec.seenAt !== null ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = rec;
    }
  }
  if (!best) return { relation: "no-recent", record: latest };
  const seenPre =
    best.seenAt !== null &&
    best.seenAt <= bootAt &&
    best.seenAt >= recentFloor;
  if (seenPre) return { relation: "after-seen", record: best };
  const savePre =
    best.saveAt !== null &&
    best.saveAt <= bootAt &&
    best.saveAt >= recentFloor;
  if (savePre) {
    const bridgePre =
      best.bridgeAt !== null &&
      best.bridgeAt <= bootAt &&
      best.saveAt !== null &&
      best.bridgeAt >= best.saveAt - 2000;
    return {
      relation: bridgePre ? "before-seen" : "save-before-seen",
      record: best,
    };
  }
  return { relation: "bridge-only", record: best };
}

function formatAgentRelation(s: ReloadDiagState): string {
  const { relation, record } = classifyAgentBootRelation(
    s.agents,
    s.bootAt,
  );
  const exp = `expB=${s.expB ? "on" : "off"} expC=${s.expC ? "on" : "off"}`;
  const stamp = (label: string, at: number | null): string => {
    if (at === null) return `${label} -`;
    const delta = (at - s.bootAt) / 1000;
    const sign = delta > 0 ? "+" : delta < 0 ? "-" : "";
    return `${label} ${clock(at)} (${sign}${Math.abs(delta).toFixed(1)}s)`;
  };
  const bridgeAt = record?.bridgeAt ?? s.lastBridgeAt;
  const bridgeHeads = record?.bridgeAt
    ? record.bridgeHeads
    : s.lastBridgeHeads;
  const bridgeAll = record?.bridgeAt
    ? record.bridgeAll
    : s.lastBridgeAll;
  const bridgeLabel = bridgeAll
    ? "bridge-inv-all"
    : bridgeHeads?.length
      ? `bridge-inv:${bridgeHeads.join("+")}`
      : UI.reloadDiagAgentBridge;
  if (!record) {
    return `${UI.reloadDiagAgentRelation}: ${UI.reloadDiagAgentNoRecent} (${stamp(bridgeLabel, bridgeAt)}) ${exp}`;
  }
  const kindLabel =
    record.kind === "light"
      ? UI.reloadDiagAgentKindLight
      : record.kind === "chat"
        ? UI.reloadDiagAgentKindChat
        : UI.reloadDiagAgentKindTask;
  const relationLabel =
    relation === "before-seen"
      ? UI.reloadDiagAgentBeforeSeen
      : relation === "save-before-seen"
        ? UI.reloadDiagAgentSaveBeforeSeen
        : relation === "after-seen"
          ? UI.reloadDiagAgentAfterSeen
          : relation === "bridge-only"
            ? UI.reloadDiagAgentBridgeOnly
            : UI.reloadDiagAgentNoRecent;
  const parts = [
    stamp(UI.reloadDiagAgentStart, record.startAt),
    stamp(UI.reloadDiagAgentSave, record.saveAt),
    stamp(bridgeLabel, bridgeAt),
    stamp(UI.reloadDiagAgentSeen, record.seenAt),
  ];
  return `${UI.reloadDiagAgentRelation}: ${kindLabel} ${relationLabel} (${parts.join(" / ")}) ${exp}`;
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

// Performance governor line: fixed reason code, initial → current
// tier, target fps, frame avg/p95, init and first-frame times.
// Longtask/heap are on the boot-detail line and context loss on
// the quality line, so this line stays the governor's own record.
function formatPerf(s: ReloadDiagState): string {
  const ms = (v: number | null) => (v === null ? "-" : `${v}ms`);
  const frame =
    s.perfFrameAvgMs === null
      ? "-"
      : `avg=${s.perfFrameAvgMs}ms p95=${s.perfFrameP95Ms ?? "-"}ms`;
  return `${UI.reloadDiagPerf}: ${UI.reloadDiagPerfReason}=${s.perfReason ?? "-"} ${UI.reloadDiagPerfInitTier}=${s.perfInitialTier ?? "-"}->${s.qualityTier ?? "-"} ${UI.reloadDiagPerfLight}=${s.perfLightweight ? "on" : "off"} ${UI.reloadDiagPerfTargetFps}=${s.perfTargetFps ?? "-"} ${UI.reloadDiagPerfFrame} ${frame} ${UI.reloadDiagPerfInit}=${ms(s.perfInitMs)} ${UI.reloadDiagPerfFirstFrame}=${ms(s.perfFirstFrameMs)}`;
}

export function formatReloadDiag(s: ReloadDiagState = reloadDiag): string {
  const f = s.fetches;
  const r = s.renders;
  return [
    `${UI.reloadDiagTitle}: ${UI.reloadDiagBoot}#${s.bootCount} ${clock(s.bootAt)} nav=${s.navType} ${verdict(s)} ${UI.reloadDiagPrevBoot} ${clock(s.prevBootAt)} restore=${s.restores}${s.lastRestoreAt ? ` ${clock(s.lastRestoreAt)}` : ""}`,
    formatBootDetail(s),
    `${s.opLabel}: ${UI.reloadDiagOpStart} ${clock(s.opStartAt)} / ${UI.reloadDiagJobStart} ${clock(s.jobStartAt)} / ${UI.reloadDiagApproval} ${clock(s.approvalAt)} / ${UI.reloadDiagFinish} ${clock(s.finishAt)}${s.finishOk === null ? "" : s.finishOk ? " ok" : " ng"}${s.opRestored ? ` (${UI.reloadDiagRestored})` : ""}`,
    bootRelation(s),
    formatAgentRelation(s),
    formatJournal(s),
    formatLastAlive(s),
    `${UI.reloadDiagRefetch}: config=${f.config} room=${f.room} job=${f.job} history=${f.history} task=${f.task} talk=${f.talk}`,
    `${UI.reloadDiagRenders}: app=${r.app} diagText=${s.diagTextUpdates} hero=${r.hero} clock=${r.heroClock} bubble=${r.heroBubble} hint=${r.heroHint} side=${r.sideButtons} task=${r.taskCard} hist=${r.historyWindow} appr=${r.approvalWindow} choice=${r.choiceWindow} jobW=${r.jobWatcher} talkW=${r.talkWatcher} light=${r.lightWindow} hdr=${r.lightHeader} all=${r.lightAll} lamp=${r.lightLamp} link=${r.lightLinkRow} real=${r.lightRealLink} sync=${r.lightSync} note=${r.lightNote} diagWin=${r.diagWindow}`,
    `${UI.reloadDiagQuality}=${s.qualityTier ?? "-"} ${UI.reloadDiagQualityChanged} ${clock(s.qualityChangedAt)} / ${UI.reloadDiagContextLost}=${s.contextLostCount} ${clock(s.contextLostAt)}`,
    formatPerf(s),
  ].join("\n");
}
