import { analyzeInstitutionalStructure, analyzeMarketIntelligence, type FlowCandle } from "./market-intelligence";

type TfMap = Record<string, FlowCandle[]>;
const validBars = (rows: FlowCandle[]) => (Array.isArray(rows) ? rows : []).filter(c => c && [c.open,c.high,c.low,c.close].every(v => Number.isFinite(Number(v))) && c.high >= Math.max(c.open,c.close,c.low) && c.low <= Math.min(c.open,c.close,c.high)).slice(-120);
const clamp = (n:number,a=0,b=100) => Math.max(a,Math.min(b,n));
const bounds = (z:any) => ({low:Math.min(Number(z.proximal),Number(z.distal)),high:Math.max(Number(z.proximal),Number(z.distal))});
function lifecycle(rows:FlowCandle[],z:any){
 const {low,high}=bounds(z),width=Math.max(high-low,1e-12),later=rows.slice(Number(z.base_end_index)+1);
 let touches=0,penetration=0,invalidated=false;
 for(const c of later){if(c.high>=low&&c.low<=high){touches++;const p=z.type==="demand"?(high-Math.max(low,c.low))/width:(Math.min(high,c.high)-low)/width;penetration=Math.max(penetration,clamp(p*100));}if((z.type==="demand"&&c.close<low)||(z.type==="supply"&&c.close>high))invalidated=true;}
 return {state:invalidated?"Invalidated":penetration>=50?"Deeply Migrated":touches>=2?"Migrated":touches===1?"Tested Once":"Fresh",touches,max_penetration_pct:Number(penetration.toFixed(1)),invalidated};
}
export function evaluateInstitutionalZoneFramework(entryInput:FlowCandle[],higherInput:TfMap,currentPrice:number){
 const entry=validBars(entryInput),higher:TfMap={};for(const [tf,rows] of Object.entries(higherInput||{}))higher[tf]=validBars(rows);
 if(entry.length<30||!Number.isFinite(currentPrice)||currentPrice<=0)return {status:"insufficient_data",rules_version:"institutional-sd-1",zones:[],note:"Requires 30 verified entry candles and a verified live quote."};
 const timeframes:Record<string,any>={};for(const tf of ["H4","H1","M30","M15","M5"])if(higher[tf]?.length>=30)timeframes[tf]=analyzeInstitutionalStructure(higher[tf]);
 const sourceRows:Record<string,FlowCandle[]>={...higher,ENTRY:entry},raw:any[]=[];
 for(const [tf,rows] of Object.entries(sourceRows)){if(rows.length<30)continue;const st=analyzeInstitutionalStructure(rows),mi=analyzeMarketIntelligence(rows);
  for(const z of st.zones||[]){const direction=z.type==="demand"?"bullish":"bearish",life=lifecycle(rows,z),{low,high}=bounds(z),recent=rows.slice(-40),rh=Math.max(...recent.map(c=>c.high)),rl=Math.min(...recent.map(c=>c.low)),mid=(rh+rl)/2;
   const location=z.type==="demand"?(high<mid?"discount":low>mid?"premium":"midrange"):(low>mid?"premium":high<mid?"discount":"midrange");
   const bos=!!st.bos&&st.bos.direction===direction;
   const flip=([...(st.swings?.highs||[]),...(st.swings?.lows||[])]).some((p:any)=>Math.min(Math.abs(Number(p.price)-low),Math.abs(Number(p.price)-high))<=Number(st.atr||0)*.15);
   const sweepType=z.type==="demand"?"sell_side_liquidity_sweep_candidate":"buy_side_liquidity_sweep_candidate";
   const sweeps=(mi.events||[]).filter((e:any)=>e.type===sweepType&&Number(e.index)>Number(z.base_end_index)),sw=sweeps[sweeps.length-1];
   const postDisplacement=(mi.events||[]).some((e:any)=>e.type==="displacement_candidate"&&e.direction===direction&&(!sw||Number(e.index)>Number(sw.index)));
   raw.push({timeframe:tf,type:z.type,direction,pattern:z.pattern,proximal:z.proximal,distal:z.distal,low,high,base_start_index:z.base_start_index,base_end_index:z.base_end_index,departure_atr:z.departure_atr,base_range_atr:z.base_range_atr,structure_bias:st.bias,zone_lifecycle:life,location,range:{high:rh,low:rl,midpoint:mid},break_of_structure:{confirmed:bos,direction:st.bos?.direction||null,level:st.bos?.level??null},flip_zone:{candidate:flip,requires_retest:true},sweep_zone:{sweep_confirmed:!!sw,post_sweep_displacement:postDisplacement,confirmed:!!sw&&postDisplacement,level:sw?.level??null},strength_score:Number(z.strength_score)||0});
  }
 }
 const zones=raw.map(z=>{const stacked=raw.filter(o=>o!==z&&o.type===z.type&&o.timeframe!==z.timeframe&&Math.max(0,Math.min(z.high,o.high)-Math.max(z.low,o.low))>Math.min(z.high-z.low,o.high-o.low)*.35);
  const h4=timeframes.H4?.bias||"unverified",h1=timeframes.H1?.bias||"unverified",htfReady=!!higher.H4?.length&&!!higher.H1?.length,htfAligned=htfReady&&h4===z.direction&&h1===z.direction;
  const r={bos:z.break_of_structure.confirmed,flip:z.flip_zone.candidate,sweep:z.sweep_zone.confirmed,stack:stacked.length>0,htf:htfAligned,priced:z.location===(z.type==="demand"?"discount":"premium"),fresh:["Fresh","Tested Once"].includes(z.zone_lifecycle.state)};
  const score=(r.bos?15:0)+(r.flip?10:0)+(r.sweep?15:0)+(r.stack?10:0)+(r.htf?15:0)+(r.priced?15:0)+(r.fresh?20:0);
  const rule=(pass:boolean,detail:string)=>({pass,detail});
  return {...z,stacking_zones:{confirmed:r.stack,overlap_count:stacked.length,timeframes:stacked.map(o=>o.timeframe)},htf_alignment:{status:!htfReady?"unverified":htfAligned?"aligned":h4===z.direction||h1===z.direction?"partial":"conflicting",H4:h4,H1:h1},well_priced_zone:{pass:r.priced,location:z.location,range_midpoint:z.range.midpoint},rule_results:{
   break_of_structure:rule(r.bos,r.bos?"Close-confirmed BOS in zone direction.":"No same-direction close-confirmed BOS."),
   flip_zone:rule(r.flip,r.flip?"Zone boundary aligns with a swing reference; retest still needs confirmation.":"No flip-zone swing relationship detected."),
   sweep_zone:rule(r.sweep,r.sweep?"Matching liquidity sweep/reclaim followed by displacement.":"Sweep plus post-sweep displacement not both confirmed."),
   stacking_zones:rule(r.stack,r.stack?"Overlapping same-direction zone exists on another timeframe.":"No overlapping same-direction timeframe zone."),
   htf_alignment:rule(r.htf,!htfReady?"H4/H1 unavailable; alignment is unverified.":r.htf?"H4 and H1 both align.":"H4/H1 do not both align."),
   well_priced_zone:rule(r.priced,"Zone is "+z.location+" relative to its 40-candle dealing-range midpoint."),
   fresh_vs_migrated:rule(r.fresh,z.zone_lifecycle.state+"; "+z.zone_lifecycle.touches+" retests; maximum penetration "+z.zone_lifecycle.max_penetration_pct+"%.")
  },institutional_score:score,institutional_grade:score>=85?"A+":score>=70?"A":score>=55?"B":"C",current_price_inside:currentPrice>=z.low&&currentPrice<=z.high,qualification:z.zone_lifecycle.invalidated?"INVALIDATED":score>=70&&r.fresh&&r.htf?"QUALIFIED_CANDIDATE":"RESEARCH_ONLY"};
 }).sort((a,b)=>b.institutional_score-a.institutional_score);
 return {status:"evaluated",rules_version:"institutional-sd-1",scoring:{BOS:15,flip_zone:10,sweep_zone:15,stacking_zones:10,HTF_alignment:15,well_priced_zone:15,fresh_vs_migrated:20,total:100},timeframes_available:["ENTRY",...Object.keys(timeframes)],htf_context:{H4:timeframes.H4?.bias||"unverified",H1:timeframes.H1?.bias||"unverified"},zones:zones.slice(0,12),policy:"OHLC-derived institutional-style evidence, not proof of institutional orders or resting liquidity. Missing timeframe data is unverified. A qualified zone candidate is not an execution signal."};
}
