-- Track the isolated Flip Mode allocation as it compounds.
-- Initial allocation remains 2.69 USC; current allocation changes only when a
-- broker-confirmed realized result is reconciled by the execution ledger.
ALTER TABLE account_execution_state
  ADD COLUMN allocation_equity_usc REAL NOT NULL DEFAULT 2.69
    CHECK (allocation_equity_usc > 0);

ALTER TABLE account_execution_state
  ADD COLUMN allocation_target_usc REAL NOT NULL DEFAULT 15.00
    CHECK (allocation_target_usc > 0);
