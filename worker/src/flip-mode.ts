import { MetaApiBroker } from "./execution/metaApiBroker";
export interface FlipEnv {
  TWELVE_DATA_API_KEY?: string;
  EQUITY_STATE?: { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> };
  MAX_DAILY_DD_PCT?: string;
  MAX_TOTAL_DD_PCT?: string;
  FLIP_GROWTH_ALLOCATION_CASH?: string;
  METAAPI_TOKEN?: string;
  METAAPI_ACCOUNT_ID?: string;
  METAAPI_REGION_URL?: string;
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});

const ALLOWED_TFS = new Set(["1m", "5m", "15m", "30m", "1h", "4h", "1day"]);

/**
 * Authenticated server-side Twelve Data price-stream proxy.
 * The provider key never reaches the browser. App access control is applied
 * by the parent Worker before this handler is called.
 */
export function twelveTickStream(request: Request, env: FlipEnv): Response {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return json({ error: "WebSocket upgrade required." }, 426);
  }
  if (!env.TWELVE_DATA_API_KEY) return json({ error: "Twelve Data API key is not configured on the Worker." }, 503);

  const url = new URL(request.url);
  const raw = (url.searchParams.get("symbols") || "").split(",").map(s => s.trim()).filter(Boolean);
  const symbols = [...new Set(raw)].slice(0, 8);
  if (!symbols.length || raw.length > 8 || symbols.some(s => !/^[A-Z0-9]{2,12}\/[A-Z0-9]{2,12}$/.test(s))) {
    return json({ error: "Provide 1–8 supported symbols in BASE/QUOTE format, for example EUR/USD,BTC/USD." }, 400);
  }

  const Pair = (globalThis as any).WebSocketPair;
  if (typeof Pair !== "function") return json({ error: "WebSocket proxy is unavailable in this Worker runtime." }, 501);
  const pair = new Pair();
  const client = pair[0] as WebSocket;
  const server: any = pair[1];
  server.accept();

  let upstream: WebSocket | null = null;
  let closed = false;
  const send = (payload: unknown) => {
    if (server.readyState === WebSocket.OPEN) server.send(JSON.stringify(payload));
  };
  const shutdown = (code = 1000, reason = "closed") => {
    if (closed) return;
    closed = true;
    try { upstream?.close(code, reason.slice(0, 100)); } catch {}
    try { if (server.readyState === WebSocket.OPEN) server.close(code, reason.slice(0, 100)); } catch {}
  };

  try {
    const providerUrl = "wss://ws.twelvedata.com/v1/quotes/price?apikey=" + encodeURIComponent(env.TWELVE_DATA_API_KEY);
    upstream = new WebSocket(providerUrl);
    upstream.addEventListener("open", () => {
      try {
        upstream?.send(JSON.stringify({ action: "subscribe", params: { symbols: symbols.join(",") } }));
        send({ event: "proxy-status", status: "connected", provider: "Twelve Data", symbols });
      } catch {
        send({ event: "proxy-status", status: "error", message: "Could not subscribe to requested symbols." });
        shutdown(1011, "subscription failed");
      }
    });
    upstream.addEventListener("message", event => {
      try {
        const payload = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        send(payload);
      } catch {
        send({ event: "proxy-status", status: "warning", message: "Unparseable provider message ignored." });
      }
    });
    upstream.addEventListener("error", () => {
      send({ event: "proxy-status", status: "error", message: "Twelve Data stream error." });
      shutdown(1011, "provider error");
    });
    upstream.addEventListener("close", () => {
      send({ event: "proxy-status", status: "disconnected", message: "Twelve Data stream closed." });
      shutdown(1000, "provider closed");
    });
    server.addEventListener("message", (event: MessageEvent) => {
      try {
        const message = JSON.parse(String(event.data || "{}"));
        if (message?.action === "heartbeat") upstream?.send(JSON.stringify({ action: "heartbeat" }));
        else if (message?.action === "unsubscribe") upstream?.send(JSON.stringify({ action: "unsubscribe", params: { symbols: symbols.join(",") } }));
      } catch {}
    });
    server.addEventListener("close", () => shutdown());
    server.addEventListener("error", () => shutdown(1011, "client error"));
  } catch {
    shutdown(1011, "could not open provider stream");
    return json({ error: "Unable to open Twelve Data WebSocket." }, 502);
  }

  return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: WebSocket });
}


async function metaApiGet(env: FlipEnv, path: string): Promise<any> {
  if (!env.METAAPI_TOKEN || !env.METAAPI_ACCOUNT_ID) throw new Error("MetaApi token or account ID is not configured in Worker secrets.");
  const base = (env.METAAPI_REGION_URL || "https://mt-client-api-v1.new-york.agiliumtrade.ai").replace(/\/+$/, "");
  const response = await fetch(base + "/users/current/accounts/" + encodeURIComponent(env.METAAPI_ACCOUNT_ID) + path, {
    headers: { "auth-token": env.METAAPI_TOKEN, "Accept": "application/json" }
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("MetaApi request failed (" + response.status + "): " + String(data.message || data.error || "account data unavailable").slice(0, 180));
  return data;
}

async function brokerSnapshot(request: Request, env: FlipEnv): Promise<Response> {
  const symbol = (new URL(request.url).searchParams.get("symbol") || "XAUUSD").toUpperCase();
  if (!/^[A-Z0-9._-]{3,24}$/.test(symbol)) return json({ error: "Invalid broker symbol." }, 400);
  try {
    const broker = new MetaApiBroker(env);
    const [account, specification, price, positions] = await Promise.all([
      broker.account(),
      broker.specification(symbol),
      broker.price(symbol),
      broker.positions()
    ]);
    const requiredAccount = Number.isFinite(Number(account.balance)) && Number(account.balance) > 0 &&
      Number.isFinite(Number(account.equity)) && Number.isFinite(Number(account.credit)) &&
      Number.isFinite(Number(account.margin)) && Number.isFinite(Number(account.freeMargin)) &&
      typeof account.currency === "string" && account.currency.length > 0 && account.tradeAllowed === true;
    const requiredSpec = Number(specification.tickSize) > 0 && Number(specification.minVolume) > 0 &&
      Number(specification.volumeStep) > 0 && Number(specification.maxVolume) >= Number(specification.minVolume) &&
      Number(specification.contractSize) > 0;
    const requiredPrice = Number(price.bid) > 0 && Number(price.ask) >= Number(price.bid) &&
      Number(price.lossTickValue) > 0 && Number(price.time ? Date.parse(price.time) : NaN) > 0;
    if (!requiredAccount || !requiredSpec || !requiredPrice) {
      return json({ connected: false, verified: false, executionReady: false, symbol, reason: "Broker returned incomplete account, symbol or tick-value data. Execution remains locked.", account: { currency: account.currency || null, balance: account.balance ?? null, credit: account.credit ?? null, equity: account.equity ?? null, margin: account.margin ?? null, freeMargin: account.freeMargin ?? null, tradeAllowed: account.tradeAllowed ?? null }, specification, quoteTime: price.time || null }, 503);
    }
    const tickAgeMs = Date.now() - Date.parse(price.time);
    const fresh = tickAgeMs >= -30000 && tickAgeMs <= 15000;
    return json({
      connected: true, verified: true, executionReady: false, symbol,\n      openPositions: positions.map((p: any) => ({ id: String(p.id), symbol: String(p.symbol), type: String(p.type), volume: Number(p.volume), stopLoss: Number(p.stopLoss || 0), takeProfit: Number(p.takeProfit || 0) })),
      account: { broker: account.broker || null, server: account.server || null, currency: account.currency, balance: account.balance, credit: account.credit, equity: account.equity, margin: account.margin, freeMargin: account.freeMargin, marginLevel: account.marginLevel ?? null, leverage: account.leverage ?? null, tradeAllowed: account.tradeAllowed, accountType: account.type || null, currencyDigits: account.currencyDigits ?? null, equityLessBalanceAndCredit: Number((Number(account.equity) - Number(account.balance) - Number(account.credit)).toFixed(8)) },
      specification: { tickSize: specification.tickSize, digits: specification.digits, minVolume: specification.minVolume, maxVolume: specification.maxVolume, volumeStep: specification.volumeStep, contractSize: specification.contractSize, profitCurrency: specification.profitCurrency || null, allowedOrderTypes: specification.allowedOrderTypes || [] },
      quote: { bid: price.bid, ask: price.ask, spread: Number((price.ask - price.bid).toPrecision(8)), profitTickValue: price.profitTickValue, lossTickValue: price.lossTickValue, time: price.time, ageMs: tickAgeMs, fresh },
      execution: { enabled: false, reason: "Preview only: daily/total drawdown ledger, consecutive-loss lockout, signal idempotency and explicit live authorization are not yet active." }
    });
  } catch (error) {
    return json({ connected: false, verified: false, executionReady: false, symbol, error: error instanceof Error ? error.message : "MetaApi broker data unavailable." }, 503);
  }
}

async function brokerSizePreview(request: Request, env: FlipEnv): Promise<Response> {
  const body: any = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "Provide a side, symbol and stop-loss price." }, 400);
  const symbol = String(body.symbol || "XAUUSD").toUpperCase();
  const side = String(body.side || "").toUpperCase();
  const stopLoss = Number(body.stopLoss);
  if (!/^[A-Z0-9._-]{3,24}$/.test(symbol) || !["BUY", "SELL"].includes(side) || !Number.isFinite(stopLoss) || stopLoss <= 0) return json({ error: "Invalid symbol, side or stop-loss price." }, 400);
  const snapshotResponse = await brokerSnapshot(new Request(new URL("/api/flip-mode/broker-status?symbol=" + encodeURIComponent(symbol), request.url)), env);
  const snapshot: any = await snapshotResponse.json();
  if (!snapshotResponse.ok || !snapshot.verified) return json({ allowed: false, executionEnabled: false, reasons: [snapshot.error || snapshot.reason || "Broker account is not verified."] }, 503);
  const entry = side === "BUY" ? Number(snapshot.quote.ask) : Number(snapshot.quote.bid);
  const validStop = side === "BUY" ? stopLoss < entry : stopLoss > entry;
  if (!validStop) return json({ allowed: false, executionEnabled: false, reasons: ["Stop loss is on the wrong side of the live broker entry price."] }, 400);
  if (!snapshot.quote.fresh) return json({ allowed: false, executionEnabled: false, reasons: ["Broker quote is stale; no sizing or execution is allowed."] }, 409);
  const tickSize = Number(snapshot.specification.tickSize);
  const lossTickValue = Number(snapshot.quote.lossTickValue);
  const lossPerLot = Math.abs(entry - stopLoss) / tickSize * lossTickValue;
  const growthAllocationCash = Number(env.FLIP_GROWTH_ALLOCATION_CASH || "2.69");
  const cashBalance = Number(snapshot.account.balance);
  if (!Number.isFinite(growthAllocationCash) || growthAllocationCash <= 0 ||
      !Number.isFinite(cashBalance) || cashBalance <= 0) {
    return json({ allowed: false, executionEnabled: false, reasons: ["The separate Flip Growth allocation or broker cash balance is invalid."] }, 503);
  }
  // The 1% cap applies to the smaller of broker cash and the isolated growth allocation.
  // Broker credit is deliberately excluded from the risk base.
  const riskBaseCash = Math.min(cashBalance, growthAllocationCash);
  const riskCash = riskBaseCash * 0.01;
  const rawLots = riskCash / lossPerLot;
  const step = Number(snapshot.specification.volumeStep), min = Number(snapshot.specification.minVolume), max = Number(snapshot.specification.maxVolume);
  const lots = Math.floor((Math.min(rawLots, max) + 1e-10) / step) * step;
  const normalizedLots = Number(lots.toFixed(8));
  const minimumVolumeRiskCash = lossPerLot * min;
  const minimumVolumeRiskPct = Number(snapshot.account.balance) > 0
    ? minimumVolumeRiskCash / Number(snapshot.account.balance) * 100 : null;
  const reasons: string[] = [];
  if (!Number.isFinite(lossPerLot) || lossPerLot <= 0) reasons.push("Broker loss-per-lot calculation is invalid.");
  if (!Number.isFinite(riskCash) || riskCash <= 0) reasons.push("Broker-reported balance does not produce a valid positive 1% risk budget.");
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(min) || min <= 0 || !Number.isFinite(max) || max < min) reasons.push("Broker volume specification is invalid.");
  if (normalizedLots < min) reasons.push("Minimum broker volume would exceed the 1% risk budget. Skip this setup.");
  return json({
    allowed: reasons.length === 0, status: reasons.length ? "BLOCKED" : "BROKER_SIZED_PREVIEW_ONLY",
    symbol, side, entry, stopLoss, stopDistancePrice: Math.abs(entry - stopLoss),
    riskPct: 1, riskBaseCash: Number(riskBaseCash.toFixed(8)), growthAllocationCash: Number(growthAllocationCash.toFixed(8)),
    riskCash: Number(riskCash.toFixed(8)), accountCurrency: snapshot.account.currency,
    accountBalance: snapshot.account.balance, accountCredit: snapshot.account.credit, accountEquity: snapshot.account.equity,
    accountMargin: snapshot.account.margin, accountFreeMargin: snapshot.account.freeMargin,
    marginLevel: snapshot.account.marginLevel ?? null, currencyDigits: snapshot.account.currencyDigits ?? null,
    balanceEquityDifference: Number((Number(snapshot.account.equity) - Number(snapshot.account.balance)).toFixed(8)),
    equityLessBalanceAndCredit: Number((Number(snapshot.account.equity) - Number(snapshot.account.balance) - Number(snapshot.account.credit)).toFixed(8)),
    lossPerLot: Number(lossPerLot.toFixed(8)), rawLots: Number.isFinite(rawLots) ? Number(rawLots.toFixed(8)) : null,
    estimatedLots: reasons.length ? 0 : normalizedLots,
    estimatedRiskCash: reasons.length ? 0 : Number((lossPerLot * normalizedLots).toFixed(8)),
    minimumVolumeRiskCash: Number(minimumVolumeRiskCash.toFixed(8)),
    minimumVolumeRiskPct: minimumVolumeRiskPct !== null && Number.isFinite(minimumVolumeRiskPct) ? Number(minimumVolumeRiskPct.toFixed(4)) : null,
    volumeStep: step, minVolume: min, maxVolume: max, tickSize,
    quoteTime: snapshot.quote.time, reasons,
    executionEnabled: false,
    disclaimer: "Broker-derived sizing preview only. The 1% risk budget uses broker cash balance and excludes broker credit; credit, equity and margin are displayed separately. Floating P/L can also affect equity. No order is sent."
  });
}

export async function flipModeRoute(request: Request, env: FlipEnv): Promise<Response> {
  const routePath = new URL(request.url).pathname;
  if (routePath === "/api/flip-mode/broker-status" && request.method === "GET") return brokerSnapshot(request, env);
  if (routePath === "/api/flip-mode/size-preview" && request.method === "POST") return brokerSizePreview(request, env);
  const dailyLimit = Math.min(5, Math.max(0.1, Number(env.MAX_DAILY_DD_PCT || 5)));
  const totalLimit = Math.min(10, Math.max(0.1, Number(env.MAX_TOTAL_DD_PCT || 10)));

  if (request.method === "GET") {
    return json({
      mode: "hybrid",
      operation: { manualSignals: true, automaticExecution: false, automaticExecutionReason: "MetaApi account metrics and execution connection are not yet verified." },
      risk: { proposedRiskPct: 1, maxRiskPct: 1, dailyDrawdownLimitPct: dailyLimit, totalDrawdownLimitPct: totalLimit, maxConsecutiveLosses: 3, martingale: false, lossChasing: false },
      accountMetrics: { verified: false, source: "user-entered planning inputs only" },
      execution: { enabled: false, status: "locked_pending_verified_metaapi_account" }
    });
  }

  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const body: any = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "A JSON risk-planning payload is required." }, 400);

  const balance = Number(body.balance);
  const stopDistance = Number(body.stopDistance);
  const pipValuePerLot = Number(body.pipValuePerLot);
  const dailyDrawdownPct = Number(body.dailyDrawdownPct || 0);
  const totalDrawdownPct = Number(body.totalDrawdownPct || 0);
  const consecutiveLosses = Math.max(0, Math.floor(Number(body.consecutiveLosses || 0)));
  const rewardRisk = Number(body.rewardRisk || 2);
  const riskPct = 1;

  if (![balance, stopDistance, pipValuePerLot, dailyDrawdownPct, totalDrawdownPct, rewardRisk, consecutiveLosses].every(Number.isFinite) ||
      balance <= 0 || stopDistance <= 0 || pipValuePerLot <= 0 || dailyDrawdownPct < 0 || totalDrawdownPct < 0 || rewardRisk <= 0 || rewardRisk > 10 || consecutiveLosses < 0 || consecutiveLosses > 100) {
    return json({ error: "Enter a positive balance, stop distance, pip value and reward/risk; drawdown values cannot be negative." }, 400);
  }

  const reasons: string[] = [];
  if (dailyDrawdownPct >= dailyLimit) reasons.push("Daily drawdown limit reached.");
  if (totalDrawdownPct >= totalLimit) reasons.push("Total drawdown limit reached.");
  if (consecutiveLosses >= 3) reasons.push("Three consecutive losses: pause and review before another trade.");

  const riskCash = balance * (riskPct / 100);
  const dailyRoomCash = Math.max(0, balance * (dailyLimit - dailyDrawdownPct) / 100);
  const totalRoomCash = Math.max(0, balance * (totalLimit - totalDrawdownPct) / 100);
  if (riskCash > dailyRoomCash + 1e-8) reasons.push("The proposed 1% risk would exceed remaining daily drawdown room.");
  if (riskCash > totalRoomCash + 1e-8) reasons.push("The proposed 1% risk would exceed remaining total drawdown room.");

  const rawLots = riskCash / (stopDistance * pipValuePerLot);
  const lots = Math.floor(rawLots * 100) / 100;
  if (!Number.isFinite(rawLots) || rawLots <= 0 || lots < 0.01) reasons.push("Calculated size is below 0.01 lots; skip rather than round risk upward.");

  const allowed = reasons.length === 0;
  return json({
    allowed,
    status: allowed ? "PLAN_ONLY_NOT_EXECUTED" : "BLOCKED",
    mode: "hybrid",
    riskPct,
    balance,
    riskCash: Number(riskCash.toFixed(2)),
    stopDistance,
    pipValuePerLot,
    estimatedLots: allowed ? Number(lots.toFixed(2)) : 0,
    estimatedRewardCash: allowed ? Number((riskCash * rewardRisk).toFixed(2)) : 0,
    rewardRisk,
    drawdown: { dailyDrawdownPct, dailyLimitPct: dailyLimit, remainingDailyPct: Math.max(0, dailyLimit - dailyDrawdownPct), totalDrawdownPct, totalLimitPct: totalLimit, remainingTotalPct: Math.max(0, totalLimit - totalDrawdownPct) },
    reasons,
    accountMetricsVerified: false,
    executionEnabled: false,
    disclaimer: "Planning estimate only. Pip value must be supplied in the account currency for one standard lot. No order was placed. Verify contract specifications and broker volume steps before trading."
  });
}
