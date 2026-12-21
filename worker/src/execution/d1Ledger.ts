export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run<T = unknown>(): Promise<D1Result<T>>;
  first<T = unknown>(columnName?: string): Promise<T | null>;
}
export interface D1Result<T = unknown> {
  success: boolean;
  meta?: { changes?: number };
  results?: T[];
  error?: string;
}
export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export type ReservationResult =
  | { result: "RESERVED"; intentId: string; status: "PENDING" }
  | { result: "DUPLICATE"; intentId: string; status: string }
  | { result: "BLOCKED_UNRESOLVED" | "BLOCKED_KILL_SWITCH" };

export interface ReservationInput {
  idempotencyKey: string;
  signalId: string;
  symbol: string;
  side: "BUY" | "SELL";
  request: Record<string, unknown>;
}

/**
 * Atomic D1 reservation. D1 batch executes these statements as one transaction.
 * The unique idempotency key is the final duplicate barrier; reservation_token
 * distinguishes the winning insert from a replay so duplicate audit rows are
 * written only for actual replays.
 */
export async function reserveTradeIntent(
  db: D1Database,
  input: ReservationInput
): Promise<ReservationResult> {
  const key = input.idempotencyKey.trim();
  const signalId = input.signalId.trim();
  const symbol = input.symbol.trim().toUpperCase();
  if (!key || !signalId || !symbol || !["BUY", "SELL"].includes(input.side)) {
    throw new Error("Invalid trade-intent reservation input.");
  }

  const intentId = crypto.randomUUID();
  const token = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const payload = JSON.stringify(input.request ?? {});

  const statements = [
    db.prepare(`
      INSERT OR IGNORE INTO trade_intents
        (id, idempotency_key, reservation_token, signal_id, symbol, side, status, request_payload)
      SELECT ?, ?, ?, ?, ?, ?, 'PENDING', ?
      WHERE NOT EXISTS (
        SELECT 1 FROM trade_intents
        WHERE status IN ('PENDING','SUBMITTING','UNKNOWN','VERIFYING_FILL','UNPROTECTED_CRITICAL')
      )
      AND EXISTS (
        SELECT 1 FROM account_execution_state
        WHERE account_key = 'headway-real-cent'
          AND kill_switch_active = 0
      )
    `).bind(intentId, key, token, signalId, symbol, input.side, payload),
    db.prepare(`
      INSERT INTO trade_intent_duplicates
        (id, intent_id, idempotency_key, source_request)
      SELECT ?, id, idempotency_key, ?
      FROM trade_intents
      WHERE idempotency_key = ? AND reservation_token <> ?
    `).bind(auditId, payload, key, token),
    db.prepare(`
      UPDATE trade_intents
      SET duplicate_count = duplicate_count + 1, updated_at = CURRENT_TIMESTAMP
      WHERE idempotency_key = ? AND reservation_token <> ?
    `).bind(key, token)
  ];

  const results = await db.batch(statements);
  if (results.some(result => !result.success)) {
    throw new Error("D1 trade-intent reservation transaction failed.");
  }

  const row = await db.prepare(`
    SELECT id, reservation_token, status
    FROM trade_intents WHERE idempotency_key = ?
  `).bind(key).first<{ id: string; reservation_token: string; status: string }>();

  if (row && row.reservation_token === token) {
    return { result: "RESERVED", intentId: row.id, status: "PENDING" };
  }
  if (row) {
    return { result: "DUPLICATE", intentId: row.id, status: row.status };
  }

  const state = await db.prepare(`
    SELECT
      CASE WHEN kill_switch_active = 1 THEN 1 ELSE 0 END AS kill_switch,
      (SELECT COUNT(*) FROM trade_intents
       WHERE status IN ('PENDING','SUBMITTING','UNKNOWN','VERIFYING_FILL','UNPROTECTED_CRITICAL')) AS unresolved
    FROM account_execution_state
    WHERE account_key = 'headway-real-cent'
  `).bind().first<{ kill_switch: number; unresolved: number }>();

  if (!state || state.kill_switch === 1) return { result: "BLOCKED_KILL_SWITCH" };
  return { result: "BLOCKED_UNRESOLVED" };
}


export interface AllocationSettlementInput {
  dealId: string;
  intentId: string;
  realizedPnlUsc: number;
  utcDayKey: string;
}

/**
 * Applies a broker-confirmed closing deal exactly once.
 * The account's unrelated equity and bonus credit are never used to compound
 * the isolated allocation. Three consecutive losses, depletion, or the target
 * permanently trip the server-side kill switch.
 */
export async function settleAllocationDeal(
  db: D1Database,
  input: AllocationSettlementInput,
): Promise<{ applied: boolean; allocationEquityUsc: number; consecutiveLosses: number; killSwitchActive: boolean; reason: string | null }> {
  if (!input.dealId.trim() || !input.intentId.trim() ||
      !Number.isFinite(input.realizedPnlUsc) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.utcDayKey)) {
    throw new Error("Invalid broker-deal settlement input.");
  }

  const insert = db.prepare(`
    INSERT OR IGNORE INTO allocation_settlements
      (deal_id, intent_id, realized_pnl_usc)
    SELECT ?1, ?2, ?3
    WHERE EXISTS (
      SELECT 1 FROM trade_intents
      WHERE id = ?2 AND status IN
        ('PROTECTED','RECONCILED_CLOSED_ON_FILL','EMERGENCY_CLOSED')
    )
  `).bind(input.dealId, input.intentId, input.realizedPnlUsc);

  const update = db.prepare(`
    UPDATE account_execution_state
    SET
      allocation_equity_usc = MAX(0.0000001,
        MIN(allocation_target_usc, allocation_equity_usc + ?1)),
      allocation_day_key = ?2,
      allocation_daily_start_usc = CASE
        WHEN allocation_day_key <> ?2 THEN
          MAX(0.0000001, MIN(allocation_target_usc, allocation_equity_usc + ?1))
        ELSE allocation_daily_start_usc END,
      allocation_peak_usc = MAX(allocation_peak_usc,
        MAX(0.0000001, MIN(allocation_target_usc, allocation_equity_usc + ?1))),
      consecutive_losses = CASE WHEN ?1 < 0 THEN consecutive_losses + 1 ELSE 0 END,
      kill_switch_active = CASE
        WHEN (?1 < 0 AND consecutive_losses + 1 >= 3)
          OR allocation_equity_usc + ?1 <= 0
          OR allocation_equity_usc + ?1 >= allocation_target_usc
        THEN 1 ELSE kill_switch_active END,
      kill_switch_reason = CASE
        WHEN ?1 < 0 AND consecutive_losses + 1 >= 3 THEN 'Three consecutive losing deals'
        WHEN allocation_equity_usc + ?1 <= 0 THEN 'Isolated allocation depleted'
        WHEN allocation_equity_usc + ?1 >= allocation_target_usc THEN '15 USC allocation target reached'
        ELSE kill_switch_reason END,
      updated_at = CURRENT_TIMESTAMP
    WHERE account_key = 'headway-real-cent' AND changes() = 1
  `).bind(input.realizedPnlUsc, input.utcDayKey);

  const results = await db.batch([insert, update]);
  if (results.some(result => !result.success)) {
    throw new Error("D1 allocation settlement transaction failed.");
  }
  const applied = (results[0]?.meta?.changes ?? 0) === 1;
  const state = await db.prepare(`
    SELECT allocation_equity_usc, consecutive_losses, kill_switch_active, kill_switch_reason
    FROM account_execution_state WHERE account_key = 'headway-real-cent'
  `).first<{
    allocation_equity_usc: number;
    consecutive_losses: number;
    kill_switch_active: number;
    kill_switch_reason: string | null;
  }>();
  if (!state) throw new Error("Headway allocation state is missing.");
  return {
    applied,
    allocationEquityUsc: Number(state.allocation_equity_usc),
    consecutiveLosses: Number(state.consecutive_losses),
    killSwitchActive: Number(state.kill_switch_active) === 1,
    reason: state.kill_switch_reason,
  };
}
