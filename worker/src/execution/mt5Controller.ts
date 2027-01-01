import type { OrderLifecycleRecord, OwnerActivationRecord, OrderLifecycleState } from "../order-lifecycle";

export interface ReserveOrderRequest {
  idempotencyKey: string;
  symbol: string;
  side: "BUY" | "SELL";
  requestedVolume: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  clientId: string;
  activationNonce: string;
}
export interface ReserveOrderResponse {
  allowed: boolean;
  reason?: string;
  duplicate?: boolean;
  record?: OrderLifecycleRecord;
  remainingOrders?: number;
}
interface StoredOrder extends OrderLifecycleRecord { slotReleased?: boolean }
const ARM_KEY = "owner_arm";
const ORDER_PREFIX = "order:";
const ORDER_TTL_SECONDS = 7 * 24 * 60 * 60;
const transitions: Record<OrderLifecycleState, OrderLifecycleState[]> = {
  PENDING_GATE: ["VETOED", "DRY_RUN", "ARMED_VALIDATED"],
  VETOED: [], DRY_RUN: [],
  ARMED_VALIDATED: ["SUBMITTED", "REJECTED", "FAILED_UNPROTECTED"],
  SUBMITTED: ["FILLED", "REJECTED", "FAILED_UNPROTECTED"],
  FILLED: ["PROTECTED", "FAILED_UNPROTECTED", "CLOSED"],
  PROTECTED: ["CLOSED", "FAILED_UNPROTECTED"],
  REJECTED: [], FAILED_UNPROTECTED: ["PROTECTED", "CLOSED"], CLOSED: [],
};

export class MT5ControllerDO implements DurableObject {
  private state: DurableObjectState;
  constructor(state: DurableObjectState) { this.state = state; }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/status") {
      const arm = await this.getActiveArm();
      return Response.json({ armed: Boolean(arm), ownerArm: arm });
    }
    if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
    let body: any;
    try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON body" }, { status: 400 }); }
    if (url.pathname === "/arm") {
      const requestedTtl = Number(body.ttlSeconds ?? 1800);
      const requestedLimit = Number(body.maxOrdersPerWindow ?? 3);
      const ttlSeconds = Math.min(Math.max(Number.isFinite(requestedTtl) ? requestedTtl : 1800, 60), 3600);
      const maxOrdersPerWindow = Math.min(Math.max(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 3, 1), 5);
      const allowedSymbols = Array.isArray(body.allowedSymbols)
        ? [...new Set((body.allowedSymbols as unknown[]).filter((value): value is string => typeof value === "string").map((value) => value.trim().toUpperCase()).filter((value) => Boolean(value)))]
        : undefined;
      if (allowedSymbols && allowedSymbols.some((s: string) => !/^[A-Z0-9._-]{3,20}$/.test(s))) {
        return Response.json({ error: "Invalid symbol in allowlist" }, { status: 400 });
      }
      const now = Date.now();
      const record: OwnerActivationRecord = {
        armed: true, armedByOwnerAt: now, expiresAt: now + ttlSeconds * 1000,
        maxOrdersPerWindow, ordersPlacedInWindow: 0, allowedSymbols, nonce: crypto.randomUUID(),
      };
      await this.state.storage.put(ARM_KEY, record);
      return Response.json({ ok: true, ownerArm: record });
    }
    if (url.pathname === "/disarm") {
      await this.state.storage.delete(ARM_KEY);
      return Response.json({ ok: true, armed: false });
    }
    if (url.pathname === "/reserve") return this.reserve(body as ReserveOrderRequest);
    if (url.pathname === "/update-order") return this.updateOrder(body);
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  private async reserve(req: ReserveOrderRequest): Promise<Response> {
    if (!req || typeof req !== "object" ||
      typeof req.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(req.idempotencyKey) ||
      typeof req.clientId !== "string" || !req.clientId.trim() || req.clientId.length > 128 ||
      typeof req.activationNonce !== "string" || req.activationNonce.length < 16 ||
      typeof req.symbol !== "string" || !/^[A-Za-z0-9._-]{3,20}$/.test(req.symbol) ||
      !["BUY", "SELL"].includes(req.side) ||
      ![req.requestedVolume, req.entry, req.stopLoss, req.takeProfit].every((n) => Number.isFinite(n) && n > 0) ||
      (req.side === "BUY" ? !(req.stopLoss < req.entry && req.takeProfit > req.entry) : !(req.stopLoss > req.entry && req.takeProfit < req.entry))) {
      return Response.json({ allowed: false, reason: "Invalid order request or stop/target geometry." }, { status: 400 });
    }
    const orderKey = ORDER_PREFIX + req.idempotencyKey;
    const result = await this.state.storage.transaction(async (txn) => {
      const existing = await txn.get<StoredOrder>(orderKey);
      if (existing) return { response: { allowed: false, duplicate: true, reason: "Idempotency key already reserved.", record: existing } as ReserveOrderResponse, status: 409 };
      const arm = await txn.get<OwnerActivationRecord>(ARM_KEY);
      if (!arm || !arm.armed || Date.now() >= arm.expiresAt) {
        if (arm) await txn.delete(ARM_KEY);
        return { response: { allowed: false, reason: "Owner activation required or lease expired." } as ReserveOrderResponse, status: 428 };
      }
      if (req.activationNonce !== arm.nonce) return { response: { allowed: false, reason: "Activation lease nonce is invalid or stale." } as ReserveOrderResponse, status: 403 };
      const symbol = req.symbol.toUpperCase();
      if (arm.allowedSymbols?.length && !arm.allowedSymbols.includes(symbol)) {
        return { response: { allowed: false, reason: `Symbol ${symbol} is not in the owner allowlist.` } as ReserveOrderResponse, status: 403 };
      }
      if (arm.ordersPlacedInWindow >= arm.maxOrdersPerWindow) {
        return { response: { allowed: false, reason: "Owner activation order limit reached.", remainingOrders: 0 } as ReserveOrderResponse, status: 429 };
      }
      arm.ordersPlacedInWindow += 1;
      const record: StoredOrder = {
        lifecycleId: crypto.randomUUID(), idempotencyKey: req.idempotencyKey, clientId: req.clientId,
        symbol, side: req.side, requestedVolume: req.requestedVolume, entry: req.entry,
        stopLoss: req.stopLoss, takeProfit: req.takeProfit, state: "ARMED_VALIDATED",
        updatedAt: new Date().toISOString(), slotReleased: false,
      };
      await txn.put(ARM_KEY, arm);
      await txn.put(orderKey, record, { expirationTtl: ORDER_TTL_SECONDS });
      return { response: { allowed: true, record, remainingOrders: arm.maxOrdersPerWindow - arm.ordersPlacedInWindow } as ReserveOrderResponse, status: 200 };
    });
    return Response.json(result.response, { status: result.status });
  }

  private async updateOrder(patch: any): Promise<Response> {
    if (!patch || typeof patch.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(patch.idempotencyKey)) {
      return Response.json({ error: "Valid idempotencyKey required" }, { status: 400 });
    }
    const key = ORDER_PREFIX + patch.idempotencyKey;
    const result = await this.state.storage.transaction(async (txn) => {
      const existing = await txn.get<StoredOrder>(key);
      if (!existing) return { error: "Order record not found", status: 404 };
      const nextState = patch.state as OrderLifecycleState | undefined;
      if (nextState && (!Object.hasOwn(transitions, nextState) || !transitions[existing.state].includes(nextState))) {
        return { error: `Invalid lifecycle transition: ${existing.state} -> ${String(nextState)}`, status: 409 };
      }
      const updated: StoredOrder = { ...existing };
      if (nextState) updated.state = nextState;
      for (const field of ["mt5OrderId", "mt5PositionId", "fillPrice", "slVerified", "tpVerified", "lastError"] as const) {
        if (patch[field] !== undefined) (updated as any)[field] = patch[field];
      }
      if (patch.fillPrice !== undefined && !(Number.isFinite(patch.fillPrice) && patch.fillPrice > 0)) return { error: "Invalid fillPrice", status: 400 };
      if (patch.slVerified === true && patch.tpVerified === true && updated.state === "FILLED") updated.state = "PROTECTED";
      if (updated.state === "PROTECTED" && (updated.slVerified !== true || updated.tpVerified !== true)) {
        return { error: "PROTECTED requires broker-confirmed stop loss and take profit.", status: 409 };
      }
      if (patch.releaseSlot === true) {
        if (updated.state !== "REJECTED" || existing.mt5OrderId || existing.mt5PositionId || existing.slotReleased) {
          return { error: "Order slot can only be released once after a broker rejection with no broker order or position.", status: 409 };
        }
        const arm = await txn.get<OwnerActivationRecord>(ARM_KEY);
        if (arm && arm.ordersPlacedInWindow > 0) {
          arm.ordersPlacedInWindow -= 1;
          await txn.put(ARM_KEY, arm);
        }
        updated.slotReleased = true;
      }
      updated.updatedAt = new Date().toISOString();
      await txn.put(key, updated, { expirationTtl: ORDER_TTL_SECONDS });
      return { ok: true, record: updated, status: 200 };
    });
    const status = result.status ?? 200;
    return Response.json(result, { status });
  }

  private async getActiveArm(): Promise<OwnerActivationRecord | null> {
    const arm = await this.state.storage.get<OwnerActivationRecord>(ARM_KEY);
    if (!arm || !arm.armed || Date.now() >= arm.expiresAt) {
      if (arm) await this.state.storage.delete(ARM_KEY);
      return null;
    }
    return arm;
  }
}
