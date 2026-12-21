-- Durable account lease and real-equity drawdown anchors.
-- Kill switch remains active by default; this migration does not enable execution.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS account_locks (
  account_key TEXT PRIMARY KEY REFERENCES account_execution_state(account_key),
  owner_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

ALTER TABLE account_execution_state
  ADD COLUMN day_key TEXT NOT NULL DEFAULT '1970-01-01';

ALTER TABLE account_execution_state
  ADD COLUMN daily_start_real_eq REAL NOT NULL DEFAULT 2.69
    CHECK (daily_start_real_eq > 0);

ALTER TABLE account_execution_state
  ADD COLUMN peak_real_eq REAL NOT NULL DEFAULT 2.69
    CHECK (peak_real_eq > 0);
