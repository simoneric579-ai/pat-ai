-- Account execution policy: persisted, real-equity-only risk controls.
-- Percentages are stored as fractions (0.01 = 1%, 0.05 = 5%, 0.15 = 15%).
ALTER TABLE account_execution_state
  ADD COLUMN IF NOT EXISTS allocated_capital_usc NUMERIC(18, 4) NOT NULL DEFAULT 2.69,
  ADD COLUMN IF NOT EXISTS excluded_credit_usc NUMERIC(18, 4) NOT NULL DEFAULT 80.00,
  ADD COLUMN IF NOT EXISTS daily_start_real_eq NUMERIC(18, 4) NOT NULL DEFAULT 2.69,
  ADD COLUMN IF NOT EXISTS peak_real_eq NUMERIC(18, 4) NOT NULL DEFAULT 2.69,
  ADD COLUMN IF NOT EXISTS max_risk_pct_per_trade NUMERIC(6, 4) NOT NULL DEFAULT 0.0100,
  ADD COLUMN IF NOT EXISTS max_daily_dd_pct NUMERIC(6, 4) NOT NULL DEFAULT 0.0500,
  ADD COLUMN IF NOT EXISTS max_total_dd_pct NUMERIC(6, 4) NOT NULL DEFAULT 0.1500;

ALTER TABLE account_execution_state
  ADD CONSTRAINT account_execution_state_positive_allocated_capital
    CHECK (allocated_capital_usc > 0),
  ADD CONSTRAINT account_execution_state_nonnegative_credit
    CHECK (excluded_credit_usc >= 0),
  ADD CONSTRAINT account_execution_state_valid_risk_pct
    CHECK (max_risk_pct_per_trade > 0 AND max_risk_pct_per_trade <= 1),
  ADD CONSTRAINT account_execution_state_valid_daily_dd
    CHECK (max_daily_dd_pct > 0 AND max_daily_dd_pct <= 1),
  ADD CONSTRAINT account_execution_state_valid_total_dd
    CHECK (max_total_dd_pct > 0 AND max_total_dd_pct <= 1);
