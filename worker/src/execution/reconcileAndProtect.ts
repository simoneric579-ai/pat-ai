/**
 * Post-fill reconciliation and protection enforcement.
 *
 * The broker adapter passed here must be the server-owned MetaApi adapter.
 * Never expose this function or its broker methods to the Android client.
 */

export interface ReconcileBroker {
  getPositionById(accountId: string, positionId: string): Promise<any | null>;
  getDealsByOrder(accountId: string, orderId: string): Promise<any[]>;
  modifyPosition(accountId: string, positionId: string, stopLoss: number, takeProfit: number): Promise<unknown>;
  closePosition(accountId: string, positionId: string): Promise<unknown>;
}

export type ReconcileStatus =
  | "PROTECTED"
  | "RECONCILED_CLOSED_ON_FILL"
  | "EMERGENCY_CLOSED"
  | "UNPROTECTED_CRITICAL"
  | "UNKNOWN";

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function reconcileAndProtect(params: {
  broker: ReconcileBroker;
  accountId: string;
  positionId: string;
  orderId: string;
  intendedSl: number;
  intendedTp: number;
  point: number;
  tolerancePoints: number;
  modifyRetries: number;
  onHalt: (reason: string) => Promise<void>;
  onAlert: (msg: string) => Promise<void>;
}): Promise<{
  status: ReconcileStatus;
  positionId?: string;
  fillPrice?: number | null;
  filledVolume?: number | null;
  verifiedSl?: number;
  verifiedTp?: number;
  reason?: string;
}> {
  const {
    broker, accountId, positionId, orderId, intendedSl, intendedTp,
    point, tolerancePoints, modifyRetries, onHalt, onAlert,
  } = params;

  const idsValid = [accountId, positionId, orderId].every(
    v => typeof v === "string" && v.trim().length > 0 && v.length <= 256,
  );
  if (!idsValid || ![intendedSl, intendedTp, point, tolerancePoints].every(Number.isFinite) ||
      intendedSl <= 0 || intendedTp <= 0 || point <= 0 || tolerancePoints < 0 ||
      !Number.isInteger(modifyRetries) || modifyRetries < 0 || modifyRetries > 5) {
    await onHalt("Invalid reconciliation parameters; execution halted.");
    await onAlert("CRITICAL: Invalid post-fill reconciliation parameters.");
    return { status: "UNKNOWN", reason: "INVALID_RECONCILIATION_PARAMETERS" };
  }

  const tolerance = tolerancePoints * point;
  const checkPosition = async () => {
    const pos = await broker.getPositionById(accountId, positionId);
    if (!pos) return null;
    const sl = Number(pos.stopLoss);
    const tp = Number(pos.takeProfit);
    const protectedPosition =
      Number.isFinite(sl) && sl > 0 && Math.abs(sl - intendedSl) <= tolerance &&
      Number.isFinite(tp) && tp > 0 && Math.abs(tp - intendedTp) <= tolerance;
    return { pos, protected: protectedPosition };
  };

  let snapshot: Awaited<ReturnType<typeof checkPosition>> = null;
  try {
    // Bounded propagation polling.
    for (let attempt = 0; attempt < 3 && !snapshot; attempt++) {
      snapshot = await checkPosition();
      if (!snapshot && attempt < 2) await sleep(400);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await onHalt(`Broker position reconciliation failed for ${positionId}: ${detail}`);
    await onAlert(`CRITICAL: Cannot verify broker position ${positionId}; execution halted.`);
    return { status: "UNKNOWN", reason: "POSITION_LOOKUP_FAILED" };
  }

  // No live position: use order-linked deals, not a generic account history result.
  if (!snapshot) {
    try {
      const deals = await broker.getDealsByOrder(accountId, orderId);
      if (Array.isArray(deals) && deals.length > 0) {
        const fill = deals.find(d =>
          Number.isFinite(Number(d.price)) && Number(d.price) > 0 &&
          Number.isFinite(Number(d.volume)) && Number(d.volume) > 0,
        );
        if (fill) {
          return {
            status: "RECONCILED_CLOSED_ON_FILL",
            fillPrice: Number(fill.price),
            filledVolume: Number(fill.volume),
          };
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await onHalt(`Deal-history reconciliation failed for order ${orderId}: ${detail}`);
      await onAlert(`CRITICAL: Cannot reconcile order ${orderId} from broker deals.`);
      return { status: "UNKNOWN", reason: "DEAL_HISTORY_LOOKUP_FAILED" };
    }
    await onHalt(`Order ${orderId} / position ${positionId} absent from live positions and linked deals.`);
    await onAlert(`CRITICAL: Fill state for order ${orderId} is unknown; execution halted.`);
    return { status: "UNKNOWN", reason: "ORDER_NOT_RECONCILED" };
  }

  // Repair protection with a strict bounded retry count.
  for (let attempt = 0; snapshot !== null && !snapshot.protected && attempt < modifyRetries; attempt++) {
    try {
      await broker.modifyPosition(accountId, positionId, intendedSl, intendedTp);
      await sleep(300);
      snapshot = await checkPosition();
      if (!snapshot) break; // position may have closed; verify below
    } catch {
      // Continue only within the configured retry bound, then emergency-close.
    }
  }

  if (snapshot?.protected) {
    return {
      status: "PROTECTED",
      positionId,
      fillPrice: Number(snapshot.pos.openPrice),
      filledVolume: Number(snapshot.pos.volume),
      verifiedSl: Number(snapshot.pos.stopLoss),
      verifiedTp: Number(snapshot.pos.takeProfit),
    };
  }

  // If the position disappeared during repair, verify linked deal history before
  // declaring it closed. If still present/unprotected, attempt emergency close.
  if (!snapshot) {
    try {
      const deals = await broker.getDealsByOrder(accountId, orderId);
      const fill = Array.isArray(deals) ? deals.find(d =>
        Number.isFinite(Number(d.price)) && Number(d.price) > 0 &&
        Number.isFinite(Number(d.volume)) && Number(d.volume) > 0,
      ) : undefined;
      if (fill) return {
        status: "RECONCILED_CLOSED_ON_FILL",
        fillPrice: Number(fill.price),
        filledVolume: Number(fill.volume),
      };
    } catch {
      // Continue to persistent halt below.
    }
    await onHalt(`Position ${positionId} disappeared during protection repair; verify broker history.`);
    await onAlert(`CRITICAL: Position ${positionId} disappeared during SL/TP repair; execution halted.`);
    return { status: "UNKNOWN", reason: "POSITION_DISAPPEARED_DURING_REPAIR" };
  }

  try {
    await broker.closePosition(accountId, positionId);
    // Do not treat a successful close API response as proof of closure.
    let stillOpen: any | null = snapshot.pos;
    for (let attempt = 0; attempt < 4; attempt++) {
      await sleep(400);
      stillOpen = await broker.getPositionById(accountId, positionId);
      if (!stillOpen) break;
    }

    if (stillOpen) {
      await onHalt(`CRITICAL: Unprotected position ${positionId} remains open after emergency close.`);
      await onAlert(`P0: Position ${positionId} remains UNPROTECTED after close request. Manual broker intervention required.`);
      return { status: "UNPROTECTED_CRITICAL", positionId, reason: "CLOSE_NOT_CONFIRMED" };
    }

    await onHalt(`Emergency close verified for unprotected position ${positionId}; execution halted.`);
    await onAlert(`EMERGENCY: Unprotected position ${positionId} closed and verified flat. Execution halted.`);
    return {
      status: "EMERGENCY_CLOSED",
      positionId,
      fillPrice: Number(snapshot.pos.openPrice) || null,
      filledVolume: Number(snapshot.pos.volume) || null,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await onHalt(`CRITICAL: Emergency close/verification failed for ${positionId}: ${detail}`);
    await onAlert(`P0: Emergency close for ${positionId} could not be verified. Manual broker intervention required.`);
    return { status: "UNPROTECTED_CRITICAL", positionId, reason: "EMERGENCY_CLOSE_FAILED" };
  }
}
