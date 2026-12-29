CREATE TABLE task_status (
  id INTEGER PRIMARY KEY,
  lines TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'idle',
  note TEXT,
  nonce TEXT,
  requested_at INTEGER,
  updated_at INTEGER
);
