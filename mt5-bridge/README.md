# Patwin AI — read-only MT5 bridge

This service must run on a **Windows VPS or PC** with the official MetaTrader 5 desktop terminal installed and logged into your broker. Your Android phone alone cannot host the official MetaTrader5 Python package.

## Install

1. Install Python 3.11 (64-bit) and MetaTrader 5 for Windows.
2. Log in to the broker account in MT5 and make sure XAUUSD and EURUSD are visible in Market Watch.
3. In PowerShell, run `python -m venv .venv`, then `.venv\Scripts\Activate.ps1`.
4. Run `pip install -r requirements.txt`.
5. Set a long random `PATWIN_MT5_BRIDGE_SECRET` environment variable. Use the exact same secret as Cloudflare Worker secret `MT5_BRIDGE_SECRET`.
6. Start with `uvicorn app:app --host 127.0.0.1 --port 8788`. Put it behind HTTPS using a secure tunnel/reverse proxy; do not expose port 8788 publicly without TLS and firewall restrictions.
7. Set Worker variable `MT5_BRIDGE_URL` to the HTTPS base URL (no endpoint path).

## Read-only endpoints

- `GET /health`
- `GET /market-data?symbol=XAUUSD`
- `GET /market-candles?symbol=XAUUSD&timeframe=M15&count=200`

All endpoints require `X-Bridge-Secret`. This bridge intentionally has no order placement, account balance, or trading endpoints. Never put the bridge secret in the browser/app.

Supported timeframes: M1, M5, M15, M30, H1, H4, D1. The bridge first tries an exact broker symbol, then resolves a unique suffix variant (for example XAUUSD.a). If multiple matches exist, it returns an ambiguity error rather than selecting the wrong instrument.
