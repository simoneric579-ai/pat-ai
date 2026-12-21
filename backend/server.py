import hmac
import logging
import os
from pathlib import Path
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from psycopg_pool import AsyncConnectionPool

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
        # Apply every numbered migration in deterministic order. Applying only
        # 001 leaves the account policy and trade-intent lifecycle absent.
        migration_dir = Path(__file__).parent / "migrations"
        migration_paths = sorted(migration_dir.glob("[0-9][0-9][0-9]_*.sql"))
        if not migration_paths:
            raise RuntimeError("No numbered database migrations were found.")
        applied = []
        async with pool.connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    for migration_path in migration_paths:
                        await cur.execute(migration_path.read_text(encoding="utf-8"))
                        applied.append(migration_path.name)
        app.state.database_migrated = True
        app.state.applied_migrations = applied
        logger.info("PostgreSQL migrations applied in order: %s", ", ".join(applied))
    else:
        app.state.database_migrated = False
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
        "execution_enabled": False,
        "ledger_migrated": bool(getattr(request.app.state, "database_migrated", False)),
        "execution_lock_reason": "Live execution remains locked until broker-history ingestion, atomic order claims, and post-fill protection reconciliation are implemented and verified.",
    }


@app.post("/api/mt5/execute")
async def execute_mt5(authorization: str | None = Header(default=None)):
    expected_secret = os.getenv("MT5_BRIDGE_SECRET")
    supplied_secret = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not expected_secret or not hmac.compare_digest(supplied_secret, expected_secret):
        raise HTTPException(status_code=401, detail="Unauthorized MT5 bridge request.")

    # This legacy route has no atomic risk-ledger claim, broker-confirmed risk
    # history, or post-fill SL/TP reconciliation. It must never submit orders.
    raise HTTPException(
        status_code=423,
        detail="Live execution is locked. Use the validated Flip Mode execution pipeline after its persistent ledger, risk-history monitor, and broker reconciliation are deployed.",
    )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8000")))
