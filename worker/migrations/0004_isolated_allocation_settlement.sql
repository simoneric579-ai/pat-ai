-- Isolated allocation accounting and idempotent broker-deal settlement.
-- Allocation anchor columns are created by 0003_allocation_monitor_anchors.sql.
-- This migration adds only the settlement ledger and does not authorize trading.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS allocation_settlements (
  deal_id TEXT PRIMARY KEY,
  intent_id TEXT NOT NULL REFERENCES trade_intents(id),
  realized_pnl_usc REAL NOT NULL,
  settled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_allocation_settlements_intent
  ON allocation_settlements(intent_id);
