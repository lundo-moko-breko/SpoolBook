CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,      -- the sender's key, hashed: only they can follow or delete the report
  at TEXT NOT NULL,
  changed TEXT NOT NULL,
  maker TEXT NOT NULL,
  model TEXT NOT NULL,
  family TEXT NOT NULL,
  app TEXT NOT NULL,
  body TEXT NOT NULL,          -- exactly what the sender saw and sent
  status TEXT NOT NULL DEFAULT 'received',
  message TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT ''
);
CREATE INDEX reports_status ON reports (status, at);
CREATE INDEX reports_changed ON reports (changed);
