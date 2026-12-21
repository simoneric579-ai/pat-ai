-- Patwin Flip Mode durable D1 ledger.
-- This migration creates storage only; the executor remains fail-closed until
-- the Worker reservation/reconciliation path and broker integration are tested.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS account_execution_state (
  account_key TEXT PRIMARY KEY CHECK (account_key = 'headway-real-cent'),
  allocated_capital_usc REAL NOT NULL DEFAULT 2.69 CHECK (allocated_capital_usc > 0),
  excluded_credit_usc REAL NOT NULL DEFAULT 80.00 CHECK (excluded_credit_usc >= 0),
  max_risk_pct_per_trade REAL NOT NULL DEFAULT 0.01 CHECK (max_risk_pct_per_trade > 0 AND max_risk_pct_per_trade <= 1),
  max_daily_dd_pct REAL NOT NULL DEFAULT 0.05 CHECK (max_daily_dd_pct > 0 AND max_daily_dd_pct <= 1),
  max_total_dd_pct REAL NOT NULL DEFAULT 0.10 CHECK (max_total_dd_pct > 0 AND max_total_dd_pct <= 1),
  consecutive_losses INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_losses >= 0),
  kill_switch_active INTEGER NOT NULL DEFAULT 1 CHECK (kill_switch_active IN (0,1)),
  kill_switch_reason TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO account_execution_state(account_key)
VALUES ('headway-real-cent');

CREATE TABLE IF NOT EXISTS trade_intents (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  reservation_token TEXT NOT NULL,
  signal_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  status TEXT NOT NULL CHECK (status IN (
    'PENDING','DUPLICATE','REJECTED_PRECHECK','SUBMITTING','UNKNOWN',
    'VERIFYING_FILL','PROTECTED','RECONCILED_CLOSED_ON_FILL',
    'EMERGENCY_CLOSED','UNPROTECTED_CRITICAL','BROKER_REJECTED'
  )),
  request_payload TEXT NOT NULL DEFAULT '{}',
  broker_order_id TEXT,
  broker_position_id TEXT,
  fill_price REAL,
  filled_volume REAL,
  stop_loss REAL,
  take_profit REAL,
  duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  failure_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reconciled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_trade_intents_status
  ON trade_intents(status);
CREATE INDEX IF NOT EXISTS idx_trade_intents_created
  ON trade_intents(created_at DESC);

CREATE TABLE IF NOT EXISTS trade_intent_duplicates (
  id TEXT PRIMARY KEY,
  intent_id TEXT NOT NULL REFERENCES trade_intents(id),
  idempotency_key TEXT NOT NULL,
  source_request TEXT NOT NULL DEFAULT '{}',
  detected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_trade_intent_duplicates_key
  ON trade_intent_duplicates(idempotency_key);

CREATE TRIGGER IF NOT EXISTS trade_intent_duplicates_no_update
BEFORE UPDATE ON trade_intent_duplicates
BEGIN
  SELECT RAISE(ABORT, 'trade_intent_duplicates is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trade_intent_duplicates_no_delete
BEFORE DELETE ON trade_intent_duplicates
BEGIN
  SELECT RAISE(ABORT, 'trade_intent_duplicates is append-only');
END;
