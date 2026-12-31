CREATE TABLE diag_experiment (
  id INTEGER PRIMARY KEY,
  nonce TEXT,
  condition TEXT,
  state TEXT NOT NULL DEFAULT 'idle',
  created_at INTEGER,
  finished_at INTEGER
);
