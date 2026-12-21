export interface FlipEnv {
  TWELVE_DATA_API_KEY?: string;
  EQUITY_STATE?: { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> };
  MAX_DAILY_DD_PCT?: string;
  MAX_TOTAL_DD_PCT?: string;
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

export async function flipModeRoute(request: Request, env: FlipEnv): Promise<Response> {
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
