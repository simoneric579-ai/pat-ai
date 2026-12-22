/**
 * Server-side pre-order gates for the Headway real cent account.
 * Pure validation only: this module never submits or modifies orders.
 * All monetary values are USC; broker credit is excluded from risk capital.
 */

export interface BrokerSnapshot {
  connected: boolean;
  synchronized: boolean;
  balance: number;
  credit: number;
  equity: number;
  freeMargin: number;
  marginLevel?: number;
  openPositions: Array<{ id: string; symbol: string; volume: number; type: string }>;
  price: { bid: number; ask: number; time: string | Date };
  spec: {
    point: number;
    tickSize: number;
    tickValue: number;
    minVolume: number;
    maxVolume: number;
    volumeStep: number;
    stopsLevel: number;
  };
}

export interface NewsStatus {
  healthy: boolean;
  blackoutActive: boolean;
  reason?: string;
}

export interface AccountPolicy {
  /** Initial isolated allocation. This is a baseline, not a permanent growth cap. */
  allocatedCapitalUsc: number;
  /** Current isolated allocation equity, updated only from broker-confirmed realized P/L. */
  allocationEquityUsc?: number;
  excludedCreditUsc: number;
  /** Allocation-only UTC day-start equity, from the settlement ledger. */
  allocationDailyStartUsc?: number;
  /** Allocation-only high-water mark, from the settlement ledger. */
  allocationPeakUsc?: number;
  /** Legacy real-account anchors are retained for read compatibility only. */
  dailyStartRealEq?: number;
  peakRealEq?: number;
  maxRiskPctPerTrade: number;
  maxDailyDdPct: number;
  maxTotalDdPct: number;
  maxOpenPositions: number;
  maxSpreadPoints: number;
  maxQuoteAgeMs: number;
  minMarginBufferRatio: number;
}

export type PreOrderGateResult =
  | {
      ok: true;
      halt: false;
      realEquity: number;
      rawRealEquity: number;
      finalVolume: number;
      entryEstimate: number;
      spreadPoints: number;
      maxRiskUsc: number;
      dailyDrawdownPct: number;
      totalDrawdownPct: number;
    }
  | {
      ok: false;
      halt: boolean;
      reason: string;
      rawRealEquity?: number;
      dailyDrawdownPct?: number;
      totalDrawdownPct?: number;
    };

const positive = (n: number): boolean => Number.isFinite(n) && n > 0;
const rejected = (reason: string, halt = false): PreOrderGateResult => ({
  ok: false, halt, reason,
});

export function evaluatePreOrderGates(params: {
  side: "BUY" | "SELL";
  stopLoss: number;
  takeProfit: number;
  requestedVolumeLots: number;
  estimatedRequiredMarginUsc: number;
  snap: BrokerSnapshot;
  news: NewsStatus;
  policy: AccountPolicy;
  nowMs?: number;
}): PreOrderGateResult {
  const { side, stopLoss, takeProfit, requestedVolumeLots,
    estimatedRequiredMarginUsc, snap, news, policy } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (
    !positive(policy.allocatedCapitalUsc) ||
    (policy.allocationEquityUsc !== undefined && !positive(policy.allocationEquityUsc)) ||
    !positive(policy.allocationDailyStartUsc ?? policy.dailyStartRealEq ?? 0) ||
    !positive(policy.allocationPeakUsc ?? policy.peakRealEq ?? 0) ||
    !positive(policy.maxRiskPctPerTrade) ||
    policy.maxRiskPctPerTrade > 1 ||
    !positive(policy.maxDailyDdPct) || policy.maxDailyDdPct > 1 ||
    !positive(policy.maxTotalDdPct) || policy.maxTotalDdPct > 1 ||
    !Number.isInteger(policy.maxOpenPositions) || policy.maxOpenPositions < 1 ||
    !positive(policy.maxSpreadPoints) ||
    !positive(policy.maxQuoteAgeMs) ||
    !Number.isFinite(policy.excludedCreditUsc) || policy.excludedCreditUsc < 0 ||
    !Number.isFinite(policy.minMarginBufferRatio) ||
    policy.minMarginBufferRatio < 0 || policy.minMarginBufferRatio >= 1
  ) return rejected("Account risk policy is invalid; execution remains locked.", true);

  if (!snap || !Array.isArray(snap.openPositions) || !snap.price || !snap.spec) {
    return rejected("Broker snapshot is incomplete.", true);
  }
  const numericSnapshot = [
    snap.balance, snap.credit, snap.equity, snap.freeMargin,
    snap.price.bid, snap.price.ask, snap.spec.point, snap.spec.tickSize,
    snap.spec.tickValue, snap.spec.minVolume, snap.spec.maxVolume,
    snap.spec.volumeStep, snap.spec.stopsLevel,
  ];
  if (!numericSnapshot.every(Number.isFinite) ||
      snap.balance < 0 || snap.credit < 0 || snap.equity <= 0 ||
      snap.freeMargin < 0 || !positive(snap.spec.point) ||
      !positive(snap.spec.tickSize) || !positive(snap.spec.tickValue) ||
      !positive(snap.spec.minVolume) || snap.spec.maxVolume < snap.spec.minVolume ||
      !positive(snap.spec.volumeStep) || snap.spec.stopsLevel < 0) {
    return rejected("Broker values or contract specification are invalid.", true);
  }
  if (!positive(requestedVolumeLots) ||
      !Number.isFinite(estimatedRequiredMarginUsc) ||
      estimatedRequiredMarginUsc < 0 ||
      !Number.isFinite(stopLoss) || !Number.isFinite(takeProfit)) {
    return rejected("Requested volume, margin estimate or SL/TP is invalid.");
  }

  // 1. Broker connectivity and quote freshness.
  if (!snap.connected || !snap.synchronized) {
    return rejected("Broker feed disconnected or unsynchronized.");
  }
  const quoteTime = snap.price.time instanceof Date
    ? snap.price.time.getTime() : new Date(snap.price.time).getTime();
  const quoteAgeMs = nowMs - quoteTime;
  if (!Number.isFinite(quoteAgeMs) || quoteAgeMs < 0 ||
      quoteAgeMs > policy.maxQuoteAgeMs) {
    return rejected("Broker quote is stale or has an invalid timestamp.");
  }
  if (snap.price.bid <= 0 || snap.price.ask <= snap.price.bid) {
    return rejected("Invalid broker bid/ask quote.");
  }

  // 2. Calendar feed is fail-closed.
  if (!news || !news.healthy) {
    return rejected(`News feed unavailable or stale: ${news?.reason || "unknown"}.`);
  }
  if (news.blackoutActive) {
    return rejected(`High-impact news blackout active: ${news.reason || "event window"}.`);
  }

  // 3. Isolated allocation ledger is the sole risk capital source.
  // Broker balance/equity may include unrelated deposits and bonus credit, so
  // neither is allowed to increase the verified allocated capital. Realized P/L may
  // increase allocationEquityUsc only through idempotent broker-deal settlement.
  const excludedCredit = Math.max(snap.credit, policy.excludedCreditUsc);
  const rawRealEquity = Math.max(0, snap.equity - excludedCredit);
  const allocationEquity = policy.allocationEquityUsc ?? policy.allocatedCapitalUsc;
  const realEquity = allocationEquity;
  if (!positive(allocationEquity) || rawRealEquity <= 0) {
    return { ...rejected("Allocation equity or broker equity is invalid after credit exclusion.", true), rawRealEquity };
  }

  // 4. Drawdown is calculated exclusively against allocation-ledger anchors.
  const allocationDayStart = policy.allocationDailyStartUsc ?? policy.dailyStartRealEq!;
  const allocationPeak = policy.allocationPeakUsc ?? policy.peakRealEq!;
  const dailyDrawdownPct = (allocationDayStart - allocationEquity) / allocationDayStart;
  const totalDrawdownPct = Math.max(0, (allocationPeak - allocationEquity) / allocationPeak);

  if (dailyDrawdownPct >= policy.maxDailyDdPct) {
    return { ...rejected(
      `Daily drawdown breached: ${(dailyDrawdownPct * 100).toFixed(2)}%.`, true),
      rawRealEquity, dailyDrawdownPct, totalDrawdownPct };
  }
  if (totalDrawdownPct >= policy.maxTotalDdPct) {
    return { ...rejected(
      `Total drawdown breached: ${(totalDrawdownPct * 100).toFixed(2)}%.`, true),
      rawRealEquity, dailyDrawdownPct, totalDrawdownPct };
  }

  // 5. Exposure and spread.
  if (snap.openPositions.length >= policy.maxOpenPositions) {
    return rejected(`Maximum open positions reached (${snap.openPositions.length}).`);
  }
  const spreadPoints = (snap.price.ask - snap.price.bid) / snap.spec.point;
  if (!Number.isFinite(spreadPoints) || spreadPoints > policy.maxSpreadPoints) {
    return rejected(`Spread too wide (${spreadPoints.toFixed(1)} points).`);
  }

  // 6. Free-margin buffer: subtract credit conservatively.
  const realFreeMargin = Math.max(0, snap.freeMargin - excludedCredit);
  const minRequiredFreeMargin = estimatedRequiredMarginUsc /
    (1 - policy.minMarginBufferRatio);
  if (realFreeMargin < minRequiredFreeMargin) {
    return rejected(
      `Insufficient real free margin (${realFreeMargin.toFixed(4)} USC; ` +
      `${minRequiredFreeMargin.toFixed(4)} USC required).`);
  }

  // 7. Broker stops-level and directional SL/TP geometry.
  const entry = side === "BUY" ? snap.price.ask : snap.price.bid;
  const minStopDistance = snap.spec.stopsLevel * snap.spec.point;
  const validStops = side === "BUY"
    ? stopLoss < entry - minStopDistance && takeProfit > entry + minStopDistance
    : stopLoss > entry + minStopDistance && takeProfit < entry - minStopDistance;
  if (!validStops) return rejected("SL/TP violates trade direction or broker stopsLevel.");

  // 8. Server-side risk sizing. Never round up to broker minimum volume.
  const stopDistance = Math.abs(entry - stopLoss);
  const lossPerLot = (stopDistance / snap.spec.tickSize) * snap.spec.tickValue;
  if (!positive(lossPerLot)) return rejected("Cannot calculate a valid stop-loss cash risk.");
  const maxRiskUsc = realEquity * policy.maxRiskPctPerTrade;
  const riskBasedLots = maxRiskUsc / lossPerLot;
  const rawLots = Math.min(requestedVolumeLots, riskBasedLots);
  const step = snap.spec.volumeStep;
  const precision = (step.toString().split(".")[1] || "").length;
  const steppedLots = Math.floor((rawLots + Number.EPSILON) / step) * step;
  const finalVolume = Number(Math.min(snap.spec.maxVolume, steppedLots).toFixed(precision));

  if (!positive(finalVolume) || finalVolume < snap.spec.minVolume) {
    return rejected(
      `Risk-sized volume (${rawLots.toFixed(6)}) is below broker minimum ` +
      `(${snap.spec.minVolume}); skip this setup.`);
  }

  // Final independent check after lot-step rounding.
  const estimatedLoss = finalVolume * lossPerLot;
  if (estimatedLoss > maxRiskUsc + 1e-10) {
    return rejected("Rounded broker volume exceeds the configured cash-risk ceiling.", true);
  }

  return {
    ok: true, halt: false, realEquity, rawRealEquity, finalVolume,
    entryEstimate: entry, spreadPoints, maxRiskUsc,
    dailyDrawdownPct, totalDrawdownPct,
  };
}
