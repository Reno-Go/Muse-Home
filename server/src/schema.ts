import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

// Talk history with the character: one row per message (the user's input and
// the character's reply), saved only for the owner so past
// conversations can be re-read in the history window on a later visit.
export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // "character" is the current value; rows saved before the rename
  // hold a legacy value and are normalised to "character" on read
  // (see actions.ts), so no data migration is needed.
  role: text("role", { enum: ["user", "character"] }).notNull(),
  text: text("text").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One row per talk exchange. The user's message is saved to
// chat_messages at send time. The one exception is the
// light-button fixed line (route "button-light-on" /
// "button-light-off"): it is not a conversation, so neither
// a user message nor a character message is saved —
// user_message_id holds the sentinel 0 (the column predates
// this route and is NOT NULL; no code joins on it) and the
// fixed line itself is kept in reply_text below, so the
// whole voice pipeline (daemon generation at save, the
// insurance queue, getTalkReply long polling, playback
// sessions, unheard resume, timings) is reused exactly as
// for a chat reply without polluting the chat history.
// Plain chat is answered by direct
// inference inside talkToCharacter; tool-needing requests spawn
// the background agent and its reply comes back through the
// saveAgentReply callback (authenticated by `nonce`). Either
// route inserts the character message once and flips this row
// to "done". "failed" means neither route produced a reply in
// time; a late agent reply is still accepted so an operation
// result is never lost.
export const talkRequests = sqliteTable("talk_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  nonce: text("nonce").notNull(),
  state: text("state", { enum: ["pending", "done", "failed"] })
    .notNull()
    .default("pending"),
  userMessageId: integer("user_message_id").notNull(),
  replyMessageId: integer("reply_message_id"),
  // The fixed line itself, only for the history-less
  // button-light routes (reply_message_id stays null
  // there); null on every chat row, whose reply lives in
  // chat_messages. The insurance claim/complete and the
  // talk-reply reads take the text from here when no reply
  // message exists, so the queue never needs a history row
  // to hand the worker. Because there is no history row,
  // there is also nothing for getChatHistory to mask: the
  // "…" mask for this route is the bubble alone, held until
  // playback starts exactly as for chat.
  replyText: text("reply_text"),
  // Set by the agent (reportTalkAwaitingApproval) just
  // before an operation that may raise a permission card in
  // the main chat (while the card waits the agent cannot
  // report), and cleared by the agent (clear=true) as soon
  // as that operation returns, so the guidance never lingers
  // in the approved state; the final reply (saveAgentReply)
  // also clears it. The room shows its "check the main chat"
  // window only once `awaitingApprovalAt` is older than the
  // grace period by the server clock — 5 seconds for a talk
  // operation in general, 15 seconds when the standing
  // report is for a HomeKit light operation
  // (`awaitingApprovalLight`, set from the report's
  // lightOperation flag; see the measured rationale at
  // LIGHT_APPROVAL_GRACE_MS in client/src/App.tsx) — so an
  // operation that needed no approval and finished within
  // the grace never shows it, and reopening the page does
  // not restart the grace period. The timestamp also
  // extends the reply timeout: the user may take a while to
  // notice and approve.
  awaitingApproval: integer("awaiting_approval", { mode: "boolean" })
    .notNull()
    .default(false),
  awaitingApprovalAt: integer("awaiting_approval_at", {
    mode: "timestamp_ms",
  }),
  // True only while the standing approval report above is
  // for a HomeKit light operation the background agent is
  // doing inside this talk (a named light, a scene, a mixed
  // request — the chat fast/choice routes run as light jobs
  // instead and never set this). It selects the longer
  // 15-second light grace on the client; cleared together
  // with the report so a later non-light operation in the
  // same talk gets the plain 5 seconds again.
  awaitingApprovalLight: integer("awaiting_approval_light", {
    mode: "boolean",
  })
    .notNull()
    .default(false),
  // Which route handled this talk, recorded when the route
  // is decided so the diagnostic round-trip readout can say
  // whose timings these are (inference direct / chat light
  // fast / chat light choice / background agent) instead of
  // one undifferentiated row of spans: a slow reply is
  // attributed by splitting inference vs agent round trip
  // vs HomeKit write vs TTS vs playback start, and that
  // split only reads correctly per route (the fast route
  // has no inference or agent span to show, the choice
  // route's wait for the pick is not processing time, and
  // so on). Null on rows saved before this column; the
  // timings read derives those from the stamps they do
  // have, and leaves it null when even that is unclear.
  route: text("route", {
    enum: [
      "inference",
      "chat-light-fast",
      "chat-light-choice",
      "agent",
      // light button (or room lamp tap) switched a circuit
      // or all circuits on / off with the voice on: the same
      // deterministic fixed line as the chat fast route,
      // spoken the same way, but history-less (see above)
      "button-light-on",
      "button-light-off",
    ],
  }),
  // Choice route stamps: when the pick window's wait was
  // stored (send → choice shown) and when the pick/cancel
  // landed (choice wait, then pick → reply save), so the
  // user's thinking time is never read as processing time.
  lightChoiceShownAt: integer("light_choice_shown_at", {
    mode: "timestamp_ms",
  }),
  lightChoicePickedAt: integer("light_choice_picked_at", {
    mode: "timestamp_ms",
  }),
  // The real-light job a fast/choice chat switch started,
  // if any: its id (so the job's result save can stamp the
  // completion back here), when starting it returned, and
  // when its result landed with its ok. The reply itself
  // saves before the real lights finish, so without these
  // the readout would close the round trip at the reply
  // and the HomeKit write — often the slowest part — would
  // be invisible; done/ok stay null while the job is still
  // running (shown as not-yet-measured, never as done).
  lightJobId: integer("light_job_id"),
  lightJobStartedAt: integer("light_job_started_at", {
    mode: "timestamp_ms",
  }),
  lightJobDoneAt: integer("light_job_done_at", { mode: "timestamp_ms" }),
  lightJobOk: integer("light_job_ok", { mode: "boolean" }),
  // Display language at send time; the voice worker (or the
  // fallback privileged TTS) needs it after the agent callback.
  lang: text("lang", { enum: ["ja", "en"] }).notNull().default("ja"),
  // Ambiguous chat light request awaiting the user's pick in
  // the choice window (see actions.ts): the on/off is known
  // deterministically but the target circuit is not, so the
  // request stays "pending" with these set instead of letting
  // inference or the agent guess which light to switch. The
  // pick (chooseTalkLight) runs the same fast route as a
  // uniquely-targeted request, or saves a short cancel reply.
  // Past light_choice_expires_at, or once a newer send
  // supersedes this request, the stored choice is dead and
  // choosing must not operate anything. Null on every request
  // that never entered the choice route; cleared when the
  // choice is taken, expires, or is superseded.
  lightChoiceTargetOn: integer("light_choice_target_on", {
    mode: "boolean",
  }),
  lightChoiceExpiresAt: integer("light_choice_expires_at", {
    mode: "timestamp_ms",
  }),
  // Voice for the reply, requested only when the voice toggle was
  // on at send time. Saving the reply first generates the whole
  // reply's audio in one privileged TTS call (main leg: the
  // VM-side resident daemon over its Unix socket, which accepts
  // the request at once and returns the audio on the same
  // socket) and stores it with the reply (voice_state="ready",
  // one talk_voice_chunks row, seq=0 of total=1). Only when
  // that fails and the authenticated insurance worker is
  // configured (VOICE_WORKER_TOKEN_SHA256 in the gitignored
  // real config) does the same save enqueue a voice request on
  // this row (voice_requested_at / voice_deadline_at below,
  // voice_state="pending") for the worker to claim, generate,
  // and write back through completeVoiceRequest. With no
  // usable TTS the reply is saved alone either way.
  // voice_state: "none" = not requested, "pending" = insurance
  // queue waiting, audio not saved yet, "ready" = audio saved,
  // "failed" = daemon/TTS and any insurance attempt failed or
  // timed out, so the client reads the reply with the device
  // voice instead.
  voiceRequested: integer("voice_requested", { mode: "boolean" })
    .notNull()
    .default(false),
  voiceState: text("voice_state", {
    enum: ["none", "pending", "ready", "failed"],
  })
    .notNull()
    .default("none"),
  voiceTotal: integer("voice_total"),
  voiceUpdatedAt: integer("voice_updated_at", { mode: "timestamp_ms" }),
  // Insurance-queue state (all null / 0 on rows that never
  // entered the queue: voice off, the daemon route succeeded,
  // or rows saved before this queue existed).
  // voice_requested_at is when the reply save enqueued the
  // request after the daemon route failed, voice_deadline_at
  // is when the client gives up on the worker and falls back
  // to the device voice
  // (worker-timeout), voice_claimed_at is the first claim (the
  // worker-wait timing is claimed − requested; a re-claim after
  // a claim lease expires keeps the first stamp),
  // voice_claim_expires_at is the current claim's lease, and
  // voice_claim_id identifies the current claim: complete/fail
  // must present it, so a stale worker whose lease expired and
  // was re-claimed cannot write back over the new claim. The
  // claim id is a per-request random value returned only to the
  // token-authenticated worker; it is never sent to the client,
  // shown on screen, logged, or written to git/README.
  // voice_attempts counts claims (bounded, so a repeatedly
  // dying worker cannot hold the reply behind "…" forever).
  // voice_completed_at is the audio-settled stamp on BOTH
  // producing paths — the reply save on a daemon success,
  // the worker's write-back on the insurance route (where
  // the generation span is completed − claimed) — kept for
  // the settled → playback span. It is therefore not
  // insurance evidence on its own: the diagnostic voice
  // path is insurance only when requested + claimed +
  // completed all stand, and daemon when the TTS stamps
  // stand with no queue entry (voicePathForRow in
  // actions.ts; reading completed alone mislabelled daemon
  // successes as insurance on device, 2026-12-31).
  voiceRequestedAt: integer("voice_requested_at", {
    mode: "timestamp_ms",
  }),
  voiceDeadlineAt: integer("voice_deadline_at", { mode: "timestamp_ms" }),
  voiceClaimedAt: integer("voice_claimed_at", { mode: "timestamp_ms" }),
  voiceClaimExpiresAt: integer("voice_claim_expires_at", {
    mode: "timestamp_ms",
  }),
  voiceClaimId: text("voice_claim_id"),
  voiceAttempts: integer("voice_attempts").notNull().default(0),
  voiceCompletedAt: integer("voice_completed_at", {
    mode: "timestamp_ms",
  }),
  // Why generated audio is absent when voice_state="failed":
  // short stage code(s) — the privileged-TTS (daemon route)
  // handler's codes first, joined with "+" to the insurance
  // queue's worker-timeout / worker-failed (or a
  // worker-supplied worker-* code) when both legs failed.
  // While the insurance queue is still pending the daemon
  // codes are recorded here but not exposed as a final
  // failure (see talkTimings in actions.ts). Handler codes
  // are the Unix-socket daemon route's (socket-unreachable /
  // socket-error / socket-timeout / socket-invalid-audio /
  // socket-disabled / socket-lang-unsupported); rows saved
  // before the unused HTTP/wrapper legs were removed may
  // still hold those legs' codes. Shown in
  // the diagnostic readout so a silent fallback can be told
  // apart from a playback failure. Null when audio was saved
  // or voice was off. Never carries reply text or paths.
  voiceFailReason: text("voice_fail_reason"),
  // Two-class voice cache (VM-side wrapper/daemon own the
  // cache; the space decides the class from the reply's
  // route): "pinned" for a fixed/deterministic phrase (the
  // chat-light fast/choice replies, the choice cancel
  // line, and the button-light on/off lines — the same finite
  // set of wordings, cached without limit and never
  // evicted), "transient" for an ordinary inference/agent
  // reply (bounded cache, newest 200 by default). Recorded
  // at reply save so the insurance queue's claim can hand
  // the class to its agent and the timings readout can say
  // which class a TTS span belongs to. Null on rows saved
  // before this column and when no voice was requested.
  voiceCacheClass: text("voice_cache_class", {
    enum: ["pinned", "transient"],
  }),
  // What the cache actually did for this reply, reported by
  // the daemon (x-home-voice-cache header) or the insurance
  // agent on complete (from the VM-side wrapper's stdout
  // status line): pinned-hit / pinned-miss / transient-hit /
  // transient-miss, or "bypass" when no cache sat on the
  // generation (cache disabled, pre-two-class setup). Null
  // when unmeasured (old daemon
  // without the header, supplied audio, insurance agent did
  // not report, voice off/failed) — a hit is never inferred
  // from a short TTS span. Shown in the diagnostic readout
  // next to the TTS span so a pinned hit is not read as a
  // fast generation.
  voiceCacheStatus: text("voice_cache_status", {
    enum: [
      "pinned-hit",
      "pinned-miss",
      "transient-hit",
      "transient-miss",
      "bypass",
    ],
  }),
  // Set by the client (markTalkVoiceStarted) the moment the
  // reply's voice actually starts playing — the first generated
  // chunk, or the device-voice fallback. Until then the reply
  // text stays hidden everywhere: the bubble shows "…" and
  // getChatHistory masks the reply as "…", so the words never
  // appear before they are heard. Null while still waiting (or
  // when no voice was requested).
  voiceStartedAt: integer("voice_started_at", { mode: "timestamp_ms" }),
  // Round-trip timings, so a slow reply can be split into its
  // parts instead of guessed at: created_at is the send,
  // spawned_at is when starting the background agent returned,
  // agent_ms / tts_ms are measured by the agent itself and passed
  // to saveAgentReply (agent start → reply decided / TTS start,
  // and the one TTS call; null when the agent could not measure
  // them — never estimated), reply_saved_at is when the reply
  // save (with its audio, or its insurance voice request)
  // completed,
  // and voice_started_at above
  // is when playback actually began on the client. On the
  // daemon route the queue stamps (requested/claimed) stay
  // null and the TTS stamps carry the generation span
  // (worker wait = 0); voice_completed_at still stands as
  // the settled stamp (see above).
  spawnedAt: integer("spawned_at", { mode: "timestamp_ms" }),
  // Direct-inference path stage stamps (null on the agent path,
  // and vice versa for spawned_at): inference start/done and the
  // one privileged TTS (daemon route) call's start/done, all
  // measured on the server around the actual calls — never estimated, so a slow
  // reply can be split into inference vs TTS vs save vs playback.
  inferenceStartedAt: integer("inference_started_at", {
    mode: "timestamp_ms",
  }),
  inferenceDoneAt: integer("inference_done_at", { mode: "timestamp_ms" }),
  ttsStartedAt: integer("tts_started_at", { mode: "timestamp_ms" }),
  ttsDoneAt: integer("tts_done_at", { mode: "timestamp_ms" }),
  replySavedAt: integer("reply_saved_at", { mode: "timestamp_ms" }),
  agentMs: integer("agent_ms"),
  ttsMs: integer("tts_ms"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

// Generated audio for a talk reply. The normal path stores one
// row for the whole reply (seq=0, voice_total=1), saved together
// with the reply text; rows with several seq values only come
// from older multi-chunk saves and are still read in order. The
// audio bytes live in blobs under `blob_key`; only the key is kept
// here. Audio is short-lived: starting a new talk deletes the
// previous request's rows and blobs, so generated audio never
// accumulates (and never enters git — blobs are runtime data).
export const talkVoiceChunks = sqliteTable("talk_voice_chunks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  requestId: integer("request_id").notNull(),
  seq: integer("seq").notNull(),
  // the sentence this chunk speaks, so the client can fall back to
  // the device voice for exactly the part that was not played
  text: text("text").notNull(),
  blobKey: text("blob_key").notNull(),
  contentType: text("content_type").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// The room's four light circuits (bed / sofa / floor / main) and the
// "real link" toggle. Single row (id=1), created on first use.
// When real_link is on, toggling a circuit also operates the
// HomeKit lights linked to it (light_links) through the owner's
// background agent; when off, only the room changes.
export const lightSettings = sqliteTable("light_settings", {
  id: integer("id").primaryKey(),
  realLink: integer("real_link", { mode: "boolean" })
    .notNull()
    .default(false),
  bedOn: integer("bed_on", { mode: "boolean" }).notNull().default(true),
  sofaOn: integer("sofa_on", { mode: "boolean" }).notNull().default(true),
  floorOn: integer("floor_on", { mode: "boolean" }).notNull().default(true),
  mainOn: integer("main_on", { mode: "boolean" }).notNull().default(true),
  // Bidirectional sync has its own on/off toggle
  // (sync_enabled), separate from the interval so switching
  // it off and back on keeps the chosen interval: while the
  // page is open, real link is on, and sync_enabled is on,
  // the agent re-reads the linked HomeKit lights every
  // sync_interval_min minutes and the room circuits follow
  // the real state (any of a circuit's linked lights on →
  // circuit on, all off → circuit off), so switching a real
  // light off by hand also turns the room light off. The
  // manual "sync now" is gated by the same toggle (its
  // button only shows while the toggle is on). Before
  // migration 0019 the off state was interval = 0; that
  // migration moves it into sync_enabled and restores the
  // interval to the 5-minute default. last_sync_at is the
  // last completed sync, shown in settings and used to sync
  // on open when stale.
  syncEnabled: integer("sync_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  syncIntervalMin: integer("sync_interval_min").notNull().default(5),
  lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

// HomeKit lights linked to a room circuit — one circuit may
// link several real lights, but one real light belongs to at
// most one circuit. Why: a room lamp often stands for a group
// of real lights switched together, so several per circuit is
// the point; but the same real light on two circuits would
// make the circuits fight over it (one circuit's off is the
// other's on, and sync could not tell which circuit the light
// speaks for), so each accessory has exactly one home
// circuit. Enforced in addLightLink (a clear rejection the
// UI can word) and by the unique indexes below (migration
// 0014), so no other write path can break it either. Links
// saved before the restriction are migrated by 0014, not
// wiped: rows are walked oldest-first, the first circuit an
// accessory (same accessory_id, or same name + room) was
// linked to keeps it, and its rows on other circuits are
// removed — the accessory stays linked where it first
// belonged, and unlinking there frees it for any circuit.
// The UI identifies accessories by name + room only. accessory_id is stored in this owner-only DB solely so
// the agent can skip re-resolving names from a fresh list on
// every operation (one of the round trips that made light jobs
// slow); it is never returned to the client, shown on screen,
// logged, or written to git/README. Nullable: links saved
// before this column exist without it and are resolved by
// name + room.
export const lightLinks = sqliteTable(
  "light_links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    circuit: text("circuit", { enum: ["bed", "sofa", "floor", "main"] }).notNull(),
    accessoryName: text("accessory_name").notNull(),
    roomName: text("room_name"),
    accessoryId: text("accessory_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("light_links_accessory_unique").on(
      table.accessoryName,
      sql`coalesce(${table.roomName}, '')`,
    ),
    uniqueIndex("light_links_accessory_id_unique")
      .on(table.accessoryId)
      .where(sql`${table.accessoryId} is not null`),
  ],
);

// Snapshot of the owner's HomeKit lights, replaced wholesale each
// time the agent discovers them (saveDiscoveredAccessories). The
// settings UI picks links from this list; is_on / reachable are
// as of the last discovery or light operation, shown with the
// updated_at time so staleness is visible. accessory_id follows
// the same rule as light_links: owner DB only, never exposed to
// the client or git; null for rows discovered before it existed.
export const homekitAccessories = sqliteTable("homekit_accessories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  roomName: text("room_name"),
  accessoryId: text("accessory_id"),
  kind: text("kind"),
  isOn: integer("is_on", { mode: "boolean" }),
  reachable: integer("reachable", { mode: "boolean" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One row per background-agent light job: discovering the HomeKit
// lights, or setting a circuit's linked lights on/off. Mirrors
// talk_requests: the agent reports back through a nonce-
// authenticated callback, reports before a HomeKit command
// that a permission card may be waiting in the main chat and
// clears the report when the command returns
// (awaiting_approval; for a manual job the guidance window
// shows only once the report is 15 seconds old by the
// server clock — see LIGHT_APPROVAL_GRACE_MS in
// client/src/App.tsx for the measured rationale — while
// the background automatic sync never shows it at all, and
// the timeout extends),
// and a late result is still
// accepted after a timeout so it is never lost.
export const lightRequests = sqliteTable("light_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  nonce: text("nonce").notNull(),
  kind: text("kind", { enum: ["discover", "set", "sync"] }).notNull(),
  // null for a job that sets every circuit at once (the "all" toggle)
  circuit: text("circuit", { enum: ["bed", "sofa", "floor", "main"] }),
  targetOn: integer("target_on", { mode: "boolean" }),
  // true only for the background bidirectional sync the page
  // starts by itself (on open / at the configured interval),
  // never for a job the user asked for. The approval guidance
  // window is not shown for these: a check the user did not
  // start must not pop a modal over the room on launch (the
  // report still stands in the DB, and a manual operation still
  // guides as usual). Their timeout is not extended by an
  // approval report either, so a background job stuck behind a
  // permission card clears instead of blocking manual jobs.
  auto: integer("auto", { mode: "boolean" }).notNull().default(false),
  state: text("state", { enum: ["pending", "done", "failed"] })
    .notNull()
    .default("pending"),
  ok: integer("ok", { mode: "boolean" }),
  note: text("note"),
  awaitingApproval: integer("awaiting_approval", { mode: "boolean" })
    .notNull()
    .default(false),
  awaitingApprovalAt: integer("awaiting_approval_at", {
    mode: "timestamp_ms",
  }),
  // When the approval report was cleared — by the agent's
  // clear=true when it moves on to other work, or by the
  // completion save itself when the save is the agent's
  // next action after the command returns (the agent does
  // not clear first in that case; see prompts.ts) — and
  // when the final result was saved,
  // for the diagnostic light-job round trip (job start →
  // approval report → command return → result save): the
  // button route is not a conversation, but its write is
  // the same HomeKit round trip the chat routes pay, so it
  // is measured the same way and shown separately from the
  // talk timings. Null until each actually happens; a fresh
  // report resets approval_cleared_at. updated_at cannot
  // serve as finished_at — reports and clears move it too.
  approvalClearedAt: integer("approval_cleared_at", {
    mode: "timestamp_ms",
  }),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

// Single row (id=1): snapshot of work running in the main/sub chats,
// shown beside the clock. Filled by the user's agent (spawnTask)
// calling saveTaskStatus; `lines` is a JSON array of short strings.
// `nonce` authenticates that callback for the pending request.
export const taskStatus = sqliteTable("task_status", {
  id: integer("id").primaryKey(),
  lines: text("lines").notNull().default("[]"),
  state: text("state", { enum: ["idle", "checking"] })
    .notNull()
    .default("idle"),
  note: text("note"),
  nonce: text("nonce"),
  requestedAt: integer("requested_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

// Single row (id=1): the manual three-way restart-isolation
// experiment B (diagnostic window only, owner-pressed, never
// automatic). A minimal background agent is spawned and calls
// saveDiagExperiment once; `condition` selects what that
// callback invalidates (none / lights-job only / lights
// room+job), so an agent completion with no invalidation can
// be compared against one with the current key set. Kept in
// its own table so no real job/task row is ever mixed with a
// diagnostic run. Only the fixed condition code and times
// are stored; the nonce authenticates the callback and is
// never shown, logged, or written to git.
export const diagExperiment = sqliteTable("diag_experiment", {
  id: integer("id").primaryKey(),
  nonce: text("nonce"),
  condition: text("condition", { enum: ["none", "min", "current"] }),
  state: text("state", { enum: ["idle", "pending", "done"] })
    .notNull()
    .default("idle"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
});
