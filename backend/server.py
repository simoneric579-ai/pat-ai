import json
import os
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from google import genai
from google.genai import types

app = FastAPI(title="Patwin AI Backend", version="1.0.0")

allowed_origins = [
    origin.strip()
    for origin in os.environ.get("ALLOWED_ORIGINS", "*").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)

class ChartTradeSetup(BaseModel):
    pair: str
    timeframe: str
    bias: str = Field(description="Bullish, Bearish, or Range")
    confidence: int = Field(ge=0, le=100)
    entry_zone: str
    stop_loss: str
    tp1: str
    tp2: str
    risk_reward: str
    invalidation: str
    key_zones: list[str]
    summary: str

class MT5OrderRequest(BaseModel):
    symbol: str
    side: str
    lots: float = Field(gt=0, le=50)
    stop_loss: Optional[float] = None
    take_profit: Optional[float] = None
    max_daily_dd_pct: float = Field(default=5.0, gt=0, le=100)
    current_daily_dd_pct: float = Field(default=0.0, ge=0, le=100)

@app.get("/health")
async def health():
    return {
        "service": "Patwin AI Backend",
        "status": "online",
        "chart_analysis": bool(os.environ.get("GEMINI_API_KEY")),
        "mt5_execution": False,
        "note": "MT5 endpoint is a validation/queue placeholder; no live order is placed."
    }

@app.post("/api/analyze-chart", response_model=ChartTradeSetup)
async def analyze_chart(
    file: UploadFile = File(...),
    pair: str = Form("XAUUSD"),
    timeframe: str = Form("H1"),
):
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="GEMINI_API_KEY is not configured")
    if file.content_type not in {"image/png", "image/jpeg", "image/webp"}:
        raise HTTPException(status_code=415, detail="Upload a PNG, JPEG, or WEBP chart image")
    image_bytes = await file.read()
    if not image_bytes:
        raise HTTPException(status_code=400, detail="Empty chart image")
    if len(image_bytes) > 12 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Chart image exceeds 12 MB")

    prompt = (
        f"You are Patwin AI Market Brain. Analyze this {pair} {timeframe} trading chart "
        "using Smart Money Concepts: market structure, order blocks, liquidity sweeps, "
        "and fair value gaps. Distinguish visible evidence from uncertainty. Do not invent "
        "exact prices that cannot be read from the image. If the chart is unclear, say so "
        "and use a Range/WAIT bias. Return a disciplined educational trade plan matching "
        "the requested JSON schema. This is analysis, not a guaranteed prediction."
    )
    try:
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=os.environ.get("GEMINI_MODEL", "gemini-2.5-flash"),
            contents=[
                types.Part.from_bytes(
                    data=image_bytes,
                    mime_type=file.content_type or "image/png",
                ),
                prompt,
            ],
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=ChartTradeSetup,
                temperature=0.2,
            ),
        )
        if not response.text:
            raise ValueError("Gemini returned an empty response")
        return ChartTradeSetup.model_validate(json.loads(response.text))
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Chart analysis failed: {str(exc)[:300]}")

@app.post("/api/execute-mt5")
async def execute_mt5(order: MT5OrderRequest):
    if order.side.upper() not in {"BUY", "SELL"}:
        raise HTTPException(status_code=422, detail="side must be BUY or SELL")
    if order.current_daily_dd_pct >= order.max_daily_dd_pct:
        raise HTTPException(
            status_code=403,
            detail="PropPass guardrail blocked trade: daily drawdown limit reached",
        )

    metaapi_token = os.environ.get("METAAPI_TOKEN")
    account_id = os.environ.get("METAAPI_ACCOUNT_ID")
    # Deliberately does NOT place a live order. The MetaApi SDK/REST order call,
    # account-state verification, authentication and idempotency are not supplied yet.
    return {
        "status": "queued",
        "bridge_configured": bool(metaapi_token and account_id),
        "execution_enabled": False,
        "order": order.model_dump(),
        "message": "Request passed basic server-side validation but was NOT sent to MT5. Live execution is not implemented.",
    }
