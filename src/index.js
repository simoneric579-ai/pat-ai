const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders }
  });
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const chartSchema = {
  type: "OBJECT",
  properties: {
    pair: { type: "STRING" },
    timeframe: { type: "STRING" },
    bias: { type: "STRING", enum: ["Bullish", "Bearish", "Range"] },
    confidence: { type: "INTEGER" },
    entry_zone: { type: "STRING" },
    stop_loss: { type: "STRING" },
    tp1: { type: "STRING" },
    tp2: { type: "STRING" },
    risk_reward: { type: "STRING" },
    invalidation: { type: "STRING" },
    key_zones: { type: "ARRAY", items: { type: "STRING" } },
    summary: { type: "STRING" }
  },
  required: [
    "pair", "timeframe", "bias", "confidence", "entry_zone",
    "stop_loss", "tp1", "tp2", "risk_reward", "invalidation",
    "key_zones", "summary"
  ],
  propertyOrdering: [
    "pair", "timeframe", "bias", "confidence", "entry_zone",
    "stop_loss", "tp1", "tp2", "risk_reward", "invalidation",
    "key_zones", "summary"
  ]
};

async function analyzeChart(request, env) {
  if (!env.GEMINI_API_KEY) {
    return json({ error: "Gemini is not configured. Add GEMINI_API_KEY as a Cloudflare Worker secret." }, 503);
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart/form-data with a chart image." }, 400);
  }

  const file = form.get("file");
  const pair = String(form.get("pair") || "XAUUSD").slice(0, 24);
  const timeframe = String(form.get("timeframe") || "H1").slice(0, 12);

  if (!file || typeof file.arrayBuffer !== "function") {
    return json({ error: "Chart image file is required." }, 400);
  }
  if (!String(file.type || "").startsWith("image/")) {
    return json({ error: "Upload a PNG, JPEG or WEBP chart image." }, 415);
  }
  if (file.size > 8 * 1024 * 1024) {
    return json({ error: "Chart image must be 8 MB or smaller." }, 413);
  }

  const imageBytes = new Uint8Array(await file.arrayBuffer());
  if (!imageBytes.length) return json({ error: "Empty chart image." }, 400);

  const prompt = [
    "You are Patwin AI Market Brain, a disciplined trading chart analyst.",
    `Analyze this ${pair} ${timeframe} chart screenshot using Smart Money Concepts: market structure, BOS/CHoCH, liquidity sweeps, order blocks and fair value gaps.`,
    "Return only the requested JSON schema. Do not invent exact prices if chart labels are unreadable; write 'Not clear from screenshot' instead.",
    "Confidence is an analysis-strength score from 0 to 100, not a probability of winning.",
    "If no clear trade exists, use bias Range and explain WAIT in the summary.",
    "Use conservative invalidation and realistic targets. This is analysis only, never claim an order was placed."
  ].join(" ");

  const model = env.GEMINI_MODEL || "gemini-2.5-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  let upstream;
  try {
    upstream = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          role: "user",
          parts: [
            { inline_data: { mime_type: file.type, data: bytesToBase64(imageBytes) } },
            { text: prompt }
          ]
        }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: chartSchema,
          temperature: 0.2
        }
      })
    });
  } catch (error) {
    return json({ error: "Could not reach Gemini: " + error.message }, 502);
  }

  const payload = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    return json({
      error: payload.error?.message || "Gemini chart analysis failed.",
      providerStatus: upstream.status
    }, 502);
  }

  const text = payload.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
  if (!text) return json({ error: "Gemini returned no chart analysis." }, 502);

  try {
    const result = JSON.parse(text);
    result.confidence = Math.max(0, Math.min(100, Number(result.confidence) || 0));
    return json(result);
  } catch {
    return json({ error: "Gemini response was not valid structured JSON." }, 502);
  }
}

async function executeMt5Order(request, env) {
  let order;
  try { order = await request.json(); }
  catch { return json({ error: "A JSON order payload is required." }, 400); }

  const symbol = String(order.symbol || "").trim().toUpperCase();
  const side = String(order.side || "").trim().toUpperCase();
  const lots = Number(order.lots ?? order.lot_size);
  const maxDD = Number(order.max_daily_dd_pct ?? 5);
  const currentDD = Number(order.current_daily_dd_pct ?? 0);

  if (!/^[A-Z0-9._-]{3,24}$/.test(symbol) || !["BUY", "SELL"].includes(side) ||
      !Number.isFinite(lots) || lots <= 0 || lots > 50) {
    return json({ error: "Invalid order. Provide a valid symbol, BUY/SELL side and lots between 0 and 50." }, 400);
  }
  if (!Number.isFinite(maxDD) || !Number.isFinite(currentDD) || maxDD <= 0 || currentDD < 0) {
    return json({ error: "Invalid drawdown guardrail values." }, 400);
  }
  if (currentDD >= maxDD) {
    return json({ error: "Daily drawdown guardrail blocked the trade." }, 403);
  }

  // Defense in depth: the public Worker never forwards an order unless the
  // operator has explicitly enabled live execution in the server-side secret.
  // Keep this unset/false while broker history, durable execution and recovery
  // are being verified. A phone-side toggle must never override this gate.
  if (String(env.MT5_LIVE_TRADING_ENABLED || "false").toLowerCase() !== "true") {
    return json({
      status: "locked",
      execution_enabled: false,
      bridge_configured: Boolean(env.MT5_BRIDGE_URL && env.MT5_BRIDGE_SECRET),
      order: { symbol, side, lots },
      message: "Patwin AI live execution is locked. Complete broker synchronization, history reconciliation, persistent risk-ledger verification and explicit owner authorization first. No order was sent."
    }, 423);
  }

  if (!env.MT5_BRIDGE_URL || !env.MT5_BRIDGE_SECRET) {
    return json({
      status: "validated_not_executed",
      bridge_configured: false,
      order: { symbol, side, lots },
      message: "Risk input checks passed. No MT5 order was placed because the authenticated MetaApi bridge is not configured."
    }, 503);
  }

  // The bridge secret is sent server-to-server only. Never expose it to the app.
  try {
    const bridgeUrl = env.MT5_BRIDGE_URL.replace(/\/$/, "") + "/api/mt5/execute";
    const upstream = await fetch(bridgeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + env.MT5_BRIDGE_SECRET
      },
      body: JSON.stringify({
        symbol, side, lot_size: lots,
        stop_loss: order.stop_loss ?? null,
        take_profit: order.take_profit ?? null,
        entry_price: order.entry_price ?? null,
        comment: "PatwinAI"
      })
    });
    const result = await upstream.json().catch(() => ({}));
    return json(result, upstream.status);
  } catch (error) {
    return json({ error: "Could not reach the MT5 bridge.", detail: error.message }, 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (url.pathname === "/health") {
      return json({
        service: "PATWIN AI SMC Market Terminal",
        status: "online",
        chartScreenshotAnalysis: Boolean(env.GEMINI_API_KEY),
        geminiModel: env.GEMINI_MODEL || "gemini-2.5-flash",
        mt5Execution: env.MT5_LIVE_TRADING_ENABLED === "true" ? "server_flag_enabled_backend_lock_still_applies" : "locked",
        liveExecutionEnabled: false,
        liveExecutionLock: "Backend execution remains locked pending verified persistent executor and broker reconciliation."
      });
    }

    if (url.pathname === "/api/analyze-chart" && request.method === "POST") {
      return analyzeChart(request, env);
    }

    if (url.pathname === "/api/execute-mt5" && request.method === "POST") {
      return executeMt5Order(request, env);
    }

    return env.ASSETS.fetch(request);
  }
};
