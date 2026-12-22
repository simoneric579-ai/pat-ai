import { MetaApiBroker } from "./metaApiBroker";
import type { D1Database } from "./d1Ledger";
import { refreshAccountMonitor } from "./accountMonitor";
import { checkNewsGate, type NewsEvent } from "./newsGate";
import { evaluatePreOrderGates, type BrokerSnapshot, type AccountPolicy } from "./preOrderChecks";

export interface ControlledExecutionEnv {
  MT5_EXECUTION_SECRET?: string;
  METAAPI_TOKEN?: string;
  METAAPI_ACCOUNT_ID?: string;
  METAAPI_REGION_URL?: string;
  FLIP_AUTO_EXECUTION_ENABLED?: string;
  FLIP_DB?: D1Database;
  METAAPI_SYNC?: { idFromName(name: string): unknown; get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> } };
}

export interface TradeInstruction {
  signalId: string;
  strategyId: string;
  signalBucket: string;
  symbol: string;
  side: "BUY" | "SELL";
  requestedVolumeLots: number;
  stopLoss: number;
  takeProfit: number;
  expiresAt: string;
  estimatedRequiredMarginUsc: number;
}

export interface InstructionExecutionDependencies {
  db: D1Database;
  broker: MetaApiBroker;
  env: ControlledExecutionEnv;
  fetchNewsFeed: () => Promise<{ fetchedAtMs: number; events: NewsEvent[] }>;
  onAlert: (message: string) => Promise<void> | void;
}

export interface InstructionPreflightResult {
  status: "PREFLIGHT_BLOCKED" | "PREFLIGHT_ONLY";
  brokerOrderSubmitted: false;
  executable: false;
  signalId: string;
  monitor?: Awaited<ReturnType<typeof refreshAccountMonitor>>;
  news?: Awaited<ReturnType<typeof checkNewsGate>>;
  reason: string;
  marginEstimateUsc?: number;
  finalVolumeLots?: number;
  preOrderGate?: ReturnType<typeof evaluatePreOrderGates>;
}

async function constantTimeSecretMatch(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected))
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function validateInstruction(ix: TradeInstruction): string | null {
  if (!ix || typeof ix !== "object") return "Trade instruction is missing.";
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(ix.signalId)) return "Invalid signalId.";
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(ix.strategyId)) return "Invalid strategyId.";
  if (!/^[A-Z0-9._-]{3,24}$/.test(ix.symbol)) return "Invalid symbol.";
  if (ix.side !== "BUY" && ix.side !== "SELL") return "Invalid trade side.";
  if (![ix.requestedVolumeLots, ix.stopLoss, ix.takeProfit, ix.estimatedRequiredMarginUsc]
      .every(Number.isFinite) ||
      ix.requestedVolumeLots <= 0 || ix.stopLoss <= 0 || ix.takeProfit <= 0 ||
      ix.estimatedRequiredMarginUsc < 0) return "Invalid volume, SL/TP or server margin estimate.";
  const expiry = Date.parse(ix.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 10 * 60_000) {
    return "Trade instruction is expired or exceeds the 10-minute maximum lifetime.";
  }
  if (!ix.signalBucket || ix.signalBucket.length > 80) return "Invalid signal bucket.";
  return null;
}

/**
 * Typed instruction gateway used by server routes after request authentication
 * and server-side plan construction. It performs monitor/news preflight only.
 * It deliberately does not submit orders: risk sizing, durable reservation,
 * fill verification, protective SL/TP reconciliation and settlement must all
 * be integrated and tested before this can become an execution gateway.
 */
export async function executeControlledTrade(
  instruction: TradeInstruction,
  dependencies: InstructionExecutionDependencies
): Promise<InstructionPreflightResult>;

/** Authenticated legacy HTTP status route. */
export async function executeControlledTrade(
  request: Request,
  env: ControlledExecutionEnv
): Promise<Response>;

export async function executeControlledTrade(
  input: Request | TradeInstruction,
  context: ControlledExecutionEnv | InstructionExecutionDependencies
): Promise<Response | InstructionPreflightResult> {
  if (input instanceof Request) {
    const request = input;
    const env = context as ControlledExecutionEnv;
    if (!env.MT5_EXECUTION_SECRET) {
      return Response.json(
        { error: "Execution is locked: server execution authentication is not configured." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    const supplied = request.headers.get("X-Execution-Secret") || "";
    let authenticated = false;
    try {
      authenticated = await constantTimeSecretMatch(supplied, env.MT5_EXECUTION_SECRET);
    } catch {
      authenticated = false;
    }
    if (!authenticated) {
      return Response.json(
        { error: "Unauthorized execution request." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    let syncStatus: any = null;
    try {
      if (!env.METAAPI_SYNC) throw new Error("Persistent MetaApi synchronization binding is missing.");
      const syncId = env.METAAPI_SYNC.idFromName("headway-real-cent");
      const syncResponse = await env.METAAPI_SYNC.get(syncId).fetch("https://metaapi-sync/status");
      if (!syncResponse.ok) throw new Error("MetaApi synchronization status is unavailable.");
      syncStatus = await syncResponse.json();
      const eventAgeMs = Date.now() - Date.parse(String(syncStatus?.lastEventAt || ""));
      if (syncStatus?.synchronized !== true || syncStatus?.connectedToBroker !== true ||
          syncStatus?.authenticated !== true || !Number.isFinite(eventAgeMs) ||
          eventAgeMs < 0 || eventAgeMs > 45_000) {
        return Response.json({
          status: "EXECUTION_LOCKED",
          execution_enabled: false,
          broker_order_submitted: false,
          synchronization: syncStatus,
          reason: "MetaApi terminal synchronization is not verified and fresh. No order was submitted."
        }, { status: 423, headers: { "Cache-Control": "no-store" } });
      }
    } catch (error) {
      return Response.json({
        status: "EXECUTION_LOCKED",
        execution_enabled: false,
        broker_order_submitted: false,
        synchronization: { synchronized: false, error: error instanceof Error ? error.message : "Synchronization check failed." },
        reason: "Persistent MetaApi synchronization is unavailable. No order was submitted."
      }, { status: 423, headers: { "Cache-Control": "no-store" } });
    }
    let monitor: unknown;
    try {
      if (!env.FLIP_DB) throw new Error("D1 execution ledger is not configured.");
      monitor = await refreshAccountMonitor(env.FLIP_DB, new MetaApiBroker(env));
    } catch (error) {
      monitor = { healthy: false, error: error instanceof Error ? error.message : "Headway account monitor failed." };
    }
    return Response.json({
      status: "EXECUTION_LOCKED",
      execution_enabled: false,
      broker_order_submitted: false,
      monitor,
      synchronization: syncStatus,
      reason: "Synchronization and account monitoring are verified. News gating, pre-order risk sizing, durable intent reservation, fill verification, SL/TP reconciliation, emergency-close handling and settlement still require final integration tests. No order was submitted."
    }, { status: 423, headers: { "Cache-Control": "no-store" } });
  }

  const ix = input;
  const deps = context as InstructionExecutionDependencies;
  const invalid = validateInstruction(ix);
  if (invalid) {
    return { status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false, signalId: ix?.signalId || "", reason: invalid };
  }
  if (!deps?.db || !deps?.broker || !deps?.env?.METAAPI_TOKEN || !deps.env.METAAPI_ACCOUNT_ID ||
      !deps.fetchNewsFeed || !deps.onAlert) {
    return { status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false, signalId: ix.signalId, reason: "Execution dependencies are incomplete." };
  }

  // Every execution path requires fresh account-scoped streaming evidence.
  let syncStatus: any;
  try {
    const binding = deps.env.METAAPI_SYNC;
    if (!binding) throw new Error("Persistent MetaApi synchronization binding is missing.");
    const syncId = binding.idFromName("headway-real-cent");
    const response = await binding.get(syncId).fetch("https://metaapi-sync/status");
    if (!response.ok) throw new Error("MetaApi synchronization status is unavailable.");
    syncStatus = await response.json();
    const age = Date.now() - Date.parse(String(syncStatus?.lastEventAt || ""));
    if (syncStatus?.accountId !== deps.env.METAAPI_ACCOUNT_ID ||
        syncStatus?.synchronized !== true ||
        syncStatus?.connectedToBroker !== true ||
        syncStatus?.authenticated !== true ||
        syncStatus?.terminalSynchronized !== true ||
        !Number.isFinite(age) || age < 0 || age > 45_000) {
      throw new Error("MetaApi terminal synchronization is not verified and fresh.");
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "MetaApi synchronization check failed.";
    return { status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false, signalId: ix.signalId, reason };
  }

  let monitor: Awaited<ReturnType<typeof refreshAccountMonitor>>;
  try {
    monitor = await refreshAccountMonitor(deps.db, deps.broker);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Account monitor failed.";
    await deps.onAlert("Patwin execution blocked: " + reason);
    return { status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false, signalId: ix.signalId, reason };
  }
  if (monitor.killSwitchActive) {
    const reason = monitor.killSwitchReason || "Headway allocation kill switch is active.";
    await deps.onAlert("Patwin execution blocked: " + reason);
    return { status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false, signalId: ix.signalId, monitor, reason };
  }

  const news = await checkNewsGate({ symbol: ix.symbol, fetchFeed: deps.fetchNewsFeed });
  if (!news.healthy || news.blackoutActive) {
    const reason = news.reason || "News gate blocked the setup.";
    await deps.onAlert("Patwin execution blocked: " + reason);
    return { status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false, signalId: ix.signalId, monitor, news, reason };
  }

  let marginEstimateUsc: number;
  let preOrderGate: ReturnType<typeof evaluatePreOrderGates>;
  try {
    const [acct, positions, quote, spec, riskState] = await Promise.all([
      deps.broker.account(),
      deps.broker.positions(),
      deps.broker.price(ix.symbol),
      deps.broker.specification(ix.symbol),
      deps.db.prepare(`SELECT allocated_capital_usc, excluded_credit_usc,
        allocation_equity_usc, allocation_daily_start_usc, allocation_peak_usc,
        max_risk_pct_per_trade, max_daily_dd_pct, max_total_dd_pct,
        kill_switch_active, kill_switch_reason
        FROM account_execution_state WHERE account_key = 'headway-real-cent'`).first<any>(),
    ]);
    if (!riskState) throw new Error("Headway allocation policy row is missing.");
    if (Number(riskState.kill_switch_active) === 1) {
      throw new Error(String(riskState.kill_switch_reason || "Headway allocation kill switch is active."));
    }
    const entry = ix.side === "BUY" ? Number(quote?.ask) : Number(quote?.bid);
    if (!Number.isFinite(entry) || entry <= 0) {
      throw new Error("MetaApi returned an invalid entry quote for margin calculation.");
    }
    marginEstimateUsc = await deps.broker.calculateMargin({
      symbol: ix.symbol,
      side: ix.side,
      volume: ix.requestedVolumeLots,
      openPrice: entry,
    });
    const snapshot: BrokerSnapshot = {
      connected: syncStatus.connectedToBroker === true,
      synchronized: syncStatus.synchronized === true && syncStatus.terminalSynchronized === true,
      balance: Number(acct?.balance),
      credit: Number(acct?.credit ?? 0),
      equity: Number(acct?.equity),
      freeMargin: Number(acct?.freeMargin),
      openPositions: (Array.isArray(positions) ? positions : []).map((p: any) => ({
        id: String(p.id ?? p.ticket ?? ""),
        symbol: String(p.symbol ?? ""),
        volume: Number(p.volume),
        type: String(p.type ?? ""),
      })),
      price: { bid: Number(quote?.bid), ask: Number(quote?.ask), time: quote?.time },
      spec: {
        point: Number(spec?.point),
        tickSize: Number(spec?.tickSize),
        tickValue: Number(spec?.tickValue),
        minVolume: Number(spec?.minVolume),
        maxVolume: Number(spec?.maxVolume),
        volumeStep: Number(spec?.volumeStep),
        stopsLevel: Number(spec?.stopsLevel ?? 0),
      },
    };
    const allocationEquity = Number(riskState.allocation_equity_usc);
    const policy: AccountPolicy = {
      allocatedCapitalUsc: Number(riskState.allocated_capital_usc),
      allocationEquityUsc: allocationEquity,
      excludedCreditUsc: Number(riskState.excluded_credit_usc),
      allocationDailyStartUsc: Number(riskState.allocation_daily_start_usc ?? allocationEquity),
      allocationPeakUsc: Number(riskState.allocation_peak_usc ?? allocationEquity),
      maxRiskPctPerTrade: Number(riskState.max_risk_pct_per_trade),
      maxDailyDdPct: Number(riskState.max_daily_dd_pct),
      maxTotalDdPct: Number(riskState.max_total_dd_pct),
      maxOpenPositions: 3,
      maxSpreadPoints: 80,
      maxQuoteAgeMs: 5_000,
      minMarginBufferRatio: 0.30,
    };
    preOrderGate = evaluatePreOrderGates({
      side: ix.side,
      stopLoss: ix.stopLoss,
      takeProfit: ix.takeProfit,
      requestedVolumeLots: ix.requestedVolumeLots,
      estimatedRequiredMarginUsc: marginEstimateUsc,
      snap: snapshot,
      news: { healthy: news.healthy, blackoutActive: news.blackoutActive, reason: news.reason },
      policy,
    });
    if (!preOrderGate.ok) {
      return {
        status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false,
        signalId: ix.signalId, monitor, news, marginEstimateUsc, preOrderGate,
        reason: preOrderGate.reason,
      };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Server-side margin estimation failed.";
    await deps.onAlert("Patwin execution blocked: margin estimation failed: " + reason);
    return {
      status: "PREFLIGHT_BLOCKED", brokerOrderSubmitted: false, executable: false,
      signalId: ix.signalId, monitor, news, reason: "Server-side margin estimate unavailable: " + reason,
    };
  }

  const reason = "Account monitor, news gate and MetaApi server-side margin estimate passed. Order submission remains locked until synchronized broker snapshot, D1 policy sizing/reservation, fill verification, SL/TP reconciliation, emergency-close handling and deal settlement are connected and tested.";
  return {
    status: "PREFLIGHT_ONLY",
    brokerOrderSubmitted: false,
    executable: false,
    signalId: ix.signalId,
    monitor,
    news,
    marginEstimateUsc,
    finalVolumeLots: preOrderGate.ok ? preOrderGate.finalVolume : undefined,
    preOrderGate,
    reason: "Verified MetaApi synchronization, account monitor, news gate, live broker snapshot, contract specification, margin check and 1% allocation risk sizing passed. Durable reservation and verified fill/protection lifecycle are not yet enabled; no order was submitted."
  };
}
