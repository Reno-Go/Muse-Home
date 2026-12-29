import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row per day (Asia/Tokyo calendar date): the day's most-talked-about news.
export const newsDays = sqliteTable("news_days", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull().unique(), // YYYY-MM-DD (Asia/Tokyo)
  headline: text("headline").notNull(),
  summary: text("summary").notNull(),
  sourceName: text("source_name").notNull(),
  sourceUrl: text("source_url").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Small key/value store (e.g. last news fetch attempt, for cooldown).
export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// Talk history with the character: one row per message (the user's input and
// the AI reply), saved only for the owner so past conversations can
// be re-read in the history window on a later visit.
export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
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
