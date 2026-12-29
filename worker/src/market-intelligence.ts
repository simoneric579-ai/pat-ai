export interface FlowCandle { datetime?: string; open:number; high:number; low:number; close:number; volume?:number }
const finite=(v:unknown)=>Number.isFinite(Number(v));
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
function trueRange(c:FlowCandle,p?:FlowCandle){return Math.max(c.high-c.low,p?Math.abs(c.high-p.close):0,p?Math.abs(c.low-p.close):0);}
export function analyzeMarketIntelligence(input:FlowCandle[]){
 const bars=(Array.isArray(input)?input:[]).filter(c=>c&&[c.open,c.high,c.low,c.close].every(finite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high)).slice(-120);
 if(bars.length<20)return {status:"insufficient_data",order_flow:{label:"Unavailable",pressure:"unknown",score:0,source:"OHLC proxy only"},advanced_ohlc:{candles_analyzed:bars.length,latest:null},events:[],narrative:"At least 20 valid closed candles are required before interpreting market behaviour."};
 const ranges=bars.map((c,i)=>trueRange(c,bars[i-1])),atr=ranges.slice(-14).reduce((a,b)=>a+b,0)/Math.max(1,ranges.slice(-14).length);
 const latest=bars[bars.length-1]!,previous=bars[bars.length-2]!,range=Math.max(latest.high-latest.low,1e-12),body=latest.close-latest.open,bodyPct=Math.abs(body)/range,closeLocation=(latest.close-latest.low)/range,upperWick=(latest.high-Math.max(latest.open,latest.close))/range,lowerWick=(Math.min(latest.open,latest.close)-latest.low)/range;
 const volBars=bars.filter(c=>finite(c.volume)&&Number(c.volume)>0),hasVolume=volBars.length>=10,volMean=hasVolume?volBars.slice(-21,-1).reduce((a,c)=>a+Number(c.volume||0),0)/Math.max(1,volBars.slice(-21,-1).length):0,volRatio=hasVolume&&volMean>0?Number(latest.volume||0)/volMean:null;
 const pressureBars=bars.slice(-8);
 const signedPressure=pressureBars.reduce((sum,c)=>{const r=Math.max(c.high-c.low,1e-12),direction=(c.close-c.open)/r,volWeight=hasVolume&&volMean>0?clamp(Number(c.volume||volMean)/volMean,.5,2):1;return sum+direction*Math.min(2,trueRange(c)/Math.max(atr,1e-12))*volWeight;},0);
 const pressureScore=clamp(Math.round(50+signedPressure*6),0,100),pressure=pressureScore>=62?"buying_pressure_proxy":pressureScore<=38?"selling_pressure_proxy":"balanced_or_mixed";
 const pivotsHigh:any[]=[],pivotsLow:any[]=[];
 for(let i=Math.max(2,bars.length-40);i<bars.length-1;i++){const c=bars[i];if(c.high>bars[i-1].high&&c.high>bars[i-2].high&&c.high>=bars[i+1].high)pivotsHigh.push({index:i,price:c.high});if(c.low<bars[i-1].low&&c.low<bars[i-2].low&&c.low<=bars[i+1].low)pivotsLow.push({index:i,price:c.low});}
 const events:any[]=[];
 const recentStart=Math.max(0,bars.length-6);
 for(const p of pivotsHigh.slice(-10))for(let i=Math.max(p.index+1,recentStart);i<bars.length;i++){const c=bars[i];if(c.high>p.price+atr*.04&&c.close<p.price){events.push({type:"buy_side_liquidity_sweep_candidate",direction:"bearish",level:p.price,index:i,close_reclaimed:true,confirmed_on_close:true});break;}}
 for(const p of pivotsLow.slice(-10))for(let i=Math.max(p.index+1,recentStart);i<bars.length;i++){const c=bars[i];if(c.low<p.price-atr*.04&&c.close>p.price){events.push({type:"sell_side_liquidity_sweep_candidate",direction:"bullish",level:p.price,index:i,close_reclaimed:true,confirmed_on_close:true});break;}}
 const displacement=bars.slice(-6).map((c,i)=>({c,index:bars.length-6+i})).filter(x=>Math.abs(x.c.close-x.c.open)>=atr*1.15).map(x=>({type:"displacement_candidate",direction:x.c.close>x.c.open?"bullish":"bearish",index:x.index,body_atr:Number((Math.abs(x.c.close-x.c.open)/Math.max(atr,1e-12)).toFixed(2))}));
 events.push(...displacement);
 const engulfing=latest.close>latest.open&&previous.close<previous.open&&latest.close>=previous.open&&latest.open<=previous.close?"bullish_engulfing":latest.close<latest.open&&previous.close>previous.open&&latest.close<=previous.open&&latest.open>=previous.close?"bearish_engulfing":null;
 const inside=latest.high<previous.high&&latest.low>previous.low,outside=latest.high>previous.high&&latest.low<previous.low;
 const rejection=bodyPct<.45&&(upperWick>.45||lowerWick>.45),expansion=range>=atr*1.35;
 const absorptionCandidate=hasVolume&&volRatio!==null&&volRatio>=1.6&&bodyPct<.35;
 const latestLabel=absorptionCandidate?"high-volume low-progress candle (absorption candidate)":rejection?(upperWick>lowerWick?"upper-wick rejection / failed auction candidate":"lower-wick rejection / failed auction candidate"):expansion&&bodyPct>=.62?"range expansion / displacement candidate":engulfing?engulfing.replaceAll("_"," "):outside?"outside / expansion bar":inside?"inside / compression bar":bodyPct>=.62?"directional body dominance":"indecision / balanced candle";
 if(engulfing)events.push({type:engulfing,index:bars.length-1});
 if(inside)events.push({type:"inside_bar_compression",index:bars.length-1});
 if(outside)events.push({type:"outside_bar_expansion",index:bars.length-1});
 if(absorptionCandidate)events.push({type:"high_volume_absorption_candidate",index:bars.length-1,relative_volume:Number((volRatio||0).toFixed(2))});
 const gaps:any[]=[];for(let i=Math.max(2,bars.length-8);i<bars.length;i++){const a=bars[i-2],c=bars[i];if(c.low>a.high)gaps.push({type:"bullish_fvg_candidate",index:i,low:a.high,high:c.low});if(c.high<a.low)gaps.push({type:"bearish_fvg_candidate",index:i,low:c.high,high:a.low});}
 events.push(...gaps);
 const direction=pressure==="buying_pressure_proxy"?"buyers have the stronger recent candle-pressure proxy":pressure==="selling_pressure_proxy"?"sellers have the stronger recent candle-pressure proxy":"recent candle pressure is mixed";
 const sweep=events.filter(e=>e.confirmed_on_close).sort((a,b)=>b.index-a.index)[0];
 const narrative=[direction+" (score "+pressureScore+"/100).",latestLabel+".",sweep?"A "+sweep.type.replaceAll("_"," ")+" reclaimed "+Number(sweep.level).toPrecision(7)+".":"No close-confirmed liquidity sweep was found in the latest six closed candles.",displacement.length?"Recent displacement: "+displacement.map(x=>x.direction+" "+x.body_atr+" ATR").join(", ")+".":"No strong displacement in the latest six closed candles.",gaps.length?"Recent imbalance candidates: "+gaps.map(x=>x.type.replaceAll("_"," ")).join(", ")+".":"No new three-candle imbalance in the latest eight candles."].join(" ");
 return {status:"derived_from_closed_ohlc",order_flow:{label:"OHLC / available-volume order-flow proxy",pressure,score:pressureScore,volume_available:hasVolume,relative_volume:volRatio===null?null:Number(volRatio.toFixed(2)),absorption_candidate:absorptionCandidate,disclaimer:"Inference from candle direction, range and optional volume; not bid/ask delta, footprint, DOM, or proof of institutional orders."},advanced_ohlc:{candles_analyzed:bars.length,atr:Number(atr.toPrecision(8)),latest:{datetime:latest.datetime||null,direction:body>0?"bullish":body<0?"bearish":"doji",body_pct:Number((bodyPct*100).toFixed(1)),close_location_pct:Number((closeLocation*100).toFixed(1)),upper_wick_pct:Number((upperWick*100).toFixed(1)),lower_wick_pct:Number((lowerWick*100).toFixed(1)),range_atr:Number((range/Math.max(atr,1e-12)).toFixed(2)),expansion,rejection_candidate:rejection,engulfing,inside_bar:inside,outside_bar:outside,label:latestLabel}},events:events.sort((a,b)=>a.index-b.index).slice(-14),narrative,updated_at:new Date().toISOString()};
}


export function analyzeInstitutionalStructure(input:FlowCandle[]){
 const bars=(Array.isArray(input)?input:[]).filter(c=>c&&[c.open,c.high,c.low,c.close].every(finite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high)).slice(-120);
 if(bars.length<30)return {status:"insufficient_data",bias:"unknown",phase:"unknown",swings:{highs:[],lows:[]},bos:null,choch:null,zones:[],note:"At least 30 valid candles are required; no structure or zone conclusion is inferred."};
 const tr=bars.map((c,i)=>trueRange(c,bars[i-1])),atr=tr.slice(-14).reduce((a,b)=>a+b,0)/14;
 if(!(atr>0))return {status:"invalid_range",bias:"unknown",phase:"unknown",swings:{highs:[],lows:[]},bos:null,choch:null,zones:[]};
 const highs:any[]=[],lows:any[]=[];
 for(let i=2;i<bars.length-2;i++){
  const c=bars[i];
  if(c.high>bars[i-1].high&&c.high>bars[i-2].high&&c.high>=bars[i+1].high&&c.high>=bars[i+2].high)highs.push({index:i,price:c.high});
  if(c.low<bars[i-1].low&&c.low<bars[i-2].low&&c.low<=bars[i+1].low&&c.low<=bars[i+2].low)lows.push({index:i,price:c.low});
 }
 const h=highs.slice(-3),l=lows.slice(-3);
 const risingH=h.length>=2&&h[h.length-1].price>h[h.length-2].price,risingL=l.length>=2&&l[l.length-1].price>l[l.length-2].price;
 const fallingH=h.length>=2&&h[h.length-1].price<h[h.length-2].price,fallingL=l.length>=2&&l[l.length-1].price<l[l.length-2].price;
 let bias=risingH&&risingL?"bullish":fallingH&&fallingL?"bearish":"range_or_transition";
 const last=bars[bars.length-1]!,prior=bars[bars.length-2]!;
 const lastHigh=h[h.length-1],lastLow=l[l.length-1];
 const upBreak=!!lastHigh&&last.close>lastHigh.price&&prior.close<=lastHigh.price;
 const downBreak=!!lastLow&&last.close<lastLow.price&&prior.close>=lastLow.price;
 const bos=upBreak?{direction:"bullish",level:lastHigh.price,confirmed_on_close:true}:downBreak?{direction:"bearish",level:lastLow.price,confirmed_on_close:true}:null;
 const choch=bos&&((bos.direction==="bullish"&&bias==="bearish")||(bos.direction==="bearish"&&bias==="bullish"))?{...bos,classification:"change_of_character_candidate"}:null;
 const recent=bars.slice(-6),net=recent[recent.length-1]!.close-recent[0]!.open;
 const impulse=Math.abs(net)>=atr*1.6&&recent.filter(c=>net>0?c.close>c.open:c.close<c.open).length>=4;
 const phase=impulse?"directional_expansion":bias==="range_or_transition"?"transition":"trending";
 const zones:any[]=[];
 const first=Math.max(3,bars.length-48);
 for(let start=first;start<bars.length-3;start++){
  for(let count=1;count<=3&&start+count+2<bars.length;count++){
   const base=bars.slice(start,start+count),baseHigh=Math.max(...base.map(c=>c.high)),baseLow=Math.min(...base.map(c=>c.low));
   const baseRange=baseHigh-baseLow,baseAtr=baseRange/atr;
   if(baseAtr>.9)continue;
   const after=bars.slice(start+count,Math.min(bars.length,start+count+6));
   if(after.length<2)continue;
   const up=Math.max(...after.map(c=>c.close))-baseHigh,down=baseLow-Math.min(...after.map(c=>c.close));
   const upBodies=after.filter(c=>c.close>c.open).length,downBodies=after.filter(c=>c.close<c.open).length;
   let type:"demand"|"supply"|null=null;
   if(up>=atr*1.25&&upBodies>=2)type="demand";
   else if(down>=atr*1.25&&downBodies>=2)type="supply";
   if(!type)continue;
   const bodyHigh=Math.max(...base.map(c=>Math.max(c.open,c.close))),bodyLow=Math.min(...base.map(c=>Math.min(c.open,c.close)));
   const proximal=type==="demand"?bodyHigh:bodyLow,distal=type==="demand"?baseLow:baseHigh;
   const departureEnd=start+count+after.findIndex(c=>type==="demand"?c.close>baseHigh:c.close<baseLow);
   const later=bars.slice(departureEnd+1);
   const touches=later.filter(c=>c.high>=Math.min(proximal,distal)&&c.low<=Math.max(proximal,distal)).length;
   const freshness=touches===0?"fresh":touches===1?"tested_once":"mitigated";
   const departureAtr=(type==="demand"?up:down)/atr;
   const compactScore=clamp(Math.round(20*(1-baseAtr/.9)),0,20);
   const departureScore=clamp(Math.round(35*Math.min(1,departureAtr/2.2)),0,35);
   const freshnessScore=touches===0?20:touches===1?10:0;
   const alignmentScore=(type==="demand"&&bias==="bullish")||(type==="supply"&&bias==="bearish")?15:0;
   const recencyScore=clamp(Math.round(10*(1-(bars.length-1-(start+count))/48)),0,10);
   const score=compactScore+departureScore+freshnessScore+alignmentScore+recencyScore;
   zones.push({type,pattern:type==="demand"?(bars[start-1]!.close<bars[start-1]!.open?"DBR":"RBR"):(bars[start-1]!.close>bars[start-1]!.open?"RBD":"DBD"),proximal,distal,base_start_index:start,base_end_index:start+count-1,departure_end_index:departureEnd,base_candles:count,base_range_atr:Number(baseAtr.toFixed(2)),departure_atr:Number(departureAtr.toFixed(2)),touches,freshness,strength_score:score,grade:score>=75?"A":score>=65?"B":"C",score_components:{compactness:compactScore,departure:departureScore,freshness:freshnessScore,structure_alignment:alignmentScore,recency:recencyScore},status:"OHLC-derived candidate; requires higher-timeframe and live-price validation"});
  }
 }
 const unique=zones.sort((a,b)=>b.strength_score-a.strength_score||b.base_end_index-a.base_end_index).filter((z,i,all)=>!all.slice(0,i).some(x=>x.type===z.type&&Math.abs(x.proximal-z.proximal)<=atr*.15)) .slice(0,3);
 return {status:"derived_from_closed_ohlc",bias,phase,atr:Number(atr.toPrecision(8)),swings:{highs:h,lows:l,sequence:{higher_highs:risingH,higher_lows:risingL,lower_highs:fallingH,lower_lows:fallingL}},bos,choch,zones:unique,method:"Confirmed 2-left/2-right pivots, candle-close breaks and compact base/departure scans. Candidate zones are not executable trade signals; validate freshness, current-price proximity and higher-timeframe alignment separately.",latest_close:last.close,latest_candle_time:last.datetime||null};
}


/**
 * Institutional activity footprint detector.
 * Uses closed OHLC candles and provider-supplied volume (often tick volume in OTC FX).
 * It estimates footprints; it cannot identify participants or prove actual institutional orders.
 */
export function analyzeInstitutionalActivity(input: FlowCandle[]) {
 const bars=(Array.isArray(input)?input:[]).filter(c=>c&&[c.open,c.high,c.low,c.close].every(finite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high)).slice(-100);
 if(bars.length<30)return {status:"insufficient_data",label:"Insufficient closed candles",score:0,confidence:"unavailable",volume_quality:"unknown",footprints:[],note:"At least 30 valid closed candles are required."};
 const tr=bars.map((c,i)=>trueRange(c,bars[i-1])),atr=tr.slice(-14).reduce((a,b)=>a+b,0)/14;
 const vol=bars.map(c=>Number(c.volume||0)),validVol=vol.filter(v=>Number.isFinite(v)&&v>0),hasVol=validVol.length>=15;
 const avgVol=hasVol?vol.slice(-21,-1).filter(v=>v>0).reduce((a,b)=>a+b,0)/Math.max(1,vol.slice(-21,-1).filter(v=>v>0).length):0;
 const footprints:any[]=[];
 const start=Math.max(10,bars.length-12);
 for(let i=start;i<bars.length;i++){
  const c=bars[i]!,prev=bars[i-1]!,range=Math.max(c.high-c.low,1e-12),body=Math.abs(c.close-c.open),bodyPct=body/range,upper=(c.high-Math.max(c.open,c.close))/range,lower=(Math.min(c.open,c.close)-c.low)/range;
  const vr=hasVol&&avgVol>0&&c.volume?Number(c.volume)/avgVol:null;
  const prior=bars.slice(Math.max(0,i-20),i),priorHigh=Math.max(...prior.map(x=>x.high)),priorLow=Math.min(...prior.map(x=>x.low));
  const sweepHigh=c.high>priorHigh&&c.close<priorHigh,sweepLow=c.low<priorLow&&c.close>priorLow;
  const next=bars.slice(i+1,Math.min(bars.length,i+4));
  const bearishFollow=sweepHigh&&next.some(x=>x.close<x.open&&Math.abs(x.close-x.open)>=atr*.65);
  const bullishFollow=sweepLow&&next.some(x=>x.close>x.open&&Math.abs(x.close-x.open)>=atr*.65);
  const highEffort=vr!==null&&vr>=1.5;
  if(highEffort&&bodyPct<=.38&&(upper>=.35||lower>=.35))footprints.push({type:"ABSORPTION_CANDIDATE",direction:upper>lower?"bearish":"bullish",index:i,relative_volume:Number(vr.toFixed(2)),evidence:"Elevated volume with limited candle progress and a rejection wick.",quality:"proxy"});
  if(bearishFollow||bullishFollow)footprints.push({type:"STOP_RUN_AND_DISPLACEMENT_CANDIDATE",direction:bearishFollow?"bearish":"bullish",index:i,level:Number(bearishFollow?priorHigh:priorLow),evidence:"Price swept a recent extreme, closed back through it, then showed directional displacement.",quality:"OHLC-confirmed pattern"});
  if(vr!==null&&vr>=2&&range>=atr*1.4&&bodyPct>=.65)footprints.push({type:"VOLUME_CLIMAX_DISPLACEMENT_CANDIDATE",direction:c.close>c.open?"bullish":"bearish",index:i,relative_volume:Number(vr.toFixed(2)),range_atr:Number((range/atr).toFixed(2)),evidence:"Unusually high provider volume coincided with expanded directional range.",quality:"proxy"});
 }
 const gaps:any[]=[];
 for(let i=Math.max(2,bars.length-10);i<bars.length;i++){const a=bars[i-2]!,c=bars[i]!;if(c.low>a.high)gaps.push({type:"BULLISH_IMBALANCE",index:i,low:a.high,high:c.low});if(c.high<a.low)gaps.push({type:"BEARISH_IMBALANCE",index:i,low:c.high,high:a.low});}
 footprints.push(...gaps.map(g=>({...g,evidence:"Three-candle price imbalance; not proof of unfilled institutional orders."})));
 const counts=new Set(footprints.map(x=>x.type));
 const weights={absorption:footprints.some(x=>x.type==="ABSORPTION_CANDIDATE")?25:0,sweep:footprints.some(x=>x.type==="STOP_RUN_AND_DISPLACEMENT_CANDIDATE")?30:0,climax:footprints.some(x=>x.type==="VOLUME_CLIMAX_DISPLACEMENT_CANDIDATE")?20:0,imbalance:gaps.length?10:0,volume:hasVol?15:0};
 const score=Object.values(weights).reduce((a,b)=>a+b,0);
 const strong=score>=65&&counts.size>=2;
 const directionVotes=footprints.filter(x=>x.direction).reduce((a,x)=>{a[x.direction]=(a[x.direction]||0)+1;return a;},{} as Record<string,number>);
 const direction=Number(directionVotes.bullish||0)>Number(directionVotes.bearish||0)?"bullish":Number(directionVotes.bearish||0)>Number(directionVotes.bullish||0)?"bearish":"mixed";
 return {status:"evaluated",label:strong?"Cluster of institutional-style footprints":score>=35?"Some institutional-style footprints":"No strong footprint cluster",score,grade:score>=75?"A":score>=55?"B":score>=35?"C":"D",direction,confidence:hasVol?"OHLC plus provider-volume proxy":"OHLC only; volume unavailable",volume_quality:hasVol?"provider volume present; may be tick volume, not centralized traded volume":"no reliable volume series",footprints:footprints.slice(-20),evidence_types:[...counts],weights,limitations:["Cannot see bank or institutional identities, hidden orders, or true resting liquidity.","Spot FX/CFD volume is often broker tick volume and is not consolidated market volume.","Absorption and climax labels are candidates inferred from candles and volume, not verified order-book events.","For genuine order-flow confirmation, connect bid/ask delta, time-and-sales, or depth-of-market data from the execution venue."],note:strong?"Multiple independent footprints cluster; treat as a research alert, not proof of institutional participation.":"No sufficiently corroborated footprint cluster; do not infer institutional orders from a single candle."};
}
