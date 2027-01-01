export interface AnyLaserCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface AnyLaserZone {
  id: string;
  type: "DEMAND" | "SUPPLY";
  pattern: "DBR" | "RBR" | "RBD" | "DBD";
  proximal: number;
  distal: number;
  score: number;
  touches: number;
  freshness: "FRESH" | "TESTED_ONCE" | "MITIGATED";
  invalidated: boolean;
  hasBOS: boolean;
  hasFVG: boolean;
  hasSweep: boolean;
  zoneLocation: "DISCOUNT" | "PREMIUM";
  formedAt: string;
  reasons: string[];
}

/** Same 14-bar ATR method as the supplied AnyLaser zone specification. */
function calcATR(candles: AnyLaserCandle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  let trSum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const prevClose = candles[i - 1]!.close;
    const candle = candles[i]!;
    trSum += Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - prevClose),
      Math.abs(candle.low - prevClose)
    );
  }
  return trSum / period;
}

/**
 * Standard Anylaser single-base DBR/RBR/RBD/DBD Supply & Demand detector.
 * Implements the supplied scoring, zone edges, touch/invalidation and
 * premium/discount rules. BOS/FVG/sweep are supporting score context only;
 * they are not mandatory confirmations or separate trade gates.
 */
export function detectAnyLaserZones(
  candles: AnyLaserCandle[],
  lookback = 50
): AnyLaserZone[] {
  if (candles.length < lookback + 5) return [];
  const atr = calcATR(candles);
  if (!(atr > 0)) return [];

  const recent = candles.slice(-lookback);
  const rangeHigh = Math.max(...recent.map(c => c.high));
  const rangeLow = Math.min(...recent.map(c => c.low));
  const equilibrium = rangeLow + (rangeHigh - rangeLow) * 0.5;
  const zones: AnyLaserZone[] = [];

  for (let i = 4; i < candles.length - 3; i++) {
    const base = candles[i]!;
    const legOut1 = candles[i + 1]!;
    const legOut2 = candles[i + 2]!;
    const prevCandle = candles[i - 1]!;
    const baseRange = Math.abs(base.high - base.low);
    const isTightBase = baseRange <= atr * 0.9;
    if (!isTightBase) continue;

    // DEMAND: rally departure from a tight base.
    const bullImpulse = legOut2.close - base.high;
    if (bullImpulse >= atr * 1.8 && legOut1.close > legOut1.open) {
      const proximal = Math.max(base.open, base.close);
      const distal = Math.min(base.low, prevCandle.low);
      const hasFVG = legOut2.low > base.high;
      const hasSweep = base.low < prevCandle.low;
      const prior = candles.slice(Math.max(0, i - 10), i);
      const swingHigh = Math.max(...prior.map(c => c.high));
      const hasBOS = legOut1.close > swingHigh || legOut2.close > swingHigh;
      const zoneLocation = proximal < equilibrium ? "DISCOUNT" : "PREMIUM";

      let touches = 0;
      let invalidated = false;
      for (let j = i + 3; j < candles.length; j++) {
        const later = candles[j]!;
        if (later.close < distal) { invalidated = true; break; }
        if (later.low <= proximal && later.high >= distal) touches++;
      }
      if (!invalidated) {
        const reasons: string[] = [];
        let score = 25;
        reasons.push(`Strong bullish displacement (${(bullImpulse / atr).toFixed(1)}× ATR)`);
        if (hasBOS) { score += 20; reasons.push("Body-close Break of Structure (BOS) confirmed"); }
        if (hasFVG) { score += 20; reasons.push("Unfilled bullish Fair Value Gap (FVG) left behind"); }
        if (hasSweep) { score += 15; reasons.push("Sell-side liquidity sweep prior to departure"); }
        if (zoneLocation === "DISCOUNT") { score += 10; reasons.push("Located in Discount (<50% equilibrium)"); }
        if (touches === 0) { score += 10; reasons.push("Fresh, unmitigated institutional demand zone"); }
        else if (touches === 1) { score += 4; reasons.push("Tested once; reduced probability"); }
        zones.push({
          id: `DEM_${base.time}`, type: "DEMAND",
          pattern: prevCandle.close < prevCandle.open ? "DBR" : "RBR",
          proximal, distal, score, touches,
          freshness: touches === 0 ? "FRESH" : touches === 1 ? "TESTED_ONCE" : "MITIGATED",
          invalidated: false, hasBOS, hasFVG, hasSweep, zoneLocation,
          formedAt: base.time, reasons
        });
      }
    }

    // SUPPLY: drop departure from a tight base.
    const bearImpulse = base.low - legOut2.close;
    if (bearImpulse >= atr * 1.8 && legOut1.close < legOut1.open) {
      const proximal = Math.min(base.open, base.close);
      const distal = Math.max(base.high, prevCandle.high);
      const hasFVG = legOut2.high < base.low;
      const hasSweep = base.high > prevCandle.high;
      const prior = candles.slice(Math.max(0, i - 10), i);
      const swingLow = Math.min(...prior.map(c => c.low));
      const hasBOS = legOut1.close < swingLow || legOut2.close < swingLow;
      const zoneLocation = proximal > equilibrium ? "PREMIUM" : "DISCOUNT";

      let touches = 0;
      let invalidated = false;
      for (let j = i + 3; j < candles.length; j++) {
        const later = candles[j]!;
        if (later.close > distal) { invalidated = true; break; }
        if (later.high >= proximal && later.low <= distal) touches++;
      }
      if (!invalidated) {
        const reasons: string[] = [];
        let score = 25;
        reasons.push(`Strong bearish displacement (${(bearImpulse / atr).toFixed(1)}× ATR)`);
        if (hasBOS) { score += 20; reasons.push("Body-close Break of Structure (BOS) confirmed"); }
        if (hasFVG) { score += 20; reasons.push("Unfilled bearish Fair Value Gap (FVG) left behind"); }
        if (hasSweep) { score += 15; reasons.push("Buy-side liquidity sweep prior to departure"); }
        if (zoneLocation === "PREMIUM") { score += 10; reasons.push("Located in Premium (>50% equilibrium)"); }
        if (touches === 0) { score += 10; reasons.push("Fresh, unmitigated institutional supply zone"); }
        else if (touches === 1) { score += 4; reasons.push("Tested once; reduced probability"); }
        zones.push({
          id: `SUP_${base.time}`, type: "SUPPLY",
          pattern: prevCandle.close > prevCandle.open ? "RBD" : "DBD",
          proximal, distal, score, touches,
          freshness: touches === 0 ? "FRESH" : touches === 1 ? "TESTED_ONCE" : "MITIGATED",
          invalidated: false, hasBOS, hasFVG, hasSweep, zoneLocation,
          formedAt: base.time, reasons
        });
      }
    }
  }

  // Keep the five highest-scoring valid zones, as in the supplied algorithm.
  return zones.sort((a, b) => b.score - a.score).slice(0, 5);
}
