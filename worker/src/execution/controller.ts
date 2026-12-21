/**
 * Single entry point for all broker execution.
 *
 * This controller deliberately remains fail-closed until durable idempotency,
 * account/symbol locking, fresh broker risk checks, fill reconciliation and
 * emergency-close handling are implemented and verified.
 *
 * Do not add broker write calls to route handlers. Broker writes belong behind
 * this controller only after the full activation gate has passed.
 */
export interface ControlledExecutionEnv {
  MT5_EXECUTION_SECRET?: string;
  METAAPI_TOKEN?: string;
  METAAPI_ACCOUNT_ID?: string;
  EQUITY_STATE?: unknown;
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

/**
 * The only authorized gateway into the future execution pipeline.
 * Client flags, client lot sizing and client account identifiers are ignored.
 */
export async function executeControlledTrade(
  request: Request,
  env: ControlledExecutionEnv
): Promise<Response> {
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

  // Intentionally no order submission here yet. The current repository does
  // not have the complete durable controller/reconciliation safeguards.
  return Response.json(
    {
      status: "EXECUTION_LOCKED",
      execution_enabled: false,
      broker_order_submitted: false,
      reason: "Controlled execution is not activated. Durable idempotency, broker-state rechecks, fill protection verification and emergency-close recovery must pass before orders are permitted."
    },
    { status: 423, headers: { "Cache-Control": "no-store" } }
  );
}
