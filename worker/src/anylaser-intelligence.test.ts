import { describe, expect, it } from "vitest";
import { analyzeAMDState, computeAnyLaserVolumeProfile, detectLiquidityTraps } from "./anylaser-intelligence";

function flatBars(count:number) {
  return Array.from({length:count},(_,i)=>({time:String(i),open:100,high:101,low:99,close:100,volume:0}));
}

describe("AnyLaser intelligence",()=>{
  it("classifies a range sweep followed by opposite displacement as AMD distribution",()=>{
    const bars=flatBars(40);
    bars[33]={time:"33",open:100,high:102,low:99.8,close:100.5,volume:10};
    bars[34]={time:"34",open:100.5,high:100.6,low:98.4,close:98.5,volume:20};
    const amd=analyzeAMDState(bars);
    expect(amd.phase).toBe("DISTRIBUTION");
    expect(amd.manipulation?.side).toBe("buy_side");
    expect(amd.distribution?.direction).toBe("bearish");
  });

  it("detects a failed upside breakout as a bull trap",()=>{
    const bars=flatBars(30);
    bars[10]={time:"10",open:100,high:101.2,low:99.8,close:100.8,volume:1};
    bars[27]={time:"27",open:100.8,high:101.8,low:100.7,close:101.5,volume:1};
    bars[28]={time:"28",open:101.5,high:101.6,low:99.7,close:100,volume:1};
    const result=detectLiquidityTraps(bars);
    expect(result.traps.some(t=>t.type==="BULL_TRAP"&&t.confirmed)).toBe(true);
  });

  it("calculates POC only when real provider volume or measured tick counts exist",()=>{
    const unavailable=computeAnyLaserVolumeProfile(flatBars(30));
    expect(unavailable.status).toBe("unavailable");
    const bars=flatBars(30).map((c,i)=>({...c,volume:i===10?100:i===11?20:0}));
    const profile=computeAnyLaserVolumeProfile(bars);
    expect(profile.status).toBe("calculated");
    expect(profile.poc).toEqual(expect.any(Number));
    expect(profile.vah).toEqual(expect.any(Number));
    expect(profile.val).toEqual(expect.any(Number));
  });
});
