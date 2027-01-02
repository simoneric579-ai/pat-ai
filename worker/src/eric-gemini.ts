import type { HtfM15Analysis } from "./mtf-analysis";
import type { AnyLaserZone } from "./anylaser-engine";

export interface EricGeminiEnv { GEMINI_API_KEY?: string; GEMINI_MODEL?: string; }

const schema = {
  type: "OBJECT",
  required: ["signal", "confidence", "selected_zone_id", "entry", "stop_loss", "take_profit", "risk_reward", "valid_reasons", "invalidation", "voice_script"],
  properties: {
    signal: { type: "STRING", enum: ["BUY", "SELL", "WAIT"] },
    confidence: { type: "NUMBER" },
    selected_zone_id: { type: "STRING" },
    entry: { type: "NUMBER" },
    stop_loss: { type: "NUMBER" },
    take_profit: { type: "NUMBER" },
    risk_reward: { type: "STRING" },
    valid_reasons: { type: "ARRAY", items: { type: "STRING" } },
    invalidation: { type: "STRING" },
    voice_script: { type: "STRING" }
  }
};

function waitResult(base: HtfM15Analysis, reason: string): HtfM15Analysis {
  return {
    ...base,
    analysis: {
      ...base.analysis, signal: "WAIT", confidence: 0, selected_zone_id: null,
      entry: null, stop_loss: null, take_profit: null, risk_reward: "—",
      valid_reasons: [], veto_reasons: [...base.analysis.veto_reasons, reason],
      precheck_vetoed: true,
      voice_script: "Eric here. I cannot approve a trade because the AI decision or its independent safety checks did not pass. I am waiting for verified evidence; no order has been placed."
    },
    execution: { enabled: false, submitted: false, reason: "Analysis only. Gemini cannot authorize or submit broker orders." }
  };
}

/** Gemini replaces the deterministic BUY/SELL decision, while the standard S&D zone detector remains the evidence source. */
export async function applyEricGeminiDecision(
  env: EricGeminiEnv,
  base: HtfM15Analysis,
  newsContext: string
): Promise<HtfM15Analysis> {
  if (!env.GEMINI_API_KEY) return waitResult(base, "Gemini API key is unavailable; no AI decision was generated.");
  const zones = base.m15Snapshot.qualifyingZones.filter(z => !z.invalidated && z.score >= 75);
  if (!zones.length) return waitResult(base, "No valid standard Supply & Demand zone scored at least 75.");
  const model = (env.GEMINI_MODEL || "gemini-2.5-flash").trim();
  const alignedZones = zones.filter(z =>
    (base.htfBias === "bullish" && z.type === "DEMAND") ||
    (base.htfBias === "bearish" && z.type === "SUPPLY")
  );
  const prompt = [
    "You are Eric, Patwin AI's institutional forex and metals desk analyst.",
    "Assess the supplied standard Supply & Demand zones and decide BUY, SELL or WAIT.",
    "Only approve BUY or SELL when a zone scores at least 75, agrees with H4 structure, price is at/near the zone, the zone is not invalidated, and verified news does not create unsafe high-impact event risk.",
    "Entry must be at the proximal zone edge. Stop loss must be beyond the distal edge. Take profit must provide at least 1:2.5 reward-to-risk. Do not invent prices or zone IDs.",
    "Use the supplied Patwin chart_read as the primary narrative for range-high supply, range-low demand, liquidity sweeps, and continuation/reversal stance. Treat its supply/demand ranges as contextual reference areas, not fabricated institutional order blocks. Use qualifying AnyLaser zones only as additional candle-derived location evidence; do not let BOS, FVG, sweep, premium/discount or AMD become mandatory confirmation rules.",
    "If evidence is incomplete, conflicting, too far from the zone, or news is unsafe, return WAIT and zero numeric levels.",
    "Write voice_script as a concise, calm 2–3 sentence Eric male-voice briefing. Confidence is evidence strength, not probability of profit.",
    "Symbol: " + base.symbol + "; timeframe: H4->M15; current price: " + base.currentPrice + "; H4 bias: " + base.htfBias,
    "Patwin chart read: " + JSON.stringify(base.chart_read),
    "Eligible zones: " + JSON.stringify(alignedZones),
    "All detected qualifying zones: " + JSON.stringify(zones),
    "News IQ verified context: " + (newsContext || "Unavailable; event risk is not verified.")
  ].join("\n");
  let raw = "";
  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: "You are Eric AI. Be conservative, price-accurate and evidence-led. Never claim a trade was executed." }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.15, responseMimeType: "application/json", responseSchema: schema }
      }),
      signal: AbortSignal.timeout(25000)
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) return waitResult(base, "Gemini decision service failed (" + response.status + ").");
    raw = data.candidates?.[0]?.content?.parts?.map((p: any) => p.text || "").join("").trim() || "";
  } catch (error) {
    return waitResult(base, "Gemini decision unavailable: " + (error instanceof Error ? error.message : "request failed"));
  }
  let decision: any;
  try { decision = JSON.parse(raw); } catch { return waitResult(base, "Gemini returned invalid structured decision data."); }
  const signal = String(decision.signal || "WAIT").toUpperCase();
  const zone = alignedZones.find(z => z.id === String(decision.selected_zone_id || ""));
  const confidence = Math.max(0, Math.min(100, Number(decision.confidence) || 0));
  const entry = Number(decision.entry), stop = Number(decision.stop_loss), target = Number(decision.take_profit);
  const validNumbers = [entry, stop, target].every(Number.isFinite) && entry > 0 && stop > 0 && target > 0;
  const rr = validNumbers && Math.abs(entry - stop) > 0 ? Math.abs(target - entry) / Math.abs(entry - stop) : 0;
  const low = zone ? Math.min(zone.proximal, zone.distal) : 0;
  const high = zone ? Math.max(zone.proximal, zone.distal) : 0;
  const width = high - low;
  const nearZone = !!zone && base.currentPrice >= low - width * 0.25 && base.currentPrice <= high + width * 0.25;
  const demand = zone?.type === "DEMAND";
  const geometry = !!zone && validNumbers && (
    demand ? stop < low && entry >= low && entry <= high && target > entry :
    stop > high && entry >= low && entry <= high && target < entry
  );
  const correctSide = (signal === "BUY" && demand && base.htfBias === "bullish") ||
    (signal === "SELL" && zone?.type === "SUPPLY" && base.htfBias === "bearish");
  const vetoedNews = /\b(high|extreme)\b.{0,50}\b(impact|risk|volatility)\b/i.test(newsContext) &&
    /\b(within|in)\s*(?:the\s*)?(?:next\s*)?(?:15|30|60)\s*minutes\b/i.test(newsContext);
  if (signal !== "WAIT" && zone && correctSide && confidence >= 75 && nearZone && geometry && rr >= 2.5 && !vetoedNews) {
    return {
      ...base,
      analysis: {
        ...base.analysis, signal: signal as "BUY" | "SELL", confidence,
        selected_zone_id: zone.id, entry, stop_loss: stop, take_profit: target,
        risk_reward: rr.toFixed(2) + ":1",
        valid_reasons: Array.isArray(decision.valid_reasons) ? decision.valid_reasons.filter((x: any) => typeof x === "string").slice(0, 10) : [],
        veto_reasons: [], precheck_vetoed: false,
        voice_script: String(decision.voice_script || "").slice(0, 700) || "Eric here. A qualifying supply and demand zone aligns with H4 structure and the risk geometry clears 2.5R. This is analysis only; live execution remains locked."
      },
      execution: { enabled: false, submitted: false, reason: "Gemini analysis only. Independent owner, broker and risk controls remain in force." }
    };
  }
  const reason = signal === "WAIT" ? "Eric AI returned WAIT." :
    !zone ? "Gemini selected a zone that is not an eligible H4-aligned Anylaser zone." :
    !correctSide ? "Gemini direction conflicts with H4 structure or zone type." :
    confidence < 75 ? "Gemini confidence is below 75." :
    !nearZone ? "Live price is not sufficiently close to the selected zone." :
    !geometry ? "Entry/stop/target geometry is invalid or stop is not beyond the distal zone edge." :
    rr < 2.5 ? "Reward-to-risk is below 1:2.5." :
    "High-impact news risk vetoed the setup.";
  return waitResult(base, reason);
}
