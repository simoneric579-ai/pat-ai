# PATWIN AI — Institutional SMC Terminal

A responsive, installable web terminal for market monitoring and transparent, rule-based Smart Money Concepts analysis.

## Deploy
- Static site entry point: `index.html`
- Deploy the repository to Cloudflare Pages or any static host.
- Configure the Worker URL under **Settings**. Default: `https://patwinai.simoneric579.workers.dev`

## Worker routes used
- `GET /market-data?symbol=XAUUSD`
- `GET /market-candles?symbol=XAUUSD&interval=15min`

The UI expects JSON market data with a price-like field (`price`, `close`, `last`, or `value`) and candle arrays in `values`, `candles`, or `data` containing OHLC fields.

## Included
- Responsive dashboard and mobile navigation
- Live price and OHLC candle loading through the Cloudflare Worker
- Candlestick chart with detected order-block / imbalance regions and swing liquidity levels
- Transparent rule-based market structure assessment
- Watchlist scanner, strategy checklist builder, and risk calculator
- Worker connection settings stored locally in the browser

## Important integration boundaries
- The current signal assessment is a **local rule-based SMC heuristic**, not a connected hosted LLM or a guaranteed prediction engine.
- The market scanner uses the Worker candle endpoint for each symbol.
- MT5 execution is **not connected** in this frontend. A separately secured execution service or MT5 Expert Advisor is required.
- No account balances, win rates, VPS latency, or broker connection state are fabricated.
- Keep provider API keys in Cloudflare Worker secrets. Never put secrets in frontend JavaScript.
- Confirm CORS permits this site's origin to call the Worker endpoints.

## Risk
For research and educational use. Trading leveraged products can cause substantial losses. Confirm symbol contract specifications and position sizing with your broker before trading.


## Publish with Cloudflare Pages
1. Open the Cloudflare dashboard and choose **Workers & Pages → Create → Pages → Connect to Git**.
2. Select the GitHub repository `simoneric579-ai/pat-ai`.
3. Choose branch `main`.
4. Framework preset: **None**. Build command: leave blank. Build output directory: `/` (repository root).
5. Deploy. The Pages site serves this frontend; the existing Worker remains the API backend.
6. In the Pages site, open the app's Settings page and test the Worker URL.

If the browser reports a CORS error, update the Worker to allow the deployed Pages origin in its CORS response headers. Do not use a wildcard origin together with credentials.
