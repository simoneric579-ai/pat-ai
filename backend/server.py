import hmac
import logging
import os
import re
from contextlib import asynccontextmanager
from decimal import Decimal, InvalidOperation
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from psycopg_pool import AsyncConnectionPool

from mt5_bridge import place_mt5_market_order
from flip_preflight import router as flip_preflight_router

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("patwin-mt5")


@asynccontextmanager
async def lifespan(app: FastAPI):
    database_url = os.getenv("DATABASE_URL")
    app.state.db_pool = None
    if database_url:
        pool = AsyncConnectionPool(
            conninfo=database_url,
            min_size=1,
            max_size=int(os.getenv("DB_POOL_MAX_SIZE", "5")),
            open=False,
        )
        await pool.open()
        app.state.db_pool = pool
        logger.info("PostgreSQL connection pool opened")
    try:
        yield
    finally:
        if app.state.db_pool is not None:
            await app.state.db_pool.close()
            logger.info("PostgreSQL connection pool closed")


app = FastAPI(
    title="Patwin AI MetaApi MT5 Bridge",
    version="1.1.0",
    lifespan=lifespan,
)

app.include_router(flip_preflight_router)

allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "ALLOWED_ORIGINS",
        "https://localhost,http://localhost,capacitor://localhost",
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


class OrderPayload(BaseModel):
    symbol: str = Field(min_length=3, max_length=24)
    side: str
    lot_size: Decimal
    stop_loss: Optional[Decimal] = None
    take_profit: Optional[Decimal] = None
    entry_price: Optional[Decimal] = None
    comment: str = "PatwinAI"


@app.get("/health")
async def health_check(request: Request):
    pool: Optional[AsyncConnectionPool] = request.app.state.db_pool
    if pool is None:
        raise HTTPException(status_code=503, detail="DATABASE_URL is not configured.")
    try:
        async with pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute("SELECT 1")
                await cur.fetchone()
    except Exception:
        logger.exception("Database health check failed")
        raise HTTPException(status_code=503, detail="Database connection is unavailable.")
    return {
        "status": "ok",
        "database": "connected",
        "metaapi_configured": bool(os.getenv("METAAPI_TOKEN") and os.getenv("METAAPI_ACCOUNT_ID")),
        "execution_enabled": os.getenv("MT5_LIVE_TRADING_ENABLED", "false").lower() == "true",
    }


@app.post("/api/mt5/execute")
async def execute_mt5(payload: OrderPayload, authorization: str | None = Header(default=None)):
    expected_secret = os.getenv("MT5_BRIDGE_SECRET")
    supplied_secret = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not expected_secret or not hmac.compare_digest(supplied_secret, expected_secret):
        raise HTTPException(status_code=401, detail="Unauthorized MT5 bridge request.")

    # Safety lock: real orders are disabled until the database-backed risk controls are implemented and tested.
    if os.getenv("MT5_LIVE_TRADING_ENABLED", "false").lower() != "true":
        raise HTTPException(status_code=403, detail="MT5 execution is disabled. Enable only after database-backed risk controls and demo testing are complete.")

    symbol = payload.symbol.strip().upper()
    if not re.fullmatch(r"[A-Z0-9._-]{3,24}", symbol):
        raise HTTPException(status_code=400, detail="Invalid trading symbol.")
    side = payload.side.strip().upper()
    if side not in {"BUY", "SELL"}:
        raise HTTPException(status_code=400, detail="Side must be BUY or SELL.")
    try:
        lot_size = Decimal(payload.lot_size)
        max_lots = Decimal(os.getenv("MT5_MAX_LOT_SIZE", "0.01"))
    except InvalidOperation:
        raise HTTPException(status_code=400, detail="Invalid lot size.")
    if not lot_size.is_finite() or lot_size <= 0 or lot_size > max_lots:
        raise HTTPException(status_code=403, detail=f"Lot size must be greater than zero and no more than {max_lots}.")
    if payload.stop_loss is None or not payload.stop_loss.is_finite() or payload.stop_loss <= 0:
        raise HTTPException(status_code=400, detail="A valid stop-loss is required for execution.")
    if payload.take_profit is not None and (not payload.take_profit.is_finite() or payload.take_profit <= 0):
        raise HTTPException(status_code=400, detail="Take-profit must be a positive price.")

    try:
        broker_result = await place_mt5_market_order(
            symbol=symbol,
            side=side,
            lot_size=lot_size,
            stop_loss=payload.stop_loss,
            take_profit=payload.take_profit,
            comment="PatwinAI",
        )
        broker_ticket = str(
            broker_result.get("orderId") or broker_result.get("positionId") or ""
        ) or None
        fill_price = broker_result.get("openPrice") or (
            str(payload.entry_price) if payload.entry_price is not None else None
        )
        logger.info("MetaApi accepted %s %s order; ticket=%s", side, symbol, broker_ticket)
        return {
            "status": "open",
            "broker_ticket": broker_ticket,
            "entry_price": fill_price,
            "message": "MetaApi returned an accepted MT5 order response.",
            "trade_logging": "not_configured",
        }
    except Exception:
        logger.exception("MetaApi order execution failed")
        raise HTTPException(status_code=502, detail="MT5 execution failed. Check backend logs.")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8000")))
