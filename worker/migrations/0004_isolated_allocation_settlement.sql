-- Isolated allocation accounting and idempotent broker-deal settlement.
-- This is storage only. It does not turn on the kill switch or authorize trading.
PRAGMA foreign_keys = ON;

ALTER TABLE account_execution_state
  ADD COLUMN allocation_day_key TEXT NOT NULL DEFAULT '1970-01-01';

ALTER TABLE account_execution_state
  ADD COLUMN allocation_daily_start_usc REAL NOT NULL DEFAULT 2.69
    CHECK (allocation_daily_start_usc > 0);

ALTER TABLE account_execution_state
  ADD COLUMN allocation_peak_usc REAL NOT NULL DEFAULT 2.69
    CHECK (allocation_peak_usc > 0);

CREATE TABLE IF NOT EXISTS allocation_settlements (
  deal_id TEXT PRIMARY KEY,
  intent_id TEXT NOT NULL REFERENCES trade_intents(id),
  realized_pnl_usc REAL NOT NULL,
  settled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_allocation_settlements_intent
  ON allocation_settlements(intent_id);
