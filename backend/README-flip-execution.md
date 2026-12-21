# Flip Mode execution safety foundation

This change adds broker-fact-based candidate preflight and a PostgreSQL execution
ledger schema. It does **not** place orders and does not enable live execution.

## Required deployment configuration

- PostgreSQL with `backend/migrations/001_flip_execution_ledger.sql` applied.
- Existing MetaApi account credentials in the backend runtime.
- `MT5_BRIDGE_SECRET` configured outside source control.
- Risk snapshots populated from broker-confirmed account history before any
  automated decision can be authorized.

## Safety contract

- Flip Growth is a separate allocation starting at 2.69 USC, targeting 15 USC. Risk is 1% of the lesser of current broker cash balance and the remaining growth allocation; broker credit is excluded. The initial growth allocation is not a promise of return.\n- Aggressive opportunity selection requires at least 2:1 reward-to-risk; it does not raise the 1% risk ceiling.
- Daily and total drawdown hard stops are 5% and 10%.
- Three consecutive losses lock new entries.
- Broker minimum volume above the cash-risk budget means skip.
- Quote freshness, broker trade permission, contract specification, spread,
  stop-loss and take-profit direction are checked.
- The ledger's unique idempotency key is intended to prevent duplicate
  execution attempts once the execution service is implemented.
- No order is submitted by this preflight foundation. Keep
  `MT5_LIVE_TRADING_ENABLED=false` until a persistent executor has passed
  broker-confirmed order/position reconciliation and recovery tests.
