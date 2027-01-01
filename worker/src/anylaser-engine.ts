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

/** ATR calculated using only candles available at the requested index. */
function atrAt(candles: AnyLaserCandle[], endIndex: number, period = 14): number {
  const start = Math.max(1, endIndex - period + 1);
  if (endIndex - start + 1 < period) return 0;
  let total = 0;
  for (let i = start; i <= endIndex; i++) {
    const previousClose = candles[i - 1].close;
    total += Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - previousClose),
      Math.abs(candles[i].low - previousClose)
    );
  }
  return total / period;
}

/**
 * Detects classic single-base Rally/Drop supply and demand zones.
 * BOS, FVG, sweep and premium/discount add context to the quality score;
 * none is a mandatory qualification gate.
 */
export function detectAnyLaserZones(
  candles: AnyLaserCandle[],
  lookback = 50
): AnyLaserZone[] {
  if (candles.length < Math.max(lookback + 5, 20)) return [];

  const recent = candles.slice(-lookback);
  const rangeHigh = Math.max(...recent.map(c => c.high));
  const rangeLow = Math.min(...recent.map(c => c.low));
  const equilibrium = rangeLow + (rangeHigh - rangeLow) * 0.5;
  const zones: AnyLaserZone[] = [];

  for (let i = Math.max(14, candles.length - lookback - 3); i < candles.length - 2; i++) {
    const base = candles[i];
    const leg1 = candles[i + 1];
    const leg2 = candles[i + 2];
    const previous = candles[i - 1];
    const atr = atrAt(candles, i, 14);
    if (!(atr > 0)) continue;

    const baseRange = base.high - base.low;
    if (!(baseRange > 0) || baseRange > atr * 0.9) continue;

    const priorWindow = candles.slice(Math.max(0, i - 10), i);
    if (priorWindow.length < 3) continue;
    const swingHigh = Math.max(...priorWindow.map(c => c.high));
    const swingLow = Math.min(...priorWindow.map(c => c.low));

    const demandImpulse = Math.max(leg1.close, leg2.close) - base.high;
    if (demandImpulse >= atr * 1.8 && (leg1.close > leg1.open || leg2.close > leg2.open)) {
      const proximal = Math.max(base.open, base.close);
      const distal = base.low;
      let touches = 0;
      let invalidated = false;
      for (let j = i + 3; j < candles.length; j++) {
        if (candles[j].close < distal) { invalidated = true; break; }
        if (candles[j].low <= proximal && candles[j].high >= distal) touches++;
      }
      if (!invalidated) {
        const hasBOS = leg1.close > swingHigh || leg2.close > swingHigh;
        const hasFVG = i + 2 < candles.length && candles[i + 2].low > candles[i].high;
        const hasSweep = base.low < previous.low;
        const zoneLocation = proximal < equilibrium ? "DISCOUNT" : "PREMIUM";
        const reasons = [`Bullish departure ${(demandImpulse / atr).toFixed(1)}x formation ATR`];
        let score = 25;
        if (hasBOS) { score += 20; reasons.push("Supporting bullish body-close BOS"); }
        if (hasFVG) { score += 20; reasons.push("Bullish three-candle imbalance candidate"); }
        if (hasSweep) { score += 15; reasons.push("Possible sell-side liquidity sweep"); }
        if (zoneLocation === "DISCOUNT") { score += 10; reasons.push("Demand located in discount"); }
        if (touches === 0) { score += 10; reasons.push("Fresh, unmitigated demand"); }
        else if (touches === 1) { score += 4; reasons.push("Demand tested once"); }
        zones.push({
          id: "DEM_" + String(base.time), type: "DEMAND",
          pattern: previous.close < previous.open ? "DBR" : "RBR",
          proximal, distal, score, touches,
          freshness: touches === 0 ? "FRESH" : touches === 1 ? "TESTED_ONCE" : "MITIGATED",
          invalidated: false, hasBOS, hasFVG, hasSweep, zoneLocation,
          formedAt: String(base.time), reasons
        });
      }
    }

    const supplyImpulse = base.low - Math.min(leg1.close, leg2.close);
    if (supplyImpulse >= atr * 1.8 && (leg1.close < leg1.open || leg2.close < leg2.open)) {
      const proximal = Math.min(base.open, base.close);
      const distal = base.high;
      let touches = 0;
      let invalidated = false;
      for (let j = i + 3; j < candles.length; j++) {
        if (candles[j].close > distal) { invalidated = true; break; }
        if (candles[j].high >= proximal && candles[j].low <= distal) touches++;
      }
      if (!invalidated) {
        const hasBOS = leg1.close < swingLow || leg2.close < swingLow;
        const hasFVG = i + 2 < candles.length && candles[i + 2].high < candles[i].low;
        const hasSweep = base.high > previous.high;
        const zoneLocation = proximal > equilibrium ? "PREMIUM" : "DISCOUNT";
        const reasons = [`Bearish departure ${(supplyImpulse / atr).toFixed(1)}x formation ATR`];
        let score = 25;
        if (hasBOS) { score += 20; reasons.push("Supporting bearish body-close BOS"); }
        if (hasFVG) { score += 20; reasons.push("Bearish three-candle imbalance candidate"); }
        if (hasSweep) { score += 15; reasons.push("Possible buy-side liquidity sweep"); }
        if (zoneLocation === "PREMIUM") { score += 10; reasons.push("Supply located in premium"); }
        if (touches === 0) { score += 10; reasons.push("Fresh, unmitigated supply"); }
        else if (touches === 1) { score += 4; reasons.push("Supply tested once"); }
        zones.push({
          id: "SUP_" + String(base.time), type: "SUPPLY",
          pattern: previous.close > previous.open ? "RBD" : "DBD",
          proximal, distal, score, touches,
          freshness: touches === 0 ? "FRESH" : touches === 1 ? "TESTED_ONCE" : "MITIGATED",
          invalidated: false, hasBOS, hasFVG, hasSweep, zoneLocation,
          formedAt: String(base.time), reasons
        });
      }
    }
  }

  return zones
    .filter(zone => zone.touches <= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
}
