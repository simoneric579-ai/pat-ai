export type OrderLifecycleState =
  | "PENDING_GATE" | "VETOED" | "DRY_RUN" | "ARMED_VALIDATED" | "SUBMITTED"
  | "FILLED" | "PROTECTED" | "REJECTED" | "FAILED_UNPROTECTED" | "CLOSED";

export interface OwnerActivationRecord {
  armed: boolean;
  armedByOwnerAt: number;
  expiresAt: number;
  maxOrdersPerWindow: number;
  ordersPlacedInWindow: number;
  allowedSymbols?: string[];
  nonce: string;
}
export interface OrderLifecycleRecord {
  lifecycleId: string;
  idempotencyKey: string;
  clientId: string;
  symbol: string;
  side: "BUY" | "SELL";
  requestedVolume: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  state: OrderLifecycleState;
  mt5OrderId?: string;
  mt5PositionId?: string;
  fillPrice?: number;
  slVerified?: boolean;
  tpVerified?: boolean;
  lastError?: string;
  updatedAt: string;
}
