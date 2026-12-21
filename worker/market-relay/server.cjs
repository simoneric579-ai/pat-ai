const http = require("node:http");
const MetaApiModule = require("metaapi.cloud-sdk");
const MetaApi = MetaApiModule.default || MetaApiModule;
const SynchronizationListener = MetaApiModule.SynchronizationListener;

const PORT = Number(process.env.PORT || 8080);
const token = process.env.METAAPI_TOKEN || "";
const accountId = process.env.METAAPI_ACCOUNT_ID || "";
const workerUrl = (process.env.PATWIN_WORKER_URL || "").replace(/\/$/, "");
const relaySecret = process.env.METAAPI_RELAY_SECRET || "";
const domain = process.env.METAAPI_DOMAIN || "agiliumtrade.ai";
const symbols = [...new Set((process.env.METAAPI_SYMBOLS || "XAUUSD,EURUSD,GBPUSD,USDJPY")
  .split(",").map(s => s.trim().toUpperCase()).filter(s => /^[A-Z0-9._-]{3,24}$/.test(s)))];

const state = {
  status: "starting", provider: "MetaApi / Headway MT5", accountConnected: false,
  subscribedSymbols: [], lastTickAt: null, lastCandleAt: null, lastError: null,
  startedAt: new Date().toISOString(), reconnects: 0, tickCount: 0, candleCount: 0
};
const intervals = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };
const liveBars = new Map();

async function publish(payload) {
  if (!workerUrl || !relaySecret) return;
  const response = await fetch(workerUrl + "/api/mt5/feed/ingest", {
    method: "POST",
    headers: { "content-type": "application/json", "authorization": "Bearer " + relaySecret },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error("Worker ingest returned HTTP " + response.status);
}

function timestampSeconds(value) {
  const n = typeof value === "number" ? value : Date.parse(String(value || ""));
  return Number.isFinite(n) ? Math.floor(n > 1e12 ? n / 1000 : n) : Math.floor(Date.now() / 1000);
}

async function handleTick(tick) {
  const symbol = String(tick.symbol || "").toUpperCase();
  const bid = Number(tick.bid), ask = Number(tick.ask);
  if (!symbols.includes(symbol) || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0 || ask < bid) return;
  const time = tick.time || tick.brokerTime || new Date().toISOString();
  const ts = timestampSeconds(time);
  const quote = { type: "tick", symbol, bid, ask, time: new Date(ts * 1000).toISOString(), brokerTime: tick.brokerTime || null, source: "Headway MT5 via MetaApi" };
  await publish(quote);
  state.lastTickAt = quote.time;
  state.tickCount++;

  const mid = (bid + ask) / 2;
  for (const [tf, seconds] of Object.entries(intervals)) {
    const bucket = Math.floor(ts / seconds) * seconds;
    const key = symbol + ":" + tf;
    const prior = liveBars.get(key);
    if (!prior || prior.time !== bucket) {
      if (prior) await publish({ type: "candle", symbol, timeframe: tf, candle: { ...prior, complete: true }, source: "Headway MT5 ticks via MetaApi" });
      liveBars.set(key, { time: bucket, open: mid, high: mid, low: mid, close: mid, tick_volume: 1, complete: false });
    } else {
      prior.high = Math.max(prior.high, mid);
      prior.low = Math.min(prior.low, mid);
      prior.close = mid;
      prior.tick_volume += 1;
    }
    const current = liveBars.get(key);
    await publish({ type: "candle", symbol, timeframe: tf, candle: { ...current, complete: false }, source: "Headway MT5 ticks via MetaApi" });
    state.lastCandleAt = new Date(ts * 1000).toISOString();
    state.candleCount++;
  }
}

async function runStream() {
  if (!token || !accountId || !workerUrl || !relaySecret) {
    state.status = "needs_configuration";
    state.lastError = "Configure METAAPI_TOKEN, METAAPI_ACCOUNT_ID, METAAPI_RELAY_SECRET and PATWIN_WORKER_URL.";
    return;
  }
  while (true) {
    let connection;
    try {
      state.status = "connecting";
      const api = new MetaApi(token, { domain });
      const account = await api.metatraderAccountApi.getAccount(accountId);
      if (account.state !== "DEPLOYED") await account.deploy();
      if (account.connectionStatus !== "CONNECTED") await account.waitConnected();
      connection = account.getStreamingConnection();

      class FeedListener extends SynchronizationListener {
        async onSymbolPriceUpdated(_instanceIndex, price) {
          try { await handleTick(price); } catch (e) { state.lastError = e.message || String(e); }
        }
        async onTicksUpdated(_instanceIndex, ticks) {
          for (const tick of ticks || []) {
            try { await handleTick(tick); } catch (e) { state.lastError = e.message || String(e); }
          }
        }
        async onCandlesUpdated(_instanceIndex, candles) {
          for (const candle of candles || []) {
            if (!symbols.includes(String(candle.symbol || "").toUpperCase())) continue;
            try {
              await publish({ type: "broker_candle", symbol: candle.symbol, timeframe: "1m", candle, source: "MetaApi broker candle subscription" });
              state.lastCandleAt = candle.time || candle.brokerTime || new Date().toISOString();
            } catch (e) { state.lastError = e.message || String(e); }
          }
        }
      }

      connection.addSynchronizationListener(new FeedListener());
      await connection.connect();
      await connection.waitSynchronized();
      state.accountConnected = true;
      state.status = "streaming";
      state.lastError = null;
      for (const symbol of symbols) {
        await connection.subscribeToMarketData(symbol, [
          { type: "quotes", intervalInMilliseconds: 1000 },
          { type: "ticks" },
          { type: "candles", timeframe: "1m", intervalInMilliseconds: 1000 }
        ]);
      }
      state.subscribedSymbols = symbols;
      while (state.status === "streaming") await new Promise(resolve => setTimeout(resolve, 5000));
    } catch (error) {
      state.status = "reconnecting";
      state.accountConnected = false;
      state.lastError = error && error.message ? error.message : String(error);
      state.reconnects++;
    } finally {
      try { if (connection) await connection.close(); } catch {}
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(30000, 2000 * Math.max(1, state.reconnects))));
  }
}

const server = http.createServer((req, res) => {
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  if (req.url === "/health" || req.url === "/status" || req.url === "/api/mt5/feed/status") {
    res.writeHead(200).end(JSON.stringify({ ...state, symbols, configured: !!(token && accountId && workerUrl && relaySecret) }));
    return;
  }
  res.writeHead(404).end(JSON.stringify({ error: "Not found" }));
});
server.listen(PORT, "0.0.0.0", () => {
  console.log("Patwin MetaApi relay listening on " + PORT);
  void runStream();
});
