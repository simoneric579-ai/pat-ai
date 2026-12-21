-- Persisted account execution policy for the real Headway cent account.
-- Percentages are fractions: 0.01 = 1%, 0.05 = 5%, 0.15 = 15%.
-- Create a minimal table when deploying into a database that has not created it yet.
CREATE TABLE IF NOT EXISTS public.account_execution_state (
  broker_account_id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.account_execution_state
  ADD COLUMN IF NOT EXISTS allocated_capital_usc NUMERIC(18, 4) NOT NULL DEFAULT 2.69,
  ADD COLUMN IF NOT EXISTS excluded_credit_usc NUMERIC(18, 4) NOT NULL DEFAULT 80.00,
  ADD COLUMN IF NOT EXISTS daily_start_real_eq NUMERIC(18, 4) NOT NULL DEFAULT 2.69,
  ADD COLUMN IF NOT EXISTS peak_real_eq NUMERIC(18, 4) NOT NULL DEFAULT 2.69,
  ADD COLUMN IF NOT EXISTS max_risk_pct_per_trade NUMERIC(6, 4) NOT NULL DEFAULT 0.0100,
  ADD COLUMN IF NOT EXISTS max_daily_dd_pct NUMERIC(6, 4) NOT NULL DEFAULT 0.0500,
  ADD COLUMN IF NOT EXISTS max_total_dd_pct NUMERIC(6, 4) NOT NULL DEFAULT 0.1500;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_execution_state_positive_allocated_capital') THEN
    ALTER TABLE public.account_execution_state ADD CONSTRAINT account_execution_state_positive_allocated_capital CHECK (allocated_capital_usc > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_execution_state_nonnegative_credit') THEN
    ALTER TABLE public.account_execution_state ADD CONSTRAINT account_execution_state_nonnegative_credit CHECK (excluded_credit_usc >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_execution_state_valid_risk_pct') THEN
    ALTER TABLE public.account_execution_state ADD CONSTRAINT account_execution_state_valid_risk_pct CHECK (max_risk_pct_per_trade > 0 AND max_risk_pct_per_trade <= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_execution_state_valid_daily_dd') THEN
    ALTER TABLE public.account_execution_state ADD CONSTRAINT account_execution_state_valid_daily_dd CHECK (max_daily_dd_pct > 0 AND max_daily_dd_pct <= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_execution_state_valid_total_dd') THEN
    ALTER TABLE public.account_execution_state ADD CONSTRAINT account_execution_state_valid_total_dd CHECK (max_total_dd_pct > 0 AND max_total_dd_pct <= 1);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS account_execution_state_updated_idx
  ON public.account_execution_state (updated_at DESC);
