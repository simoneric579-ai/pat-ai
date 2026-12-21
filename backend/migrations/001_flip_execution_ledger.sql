-- Durable execution ledger. The unique idempotency key is the duplicate-order
-- barrier; Cloudflare KV must never be used as an atomic execution lock.
CREATE TABLE IF NOT EXISTS flip_execution_attempts (
    id BIGSERIAL PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    signal_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    status TEXT NOT NULL CHECK (status IN ('PREFLIGHT_BLOCKED', 'PREFLIGHT_PASSED', 'ORDER_SUBMITTED', 'BROKER_CONFIRMED', 'FAILED')),
    broker_ticket TEXT,
    broker_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS flip_execution_attempts_created_idx
    ON flip_execution_attempts (created_at DESC);
CREATE INDEX IF NOT EXISTS flip_execution_attempts_signal_idx
    ON flip_execution_attempts (signal_id);

CREATE TABLE IF NOT EXISTS flip_risk_snapshots (
    id BIGSERIAL PRIMARY KEY,
    broker_account_id TEXT NOT NULL,
    cash_balance NUMERIC(24, 8) NOT NULL,\n    growth_allocation_cash NUMERIC(24, 8) NOT NULL DEFAULT 2.69,
    credit NUMERIC(24, 8) NOT NULL DEFAULT 0,
    equity NUMERIC(24, 8) NOT NULL,
    daily_drawdown_pct NUMERIC(12, 6) NOT NULL,
    total_drawdown_pct NUMERIC(12, 6) NOT NULL,
    consecutive_losses INTEGER NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE flip_risk_snapshots ADD COLUMN IF NOT EXISTS growth_allocation_cash NUMERIC(24, 8) NOT NULL DEFAULT 2.69;\nCREATE INDEX IF NOT EXISTS flip_risk_snapshots_captured_idx
    ON flip_risk_snapshots (captured_at DESC);
