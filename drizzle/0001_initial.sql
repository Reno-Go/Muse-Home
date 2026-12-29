CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS task_status (
  id INTEGER PRIMARY KEY,
  lines TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'idle',
  note TEXT,
  nonce TEXT,
  requested_at INTEGER,
  updated_at INTEGER
);
