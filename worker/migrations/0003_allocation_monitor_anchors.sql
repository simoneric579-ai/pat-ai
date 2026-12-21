-- Allocation-only monitor anchors for the Headway real cent account.
-- Broker equity is observed for sanity/margin checks; only settled allocation P/L
-- changes allocation_equity_usc and its drawdown anchors.
ALTER TABLE account_execution_state
  ADD COLUMN allocation_day_key TEXT;
ALTER TABLE account_execution_state
  ADD COLUMN allocation_daily_start_usc REAL;
ALTER TABLE account_execution_state
  ADD COLUMN allocation_peak_usc REAL;

UPDATE account_execution_state
SET allocation_day_key = COALESCE(allocation_day_key, date('now')),
    allocation_daily_start_usc = COALESCE(allocation_daily_start_usc, allocation_equity_usc),
    allocation_peak_usc = COALESCE(allocation_peak_usc, allocation_equity_usc)
WHERE account_key = 'headway-real-cent';
