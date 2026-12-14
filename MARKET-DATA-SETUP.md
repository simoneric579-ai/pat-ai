# Patwin AI market-data providers

## OANDA v20 (read-only)
Create an OANDA fxTrade **practice/demo** account in a division that supports v20, then enable API access and generate a personal access token in the OANDA account portal. OANDA v20 availability is account/division-dependent; a demo login is not guaranteed in every country or division.

In the Cloudflare Worker settings, add:
- Secret: `OANDA_API_TOKEN` — your OANDA personal access token.
- Secret: `OANDA_ACCOUNT_ID` — the v20 account ID associated with that token.
- Variable: `OANDA_ENVIRONMENT` = `practice` for demo. Only set `live` after explicit testing and review.

Test while logged into the private Patwin site:
- `/api/market/oanda/status`
- `/api/market/oanda/quote?symbol=XAUUSD`
- `/api/market/oanda/candles?symbol=EURUSD&timeframe=M15&count=100`

The Worker uses this source after a configured MT5 bridge and before Twelve Data. If it fails, the fallback chain continues; invalid or stale quotes are rejected. XAUUSD must be available as OANDA instrument `XAU_USD` on your account.

## Direct MT5 broker feed
See [mt5-bridge/README.md](mt5-bridge/README.md). It runs beside the official MT5 terminal on a Windows VPS/PC and reads the broker's Market Watch quotes and OHLC history. It is read-only and contains no order execution endpoint.

## Source priority
1. Direct MT5 bridge, when configured and fresh.
2. OANDA v20, when configured and fresh.
3. Twelve Data.
4. Binance for supported crypto symbols.
5. Finnhub fallback.

The worker's normal candle cache still applies. Source changes may take up to the current cache TTL to appear in an already-cached response. The app should display the returned source label; never infer that the broker feed is connected from the presence of a configured URL alone.
