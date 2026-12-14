export interface FlowCandle { datetime?: string; open:number; high:number; low:number; close:number; volume?:number }
const finite=(v:unknown)=>Number.isFinite(Number(v));
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
function trueRange(c:FlowCandle,p?:FlowCandle){return Math.max(c.high-c.low,p?Math.abs(c.high-p.close):0,p?Math.abs(c.low-p.close):0);}
export function analyzeMarketIntelligence(input:FlowCandle[]){
 const bars=(Array.isArray(input)?input:[]).filter(c=>c&&[c.open,c.high,c.low,c.close].every(finite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close)).slice(-120);
 if(bars.length<20)return {status:"insufficient_data",order_flow:{label:"Unavailable",pressure:"unknown",score:0,source:"OHLC proxy only"},advanced_ohlc:{candles_analyzed:bars.length,latest:null},events:[],narrative:"At least 20 valid candles are required before interpreting market behaviour."};
 const ranges=bars.map((c,i)=>trueRange(c,bars[i-1])),atr=ranges.slice(-14).reduce((a,b)=>a+b,0)/Math.max(1,ranges.slice(-14).length);
 const latest=bars[bars.length-1]!,range=Math.max(latest.high-latest.low,1e-12),body=latest.close-latest.open,bodyPct=Math.abs(body)/range,closeLocation=(latest.close-latest.low)/range,upperWick=(latest.high-Math.max(latest.open,latest.close))/range,lowerWick=(Math.min(latest.open,latest.close)-latest.low)/range;
 const volBars=bars.filter(c=>finite(c.volume)&&Number(c.volume)>0),hasVolume=volBars.length>=10,volMean=hasVolume?volBars.slice(-21,-1).reduce((a,c)=>a+Number(c.volume||0),0)/Math.max(1,volBars.slice(-21,-1).length):0,volRatio=hasVolume&&volMean>0?Number(latest.volume||0)/volMean:null;
 const signedPressure=bars.slice(-8).reduce((sum,c)=>{const r=Math.max(c.high-c.low,1e-12);return sum+((c.close-c.open)/r)*Math.min(2,trueRange(c)/Math.max(atr,1e-12));},0);
 const pressureScore=clamp(Math.round(50+signedPressure*7),0,100),pressure=pressureScore>=62?"buying_pressure_proxy":pressureScore<=38?"selling_pressure_proxy":"balanced_or_mixed";
 const pivotsHigh=[],pivotsLow=[];
 for(let i=Math.max(2,bars.length-35);i<bars.length-1;i++){const c=bars[i];if(c.high>bars[i-1].high&&c.high>bars[i-2].high&&c.high>=bars[i+1].high)pivotsHigh.push({index:i,price:c.high});if(c.low<bars[i-1].low&&c.low<bars[i-2].low&&c.low<=bars[i+1].low)pivotsLow.push({index:i,price:c.low});}
 const events:any[]=[];
 const recentStart=Math.max(0,bars.length-5);
 for(const p of pivotsHigh.slice(-8))for(let i=Math.max(p.index+1,recentStart);i<bars.length;i++){const c=bars[i];if(c.high>p.price+atr*.04&&c.close<p.price){events.push({type:"buy_side_liquidity_sweep_candidate",level:p.price,index:i,close_reclaimed:true,confirmed_on_close:true});break;}}
 for(const p of pivotsLow.slice(-8))for(let i=Math.max(p.index+1,recentStart);i<bars.length;i++){const c=bars[i];if(c.low<p.price-atr*.04&&c.close>p.price){events.push({type:"sell_side_liquidity_sweep_candidate",level:p.price,index:i,close_reclaimed:true,confirmed_on_close:true});break;}}
 const displacement=bars.slice(-5).map((c,i)=>({c,index:bars.length-5+i})).filter(x=>Math.abs(x.c.close-x.c.open)>=atr*1.15).map(x=>({type:"displacement_candidate",direction:x.c.close>x.c.open?"bullish":"bearish",index:x.index,body_atr:Number((Math.abs(x.c.close-x.c.open)/Math.max(atr,1e-12)).toFixed(2))}));
 events.push(...displacement);
 const rejection=bodyPct<.45&&(upperWick>.45||lowerWick>.45);
 const expansion=range>=atr*1.35;
 const absorptionCandidate=hasVolume&&volRatio!==null&&volRatio>=1.6&&bodyPct<.35;
 const latestLabel=absorptionCandidate?"high-volume low-progress candle (absorption candidate)":rejection?"wick rejection / failed auction candidate":expansion&&bodyPct>=.62?"range expansion / displacement candidate":bodyPct>=.62?"directional body dominance":"indecision / balanced candle";
 const direction=pressure==="buying_pressure_proxy"?"buyers have the stronger recent candle-pressure proxy":pressure==="selling_pressure_proxy"?"sellers have the stronger recent candle-pressure proxy":"recent candle pressure is mixed";
 const sweep=events.filter(e=>e.confirmed_on_close).slice(-1)[0];
 const narrative=[direction+".",latestLabel+".",sweep?"A recent "+sweep.type.replaceAll("_"," ")+" was detected near "+Number(sweep.level).toPrecision(7)+".":"No recent close-confirmed sweep candidate in the latest five candles.",displacement.length?"Recent displacement candidates: "+displacement.map(x=>x.direction+" ("+x.body_atr+" ATR)").join(", ")+".":"No strong displacement candidate in the latest five candles."].join(" ");
 return {status:"derived_from_ohlc",order_flow:{label:"OHLC-derived order-flow proxy",pressure,score:pressureScore,volume_available:hasVolume,relative_volume:volRatio===null?null:Number(volRatio.toFixed(2)),absorption_candidate:absorptionCandidate,disclaimer:"This is candle/volume inference, not bid-ask delta, footprint, DOM, or proof of institutional orders."},advanced_ohlc:{candles_analyzed:bars.length,atr:Number(atr.toPrecision(8)),latest:{datetime:latest.datetime||null,direction:body>0?"bullish":body<0?"bearish":"doji",body_pct:Number((bodyPct*100).toFixed(1)),close_location_pct:Number((closeLocation*100).toFixed(1)),upper_wick_pct:Number((upperWick*100).toFixed(1)),lower_wick_pct:Number((lowerWick*100).toFixed(1)),range_atr:Number((range/Math.max(atr,1e-12)).toFixed(2)),expansion,rejection_candidate:rejection,label:latestLabel}},events:events.slice(-10),narrative,updated_at:new Date().toISOString()};
}
