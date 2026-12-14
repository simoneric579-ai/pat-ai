export interface TradeLensEnv { GEMINI_API_KEY?: string; GEMINI_MODEL?: string; }

const schema:any = {
  type:"OBJECT",
  properties:{
    pair:{type:"STRING"}, timeframe:{type:"STRING"},
    bias:{type:"STRING",enum:["Bullish","Bearish","Range"]},
    setup_type:{type:"STRING"},
    visible_structure:{type:"STRING"},
    higher_timeframe_context:{type:"STRING"},
    liquidity_evidence:{type:"STRING"},
    displacement_evidence:{type:"STRING"},
    zone_evidence:{type:"STRING"},
    entry_confirmation:{type:"STRING"},
    premium_discount_context:{type:"STRING"},
    visible_conflicts:{type:"ARRAY",items:{type:"STRING"}},
    evidence_flags:{type:"OBJECT",properties:{
      clear_market_structure:{type:"BOOLEAN"}, liquidity_sweep_and_reclaim:{type:"BOOLEAN"},
      displacement_away_from_zone:{type:"BOOLEAN"}, fresh_supply_or_demand_zone:{type:"BOOLEAN"},
      entry_confirmation_visible:{type:"BOOLEAN"}, directional_context_aligned:{type:"BOOLEAN"},
      no_major_visible_conflict:{type:"BOOLEAN"}
    },required:["clear_market_structure","liquidity_sweep_and_reclaim","displacement_away_from_zone","fresh_supply_or_demand_zone","entry_confirmation_visible","directional_context_aligned","no_major_visible_conflict"]},
    entry_low:{type:"STRING"},entry_high:{type:"STRING"},stop_loss:{type:"STRING"},tp1:{type:"STRING"},tp2:{type:"STRING"},
    invalidation:{type:"STRING"},confidence:{type:"INTEGER"},
    reasons:{type:"ARRAY",items:{type:"STRING"}},confirmation_needed:{type:"STRING"},
    summary:{type:"STRING"},visible_tools:{type:"ARRAY",items:{type:"STRING"}},
    visible_drawings:{type:"ARRAY",items:{type:"STRING"}},indicator_readings:{type:"ARRAY",items:{type:"STRING"}}
  },
  required:["pair","timeframe","bias","setup_type","visible_structure","higher_timeframe_context","liquidity_evidence","displacement_evidence","zone_evidence","entry_confirmation","premium_discount_context","visible_conflicts","evidence_flags","entry_low","entry_high","stop_loss","tp1","tp2","invalidation","confidence","reasons","confirmation_needed","summary","visible_tools","visible_drawings","indicator_readings"]
};
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
const num=(v:any)=>{if(typeof v==="number"&&Number.isFinite(v))return v;if(typeof v!=="string")return null;const s=v.trim().replace(/,/g,"");if(!/^-?\d+(?:\.\d+)?$/.test(s))return null;const n=Number(s);return Number.isFinite(n)?n:null;};
const clean=(v:any,max=400)=>typeof v==="string"?v.trim().slice(0,max):"";
export async function analyzeTradeLens(request:Request,env:TradeLensEnv):Promise<Response>{
  if(!env.GEMINI_API_KEY)return reply({error:"Screenshot intelligence is unavailable: GEMINI_API_KEY is not configured."},503);
  let form:FormData;try{form=await request.formData();}catch{return reply({error:"Upload a chart image using multipart/form-data."},400);}
  const file=form.get("file"),pair=String(form.get("pair")||"XAUUSD").trim().toUpperCase(),timeframe=String(form.get("timeframe")||"H1").trim().toUpperCase();
  if(!/^[A-Z0-9._-]{3,24}$/.test(pair))return reply({error:"Invalid market symbol."},400);
  if(!["M5","M15","M30","H1","H4","D1"].includes(timeframe))return reply({error:"Choose M5, M15, M30, H1, H4 or D1."},400);
  if(!file||typeof (file as File).arrayBuffer!=="function")return reply({error:"A chart screenshot is required."},400);
  const image=file as File;
  if(!["image/png","image/jpeg","image/webp"].includes(image.type))return reply({error:"Only PNG, JPEG and WEBP screenshots are supported."},415);
  if(image.size<1024||image.size>8*1024*1024)return reply({error:"Screenshot must be between 1 KB and 8 MB."},413);
  const bytes=new Uint8Array(await image.arrayBuffer());
  let binary="";for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
  const prompt=[
    "You are Patwin AI Trade Lens, a strict institutional-style price-action and supply/demand chart reviewer.",
    "Inspect ONLY the pixels in this uploaded screenshot. Do not fetch or assume live prices, OHLC candles, order-book data, broker data, news, hidden chart state or any data outside the image.",
    "Read visible symbol/timeframe labels and price scale carefully. If not legible, state that clearly. Never invent a price, indicator reading, zone, drawing, timeframe or higher-timeframe alignment.",
    "Analyze visible market structure (HH/HL or LH/LL, BOS/CHoCH), liquidity pools and sweep/reclaim, displacement, fresh versus mitigated DBR/RBR demand or RBD/DBD supply, FVG, premium/discount, retest, rejection/confirmation, and visible conflict.",
    "Identify visible user drawings and chart tools only when clearly recognizable: zones/rectangles, trendlines, horizontal levels, channels, Fibonacci, volume, moving averages and named indicators. Distinguish observed chart facts from interpretation.",
    "Only propose a trade if all four core conditions are visibly supported: (1) clear directional structure, (2) a liquidity sweep followed by reclaim, (3) displacement away from a clearly identifiable fresh supply/demand zone, and (4) visible entry confirmation. Also require directional context alignment and no major visible conflict. Otherwise set evidence flags false and explain WAIT.",
    "Give conservative numeric entry_low, entry_high, stop_loss, tp1 and tp2 ONLY if every level can be read or defensibly measured from the visible price scale. Otherwise return the exact string NOT_VISIBLE for that field. Do not use the current price guessed from memory.",
    "The server will independently reject a BUY/SELL unless numeric entry/stop/target levels exist, stop is on the correct side, TP1 offers at least 1.5R, all four core evidence flags plus context and no-conflict flags pass, and evidence strength is at least 80/100. Do not game this gate; score honestly.",
    "A single screenshot cannot prove live freshness or multi-timeframe alignment unless multiple labelled timeframes are visibly shown. Do not call a visual candidate a verified live trade.",
    "Return detailed concise reasons explaining exactly why a setup qualifies or why it does not. Confidence is evidence quality, NOT win probability. Analysis only; never claim an order was placed.",
    "Requested market: "+pair+"; selected timeframe: "+timeframe+". Return only the JSON schema."
  ].join(" ");
  const model=env.GEMINI_MODEL||"gemini-2.5-flash";
  let upstream:Response;
  try{upstream=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},body:JSON.stringify({systemInstruction:{parts:[{text:"Be skeptical, precise and evidence-led. Unknown means unknown; absence of evidence means WAIT."}]},contents:[{role:"user",parts:[{inline_data:{mime_type:image.type,data:btoa(binary)}},{text:prompt}]}],generationConfig:{temperature:0.1,responseMimeType:"application/json",responseSchema:schema}})});}catch(e){return reply({error:"Could not reach screenshot analysis provider.",detail:e instanceof Error?e.message:"Network error"},502);}
  const payload:any=await upstream.json().catch(()=>({}));
  if(!upstream.ok)return reply({error:payload.error?.message||"Screenshot analysis provider failed.",provider_status:upstream.status},502);
  const raw=payload.candidates?.[0]?.content?.parts?.map((p:any)=>p.text||"").join("").trim();
  if(!raw)return reply({error:"Screenshot analysis provider returned no result."},502);
  let a:any;try{a=JSON.parse(raw);}catch{return reply({error:"Screenshot analysis returned malformed structured data."},502);}
  const flags=a.evidence_flags||{},core=["clear_market_structure","liquidity_sweep_and_reclaim","displacement_away_from_zone","fresh_supply_or_demand_zone","entry_confirmation_visible","directional_context_aligned","no_major_visible_conflict"];
  const allFlags=core.every(k=>flags[k]===true),score=Math.max(0,Math.min(100,Math.round(Number(a.confidence)||0)));
  const lo=num(a.entry_low),hi=num(a.entry_high),sl=num(a.stop_loss),t1=num(a.tp1),t2=num(a.tp2);
  const side=a.bias==="Bullish"?"BUY":a.bias==="Bearish"?"SELL":"WAIT";
  const entry=lo!==null&&hi!==null?(lo+hi)/2:null;
  // Use the worst edge of the entry zone so the displayed R multiple is conservative.
  const risk=side==="BUY"&&hi!==null&&sl!==null?hi-sl:side==="SELL"&&lo!==null&&sl!==null?sl-lo:null;
  const reward=side==="BUY"&&hi!==null&&t1!==null?t1-hi:side==="SELL"&&lo!==null&&t1!==null?lo-t1:null;
  const rr=risk!==null&&reward!==null&&risk>0&&reward>0?reward/risk:null;
  // Stop must sit beyond the entire entry zone; TP1 must clear the opposite edge.
  const geometry=side==="BUY"?!!(lo!==null&&hi!==null&&sl!==null&&t1!==null&&sl<lo&&t1>hi):side==="SELL"?!!(lo!==null&&hi!==null&&sl!==null&&t1!==null&&sl>hi&&t1<lo):false;
  const qualifies=side!=="WAIT"&&allFlags&&score>=80&&geometry&&rr!==null&&rr>=1.5&&lo!==null&&hi!==null&&lo<=hi;
  const signal=qualifies?side:"WAIT";
  const reasons=Array.isArray(a.reasons)?a.reasons.map((x:any)=>clean(x,300)).filter(Boolean).slice(0,10):[];
  const failed=core.filter(k=>flags[k]!==true);
  if(!qualifies)reasons.unshift("QUALITY GATE: WAIT — "+(!allFlags?"Required visual evidence is missing: "+failed.join(", ")+". ": "")+(!geometry?"Entry, stop and target geometry is not verified. ":"")+(rr===null||rr<1.5?"TP1 does not demonstrate the minimum 1.5R reward-to-risk. ":"")+(score<80?"Evidence score is below 80/100. ":""));
  else reasons.unshift("QUALIFIED VISUAL CANDIDATE: all seven screenshot evidence checks passed and TP1 is at least 1.5R. Confirm live price, candle close, spread and news separately before trading.");
  const price=(n:number|null)=>n===null?"NOT_VISIBLE":String(Number(n.toPrecision(10)));
  const response={
    pair,timeframe,signal,bias:clean(a.bias,30)||"Range",setup_type:clean(a.setup_type,100)||"No confirmed setup",
    confidence:score,entry_zone:lo!==null&&hi!==null?price(lo)+" – "+price(hi):"NOT_VISIBLE",
    entry_low:price(lo),entry_high:price(hi),stop_loss:price(sl),tp1:price(t1),tp2:price(t2),
    risk_reward:rr===null?"NOT_VERIFIED":rr.toFixed(2)+"R",risk_reward_value:rr===null?null:Number(rr.toFixed(2)),
    invalidation:clean(a.invalidation,400)||"No valid setup; wait for new evidence.",
    key_zones:[clean(a.zone_evidence,400),clean(a.liquidity_evidence,400)].filter(Boolean),
    visible_tools:Array.isArray(a.visible_tools)?a.visible_tools.map((x:any)=>clean(x,160)).filter(Boolean).slice(0,12):[],
    visible_drawings:Array.isArray(a.visible_drawings)?a.visible_drawings.map((x:any)=>clean(x,200)).filter(Boolean).slice(0,12):[],
    indicator_readings:Array.isArray(a.indicator_readings)?a.indicator_readings.map((x:any)=>clean(x,200)).filter(Boolean).slice(0,12):[],
    reasons,visible_structure:clean(a.visible_structure,500),higher_timeframe_context:clean(a.higher_timeframe_context,350),
    liquidity_evidence:clean(a.liquidity_evidence,500),displacement_evidence:clean(a.displacement_evidence,500),
    zone_evidence:clean(a.zone_evidence,500),entry_confirmation:clean(a.entry_confirmation,400),
    premium_discount_context:clean(a.premium_discount_context,300),
    visible_conflicts:Array.isArray(a.visible_conflicts)?a.visible_conflicts.map((x:any)=>clean(x,200)).filter(Boolean).slice(0,8):[],
    evidence_flags:flags,evidence_checks_passed:core.filter(k=>flags[k]===true).length,evidence_checks_required:7,
    confirmation_needed:clean(a.confirmation_needed,500)||"Wait for a fresh closed-candle confirmation and verify current market data independently.",
    summary:clean(a.summary,900),analysis_mode:"screenshot_visual_only",live_market_verified:false,
    twelve_data_credits_used:0,market_data_requests:0,
    disclaimer:"This is image-only analysis, not a live-verified signal. The screenshot may be delayed or incomplete. Verify current broker price, spread, candle close and event risk before considering any trade. Confidence is evidence strength, not win probability."
  };
  return reply(response);
}
