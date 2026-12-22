import http from "node:http";
import MetaApi from "metaapi.cloud-sdk/esm-node";

const PORT = Number(process.env.PORT || 10000);
const TOKEN = process.env.METAAPI_TOKEN;
const ACCOUNT_ID = process.env.METAAPI_ACCOUNT_ID;
const BRIDGE_SECRET = process.env.MT5_BRIDGE_SECRET;

let api;
let account;
let connection;
let terminalState;
let historyStorage;
let connecting = false;
let lastError = null;
let connectedAt = null;
let lastSyncAt = null;

const iso = () => new Date().toISOString();
const safeArray = value => Array.isArray(value) ? value : [];
const timeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms")), ms))
]);

async function connectMetaApi() {
  if (connecting || (connection && terminalState?.connected && terminalState?.connectedToBroker)) return;
  if (!TOKEN || !ACCOUNT_ID) throw new Error("METAAPI_TOKEN and METAAPI_ACCOUNT_ID must be configured.");
  connecting = true;
  lastError = null;
  try {
    api = api || new MetaApi(TOKEN);
    account = account || await api.metatraderAccountApi.getAccount(ACCOUNT_ID);
    connection = account.getStreamingConnection();
    await connection.connect();
    terminalState = connection.terminalState;
    historyStorage = connection.historyStorage;
    await timeout(connection.waitSynchronized(), 180000, "MetaApi terminal synchronization");
    lastSyncAt = iso();
    connectedAt = connectedAt || iso();
    if (!terminalState.connected || !terminalState.connectedToBroker) {
      throw new Error("MetaApi synchronized, but terminal/broker connection is not confirmed.");
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    try { await connection?.close(); } catch {}
    connection = null;
    terminalState = null;
    historyStorage = null;
    throw error;
  } finally {
    connecting = false;
  }
}

function status() {
  const ordersDone = historyStorage?.orderSynchronizationFinished === true;
  const dealsDone = historyStorage?.dealSynchronizationFinished === true;
  const terminalConnected = terminalState?.connected === true;
  const brokerConnected = terminalState?.connectedToBroker === true;
  const authenticated = terminalConnected && brokerConnected;
  const synchronized = authenticated && ordersDone && dealsDone;
  return {
    configured: Boolean(TOKEN && ACCOUNT_ID && BRIDGE_SECRET),
    connected: terminalConnected,
    connectedToBroker: brokerConnected,
    authenticated,
    terminalSynchronized: authenticated,
    ordersSynchronized: ordersDone,
    dealsSynchronized: dealsDone,
    synchronized,
    accountId: ACCOUNT_ID || null,
    accountInformation: terminalState?.accountInformation || null,
    positions: safeArray(terminalState?.positions),
    orders: safeArray(terminalState?.orders),
    deals: safeArray(historyStorage?.deals),
    connectedAt,
    synchronizedAt: synchronized ? lastSyncAt : null,
    lastEventAt: iso(),
    error: lastError,
    connectionStage: connecting ? "synchronizing" : synchronized ? "synchronized" : terminalConnected ? "terminal_connected" : "disconnected",
    provider: "MetaApi official JavaScript SDK",
    readOnly: true
  };
}

function send(res, code, body) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname === "/healthz") return send(res, 200, { ok: true, service: "patwin-metaapi-bridge" });
  if (!BRIDGE_SECRET || req.headers["x-bridge-secret"] !== BRIDGE_SECRET) {
    return send(res, 401, { error: "Unauthorized bridge request." });
  }
  try {
    if (url.pathname === "/connect" && req.method === "POST") {
      await connectMetaApi();
      return send(res, 200, status());
    }
    if ((url.pathname === "/health" || url.pathname === "/status") && req.method === "GET") {
      if (!connection && !connecting && TOKEN && ACCOUNT_ID) connectMetaApi().catch(() => {});
      return send(res, 200, status());
    }
    if (url.pathname === "/market-data" && req.method === "GET") {
      if (!connection || !terminalState?.connectedToBroker) await connectMetaApi();
      const symbol = url.searchParams.get("symbol") || "XAUUSD";
      const price = terminalState.price(symbol);
      if (!price) return send(res, 404, { error: "No synchronized quote is available for " + symbol });
      return send(res, 200, { symbol, bid: price.bid, ask: price.ask, time: price.time, account: terminalState.accountInformation, connected: true });
    }
    if (url.pathname === "/market-candles" && req.method === "GET") {
      if (!account || !terminalState?.connectedToBroker) await connectMetaApi();
      const symbol = url.searchParams.get("symbol") || "XAUUSD";
      const timeframe = url.searchParams.get("timeframe") || "1h";
      const limit = Math.min(500, Math.max(10, Number(url.searchParams.get("limit") || 100)));
      const candles = await account.getHistoricalCandles(symbol, timeframe, undefined, limit);
      return send(res, 200, { symbol, timeframe, candles, count: candles.length, connected: true, source: "MetaApi historical candles" });
    }
    return send(res, 404, { error: "Not found" });
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    return send(res, 502, { error: lastError, ...status() });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Patwin MetaApi bridge listening on " + PORT);
  if (TOKEN && ACCOUNT_ID) connectMetaApi().catch(error => console.error("MetaApi initial connection failed:", error.message));
});

async function shutdown() {
  try { await connection?.close(); } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
