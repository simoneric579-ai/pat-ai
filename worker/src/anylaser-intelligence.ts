import type { AnyLaserCandle } from "./anylaser-engine";

export type AMDPhase = "ACCUMULATION" | "MANIPULATION" | "DISTRIBUTION" | "UNCONFIRMED";
export interface AMDState {
  status: "evaluated" | "insufficient_data";
  phase: AMDPhase;
  confidence: number;
  range_high: number | null;
  range_low: number | null;
  range_atr: number | null;
  manipulation: null | { side: "buy_side" | "sell_side"; direction: "bearish" | "bullish"; index: number; level: number; reclaimed: boolean };
  distribution: null | { direction: "bearish" | "bullish"; index: number; body_atr: number };
  evidence: string[];
  note: string;
}
type IntelCandle = AnyLaserCandle & { volume?: number };

function validBars(input: IntelCandle[]): IntelCandle[] {
  return (Array.isArray(input) ? input : []).filter(c =>
    c && [c.open,c.high,c.low,c.close].every(Number.isFinite) &&
    c.high >= Math.max(c.open,c.close,c.low) && c.low <= Math.min(c.open,c.close,c.high)
  ).slice(-100);
}
function averageAtr(bars: IntelCandle[]): number {
  const start = Math.max(1, bars.length - 14);
  const ranges: number[] = [];
  for (let i=start;i<bars.length;i++) {
    const c=bars[i]!,p=bars[i-1]!;
    ranges.push(Math.max(c.high-c.low,Math.abs(c.high-p.close),Math.abs(c.low-p.close)));
  }
  return ranges.length ? ranges.reduce((a,b)=>a+b,0)/ranges.length : 0;
}

/** Wyckoff-style Accumulation -> Manipulation -> Distribution phase context.
 * Uses closed OHLC only; phase labels are hypotheses, never S&D entry gates. */
export function analyzeAMDState(input: IntelCandle[]): AMDState {
  const bars=validBars(input);
  const empty: AMDState={status:"insufficient_data",phase:"UNCONFIRMED",confidence:0,range_high:null,range_low:null,range_atr:null,manipulation:null,distribution:null,evidence:[],note:"At least 30 valid closed candles are required for AMD context."};
  if(bars.length<30)return empty;
  const atr=averageAtr(bars);
  if(!(atr>0))return {...empty,note:"ATR is invalid; AMD phase is unavailable."};
  const rangeBars=bars.slice(-30,-8);
  const rangeHigh=Math.max(...rangeBars.map(c=>c.high));
  const rangeLow=Math.min(...rangeBars.map(c=>c.low));
  const rangeAtr=(rangeHigh-rangeLow)/atr;
  const compressed=rangeAtr<=8;
  const evidence:string[]=[];
  if(compressed)evidence.push("Prior 22-candle range is compressed relative to recent ATR; accumulation is a candidate.");
  let manipulation: AMDState["manipulation"]=null;
  const scanStart=Math.max(22,bars.length-8);
  for(let i=scanStart;i<bars.length;i++){
    const c=bars[i]!;
    if(c.high>rangeHigh+atr*.06&&c.close<rangeHigh){
      manipulation={side:"buy_side",direction:"bearish",index:i,level:rangeHigh,reclaimed:true};
    }
    if(c.low<rangeLow-atr*.06&&c.close>rangeLow){
      const candidate={side:"sell_side" as const,direction:"bullish" as const,index:i,level:rangeLow,reclaimed:true};
      if(!manipulation||candidate.index>manipulation.index)manipulation=candidate;
    }
  }
  let distribution: AMDState["distribution"]=null;
  if(manipulation){
    evidence.push((manipulation.side==="buy_side"?"Buy-side":"Sell-side")+" range liquidity was swept and price closed back inside; manipulation candidate.");
    for(let i=manipulation.index+1;i<Math.min(bars.length,manipulation.index+5);i++){
      const c=bars[i]!,body=Math.abs(c.close-c.open);
      const correct=manipulation.direction==="bearish"?c.close<c.open:c.close>c.open;
      if(correct&&body>=atr*.55){
        distribution={direction:manipulation.direction,index:i,body_atr:Number((body/atr).toFixed(2))};
        break;
      }
    }
  }
  let phase: AMDPhase="UNCONFIRMED",confidence=25;
  if(compressed){phase="ACCUMULATION";confidence=55;}
  if(manipulation){phase="MANIPULATION";confidence=68;}
  if(distribution){phase="DISTRIBUTION";confidence=82;evidence.push("Opposite-direction displacement followed the range sweep; distribution leg candidate.");}
  if(!compressed&&!manipulation)evidence.push("No sufficiently compressed range or recent range sweep was identified.");
  return {status:"evaluated",phase,confidence,range_high:Number(rangeHigh.toPrecision(9)),range_low:Number(rangeLow.toPrecision(9)),range_atr:Number(rangeAtr.toFixed(2)),manipulation,distribution,evidence,note:"AMD is a contextual OHLC interpretation, not proof of institutional intent and not a mandatory trade confirmation."};
}

export function detectLiquidityTraps(input: IntelCandle[]) {
  const bars=validBars(input);
  if(bars.length<25)return {status:"insufficient_data" as const,traps:[] as any[],note:"At least 25 valid closed candles are required."};
  const atr=averageAtr(bars);
  if(!(atr>0))return {status:"insufficient_data" as const,traps:[] as any[],note:"ATR unavailable."};
  const highs:number[]=[],lows:number[]=[];
  for(let i=2;i<bars.length-2;i++){
    if(bars[i]!.high>bars[i-1]!.high&&bars[i]!.high>bars[i-2]!.high&&bars[i]!.high>=bars[i+1]!.high&&bars[i]!.high>=bars[i+2]!.high)highs.push(i);
    if(bars[i]!.low<bars[i-1]!.low&&bars[i]!.low<bars[i-2]!.low&&bars[i]!.low<=bars[i+1]!.low&&bars[i]!.low<=bars[i+2]!.low)lows.push(i);
  }
  const traps:any[]=[];
  const scan=(pivots:number[],side:"buy_side"|"sell_side")=>{
    for(const pivotIndex of pivots.slice(-12)){
      const level=side==="buy_side"?bars[pivotIndex]!.high:bars[pivotIndex]!.low;
      for(let i=pivotIndex+1;i<bars.length-1;i++){
        const c=bars[i]!;
        const breakout=side==="buy_side"?c.close>level+atr*.03:c.close<level-atr*.03;
        if(!breakout)continue;
        for(let j=i+1;j<Math.min(bars.length,i+4);j++){
          const reclaim=bars[j]!;
          const backInside=side==="buy_side"?reclaim.close<level:reclaim.close>level;
          if(backInside){
            const body=Math.abs(reclaim.close-reclaim.open);
            const direction=side==="buy_side"?"bearish":"bullish";
            const displacement=(direction==="bearish"?reclaim.close<reclaim.open:reclaim.close>reclaim.open)&&body>=atr*.35;
            traps.push({type:side==="buy_side"?"BULL_TRAP":"BEAR_TRAP",side, direction,level:Number(level.toPrecision(9)),breakout_index:i,reclaim_index:j,confirmed:displacement,body_atr:Number((body/atr).toFixed(2)),evidence:displacement?"Candle closed beyond a confirmed swing, then reclaimed it with opposite displacement.":"Breakout failed and closed back inside; reversal displacement is weak."});
            break;
          }
        }
        break;
      }
    }
  };
  scan(highs,"buy_side");scan(lows,"sell_side");
  const unique=traps.sort((a,b)=>a.reclaim_index-b.reclaim_index).filter((t,i,all)=>all.findIndex(x=>x.type===t.type&&x.reclaim_index===t.reclaim_index)===i).slice(-10);
  return {status:"derived_from_closed_ohlc" as const,traps:unique,note:"Trap labels are failed-breakout price-action classifications from OHLC, not proof of stop orders or dealer activity."};
}

export function computeAnyLaserVolumeProfile(input: IntelCandle[], bins=32) {
  const rows=validBars(input).filter(c=>Number.isFinite(Number(c.volume))&&Number(c.volume)>0);
  if(rows.length<2)return {status:"unavailable" as const,poc:null,vah:null,val:null,bins:[],source:"none",volume_candles:rows.length,note:"POC unavailable: at least two candles with real provider volume or measured tick-activity counts are required. No synthetic volume is substituted."};
  const min=Math.min(...rows.map(c=>c.low)),max=Math.max(...rows.map(c=>c.high)),range=max-min;
  if(!(range>0))return {status:"unavailable" as const,poc:null,vah:null,val:null,bins:[],source:"none",volume_candles:rows.length,note:"Price range is zero; POC cannot be calculated."};
  const step=range/Math.max(8,Math.min(100,Math.floor(bins))),vols=new Array(Math.max(8,Math.min(100,Math.floor(bins)))).fill(0);
  let total=0;
  for(const c of rows){
    const low=Math.max(min,c.low),high=Math.min(max,c.high),volume=Number(c.volume);
    const first=Math.max(0,Math.min(vols.length-1,Math.floor((low-min)/step)));
    const last=Math.max(0,Math.min(vols.length-1,Math.floor((Math.max(low,high-1e-12)-min)/step)));
    const span=Math.max(step,high-low);let allocated=0;
    for(let i=first;i<=last;i++){
      const overlap=Math.max(0,Math.min(high,min+(i+1)*step)-Math.max(low,min+i*step));
      const part=i===last?Math.max(0,volume-allocated):volume*(overlap/span);
      vols[i]+=part;allocated+=part;
    }
    total+=volume;
  }
  const pocIndex=vols.reduce((best,v,i)=>v>vols[best]! ? i:best,0);
  let lo=pocIndex,hi=pocIndex,covered=vols[pocIndex]!;
  while(covered<total*.70&&(lo>0||hi<vols.length-1)){
    const down=lo>0?vols[lo-1]!:-1,up=hi<vols.length-1?vols[hi+1]!:-1;
    if(up>=down&&hi<vols.length-1){hi++;covered+=vols[hi]!;}else if(lo>0){lo--;covered+=vols[lo]!;}else break;
  }
  const tickProxy=rows.some(c=>(c as any).volume_source==="deriv_tick_activity");
  return {status:"calculated" as const,poc:Number((min+(pocIndex+.5)*step).toPrecision(10)),vah:Number((min+(hi+1)*step).toPrecision(10)),val:Number((min+lo*step).toPrecision(10)),source:tickProxy?"deriv_tick_activity_proxy":"provider_volume",volume_candles:rows.length,total_volume:total,bin_size:step,distribution:vols.map((volume,index)=>({price:Number((min+(index+.5)*step).toPrecision(10)),volume})),note:tickProxy?"POC is based on observed Deriv tick counts allocated across candle ranges; this is tick activity, not centralized traded volume.":"POC is based on volume supplied by the market-data provider; OTC FX volume may be broker tick volume."};
}
