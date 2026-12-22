import type { MetaApiBroker } from "./metaApiBroker";
import type { D1Database } from "./d1Ledger";

const ACCOUNT_KEY = "headway-real-cent" as const;

type MonitorState = {
  allocated_capital_usc: number;
  excluded_credit_usc: number;
  allocation_equity_usc: number;
  allocation_target_usc: number;
  allocation_day_key: string | null;
  allocation_daily_start_usc: number | null;
  allocation_peak_usc: number | null;
  max_daily_dd_pct: number;
  max_total_dd_pct: number;
  kill_switch_active: number;
  kill_switch_reason: string | null;
};

function finitePositive(value: unknown, label: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid broker/account value: ${label}`);
  return n;
}

/**
 * Refreshes broker observations while deriving all drawdown figures solely
 * from the isolated allocation ledger. This function never places an order.
 * Kill-switch transitions are one-way here: an existing halt is never cleared.
 */
export async function refreshAccountMonitor(
  db: D1Database,
  broker: MetaApiBroker,
  nowMs = Date.now(),
) {
  const [state, acct, openPositions] = await Promise.all([
    db.prepare("SELECT * FROM account_execution_state WHERE account_key = ?1")
      .bind(ACCOUNT_KEY).first<MonitorState>(),
    broker.account(),
    broker.positions(),
  ]);
  if (!state) throw new Error("account_execution_state row missing for headway-real-cent");
  if (!Array.isArray(openPositions)) throw new Error("MetaApi positions response is invalid.");

  const brokerEquity = finitePositive(acct?.equity, "equity");
  const brokerCredit = Number(acct?.credit ?? 0);
  const configuredCredit = Number(state.excluded_credit_usc);
  const allocation = finitePositive(state.allocation_equity_usc, "allocation equity");
  const allocatedCapital = finitePositive(state.allocated_capital_usc, "allocated capital");
  const target = finitePositive(state.allocation_target_usc, "allocation target"); // legacy display field; no longer caps the verified 100% allocation.
  const excludedCredit = Math.max(brokerCredit, configuredCredit);
  if (!Number.isFinite(brokerCredit) || brokerCredit < 0 ||
      !Number.isFinite(configuredCredit) || configuredCredit < 0 ||
      !Number.isFinite(Number(acct?.freeMargin)) || Number(acct.freeMargin) < 0) {
    throw new Error("MetaApi returned invalid credit or free-margin metrics.");
  }

  const realFreeMargin = Math.max(0, Number(acct.freeMargin) - excludedCredit);
  const utcDay = new Date(nowMs).toISOString().slice(0, 10);
  const previousDayStart = Number(state.allocation_daily_start_usc ?? allocation);
  const previousPeak = Number(state.allocation_peak_usc ?? allocation);
  const dayStart = state.allocation_day_key === utcDay && Number.isFinite(previousDayStart) && previousDayStart > 0
    ? previousDayStart : allocation;
  const peak = Math.max(allocation, Number.isFinite(previousPeak) && previousPeak > 0 ? previousPeak : allocation);
  const dailyDdPct = Math.max(0, (dayStart - allocation) / dayStart);
  const totalDdPct = Math.max(0, (peak - allocation) / peak);
  const maxDaily = Number(state.max_daily_dd_pct);
  const maxTotal = Number(state.max_total_dd_pct);
  if (!Number.isFinite(maxDaily) || maxDaily <= 0 || maxDaily > 1 ||
      !Number.isFinite(maxTotal) || maxTotal <= 0 || maxTotal > 1) {
    throw new Error("Stored drawdown policy is invalid; monitor refuses to clear or bypass it.");
  }

  const breachReason = allocation <= 0
    ? "Isolated allocation depleted"
    : dailyDdPct >= maxDaily
      ? `Daily allocation drawdown breached: ${(dailyDdPct * 100).toFixed(2)}%`
      : totalDdPct >= maxTotal
        ? `Total allocation drawdown breached: ${(totalDdPct * 100).toFixed(2)}%`
        : null;
  const alreadyHalted = Number(state.kill_switch_active) === 1;
  const halted = alreadyHalted || !!breachReason;
  const reason = state.kill_switch_reason || breachReason;

  // Atomic SQL update. Existing kill-switch state is sticky and cannot be
  // overwritten by a concurrent healthy refresh.
  const update = await db.prepare(`
    UPDATE account_execution_state
    SET allocation_day_key = ?2,
        allocation_daily_start_usc = ?3,
        allocation_peak_usc = ?4,
        kill_switch_active = CASE WHEN kill_switch_active = 1 OR ?5 = 1 THEN 1 ELSE 0 END,
        kill_switch_reason = CASE
          WHEN kill_switch_active = 1 THEN COALESCE(kill_switch_reason, ?6)
          WHEN ?5 = 1 THEN ?6
          ELSE kill_switch_reason END,
        updated_at = CURRENT_TIMESTAMP
    WHERE account_key = ?1
  `).bind(ACCOUNT_KEY, utcDay, dayStart, peak, breachReason ? 1 : 0, breachReason).run();
  if (!update.success) throw new Error("Failed to persist Headway account monitor state.");

  return {
    accountKey: ACCOUNT_KEY,
    balanceUsc: Number(acct.balance),
    brokerEquityUsc: brokerEquity,
    creditExcludedUsc: excludedCredit,
    realFreeMarginUsc: realFreeMargin,
    allocatedCapitalUsc: allocatedCapital,
    allocationEquityUsc: allocation,
    allocationTargetUsc: target,
    tradableAllocationUsc: allocation,
    openPositionsCount: openPositions.length,
    dailyDdPct,
    totalDdPct,
    killSwitchActive: halted,
    killSwitchReason: reason,
    checkedAt: new Date(nowMs).toISOString(),
  };
}
