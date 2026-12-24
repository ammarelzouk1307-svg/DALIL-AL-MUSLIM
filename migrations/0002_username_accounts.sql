-- Upgrade an existing email-based D1 account database to username-only login.
-- This migration clears old sessions so every device must sign in again.
CREATE TABLE users_new (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  listen_seconds INTEGER NOT NULL DEFAULT 0,
  total_ayahs_listened INTEGER NOT NULL DEFAULT 0,
  active_days INTEGER NOT NULL DEFAULT 0,
  last_active_day TEXT,
  last_active_at INTEGER NOT NULL DEFAULT 0,
  claims_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

WITH old_users AS (
  SELECT *,
         COUNT(*) OVER (PARTITION BY lower(trim(name))) AS same_name_count
    FROM users
)
INSERT INTO users_new (
  id, username, name, password_salt, password_hash, points, listen_seconds,
  total_ayahs_listened, active_days, last_active_day, last_active_at,
  claims_json, created_at, updated_at
)
SELECT
  id,
  CASE
    WHEN same_name_count > 1 OR length(trim(name)) > 28
      THEN substr(trim(name), 1, 20) || '_' || substr(id, 1, 6)
    ELSE trim(name)
  END,
  name, password_salt, password_hash, points, listen_seconds,
  total_ayahs_listened, active_days, last_active_day, last_active_at,
  claims_json, created_at, updated_at
FROM old_users;

DELETE FROM sessions;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
