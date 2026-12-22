-- Reconcile the isolated Headway allocation to the user's confirmed 100% allocation.
-- Broker balance is 269.17 USC; the separate 80 USC credit is excluded.
-- Preserve any state that has already moved away from the historical seed.
UPDATE account_execution_state
SET allocated_capital_usc = 269.17,
    allocation_equity_usc = 269.17,
    allocation_daily_start_usc = 269.17,
    allocation_peak_usc = 269.17,
    allocation_day_key = date('now'),
    excluded_credit_usc = 80.00,
    updated_at = CURRENT_TIMESTAMP
WHERE account_key = 'headway-real-cent'
  AND allocated_capital_usc = 2.69
  AND allocation_equity_usc = 2.69
  AND consecutive_losses = 0;
