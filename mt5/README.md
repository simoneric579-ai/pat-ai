# Patwin AI MT5 read-only market-data bridge

This Expert Advisor publishes broker-specific bid/ask quotes and OHLC candles to the Patwin AI Cloudflare Worker. It contains **no trade/order functions**.

## Cloudflare Worker setup

Add a Cloudflare Worker secret named `MT5_BRIDGE_SECRET`. Generate a long random value (at least 32 characters) and keep it private. Enter the same value in the EA's `BridgeSecret` input. Never paste it into chat or commit it to GitHub.

The Worker already uses the existing `EQUITY_STATE` KV binding. Do not add a new KV namespace.

## Install the EA

1. On a Windows computer or Windows VPS with the broker's MT5 desktop terminal, open MetaTrader 5.
2. Open **File → Open Data Folder → MQL5 → Experts**.
3. Copy `PatwinAIMarketBridge.mq5` into that folder and open it in MetaEditor.
4. Compile it. Attach **PatwinAIMarketBridge** to any chart.
5. In EA inputs, set `BridgeSecret` to the same Cloudflare secret. Set `Symbols` to the broker's exact symbols (for example `XAUUSD,EURUSD`; include suffixes such as `.a` if your broker uses them).
6. Keep the requested timeframes at `M5,M15,H1,H4`.
7. In MT5, open **Tools → Options → Expert Advisors** and allow WebRequest for:
   `https://pat-ai.simoneric579.workers.dev`
8. Enable Algo Trading / Expert Advisors so the EA timer can run. This EA still cannot place orders.

## Verify

With the EA running, open Patwin AI and check the private app's MT5 bridge status endpoint through the app. The feed is marked connected only while the last broker quote is no more than 60 seconds old.

## Important

- MT5 mobile on Android cannot host Expert Advisors. You need MT5 desktop on Windows or a Windows VPS. You can monitor the app from Android once the EA is running.
- Broker symbol names, trading sessions and candle history differ. Verify XAUUSD/EURUSD symbol names and load sufficient chart history.
- The bridge rejects stale quotes, malformed candles and non-chronological candle series.
- Keep the EA and bridge secret private. Anyone who obtains the secret can publish feed snapshots to your Worker; rotate the secret if exposed.
- This bridge is read-only and does not provide actual order-book depth, footprint delta or aggressor-side volume.
