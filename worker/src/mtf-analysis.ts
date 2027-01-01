import { detectAnyLaserZones, type AnyLaserCandle, type AnyLaserZone } from "./anylaser-engine";
import { analyzeAMDState, computeAnyLaserVolumeProfile, detectLiquidityTraps } from "./anylaser-intelligence";

export type HtfBias = "bullish" | "bearish" | "range_or_transition" | "unknown";

export interface HtfM15AnalysisInput {
  symbol: string;
  currentPrice: number;
  m15Candles: AnyLaserCandle[];
  h4Bias: HtfBias;
  minZoneScore?: number;
}

export interface HtfM15Analysis {
  symbol: string;
  timeframe: "H4->M15";
  currentPrice: number;
  htfBias: HtfBias;
  htfGate: { allowed: boolean; reason: string };
  m15Snapshot: { status: "evaluated"; zonesDetected: number; qualifyingZones: AnyLaserZone[] };
  amd: ReturnType<typeof analyzeAMDState>;
  liquidity_traps: ReturnType<typeof detectLiquidityTraps>;
  volume_profile: ReturnType<typeof computeAnyLaserVolumeProfile>;
  analysis: {
    signal: "BUY" | "SELL" | "WAIT";
    confidence: number;
    selected_zone_id: string | null;
    entry: number | null;
    stop_loss: number | null;
    take_profit: number | null;
    risk_reward: string;
    htf_verdict: string;
    valid_reasons: string[];
    veto_reasons: string[];
    precheck_vetoed: boolean;
    voice_script: string;
  };
  execution: { enabled: false; submitted: false; reason: string };
}

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Read-only H4 -> M15 decision layer.
 * Standard Anylaser supply/demand is the primary setup source. H4 is a
 * directional filter; BOS/FVG/sweep/discount are supporting evidence only.
 * This module never submits or authorizes an order.
 */
export function analyzeH4M15(input: HtfM15AnalysisInput): HtfM15Analysis {
  const minScore = Number.isFinite(input.minZoneScore) ? Number(input.minZoneScore) : 75;
  const price = Number(input.currentPrice);
  const detected = detectZones(input.m15Candles);
  // These modules enrich the standard S&D read; none is a mandatory zone or trade gate.
  const amd = analyzeAMDState(input.m15Candles);
  const liquidity_traps = detectLiquidityTraps(input.m15Candles);
  const volume_profile = computeAnyLaserVolumeProfile(input.m15Candles);
  const qualifying = detected.filter(z => !z.invalidated && z.score >= minScore);
  const aligned = qualifying.filter(z =>
    (input.h4Bias === "bullish" && z.type === "DEMAND") ||
    (input.h4Bias === "bearish" && z.type === "SUPPLY")
  );
  const htfAllowed = input.h4Bias === "bullish" || input.h4Bias === "bearish";
  const htfReason = !htfAllowed
    ? "H4 structure is ranging or unavailable; wait for a directional H4 bias."
    : "H4 structure provides a directional bias; M15 supply/demand remains the setup source.";
  const selected = htfAllowed
    ? aligned.filter(z => price >= Math.min(z.proximal, z.distal) - (Math.abs(z.proximal-z.distal)*0.25)
      && price <= Math.max(z.proximal, z.distal) + (Math.abs(z.proximal-z.distal)*0.25))
      .sort((a,b) => b.score-a.score)[0] ?? aligned.sort((a,b)=>b.score-a.score)[0]
    : undefined;

  const vetoes: string[] = [];
  if (!htfAllowed) vetoes.push(htfReason);
  if (!qualifying.length) vetoes.push("No M15 standard Supply & Demand zone met the minimum quality score.");
  if (htfAllowed && !aligned.length) vetoes.push("No qualifying M15 zone agrees with the H4 directional bias.");
  if (!finitePositive(price)) vetoes.push("Current market price is invalid.");

  let signal: "BUY" | "SELL" | "WAIT" = "WAIT";
  let entry: number | null = null;
  let stop: number | null = null;
  let target: number | null = null;
  let confidence = 0;
  const reasons: string[] = [];
  if (selected && finitePositive(price)) {
    const demand = selected.type === "DEMAND";
    const low = Math.min(selected.proximal, selected.distal);
    const high = Math.max(selected.proximal, selected.distal);
    const entryCandidate = demand ? high : low;
    const stopCandidate = demand ? low : high;
    const risk = Math.abs(entryCandidate - stopCandidate);
    const targetCandidate = demand ? entryCandidate + risk * 2.5 : entryCandidate - risk * 2.5;
    const nearZone = price >= low - risk * 0.25 && price <= high + risk * 0.25;
    if (!nearZone) {
      vetoes.push("Price is not at or sufficiently near the selected M15 zone; setup remains pending.");
    } else if (risk > 0 && (demand ? stopCandidate < entryCandidate && targetCandidate > entryCandidate : targetCandidate < entryCandidate && entryCandidate < stopCandidate)) {
      signal = demand ? "BUY" : "SELL";
      entry = entryCandidate;
      stop = stopCandidate;
      target = targetCandidate;
      confidence = Math.min(95, Math.max(75, Math.round(selected.score * 0.8 + 15)));
      reasons.push(selected.type + " " + selected.pattern + " zone selected from standard Anylaser.");
      reasons.push(selected.freshness + " zone; " + selected.touches + " recorded retest(s).");
      reasons.push("H4 " + input.h4Bias + " bias agrees with M15 " + selected.type.toLowerCase() + ".");
    }
  }
  const blocked = vetoes.length > 0 || signal === "WAIT";
  if (blocked) {
    signal = "WAIT";
    confidence = 0;
    entry = null;
    stop = null;
    target = null;
  }
  const rr = entry !== null && stop !== null && target !== null
    ? (Math.abs(target-entry)/Math.abs(entry-stop)).toFixed(2)+":1"
    : "—";
  const voice = signal === "WAIT"
    ? "Eric here. I have checked the H4 direction against the M15 supply and demand zones. The conditions are not fully aligned or price is not at a valid zone, so I am waiting. No order has been placed."
    : "Eric here. H4 direction agrees with a qualifying M15 "+(signal==="BUY"?"demand":"supply")+" zone. This is an analysis candidate only; execution remains locked pending the separate account and risk controls.";
  return {
    symbol: input.symbol,
    timeframe: "H4->M15",
    currentPrice: price,
    htfBias: input.h4Bias,
    htfGate: { allowed: htfAllowed, reason: htfReason },
    m15Snapshot: { status: "evaluated", zonesDetected: detected.length, qualifyingZones: qualifying },
    amd,
    liquidity_traps,
    volume_profile,
    analysis: {
      signal, confidence, selected_zone_id: selected?.id ?? null,
      entry, stop_loss: stop, take_profit: target, risk_reward: rr,
      htf_verdict: htfReason, valid_reasons: reasons,
      veto_reasons: vetoes, precheck_vetoed: blocked, voice_script: voice
    },
    execution: { enabled: false, submitted: false, reason: "Live order placement is deliberately locked. This endpoint is analysis-only; it does not call the broker." }
  };
}

function detectZones(candles: AnyLaserCandle[]): AnyLaserZone[] {
  // Local import is avoided; the existing Anylaser implementation is the
  // single source of truth for standard DBR/RBR/RBD/DBD zone detection.
  return detectAnyLaserZones(candles, 60);
}

