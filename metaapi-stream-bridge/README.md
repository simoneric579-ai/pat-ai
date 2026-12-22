# Patwin official MetaApi streaming bridge

Persistent Node.js service using MetaApi's official `metaapi.cloud-sdk` package. It replaces the hand-written Engine.IO/Socket.IO protocol currently running in the Cloudflare Durable Object.

## Render deployment

Use the Render Blueprint at the repository root. It provisions a paid Starter web service in Frankfurt because a free instance sleeps and cannot guarantee a continuous MT5 stream.

Set these secrets directly in Render:
- `METAAPI_TOKEN` — MetaApi API token
- `METAAPI_ACCOUNT_ID` — Headway account ID
- `MT5_BRIDGE_SECRET` — a long random secret

Do not put these values in GitHub or send them in chat. After deployment, copy the service HTTPS URL to Cloudflare Worker secret `MT5_BRIDGE_URL`, and set the same `MT5_BRIDGE_SECRET` in Cloudflare.

## Endpoints

- `GET /healthz` — liveness check
- `GET /status` or `GET /health` — sync status (requires `X-Bridge-Secret`)
- `POST /connect` — start/verify synchronization (requires secret)
- `GET /market-data?symbol=XAUUSD` — synchronized quote
- `GET /market-candles?symbol=XAUUSD&timeframe=1h&limit=100` — historical candles

The bridge is read-only. It does not expose trade placement.
