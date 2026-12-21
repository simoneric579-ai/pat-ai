# Eric AI Flip Mode — setup and safety

## Worker secret

Add the Twelve Data key as a **Cloudflare Worker secret**, never in the browser or app settings:

```sh
cd worker
npx wrangler secret put TWELVE_DATA_API_KEY
```

The app's authenticated WebSocket endpoint is `/api/market/ticks?symbols=BTC/USD,EUR/USD,XAU/USD`. It accepts up to eight unique BASE/QUOTE symbols and proxies Twelve Data price events without exposing the provider key. The provider plan determines which symbols are actually eligible. Twelve Data Basic is limited to its trial symbol list; full instrument streaming requires a qualifying paid plan.

The UI aggregates incoming ticks into provisional M1/M5/M15/M30/H1/H4/D1 OHLC values. These are **live in-progress candles**, not a replacement for verified historical OHLC. After a stream interruption, historical candles must be backfilled before using the series for structural analysis. This first implementation opens one upstream provider connection per active app session; Twelve Data's account-wide connection limit is three, so do not distribute this private endpoint to multiple concurrent users without moving the upstream stream into a shared Durable Object.

## Flip Mode

- Hybrid mode: manual signal workflow is available; automatic order execution remains locked.
- Risk per trade is fixed at 1% in the server-side planner; the client cannot raise it.
- Daily and total drawdown ceilings are capped at 5% and 10%.
- The planner blocks when either limit is reached, when the proposed risk exceeds remaining drawdown room, or after three consecutive losses.
- No martingale, loss recovery, or automatic lot escalation.
- The planner returns an estimate only. It does not place orders.
- The pip/point value input must be supplied in the account currency per one standard lot. Confirm the broker's symbol contract size, tick size, volume minimum and volume step before using any estimate.

Automatic execution must remain disabled until MetaApi is connected and server-verified account equity, margin, contract specifications, stop-loss and drawdown monitoring are available.
