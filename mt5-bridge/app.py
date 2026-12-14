"""Read-only MetaTrader 5 market-data bridge for Patwin AI.
Run on a Windows VPS/PC where the official MT5 desktop terminal is installed and logged in.
No order_send or trade execution endpoints are exposed.
"""
import os
from datetime import datetime, timezone
from typing import Optional

import MetaTrader5 as mt5
from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.responses import JSONResponse

app = FastAPI(title="Patwin AI MT5 Read-only Bridge", version="1.0.0")
SECRET = os.environ.get("PATWIN_MT5_BRIDGE_SECRET", "")
TIMEFRAMES = {"M1": mt5.TIMEFRAME_M1, "M5": mt5.TIMEFRAME_M5, "M15": mt5.TIMEFRAME_M15,
              "M30": mt5.TIMEFRAME_M30, "H1": mt5.TIMEFRAME_H1, "H4": mt5.TIMEFRAME_H4, "D1": mt5.TIMEFRAME_D1}

def authorize(value: Optional[str]):
    if not SECRET or value != SECRET:
        raise HTTPException(status_code=401, detail="Unauthorized bridge request")

def terminal():
    if not mt5.initialize():
        raise HTTPException(status_code=503, detail=f"MT5 terminal unavailable: {mt5.last_error()}")
    return mt5

def resolve_symbol(t, requested: str) -> str:
    """Resolve common broker suffixes only when the match is unambiguous."""
    requested = requested.strip()
    info = t.symbol_info(requested)
    if info is not None:
        return requested
    available = t.symbols_get()
    names = [item.name for item in available or []]
    matches = [name for name in names if name.upper().startswith(requested.upper())]
    if not matches and requested.upper() == "XAUUSD" and "GOLD" in names:
        matches = ["GOLD"]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        raise HTTPException(status_code=409, detail="Ambiguous broker symbol. Specify the exact Market Watch symbol: " + ", ".join(matches[:8]))
    raise HTTPException(status_code=404, detail=f"Symbol {requested} is unavailable in broker Market Watch")

@app.get("/health")
def health(x_bridge_secret: Optional[str] = Header(default=None)):
    authorize(x_bridge_secret)
    t = terminal()
    info = t.terminal_info()
    account = t.account_info()
    if info is None:
        raise HTTPException(status_code=503, detail="MT5 terminal information unavailable")
    return {"connected": bool(info.connected), "trade_allowed": False, "read_only": True,
            "account_logged_in": account is not None, "terminal_build": info.build,
            "checked_at": datetime.now(timezone.utc).isoformat()}

@app.get("/market-data")
def market_data(symbol: str = Query(..., min_length=3, max_length=24), x_bridge_secret: Optional[str] = Header(default=None)):
    authorize(x_bridge_secret)
    t = terminal()
    symbol = resolve_symbol(t, symbol)
    if not t.symbol_select(symbol, True):
        raise HTTPException(status_code=404, detail=f"Symbol {symbol} is unavailable in broker Market Watch")
    tick = t.symbol_info_tick(symbol)
    if tick is None or tick.bid <= 0 or tick.ask < tick.bid:
        raise HTTPException(status_code=503, detail="No valid broker bid/ask tick")
    stamp = datetime.fromtimestamp(tick.time, timezone.utc).isoformat()
    age = max(0, (datetime.now(timezone.utc) - datetime.fromtimestamp(tick.time, timezone.utc)).total_seconds())
    return {"symbol": symbol, "bid": tick.bid, "ask": tick.ask, "price": (tick.bid + tick.ask) / 2,
            "spread": tick.ask - tick.bid, "timestamp": stamp, "quote_age_seconds": age,
            "stale": age > 120, "source": "MT5 broker terminal", "read_only": True}

@app.get("/market-candles")
def market_candles(symbol: str = Query(..., min_length=3, max_length=24), timeframe: str = "M15",
                   count: int = Query(default=200, ge=20, le=500), x_bridge_secret: Optional[str] = Header(default=None)):
    authorize(x_bridge_secret)
    if timeframe not in TIMEFRAMES:
        raise HTTPException(status_code=400, detail="Unsupported timeframe")
    t = terminal()
    symbol = resolve_symbol(t, symbol)
    if not t.symbol_select(symbol, True):
        raise HTTPException(status_code=404, detail=f"Symbol {symbol} is unavailable in broker Market Watch")
    rates = t.copy_rates_from_pos(symbol, TIMEFRAMES[timeframe], 0, count)
    if rates is None or len(rates) < 20:
        raise HTTPException(status_code=503, detail=f"Insufficient broker candles: {t.last_error()}")
    values = []
    for row in rates:
        values.append({"datetime": datetime.fromtimestamp(int(row["time"]), timezone.utc).isoformat(),
                       "open": float(row["open"]), "high": float(row["high"]), "low": float(row["low"]),
                       "close": float(row["close"]), "volume": int(row["tick_volume"])})
    values.sort(key=lambda x: x["datetime"])
    return {"symbol": symbol, "timeframe": timeframe, "values": values,
            "source": "MT5 broker terminal", "feed_status": "live", "read_only": True,
            "as_of": values[-1]["datetime"]}
