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


## Gemini chart screenshot analysis

The Cloudflare Worker exposes `POST /api/analyze-chart`. It accepts multipart form data with:
- `file`: PNG, JPEG, or WEBP image (maximum 8 MB)
- `pair`: market symbol such as XAUUSD
- `timeframe`: chart timeframe such as H1

The response contains a structured SMC plan: bias, confidence score, entry zone, stop loss, targets, risk/reward, invalidation, key zones, and summary. The confidence score is not a win probability.

### Configure the Worker

Set the Gemini API key as a Worker secret (never place it in frontend code):

```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

The model defaults to `gemini-2.5-flash` and can be changed with the `GEMINI_MODEL` Worker variable. The terminal calls the API at `https://patwin-ai.simoneric579.workers.dev`.

## MT5 integration status

`POST /api/execute-mt5` validates the order fields and daily drawdown guardrail, but deliberately does not place a live order. The supplied Python example also returned a queued status without making a MetaApi order call. A real authenticated MT5 bridge/EA and server-side risk checks must be implemented and tested before live execution is enabled.

## Architecture note

The supplied FastAPI dependencies (`requirements.txt`) and local `uvicorn server:app` command are for a separately hosted Python service. This project is deployed as a Cloudflare Worker, so the screenshot-analysis endpoint is implemented natively in `src/index.js` and uses the existing Worker secret instead of running Python inside Cloudflare.


## MetaApi MT5 bridge (separate Python service)

A separate FastAPI service now lives in `backend/`. It uses the MetaApi SDK and is called server-to-server by the Cloudflare Worker at `POST /api/execute-mt5`.

### Configure

1. Deploy `backend/` as a Python web service (the included `render.yaml` is a deployment blueprint).
2. Set `METAAPI_TOKEN`, `METAAPI_ACCOUNT_ID`, and a long random `MT5_BRIDGE_SECRET` in the Python service environment.
3. Keep `MT5_LIVE_TRADING_ENABLED=false` while testing. The bridge also defaults to a maximum order size of 0.01 lots and requires a stop-loss.
4. Add the Python service URL as the Cloudflare Worker secret `MT5_BRIDGE_URL` and the same bridge secret as `MT5_BRIDGE_SECRET`.
5. Test with a MetaApi demo account first. Do not enable live trading until broker symbol/volume rules and server-side daily drawdown controls are implemented and verified.

### Important limitations

- The bridge order route is real MetaApi order submission when explicitly enabled. It is **disabled by default**.
- The provided SQL update snippet references an existing `accounts` / `trade_logs` database and drawdown variables, but this repository does not contain that database schema or the preceding account/risk validation code. Therefore this build does not claim database trade logging or authoritative daily/total drawdown enforcement. The bridge response explicitly reports `trade_logging: not_configured`.
- Do not enable live trading until those persistent trade logs and drawdown checks are added. Caller-supplied drawdown values in the Worker request are not a substitute for server-side account history.
- Never put MetaApi tokens or the bridge secret in the Android app or frontend.


## Docker Compose deployment (FastAPI + PostgreSQL connectivity)

The production Docker setup is in `docker-compose.prod.yml`. It starts the FastAPI bridge and Caddy HTTPS reverse proxy. PostgreSQL is expected to be a separately provisioned PostgreSQL service; Compose does not create a database container.

1. Create `backend/.env` on the server (do not commit it). Set:
   - `DATABASE_URL` to your PostgreSQL connection string, including TLS options required by your database host.
   - `METAAPI_TOKEN` and `METAAPI_ACCOUNT_ID` for the MetaApi demo account.
   - `MT5_BRIDGE_SECRET` to a long random secret shared with the Cloudflare Worker.
   - `MT5_LIVE_TRADING_ENABLED=false`.
   - `MT5_MAX_LOT_SIZE=0.01`.
   - `ALLOWED_ORIGINS` to the exact frontend origins, comma-separated.
2. Replace `api.patwin-ai.example.com` in `Caddyfile` with a domain you control and point its DNS A/AAAA record to the server.
3. From the repository root, run:
   `docker compose -f docker-compose.prod.yml up -d --build`.
4. Check logs with `docker compose -f docker-compose.prod.yml logs -f api` and confirm `/health` reports database connectivity.

The API health check now requires a working `DATABASE_URL` and runs `SELECT 1` through the async PostgreSQL connection pool. The PostgreSQL driver is installed in `backend/requirements.txt`.

**Security and readiness:** `.env` is excluded from Git and the Docker build context. The PostgreSQL connection pool and health endpoint are configured, but user registration/JWT authentication, database schema/migrations, trade-log persistence, duplicate-order protection, and authoritative server-side drawdown enforcement are not implemented yet. Keep MT5 execution disabled; do not set `MT5_LIVE_TRADING_ENABLED=true` until those protections and demo-account tests are complete. The current backend does not use a `GEMINI_API_KEY`; Gemini chart analysis remains in the Cloudflare Worker and its secret belongs there.
