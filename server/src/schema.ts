import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Talk history with the character: one row per message (the user's input and
// the AI reply), saved only for the owner so past conversations can
// be re-read in the history window on a later visit.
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
