# Patwin AI market-data provider setup

Patwin selects one consistent source for both quote and OHLC candles, in this order:

1. Fresh MT5 broker feed (when the terminal bridge is connected)
2. OANDA v20
3. Twelve Data
4. Finnhub fallback

If a provider cannot supply a valid fresh quote or candle set, the next provider is tried. A trade plan is never validated by mixing a quote from one provider with candles from another. Cache keys were versioned so previously cached Twelve Data snapshots do not mask the new providers.

## OANDA v20

OANDA's v20 REST API requires a compatible v20 or MT4-v20 account. Create a practice/demo account first and generate a separate API token for that environment. The account ID and token must belong to the same environment.

Add these values to Cloudflare Worker settings (never commit tokens):
- Secret: `OANDA_API_TOKEN` — OANDA practice token.
- Variable or secret: `OANDA_ACCOUNT_ID` — full OANDA v20 account ID.
- Variable: `OANDA_ENV` — `practice` for demo, `live` only after explicitly choosing a live account.

The default environment is practice. Do not switch to live until the practice feed has passed verification. OANDA instruments are mapped from Patwin symbols (for example XAUUSD → XAU_USD and EURUSD → EUR_USD); availability depends on the instruments enabled for the OANDA account.

After setting the three values, sign into the private Patwin AI site and open:
`/api/market/oanda-test?symbol=XAUUSD`
The test calls OANDA pricing and retrieves 30 M15 candles. Repeat with `EURUSD`. A successful response must show `status: connected`, a valid quote and at least 20 candles. The test endpoint is private behind the Patwin login.

## MT5 direct broker feed

Add a Cloudflare Worker secret named `MT5_BRIDGE_SECRET` (at least 32 random characters). Install `mt5/PatwinAIMarketBridge.mq5` on the broker's Windows MT5 terminal or Windows VPS and set the same secret in the EA inputs. Follow `mt5/README.md`.

The EA publishes bid/ask plus M5/M15/H1/H4 OHLC snapshots for each configured symbol every 15 seconds. The Worker validates the secret, timestamp, candle order and OHLC geometry, then stores snapshots in the existing `EQUITY_STATE` KV namespace. The endpoint is exempted from browser-cookie login only because it requires the separate bridge secret; all other app APIs remain behind the private-site gate.

## Data limitations

- Android MT5 does not run Expert Advisors. The EA needs MT5 desktop on Windows or a Windows VPS.
- OANDA pricing/candles are account-specific; a practice account may not have every instrument.
- MT5 data reflects the user's broker's symbols, spreads, session and candle history.
- The bridge is read-only. It does not send orders or access account passwords.
- OHLC and quote-movement metrics are not actual exchange depth, footprint delta or proof of institutional order flow.
