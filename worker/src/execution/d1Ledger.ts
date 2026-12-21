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
        WHERE status IN ('SUBMITTING','UNKNOWN','VERIFYING_FILL','UNPROTECTED_CRITICAL')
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
       WHERE status IN ('SUBMITTING','UNKNOWN','VERIFYING_FILL','UNPROTECTED_CRITICAL')) AS unresolved
    FROM account_execution_state
    WHERE account_key = 'headway-real-cent'
  `).bind().first<{ kill_switch: number; unresolved: number }>();

  if (!state || state.kill_switch === 1) return { result: "BLOCKED_KILL_SWITCH" };
  return { result: "BLOCKED_UNRESOLVED" };
}
