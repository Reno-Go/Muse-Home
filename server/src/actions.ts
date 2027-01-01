// Full-screen 3D room + talk input. The room, weather, and
// clock are client-side. Server actions:
//  - talkToCharacter: plain chat is answered directly by
//    inference (ctx.inference.complete) inside the action.
//    Voice-on replies are generated first, at reply-save time,
//    by the privileged TTS call (ctx.executePrivileged,
//    server/src/privileged.ts): its main leg is HTTP over a
//    Unix socket to a resident daemon the user runs on the VM,
//    so the socket request itself is the daemon's instant
//    detection — it accepts (claim), generates the whole
//    reply in one call, and returns the audio on the same
//    socket (complete), with no agent spawn and no polling
//    hook in between. That ordering is deliberate: measured,
//    the agent round trip (a polling hook waking an agent,
//    claim -> generate -> complete callbacks) was the main
//    wait, while one warm daemon generation is about a
//    second. Only when the privileged TTS fails or is
//    unreachable does the reply fall back to the older
//    authenticated voice-request queue (when
//    VOICE_WORKER_TOKEN_SHA256 is configured in the
//    gitignored real config): the same save enqueues the
//    request, and a VM-side supervisor can later wake an
//    agent to claimVoiceRequest -> generate ->
//    completeVoiceRequest / failVoiceRequest as insurance.
//    Scripts have no official route to call space actions
//    directly, so this queue stays authenticated (SHA-256
//    token hash in real config only, constant-time compare,
//    per-claim id) — an unauthenticated claim endpoint would
//    hand reply text to, and accept audio from, anyone who
//    can call the action, so there is deliberately no
//    unauthenticated route. With no worker hash configured
//    the worker actions all refuse, and a privileged-TTS
//    failure falls back to the device voice. Why
//    inference-direct: the measured bottleneck was the
//    background-agent round trip (spawn + judgement + tool
//    calls + callbacks, tens of seconds), while one warm TTS
//    generation measured ~1.8s, so
//    tool-free chat skips the agent entirely. Chat light
//    on/off requests split into two deterministic routes
//    before that judgement (see parseChatLightRequest): a
//    uniquely named target runs the fast route (room flip +
//    the light button's minimal steps job + short reply, no
//    inference or agent conversation), and an ambiguous
//    target waits in the DB for the user's pick in a choice
//    window instead of anyone guessing which real light to
//    switch. Switching a circuit (or all) on or off from
//    the light button / room lamp tap with the voice on
//    speaks the same deterministic fixed line (real-link
//    wording split by the job's realStatus) through the
//    same voice pipeline, as a history-less talk row
//    (route "button-light-on" / "button-light-off",
//    reply_text instead of chat messages — see
//    schema.ts); any toggle with the voice off stays
//    exactly as before.
//    Only the remaining tool requests — other
//    HomeKit operation, memory, web, connected services,
//    device commands — go to the owner's background agent
//    (ctx.agent.spawnTask). The routing
//    judgement is one structured inference call, deliberately
//    conservative (ambiguous = agent), backed by a keyword guard
//    for plain operation requests; if inference fails or cannot
//    judge, the request falls to the agent route, and if that
//    cannot start either, the request is marked failed (the
//    client words an honest failure line) — a reply is never
//    saved twice and never claims an operation happened when it
//    did not. Owner only throughout: non-owners (including
//    shared copies) cannot start inference, the agent, or the
//    privileged TTS. Before an operation that may raise a
//    permission card in the main chat, the agent reports it via
//    reportTalkAwaitingApproval *before* the operation (while
//    the card waits the agent is blocked inside it and cannot
//    report) and clears the report as soon as the operation
//    returns, so the guidance never lingers in the
//    already-approved state. The room shows its "check the
//    main chat" window only once the report (timestamped on
//    the server, awaitingApprovalAt) is older than its grace
//    period by the server clock — 5 seconds for a talk
//    operation in general, 15 seconds for a manual light job
//    and for a HomeKit light operation inside a talk
//    (reported with lightOperation=true; measured rationale
//    at LIGHT_APPROVAL_GRACE_MS in client/src/App.tsx); the
//    background automatic sync never shows the window at
//    all, since a check the user did not start must not pop
//    a modal over the room on launch — so an operation that
//    needed no approval, or was approved and ran, and
//    cleared within the grace period never shows it;
//    reopening the page measures from the stored report
//    time, never restarting the grace. No hook or SDK API
//    reports the card's approval to the space (see README),
//    so report-before + clear-after + grace is the closest
//    approximation. With no
//    usable TTS (privileged TTS failed and the insurance
//    queue absent/failed/timed out) the reply is saved alone
//    and the client falls back to the device voice; voice
//    off warms up, enqueues, and generates nothing, and
//    fixed lines stay silent as before. The VM-side voice
//    cache has two classes, decided here from the reply's
//    route (never from text matching): the deterministic
//    chat-light fast/choice replies and the button-light
//    on/off lines (the same finite set of fixed
//    phrases) are "pinned" — cached without limit, never
//    evicted — and ordinary inference/agent replies are
//    "transient" — bounded to the newest 200 by default in
//    the wrapper, so ordinary traffic can never push a fixed
//    phrase out. The class travels with the privileged TTS
//    call and the insurance claim, and the reported
//    hit/miss/bypass is stored per reply and shown in the
//    timings readout, so a pinned hit is never averaged
//    into generation time. The reply text is
//    hidden until playback actually starts — bubble and chat
//    history alike ("…" only): getChatHistory masks the
//    not-yet-heard reply (so the words cannot be read in the
//    history before they are heard; the history differs from
//    the bubble only in that it persists, which is exactly why
//    it needs the same mask), and the client reports the start
//    (markTalkVoiceStarted), which unmasks it. Each stage is
//    timed from measured stamps only (send, inference
//    start/done or agent spawned/reply-decided, privileged
//    TTS start/done on the daemon route or voice request
//    saved / worker claim / audio write-back on the
//    insurance queue, reply save, playback start; unmeasured
//    = null) and
//    returned as `timings`, so a slow reply can be split into
//    inference/agent, TTS, save round-trip, and client parts.
//  - getChatHistory: the saved talk history for the translucent
//    history window (owner only; others get available=false).
//  - lights: the room's four circuits (bed / sofa / floor / main) from
//    the right-side light button. Their on/off state and the
//    "real link" toggle are saved (light_settings). In settings,
//    each circuit links several HomeKit lights by name+room,
//    while each HomeKit light belongs to at most one circuit
//    (light_links — see schema.ts for why and for how
//    pre-restriction rows are migrated), picked from the
//    discovered list (homekit_accessories, filled by the agent
//    via discoverAccessories → saveDiscoveredAccessories).
//    accessory_id is stored in this owner-only DB only (never in
//    client responses, the UI, logs, README, or git) so light
//    jobs can hand the agent saved ids and skip the list/name
//    resolution round trip, operating the linked lights in
//    one steps call; rows without an id fall back to
//    name+room. With real link on, toggling a circuit spawns
//    the agent to set all its linked lights together
//    (setRoomLight → saveLightResult), with the
//    awaiting-approval guidance at the 15-second light grace. A chat light switch
//    reflects into the room circuits on every route — fast,
//    choice, and background agent (saveAgentReply lightResults)
//    — because turning the real light off by chat while the
//    room lamp stayed on left the two disagreeing; only a
//    confirmed success flips the room, never a failure.
//    Owner only throughout: non-owners get
//    available=false and their toggles stay local to the room
//    view. The client reads lights through three split queries
//    — config (settings / links / accessories), room (circuit
//    on/off), job (running job + approval report + last result)
//    — so a running job polls only the small job payload and no
//    intermediate state refreshes the whole window, and no
//    light result (a background-agent write-back) sends a
//    server invalidation: the client's job watcher long-polls
//    while a job runs and applies the room/config refresh
//    locally (targeted refetch) when it observes the finish
//    (see the update policy note below).
//  - task status (beside the clock, right-aligned): what is running
//    in the main chat / sub chats. There is no API for that, so the
//    user's own agent (ctx.agent.spawnTask) checks and writes the
//    snapshot back via saveTaskStatus. To bound token use the check
//    is throttled server-side (one spawn per 5 minutes at most) and
//    the client asks only when the user taps the area — there is
//    no automatic check on open (see TaskStatusCard in App.tsx:
//    a non-essential background-agent callback on every stale
//    open was removed in the restart experiment, so opening the
//    page never spawns this agent by itself).
//
// The display language (ja/en, from the device's language setting)
// is decided on the client (client/src/i18n.ts) and passed in as
// `lang`; prompts and the messages shown on screen switch with it.
// Action descriptions stay in Japanese (they are for the agent).

import {
  defineAction,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { and, asc, desc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import * as schema from "./schema";
import {
  CHARACTER_NAME,
  SPACE_SLUG,
  USER_NAME,
  VOICE_WORKER_TOKEN_SHA256,
} from "./config";
import { contracts } from "@space/privileged";
import {
  agentTalkPrompt,
  diagExperimentPrompt,
  directTalkPrompt,
  lightDiscoverPrompt,
  lightSetAllPrompt,
  lightSetPrompt,
  lightSyncPrompt,
  taskStatusCheckPrompt,
  type Lang,
  type LightCircuit,
  type TalkTurn,
} from "./prompts";

// Chat rows saved before the role rename hold a legacy value instead
// of "character"; normalise on read so old history keeps displaying
// and feeding the talk context. New rows are saved as "character".
function normaliseRole(role: string): "user" | "character" {
  return role === "user" ? "user" : "character";
}

// Talk (which starts the owner's agent, with its tools and memory)
// and task status (the owner's own work information) are owner-only:
// only the owner (or the owner's agent acting as delegate) may use
// them. A callback with no viewer at all is the spawned task itself
// and is authenticated by its nonce instead (see saveAgentReply /
// saveTaskStatus).
function isOwnerViewer(ctx: Ctx): boolean {
  const v = ctx.viewer;
  if (!v) return false;
  if (v.isOwner) return true;
  if (v.source === "local" && v.delegate === "agent" && !v.onBehalfOf)
    return true;
  return false;
}

// Update policy: foreground invalidates, write-backs
// long-poll (measures 1+2 scope; not a claimed root fix for
// the same-session page restart, whose cause is still
// unconfirmed and has no official backing either way).
// Device evidence clusters restarts after background-agent
// completion saves, with a host bridge invalidation
// notification (bridge-inv in the diagnostic journal)
// arriving just before several of them; the send-time
// invalidation, by contrast, has not restarted the page, so
// neither "the notification" nor "the agent completion
// itself" is established as the cause. The user chose
// measures 1 (measurement) and 2 (partial updates / smaller
// redraw scope) only. A first step removed the notification
// from every normal path and short-polled instead (talk
// 700ms, light job 1s, task 4s); this step splits by who
// saves, which is the distinction the evidence actually
// draws:
//   - Foreground paths — everything that completes inside a
//     request the page itself made (send, direct inference,
//     the chat-light fast/choice routes, the pick, playback-
//     start marking, and the light/settings/task-start
//     mutations whose refresh the client drives locally) —
//     send the targeted ctx.invalidateQueries they sent
//     before the no-invalidate step, exactly the affected
//     keys and never the whole client. Where the client
//     already refreshes locally from the mutation result
//     (seeding, or a local invalidateQueries restored in
//     App.tsx), the server sends nothing for that key, so
//     one change never fires two refetches for one query.
//   - Write-backs — background-agent callbacks
//     (saveAgentReply / saveLightResult / saveLightSync /
//     saveDiscoveredAccessories / saveTaskStatus), the
//     approval reports (reportTalkAwaitingApproval /
//     reportLightAwaitingApproval), and the insurance voice
//     worker (completeVoiceRequest / failVoiceRequest, claim
//     expiry included) — send NO server invalidation at
//     all. The page picks them up by 15-second long polling:
//     getTalkReply / getLightJob / getTaskStatus accept an
//     optional waitMs (capped at 15000) and, only while the
//     snapshot is a waiting one (talk pending or voice
//     pending, a light job pending, a task check running),
//     hold the read until a related state change lands or
//     the wait expires, re-checking the DB every
//     LONG_POLL_CHECK_MS. A change in serverNow alone never
//     ends the hold. Settled, none, and non-owner reads
//     return at once. The client re-issues about 100ms
//     after a still-waiting answer and stops the moment the
//     state settles, so detection is as fast as the old
//     short polls without their steady no-change reads, and
//     no bridge event fires at the completion-save moment
//     the restarts cluster after. Shared save code takes the
//     caller's side explicitly (saveTalkReplyOnce's notify
//     flag: foreground = notify, background = silent), and
//     applyAgentLightResults stays silent — the room flip is
//     picked up by the client's targeted room refetch when
//     the talk reply lands.
//   - chatHistory: send and playback-start are foreground
//     invalidations; a reply write-back is picked up by one
//     targeted local history refetch when the talkReply
//     long poll observes it. The history window keeps only
//     its 5-second idle poll while open (another device's
//     exchange, a mask expiry); the 1-second in-flight poll
//     is gone.
//   - Read-side timeout sweeps (loadPendingTalk /
//     loadPendingLight / expireVoiceRequestIfNeeded, the
//     flips inside getTalkReply / getTaskStatus) send no
//     invalidation either, deliberately: the read that
//     swept already returns the swept state, and a waiting
//     long poll re-reads on its check interval, sees the
//     flip as a signature change, and returns it — so a
//     notification would only duplicate the answer already
//     on its way to the page that asked.
// Every client mutation keeps meta.skipAutoInvalidate, so
// the SDK mutation cache never marks every query stale.
// The passive bridge-inv journal recording stays, and now
// reads by timing: a bridge-inv right after a foreground
// action is the restored normal path; one at a write-back
// moment (agent completion save) would be the anomaly,
// since write-backs send none.
//
// Sole deliberate exception beyond the foreground paths:
// the manual three-way restart-isolation experiments in the
// measurement window (runDiagExperimentA /
// startDiagExperimentB + saveDiagExperiment /
// runDiagExperimentC, at the end of this file). Those exist
// to send an invalidation on purpose, under owner-pressed,
// never-automatic conditions — including from a background
// callback (experiment B), which no normal write-back may
// do — so the notification hypothesis stays testable; they
// are the only callers of diagExperimentInvalidateKeys
// below. The experiment B/C toggles (client gate / readout
// freeze, reloadDiag.ts) stay coherent with this: the B
// gate only ever holds a refetch that follows a bridge
// notification, so it bites on foreground invalidations and
// the manual experiments, never on a write-back long poll;
// C freezes only the readout display.
// An empty key list must send nothing: the SDK treats an
// empty queryKeys as invalidate-all.
function invalidateKeys(
  ctx: Ctx,
  queryKeys: readonly (readonly (string | number)[])[],
): void {
  if (queryKeys.length === 0) return;
  ctx.invalidateQueries({ queryKeys });
}

/** Foreground only: one talk request's reply query. */
function invalidateTalkReply(ctx: Ctx, requestId: number): void {
  ctx.invalidateQueries({ queryKey: ["talkReply", requestId] });
}

/** Foreground reply-state change + history, as one event. */
function invalidateTalkReplyAndHistory(ctx: Ctx, requestId: number): void {
  invalidateKeys(ctx, [["talkReply", requestId], ["chatHistory"]]);
}

// Manual experiments only (see the policy note): kept as a
// separate helper so a grep separates deliberate experiment
// invalidations from normal foreground ones, and so no
// normal or automatic path can call it by accident.
function diagExperimentInvalidateKeys(
  ctx: Ctx,
  queryKeys: readonly (readonly (string | number)[])[],
): void {
  if (queryKeys.length === 0) return;
  ctx.invalidateQueries({ queryKeys });
}

// Long polling for write-backs (see the policy note): the
// client asks a waiting read to hold up to LONG_POLL_MAX_MS;
// the server re-checks the DB every LONG_POLL_CHECK_MS and
// returns as soon as the snapshot's signature changes. The
// 15s hold sits well inside what these actions already run
// (direct inference alone allows 60s inside
// talkToCharacter); no tighter documented action limit is
// known, and the client treats a failed hold as a plain
// fetch error and re-issues, so a shorter host limit would
// degrade to slower detection, not a stuck page.
const LONG_POLL_MAX_MS = 15000;
const LONG_POLL_CHECK_MS = 400;
const waitMsSchema = z.number().int().min(0).max(LONG_POLL_MAX_MS).default(0);

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Hold a waiting snapshot until its signature changes or
// waitMs expires. `load` re-reads (and re-sweeps) the state;
// `waiting` says whether the snapshot is still one the page
// waits on; `signature` is the change key (never serverNow
// alone). A non-waiting first snapshot returns at once, so
// settled / none / non-owner reads never hold.
async function longPollSnapshot<T>(
  waitMs: number,
  load: () => Promise<T>,
  waiting: (snapshot: T) => boolean,
  signature: (snapshot: T) => string,
): Promise<T> {
  let snapshot = await load();
  if (waitMs <= 0 || !waiting(snapshot)) return snapshot;
  const baseline = signature(snapshot);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return snapshot;
    await sleepMs(Math.min(LONG_POLL_CHECK_MS, remaining));
    snapshot = await load();
    if (!waiting(snapshot) || signature(snapshot) !== baseline) {
      return snapshot;
    }
  }
}

const TASK_CHECK_MIN_INTERVAL_MS = 5 * 60 * 1000;
// Manual diag experiment B: one at a time, buttons recover
// after this long even if the agent never calls back.
const DIAG_EXPERIMENT_TIMEOUT_MS = 3 * 60 * 1000;
const TASK_CHECK_TIMEOUT_MS = 5 * 60 * 1000;

// Messages shown on screen (task-status note / request result),
// worded in the display language the client passes as `lang`.
// The note is stored in the DB as a code ("timeout" /
// "start-failed") and localised on read, so it follows the
// language of whoever is looking; rows saved before this held the
// Japanese text itself, which is mapped back to its code on read.
const langSchema = z.enum(["ja", "en"]).default("ja");

const MESSAGES: Record<
  Lang,
  {
    checkingNow: string;
    justChecked: string;
    startFailed: string;
    checking: string;
    timeout: string;
    ownerOnly: string;
    talkBusy: string;
    talkOwnerOnly: string;
  }
> = {
  ja: {
    checkingNow: "今確認中だよ",
    justChecked: "さっき確認したばかりだよ（5分に1回まで）",
    startFailed: "確認を始められなかったよ",
    checking: "確認中…",
    timeout: "前回の確認が時間内に終わらなかったよ",
    ownerOnly: "この操作は所有者だけが実行できます",
    talkBusy: "今考えてるから、ちょっと待っててね",
    talkOwnerOnly: "ごめんね、ここでは所有者さんとだけお話できるんだ",
  },
  en: {
    checkingNow: "I'm checking right now",
    justChecked: "I just checked (once every 5 minutes)",
    startFailed: "I couldn't start the check",
    checking: "Checking…",
    timeout: "The last check didn't finish in time",
    ownerOnly: "Only the owner can do this",
    talkBusy: "I'm still thinking, give me a moment",
    talkOwnerOnly: "Sorry, I can only talk with my owner here",
  },
};

type NoteCode = "timeout" | "start-failed";

function localiseNote(note: string | null, lang: Lang): string | null {
  if (!note) return null;
  const code: NoteCode | null =
    note === "timeout" || note === MESSAGES.ja.timeout
      ? "timeout"
      : note === "start-failed" || note === MESSAGES.ja.startFailed
        ? "start-failed"
        : null;
  if (code === "timeout") return MESSAGES[lang].timeout;
  if (code === "start-failed") return MESSAGES[lang].startFailed;
  return note;
}

type TaskStatusRow = typeof schema.taskStatus.$inferSelect;

async function loadTaskStatusRow(ctx: Ctx): Promise<TaskStatusRow | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.taskStatus)
    .where(eq(schema.taskStatus.id, 1));
  return rows[0] ?? null;
}

function parseLines(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (line): line is string => typeof line === "string" && line.length > 0,
    );
  } catch {
    return [];
  }
}

const taskStatusOut = z.object({
  available: z.boolean(),
  lines: z.array(z.string()),
  state: z.enum(["idle", "checking"]),
  note: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

// How long a talk reply may take before it counts as failed. An
// agent that checks HomeKit state, operates a light, and re-checks
// needs minutes, not seconds; the client polls for the same span.
const TALK_TIMEOUT_MS = 5 * 60 * 1000;
// Once the agent reports an operation that may be waiting on a
// permission card in the main chat, the user needs time to notice
// and approve, so the reply deadline stretches well past the
// usual 5 minutes. The extension is kept even after the report
// clears (awaitingApprovalAt stays set): approval may have taken
// most of the wait, and the final reply still needs its time.
const TALK_APPROVAL_TIMEOUT_MS = 30 * 60 * 1000;

type TalkRequestRow = typeof schema.talkRequests.$inferSelect;

function isTalkTimedOut(row: TalkRequestRow): boolean {
  // Awaiting the light-choice pick: the deadline is the
  // choice expiry, not the reply timeout — the user may take
  // a while to choose, and past the expiry the stored choice
  // is dead (choosing then must not operate anything).
  if (row.lightChoiceTargetOn !== null && row.lightChoiceExpiresAt) {
    return Date.now() > row.lightChoiceExpiresAt.getTime();
  }
  const deadline = row.awaitingApprovalAt
    ? Math.max(
        row.createdAt.getTime() + TALK_TIMEOUT_MS,
        row.awaitingApprovalAt.getTime() + TALK_APPROVAL_TIMEOUT_MS,
      )
    : row.createdAt.getTime() + TALK_TIMEOUT_MS;
  return Date.now() > deadline;
}

// The still-pending talk request, if any. One at a time: a second
// send while the agent is working would race the first reply and
// the shared history, so talkToCharacter answers "busy" instead.
// A request pending past the timeout is marked failed here, which
// also unblocks the next send; a late saveAgentReply is still
// accepted (see there) so an operation result is never lost.
async function loadPendingTalk(
  ctx: Ctx,
  // The chat send's busy check excludes a still-generating
  // button-light row: tapping a light on or off and then
  // immediately sending a chat must not answer "busy" for
  // the fixed line's generation — the send supersedes that
  // voice instead (pruneOldVoiceChunks + the client session
  // do the superseding). getPendingTalk keeps it, so
  // reopening during generation / before hearing resumes
  // the fixed line exactly like a chat reply.
  opts?: { excludeButtonLight?: boolean },
): Promise<TalkRequestRow | null> {
  const db = ctx.db<typeof schema>();
  // Sweep first: every timed-out pending row fails (not just
  // the latest — an older stuck row must never resurface as
  // "pending" once a newer one finishes), and any approval
  // flag left standing on a finished row is cleared, so a
  // stale report can never pop the guidance window up while
  // nothing is running.
  const pendingRows = await db
    .select()
    .from(schema.talkRequests)
    .where(eq(schema.talkRequests.state, "pending"))
    .orderBy(desc(schema.talkRequests.id));
  let current: TalkRequestRow | null = null;
  for (const row of pendingRows) {
    if (isTalkTimedOut(row)) {
      await db
        .update(schema.talkRequests)
        .set({
          state: "failed",
          awaitingApproval: false,
          // an expired light choice is cleared with the
          // failure, so a late pick can never operate
          lightChoiceTargetOn: null,
          lightChoiceExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.talkRequests.id, row.id));
    } else if (
      current === null &&
      !(
        opts?.excludeButtonLight && isButtonLightRoute(row.route)
      )
    ) {
      current = row;
    }
  }
  // No notification for the sweep (read-side sweep, policy
  // note above): this load is itself a read (getTalkReply /
  // getPendingTalk / send), so its result already carries
  // the swept state, and a waiting page's talkReply long
  // poll sees the timeout flip as a signature change on its
  // next DB check and returns it.
  await db
    .update(schema.talkRequests)
    .set({ awaitingApproval: false })
    .where(
      and(
        ne(schema.talkRequests.state, "pending"),
        eq(schema.talkRequests.awaitingApproval, true),
      ),
    );
  return current;
}

// ---------- talk voice (resident daemon, insurance queue) ----------

// A reply is at most ~300 characters; the whole reply's audio is
// generated in one TTS call at save time by the privileged TTS
// (main leg: the VM-side resident daemon over its Unix socket)
// and stored as one chunk (seq=0, total=1). Only when that
// fails does the authenticated insurance queue take over (the
// worker generates and writes back the same one chunk). The
// cap bounds what a callback can store: 12MB covers a full
// reply even as raw WAV.
const VOICE_MAX_AUDIO_BYTES = 12 * 1024 * 1024;
// Legacy path only: if a reply was saved without its audio (an
// older agent) and no chunk lands within this span, the voice
// counts as failed and the client falls back to the device voice
// instead of speaking a stale reply late.
const VOICE_TIMEOUT_MS = 90 * 1000;
// Insurance-queue timing (only reached when the daemon route
// already failed). The deadline bounds the whole wait from
// enqueue to audio write-back: a supervisor noticing the
// leftover request, waking the worker agent, and one
// whole-reply TTS generation (cold start included) is tens of
// seconds on a good run and can approach a couple of minutes,
// so it is longer than the old in-space 90s — but it is a hard
// cap, so the
// bubble can never sit on "…" forever: past it the voice fails
// as worker-timeout and the client reads the reply with the
// device voice. A claim lease is shorter than the deadline so a
// worker that dies mid-generation frees the request for a
// re-claim while time remains; attempts are capped so repeated
// deaths end as worker-failed instead of looping.
const VOICE_WORKER_DEADLINE_MS = 180 * 1000;
const VOICE_WORKER_CLAIM_LEASE_MS = 120 * 1000;
const VOICE_WORKER_MAX_ATTEMPTS = 3;
// How long a not-yet-heard reply stays masked as "…" in the chat
// history (the same freshness window getPendingTalk offers for
// voice resume). After it, the reply is plain history again even
// if playback never started on any device.
const VOICE_MASK_MS = 15 * 60 * 1000;

const VOICE_CONTENT_TYPES = {
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
} as const;
type VoiceContentType = keyof typeof VOICE_CONTENT_TYPES;

// Magic-byte check so only real audio of the declared kind is
// stored (the callback is nonce-authenticated, but a wrong file
// must not become a blob the client tries to play).
function looksLikeAudio(
  bytes: Uint8Array,
  contentType: VoiceContentType,
): boolean {
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...bytes.slice(from, to));
  if (bytes.length < 12) return false;
  switch (contentType) {
    case "audio/wav":
    case "audio/x-wav":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE";
    case "audio/mpeg":
      // ID3 tag, or an MPEG audio frame sync
      return (
        ascii(0, 3) === "ID3" ||
        (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
      );
    case "audio/ogg":
      return ascii(0, 4) === "OggS";
    case "audio/mp4":
      return ascii(4, 8) === "ftyp";
  }
}

function decodeBase64(raw: string): Uint8Array | null {
  try {
    const binary = atob(raw.replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

// Generated audio is short-lived: when a new talk starts, the
// previous requests' chunks and blobs are deleted so they never
// accumulate in storage.
async function pruneOldVoiceChunks(
  ctx: Ctx,
  keepRequestId: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const old = await db
    .select()
    .from(schema.talkVoiceChunks)
    .where(ne(schema.talkVoiceChunks.requestId, keepRequestId));
  for (const chunk of old) {
    await ctx.blobs.delete(chunk.blobKey).catch(() => undefined);
  }
  if (old.length > 0) {
    await db
      .delete(schema.talkVoiceChunks)
      .where(ne(schema.talkVoiceChunks.requestId, keepRequestId));
  }
}

// ---------- voice worker authentication + queue expiry ----------

// The worker is configured only when the gitignored real config
// holds a well-formed SHA-256 hex digest. The sample config
// ships it empty, so a fresh install (or a shared copy, which
// never carries the real config) has the worker actions fully
// disabled and uses the privileged-TTS / device-voice fallback.
function isVoiceWorkerConfigured(): boolean {
  return /^[0-9a-f]{64}$/.test(VOICE_WORKER_TOKEN_SHA256);
}

// Constant-time comparison of two equal-length hex digests, so
// the hash check does not leak how much of a guessed digest
// matched through timing.
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// Authenticate a voice-worker call by its token: only the
// token's SHA-256 hash is stored (real config), the token
// itself is never stored, logged, or echoed. Missing token,
// wrong token, and unconfigured worker all refuse identically.
async function isVoiceWorkerTokenValid(
  token: string | undefined,
): Promise<boolean> {
  if (!isVoiceWorkerConfigured() || !token) return false;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return constantTimeEqual(hex, VOICE_WORKER_TOKEN_SHA256);
}

// Join a new failure stage code onto one already recorded
// (the daemon route's codes, kept while the insurance queue
// was still trying), so a final failure shows both legs
// instead of only the last one. Short codes only — never
// reply text, paths, or command output.
function joinVoiceFailReason(
  prior: string | null,
  next: string,
): string {
  if (!prior) return next;
  return prior.split("+").includes(next) ? prior : `${prior}+${next}`;
}

// Fail a queued voice request whose wait is over: past the
// deadline (worker-timeout — nobody came, or generation ran
// long), or out of attempts with the last claim lease expired
// (worker-failed — workers kept dying). Returns the row as it
// stands after any flip, so callers read the fresh state and
// fail reason for the timings / device-voice fallback. Only
// rows that actually entered the queue are touched; the update
// is conditional on still being pending so a write-back racing
// the expiry is never overwritten.
async function expireVoiceRequestIfNeeded(
  ctx: Ctx,
  row: TalkRequestRow,
): Promise<TalkRequestRow> {
  if (
    row.voiceState !== "pending" ||
    !row.voiceRequestedAt ||
    !row.voiceDeadlineAt
  ) {
    return row;
  }
  const now = new Date();
  const reason =
    now.getTime() > row.voiceDeadlineAt.getTime()
      ? "worker-timeout"
      : row.voiceAttempts >= VOICE_WORKER_MAX_ATTEMPTS &&
          row.voiceClaimExpiresAt !== null &&
          now.getTime() > row.voiceClaimExpiresAt.getTime()
        ? "worker-failed"
        : null;
  if (!reason) return row;
  const db = ctx.db<typeof schema>();
  const updated = await db
    .update(schema.talkRequests)
    .set({
      voiceState: "failed",
      voiceFailReason: joinVoiceFailReason(row.voiceFailReason, reason),
      voiceUpdatedAt: now,
    })
    .where(
      and(
        eq(schema.talkRequests.id, row.id),
        eq(schema.talkRequests.voiceState, "pending"),
      ),
    )
    .returning();
  // No notification (read-side sweep / insurance-worker
  // path, policy note above): the waiting page's talkReply
  // long poll observes the failed voice state as a signature
  // change; the device-voice fallback follows.
  return updated[0] ?? row;
}

// Sweep every queued request through the expiry check (used
// before claiming, so an expired request is never handed out
// and never blocks the queue behind it).
async function sweepExpiredVoiceRequests(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const queued = await db
    .select()
    .from(schema.talkRequests)
    .where(
      and(
        eq(schema.talkRequests.voiceState, "pending"),
        isNotNull(schema.talkRequests.voiceRequestedAt),
      ),
    );
  for (const row of queued) {
    await expireVoiceRequestIfNeeded(ctx, row);
  }
}

// ---------- lights (bed / sofa / floor / main + HomeKit real link) ----------

const CIRCUITS = ["bed", "sofa", "floor", "main"] as const;
const circuitSchema = z.enum(CIRCUITS);

// Same timing shape as talk: an agent operating HomeKit needs
// minutes, and a permission card in the main chat stretches the
// deadline so the user has time to approve.
const LIGHT_TIMEOUT_MS = 5 * 60 * 1000;
const LIGHT_APPROVAL_TIMEOUT_MS = 30 * 60 * 1000;
// Discovery and sync are agent jobs too; keep them from being
// spammed (the sync interval itself is user-configurable).
const LIGHT_DISCOVER_MIN_INTERVAL_MS = 60 * 1000;
const LIGHT_SYNC_MIN_INTERVAL_MS = 60 * 1000;

type LightSettingsRow = typeof schema.lightSettings.$inferSelect;
type LightRequestRow = typeof schema.lightRequests.$inferSelect;

async function loadLightSettings(
  ctx: Ctx,
): Promise<LightSettingsRow> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.lightSettings)
    .where(eq(schema.lightSettings.id, 1));
  if (rows[0]) return rows[0];
  const inserted = await db
    .insert(schema.lightSettings)
    .values({ id: 1 })
    .returning();
  return inserted[0] as LightSettingsRow;
}

// The light_settings column update that sets one circuit on/off.
function circuitUpdate(
  circuit: LightCircuit,
  on: boolean,
): Partial<LightSettingsRow> {
  return circuit === "bed"
    ? { bedOn: on }
    : circuit === "sofa"
      ? { sofaOn: on }
      : circuit === "floor"
        ? { floorOn: on }
        : { mainOn: on };
}

function isLightTimedOut(row: LightRequestRow): boolean {
  // A background automatic sync gets no approval extension (and
  // no guidance window — see schema.ts): if it is stuck behind
  // a permission card the user never asked about, it clears at
  // the plain deadline instead of blocking manual jobs for the
  // whole approval window. A late result is still accepted.
  const deadline =
    row.awaitingApprovalAt && !row.auto
    ? Math.max(
        row.createdAt.getTime() + LIGHT_TIMEOUT_MS,
        row.awaitingApprovalAt.getTime() + LIGHT_APPROVAL_TIMEOUT_MS,
      )
    : row.createdAt.getTime() + LIGHT_TIMEOUT_MS;
  return Date.now() > deadline;
}

// The still-pending light job, if any. One at a time: discovery,
// a circuit set, and a sync would race each other's view of the
// real lights. A job pending past the timeout is marked failed
// here, which also unblocks the next one; a late callback is
// still accepted so a result is never lost.
async function loadPendingLight(
  ctx: Ctx,
): Promise<LightRequestRow | null> {
  const db = ctx.db<typeof schema>();
  // Same sweep as loadPendingTalk: fail every timed-out
  // pending job and clear approval flags left on finished
  // jobs, so no stale report guides while nothing runs.
  const pendingRows = await db
    .select()
    .from(schema.lightRequests)
    .where(eq(schema.lightRequests.state, "pending"))
    .orderBy(desc(schema.lightRequests.id));
  let current: LightRequestRow | null = null;
  // No notification for jobs this sweep fails (read-side
  // sweep, policy note above): this load is the job query's
  // own read, so its result already carries the swept
  // state, the watcher's long poll returns it as a signature
  // change (and locally refetches the talkReply timings),
  // and a waiting talkReply long poll sees the stamped span
  // close the same way.
  for (const row of pendingRows) {
    if (isLightTimedOut(row)) {
      const failedAt = new Date();
      await db
        .update(schema.lightRequests)
        .set({
          state: "failed",
          awaitingApproval: false,
          finishedAt: failedAt,
          updatedAt: failedAt,
        })
        .where(eq(schema.lightRequests.id, row.id));
      // close the talk-side HomeKit span as failed, measured
      await stampTalkLightJobDone(ctx, row.id, false, failedAt);
    } else if (current === null) {
      current = row;
    }
  }
  await db
    .update(schema.lightRequests)
    .set({ awaitingApproval: false })
    .where(
      and(
        ne(schema.lightRequests.state, "pending"),
        eq(schema.lightRequests.awaitingApproval, true),
      ),
    );
  return current;
}

// Authenticate an agent light callback: the spawned task runs
// without a viewer, a present non-owner viewer is rejected, and
// the nonce must match the request either way (same pattern as
// saveAgentReply). Returns the row, or null on mismatch.
async function loadLightCallback(
  ctx: Ctx,
  requestId: number,
  nonce: string,
): Promise<LightRequestRow | null> {
  if (ctx.viewer && !isOwnerViewer(ctx)) {
    throw new Error("この操作は所有者とそのエージェントだけが実行できます");
  }
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.lightRequests)
    .where(eq(schema.lightRequests.id, requestId));
  const row = rows[0];
  if (!row || row.nonce !== nonce) return null;
  return row;
}

// Spawn one agent light job and record it as pending. The caller
// builds the instruction from the nonce/requestId it is handed.
async function spawnLightJob(
  ctx: Ctx,
  job: {
    kind: "discover" | "set" | "sync";
    circuit: LightCircuit | null;
    targetOn: boolean | null;
    // background automatic sync only (see schema.ts)
    auto?: boolean;
    expectsAction: string;
    prompt: (nonce: string, requestId: number) => string;
  },
): Promise<{ requestId: number; started: boolean }> {
  const db = ctx.db<typeof schema>();
  const nonce = crypto.randomUUID();
  const inserted = await db
    .insert(schema.lightRequests)
    .values({
      nonce,
      kind: job.kind,
      circuit: job.circuit,
      targetOn: job.targetOn,
      auto: job.auto ?? false,
      state: "pending",
    })
    .returning({ id: schema.lightRequests.id });
  const requestId = inserted[0]?.id as number;
  const spawned = await ctx.agent.spawnTask(job.prompt(nonce, requestId), {
    expectsAction: job.expectsAction,
    dedupeKey: `${SPACE_SLUG}-light-${nonce}`,
  });
  // No query invalidation for this intermediate state: the
  // caller returns the requestId and the client seeds its
  // small job query from the mutation result, then
  // long-polls only that. Invalidating here (and again on
  // every approval report) is what made one toggle look
  // like several full reloads; the job's own completion is
  // a write-back and sends none either (policy note).
  if (!spawned.ok) {
    const failedAt = new Date();
    await db
      .update(schema.lightRequests)
      .set({
        state: "failed",
        awaitingApproval: false,
        finishedAt: failedAt,
        updatedAt: failedAt,
      })
      .where(eq(schema.lightRequests.id, requestId));
    return { requestId, started: false };
  }
  return { requestId, started: true };
}

// A real-light job's result landed: stamp its completion
// back onto the talk that started it (chat fast/choice
// route), so that talk's timings close the HomeKit span at
// the measured finish instead of at the earlier reply save.
// Recording only — no notification (write-back path, see
// the policy note above): the client's light-job watcher
// observes the finish through its job long poll and locally
// refetches the one talkReply query it is watching (a talk
// still waiting sees the stamp as a long-poll signature
// change instead), so the closed span reaches the readout
// without a bridge event. Jobs started from the light
// button have no talk row and match nothing.
async function stampTalkLightJobDone(
  ctx: Ctx,
  jobId: number,
  ok: boolean | null,
  at: Date,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const talks = await db
    .select({ id: schema.talkRequests.id })
    .from(schema.talkRequests)
    .where(eq(schema.talkRequests.lightJobId, jobId));
  for (const talk of talks) {
    await db
      .update(schema.talkRequests)
      .set({ lightJobDoneAt: at, lightJobOk: ok })
      .where(eq(schema.talkRequests.id, talk.id));
  }
}

// Round-trip timings for one talk request, split so a slow reply
// can be attributed instead of guessed at — and split per
// route, because each route's slow part is a different one:
// inference direct (send → inference → TTS → save → playback),
// chat light fast (send → room flip + real-light job start →
// reply save, with the HomeKit job completing after the
// reply), chat light choice (send → choice shown → pick →
// save, the pick wait kept separate from processing), and
// background agent (send → spawn → agent-measured deciding →
// TTS → save → playback). The route name rides along so the
// readout says whose spans these are; without it a fast-route
// reply (no inference, no agent) read as a row of "—" and a
// choice wait read as a slow save. Every value is a measured
// stamp or a span between two of them; anything unmeasured
// stays null, never estimated. Derived spans are computed
// here from the stored timestamps; a span whose end has not
// happened yet is null.
// Two-class voice cache. The class is decided from the
// reply's route alone — never by matching reply text, which
// would pin an ordinary reply that happens to repeat a stock
// phrase and miss a fixed phrase whose wording changed:
//   pinned    the deterministic chat-light fast/choice
//             replies (incl. the choice cancel line) and
//             the button-light on/off lines (same wordings): a
//             finite set of fixed phrases, cached on the VM
//             without limit and never evicted.
//   transient ordinary inference/agent replies: bounded
//             cache (newest 200 by default in the wrapper),
//             so ordinary traffic cannot push fixed phrases
//             out — the two classes live in separate
//             directories on the VM side.
// Fixed lines that never get voice generation (greetings,
// idle/interaction lines in client/src/lines.ts) are not
// part of either class; they stay bubble-only as before.
type VoiceCacheClass = "pinned" | "transient";
type VoiceCacheStatus =
  | "pinned-hit"
  | "pinned-miss"
  | "transient-hit"
  | "transient-miss"
  | "bypass";
type TalkRoute =
  | "inference"
  | "chat-light-fast"
  | "chat-light-choice"
  | "agent"
  | "button-light-on"
  | "button-light-off";

// The history-less light-button fixed lines (on and off):
// one predicate so the history, invalidation, busy-check,
// and pinned-cache handling can never split between them.
function isButtonLightRoute(
  route: TalkRoute | null | undefined,
): boolean {
  return route === "button-light-on" || route === "button-light-off";
}
function voiceCacheClassForRoute(
  route: TalkRoute | null | undefined,
): VoiceCacheClass | null {
  if (!route) return null;
  return route === "chat-light-fast" ||
    route === "chat-light-choice" ||
    isButtonLightRoute(route)
    ? "pinned"
    : "transient";
}

const talkTimingsOut = z.object({
  // which route handled the talk (null only on pre-route rows
  // whose stamps do not identify one)
  route: z
    .enum([
      "inference",
      "chat-light-fast",
      "chat-light-choice",
      "agent",
      "button-light-on",
      "button-light-off",
    ])
    .nullable(),
  voiceRequested: z.boolean(),
  sentAt: z.string(),
  spawnedAt: z.string().nullable(),
  // direct-inference route stamps (null on the agent route)
  inferenceStartedAt: z.string().nullable(),
  inferenceDoneAt: z.string().nullable(),
  inferenceMs: z.number().nullable(),
  // the privileged TTS call's stamps (daemon route, and the
  // failed daemon attempt before an insurance enqueue; null
  // when voice was off or TTS never ran)
  ttsStartedAt: z.string().nullable(),
  ttsDoneAt: z.string().nullable(),
  // insurance-queue stamps: voice request enqueued (only after
  // the daemon route failed) and first claim — both null when
  // the daemon route produced the audio itself.
  // voiceCompletedAt is NOT an insurance-only stamp: it is the
  // audio-settled time on both producing paths (the reply save
  // on the daemon route, the worker write-back on the
  // insurance route), kept so voiceReadyToPlaybackMs measures
  // settled → playback on either path. It must never be read
  // alone as evidence the insurance queue ran (see
  // voicePathForRow).
  voiceRequestedAt: z.string().nullable(),
  voiceClaimedAt: z.string().nullable(),
  voiceCompletedAt: z.string().nullable(),
  // worker wait (enqueue → first claim) and worker generation
  // (claim → write-back, TTS + return trip together)
  workerWaitMs: z.number().nullable(),
  workerGenerateMs: z.number().nullable(),
  replySavedAt: z.string().nullable(),
  voiceStartedAt: z.string().nullable(),
  agentMs: z.number().nullable(),
  ttsMs: z.number().nullable(),
  sendToSpawnMs: z.number().nullable(),
  sendToSaveMs: z.number().nullable(),
  saveToPlaybackMs: z.number().nullable(),
  // voice settled (audio saved, or failure recorded) →
  // playback actually starting: the client detection (the
  // talkReply long poll returning on the write-back, or the
  // foreground invalidation refetch) + audio-load span, told
  // apart from generation time
  voiceReadyToPlaybackMs: z.number().nullable(),
  sendToPlaybackMs: z.number().nullable(),
  // whole round trip as the user experienced it: send →
  // playback start with voice on, send → reply save with
  // voice off (nothing to play, the saved reply is the end);
  // null while that end has not happened
  totalMs: z.number().nullable(),
  // choice route: send → choice shown, the pick wait itself,
  // pick → reply save (null off that route / before each end)
  sendToChoiceMs: z.number().nullable(),
  choiceWaitMs: z.number().nullable(),
  choiceToSaveMs: z.number().nullable(),
  // fast/choice real-light job: send → job start, job start →
  // result save; lightJobPending while it runs (its span is
  // null until it lands — never closed early), lightJobOk
  // once known. All null/false when no job was started.
  sendToLightJobMs: z.number().nullable(),
  lightJobMs: z.number().nullable(),
  lightJobPending: z.boolean(),
  lightJobOk: z.boolean().nullable(),
  // stage code when generated audio failed (diagnostic readout);
  // null when audio was saved or voice was off
  voiceFailReason: z.string().nullable(),
  // two-class voice cache: which class this reply belongs to
  // (pinned = fixed/deterministic phrase, unlimited cache;
  // transient = ordinary reply, bounded cache) and what the
  // cache did (hit/miss per class, or bypass when no cache
  // sat on the producing leg). Status null = unmeasured
  // (old daemon, supplied audio, unreported insurance) —
  // never inferred from the TTS span. Class null only when
  // voice was off or the route is unknown on an old row.
  voiceCacheClass: z.enum(["pinned", "transient"]).nullable(),
  voiceCacheStatus: z
    .enum([
      "pinned-hit",
      "pinned-miss",
      "transient-hit",
      "transient-miss",
      "bypass",
    ])
    .nullable(),
  // Which voice path actually produced (or will produce) the
  // audio, derived deterministically from the stored state —
  // never guessed from spans (voicePathForRow below):
  // "daemon" = the privileged TTS call at reply save
  // (the resident daemon over its Unix socket — the only
  // privileged-TTS route)
  // saved the audio and the row never entered the insurance
  // queue, "insurance" = the row actually went through the
  // authenticated queue (enqueued, claimed, and written
  // back), "device-fallback" = generation failed and the
  // client reads with the device voice, "pending" = still
  // generating, "none" = voice was off, "unmeasured" = audio
  // exists but its producing leg was not recorded (older
  // rows / supplied audio). Kept in the diagnostic readout
  // so a succeeding voice path stays traceable and is never
  // mistaken for an unused one.
  voicePath: z.enum([
    "none",
    "daemon",
    "insurance",
    "device-fallback",
    "pending",
    "unmeasured",
  ]),
});

type VoicePath = z.infer<typeof talkTimingsOut>["voicePath"];

// Which voice path produced the audio, from the stored stamps
// alone. The judgement that matters is insurance vs daemon,
// and the evidence for each is disjoint by construction:
// - insurance: the row was enqueued after a daemon failure
//   (voiceRequestedAt), a worker claimed it
//   (voiceClaimedAt), and the write-back completed it
//   (voiceCompletedAt with voiceState="ready"). All three
//   must stand; a row that merely entered the queue but was
//   never claimed/completed is not an insurance success.
// - daemon: audio is ready, the privileged TTS call ran at
//   reply save (ttsStartedAt), and the row never entered the
//   queue (no voiceRequestedAt — enqueueing happens only
//   when that call produced no audio, so an enqueued row's
//   audio cannot be the daemon's).
// voiceCompletedAt alone proves neither: saveTalkReplyOnce
// stamps it on a daemon success too (it is the audio-settled
// time voiceReadyToPlaybackMs is measured from, on both
// paths). Reading it as insurance evidence mislabelled every
// daemon success as "insurance queue" — measured on device
// 2026-12-31: a fast-light reply showed insurance with TTS
// 0.3s, pinned cache hit, worker wait 0.0s and worker
// generate "—", i.e. a daemon hit with no claim at all.
// Deriving from the stamps (instead of recording a path at
// save time) also fixes rows already stored: a daemon row
// has no enqueue/claim stamps, an insurance row has all
// three, so both read correctly without a data migration.
// The success-path record itself (stamps, cache class/status,
// spans) is kept as stored; only this reading of it changed.
function voicePathForRow(row: {
  voiceRequested: boolean;
  voiceState: "none" | "pending" | "ready" | "failed";
  voiceRequestedAt: Date | null;
  voiceClaimedAt: Date | null;
  voiceCompletedAt: Date | null;
  ttsStartedAt: Date | null;
}): VoicePath {
  if (!row.voiceRequested) return "none";
  if (
    row.voiceState === "ready" &&
    row.voiceRequestedAt &&
    row.voiceClaimedAt &&
    row.voiceCompletedAt
  )
    return "insurance";
  if (
    row.voiceState === "ready" &&
    row.ttsStartedAt &&
    !row.voiceRequestedAt
  )
    return "daemon";
  if (row.voiceState === "failed") return "device-fallback";
  if (row.voiceState === "pending") return "pending";
  return "unmeasured";
}

function talkTimings(
  row: TalkRequestRow,
): z.infer<typeof talkTimingsOut> {
  const sent = row.createdAt.getTime();
  // rows saved before reply_saved_at existed fall back to the
  // last update once done, so old replies still show a span
  const saved =
    row.replySavedAt?.getTime() ??
    (row.state === "done" ? (row.updatedAt?.getTime() ?? null) : null);
  const started = row.voiceStartedAt?.getTime() ?? null;
  const span = (from: number, to: number | null) =>
    to === null ? null : Math.max(0, to - from);
  const inferenceMs =
    row.inferenceStartedAt && row.inferenceDoneAt
      ? Math.max(
          0,
          row.inferenceDoneAt.getTime() - row.inferenceStartedAt.getTime(),
        )
      : null;
  // TTS duration: the privileged-call stamps when present (the
  // daemon route, including a failed attempt before an
  // insurance enqueue), else the agent-measured value from
  // older rows.
  const ttsMs =
    row.ttsStartedAt && row.ttsDoneAt
      ? Math.max(0, row.ttsDoneAt.getTime() - row.ttsStartedAt.getTime())
      : row.ttsMs;
  // Rows saved before the route column: derive from the
  // stamps they carry (spawned = agent, inference stamps
  // without a spawn = direct, a stored choice = choice);
  // anything else stays null rather than guessed.
  const route =
    row.route ??
    (row.spawnedAt
      ? ("agent" as const)
      : row.lightChoiceShownAt || row.lightChoicePickedAt
        ? ("chat-light-choice" as const)
        : row.inferenceStartedAt
          ? ("inference" as const)
          : null);
  return {
    route,
    voiceRequested: row.voiceRequested,
    sentAt: row.createdAt.toISOString(),
    spawnedAt: row.spawnedAt ? row.spawnedAt.toISOString() : null,
    inferenceStartedAt: row.inferenceStartedAt
      ? row.inferenceStartedAt.toISOString()
      : null,
    inferenceDoneAt: row.inferenceDoneAt
      ? row.inferenceDoneAt.toISOString()
      : null,
    inferenceMs,
    ttsStartedAt: row.ttsStartedAt ? row.ttsStartedAt.toISOString() : null,
    ttsDoneAt: row.ttsDoneAt ? row.ttsDoneAt.toISOString() : null,
    voiceRequestedAt: row.voiceRequestedAt
      ? row.voiceRequestedAt.toISOString()
      : null,
    voiceClaimedAt: row.voiceClaimedAt
      ? row.voiceClaimedAt.toISOString()
      : null,
    voiceCompletedAt: row.voiceCompletedAt
      ? row.voiceCompletedAt.toISOString()
      : null,
    // Daemon route (never enqueued): there was no queue to
    // wait in — the socket request was accepted as it was
    // made — so the worker wait is definitionally 0 (not an
    // estimate of a hidden span) and the generation time is
    // the TTS span above. Insurance route: enqueue → first
    // claim, measured. An enqueued row with no claim yet
    // shows "—", never 0: it really is still waiting.
    workerWaitMs:
      row.voiceRequestedAt && row.voiceClaimedAt
        ? Math.max(
            0,
            row.voiceClaimedAt.getTime() - row.voiceRequestedAt.getTime(),
          )
        : row.ttsStartedAt &&
            row.voiceState === "ready" &&
            !row.voiceRequestedAt
          ? 0
          : null,
    workerGenerateMs:
      row.voiceClaimedAt && row.voiceCompletedAt
        ? Math.max(
            0,
            row.voiceCompletedAt.getTime() - row.voiceClaimedAt.getTime(),
          )
        : null,
    replySavedAt: saved === null ? null : new Date(saved).toISOString(),
    voiceStartedAt: row.voiceStartedAt
      ? row.voiceStartedAt.toISOString()
      : null,
    agentMs: row.agentMs,
    ttsMs,
    sendToSpawnMs: span(sent, row.spawnedAt?.getTime() ?? null),
    sendToSaveMs: span(sent, saved),
    saveToPlaybackMs:
      saved === null ? null : span(saved, started),
    // Settled → playback: voiceCompletedAt is the settled
    // stamp on both producing paths (daemon save / insurance
    // write-back — see voicePathForRow), so this span keeps
    // measuring client detection + audio load either way;
    // a recorded failure settles at voiceUpdatedAt instead.
    voiceReadyToPlaybackMs: (() => {
      const settled =
        row.voiceCompletedAt?.getTime() ??
        (row.voiceState === "failed"
          ? (row.voiceUpdatedAt?.getTime() ?? null)
          : null);
      return settled === null ? null : span(settled, started);
    })(),
    sendToPlaybackMs: span(sent, started),
    totalMs: row.voiceRequested
      ? span(sent, started)
      : span(sent, saved),
    sendToChoiceMs: span(sent, row.lightChoiceShownAt?.getTime() ?? null),
    choiceWaitMs:
      row.lightChoiceShownAt && row.lightChoicePickedAt
        ? Math.max(
            0,
            row.lightChoicePickedAt.getTime() -
              row.lightChoiceShownAt.getTime(),
          )
        : null,
    choiceToSaveMs:
      row.lightChoicePickedAt && saved !== null
        ? Math.max(0, saved - row.lightChoicePickedAt.getTime())
        : null,
    sendToLightJobMs: span(sent, row.lightJobStartedAt?.getTime() ?? null),
    lightJobMs:
      row.lightJobStartedAt && row.lightJobDoneAt
        ? Math.max(
            0,
            row.lightJobDoneAt.getTime() - row.lightJobStartedAt.getTime(),
          )
        : null,
    lightJobPending:
      row.lightJobStartedAt !== null && row.lightJobDoneAt === null,
    lightJobOk: row.lightJobOk,
    // While the insurance queue is still trying, the recorded
    // daemon failure codes are not a final failure and are not
    // shown as one; they surface (joined with the queue's own
    // code) only once the voice has actually failed.
    voiceFailReason:
      row.voiceState === "failed" ? (row.voiceFailReason ?? null) : null,
    // Stored class wins; on rows saved before the column the
    // class follows deterministically from the (stored or
    // stamp-derived) route, so old fast/choice replies still
    // read as pinned. Status is only ever the reported one.
    voiceCacheClass:
      row.voiceCacheClass ??
      (row.voiceRequested ? voiceCacheClassForRoute(route) : null),
    voiceCacheStatus: row.voiceCacheStatus ?? null,
    // insurance only on enqueue → claim → complete; a daemon
    // success (settled stamp, no queue stamps) reads daemon,
    // including on rows stored before this judgement existed
    voicePath: voicePathForRow(row),
  };
}

// Voice for a reply (only when the toggle was on at send time):
// state none/pending/ready/failed, the audio total once known
// (1 on the normal one-shot path), and the saved audio rows in
// playback order. The client keeps the bubble on "…" until the
// audio starts playing; on "failed" it reads the reply (or, for
// older multi-chunk rows, the unplayed part) with the device voice.
const talkVoiceOut = z.object({
  state: z.enum(["none", "pending", "ready", "failed"]),
  total: z.number().nullable(),
  chunks: z.array(
    z.object({
      seq: z.number(),
      text: z.string(),
      url: z.string(),
    }),
  ),
});

const talkReplyOut = z.object({
  state: z.enum(["pending", "done", "failed", "none"]),
  reply: z.string().nullable(),
  // true from the agent's pre-operation approval report until
  // the operation returns and the agent clears it (or the
  // final reply / failure arrives); the client shows the
  // guidance window only once the report is several seconds
  // old, and closes it the moment the report clears
  awaitingApproval: z.boolean(),
  // when the report was first made, and the server's clock at
  // read time: the client measures the grace period as
  // serverNow − awaitingApprovalAt, so reopening the page (or a
  // slow first poll) never restarts the grace period
  awaitingApprovalAt: z.string().nullable(),
  // the standing report is for a HomeKit light operation
  // inside this talk: the client uses the 15-second light
  // grace instead of the plain 5 seconds (see
  // LIGHT_APPROVAL_GRACE_MS in client/src/App.tsx)
  awaitingApprovalLight: z.boolean(),
  serverNow: z.string(),
  voice: talkVoiceOut,
  timings: talkTimingsOut.nullable(),
  // Ambiguous chat light request awaiting the user's pick:
  // on/off is known, the target circuit is not, so the page
  // shows the choice window (all / bed / sofa / floor / main
  // / cancel) instead of anyone guessing. Null otherwise.
  // Carried here and in getPendingTalk so reopening the page
  // resumes the window from stored state.
  lightChoice: z
    .object({
      targetOn: z.boolean(),
      expiresAt: z.string(),
    })
    .nullable(),
});

// The stored light choice as the client sees it, only while
// the request is still pending and unexpired.
function lightChoiceOf(
  row: TalkRequestRow,
): { targetOn: boolean; expiresAt: string } | null {
  if (
    row.state !== "pending" ||
    row.lightChoiceTargetOn === null ||
    !row.lightChoiceExpiresAt ||
    Date.now() > row.lightChoiceExpiresAt.getTime()
  ) {
    return null;
  }
  return {
    targetOn: row.lightChoiceTargetOn,
    expiresAt: row.lightChoiceExpiresAt.toISOString(),
  };
}

const NO_VOICE = { state: "none" as const, total: null, chunks: [] };

// Voice snapshot for one talk request: state/total plus the saved
// audio rows (blob URLs) in playback order — one row for the
// whole reply on the normal path. Shared by getTalkReply
// (polling) and getPendingTalk (resuming a reply's voice after
// the page was reloaded before it could be heard). No server
// invalidation rides along (policy note above): the waiting
// page's talkReply long poll reads this snapshot itself.
async function loadVoiceSnapshot(
  ctx: Ctx,
  row: TalkRequestRow,
  state: TalkRequestRow["voiceState"],
) {
  if (state === "none") return NO_VOICE;
  const db = ctx.db<typeof schema>();
  const chunkRows = await db
    .select()
    .from(schema.talkVoiceChunks)
    .where(eq(schema.talkVoiceChunks.requestId, row.id))
    .orderBy(asc(schema.talkVoiceChunks.seq));
  return {
    state,
    total: row.voiceTotal,
    chunks: await Promise.all(
      chunkRows.map(async (chunk) => ({
        seq: chunk.seq,
        text: chunk.text,
        url: await ctx.blobs.getUrl(chunk.blobKey),
      })),
    ),
  };
}

// Approval-report timing for the client: when the agent's one
// pre-operation report was first made, plus the server's clock
// now. The grace period before the guidance window opens is
// measured between these two server timestamps, never from
// when a client happened to poll or reopen the page.
// awaitingApprovalLight rides along so a light operation
// inside a talk gets the 15-second light grace; it is only
// true while that report actually stands.
function approvalTiming(row: {
  awaitingApproval: boolean;
  awaitingApprovalAt: Date | null;
  awaitingApprovalLight: boolean;
}): {
  awaitingApprovalAt: string | null;
  awaitingApprovalLight: boolean;
  serverNow: string;
} {
  return {
    awaitingApprovalAt: row.awaitingApprovalAt
      ? row.awaitingApprovalAt.toISOString()
      : null,
    awaitingApprovalLight: row.awaitingApproval && row.awaitingApprovalLight,
    serverNow: new Date().toISOString(),
  };
}


// ---------- split light reads (config / room / job) ----------
// The client keeps three small queries instead of one combined
// ["lights"] query: config changes only when settings/links/
// accessories change, room only when a circuit flips, and the
// job payload (the only one long-polled while an agent job
// runs) is
// just the running job, its approval report, and the last
// result. A toggle therefore never refetches the accessory
// list, and a job long poll never re-renders the whole window.
const lightConfigOut = z.object({
  available: z.boolean(),
  realLink: z.boolean(),
  syncEnabled: z.boolean(),
  syncIntervalMin: z.number(),
  lastSyncAt: z.string().nullable(),
  circuits: z.array(
    z.object({
      circuit: circuitSchema,
      links: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          room: z.string().nullable(),
        }),
      ),
    }),
  ),
  accessories: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      room: z.string().nullable(),
      kind: z.string().nullable(),
      isOn: z.boolean().nullable(),
      reachable: z.boolean().nullable(),
    }),
  ),
  accessoriesUpdatedAt: z.string().nullable(),
});

const lightRoomOut = z.object({
  available: z.boolean(),
  bed: z.boolean(),
  sofa: z.boolean(),
  floor: z.boolean(),
  main: z.boolean(),
});

const lightJobOut = z.object({
  available: z.boolean(),
  serverNow: z.string(),
  pending: z
    .object({
      requestId: z.number(),
      kind: z.enum(["discover", "set", "sync"]),
      circuit: circuitSchema.nullable(),
      // background automatic sync: no approval guidance window
      auto: z.boolean(),
      awaitingApproval: z.boolean(),
      awaitingApprovalAt: z.string().nullable(),
      // job round-trip stamps for the diagnostic readout
      // (start → approval report → command return); spans
      // are computed in loadLightJob, null until measured
      startedAt: z.string(),
      approvalClearedAt: z.string().nullable(),
      startToApprovalMs: z.number().nullable(),
      approvalToClearMs: z.number().nullable(),
    })
    .nullable(),
  lastResult: z
    .object({
      requestId: z.number(),
      kind: z.enum(["discover", "set", "sync"]),
      circuit: circuitSchema.nullable(),
      // background automatic sync, told apart from a manual
      // job in the timings readout
      auto: z.boolean(),
      ok: z.boolean().nullable(),
      note: z.string().nullable(),
      at: z.string().nullable(),
      startedAt: z.string(),
      approvalReportedAt: z.string().nullable(),
      approvalClearedAt: z.string().nullable(),
      finishedAt: z.string().nullable(),
      startToApprovalMs: z.number().nullable(),
      approvalToClearMs: z.number().nullable(),
      startToFinishMs: z.number().nullable(),
    })
    .nullable(),
});

// Measured spans of one light job for the diagnostic
// readout: start → approval report (agent round trip to
// the HomeKit command), report → clear (the command
// itself, including any permission-card wait), start →
// result save (the whole button-route round trip). Null
// wherever an end has not happened; never estimated.
function lightJobSpans(row: LightRequestRow): {
  startToApprovalMs: number | null;
  approvalToClearMs: number | null;
  startToFinishMs: number | null;
} {
  const start = row.createdAt.getTime();
  const span = (from: number, to: Date | null) =>
    to === null ? null : Math.max(0, to.getTime() - from);
  return {
    startToApprovalMs: span(start, row.awaitingApprovalAt),
    approvalToClearMs:
      row.awaitingApprovalAt && row.approvalClearedAt
        ? Math.max(
            0,
            row.approvalClearedAt.getTime() -
              row.awaitingApprovalAt.getTime(),
          )
        : null,
    startToFinishMs: span(start, row.finishedAt),
  };
}

async function loadLightConfig(
  ctx: Ctx,
): Promise<z.infer<typeof lightConfigOut>> {
  if (!isOwnerViewer(ctx)) {
    return {
      available: false,
      realLink: false,
      syncEnabled: false,
      syncIntervalMin: 5,
      lastSyncAt: null,
      circuits: CIRCUITS.map((circuit) => ({ circuit, links: [] })),
      accessories: [],
      accessoriesUpdatedAt: null,
    };
  }
  const db = ctx.db<typeof schema>();
  const settings = await loadLightSettings(ctx);
  const links = await db.select().from(schema.lightLinks);
  const accessories = await db
    .select()
    .from(schema.homekitAccessories)
    .orderBy(schema.homekitAccessories.roomName, schema.homekitAccessories.name);
  return {
    available: true,
    realLink: settings.realLink,
    syncEnabled: settings.syncEnabled,
    syncIntervalMin: settings.syncIntervalMin,
    lastSyncAt: settings.lastSyncAt
      ? settings.lastSyncAt.toISOString()
      : null,
    circuits: CIRCUITS.map((circuit) => ({
      circuit,
      links: links
        .filter((l) => l.circuit === circuit)
        .map((l) => ({ id: l.id, name: l.accessoryName, room: l.roomName })),
    })),
    accessories: accessories.map((a) => ({
      id: a.id,
      name: a.name,
      room: a.roomName,
      kind: a.kind,
      isOn: a.isOn,
      reachable: a.reachable,
    })),
    accessoriesUpdatedAt: accessories[0]
      ? accessories[0].updatedAt.toISOString()
      : null,
  };
}

async function loadLightRoom(
  ctx: Ctx,
): Promise<z.infer<typeof lightRoomOut>> {
  if (!isOwnerViewer(ctx)) {
    return { available: false, bed: true, sofa: true, floor: true, main: true };
  }
  const settings = await loadLightSettings(ctx);
  return {
    available: true,
    bed: settings.bedOn,
    sofa: settings.sofaOn,
    floor: settings.floorOn,
    main: settings.mainOn,
  };
}

async function loadLightJob(ctx: Ctx): Promise<z.infer<typeof lightJobOut>> {
  const serverNow = new Date().toISOString();
  if (!isOwnerViewer(ctx)) {
    return { available: false, serverNow, pending: null, lastResult: null };
  }
  const db = ctx.db<typeof schema>();
  const pending = await loadPendingLight(ctx);
  const finished = await db
    .select()
    .from(schema.lightRequests)
    .orderBy(desc(schema.lightRequests.id))
    .limit(1);
  const last = finished[0];
  return {
    available: true,
    serverNow,
    pending: pending
      ? {
          requestId: pending.id,
          kind: pending.kind,
          circuit: pending.circuit,
          auto: pending.auto,
          awaitingApproval: pending.awaitingApproval,
          awaitingApprovalAt: pending.awaitingApprovalAt
            ? pending.awaitingApprovalAt.toISOString()
            : null,
          startedAt: pending.createdAt.toISOString(),
          approvalClearedAt: pending.approvalClearedAt
            ? pending.approvalClearedAt.toISOString()
            : null,
          startToApprovalMs: lightJobSpans(pending).startToApprovalMs,
          approvalToClearMs: lightJobSpans(pending).approvalToClearMs,
        }
      : null,
    lastResult:
      last && last.state !== "pending"
        ? {
            requestId: last.id,
            kind: last.kind,
            circuit: last.circuit,
            auto: last.auto,
            ok: last.ok,
            note: last.note,
            at: last.updatedAt ? last.updatedAt.toISOString() : null,
            startedAt: last.createdAt.toISOString(),
            approvalReportedAt: last.awaitingApprovalAt
              ? last.awaitingApprovalAt.toISOString()
              : null,
            approvalClearedAt: last.approvalClearedAt
              ? last.approvalClearedAt.toISOString()
              : null,
            finishedAt: last.finishedAt
              ? last.finishedAt.toISOString()
              : null,
            ...lightJobSpans(last),
          }
        : null,
  };
}



// Long-poll change key for the light job (policy note):
// pending identity + approval report, and the last result;
// never serverNow. Waiting = a job is pending.
function lightJobSignature(snapshot: z.infer<typeof lightJobOut>): string {
  return JSON.stringify([
    snapshot.available,
    snapshot.pending?.requestId ?? null,
    snapshot.pending?.kind ?? null,
    snapshot.pending?.circuit ?? null,
    snapshot.pending?.auto ?? null,
    snapshot.pending?.awaitingApproval ?? null,
    snapshot.pending?.awaitingApprovalAt ?? null,
    snapshot.pending?.approvalClearedAt ?? null,
    snapshot.lastResult?.requestId ?? null,
    snapshot.lastResult?.ok ?? null,
    snapshot.lastResult?.note ?? null,
    snapshot.lastResult?.at ?? null,
    snapshot.lastResult?.finishedAt ?? null,
  ]);
}

// ---------- direct inference + reply save / voice queue ----------

// Plain operation requests that must never be answered by direct
// inference claiming it acted: a deterministic guard in front of
// the structured judgement, so even a misjudged inference call
// cannot swallow "turn the light on". False positives only cost
// the slower agent route; false negatives are what this prevents.
const TOOL_REQUEST_HINT =
  /(つけて|消して|オンにして|オフにして|調べて|検索して|覚えて|思い出して|ホームキット|homekit|turn (on|off)|switch (on|off)|search for|look up|remember that)/i;

// One structured inference call both routes and (for plain chat)
// answers. needsTools=true must come with reply=null (see
// directTalkPrompt), so a routed request never also yields a
// direct reply to save.
const directTalkOut = z.object({
  needsTools: z.boolean(),
  reply: z.string().trim().min(1).max(300).nullable(),
});

interface ReplyAudio {
  bytes: Uint8Array;
  contentType: VoiceContentType;
}

// Main route: generate the whole reply's audio in one
// privileged TTS call (server/src/privileged.ts; generic
// contract, no product named), whose first leg is the
// resident daemon over its Unix socket — the request itself
// is the daemon's instant detection, so no agent spawn or
// polling hook sits between the reply and its audio. Only
// ever reached after the owner check in talkToCharacter, or
// from the nonce-authenticated saveAgentReply callback for a
// request the owner created — never for non-owners or shared
// copies. Any failure (daemon unreachable, generation failed,
// timeout, invalid audio) returns audio=null with the stage
// code(s); the caller then enqueues the insurance queue (when
// configured) or saves the reply alone for the device-voice
// fallback. The stamps bracket the actual call, so ttsMs is
// measured, never estimated. Generation runs server-side at
// save time, so it completes whether or not the page stays
// open; reopening resumes from the saved state instead of
// generating again.
async function generateReplyVoice(
  ctx: Ctx,
  args: { lang: Lang; replyText: string; cacheClass: VoiceCacheClass },
): Promise<{
  audio: ReplyAudio | null;
  failReason: string | null;
  // pinned/transient hit/miss or bypass as reported by the
  // daemon/wrapper; null when unreported (old daemon) or the
  // generation failed — never inferred from duration
  cacheStatus: VoiceCacheStatus | null;
  ttsStartedAt: Date;
  ttsDoneAt: Date;
}> {
  const ttsStartedAt = new Date();
  let audio: ReplyAudio | null = null;
  let failReason: string | null = null;
  let cacheStatus: VoiceCacheStatus | null = null;
  try {
    const result = await ctx.executePrivileged(
      contracts.synthesizeHomeVoice,
      {
        lang: args.lang,
        text: args.replyText,
        cacheClass: args.cacheClass,
      },
    );
    if (result.ok && result.audioBase64 && result.contentType) {
      const bytes = decodeBase64(result.audioBase64);
      if (
        bytes &&
        bytes.length >= 100 &&
        bytes.length <= VOICE_MAX_AUDIO_BYTES &&
        looksLikeAudio(bytes, result.contentType)
      ) {
        audio = { bytes, contentType: result.contentType };
        cacheStatus = result.cacheStatus ?? null;
      } else {
        failReason = "invalid-audio";
      }
    } else {
      // keep the stage code (socket-unreachable / …) so
      // the diagnostic readout can tell a generation failure
      // apart from a playback failure instead of guessing
      failReason = result.detail ?? result.reason;
    }
  } catch {
    audio = null;
    failReason = "error";
  }
  return {
    audio,
    failReason,
    cacheStatus: audio ? cacheStatus : null,
    ttsStartedAt,
    ttsDoneAt: new Date(),
  };
}

// Save one talk reply exactly once. When voice was requested,
// the privileged TTS (resident daemon over its socket) first
// generates the whole reply here — one call, never chunked —
// even when the insurance worker is configured: queueing
// first would put the supervisor/agent round trip back in
// front of every reply. Success saves reply + audio in this
// one save (voice_state="ready"). Only a privileged-TTS
// failure/unreachable enqueues the authenticated insurance
// queue (voice_state="pending" with its deadline) for the
// supervisor/agent path to claim and write back later, and
// only when a worker is configured; otherwise the reply is
// saved alone for the device-voice fallback. Usable audio
// supplied by an older agent callback is stored as-is and
// skips both. Insert the character
// message, store any audio blob/chunk, and flip the request to
// done in the same save. Shared by the direct-inference route
// and saveAgentReply
// so the two routes cannot drift or double-save: a request that
// is already done is left untouched. A reply arriving after the
// timeout marked the request failed is still saved, so the
// result of something the agent did (e.g. switching a light) is
// never lost; only its audio is dropped when a newer talk has
// superseded it.
async function saveTalkReplyOnce(
  ctx: Ctx,
  args: {
    requestId: number;
    replyText: string;
    agentMs?: number | null;
    ttsMs?: number | null;
    inferenceStartedAt?: Date | null;
    inferenceDoneAt?: Date | null;
    // route that produced this reply, for the per-route
    // timings readout; omitted keeps the stored route (the
    // agent route stamps its own at spawn time)
    route?: TalkRoute;
    suppliedAudio?: ReplyAudio | null;
    // resolves when the privileged-TTS warmup started at send
    // time finished; awaited before generating so a daemon /
    // resident-TTS cold start overlaps the reply instead of
    // serialising after it
    beforeVoice?: Promise<unknown> | null;
    // Who is saving decides the notification (policy note):
    // a foreground caller (direct inference, chat-light
    // fast/choice, the cancel pick, the button-light
    // on/off lines) passes true and the reply key is invalidated
    // (with the history key too, except the history-less
    // button route, which has no history row to refresh);
    // the
    // background-agent write-back (saveAgentReply) passes
    // false and sends nothing — the page's talkReply long
    // poll observes the save and locally refetches the
    // history. Required, so a new caller must choose a side.
    notify: boolean;
  },
): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.talkRequests)
    .where(eq(schema.talkRequests.id, args.requestId));
  const row = rows[0];
  if (!row || row.state === "done") return false;
  const replyText = args.replyText.trim().slice(0, 300);
  let audio: ReplyAudio | null = args.suppliedAudio ?? null;
  let ttsStartedAt: Date | null = null;
  let ttsDoneAt: Date | null = null;
  let voiceFailReason: string | null = null;
  // Cache class from the route (fast/choice = pinned fixed
  // phrase, inference/agent = transient ordinary reply).
  // The agent route stamps its route at spawn time, so fall
  // back to the stored route; a reply whose route is somehow
  // unknown is transient — the bounded class is the safe
  // default, never the unlimited one.
  const voiceCacheClass: VoiceCacheClass =
    voiceCacheClassForRoute(args.route ?? row.route) ?? "transient";
  let voiceCacheStatus: VoiceCacheStatus | null = null;
  // Daemon route first, always: generate here before any
  // queueing (see the header comment for why the order
  // matters). Supplied audio (older agent) skips generation —
  // it is already here. Only a generation failure enqueues
  // the insurance queue, and only when a worker is configured.
  let enqueueVoice = false;
  if (row.voiceRequested && !audio) {
    if (args.beforeVoice) await args.beforeVoice.catch(() => undefined);
    const generated = await generateReplyVoice(ctx, {
      lang: row.lang,
      replyText,
      cacheClass: voiceCacheClass,
    });
    audio = generated.audio;
    voiceFailReason = generated.failReason;
    voiceCacheStatus = generated.cacheStatus;
    ttsStartedAt = generated.ttsStartedAt;
    ttsDoneAt = generated.ttsDoneAt;
    enqueueVoice = !audio && isVoiceWorkerConfigured();
  }
  if (audio) {
    // a newer send superseded this reply's audio
    const latest = await db
      .select({ id: schema.talkRequests.id })
      .from(schema.talkRequests)
      .orderBy(desc(schema.talkRequests.id))
      .limit(1);
    if (latest[0]?.id !== row.id) audio = null;
  }
  const now = new Date();
  // History-less button-light line: no character message
  // is saved (the toggle must not add to the chat history);
  // the fixed line is stored on the talk row itself
  // (reply_text) and reply_message_id stays null. Every
  // other part of this save — daemon generation above, the
  // insurance enqueue below, the audio chunk, the timings —
  // is the chat path unchanged.
  const historyless = isButtonLightRoute(args.route ?? row.route);
  const inserted = historyless
    ? []
    : await db
        .insert(schema.chatMessages)
        .values({ role: "character", text: replyText, createdAt: now })
        .returning({ id: schema.chatMessages.id });
  if (audio) {
    const ext = VOICE_CONTENT_TYPES[audio.contentType];
    const blobKey = `talk-voice/${row.id}/0.${ext}`;
    await ctx.blobs.put(blobKey, audio.bytes, {
      contentType: audio.contentType,
    });
    await db.insert(schema.talkVoiceChunks).values({
      requestId: row.id,
      seq: 0,
      text: replyText,
      blobKey,
      contentType: audio.contentType,
    });
  }
  await db
    .update(schema.talkRequests)
    .set({
      state: "done",
      replyMessageId: inserted[0]?.id ?? null,
      replyText: historyless ? replyText : row.replyText,
      // the result is back: the approval guidance window closes
      awaitingApproval: false,
      awaitingApprovalLight: false,
      // a saved reply ends any light-choice wait with it
      lightChoiceTargetOn: null,
      lightChoiceExpiresAt: null,
      voiceTotal: audio || enqueueVoice ? 1 : row.voiceTotal,
      voiceState: !row.voiceRequested
        ? ("none" as const)
        : audio
          ? ("ready" as const)
          : enqueueVoice
            ? ("pending" as const)
            : ("failed" as const),
      voiceUpdatedAt: row.voiceRequested ? now : row.voiceUpdatedAt,
      // On enqueue the daemon failure codes are kept (not
      // shown as a final failure while pending — see
      // talkTimings) so an insurance failure can report both
      // legs; success clears them.
      voiceFailReason: audio ? null : voiceFailReason,
      // two-class cache record: class always (when voice was
      // requested) so the insurance claim can hand it on;
      // status only as reported — on enqueue it stays null
      // until the insurance complete reports its own, and
      // supplied audio (older agent) stays unmeasured
      voiceCacheClass: row.voiceRequested
        ? voiceCacheClass
        : row.voiceCacheClass,
      voiceCacheStatus: audio
        ? voiceCacheStatus
        : row.voiceCacheStatus,
      // the insurance queue entry, stamped with the reply save
      // itself so the worker wait is measured from the moment
      // the request became claimable; cleared claim state,
      // fresh attempts. On the daemon route these stay null:
      // there was no queue, and the TTS stamps carry the time.
      voiceRequestedAt: enqueueVoice ? now : row.voiceRequestedAt,
      voiceDeadlineAt: enqueueVoice
        ? new Date(now.getTime() + VOICE_WORKER_DEADLINE_MS)
        : row.voiceDeadlineAt,
      voiceClaimedAt: enqueueVoice ? null : row.voiceClaimedAt,
      voiceClaimExpiresAt: enqueueVoice ? null : row.voiceClaimExpiresAt,
      voiceClaimId: enqueueVoice ? null : row.voiceClaimId,
      voiceAttempts: enqueueVoice ? 0 : row.voiceAttempts,
      // audio-settled stamp for the settled → playback span.
      // Stamped here on a daemon success and by
      // completeVoiceRequest on an insurance write-back, so
      // it is not evidence either path ran; the path is read
      // from the queue stamps (voicePathForRow). Kept on
      // purpose — deleting it would lose the settled span.
      voiceCompletedAt: audio ? now : row.voiceCompletedAt,
      // measured stage stamps for the timings split; fields this
      // route did not measure stay null (never estimated)
      inferenceStartedAt:
        args.inferenceStartedAt ?? row.inferenceStartedAt,
      inferenceDoneAt: args.inferenceDoneAt ?? row.inferenceDoneAt,
      ttsStartedAt: ttsStartedAt ?? row.ttsStartedAt,
      ttsDoneAt: ttsDoneAt ?? row.ttsDoneAt,
      replySavedAt: now,
      route: args.route ?? row.route,
      agentMs: args.agentMs ?? row.agentMs,
      ttsMs: args.ttsMs ?? row.ttsMs,
      updatedAt: now,
    })
    .where(eq(schema.talkRequests.id, row.id));
  // Notification by caller's side (policy note above):
  // foreground saves invalidate talkReply + chatHistory as
  // one event; the background-agent write-back sends
  // nothing and the waiting page's talkReply long poll
  // observes the saved reply/voice, then locally refetches
  // the history. Either way getChatHistory masks the reply
  // as "…" until playback actually starts, so the words
  // never surface before they are heard. The history-less
  // button line invalidates talkReply only: there is no
  // history row, so a chatHistory invalidation would only
  // refetch an unchanged window.
  if (args.notify) {
    if (historyless) invalidateTalkReply(ctx, row.id);
    else invalidateTalkReplyAndHistory(ctx, row.id);
  }
  return true;
}

// ---------- chat light requests: fast route + choice route ----------
//
// Why two routes: a chat light request used to travel the
// whole background-agent conversation route (spawn, judgement,
// list/name resolution, operate, reply wording, callback),
// and that round trip — not the HomeKit command itself — was
// the measured bottleneck. Measured on the real setup: one
// batched home.accessory.set steps call for 2 lights averaged
// ~2.00s, while the same two lights as separate calls
// averaged ~4.79s, and one accessory list fetch averaged
// ~2.85s on its own. So when the message deterministically
// names exactly one target circuit (or all) and on/off, the
// fast route below skips inference and the agent's
// conversational judgement entirely: flip the room circuit,
// and when real link is on with linked lights, start the
// same minimal light job the light button starts (saved
// accessory ids, one steps call, name+room fallback only for
// missing/stale ids — see prompts.ts), then save a short
// reply that never claims the real lights finished before
// they did. When on/off is clear but the target is not
// ("電気つけて", several targets named), guessing which
// light the user meant could switch the wrong real light, so
// nobody guesses: the choice route stores the wait in the DB
// and the page shows a pick window (all / bed / sofa / floor
// / main / cancel); the pick then runs this same fast route.
// Anything that is not clearly a simple light on/off (state
// checks, scenes, dimming/colour, other devices, memory/web,
// mixed on+off, unclear wording) returns null here and keeps
// the existing inference/agent routing, so a reply never
// claims an operation that did not happen.

type ChatLightTarget = LightCircuit | "all";
type ChatLightParse =
  | { kind: "fast"; target: ChatLightTarget; on: boolean }
  | { kind: "choice"; on: boolean }
  | null;

// How long a stored light choice stays pickable. Long enough
// to close and reopen the page; past it the choice is dead
// and must not operate anything.
const LIGHT_CHOICE_TTL_MS = 10 * 60 * 1000;

const CHAT_LIGHT_GUARD =
  /(エアコン|テレビ|鍵|カーテン|音楽|シーン|暖房|冷房|除湿|加湿|空気清浄|扇風機|換気|お風呂|給湯|明るく|暗く|明るさ|調光|色を|色に|暖色|寒色|調べて|検索|覚えて|思い出|教えて|天気|ニュース|メール|予定|ついてる|ついてます|ついている|点いてる|消えてる|消えている|状態|つけないで|消さないで|つけない|消さない|air ?condition|television|\btv\b|lock|curtain|music|scene|heater|\bfan\b|dim|brighten|brightness|colou?r|warmer|cooler|search|look up|remember|weather|news|email|calendar|don't turn|do not turn|never turn|is the|are the|on or off)/i;

function parseChatLightRequest(message: string): ChatLightParse {
  const text = message.trim();
  // A long message is almost never just "switch one light";
  // let the agent route read it whole instead of acting on a
  // fragment and silently dropping the rest.
  if (text.length > 80 || CHAT_LIGHT_GUARD.test(text)) return null;
  const on =
    /(つけて|点けて|つけてもら|つけてくれ|つけてほしい|つけといて|点けといて|オンにして|オンにし|オンでお願い|点灯して|点灯お願い)/.test(
      text,
    ) ||
    /(電気|ライト|照明|明かり|ランプ)を?入れて/.test(text) ||
    /\b(turn|switch|put)\b[^.?!]*\bon\b/i.test(text) ||
    /\blights? on\b/i.test(text);
  const off =
    /(消して|けして|消してもら|消してほしい|消しといて|オフにして|オフにし|オフでお願い|消灯して|消灯お願い)/.test(
      text,
    ) ||
    /(電気|ライト|照明|明かり|ランプ)を?切って/.test(text) ||
    /\b(turn|switch|put)\b[^.?!]*\boff\b/i.test(text) ||
    /\blights? off\b/i.test(text);
  // No clear on/off, or both ("bed on, sofa off" — the choice
  // window cannot express that either): not this route.
  if (on === off) return null;
  const targets = new Set<LightCircuit>();
  if (
    /(ベッドライト|ベッドサイド|ベッドの(電気|ライト|照明|ランプ|明かり|灯り)|bedside|bed (light|lamp))/i.test(
      text,
    )
  )
    targets.add("bed");
  if (
    /(ソファーライト|ソファーの?(電気|ライト|照明|ランプ|明かり|灯り)|ソファ(電気|ライト|照明|ランプ)|sofa (light|lamp)|couch (light|lamp))/i.test(
      text,
    )
  )
    targets.add("sofa");
  if (
    /(フロアランプ|フロアライト|フロアの(電気|ライト|照明|ランプ|明かり|灯り)|スタンドライト|floor (lamp|light)|standing lamp)/i.test(
      text,
    )
  )
    targets.add("floor");
  // 照明 on its own names the main circuit (that is its
  // label); 照明 inside another circuit's phrase
  // (ベッドの照明 etc.) or in 全照明 does not.
  const withoutQualifiedShoumei = text
    .replace(/全照明/g, "")
    .replace(/(ベッド|ソファー?|フロア|天井|メイン)の?照明/g, "");
  const explicitMain =
    /(シーリングライト|天井の(電気|ライト|照明|明かり)|メイン(ライト|照明|の電気)|main light|ceiling light|overhead light)/i.test(
      text,
    );
  const bareShoumei = withoutQualifiedShoumei.includes("照明");
  if (explicitMain || bareShoumei) targets.add("main");
  const all =
    /(全部|全て|すべて|全照明|all (the )?lights|all of the lights|every light)/i.test(
      text,
    );
  const generic =
    /(電気|ライト|明かり|灯り|あかり|\blights?\b|\blamps?\b)/i.test(text);
  if (
    all &&
    (targets.size === 0 ||
      // "照明を全部消して": bare 照明 there is the generic
      // word, not the main circuit competing with "all"
      (targets.size === 1 && targets.has("main") && !explicitMain))
  ) {
    // "電気全部消して" is unambiguous; a bare "全部消して"
    // might mean more than lights, so it goes to the pick
    // window rather than switching everything on a guess.
    return generic || bareShoumei
      ? { kind: "fast", target: "all", on }
      : { kind: "choice", on };
  }
  if (targets.size === 1 && !all) {
    const [target] = [...targets];
    return target ? { kind: "fast", target, on } : null;
  }
  // Several targets named, or all-plus-a-target: conflicting,
  // so the user picks instead of the server guessing.
  if (targets.size > 0 || all) return { kind: "choice", on };
  // On/off with a generic light word but no circuit
  // ("電気つけて" / "turn the light off"): the choice route.
  // Without even a generic light word ("つけて" / "turn it
  // on") it may not be a light at all — the agent route.
  return generic ? { kind: "choice", on } : null;
}

type RealLightStatus =
  | "off"
  | "no-links"
  | "pending"
  | "busy"
  | "failed"
  | "unavailable";

// Start the real-light job for one circuit (or all) exactly
// as the light button does — same saved accessory ids, same
// one-steps-call prompt, same name+room fallback for
// missing/stale ids — shared by setRoomLight /
// setAllRoomLights and the chat fast route so the three can
// never drift. The room flip itself is the caller's; this
// only decides and starts the HomeKit side. Accessory ids go
// only into the agent instruction, never a client response.
async function spawnRealLightJob(
  ctx: Ctx,
  args: {
    settings: LightSettingsRow;
    target: ChatLightTarget;
    on: boolean;
  },
): Promise<{ realStatus: RealLightStatus; requestId: number | null }> {
  if (!args.settings.realLink) {
    return { realStatus: "off", requestId: null };
  }
  const db = ctx.db<typeof schema>();
  const links =
    args.target === "all"
      ? await db.select().from(schema.lightLinks)
      : await db
          .select()
          .from(schema.lightLinks)
          .where(eq(schema.lightLinks.circuit, args.target));
  // an accessory belongs to one circuit only, so the "all"
  // job cannot meet it twice; the de-duplication stays as a
  // belt-and-braces guard so a legacy or hand-edited row could
  // never set one light twice
  const seen = new Set<string>();
  const targets = links
    .filter((l) => {
      const key = l.accessoryId ?? `${l.accessoryName}\n${l.roomName ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((l) => ({
      name: l.accessoryName,
      room: l.roomName,
      accessoryId: l.accessoryId,
    }));
  if (targets.length === 0) {
    return { realStatus: "no-links", requestId: null };
  }
  if (await loadPendingLight(ctx)) {
    return { realStatus: "busy", requestId: null };
  }
  const { requestId, started } = await spawnLightJob(ctx, {
    kind: "set",
    circuit: args.target === "all" ? null : args.target,
    targetOn: args.on,
    expectsAction: "saveLightResult",
    prompt: (nonce, id) =>
      args.target === "all"
        ? lightSetAllPrompt({
            slug: SPACE_SLUG,
            nonce,
            requestId: id,
            on: args.on,
            targets,
          })
        : lightSetPrompt({
            slug: SPACE_SLUG,
            nonce,
            requestId: id,
            circuit: args.target,
            on: args.on,
            targets,
          }),
  });
  return {
    realStatus: started ? "pending" : "failed",
    requestId,
  };
}

const CHAT_LIGHT_LABEL: Record<Lang, Record<ChatLightTarget, string>> = {
  ja: {
    bed: "ベッドライト",
    sofa: "ソファーライト",
    floor: "フロアランプ",
    main: "照明",
    all: "全部の電気",
  },
  en: {
    bed: "the bed light",
    sofa: "the sofa light",
    floor: "the floor lamp",
    main: "the main light",
    all: "all the lights",
  },
};

// The short fixed line, shared by the chat fast/choice
// route and the light-button on/off toggles (same wording set,
// so the pinned cache holds one copy of each). The room
// flip has happened by
// the time this is saved; the real lights have not finished
// (pending), could not start (busy/failed), or were never
// asked (off/no-links) — the wording says exactly that and
// never claims the real side completed. A later real-side
// failure surfaces through the existing light-job result
// display, not by rewriting this reply.
function chatLightReply(
  lang: Lang,
  target: ChatLightTarget,
  on: boolean,
  realStatus: RealLightStatus,
): string {
  const label = CHAT_LIGHT_LABEL[lang][target];
  if (lang === "en") {
    const verb = on ? "turned on" : "turned off";
    switch (realStatus) {
      case "pending":
        return `I ${verb} ${label} in the room, and I'm switching the real lights now.`;
      case "busy":
        return `I ${verb} ${label} in the room. The real lights are busy with another operation, so try the light button again in a moment.`;
      case "failed":
        return `I ${verb} ${label} in the room, but I couldn't start switching the real lights.`;
      case "no-links":
        return `I ${verb} ${label} in the room (no real light is linked to it).`;
      default:
        return `I ${verb} ${label}.`;
    }
  }
  const verb = on ? "つけた" : "消した";
  switch (realStatus) {
    case "pending":
      return `${label}を${verb}よ。リアルの照明も今切り替えてるよ。`;
    case "busy":
      return `部屋の${label}は${verb}よ。リアルは今ほかの操作中だから、少し待ってから電気ボタンで試してね。`;
    case "failed":
      return `部屋の${label}は${verb}けど、リアルの操作を始められなかったよ。`;
    case "no-links":
      return `${label}を${verb}よ（リアルは紐づけがないから部屋だけだよ）。`;
    default:
      return `${label}を${verb}よ。`;
  }
}

interface ChatLightOutcome {
  room: { bed: boolean; sofa: boolean; floor: boolean; main: boolean };
  realStatus: RealLightStatus;
  lightJobRequestId: number | null;
  lightJobCircuit: LightCircuit | null;
}

// The fast route itself, shared by a uniquely-targeted chat
// message and a pick from the choice window: flip the room
// circuit(s) first — a chat switch must land in the room as
// well as on the real light, or the room lamp keeps showing
// the old state after "電気消して" (the reported mismatch);
// the room flips even with real link off or nothing linked,
// because the room circuit is what the user named — then
// start the minimal real-light job when real link + links
// call for it, then save the short reply
// (voice exactly as any other reply — generated at save,
// bubble/history masked until playback starts). Partial
// updates only: the caller returns the room/job snapshot
// for the page to seed its small queries from (no server
// room/job invalidation duplicating that seed), and the
// reply save itself is a foreground save, so it invalidates
// talkReply + chatHistory (saveTalkReplyOnce notify).
async function executeChatLight(
  ctx: Ctx,
  args: {
    requestId: number;
    target: ChatLightTarget;
    on: boolean;
    lang: Lang;
    // fast (unique target in the message) or choice (picked
    // from the window): same operation, different timings
    // route — the choice wait must not read as processing
    route: "chat-light-fast" | "chat-light-choice";
    beforeVoice?: Promise<unknown> | null;
  },
): Promise<ChatLightOutcome> {
  const db = ctx.db<typeof schema>();
  const settings = await loadLightSettings(ctx);
  const room = {
    bed: settings.bedOn,
    sofa: settings.sofaOn,
    floor: settings.floorOn,
    main: settings.mainOn,
  };
  if (args.target === "all") {
    room.bed = room.sofa = room.floor = room.main = args.on;
    await db
      .update(schema.lightSettings)
      .set({
        bedOn: args.on,
        sofaOn: args.on,
        floorOn: args.on,
        mainOn: args.on,
        updatedAt: new Date(),
      })
      .where(eq(schema.lightSettings.id, 1));
  } else {
    room[args.target] = args.on;
    await db
      .update(schema.lightSettings)
      .set({ ...circuitUpdate(args.target, args.on), updatedAt: new Date() })
      .where(eq(schema.lightSettings.id, 1));
  }
  // No server lights/room invalidation here: the action
  // result carries the room snapshot and the client seeds
  // its room query from it (applyChatLightOutcome), on both
  // the fast and the choice route, so the room flips at
  // once and one change never fires two refetches for the
  // room query (policy note above).
  const { realStatus, requestId: lightJobRequestId } =
    await spawnRealLightJob(ctx, {
      settings,
      target: args.target,
      on: args.on,
    });
  // Stamp the route and the real-light job on the talk row
  // before saving the reply (lightJobStamps below).
  await db
    .update(schema.talkRequests)
    .set({
      route: args.route,
      ...(await lightJobStamps(ctx, lightJobRequestId)),
    })
    .where(eq(schema.talkRequests.id, args.requestId));
  await saveTalkReplyOnce(ctx, {
    requestId: args.requestId,
    replyText: chatLightReply(args.lang, args.target, args.on, realStatus),
    route: args.route,
    beforeVoice: args.beforeVoice ?? null,
    // foreground route (fast / choice pick): notify
    notify: true,
  });
  return {
    room,
    realStatus,
    lightJobRequestId,
    lightJobCircuit: args.target === "all" ? null : args.target,
  };
}

// The real-light job stamps for a talk row, taken before
// the reply save: the reply (and its voice) can complete
// while the HomeKit job is still running, and the timings
// readout must keep that job's span open — started, not
// yet done — until its result save stamps the completion
// back (see stampTalkLightJobDone). A job that somehow
// already finished in the meantime (an instant failure) is
// stamped from its own row instead. Shared by the chat
// fast/choice route and the button-light on/off lines.
async function lightJobStamps(
  ctx: Ctx,
  lightJobRequestId: number | null,
): Promise<{
  lightJobId: number | null;
  lightJobStartedAt: Date | null;
  lightJobDoneAt: Date | null;
  lightJobOk: boolean | null;
}> {
  if (lightJobRequestId === null) {
    return {
      lightJobId: null,
      lightJobStartedAt: null,
      lightJobDoneAt: null,
      lightJobOk: null,
    };
  }
  const db = ctx.db<typeof schema>();
  const jobRows = await db
    .select()
    .from(schema.lightRequests)
    .where(eq(schema.lightRequests.id, lightJobRequestId));
  const job = jobRows[0];
  const finished = job && job.state !== "pending" ? job : null;
  return {
    lightJobId: lightJobRequestId,
    lightJobStartedAt: new Date(),
    lightJobDoneAt: finished
      ? (finished.finishedAt ?? finished.updatedAt ?? new Date())
      : null,
    lightJobOk: finished ? finished.ok : null,
  };
}

// The light button (electric window toggles, the "all"
// toggle, and the room lamp tap on the same toggle path)
// switched a circuit — or all — on or off with the voice
// on: speak the same deterministic fixed line the chat
// fast route saves, worded by the same chatLightReply
// from the realStatus the already-started real-light job
// returned (pending = real lights switching now, never
// claimed done; off = plain switch with real link off;
// no-links / busy / failed each say exactly that),
// through the same voice pipeline: a history-less talk
// row (route "button-light-on" / "button-light-off",
// user_message_id sentinel 0, the line in reply_text — no
// chat history rows either way) saved by saveTalkReplyOnce,
// so daemon generation at save with the pinned cache class,
// the insurance queue on failure, the device-voice
// fallback, the "…" bubble until playback starts, unheard
// resume, and the timings are all the chat handling
// unchanged. The caller has already saved the room flip
// and started the real-light job before calling this, so
// voice generation never delays either; the warmup the
// caller started at tap time overlaps them. Returns the
// talk row id for the page's talkReply wait, or null when
// the line could not be saved (the toggle itself already
// happened and is reported by the caller's own result).
async function saveButtonLightVoice(
  ctx: Ctx,
  args: {
    target: ChatLightTarget;
    on: boolean;
    lang: Lang;
    realStatus: RealLightStatus;
    lightJobRequestId: number | null;
    beforeVoice?: Promise<unknown> | null;
    startedAt: Date;
  },
): Promise<number | null> {
  const db = ctx.db<typeof schema>();
  const route: TalkRoute = args.on
    ? "button-light-on"
    : "button-light-off";
  let requestId: number | null = null;
  try {
    const rows = await db
      .insert(schema.talkRequests)
      .values({
        nonce: crypto.randomUUID(),
        state: "pending",
        // history-less: no user message exists for a button
        // toggle (sentinel, see schema.ts)
        userMessageId: 0,
        route,
        lang: args.lang,
        voiceRequested: true,
        voiceState: "pending",
        createdAt: args.startedAt,
        ...(await lightJobStamps(ctx, args.lightJobRequestId)),
      })
      .returning({ id: schema.talkRequests.id });
    requestId = rows[0]?.id ?? null;
    if (requestId === null) return null;
    // the newest fixed line supersedes any earlier reply's
    // audio, exactly as a new chat send does
    await pruneOldVoiceChunks(ctx, requestId);
    await saveTalkReplyOnce(ctx, {
      requestId,
      replyText: chatLightReply(
        args.lang,
        args.target,
        args.on,
        args.realStatus,
      ),
      route,
      beforeVoice: args.beforeVoice ?? null,
      // foreground toggle: notify talkReply (history-less,
      // so no chatHistory invalidation rides along)
      notify: true,
    });
    return requestId;
  } catch {
    // The room flip and any real-light job already happened;
    // a voice-save failure must not fail the toggle result.
    // Mark the row failed so no pending row lingers, and
    // let the page drop its "…" instead of waiting.
    if (requestId !== null) {
      await db
        .update(schema.talkRequests)
        .set({
          state: "failed",
          voiceState: "failed",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.talkRequests.id, requestId),
            eq(schema.talkRequests.state, "pending"),
          ),
        )
        .catch(() => undefined);
      invalidateTalkReply(ctx, requestId);
    }
    return null;
  }
}

// Response fields the chat light routes add to
// talkToCharacter / chooseTalkLight so the page can seed its
// room/job queries from the result alone (partial update —
// no refetch of config/history/task status, no reload).
const chatLightOutcomeOut = {
  room: z
    .object({
      bed: z.boolean(),
      sofa: z.boolean(),
      floor: z.boolean(),
      main: z.boolean(),
    })
    .nullable(),
  realStatus: z
    .enum(["off", "no-links", "pending", "busy", "failed", "unavailable"])
    .nullable(),
  lightJobRequestId: z.number().nullable(),
  lightJobCircuit: circuitSchema.nullable(),
};
const NO_CHAT_LIGHT_OUTCOME = {
  room: null,
  realStatus: null,
  lightJobRequestId: null,
  lightJobCircuit: null,
} as const;

// One confirmed circuit result from the background-agent chat
// route (saveAgentReply). The agent operated (or, with real
// link off / nothing linked, deliberately did not operate) the
// real side and reports per circuit whether that succeeded.
const agentLightResult = z.object({
  circuit: z.enum(["bed", "sofa", "floor", "main", "all"]),
  on: z.boolean(),
  ok: z.boolean(),
});

// Reflect the agent route's confirmed light results into the
// room circuits — the same room flip the fast/choice routes
// make, so every chat switch lands in the room whichever
// route handled it. Only ok=true entries flip anything: a
// failed / denied / unreachable real operation must not make
// the room look switched when it was not. Conflicting reports
// for one circuit cancel that circuit out (failure wins)
// rather than guessing. Partial update only: this is a
// background-agent write-back, so no server invalidation
// (policy note); the page refetches just its small room
// query when the talkReply long poll observes the reply
// landing (waitForTalkReply), so the flip shows without
// refetching anything else.
async function applyAgentLightResults(
  ctx: Ctx,
  results: z.infer<typeof agentLightResult>[] | undefined,
): Promise<void> {
  if (!results || results.length === 0) return;
  const byCircuit = new Map<string, { on: boolean; ok: boolean }>();
  for (const r of results) {
    const prev = byCircuit.get(r.circuit);
    if (prev && (prev.on !== r.on || prev.ok !== r.ok)) {
      byCircuit.set(r.circuit, { on: prev.on, ok: false });
    } else {
      byCircuit.set(r.circuit, { on: r.on, ok: r.ok });
    }
  }
  const update: Partial<LightSettingsRow> = {};
  // A per-circuit entry always wins over "all" for that
  // circuit — including ok=false, so an "all succeeded" plus
  // one circuit's failure never flips the failed circuit.
  // "all" fills in only the circuits with no entry of their own.
  const all = byCircuit.get("all");
  for (const circuit of CIRCUITS) {
    const r = byCircuit.get(circuit) ?? all;
    if (r?.ok) Object.assign(update, circuitUpdate(circuit, r.on));
  }
  if (Object.keys(update).length === 0) return;
  const db = ctx.db<typeof schema>();
  await loadLightSettings(ctx);
  await db
    .update(schema.lightSettings)
    .set({ ...update, updatedAt: new Date() })
    .where(eq(schema.lightSettings.id, 1));
}


// The reply text for a talk row: the history-less button
// line keeps it on the row (reply_text), every chat reply
// in its character message. One helper so the talk-reply
// read, the pending-talk resume, and the insurance
// claim/complete can never disagree about where the words
// live.
async function replyTextOfRow(
  ctx: Ctx,
  row: TalkRequestRow,
): Promise<string | null> {
  if (row.replyText) return row.replyText;
  if (row.replyMessageId === null) return null;
  const db = ctx.db<typeof schema>();
  const messages = await db
    .select()
    .from(schema.chatMessages)
    .where(eq(schema.chatMessages.id, row.replyMessageId));
  return messages[0]?.text ?? null;
}

// One talk-reply snapshot read (the getTalkReply body):
// owner check, timeout / voice-expiry sweeps, voice
// snapshot, timings. Split out so the action can re-read
// it on the long-poll check interval; each re-read
// re-sweeps, so a timeout flip during the hold is a
// signature change that returns at once.
async function loadTalkReply(
  ctx: Ctx,
  requestId: number,
): Promise<z.infer<typeof talkReplyOut>> {
  if (!isOwnerViewer(ctx))
    return {
      state: "none" as const,
      reply: null,
      awaitingApproval: false,
      awaitingApprovalAt: null,
      awaitingApprovalLight: false,
      serverNow: new Date().toISOString(),
      voice: NO_VOICE,
      timings: null,
      lightChoice: null,
    };
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.talkRequests)
    .where(eq(schema.talkRequests.id, requestId));
  const row = rows[0];
  if (!row)
    return {
      state: "none" as const,
      reply: null,
      awaitingApproval: false,
      awaitingApprovalAt: null,
      awaitingApprovalLight: false,
      serverNow: new Date().toISOString(),
      voice: NO_VOICE,
      timings: null,
      lightChoice: null,
    };
  if (row.state === "pending" && isTalkTimedOut(row)) {
    await db
      .update(schema.talkRequests)
      .set({
        state: "failed",
        awaitingApproval: false,
        lightChoiceTargetOn: null,
        lightChoiceExpiresAt: null,
        voiceState: row.voiceRequested ? "failed" : "none",
        updatedAt: new Date(),
      })
      .where(eq(schema.talkRequests.id, row.id));
    return {
      state: "failed" as const,
      reply: null,
      awaitingApproval: false,
      ...approvalTiming(row),
      voice: row.voiceRequested
        ? { state: "failed", total: row.voiceTotal, chunks: [] }
        : NO_VOICE,
      timings: talkTimings(row),
      lightChoice: null,
    };
  }
  // Voice deadline: a queued insurance request past its deadline
  // (or out of attempts) fails here as worker-timeout /
  // worker-failed, and a legacy reply saved without its audio
  // whose chunks never land fails past the old span — either
  // way the client falls back to the device voice instead of
  // speaking a stale reply late or waiting on "…" forever.
  let effectiveRow = row;
  if (row.state === "done" && row.voiceState === "pending") {
    effectiveRow = await expireVoiceRequestIfNeeded(ctx, row);
    if (
      effectiveRow.voiceState === "pending" &&
      !row.voiceRequestedAt
    ) {
      const since = Math.max(
        row.updatedAt?.getTime() ?? row.createdAt.getTime(),
        row.voiceUpdatedAt?.getTime() ?? 0,
      );
      if (Date.now() - since > VOICE_TIMEOUT_MS) {
        const now = new Date();
        const updated = await db
          .update(schema.talkRequests)
          .set({
            voiceState: "failed",
            voiceFailReason: row.voiceFailReason ?? "timeout",
            voiceUpdatedAt: now,
          })
          .where(eq(schema.talkRequests.id, row.id))
          .returning();
        effectiveRow = updated[0] ?? effectiveRow;
      }
    }
    // A failed voice state here (expiry flip above, or
    // saved earlier) is returned in this very read, so a
    // waiting long poll returns it as a signature change
    // and the page goes straight to the device-voice
    // fallback (history still masked until playback
    // starts). No notification either way (read-side
    // sweep, policy note).
  }
  const voiceState = effectiveRow.voiceState;
  // While the reply itself is still pending no audio can have
  // been saved yet (generation happens at the reply save),
  // so skip the audio/blob lookup and keep this read cheap.
  const voice =
    row.state === "pending"
      ? row.voiceRequested
        ? { state: "pending" as const, total: null, chunks: [] }
        : NO_VOICE
      : await loadVoiceSnapshot(ctx, effectiveRow, voiceState);
  if (
    row.state === "done" &&
    (row.replyMessageId !== null || row.replyText !== null)
  ) {
    return {
      state: "done" as const,
      reply: await replyTextOfRow(ctx, row),
      awaitingApproval: false,
      ...approvalTiming(row),
      voice,
      timings: talkTimings(effectiveRow),
      lightChoice: null,
    };
  }
  return {
    state: row.state,
    reply: null,
    awaitingApproval: row.state === "pending" && row.awaitingApproval,
    ...approvalTiming(row),
    voice,
    timings: talkTimings(effectiveRow),
    lightChoice: lightChoiceOf(row),
  };
}

// Waiting = the page still needs the next change: reply
// pending (approval report and light-choice wait ride
// inside it) or reply done with insurance voice pending.
function talkReplyWaitingSnapshot(
  snapshot: z.infer<typeof talkReplyOut>,
): boolean {
  return (
    snapshot.state === "pending" ||
    (snapshot.state === "done" && snapshot.voice.state === "pending")
  );
}

// Change key for the long poll: every field the page reacts
// to, never serverNow (it changes on every read and would
// end every hold at the first check). Timings contribute
// only their completion stamps, not derived spans.
function talkReplySignature(
  snapshot: z.infer<typeof talkReplyOut>,
): string {
  return JSON.stringify([
    snapshot.state,
    snapshot.reply,
    snapshot.awaitingApproval,
    snapshot.awaitingApprovalAt,
    snapshot.awaitingApprovalLight,
    snapshot.voice.state,
    snapshot.voice.total,
    snapshot.voice.chunks.length,
    snapshot.lightChoice?.targetOn ?? null,
    snapshot.lightChoice?.expiresAt ?? null,
    snapshot.timings?.replySavedAt ?? null,
    snapshot.timings?.voiceFailReason ?? null,
    snapshot.timings?.lightJobPending ?? null,
    snapshot.timings?.lightJobOk ?? null,
    snapshot.timings?.lightJobMs ?? null,
    snapshot.timings?.voiceClaimedAt ?? null,
  ]);
}

export const Actions = {
  talkToCharacter: defineAction({
    description:
      `${CHARACTER_NAME}（部屋に住むふわふわのキャラクター）への話しかけを受け取る。通常のおしゃべりは背景エージェントを起動せず、サーバー内の推論で直接返答を決める。音声オン時は送信時に特権TTSのウォームアップを開始し、返答保存の場でまず特権TTS（VM側常駐デーモンへのUnix socket依頼が本線）で返答全文を一括生成して返答文＋音声を1回で保存する。VM側音声キャッシュは2系統で、電気高速／選択経由の定型返答と照明ボタン点灯／消灯の定型文はpinned（無制限・追い出しなし）、通常の推論／エージェント返答はtransient（既定で最新200件まで）として区別して生成・記録する。特権TTSが失敗・到達不可の場合だけ、認証付き音声依頼キュー（保険）へ入れて監督経由のエージェントが claim→生成→complete/fail で拾えるようにする（ワーカー未設定なら端末音声フォールバック）。電気のオン／オフ依頼は2ルートに分かれる：対象回路（ベッドライト／ソファーライト／フロアランプ／照明／全部）とオン／オフが文から一意に決まる場合は、推論も背景エージェントの会話判断も挟まず即時に部屋側を切り替え、リアル連動オンで紐づけがあれば電気ボタン経路と同じ保存済みaccessory_idで home.accessory.set のsteps一括ジョブを起動して短い返答を保存する（リアル完了前に完了とは言わない）。オン／オフは分かるが対象が特定できない・競合する場合は推測で操作せず、選択待ちをDBに残して画面に選択ウィンドウ（全部／各回路／やめる）を出させ、選択は chooseTalkLight が同じ高速処理で実行する。電気以外のツール依頼（記憶・Web・接続済みサービス・端末コマンド・状態確認・シーン等）は従来どおり所有者の背景エージェントへ回し、返答は saveAgentReply で書き戻される。背景エージェント経由で電気をオン／オフした場合も、確定した回路結果（saveAgentReply の lightResults、成功分だけ）が部屋側の電気に即時反映され、高速・選択・背景エージェントのどの経路でもチャット操作と部屋表示が食い違わない（リアル連動オフ／紐づけなしでも部屋回路名の依頼は部屋側を切り替え、失敗時は成功したように見せない）。発言はチャット履歴に保存される。所有者専用（非所有者・共有コピーでは推論も音声依頼も特権TTSも実行しない）。`,
    // privileged TTS (synthesize + warmup, the daemon main
    // route) is declared here and reached only after the
    // owner check below
    privileged: [contracts.synthesizeHomeVoice, contracts.warmupHomeVoice],
    request: z.object({
      // display language from the client's device language setting
      lang: langSchema,
      message: z.string().trim().min(1).max(200),
      // e.g. "2026年12月27日 14:43（昼）" — the client's local clock
      nowLabel: z.string().max(60).default(""),
      // e.g. "晴れ 12°" — current-location weather label, no place info
      weatherLabel: z.string().max(40).nullable().default(null),
      // voice toggle state at send time; off = no audio is generated
      voiceOn: z.boolean().default(false),
    }),
    response: z.object({
      status: z.enum(["pending", "busy", "unavailable", "failed"]),
      requestId: z.number().nullable(),
      // character-toned line for busy / unavailable; null otherwise
      // (the client words the failure line itself)
      message: z.string().nullable(),
      // ambiguous light request: the page shows the choice
      // window for this pick (also in getTalkReply /
      // getPendingTalk, so reopening resumes it)
      lightChoice: z
        .object({ targetOn: z.boolean(), expiresAt: z.string() })
        .nullable(),
      // fast light route outcome, for seeding the page's
      // room/job queries without a refetch; null otherwise
      ...chatLightOutcomeOut,
    }),
    async handler(ctx, args) {
      // Owner check first: inference, the agent, and the
      // privileged TTS below are all unreachable for non-owners
      // and shared copies.
      if (!isOwnerViewer(ctx)) {
        return {
          status: "unavailable" as const,
          requestId: null,
          message: MESSAGES[args.lang].talkOwnerOnly,
          lightChoice: null,
          ...NO_CHAT_LIGHT_OUTCOME,
        };
      }
      const pendingTalk = await loadPendingTalk(ctx, {
        excludeButtonLight: true,
      });
      if (pendingTalk && pendingTalk.lightChoiceTargetOn === null) {
        return {
          status: "busy" as const,
          requestId: null,
          message: MESSAGES[args.lang].talkBusy,
          lightChoice: null,
          ...NO_CHAT_LIGHT_OUTCOME,
        };
      }
      if (pendingTalk) {
        // A new send supersedes a still-unpicked light
        // choice: the old request fails and its stored choice
        // is cleared, so picking from a stale window can
        // never operate a light after the user moved on.
        const db0 = ctx.db<typeof schema>();
        await db0
          .update(schema.talkRequests)
          .set({
            state: "failed",
            awaitingApproval: false,
            lightChoiceTargetOn: null,
            lightChoiceExpiresAt: null,
            voiceState: pendingTalk.voiceRequested ? "failed" : "none",
            updatedAt: new Date(),
          })
          .where(eq(schema.talkRequests.id, pendingTalk.id));
        // foreground send superseding the old choice: the
        // old request's watcher closes its window at once
        invalidateTalkReply(ctx, pendingTalk.id);
      }
      // the send instant for the round-trip timings
      const sentAt = new Date();
      const db = ctx.db<typeof schema>();
      // Context: the last few saved turns, so the conversation
      // carries over between visits. Read before saving this
      // message, which the prompt carries separately. The same
      // history / time / weather / language / character setting
      // feeds both routes.
      const recent = await db
        .select()
        .from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id))
        .limit(8);
      const turns: TalkTurn[] = recent
        .reverse()
        .map((m) => ({ role: normaliseRole(m.role), text: m.text }));
      const inserted = await db
        .insert(schema.chatMessages)
        .values({ role: "user", text: args.message, createdAt: sentAt })
        .returning({ id: schema.chatMessages.id });
      const userMessageId = inserted[0]?.id;
      if (userMessageId === undefined) {
        return {
          status: "failed" as const,
          requestId: null,
          message: null,
          lightChoice: null,
          ...NO_CHAT_LIGHT_OUTCOME,
        };
      }
      const nonce = crypto.randomUUID();
      const requestRows = await db
        .insert(schema.talkRequests)
        .values({
          nonce,
          state: "pending",
          userMessageId,
          lang: args.lang,
          voiceRequested: args.voiceOn,
          voiceState: args.voiceOn ? "pending" : "none",
          createdAt: sentAt,
        })
        .returning({ id: schema.talkRequests.id });
      const requestId = requestRows[0]?.id;
      if (requestId === undefined) {
        return {
          status: "failed" as const,
          requestId: null,
          message: null,
          lightChoice: null,
          ...NO_CHAT_LIGHT_OUTCOME,
        };
      }
      // a new talk supersedes any earlier reply's audio
      await pruneOldVoiceChunks(ctx, requestId);
      // foreground send: the saved user message reaches an
      // open history window at once (the reply write-back
      // later is picked up by the talkReply long poll, which
      // locally refetches the history — policy note)
      invalidateKeys(ctx, [["chatHistory"]]);
      // Privileged-TTS warmup overlaps inference / the agent's
      // work whenever the voice is on — worker configured or
      // not, because the daemon route is tried first either
      // way — so a stopped daemon / resident TTS cold-starts
      // in parallel instead of serially after the reply. Voice
      // off: no warmup, no generation, no voice request.
      // Failure is silent (generation itself reports the stage
      // codes later; the insurance queue / device voice then
      // take over).
      // Chat light routing, decided deterministically before
      // any inference/agent judgement (see the two-route
      // comment at parseChatLightRequest): a unique target
      // runs the fast route below, an ambiguous target waits
      // for the user's pick, and everything else (null) keeps
      // the existing routing. The choice route warms nothing
      // up yet — the pick may come minutes later, and
      // chooseTalkLight warms up then.
      const chatLight = parseChatLightRequest(args.message);
      const warmup =
        args.voiceOn && chatLight?.kind !== "choice"
          ? ctx
              .executePrivileged(contracts.warmupHomeVoice, {})
              .catch(() => null)
          : null;
      if (chatLight?.kind === "fast") {
        try {
          const outcome = await executeChatLight(ctx, {
            requestId,
            target: chatLight.target,
            on: chatLight.on,
            lang: args.lang,
            route: "chat-light-fast",
            beforeVoice: warmup,
          });
          return {
            status: "pending" as const,
            requestId,
            message: null,
            lightChoice: null,
            ...outcome,
          };
        } catch {
          await db
            .update(schema.talkRequests)
            .set({
              state: "failed",
              awaitingApproval: false,
              voiceState: args.voiceOn ? "failed" : "none",
              updatedAt: new Date(),
            })
            .where(eq(schema.talkRequests.id, requestId));
          invalidateTalkReply(ctx, requestId);
          return {
            status: "failed" as const,
            requestId,
            message: null,
            lightChoice: null,
            ...NO_CHAT_LIGHT_OUTCOME,
          };
        }
      }
      if (chatLight?.kind === "choice") {
        // Store the wait; the page shows the pick window from
        // this response, and getTalkReply / getPendingTalk
        // resume it after a reopen. No inference, no agent,
        // no operation until the user picks (or cancels).
        const expiresAt = new Date(Date.now() + LIGHT_CHOICE_TTL_MS);
        await db
          .update(schema.talkRequests)
          .set({
            route: "chat-light-choice",
            lightChoiceTargetOn: chatLight.on,
            lightChoiceExpiresAt: expiresAt,
            // send → choice shown, for the timings split
            lightChoiceShownAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(schema.talkRequests.id, requestId));
        // foreground: the stored choice wait is this
        // request's new state (the pick window also opens
        // from this response; the watcher stays in sync)
        invalidateTalkReply(ctx, requestId);
        return {
          status: "pending" as const,
          requestId,
          message: null,
          lightChoice: {
            targetOn: chatLight.on,
            expiresAt: expiresAt.toISOString(),
          },
          ...NO_CHAT_LIGHT_OUTCOME,
        };
      }

      // Agent route, shared by the keyword guard, a needsTools
      // judgement, and an inference failure. The inference stamps
      // (when an attempt was measured) are recorded either way.
      const spawnAgent = async (stamps: {
        inferenceStartedAt: Date | null;
        inferenceDoneAt: Date | null;
      }) => {
        // The agent route can also switch lights (a named
        // HomeKit light, a scene, a mixed request the fast
        // route would not touch), and that switch must reflect
        // into the room circuits just like the fast route's —
        // otherwise chat turns the real light off while the
        // room lamp stays on. The prompt therefore carries the
        // circuit ↔ HomeKit link mapping (name + room only, never
        // accessory_id) and the real-link state, and the agent
        // reports each confirmed circuit result back through
        // saveAgentReply's lightResults; only successes flip
        // the room there.
        const lightSettings = await loadLightSettings(ctx);
        const lightLinkRows = await db.select().from(schema.lightLinks);
        const spawned = await ctx.agent.spawnTask(
          agentTalkPrompt({
            slug: SPACE_SLUG,
            nonce,
            requestId,
            characterName: CHARACTER_NAME,
            userName: USER_NAME,
            message: args.message,
            turns,
            nowLabel: args.nowLabel,
            weatherLabel: args.weatherLabel,
            lang: args.lang,
            voiceOn: args.voiceOn,
            realLink: lightSettings.realLink,
            lightLinks: lightLinkRows.map((l) => ({
              circuit: l.circuit,
              name: l.accessoryName,
              room: l.roomName,
            })),
          }),
          {
            expectsAction: "saveAgentReply",
            dedupeKey: `${SPACE_SLUG}-talk-${nonce}`,
          },
        );
        // when starting the agent returned, for the timings split
        await db
          .update(schema.talkRequests)
          .set({
            route: "agent",
            spawnedAt: new Date(),
            inferenceStartedAt: stamps.inferenceStartedAt,
            inferenceDoneAt: stamps.inferenceDoneAt,
          })
          .where(eq(schema.talkRequests.id, requestId));
        if (!spawned.ok) {
          await db
            .update(schema.talkRequests)
            .set({
              state: "failed",
              awaitingApproval: false,
              voiceState: args.voiceOn ? "failed" : "none",
              updatedAt: new Date(),
            })
            .where(eq(schema.talkRequests.id, requestId));
          // foreground start failure (the agent never ran):
          // notify like the other foreground endings; a
          // started agent's reply is a write-back and sends
          // nothing (policy note)
          invalidateTalkReply(ctx, requestId);
          return {
            status: "failed" as const,
            requestId,
            message: null,
            lightChoice: null,
            ...NO_CHAT_LIGHT_OUTCOME,
          };
        }
        return {
          status: "pending" as const,
          requestId,
          message: null,
          lightChoice: null,
          ...NO_CHAT_LIGHT_OUTCOME,
        };
      };

      // Plain operation requests go straight to the agent; the
      // structured judgement below is the second, conservative
      // layer (ambiguous = needsTools), never the only one.
      if (TOOL_REQUEST_HINT.test(args.message)) {
        return spawnAgent({
          inferenceStartedAt: null,
          inferenceDoneAt: null,
        });
      }

      // Direct route: one structured inference call routes and
      // answers. Stamps bracket the actual call.
      const inferenceStartedAt = new Date();
      let judged: z.infer<typeof directTalkOut> | null = null;
      try {
        const { system, prompt } = directTalkPrompt({
          characterName: CHARACTER_NAME,
          userName: USER_NAME,
          message: args.message,
          turns,
          nowLabel: args.nowLabel,
          weatherLabel: args.weatherLabel,
          lang: args.lang,
        });
        judged = await ctx.inference.complete(prompt, {
          schema: directTalkOut,
          system,
          timeout_secs: 60,
        });
      } catch {
        judged = null;
      }
      const inferenceDoneAt = new Date();
      if (!judged || judged.needsTools || !judged.reply) {
        // Tool-needing, ambiguous, unjudgeable, or inference
        // failed: the agent route decides — never a direct reply
        // claiming something was done or checked.
        return spawnAgent({ inferenceStartedAt, inferenceDoneAt });
      }
      // Plain chat: save the reply with its one-shot daemon
      // audio (or enqueue the insurance queue when generation
      // failed). Direct inference completes inside this
      // foreground request, so the save notifies
      // (talkReply + chatHistory); only the insurance
      // write-back afterwards is silent and long-polled.
      // Bubble stays "…" until playback actually starts.
      try {
        await saveTalkReplyOnce(ctx, {
          requestId,
          replyText: judged.reply,
          inferenceStartedAt,
          inferenceDoneAt,
          route: "inference",
          beforeVoice: warmup,
          notify: true,
        });
      } catch {
        await db
          .update(schema.talkRequests)
          .set({
            state: "failed",
            awaitingApproval: false,
            voiceState: args.voiceOn ? "failed" : "none",
            inferenceStartedAt,
            inferenceDoneAt,
            updatedAt: new Date(),
          })
          .where(eq(schema.talkRequests.id, requestId));
        invalidateTalkReply(ctx, requestId);
        return {
          status: "failed" as const,
          requestId,
          message: null,
          lightChoice: null,
          ...NO_CHAT_LIGHT_OUTCOME,
        };
      }
      return {
          status: "pending" as const,
          requestId,
          message: null,
          lightChoice: null,
          ...NO_CHAT_LIGHT_OUTCOME,
        };
    },
  }),

  getTalkReply: defineAction({
    description:
      "話しかけへの返答の状態（pending/done/failed）、許可カードが出る可能性のある操作の直前報告が立っているかどうか（awaitingApproval）、完了していれば返答文と一括生成音声（voice.chunks、全体で1件。本線は返答保存時の特権TTS＝常駐デーモン生成で同時保存され、失敗時だけ保険キューの生成待ち voice.state=pending になり、期限を過ぎれば worker-timeout として failed になる）、往復の計測内訳（timings：ルート名（推論直行／高速照明／選択経由／エージェント／ボタン点灯／ボタン消灯。ボタン点灯／消灯は照明ボタンでつけた／消した時の履歴なし定型文で、返答文・音声・計測はチャット返答と同じ形で返る）と、送信・推論開始／完了またはエージェント起動／返答決定・選択表示／選択待ち／選択→保存・リアルジョブ開始／完了（未完了は未計測）・TTS開始／完了（デーモン経路。ワーカー待ちは0）・保険時の音声依頼保存／ワーカーclaim／音声書き戻し（ワーカー待ち・ワーカー生成の区間含む）・保存完了・音声確定→再生開始・再生開始の各実測、送信→保存・保存→再生開始・合計（音声オフ時は送信→保存）の各区間。音声経路 voicePath は保存状態から決定的に導出し、保険キューは音声依頼保存→claim→書き戻しが全て記録された行だけ、デーモンはTTS記録があり保険キューへ入っていない行だけとする（音声確定時刻はデーモン成功時にも保存されるため、それだけでは保険キューと判定しない。既存行も同じ判定で正しく読める）。音声キャッシュは voiceCacheClass（pinned=定型返答で無制限、transient=通常返答で既定200件上限）と voiceCacheStatus（pinned-hit／pinned-miss／transient-hit／transient-miss／bypass。未報告はnullでTTS時間から推測しない）で区別する。未計測はnullで推測しない）を返す。画面は [\"talkReply\", requestId] クエリを購読する。前景経路（送信・推論直行・高速／選択経由の保存・ボタン点灯／消灯定型文の保存・選択待ち保存・再生開始マーク）の状態変化はそのキー（履歴がある返答は履歴も。ボタン点灯／消灯は履歴なしのためそのキーだけ）の無効化で即再取得し、背景エージェント／音声保険ワーカーの書き戻し（返答保存・音声ready／failed・許可報告開始／取り下げ）は無効化を送らないため、waitMs（最大15000）を付けたロングポーリングで拾う：返答pendingまたは音声pendingの待機状態の時だけ最大15秒保持し、状態・許可報告・音声状態・選択待ち・照明ジョブ完了等の関連変化があれば即返し、serverNowだけの変化では返さない。確定済み・none・非所有者は保持せず即返す。許可待ち報告（awaitingApprovalAt／serverNow でサーバー時刻基準）が猶予（通常の操作は5秒、awaitingApprovalLight=true の照明操作は15秒）を超えて続いたらメインチャット確認の案内ウィンドウを出す（許可不要で猶予内に終わった操作では出ず、開き直しで猶予はやり直さない）。音声オンの場合は音声が再生開始するまで「…」のみを表示する（音声生成中の案内は出さない）。音声が使えない・失敗した場合は voice.state=failed になり、クライアントが端末の声で読み上げる。所有者専用。",
    request: z.object({
      requestId: z.number().int().positive(),
      // long-poll hold while waiting (write-back pickup);
      // 0 / omitted = immediate read
      waitMs: waitMsSchema,
    }),
    response: talkReplyOut,
    async handler(ctx, args): Promise<z.infer<typeof talkReplyOut>> {
      // Write-backs send no invalidation (policy note), so a
      // waiting read may hold up to waitMs for the next
      // related change; foreground changes still arrive by
      // invalidation and refetch this query at once.
      return longPollSnapshot(
        args.waitMs,
        () => loadTalkReply(ctx, args.requestId),
        talkReplyWaitingSnapshot,
        talkReplySignature,
      );
    },
  }),

  getPendingTalk: defineAction({
    description:
      "返答待ちの話しかけがあればその requestId と許可待ち報告が立っているかどうかを返す（画面を開き直した時に考え中表示・talkReply購読・許可案内ウィンドウ・電気の選択ウィンドウ（lightChoice：対象が曖昧な電気依頼の選択待ち）を再開するため）。返答済みでも音声が要求されていた直近の返答は、音声生成中（pending）・ready未聴・failed のいずれでも resume に入れて返す（画面を閉じている間もデーモン生成／保険キューの claim→生成→complete/fail はサーバー側で進み、開き直した画面はこの初回取得で最新状態を読み、再生成・二重保存なしに「…」→音声到着検知→再生開始で返答文表示まで再開できる。再生済みかどうかは画面側が端末に記録して判定し、二重再生しない）。所有者以外には requestId=null・resume=null を返す。",
    request: z.object({}),
    response: z.object({
      requestId: z.number().nullable(),
      awaitingApproval: z.boolean(),
      awaitingApprovalAt: z.string().nullable(),
      // standing report is for a light operation: 15-second
      // light grace on reopen, not the plain 5 seconds
      awaitingApprovalLight: z.boolean(),
      serverNow: z.string(),
      timings: talkTimingsOut.nullable(),
      // stored light-choice wait, so reopening the page
      // resumes the pick window (null when not waiting)
      lightChoice: z
        .object({ targetOn: z.boolean(), expiresAt: z.string() })
        .nullable(),
      resume: z
        .object({
          requestId: z.number(),
          reply: z.string(),
          voice: talkVoiceOut,
          timings: talkTimingsOut,
        })
        .nullable(),
    }),
    async handler(ctx) {
      if (!isOwnerViewer(ctx))
        return {
          requestId: null,
          awaitingApproval: false,
          awaitingApprovalAt: null,
          awaitingApprovalLight: false,
          serverNow: new Date().toISOString(),
          timings: null,
          lightChoice: null,
          resume: null,
        };
      const pending = await loadPendingTalk(ctx);
      if (pending) {
        return {
          requestId: pending.id,
          awaitingApproval: pending.awaitingApproval,
          ...approvalTiming(pending),
          timings: talkTimings(pending),
          lightChoice: lightChoiceOf(pending),
          resume: null,
        };
      }
      // No pending talk: offer the latest finished reply for voice
      // resume when its voice was requested and it is still fresh
      // (15 minutes) — generating (insurance queue still
      // pending), ready but unheard, or failed alike. Voice
      // generation never depends on the page being open: the
      // daemon route completes inside the reply save, and the
      // insurance queue is driven by the VM-side supervisor /
      // agent, so closing the page neither pauses nor restarts
      // it, and this read only reports the saved state (no
      // re-generation, no double save; claim lease / attempts /
      // idempotent complete keep the queue single-flight). A
      // page reload between the reply landing and its audio
      // playing used to lose the voice entirely; the client
      // replays it unless it already marked this request as
      // heard on this device. State changes that happened
      // while the page was closed are picked up by this fresh
      // read plus the talkReply watcher's first fetch and
      // its waiting-only long poll, never by replaying
      // missed notifications (write-backs send none).
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.talkRequests)
        .orderBy(desc(schema.talkRequests.id))
        .limit(1);
      const latest = rows[0];
      // A queued voice request already past its deadline fails
      // before the resume is offered, so the reopened page goes
      // straight to the device-voice fallback instead of waiting
      // on a dead request; one still in its window resumes the
      // waiting long poll (15s holds while voice is pending).
      const row = latest
        ? await expireVoiceRequestIfNeeded(ctx, latest)
        : latest;
      const freshAt = Math.max(
        row?.updatedAt?.getTime() ?? 0,
        row?.voiceUpdatedAt?.getTime() ?? 0,
        row?.voiceCompletedAt?.getTime() ?? 0,
      );
      if (
        !row ||
        row.state !== "done" ||
        !row.voiceRequested ||
        row.voiceState === "none" ||
        (row.replyMessageId === null && row.replyText === null) ||
        Date.now() - freshAt > 15 * 60 * 1000
      ) {
        return {
          requestId: null,
          awaitingApproval: false,
          awaitingApprovalAt: null,
          awaitingApprovalLight: false,
          serverNow: new Date().toISOString(),
          timings: null,
          lightChoice: null,
          resume: null,
        };
      }
      const reply = await replyTextOfRow(ctx, row);
      if (!reply) {
        return {
          requestId: null,
          awaitingApproval: false,
          awaitingApprovalAt: null,
          awaitingApprovalLight: false,
          serverNow: new Date().toISOString(),
          timings: null,
          lightChoice: null,
          resume: null,
        };
      }
      return {
        requestId: null,
        awaitingApproval: false,
        awaitingApprovalAt: null,
        awaitingApprovalLight: false,
        serverNow: new Date().toISOString(),
        timings: talkTimings(row),
        lightChoice: null,
        resume: {
          requestId: row.id,
          reply,
          voice: await loadVoiceSnapshot(ctx, row, row.voiceState),
          timings: talkTimings(row),
        },
      };
    },
  }),

  chooseTalkLight: defineAction({
    description:
      "対象が曖昧だったチャット電気依頼（talkToCharacter が選択待ちをDBに残したもの）への選択を受け取る。全部／ベッドライト／ソファーライト／フロアランプ／照明を選ぶと、対象が一意だった場合と同じ高速処理（部屋側を先に切り替え、リアル連動オンで紐づけがあれば電気ボタン経路と同じ保存済みaccessory_idで home.accessory.set のsteps一括ジョブを起動し、短い返答を保存する。リアル完了前に完了とは言わない）を実行する。「やめる」では何も操作せず短い返答だけ保存する。選択待ちが期限切れ・別送信で置き換わった・既に処理済みの場合は古い選択で操作せず、その旨のstatusを返す。音声オンだった場合は返答保存時の特権TTS生成も通常どおり行う。所有者専用。",
    // privileged TTS for the saved reply, reached only after
    // the owner check and a live stored choice
    privileged: [contracts.synthesizeHomeVoice, contracts.warmupHomeVoice],
    request: z.object({
      requestId: z.number().int().positive(),
      choice: z.enum(["all", "bed", "sofa", "floor", "main", "cancel"]),
    }),
    response: z.object({
      status: z.enum([
        "ok",
        "cancelled",
        "expired",
        "superseded",
        "unavailable",
        "failed",
      ]),
      ...chatLightOutcomeOut,
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) {
        return { status: "unavailable" as const, ...NO_CHAT_LIGHT_OUTCOME };
      }
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.talkRequests)
        .where(eq(schema.talkRequests.id, args.requestId));
      const row = rows[0];
      // Not waiting on a choice any more (already picked,
      // cancelled, failed, or never was): never operate.
      if (!row || row.state !== "pending" || row.lightChoiceTargetOn === null) {
        return { status: "superseded" as const, ...NO_CHAT_LIGHT_OUTCOME };
      }
      if (
        !row.lightChoiceExpiresAt ||
        Date.now() > row.lightChoiceExpiresAt.getTime()
      ) {
        await db
          .update(schema.talkRequests)
          .set({
            state: "failed",
            awaitingApproval: false,
            lightChoiceTargetOn: null,
            lightChoiceExpiresAt: null,
            voiceState: row.voiceRequested ? "failed" : "none",
            updatedAt: new Date(),
          })
          .where(eq(schema.talkRequests.id, row.id));
        // foreground pick on an expired choice: close the
        // waiting watcher/window at once
        invalidateTalkReply(ctx, row.id);
        return { status: "expired" as const, ...NO_CHAT_LIGHT_OUTCOME };
      }
      // A newer send replaced this choice (talkToCharacter
      // already fails it then, so this is belt-and-braces):
      // the stale pick must not operate anything.
      const latest = await db
        .select({ id: schema.talkRequests.id })
        .from(schema.talkRequests)
        .orderBy(desc(schema.talkRequests.id))
        .limit(1);
      if (latest[0]?.id !== row.id) {
        return { status: "superseded" as const, ...NO_CHAT_LIGHT_OUTCOME };
      }
      // The pick landed (cancel included): stamp it before
      // any processing, so the timings split the choice
      // wait from pick → save instead of merging them.
      await db
        .update(schema.talkRequests)
        .set({ route: "chat-light-choice", lightChoicePickedAt: new Date() })
        .where(eq(schema.talkRequests.id, row.id));
      const warmup = row.voiceRequested
        ? ctx
            .executePrivileged(contracts.warmupHomeVoice, {})
            .catch(() => null)
        : null;
      try {
        if (args.choice === "cancel") {
          await saveTalkReplyOnce(ctx, {
            requestId: row.id,
            replyText:
              row.lang === "en"
                ? "Okay, I'll leave the lights as they are."
                : "わかった、そのままにしておくね。",
            route: "chat-light-choice",
            beforeVoice: warmup,
            // foreground pick (cancel): notify
            notify: true,
          });
          return { status: "cancelled" as const, ...NO_CHAT_LIGHT_OUTCOME };
        }
        const outcome = await executeChatLight(ctx, {
          requestId: row.id,
          target: args.choice,
          on: row.lightChoiceTargetOn,
          lang: row.lang,
          route: "chat-light-choice",
          beforeVoice: warmup,
        });
        return { status: "ok" as const, ...outcome };
      } catch {
        return { status: "failed" as const, ...NO_CHAT_LIGHT_OUTCOME };
      }
    },
  }),

  reportTalkAwaitingApproval: defineAction({
    description:
      "背景エージェントが、許可カードが出る可能性のある操作（ペアリング済み端末／HomeKitコマンド、外部への送信・書き込み・購入・削除など）の直前に呼ぶコールバック。許可カード待ちの間エージェントは操作の中で止まっていて報告できないため、事前報告が唯一の経路。操作が戻ったら（許可・拒否・失敗いずれでも）速やかに clear=true で報告を取り下げ、許可済みの状態で案内ウィンドウが出続けないようにすること。連続する操作は1回の報告でまとめてよいが、許可不要の作業に移る前には必ず clear し、後でまた許可の可能性がある操作をする時は改めて報告する。HomeKit照明の操作（オン／オフ、そのための一覧取得、照明に影響するシーン等）の場合は lightOperation=true を付けて報告すること。画面側は報告がサーバー時刻で猶予（照明操作は15秒、それ以外は5秒）を超えて続いた場合にだけメインチャット確認の案内ウィンドウを出すので、許可不要・許可済みで猶予内に終わった操作では出ない（猶予は「5秒以内にclearすれば出ない」という一律の基準ではない。照明操作でlightOperationを付け忘れると5秒で誤表示しうる）。最終返答が saveAgentReply で保存されると自動で閉じる。requestId と nonce が一致する呼び出しだけを受け付ける。",
    request: z.object({
      requestId: z.number().int().positive(),
      nonce: z.string().min(1).max(100),
      clear: z.boolean().optional(),
      // the operation about to run is a HomeKit light
      // operation: selects the 15-second light grace
      lightOperation: z.boolean().optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      // Same authentication as saveAgentReply: the spawned task's
      // callback runs without a viewer, a present non-owner viewer
      // is rejected, and the nonce must match either way.
      if (ctx.viewer && !isOwnerViewer(ctx)) {
        throw new Error("この操作は所有者とそのエージェントだけが実行できます");
      }
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.talkRequests)
        .where(eq(schema.talkRequests.id, args.requestId));
      const row = rows[0];
      if (!row || row.nonce !== args.nonce) return { ok: false };
      const now = new Date();
      // Already finished: nothing left to guide the user to,
      // and any flag left standing is swept away.
      if (row.state !== "pending") {
        if (row.awaitingApproval) {
          await db
            .update(schema.talkRequests)
            .set({
              awaitingApproval: false,
              awaitingApprovalLight: false,
              updatedAt: now,
            })
            .where(eq(schema.talkRequests.id, row.id));
        }
        return { ok: true };
      }
      if (args.clear) {
        // The operation returned (approved / denied / failed):
        // take the report down at once so the guidance window
        // closes instead of lingering in the approved state.
        // awaitingApprovalAt stays set — it extends the reply
        // deadline (approval may have taken most of the wait).
        // The light flag goes with the report, so a later
        // non-light operation in this talk is back to 5s.
        if (row.awaitingApproval) {
          await db
            .update(schema.talkRequests)
            .set({
              awaitingApproval: false,
              awaitingApprovalLight: false,
              updatedAt: now,
            })
            .where(eq(schema.talkRequests.id, row.id));
          // no notification (write-back report, policy
          // note): the waiting talkReply long poll returns
          // on the cleared report and the guidance window
          // closes
        }
        return { ok: true };
      }
      // A repeat report while one already stands keeps the
      // first start, so the grace period is not restarted
      // mid-operation; a report after a clear is a new
      // operation and starts a fresh grace period. The one
      // upgrade allowed mid-report is to a light operation
      // (a mixed batch reaching its light part): the start
      // stays, the grace lengthens to 15s, and the page
      // reschedules its candidate from the same server stamp.
      if (row.awaitingApproval) {
        if (args.lightOperation && !row.awaitingApprovalLight) {
          await db
            .update(schema.talkRequests)
            .set({ awaitingApprovalLight: true, updatedAt: now })
            .where(eq(schema.talkRequests.id, row.id));
        }
        return { ok: true };
      }
      await db
        .update(schema.talkRequests)
        .set({
          awaitingApproval: true,
          awaitingApprovalAt: now,
          awaitingApprovalLight: args.lightOperation ?? false,
          updatedAt: now,
        })
        .where(eq(schema.talkRequests.id, row.id));
      // no notification (write-back report, policy note):
      // the waiting talkReply long poll returns on the
      // report; the page measures the grace (15s light /
      // 5s otherwise) from the server awaitingApprovalAt
      // stamp with its own timer, so the guidance opens on
      // time even if this snapshot arrived late, and never
      // restarts the grace
      return { ok: true };
    },
  }),

  saveAgentReply: defineAction({
    description:
      `背景エージェントが${CHARACTER_NAME}としての返答を保存するコールバック（1回だけ呼ぶこと）。音声はエージェントが生成しない：音声オンの場合はこの保存の場でまず特権TTS（VM側常駐デーモンへのsocket依頼が本線）で返答全文を一括生成して返答文＋音声を1回で保存し、失敗・到達不可の場合だけ認証付き音声依頼キュー（保険）へ入れる（ワーカー未設定・生成不可の場合は画面が端末の声で読み上げる）。戻り値 voiceQueued=true は保険依頼を受け付けたという意味で、エージェント側で音声生成や再送はしないこと。チャットで電気をオン／オフした場合は lightResults に回路ごとの確定結果（circuit=bed/sofa/floor/main/all、on、ok=成功したか）を含めること：ok=true の回路だけが部屋側の電気にも即時反映され（部分更新のみ）、失敗・許可拒否・到達不可は ok=false として部屋を変えない。リアル連動オフ／紐づけなしで部屋回路名の依頼を受け、リアルを操作せず部屋だけ切り替える場合も ok=true で報告すること。紐づけのない特定照明だけを操作した場合や、状態確認だけの場合は lightResults を付けない（対応回路を推測しない）。計測のため、実測できた場合は agentMs（エージェント開始→返答決定まで）を渡すこと（測れなければ省略し、推測値を入れない）。talkToCharacter が発行した requestId と nonce が一致する呼び出しだけを受け付ける。`,
    // privileged TTS (the daemon main route) runs here for the
    // agent route too, reached only via the nonce-authenticated
    // callback for a request the owner created (a present
    // non-owner viewer is rejected)
    privileged: [contracts.synthesizeHomeVoice],
    request: z.object({
      requestId: z.number().int().positive(),
      nonce: z.string().min(1).max(100),
      reply: z.string().trim().min(1).max(300),
      // Compatibility only: an older agent may still pass
      // whole-reply audio it generated itself ({"$file": path}).
      // Normally omitted — the privileged TTS daemon route
      // generates at save time — and invalid/missing audio
      // never blocks the reply.
      audioBase64: z.string().min(1).max(17_000_000).optional(),
      contentType: z
        .enum(["audio/wav", "audio/x-wav", "audio/mpeg", "audio/ogg", "audio/mp4"])
        .optional(),
      // agent-measured durations for the timings split; omitted
      // (stored null) when the agent could not measure them
      agentMs: z.number().int().min(0).max(30 * 60 * 1000).optional(),
      ttsMs: z.number().int().min(0).max(30 * 60 * 1000).optional(),
      // confirmed per-circuit light results when this chat
      // switched lights (see applyAgentLightResults); omitted
      // for every other reply
      lightResults: z.array(agentLightResult).max(5).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      // audio already stored (supplied, or daemon route)
      voiceAccepted: z.boolean(),
      // a voice request was enqueued for the insurance worker
      voiceQueued: z.boolean(),
    }),
    async handler(ctx, args) {
      // The spawned task's callback runs without a viewer; a present
      // non-owner viewer is rejected, and the nonce must match the
      // request either way (same pattern as saveTaskStatus). The
      // request itself was created only after talkToCharacter's
      // owner check, which is what authorises the privileged
      // TTS generation (or, on its failure, enqueueing the
      // insurance voice request) in saveTalkReplyOnce.
      if (ctx.viewer && !isOwnerViewer(ctx)) {
        throw new Error("この操作は所有者とそのエージェントだけが実行できます");
      }
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.talkRequests)
        .where(eq(schema.talkRequests.id, args.requestId));
      const row = rows[0];
      if (!row || row.nonce !== args.nonce)
        return { ok: false, voiceAccepted: false, voiceQueued: false };
      // Already answered: a duplicate callback must not save the
      // reply (or enqueue/generate its voice) twice.
      if (row.state === "done") {
        return {
          ok: true,
          voiceAccepted: row.voiceState === "ready",
          voiceQueued:
            row.voiceState === "pending" && row.voiceRequestedAt !== null,
        };
      }
      let suppliedAudio: ReplyAudio | null = null;
      if (row.voiceRequested && args.audioBase64 && args.contentType) {
        const bytes = decodeBase64(args.audioBase64);
        if (
          bytes &&
          bytes.length >= 100 &&
          bytes.length <= VOICE_MAX_AUDIO_BYTES &&
          looksLikeAudio(bytes, args.contentType)
        ) {
          suppliedAudio = { bytes, contentType: args.contentType };
        }
      }
      // Reflect confirmed light results into the room first,
      // before the reply save (which may spend seconds on
      // voice generation): the operation already happened, so
      // the room flips at confirmation time, not after TTS.
      // A duplicate callback returned above and never
      // re-applies.
      await applyAgentLightResults(ctx, args.lightResults);
      await saveTalkReplyOnce(ctx, {
        requestId: row.id,
        replyText: args.reply,
        agentMs: args.agentMs ?? null,
        // only meaningful when the agent supplied the audio itself
        ttsMs: suppliedAudio ? (args.ttsMs ?? null) : null,
        suppliedAudio,
        // background-agent write-back: no invalidation; the
        // page's talkReply long poll observes the save
        notify: false,
      });
      const after = await db
        .select()
        .from(schema.talkRequests)
        .where(eq(schema.talkRequests.id, row.id));
      return {
        ok: true,
        voiceAccepted: after[0]?.voiceState === "ready",
        voiceQueued:
          after[0]?.voiceState === "pending" &&
          after[0]?.voiceRequestedAt !== null,
      };
    },
  }),

  // ---------- authenticated insurance voice worker ----------
  // Insurance only: a request reaches this queue solely when
  // the daemon route failed at reply-save time. The VM-side
  // supervisor (which wakes the agent only when a leftover
  // request exists; neither it nor the worker is bundled —
  // see README "Voice") drives these three actions with its
  // token, whether or not the page is open.
  // Token authentication is the whole gate: claim hands out the
  // reply text and complete accepts audio for it, so there is no
  // unauthenticated variant, and with no hash configured every
  // call refuses. The token and the reply text are never logged
  // or echoed back beyond the claim response itself.

  claimVoiceRequest: defineAction({
    description:
      "認証付き保険音声ワーカー用（デーモン経路が失敗した依頼だけが入る）：未claim（またはclaim期限切れ）で期限内の最古の音声生成依頼を1件claimし、requestId・返答文（replyText）・言語（lang）・音声キャッシュ区分（cacheClass：pinned=定型返答で無制限キャッシュ、transient=通常返答で上限200件のキャッシュ）・期限（deadlineAt）・claimId・claim期限（claimExpiresAt）を返す。依頼が無ければ request=null。token は必須で、ワーカー用トークンと一致しない・未設定の場合は ok=false で何も渡さない。claimした依頼は返答全文を分割せず1回で生成し（汎用ラッパーには --cache-class に cacheClass をそのまま渡すこと。旧ラッパーが未知引数で失敗したら --cache-class 無しで1回だけ再試行する）、claim期限内に completeVoiceRequest（生成できた場合。ラッパーが標準出力に出した home-voice-cache: の値があれば cacheStatus としてそのまま渡すこと）か failVoiceRequest（失敗した場合。ラッパーが home-voice-cache: 行を出していたら cacheStatus としてそのまま渡すこと）を同じ token・requestId・claimId で1回呼ぶこと。返答文とトークンはログ・チャット・画面に出さないこと。",
    request: z.object({
      // required in effect: missing/wrong token is refused
      token: z.string().max(512).optional().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      request: z
        .object({
          requestId: z.number(),
          replyText: z.string(),
          lang: z.enum(["ja", "en"]),
          // pinned = fixed phrase (unlimited cache),
          // transient = ordinary reply (bounded cache);
          // pass to the wrapper as --cache-class verbatim
          cacheClass: z.enum(["pinned", "transient"]),
          deadlineAt: z.string(),
          claimId: z.string(),
          claimExpiresAt: z.string(),
          attempts: z.number(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      if (!(await isVoiceWorkerTokenValid(args.token))) {
        return { ok: false, request: null };
      }
      await sweepExpiredVoiceRequests(ctx);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // Oldest claimable first. Eligibility (deadline, attempts,
      // claim lease) is checked here and again in the conditional
      // claim update below, so two workers racing the same
      // request cannot both be handed it: only the update that
      // still sees the old claim state wins.
      const candidates = await db
        .select()
        .from(schema.talkRequests)
        .where(
          and(
            eq(schema.talkRequests.state, "done"),
            eq(schema.talkRequests.voiceState, "pending"),
            isNotNull(schema.talkRequests.voiceRequestedAt),
            isNotNull(schema.talkRequests.voiceDeadlineAt),
          ),
        )
        .orderBy(
          asc(schema.talkRequests.voiceRequestedAt),
          asc(schema.talkRequests.id),
        )
        .limit(10);
      for (const candidate of candidates) {
        if (
          !candidate.voiceDeadlineAt ||
          now.getTime() > candidate.voiceDeadlineAt.getTime() ||
          candidate.voiceAttempts >= VOICE_WORKER_MAX_ATTEMPTS ||
          (candidate.voiceClaimId !== null &&
            candidate.voiceClaimExpiresAt !== null &&
            now.getTime() <= candidate.voiceClaimExpiresAt.getTime())
        ) {
          continue;
        }
        const replyText = await replyTextOfRow(ctx, candidate);
        if (!replyText) {
          // a queued request whose reply row is gone can never be
          // generated; fail it so it does not block the queue
          await db
            .update(schema.talkRequests)
            .set({
              voiceState: "failed",
              voiceFailReason: joinVoiceFailReason(
                candidate.voiceFailReason,
                "worker-failed",
              ),
              voiceUpdatedAt: now,
            })
            .where(
              and(
                eq(schema.talkRequests.id, candidate.id),
                eq(schema.talkRequests.voiceState, "pending"),
              ),
            );
          continue;
        }
        const claimId = crypto.randomUUID();
        const claimExpiresAt = new Date(
          Math.min(
            now.getTime() + VOICE_WORKER_CLAIM_LEASE_MS,
            candidate.voiceDeadlineAt.getTime(),
          ),
        );
        const claimed = await db
          .update(schema.talkRequests)
          .set({
            voiceClaimId: claimId,
            voiceClaimExpiresAt: claimExpiresAt,
            // first claim only: the worker-wait timing measures
            // enqueue → first pickup, a re-claim does not restart it
            voiceClaimedAt: candidate.voiceClaimedAt ?? now,
            voiceAttempts: candidate.voiceAttempts + 1,
          })
          .where(
            and(
              eq(schema.talkRequests.id, candidate.id),
              eq(schema.talkRequests.voiceState, "pending"),
              candidate.voiceClaimId === null
                ? isNull(schema.talkRequests.voiceClaimId)
                : eq(
                    schema.talkRequests.voiceClaimId,
                    candidate.voiceClaimId,
                  ),
            ),
          )
          .returning();
        const row = claimed[0];
        if (!row) continue; // another worker won this one; try next
        return {
          ok: true,
          request: {
            requestId: row.id,
            replyText,
            lang: row.lang,
            cacheClass:
              row.voiceCacheClass ??
              voiceCacheClassForRoute(row.route) ??
              "transient",
            deadlineAt: candidate.voiceDeadlineAt.toISOString(),
            claimId,
            claimExpiresAt: claimExpiresAt.toISOString(),
            attempts: row.voiceAttempts,
          },
        };
      }
      return { ok: true, request: null };
    },
  }),

  completeVoiceRequest: defineAction({
    description:
      "認証付き保険音声ワーカー用：claimした音声生成依頼へ、返答全文を一括生成した音声ファイル（audioBase64 に {\"$file\": パス} で渡す。wav/mp3/ogg/m4a、12MB以下、マジックバイト検証あり）と contentType を書き戻す。生成時に汎用ラッパーが標準出力へ home-voice-cache: pinned-hit|pinned-miss|transient-hit|transient-miss|bypass を出した場合は、その値を cacheStatus としてそのまま渡すこと（計測表示で定型／通常とhit／missを区別するため。推測で付けず、出ていなければ省略する）。token・requestId・claimId が現在のclaimと一致し、期限・claim期限内の場合だけ受け付け、音声を保存して voice_state=ready にする。同じ依頼・同じclaimへの再送は冪等で二重保存しない。トークン不一致・claim不一致・期限切れは ok=false で拒否する。返答文とトークンはログ・チャット・画面に出さないこと。",
    request: z.object({
      token: z.string().max(512).optional().default(""),
      requestId: z.number().int().positive(),
      claimId: z.string().min(1).max(100),
      contentType: z.enum([
        "audio/wav",
        "audio/x-wav",
        "audio/mpeg",
        "audio/ogg",
        "audio/mp4",
      ]),
      audioBase64: z.string().min(1).max(17_000_000),
      // the wrapper's reported cache outcome, verbatim;
      // omitted = unmeasured (never guessed server-side)
      cacheStatus: z
        .enum([
          "pinned-hit",
          "pinned-miss",
          "transient-hit",
          "transient-miss",
          "bypass",
        ])
        .optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      accepted: z.boolean(),
      duplicate: z.boolean(),
    }),
    async handler(ctx, args) {
      const refuse = { ok: false, accepted: false, duplicate: false };
      if (!(await isVoiceWorkerTokenValid(args.token))) return refuse;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.talkRequests)
        .where(eq(schema.talkRequests.id, args.requestId));
      const row = rows[0];
      if (!row || !row.voiceRequestedAt) return refuse;
      // Idempotent re-send of an already-written-back request:
      // the same claim is acknowledged without storing again;
      // any other claim is a mismatch and refused.
      if (row.voiceState === "ready") {
        if (row.voiceClaimId !== args.claimId) return refuse;
        // a re-send may carry the cache outcome the first
        // write-back omitted; record it without touching the
        // stored audio (still idempotent)
        if (args.cacheStatus && !row.voiceCacheStatus) {
          await db
            .update(schema.talkRequests)
            .set({ voiceCacheStatus: args.cacheStatus })
            .where(eq(schema.talkRequests.id, row.id));
        }
        return { ok: true, accepted: true, duplicate: true };
      }
      if (row.voiceState !== "pending") return refuse;
      const now = new Date();
      if (
        row.voiceClaimId !== args.claimId ||
        !row.voiceDeadlineAt ||
        now.getTime() > row.voiceDeadlineAt.getTime() ||
        !row.voiceClaimExpiresAt ||
        now.getTime() > row.voiceClaimExpiresAt.getTime()
      ) {
        // claim mismatch or expired: refuse, and let the expiry
        // sweep fail the request if its wait is over
        await expireVoiceRequestIfNeeded(ctx, row);
        return refuse;
      }
      const bytes = decodeBase64(args.audioBase64);
      if (
        !bytes ||
        bytes.length < 100 ||
        bytes.length > VOICE_MAX_AUDIO_BYTES ||
        !looksLikeAudio(bytes, args.contentType)
      ) {
        return refuse;
      }
      const replyText = await replyTextOfRow(ctx, row);
      if (!replyText) return refuse;
      const existing = await db
        .select()
        .from(schema.talkVoiceChunks)
        .where(eq(schema.talkVoiceChunks.requestId, row.id));
      const duplicate = existing.some((c) => c.seq === 0);
      if (!duplicate) {
        const ext = VOICE_CONTENT_TYPES[args.contentType];
        const blobKey = `talk-voice/${row.id}/0.${ext}`;
        await ctx.blobs.put(blobKey, bytes, {
          contentType: args.contentType,
        });
        await db.insert(schema.talkVoiceChunks).values({
          requestId: row.id,
          seq: 0,
          text: replyText,
          blobKey,
          contentType: args.contentType,
        });
      }
      // Conditional flip: only the still-current claim can mark
      // the request ready (a re-claim in between wins instead).
      const updated = await db
        .update(schema.talkRequests)
        .set({
          voiceState: "ready",
          voiceTotal: 1,
          voiceFailReason: null,
          // reported cache outcome only; an omitted report
          // leaves whatever was recorded (normally null)
          voiceCacheStatus: args.cacheStatus ?? row.voiceCacheStatus,
          // settled stamp; together with the enqueue + claim
          // stamps already on the row this is what makes the
          // readout call the path insurance (voicePathForRow)
          voiceCompletedAt: now,
          voiceUpdatedAt: now,
        })
        .where(
          and(
            eq(schema.talkRequests.id, row.id),
            eq(schema.talkRequests.voiceState, "pending"),
            eq(schema.talkRequests.voiceClaimId, args.claimId),
          ),
        )
        .returning();
      if (!updated[0]) {
        // lost the race: if the winner already made it ready
        // under this same claim it is a duplicate, else refused
        const after = await db
          .select()
          .from(schema.talkRequests)
          .where(eq(schema.talkRequests.id, row.id));
        return after[0]?.voiceState === "ready" &&
          after[0]?.voiceClaimId === args.claimId
          ? { ok: true, accepted: true, duplicate: true }
          : refuse;
      }
      // No notification (insurance-worker write-back,
      // policy note): the waiting page's talkReply long poll
      // returns on the ready voice and starts playback. The
      // reply stays masked in the history until playback
      // starts (partial updates).
      return { ok: true, accepted: true, duplicate };
    },
  }),

  failVoiceRequest: defineAction({
    description:
      "認証付き保険音声ワーカー用：claimした音声生成依頼の生成に失敗したことを知らせる。token・requestId・claimId が現在のclaimと一致する場合だけ受け付け、voice_state=failed にして画面が端末音声へフォールバックできるようにする。reason は短い失敗コード（例 worker-failed、worker-tts-error。英小文字・数字・ハイフンのみ、41文字以内）で、返答文・パス・コマンド出力は入れないこと。生成時に汎用ラッパーが標準出力へ home-voice-cache: pinned-hit|pinned-miss|transient-hit|transient-miss|bypass を出していた場合は、その値を cacheStatus としてそのまま渡すこと（失敗でもキャッシュ結果を計測に残すため。推測で付けず、出ていなければ省略する）。既に failed の依頼への再送は冪等。トークン不一致・claim不一致は ok=false で拒否する。",
    request: z.object({
      token: z.string().max(512).optional().default(""),
      requestId: z.number().int().positive(),
      claimId: z.string().min(1).max(100),
      reason: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]{0,40}$/)
        .optional(),
      // the wrapper's home-voice-cache: value, when it printed
      // one before failing — recorded like complete's, so a
      // failed generation still says what the cache did
      cacheStatus: z
        .enum([
          "pinned-hit",
          "pinned-miss",
          "transient-hit",
          "transient-miss",
          "bypass",
        ])
        .optional(),
    }),
    response: z.object({ ok: z.boolean(), accepted: z.boolean() }),
    async handler(ctx, args) {
      const refuse = { ok: false, accepted: false };
      if (!(await isVoiceWorkerTokenValid(args.token))) return refuse;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.talkRequests)
        .where(eq(schema.talkRequests.id, args.requestId));
      const row = rows[0];
      if (!row || !row.voiceRequestedAt) return refuse;
      if (row.voiceClaimId !== args.claimId) return refuse;
      if (row.voiceState === "failed") {
        return { ok: true, accepted: true };
      }
      if (row.voiceState !== "pending") return refuse;
      const now = new Date();
      const updated = await db
        .update(schema.talkRequests)
        .set({
          voiceState: "failed",
          // keep the daemon leg's codes in front of the
          // insurance leg's, so both failures stay visible
          voiceFailReason: joinVoiceFailReason(
            row.voiceFailReason,
            args.reason ?? "worker-failed",
          ),
          // keep an already-recorded outcome; only fill in
          // when the daemon leg reported none
          voiceCacheStatus: row.voiceCacheStatus ?? args.cacheStatus ?? null,
          voiceUpdatedAt: now,
        })
        .where(
          and(
            eq(schema.talkRequests.id, row.id),
            eq(schema.talkRequests.voiceState, "pending"),
            eq(schema.talkRequests.voiceClaimId, args.claimId),
          ),
        )
        .returning();
      if (!updated[0]) return refuse;
      // No notification (insurance-worker write-back,
      // policy note): the waiting talkReply long poll
      // returns on the failure and the device-voice fallback
      // starts (history still masked until playback starts).
      return { ok: true, accepted: true };
    },
  }),

  markTalkVoiceStarted: defineAction({
    description:
      "画面が、返答の音声（生成音声、または端末音声フォールバック）が実際に再生開始したことを知らせる。それまでは吹き出しもチャット履歴も「…」のみで返答文は出さないため、再生開始の記録で履歴のマスクが外れる（照明ボタン点灯／消灯の定型文は履歴なしのため吹き出しだけが対象）。往復計測の内訳（timings、保存→再生開始・合計を含む）を返す。所有者専用。",
    request: z.object({
      requestId: z.number().int().positive(),
    }),
    response: z.object({
      ok: z.boolean(),
      timings: talkTimingsOut.nullable(),
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) return { ok: false, timings: null };
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.talkRequests)
        .where(eq(schema.talkRequests.id, args.requestId));
      const row = rows[0];
      if (!row) return { ok: false, timings: null };
      const startedAt = row.voiceStartedAt ?? new Date();
      if (!row.voiceStartedAt) {
        await db
          .update(schema.talkRequests)
          .set({ voiceStartedAt: startedAt })
          .where(eq(schema.talkRequests.id, row.id));
      }
      // Foreground playback-start mark: the history mask
      // lifts now, so talkReply + chatHistory invalidate as
      // one event (the client sends no duplicate local
      // history refetch for this — policy note). The
      // history-less button line has no mask to lift, so
      // only its talkReply key invalidates.
      if (isButtonLightRoute(row.route))
        invalidateTalkReply(ctx, row.id);
      else invalidateTalkReplyAndHistory(ctx, row.id);
      return {
        ok: true,
        timings: talkTimings({ ...row, voiceStartedAt: startedAt }),
      };
    },
  }),

  getChatHistory: defineAction({
    description:
      `${CHARACTER_NAME}とのチャット履歴（入力と返答、直近200件を古い順）を返す。音声オンで送った直近の返答は、音声が実際に再生開始するまで「…」にマスクされる（音声が流れる前に発言内容が見えないようにするため）。所有者専用で、所有者以外には available=false を返す。`,
    request: z.object({}),
    response: z.object({
      available: z.boolean(),
      messages: z.array(
        z.object({
          id: z.number(),
          role: z.enum(["user", "character"]),
          text: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      if (!isOwnerViewer(ctx)) {
        return { available: false, messages: [] };
      }
      const db = ctx.db<typeof schema>();
      const recent = await db
        .select()
        .from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id))
        .limit(200);
      // Mask the latest reply while its voice has not started
      // playing yet: with the voice on, the words must not be
      // readable in the history before they are heard. The mask
      // lifts when the client reports playback start
      // (markTalkVoiceStarted), when a newer talk supersedes
      // this one, or once the reply is no longer fresh.
      const latestTalk = await db
        .select()
        .from(schema.talkRequests)
        .orderBy(desc(schema.talkRequests.id))
        .limit(1);
      const talk = latestTalk[0];
      const talkFreshAt = Math.max(
        talk?.updatedAt?.getTime() ?? 0,
        talk?.voiceUpdatedAt?.getTime() ?? 0,
        talk?.createdAt.getTime() ?? 0,
      );
      const maskedId =
        talk &&
        talk.state === "done" &&
        talk.voiceRequested &&
        talk.replyMessageId !== null &&
        !talk.voiceStartedAt &&
        Date.now() - talkFreshAt <= VOICE_MASK_MS
          ? talk.replyMessageId
          : null;
      return {
        available: true,
        messages: recent.reverse().map((m) => ({
          id: m.id,
          role: normaliseRole(m.role),
          text: m.id === maskedId ? "…" : m.text,
          createdAt: m.createdAt.toISOString(),
        })),
      };
    },
  }),

  getLightConfig: defineAction({
    description:
      "電気の設定（リアル連動トグル、同期間隔と最終同期時刻、各回路に紐づけたHomeKit照明、取得済みHomeKit照明一覧）だけを返す。画面は設定・紐付け・一覧が変わった時だけこれを読み直す。所有者専用で、所有者以外には available=false を返す。",
    request: z.object({}),
    response: lightConfigOut,
    async handler(ctx): Promise<z.infer<typeof lightConfigOut>> {
      return loadLightConfig(ctx);
    },
  }),

  getLightRoom: defineAction({
    description:
      "部屋の電気4系統（ベッドライト／ソファーライト／フロアランプ／照明）のオンオフだけを返す。所有者専用で、所有者以外には available=false を返す。",
    request: z.object({}),
    response: lightRoomOut,
    async handler(ctx): Promise<z.infer<typeof lightRoomOut>> {
      return loadLightRoom(ctx);
    },
  }),

  getLightJob: defineAction({
    description:
      "実行中の電気ジョブ（取得／操作／同期）と、その許可待ち報告（awaitingApproval／awaitingApprovalAt、サーバー時刻 serverNow 付き）、ジョブ往復計測（開始→許可報告→操作完了→結果保存の実測区間、未計測はnull）、直近の結果だけを返す小さい読み取り。画面はジョブ実行中これだけをロングポーリング（waitMs最大15000、実行中だけ保持し、許可報告・完了等の関連変化で即返し、serverNowだけの変化では返さない。結果保存・許可報告は無効化を送らない書き戻し）し、電気ウィンドウ全体は読み直さない。所有者専用で、所有者以外には available=false を即返す。",
    request: z.object({ waitMs: waitMsSchema }),
    response: lightJobOut,
    async handler(ctx, args): Promise<z.infer<typeof lightJobOut>> {
      return longPollSnapshot(
        args.waitMs,
        () => loadLightJob(ctx),
        (snapshot) => snapshot.available && snapshot.pending !== null,
        lightJobSignature,
      );
    },
  }),

  setRoomLight: defineAction({
    description:
      "部屋の電気（ベッドライト／ソファーライト／フロアランプ／照明のいずれか）をオン／オフして保存する。リアル連動がオンでHomeKit照明が紐づいている場合は、背景エージェントを起動して紐づけた照明すべて（1回路に複数可）を同時に切り替えさせる。オン／オフどちらでも、音声トグルがオン（voiceOn=true）ならチャット高速経路と同じ定型文（リアル連動の有無・紐づけなし・busy・failedで文面が分かれ、リアル完了前に完了とは言わない）をチャットと同じ定型ボイス扱い（pinnedキャッシュ、特権TTS常駐デーモン生成、失敗時は認証付き保険キュー、最終的には端末音声フォールバック、再生開始まで吹き出しは「…」のみ）で流す。定型文はチャット履歴に残さない（履歴なしのtalk行に保持し、talkRequestIdで画面がtalkReplyを待つ）。音声オフ時は定型ボイスを生成しない。所有者専用。",
    // privileged TTS for the on/off fixed line only,
    // reached only after the owner check and only when
    // switching with the voice on
    privileged: [contracts.synthesizeHomeVoice, contracts.warmupHomeVoice],
    request: z.object({
      circuit: circuitSchema,
      on: z.boolean(),
      // display language for the on/off fixed line
      lang: langSchema,
      // voice toggle state at tap time; the fixed line is
      // generated only for a switch with the voice on
      voiceOn: z.boolean().default(false),
    }),
    response: z.object({
      // off: real link off / no-links: on but nothing linked /
      // pending: agent operating the real lights / busy: another
      // light job is running / failed: agent could not start /
      // unavailable: not the owner
      realStatus: z.enum([
        "off",
        "no-links",
        "pending",
        "busy",
        "failed",
        "unavailable",
      ]),
      // the real-light job id, when one started
      requestId: z.number().nullable(),
      // the history-less talk row carrying the on/off
      // fixed line + voice, when one was saved (a switch
      // with the voice on); null otherwise
      talkRequestId: z.number().nullable(),
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) {
        return {
          realStatus: "unavailable" as const,
          requestId: null,
          talkRequestId: null,
        };
      }
      const startedAt = new Date();
      const speak = args.voiceOn;
      // Warmup overlaps the room save + real-light job start
      // below; generation itself runs only after both, from
      // the job's realStatus, so the voice never delays the
      // room flip or the real lights.
      const warmup = speak
        ? ctx
            .executePrivileged(contracts.warmupHomeVoice, {})
            .catch(() => null)
        : null;
      const db = ctx.db<typeof schema>();
      const settings = await loadLightSettings(ctx);
      await db
        .update(schema.lightSettings)
        .set({ ...circuitUpdate(args.circuit, args.on), updatedAt: new Date() })
        .where(eq(schema.lightSettings.id, 1));
      // No server invalidation for this foreground toggle:
      // the client already flipped the room and seeds its
      // room/job queries from this result, so a server event
      // for the same keys would only duplicate the refresh
      // (policy note). The real-side job is the shared
      // spawnRealLightJob (saved accessory ids, one steps
      // call), the same one the chat fast route starts; its
      // completion is a silent write-back, long-polled. The
      // on/off fixed line's save is foreground and
      // invalidates its talkReply key only (history-less).
      const job = await spawnRealLightJob(ctx, {
        settings,
        target: args.circuit,
        on: args.on,
      });
      const talkRequestId = speak
        ? await saveButtonLightVoice(ctx, {
            target: args.circuit,
            on: args.on,
            lang: args.lang,
            realStatus: job.realStatus,
            lightJobRequestId: job.requestId,
            beforeVoice: warmup,
            startedAt,
          })
        : null;
      return { ...job, talkRequestId };
    },
  }),

  setAllRoomLights: defineAction({
    description:
      "部屋の電気（ベッドライト／ソファーライト／フロアランプ／照明）を全部まとめてオン／オフして保存する。リアル連動がオンでHomeKit照明が紐づいている場合は、背景エージェントを起動して紐づけた照明すべてを同時に切り替えさせる。全部オン／全部オフどちらでも、音声トグルがオン（voiceOn=true）ならsetRoomLightと同じ定型ボイス（「全部の電気」の定型文、リアル連動の有無等で文面が分かれる）を流し、チャット履歴には残さない。音声オフ時は定型ボイスを生成しない。所有者専用。",
    // privileged TTS for the on/off fixed line only;
    // see setRoomLight
    privileged: [contracts.synthesizeHomeVoice, contracts.warmupHomeVoice],
    request: z.object({
      on: z.boolean(),
      lang: langSchema,
      voiceOn: z.boolean().default(false),
    }),
    response: z.object({
      // same shape as setRoomLight
      realStatus: z.enum([
        "off",
        "no-links",
        "pending",
        "busy",
        "failed",
        "unavailable",
      ]),
      requestId: z.number().nullable(),
      talkRequestId: z.number().nullable(),
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) {
        return {
          realStatus: "unavailable" as const,
          requestId: null,
          talkRequestId: null,
        };
      }
      const startedAt = new Date();
      const speak = args.voiceOn;
      const warmup = speak
        ? ctx
            .executePrivileged(contracts.warmupHomeVoice, {})
            .catch(() => null)
        : null;
      const db = ctx.db<typeof schema>();
      const settings = await loadLightSettings(ctx);
      await db
        .update(schema.lightSettings)
        .set({
          bedOn: args.on,
          sofaOn: args.on,
          floorOn: args.on,
          mainOn: args.on,
          updatedAt: new Date(),
        })
        .where(eq(schema.lightSettings.id, 1));
      // no server invalidation for the toggle itself: see
      // setRoomLight; shared real-side job (de-duplicated
      // targets, one steps call), then the on/off fixed
      // line from its realStatus when the voice is on
      const job = await spawnRealLightJob(ctx, {
        settings,
        target: "all",
        on: args.on,
      });
      const talkRequestId = speak
        ? await saveButtonLightVoice(ctx, {
            target: "all",
            on: args.on,
            lang: args.lang,
            realStatus: job.realStatus,
            lightJobRequestId: job.requestId,
            beforeVoice: warmup,
            startedAt,
          })
        : null;
      return { ...job, talkRequestId };
    },
  }),

  setRealLink: defineAction({
    description:
      "リアル連動トグルを保存する。オンの間、部屋の電気のオン／オフに合わせて紐づけたHomeKit照明も切り替わり、双方向同期トグルもオンなら設定間隔の同期でリアルの状態が部屋にも反映される。所有者専用。",
    request: z.object({ enabled: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) return { ok: false };
      const db = ctx.db<typeof schema>();
      await loadLightSettings(ctx);
      await db
        .update(schema.lightSettings)
        .set({ realLink: args.enabled, updatedAt: new Date() })
        .where(eq(schema.lightSettings.id, 1));
      // no server invalidation: the client seeds its config
      // query from the toggle it just made (foreground
      // setting change, refreshed locally — policy note)
      return { ok: true };
    },
  }),

  setSyncEnabled: defineAction({
    description:
      "双方向同期のオン／オフ切り替えトグルを保存する。オンの間だけ、ホームを開いている間に設定間隔でHomeKit照明の状態を確認して部屋の電気をリアルの状態に合わせ、「今すぐ同期」も実行できる。オフにしても間隔の設定は保持される。所有者専用。",
    request: z.object({ enabled: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) return { ok: false };
      const db = ctx.db<typeof schema>();
      await loadLightSettings(ctx);
      await db
        .update(schema.lightSettings)
        .set({ syncEnabled: args.enabled, updatedAt: new Date() })
        .where(eq(schema.lightSettings.id, 1));
      // no server invalidation: see setRealLink
      return { ok: true };
    },
  }),

  setSyncInterval: defineAction({
    description:
      "双方向同期の間隔（分）を保存する。ホームを開いている間、リアル連動と双方向同期の両方がオンならこの間隔でHomeKit照明の状態を確認し、部屋の電気をリアルの状態に合わせる。オン／オフ自体は setSyncEnabled のトグルで切り替える。所有者専用。",
    request: z.object({
      minutes: z.number().int().min(1).max(120),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) return { ok: false };
      const db = ctx.db<typeof schema>();
      await loadLightSettings(ctx);
      await db
        .update(schema.lightSettings)
        .set({ syncIntervalMin: args.minutes, updatedAt: new Date() })
        .where(eq(schema.lightSettings.id, 1));
      // no server invalidation: see setRealLink
      return { ok: true };
    },
  }),

  addLightLink: defineAction({
    description:
      "部屋の電気（ベッドライト／ソファーライト／フロアランプ／照明）にHomeKit照明を1つ紐づける。1つの回路には複数の照明を紐づけられるが、同じHomeKit照明は最大1つの回路にだけ所属できる。別の回路に既に紐づいている照明の追加はサーバー側でも拒否し、理由（accessory-linked）を返す（画面側でも該当候補は理由付きでdisable表示される）。紐づけを外せば他の回路でも再び選べる。取得済み一覧にある照明だけを紐づけられる。所有者専用。",
    request: z.object({
      circuit: circuitSchema,
      accessoryName: z.string().trim().min(1).max(120),
      roomName: z.string().trim().max(120).nullable().default(null),
    }),
    response: z.object({
      ok: z.boolean(),
      // why a link was refused; null on success
      reason: z
        .enum([
          "accessory-linked",
          "unknown-accessory",
          "unavailable",
        ])
        .nullable(),
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx))
        return { ok: false, reason: "unavailable" as const };
      const db = ctx.db<typeof schema>();
      const known = await db
        .select()
        .from(schema.homekitAccessories)
        .where(eq(schema.homekitAccessories.name, args.accessoryName));
      const match =
        known.find((a) => (a.roomName ?? null) === args.roomName) ?? known[0];
      if (!match) return { ok: false, reason: "unknown-accessory" as const };
      // One circuit per accessory (several accessories per
      // circuit stay allowed), enforced here as well as in the
      // UI (the UI disables candidates linked elsewhere, but a
      // stale window or a direct action call must not be able
      // to break it; the unique indexes from migration 0014
      // are the last line).
      // An accessory is the same one when the stored id matches
      // or name + room matches (ids may be missing on old rows).
      const allLinks = await db.select().from(schema.lightLinks);
      const sameAccessory = (l: (typeof allLinks)[number]) =>
        (match.accessoryId !== null &&
          l.accessoryId !== null &&
          l.accessoryId === match.accessoryId) ||
        (l.accessoryName === match.name &&
          (l.roomName ?? "") === (match.roomName ?? ""));
      const already = allLinks.find(
        (l) => l.circuit === args.circuit && sameAccessory(l),
      );
      if (already) {
        // idempotent re-link of the same pair; backfill/refresh
        // the stored id from the discovered row, unless another
        // link already carries that id (unique index)
        if (
          match.accessoryId &&
          already.accessoryId !== match.accessoryId &&
          !allLinks.some(
            (l) => l.id !== already.id && l.accessoryId === match.accessoryId,
          )
        ) {
          await db
            .update(schema.lightLinks)
            .set({ accessoryId: match.accessoryId })
            .where(eq(schema.lightLinks.id, already.id));
        }
        return { ok: true, reason: null };
      }
      if (allLinks.some(sameAccessory)) {
        return { ok: false, reason: "accessory-linked" as const };
      }
      await db.insert(schema.lightLinks).values({
        circuit: args.circuit,
        accessoryName: match.name,
        roomName: match.roomName,
        accessoryId: match.accessoryId,
      });
      // no server invalidation: the client's foreground
      // mutation invalidates only its config query locally
      // for the new link (policy note)
      return { ok: true, reason: null };
    },
  }),

  removeLightLink: defineAction({
    description:
      "部屋の電気へのHomeKit照明の紐づけを1つ外す。所有者専用。",
    request: z.object({ linkId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) return { ok: false };
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.lightLinks)
        .where(eq(schema.lightLinks.id, args.linkId));
      // no server invalidation: see addLightLink
      return { ok: true };
    },
  }),

  discoverAccessories: defineAction({
    description:
      "背景エージェントを起動してHomeKitの照明一覧を取得させ、設定で紐づけを選べるよう保存させる（結果は saveDiscoveredAccessories で書き戻される）。最短1分間隔。所有者専用。",
    request: z.object({}),
    response: z.object({
      status: z.enum(["pending", "busy", "unavailable", "failed"]),
      requestId: z.number().nullable(),
    }),
    async handler(ctx) {
      if (!isOwnerViewer(ctx)) {
        return { status: "unavailable" as const, requestId: null };
      }
      if (await loadPendingLight(ctx)) {
        return { status: "busy" as const, requestId: null };
      }
      const db = ctx.db<typeof schema>();
      const recent = await db
        .select()
        .from(schema.lightRequests)
        .where(eq(schema.lightRequests.kind, "discover"))
        .orderBy(desc(schema.lightRequests.id))
        .limit(1);
      if (
        recent[0] &&
        Date.now() - recent[0].createdAt.getTime() <
          LIGHT_DISCOVER_MIN_INTERVAL_MS
      ) {
        return { status: "busy" as const, requestId: null };
      }
      const { requestId, started } = await spawnLightJob(ctx, {
        kind: "discover",
        circuit: null,
        targetOn: null,
        expectsAction: "saveDiscoveredAccessories",
        prompt: (nonce, id) =>
          lightDiscoverPrompt({ slug: SPACE_SLUG, nonce, requestId: id }),
      });
      return {
        status: started ? ("pending" as const) : ("failed" as const),
        requestId,
      };
    },
  }),

  requestLightSync: defineAction({
    description:
      "双方向同期を1回実行する：背景エージェントが紐づけたHomeKit照明の現在のオン／オフを確認し、部屋の電気をリアルの状態に合わせる（結果は saveLightSync で書き戻される）。リアル連動または双方向同期トグルがオフ、または紐づけがない場合は何もしない。最短1分間隔。所有者専用。",
    request: z.object({
      // automatic (interval / on-open) vs the settings button;
      // automatic checks also respect the configured interval
      auto: z.boolean().default(false),
    }),
    response: z.object({
      status: z.enum([
        "pending",
        "busy",
        "skipped",
        "unavailable",
        "failed",
      ]),
      requestId: z.number().nullable(),
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) {
        return { status: "unavailable" as const, requestId: null };
      }
      const db = ctx.db<typeof schema>();
      const settings = await loadLightSettings(ctx);
      if (!settings.realLink || !settings.syncEnabled) {
        return { status: "skipped" as const, requestId: null };
      }
      if (args.auto) {
        const last = settings.lastSyncAt?.getTime() ?? 0;
        if (Date.now() - last < settings.syncIntervalMin * 60 * 1000) {
          return { status: "skipped" as const, requestId: null };
        }
      }
      const links = await db.select().from(schema.lightLinks);
      if (links.length === 0) {
        return { status: "skipped" as const, requestId: null };
      }
      if (await loadPendingLight(ctx)) {
        return { status: "busy" as const, requestId: null };
      }
      const recent = await db
        .select()
        .from(schema.lightRequests)
        .where(eq(schema.lightRequests.kind, "sync"))
        .orderBy(desc(schema.lightRequests.id))
        .limit(1);
      if (
        recent[0] &&
        Date.now() - recent[0].createdAt.getTime() <
          LIGHT_SYNC_MIN_INTERVAL_MS
      ) {
        return { status: "busy" as const, requestId: null };
      }
      const circuits = CIRCUITS.map((circuit) => ({
        circuit,
        targets: links
          .filter((l) => l.circuit === circuit)
          .map((l) => ({
            name: l.accessoryName,
            room: l.roomName,
            accessoryId: l.accessoryId,
          })),
      })).filter((c) => c.targets.length > 0);
      const { requestId, started } = await spawnLightJob(ctx, {
        kind: "sync",
        circuit: null,
        targetOn: null,
        auto: args.auto,
        expectsAction: "saveLightSync",
        prompt: (nonce, id) =>
          lightSyncPrompt({
            slug: SPACE_SLUG,
            nonce,
            requestId: id,
            circuits,
            auto: args.auto,
          }),
      });
      return {
        status: started ? ("pending" as const) : ("failed" as const),
        requestId,
      };
    },
  }),

  reportLightAwaitingApproval: defineAction({
    description:
      "背景エージェントがHomeKitコマンドの直前に呼ぶコールバック。許可カード待ちの間エージェントはコマンドの中で止まっていて報告できないため、事前報告が唯一の経路。コマンドが戻ったら（許可・拒否・失敗いずれでも）、次のアクションが結果保存（saveLightResult / saveDiscoveredAccessories / saveLightSync）になる場合は clear=true の取り下げを呼ばず結果保存へ進むこと（保存時点で報告は自動で閉じる。完了保存直後にページが同一セッションで再起動する実機記録があるため、完了前後の余分な往復を減らす原則）。結果保存以外の作業に移る場合だけ、移る前に clear=true で報告を取り下げ、許可済みの状態で案内ウィンドウが出続けないようにすること。連続するコマンドは1回の報告でまとめてよいが、後でまたコマンドを実行する時は改めて報告する。画面側は手動ジョブでは報告がサーバー時刻で15秒を超えて続いた場合にだけメインチャット確認の案内ウィンドウを出すので、許可不要・許可済みで猶予内に終わったジョブでは出ない（5秒基準ではない。画面が自動で始める双方向同期では、起動直後に案内が出ないよう表示自体をしないため、そのジョブの指示文では事前報告自体を省略させる。手動同期・照明操作・一覧取得では従来どおり報告必須で、恒常許可が確認できた場合の省略条件も従来どおり）。requestId と nonce が一致する呼び出しだけを受け付ける。",
    request: z.object({
      requestId: z.number().int().positive(),
      nonce: z.string().min(1).max(100),
      clear: z.boolean().optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await loadLightCallback(ctx, args.requestId, args.nonce);
      if (!row) return { ok: false };
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // Finished job: sweep any flag left standing (see
      // reportTalkAwaitingApproval for the full rationale).
      // No invalidation either way (write-back report,
      // policy note): the client's small job long poll
      // returns on the flag, instead of every report
      // refetching the whole light window. The guidance
      // timer runs from awaitingApprovalAt on the client,
      // so it opens on time regardless of arrival.
      if (row.state !== "pending") {
        if (row.awaitingApproval) {
          await db
            .update(schema.lightRequests)
            .set({ awaitingApproval: false, updatedAt: now })
            .where(eq(schema.lightRequests.id, row.id));
        }
        return { ok: true };
      }
      if (args.clear) {
        if (row.awaitingApproval) {
          await db
            .update(schema.lightRequests)
            .set({
              awaitingApproval: false,
              // the HomeKit command returned: report → clear
              // is the command's own measured span
              approvalClearedAt: now,
              updatedAt: now,
            })
            .where(eq(schema.lightRequests.id, row.id));
        }
        return { ok: true };
      }
      if (row.awaitingApproval) return { ok: true };
      await db
        .update(schema.lightRequests)
        .set({
          awaitingApproval: true,
          awaitingApprovalAt: now,
          approvalClearedAt: null,
          updatedAt: now,
        })
        .where(eq(schema.lightRequests.id, row.id));
      return { ok: true };
    },
  }),

  saveDiscoveredAccessories: defineAction({
    description:
      "背景エージェントが取得したHomeKit照明一覧（名前・部屋・種類・オンオフ・到達可否・アクセサリID）を保存するコールバック。discoverAccessories が発行した requestId と nonce が一致する呼び出しだけを受け付け、一覧を丸ごと置き換える。アクセサリIDは所有者DBにだけ保存し、クライアント応答・画面・gitには出さない（次回以降の操作で名前解決の往復を省略するため）。",
    request: z.object({
      requestId: z.number().int().positive(),
      nonce: z.string().min(1).max(100),
      accessories: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(120),
            room: z.string().trim().max(120).nullable().optional(),
            kind: z.string().trim().max(60).nullable().optional(),
            isOn: z.boolean().nullable().optional(),
            reachable: z.boolean().nullable().optional(),
            accessoryId: z.string().trim().min(1).max(200).nullable().optional(),
          }),
        )
        .max(80),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await loadLightCallback(ctx, args.requestId, args.nonce);
      if (!row) return { ok: false };
      if (row.state === "done") return { ok: true };
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // de-duplicate by name+room, keeping the first report
      const seen = new Set<string>();
      const unique = args.accessories.filter((a) => {
        const key = `${a.name}\n${a.room ?? ""}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      await db.delete(schema.homekitAccessories);
      for (const a of unique) {
        await db.insert(schema.homekitAccessories).values({
          name: a.name,
          roomName: a.room ?? null,
          accessoryId: a.accessoryId ?? null,
          kind: a.kind ?? null,
          isOn: a.isOn ?? null,
          reachable: a.reachable ?? null,
          updatedAt: now,
        });
      }
      // Backfill existing links with the freshly discovered ids
      // (matched by name + room), so links saved before ids were
      // stored also skip name resolution from the next job on.
      // Never write an id another link already
      // carries (unique index) — that would mean the discovered
      // list renamed/reassigned an accessory, and guessing
      // which link owns it could switch the wrong light.
      const links = await db.select().from(schema.lightLinks);
      for (const link of links) {
        const match = unique.find(
          (a) =>
            a.name === link.accessoryName &&
            (a.room ?? null) === (link.roomName ?? null),
        );
        if (
          match?.accessoryId &&
          link.accessoryId !== match.accessoryId &&
          !links.some(
            (l) => l.id !== link.id && l.accessoryId === match.accessoryId,
          )
        ) {
          await db
            .update(schema.lightLinks)
            .set({ accessoryId: match.accessoryId })
            .where(eq(schema.lightLinks.id, link.id));
          link.accessoryId = match.accessoryId;
        }
      }
      await db
        .update(schema.lightRequests)
        .set({
          state: "done",
          ok: true,
          note: null,
          awaitingApproval: false,
          // the result save itself closes a standing approval
          // report (the agent no longer clears first when the
          // save is its next action — see prompts.ts); stamp
          // that closing so the report→clear span stays
          // measured instead of going null
          ...(row.awaitingApproval && !row.approvalClearedAt
            ? { approvalClearedAt: now }
            : {}),
          finishedAt: now,
          updatedAt: now,
        })
        .where(eq(schema.lightRequests.id, row.id));
      await stampTalkLightJobDone(ctx, row.id, true, now);
      // No server invalidation at all (write-back, policy
      // note above): the LightJobWatcher's job long poll
      // returns on the finish and the client then refetches
      // lights/config locally, so the accessory list
      // refreshes without a bridge event at the completion
      // save. If the page was closed while this completed,
      // the next open fetches the config query fresh, so the
      // list is current then.
      return { ok: true };
    },
  }),

  saveLightResult: defineAction({
    description:
      "背景エージェントが電気操作（紐づけたHomeKit照明のオン／オフ）の結果、または取得・同期の失敗を保存するコールバック。requestId と nonce が一致する呼び出しだけを受け付ける。確認できた照明の状態も一覧へ反映する。",
    request: z.object({
      requestId: z.number().int().positive(),
      nonce: z.string().min(1).max(100),
      ok: z.boolean(),
      note: z.string().trim().max(200).nullable().optional(),
      states: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(120),
            isOn: z.boolean(),
            accessoryId: z
              .string()
              .trim()
              .min(1)
              .max(200)
              .nullable()
              .optional(),
          }),
        )
        .max(80)
        .optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await loadLightCallback(ctx, args.requestId, args.nonce);
      if (!row) return { ok: false };
      if (row.state === "done") return { ok: true };
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const allLinks = await db.select().from(schema.lightLinks);
      for (const s of args.states ?? []) {
        await db
          .update(schema.homekitAccessories)
          .set({
            isOn: s.isOn,
            ...(s.accessoryId ? { accessoryId: s.accessoryId } : {}),
            updatedAt: now,
          })
          .where(eq(schema.homekitAccessories.name, s.name));
        if (s.accessoryId) {
          // Backfill the link's id only when the target link is
          // unambiguous (this job's circuit, or a single name
          // match for the "all" job) and no other link already
          // carries the id — unique index, and a
          // guessed owner could switch the wrong light.
          const candidates = allLinks.filter(
            (l) =>
              l.accessoryName === s.name &&
              (row.circuit === null || l.circuit === row.circuit),
          );
          const target = candidates.length === 1 ? candidates[0] : undefined;
          if (
            target &&
            target.accessoryId !== s.accessoryId &&
            !allLinks.some(
              (l) => l.id !== target.id && l.accessoryId === s.accessoryId,
            )
          ) {
            await db
              .update(schema.lightLinks)
              .set({ accessoryId: s.accessoryId })
              .where(eq(schema.lightLinks.id, target.id));
            target.accessoryId = s.accessoryId;
          }
        }
      }
      await db
        .update(schema.lightRequests)
        .set({
          state: "done",
          ok: args.ok,
          note: args.note ?? null,
          awaitingApproval: false,
          // result save closes a standing approval report;
          // stamp the closing (see saveDiscoveredAccessories)
          ...(row.awaitingApproval && !row.approvalClearedAt
            ? { approvalClearedAt: now }
            : {}),
          finishedAt: now,
          updatedAt: now,
        })
        .where(eq(schema.lightRequests.id, row.id));
      await stampTalkLightJobDone(ctx, row.id, args.ok, now);
      // Final result: no server invalidation at all
      // (write-back, policy note above). The LightJobWatcher's
      // job long poll returns on the finish; the failure
      // note, reaction line, and the talkReply timings
      // refresh come from that observation. Config is not
      // refetched here either (it would re-render the
      // near-fullscreen frosted light window at the finish
      // moment); confirmed accessory states ride along on
      // the next discovery/sync/open refresh.
      return { ok: true };
    },
  }),

  saveLightSync: defineAction({
    description:
      "背景エージェントが確認した紐づけ照明の現在状態を保存し、部屋の電気をリアルの状態に合わせるコールバック（双方向同期）。回路ごとに、紐づけた照明のどれか1つでもオンなら部屋もオン、すべてオフなら部屋もオフ。requestId と nonce が一致する呼び出しだけを受け付ける。",
    request: z.object({
      requestId: z.number().int().positive(),
      nonce: z.string().min(1).max(100),
      circuits: z
        .array(
          z.object({
            circuit: circuitSchema,
            states: z
              .array(
                z.object({
                  name: z.string().trim().min(1).max(120),
                  isOn: z.boolean(),
                  accessoryId: z
                    .string()
                    .trim()
                    .min(1)
                    .max(200)
                    .nullable()
                    .optional(),
                }),
              )
              .max(80),
          }),
        )
        .max(4),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await loadLightCallback(ctx, args.requestId, args.nonce);
      if (!row) return { ok: false };
      if (row.state === "done") return { ok: true };
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const settings = await loadLightSettings(ctx);
      // Only follow the real state while real link is on, and not
      // over a room toggle the user made after this sync started
      // (their newer intent wins; the next sync reconciles).
      const applyToRoom =
        settings.realLink &&
        (!settings.updatedAt ||
          settings.updatedAt.getTime() <= row.createdAt.getTime());
      const roomUpdate: Partial<LightSettingsRow> = {};
      const allLinks = await db.select().from(schema.lightLinks);
      for (const c of args.circuits) {
        for (const s of c.states) {
          await db
            .update(schema.homekitAccessories)
            .set({
              isOn: s.isOn,
              ...(s.accessoryId ? { accessoryId: s.accessoryId } : {}),
              updatedAt: now,
            })
            .where(eq(schema.homekitAccessories.name, s.name));
          if (s.accessoryId) {
            // same collision-safe backfill as saveLightResult,
            // scoped to this circuit's link of that name
            const target = allLinks.find(
              (l) => l.circuit === c.circuit && l.accessoryName === s.name,
            );
            if (
              target &&
              target.accessoryId !== s.accessoryId &&
              !allLinks.some(
                (l) => l.id !== target.id && l.accessoryId === s.accessoryId,
              )
            ) {
              await db
                .update(schema.lightLinks)
                .set({ accessoryId: s.accessoryId })
                .where(eq(schema.lightLinks.id, target.id));
              target.accessoryId = s.accessoryId;
            }
          }
        }
        if (applyToRoom && c.states.length > 0) {
          const on = c.states.some((s) => s.isOn);
          Object.assign(roomUpdate, circuitUpdate(c.circuit, on));
        }
      }
      await db
        .update(schema.lightSettings)
        .set({ ...roomUpdate, lastSyncAt: now })
        .where(eq(schema.lightSettings.id, 1));
      await db
        .update(schema.lightRequests)
        .set({
          state: "done",
          ok: true,
          note: null,
          awaitingApproval: false,
          // result save closes a standing approval report;
          // stamp the closing (see saveDiscoveredAccessories)
          ...(row.awaitingApproval && !row.approvalClearedAt
            ? { approvalClearedAt: now }
            : {}),
          finishedAt: now,
          updatedAt: now,
        })
        .where(eq(schema.lightRequests.id, row.id));
      await stampTalkLightJobDone(ctx, row.id, true, now);
      // Final result: no server invalidation at all
      // (write-back, policy note above). The room circuits
      // saved above reach the page through the client: the
      // LightJobWatcher's job long poll returns on the
      // finish (manual and automatic sync alike) and the
      // client refetches lights/room + config locally, so
      // the room follows the real state without a bridge
      // event at the completion save.
      return { ok: true };
    },
  }),

  getTaskStatus: defineAction({
    description:
      "時計の隣に表示する、メインチャット／サブチャットで実行中の作業のスナップショット（最大4行・更新時刻・確認中かどうか）を返す。確認中はwaitMs（最大15000）のロングポーリングで保持し、状態・内容・更新時刻の変化で即返す（結果保存は無効化を送らない書き戻し）。所有者以外には available=false を即返す。",
    request: z.object({ lang: langSchema, waitMs: waitMsSchema }),
    response: taskStatusOut,
    async handler(ctx, args): Promise<z.infer<typeof taskStatusOut>> {
      // One snapshot read, re-run on the long-poll check
      // interval while checking; the timeout sweep inside
      // flips a stuck check to idle, which is itself the
      // signature change that ends the hold (read-side
      // sweep, no invalidation — policy note).
      const load = async (): Promise<z.infer<typeof taskStatusOut>> => {
      if (!isOwnerViewer(ctx)) {
        return {
          available: false,
          lines: [],
          state: "idle",
          note: null,
          updatedAt: null,
        };
      }
      const row = await loadTaskStatusRow(ctx);
      if (!row) {
        return {
          available: true,
          lines: [],
          state: "idle",
          note: null,
          updatedAt: null,
        };
      }
      // A check that never reported back must not spin forever.
      let state = row.state;
      let note = row.note;
      if (
        state === "checking" &&
        row.requestedAt &&
        Date.now() - row.requestedAt.getTime() > TASK_CHECK_TIMEOUT_MS
      ) {
        state = "idle";
        note = "timeout";
        const db = ctx.db<typeof schema>();
        await db
          .update(schema.taskStatus)
          .set({ state, note, nonce: null })
          .where(eq(schema.taskStatus.id, 1));
      }
      return {
        available: true,
        lines: parseLines(row.lines),
        state,
        note: localiseNote(note, args.lang),
        updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
      };
      };
      return longPollSnapshot(
        args.waitMs,
        load,
        (snapshot) => snapshot.available && snapshot.state === "checking",
        (snapshot) =>
          JSON.stringify([
            snapshot.available,
            snapshot.state,
            snapshot.note,
            snapshot.updatedAt,
            snapshot.lines,
          ]),
      );
    },
  }),

  requestTaskStatus: defineAction({
    description:
      "メインチャット／サブチャットで実行中の作業をエージェントに確認させ、結果を saveTaskStatus で保存させる。トークン消費を抑えるため最短5分間隔に制限され、間隔内は started=false で現在のスナップショットをそのまま返す。",
    request: z.object({ lang: langSchema }),
    response: z.object({
      started: z.boolean(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) {
        throw new Error(MESSAGES[args.lang].ownerOnly);
      }
      const db = ctx.db<typeof schema>();
      const row = await loadTaskStatusRow(ctx);
      const now = Date.now();
      if (
        row?.requestedAt &&
        now - row.requestedAt.getTime() < TASK_CHECK_MIN_INTERVAL_MS
      ) {
        return {
          started: false,
          message:
            row.state === "checking"
              ? MESSAGES[args.lang].checkingNow
              : MESSAGES[args.lang].justChecked,
        };
      }
      const nonce = crypto.randomUUID();
      const values = {
        id: 1,
        state: "checking" as const,
        note: null,
        nonce,
        requestedAt: new Date(now),
      };
      if (row) {
        await db
          .update(schema.taskStatus)
          .set(values)
          .where(eq(schema.taskStatus.id, 1));
      } else {
        await db.insert(schema.taskStatus).values({ ...values, lines: "[]" });
      }
      const spawned = await ctx.agent.spawnTask(
        taskStatusCheckPrompt(SPACE_SLUG, nonce, args.lang),
        { expectsAction: "saveTaskStatus", dedupeKey: `${SPACE_SLUG}-task-${nonce}` },
      );
      // No server invalidation for this foreground start
      // (policy note above): the client's mutation
      // invalidates just the taskStatus query locally on
      // success (and on error), so the checking state shows
      // at once, and the checking-only long poll then
      // observes the silent write-back completion.
      if (!spawned.ok) {
        await db
          .update(schema.taskStatus)
          .set({
            state: "idle",
            note: "start-failed",
            nonce: null,
          })
          .where(eq(schema.taskStatus.id, 1));
        return { started: false, message: MESSAGES[args.lang].startFailed };
      }
      return { started: true, message: MESSAGES[args.lang].checking };
    },
  }),

  saveTaskStatus: defineAction({
    description:
      "エージェントが確認した実行中作業のスナップショット（最大4行）を保存する。requestTaskStatus が発行した nonce が一致する呼び出しだけを受け付ける。",
    request: z.object({
      nonce: z.string().min(1).max(100),
      lines: z.array(z.string().trim().min(1).max(80)).min(1).max(4),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      // The spawned task's callback runs without a viewer; a present
      // non-owner viewer is rejected, and the nonce must match the
      // pending request either way.
      if (ctx.viewer && !isOwnerViewer(ctx)) {
        throw new Error("この操作は所有者とそのエージェントだけが実行できます");
      }
      const row = await loadTaskStatusRow(ctx);
      if (!row || !row.nonce || row.nonce !== args.nonce) {
        return { ok: false };
      }
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.taskStatus)
        .set({
          lines: JSON.stringify(args.lines.slice(0, 4)),
          state: "idle",
          note: null,
          nonce: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.taskStatus.id, 1));
      // No server invalidation (write-back, policy note
      // above): while a check is running the client's
      // taskStatus long poll holds the read and returns on
      // this save, so the result appears without a bridge
      // event at the completion moment.
      return { ok: true };
    },
  }),


  // ---- Manual three-way restart-isolation experiments ----
  // Diagnostic-window buttons only, owner-pressed, never
  // automatic (measures 1+2 scope; not measures 3-6). These
  // are the only senders of a server invalidation outside
  // the normal foreground paths (diagExperimentInvalidateKeys):
  // normal write-backs and automatic paths never call it
  // (policy note at the top of this file), and these stay
  // only so the notification hypothesis remains testable
  // on purpose, including from a background callback
  // (experiment B). Device
  // restarts cluster after background-agent completion saves,
  // but whether the trigger is (i) the server invalidation
  // notification / refetch-render wave, (ii) the background
  // agent completion / expectsAction callback itself, or
  // (iii) the DB update + invalidation without an agent is
  // unproven — no official backing for any reading; these
  // three foreground/background probes separate them:
  //   A: foreground action, invalidation only, no DB write,
  //      no agent (runDiagExperimentA).
  //   B: minimal background agent whose only act is the
  //      saveDiagExperiment callback, under three
  //      invalidation conditions (none / lights-job only /
  //      lights room+job as one event).
  //   C: foreground action, a sync-completion-like DB write
  //      (light_settings.lastSyncAt only; room circuits
  //      unchanged) plus the current key set, no agent
  //      (runDiagExperimentC).
  // Reading: A restarts -> invalidation/refetch wave is
  // likely; B-none restarts -> agent completion itself is
  // likely; only B-current restarts -> invalidation is
  // likely; C does not restart but B does -> the agent
  // completion path, not the DB write or invalidation, is
  // the prime suspect. Journal codes are fixed
  // (exp-a-*/exp-b-*/exp-c-save in reloadDiag.ts); no ids,
  // names, or text are recorded. Experiment B is kept out
  // of the agent-lifecycle records (its own exp-b-* codes),
  // so it never mixes with real light/chat/task runs.

  runDiagExperimentA: defineAction({
    description:
      "再起動切り分け実験A（計測ウィンドウのボタンで所有者が押した時だけ）：前景アクションから、完了時と同等のキー組み合わせを1イベントで無効化するだけ。DB更新も背景エージェント起動もしない。組み合わせは lights（room+job）／chatHistory+lights（room+job。実在しないrequestIdを使わないためtalkReplyは含めない）／taskStatus。所有者専用。",
    request: z.object({
      combo: z.enum(["lights", "chat-lights", "task"]),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) return { ok: false };
      const keys =
        args.combo === "lights"
          ? [
              ["lights", "room"],
              ["lights", "job"],
            ]
          : args.combo === "chat-lights"
            ? [
                ["chatHistory"],
                ["lights", "room"],
                ["lights", "job"],
              ]
            : [["taskStatus"]];
      diagExperimentInvalidateKeys(ctx, keys);
      return { ok: true };
    },
  }),

  runDiagExperimentC: defineAction({
    description:
      "再起動切り分け実験C（計測ウィンドウのボタンで所有者が押した時だけ）：背景エージェントを使わず、前景アクションで同期完了と同等のDB更新（light_settingsのlastSyncAt更新のみ。部屋回路のオン／オフは変えない）と現行相当キー（lights/room+lights/job、1イベント）の無効化を行う。lastSyncAtが更新されるため、次回自動同期は設定間隔分遅れる可能性がある。所有者専用。",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      if (!isOwnerViewer(ctx)) return { ok: false };
      const db = ctx.db<typeof schema>();
      await loadLightSettings(ctx);
      await db
        .update(schema.lightSettings)
        .set({ lastSyncAt: new Date() })
        .where(eq(schema.lightSettings.id, 1));
      diagExperimentInvalidateKeys(ctx, [
        ["lights", "room"],
        ["lights", "job"],
      ]);
      return { ok: true };
    },
  }),

  startDiagExperimentB: defineAction({
    description:
      "再起動切り分け実験B開始（計測ウィンドウのボタンで所有者が押した時だけ）：最小の背景エージェントを1回起動し、専用コールバック saveDiagExperiment を1回呼んで終了させる。条件は無効化なし／最小キー（lights/jobのみ）／現行相当キー（lights/room+lights/jobを1イベント）で、無効化はコールバック保存時に条件どおり行う。同時に1つまで（実行中は started=false、3分でタイムアウト復帰）。HomeKit操作・許可報告・チャット返答・作業確認はさせない。所有者専用。",
    request: z.object({
      condition: z.enum(["none", "min", "current"]),
    }),
    response: z.object({ started: z.boolean() }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) return { started: false };
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.diagExperiment);
      const row = rows[0];
      const now = new Date();
      if (
        row?.state === "pending" &&
        row.createdAt &&
        now.getTime() - row.createdAt.getTime() < DIAG_EXPERIMENT_TIMEOUT_MS
      ) {
        return { started: false };
      }
      const nonce = crypto.randomUUID();
      const values = {
        id: 1,
        nonce,
        condition: args.condition,
        state: "pending" as const,
        createdAt: now,
        finishedAt: null,
      };
      if (row) {
        await db
          .update(schema.diagExperiment)
          .set(values)
          .where(eq(schema.diagExperiment.id, 1));
      } else {
        await db.insert(schema.diagExperiment).values(values);
      }
      const spawned = await ctx.agent.spawnTask(
        diagExperimentPrompt(SPACE_SLUG, nonce),
        {
          expectsAction: "saveDiagExperiment",
          dedupeKey: `${SPACE_SLUG}-diag-exp-${nonce}`,
        },
      );
      if (!spawned.ok) {
        await db
          .update(schema.diagExperiment)
          .set({ state: "idle", nonce: null })
          .where(eq(schema.diagExperiment.id, 1));
        return { started: false };
      }
      return { started: true };
    },
  }),

  saveDiagExperiment: defineAction({
    description:
      "再起動切り分け実験Bの専用コールバック。startDiagExperimentB が発行した nonce が一致する呼び出しだけを受け付け、条件どおりの無効化（なし／lights/jobのみ／lights/room+lights/jobを1イベント）をして終了する。冪等（完了済みへの再呼び出しは何もしない）。",
    request: z.object({ nonce: z.string().min(1).max(100) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (ctx.viewer && !isOwnerViewer(ctx)) return { ok: false };
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.diagExperiment);
      const row = rows[0];
      if (!row || !row.nonce || row.nonce !== args.nonce) {
        return { ok: false };
      }
      if (row.state === "done") return { ok: true };
      await db
        .update(schema.diagExperiment)
        .set({ state: "done", finishedAt: new Date() })
        .where(eq(schema.diagExperiment.id, 1));
      if (row.condition === "min") {
        diagExperimentInvalidateKeys(ctx, [["lights", "job"]]);
      } else if (row.condition === "current") {
        diagExperimentInvalidateKeys(ctx, [
          ["lights", "room"],
          ["lights", "job"],
        ]);
      }
      // condition "none": deliberately no invalidation at
      // all — that absence is the experiment.
      return { ok: true };
    },
  }),

  getDiagExperiment: defineAction({
    description:
      "再起動切り分け実験Bの状態（条件・実行中／完了／タイムアウト）を返す。計測ウィンドウが実行中だけポーリングして完了観測をジャーナルへ記録するために使う。所有者以外には available=false。",
    request: z.object({}),
    response: z.object({
      available: z.boolean(),
      state: z.enum(["idle", "pending", "done", "timeout"]),
      condition: z.enum(["none", "min", "current"]).nullable(),
    }),
    async handler(ctx) {
      if (!isOwnerViewer(ctx)) {
        return { available: false, state: "idle" as const, condition: null };
      }
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.diagExperiment);
      const row = rows[0];
      if (!row) {
        return { available: true, state: "idle" as const, condition: null };
      }
      const timedOut =
        row.state === "pending" &&
        row.createdAt !== null &&
        Date.now() - row.createdAt.getTime() >= DIAG_EXPERIMENT_TIMEOUT_MS;
      return {
        available: true,
        state: timedOut ? ("timeout" as const) : row.state,
        condition: row.condition,
      };
    },
  }),

} satisfies ActionsModule;
