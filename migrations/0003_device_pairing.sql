-- Temporary, one-use QR pairing between a signed-in phone and a desktop.
-- Run this once in the same D1 database used by the DB binding.
CREATE TABLE IF NOT EXISTS device_pairings (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_device_pairings_expires_at
  ON device_pairings(expires_at);
