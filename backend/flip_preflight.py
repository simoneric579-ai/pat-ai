"""Authenticated, non-ordering Flip Mode broker preflight endpoint."""
import hmac
import json
import os
import re
from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, Field
from risk_engine import evaluate_candidate
from mt5_bridge import get_broker_snapshot

router = APIRouter()

class PreflightPayload(BaseModel):
    signal_id: str = Field(min_length=8, max_length=128)
    symbol: str = Field(min_length=3, max_length=24)
    side: str
    stop_loss: float
    take_profit: float

@router.post("/api/flip-mode/preflight")
async def preflight(payload: PreflightPayload, request: Request, authorization: str | None = Header(default=None)):
    expected = os.getenv("MT5_BRIDGE_SECRET")
    supplied = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not expected or not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="Unauthorized MT5 bridge request.")
    pool = request.app.state.db_pool
    if pool is None:
        raise HTTPException(status_code=503, detail="PostgreSQL risk ledger is not configured.")
    symbol, side = payload.symbol.strip().upper(), payload.side.strip().upper()
    if not re.fullmatch(r"[A-Z0-9._-]{3,24}", symbol) or side not in {"BUY", "SELL"}:
        raise HTTPException(status_code=400, detail="Invalid symbol or side.")
    if not re.fullmatch(r"[A-Za-z0-9._:-]{8,128}", payload.signal_id):
        raise HTTPException(status_code=400, detail="Invalid signal identifier.")
    account_id = os.getenv("METAAPI_ACCOUNT_ID")
    if not account_id:
        raise HTTPException(status_code=503, detail="MetaApi account is not configured.")
    try:
        broker = await get_broker_snapshot(symbol, account_id)
    except Exception:
        raise HTTPException(status_code=503, detail="Could not obtain a complete live MetaApi snapshot.")
    if any(str(p.get("symbol", "")).upper() == symbol for p in broker.get("positions", [])):
        raise HTTPException(status_code=409, detail="An open position already exists for this symbol.")
    async with pool.connection() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    """SELECT daily_drawdown_pct, total_drawdown_pct, consecutive_losses, growth_allocation_cash
                       FROM flip_risk_snapshots WHERE broker_account_id=%s
                       ORDER BY captured_at DESC LIMIT 1""", (account_id,))
                risk = await cur.fetchone()
                if risk is None:
                    raise HTTPException(status_code=503, detail="No persisted broker risk-history baseline exists; preflight is locked.")
                result = evaluate_candidate(
                    {"symbol": symbol, "side": side, "stop_loss": payload.stop_loss, "take_profit": payload.take_profit},
                    broker, daily_drawdown_pct=risk[0], total_drawdown_pct=risk[1], consecutive_losses=int(risk[2]), growth_allocation_cash=risk[3]
                ).to_dict()
                key = f"preflight:{account_id}:{payload.signal_id}"
                await cur.execute(
                    """INSERT INTO flip_execution_attempts
                       (idempotency_key,signal_id,symbol,side,status,broker_payload,reasons)
                       VALUES (%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb)
                       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id""",
                    (key,payload.signal_id,symbol,side,
                     "PREFLIGHT_PASSED" if result["allowed"] else "PREFLIGHT_BLOCKED",
                     json.dumps({"preflight":result,"account":broker["account"]}),json.dumps(result["reasons"]))
                )
                inserted = await cur.fetchone()
                if inserted is None:
                    raise HTTPException(status_code=409, detail="This signal was already processed; duplicate preflight blocked.")
                result.update({"ledger_id":inserted[0],"signal_id":payload.signal_id,"execution_enabled":False,
                               "message":"Preflight only. No order was submitted."})
                return result
