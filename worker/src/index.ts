import type { D1Database } from "./execution/d1Ledger";
import { analyzeMarketIntelligence, analyzeInstitutionalStructure, analyzeInstitutionalActivity } from "./market-intelligence";
import { evaluateInstitutionalZoneFramework } from "./institutional-zones";
import { detectAnyLaserZones } from "./anylaser-engine";
import { analyzeH4M15 } from "./mtf-analysis";
import { applyEricGeminiDecision } from "./eric-gemini";
import { oandaMarket } from "./oanda-market";
import { mt5BridgeMarket } from "./mt5-bridge";
import { flipModeRoute, twelveTickStream } from "./flip-mode";
import { executeControlledTrade } from "./execution/controller";
import { MetaApiSyncDurableObject } from "./execution/metaApiSync";
import { MT5ControllerDO } from "./execution/mt5Controller";
import { multiUserRoute, userSession } from "./multi-user";
export { MetaApiSyncDurableObject, MT5ControllerDO };
// Production health verification is run by deploy-worker.yml after each deployment.
export interface Env { MT5_CONTROLLER?: DurableObjectNamespace; METAAPI_MARKET_DATA_HOST?:string; METAAPI_CLIENT_HOST?:string; MAX_DAILY_DRAWDOWN_PCT?:string; MIN_ZONE_SCORE?:string; METAAPI_SYNC?: any; FLIP_DB?: D1Database; FLIP_GROWTH_ALLOCATION_CASH?:string; FLIP_AUTO_EXECUTION_ENABLED?:string; PATWIN_SITE_PASSWORD?:string; PATWIN_SESSION_SECRET?:string; GEMINI_API_KEY?:string; FINNHUB_API_KEY?:string; HELIOUS_API_KEY?:string; NEWS_LOOKAHEAD_HOURS?:string; GEMINI_MODEL?:string; GEMINI_TTS_MODEL?:string; TWELVE_DATA_API_KEY?:string; OANDA_API_TOKEN?:string; OANDA_ACCOUNT_ID?:string; OANDA_ENVIRONMENT?:string; METAAPI_TOKEN?:string; METAAPI_ACCOUNT_ID?:string; METAAPI_REGION_URL?:string; MT5_EXECUTION_SECRET?:string; MT5_BRIDGE_URL?:string; MT5_BRIDGE_SECRET?:string; MAX_DAILY_DD_PCT?:string; MAX_TOTAL_DD_PCT?:string; INITIAL_ACCOUNT_BALANCE?:string; EQUITY_STATE?:{get(key:string):Promise<string|null>;put(key:string,value:string,options?:{expirationTtl?:number}):Promise<void>;list?(options?:{prefix?:string;cursor?:string;limit?:number}):Promise<{keys:{name:string}[];list_complete:boolean;cursor?:string}>}; ASSETS:{fetch(request:Request):Promise<Response>} }
const CORS={"Access-Control-Allow-Origin":"https://localhost","Access-Control-Allow-Credentials":"true","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type, Authorization, X-Execution-Secret"};
function getControllerStub(env:Env):DurableObjectStub|null{if(!env.MT5_CONTROLLER)return null;const id=env.MT5_CONTROLLER.idFromName("global-mt5-owner");return env.MT5_CONTROLLER.get(id);}
const PRIVATE_COOKIE="__Host-patwin_session";
const PRIVATE_SESSION_SECONDS=8*60*60;
const privateLoginPage=(status:string)=>`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Patwin AI • Private Access</title><body style="margin:0;background:#08090c;color:#edf0f4;font:16px system-ui;min-height:100vh;display:grid;place-items:center"><main style="width:min(90vw,390px);padding:28px;background:#111318;border:1px solid #343741;border-radius:18px"><h1 style="margin:0 0 8px">Patwin AI</h1><p style="color:#a4aab5">Private development access</p><p id="status" style="color:#d9b76b">${status}</p><form id="f"><input id="p" type="password" autocomplete="current-password" placeholder="Private access password" required style="box-sizing:border-box;width:100%;padding:14px;background:#08090c;color:white;border:1px solid #414652;border-radius:9px"><button style="margin-top:12px;width:100%;padding:14px;border:0;border-radius:9px;background:#d9b76b;font-weight:700">Unlock private site</button></form><script>document.getElementById('f').addEventListener('submit',async e=>{e.preventDefault();const s=document.getElementById('status');s.textContent='Checking access…';try{const r=await fetch('/access/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('p').value})});const d=await r.json();if(!r.ok)throw Error(d.error||'Access denied');location.replace('/')}catch(x){s.textContent=x.message||'Access denied'}})</script></main></body></html>`;
function b64url(bytes:Uint8Array){let s="";for(let i=0;i<bytes.length;i++)s+=String.fromCharCode(bytes[i]);return btoa(s).replace(/=/g,"").replaceAll("+","-").replaceAll("/","_");}
function fromB64url(value:string){const s=value.replace(/-/g,"+").replace(/_/g,"/");const raw=atob(s+"=".repeat((4-s.length%4)%4));return Uint8Array.from(raw,ch=>ch.charCodeAt(0));}
async function privateSignature(secret:string,expiry:string){const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return b64url(new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(expiry))));}
async function validPrivateSession(request:Request,secret:string){
 const candidates:string[]=[];
 const authorization=request.headers.get("Authorization")||"";
 const bearer=authorization.match(/^Bearer\s+(.+)$/i)?.[1];
 if(bearer)candidates.push(bearer.trim());
 const raw=request.headers.get("Cookie")||"";
 const match=raw.split(";").map(x=>x.trim()).find(x=>x.startsWith(PRIVATE_COOKIE+"="));
 if(match){try{candidates.push(decodeURIComponent(match.slice(PRIVATE_COOKIE.length+1)));}catch{}}
 for(const token of candidates){
  try{
   const parts=token.split(".");
   if(parts.length!==2)continue;
   const expiry=Number(parts[0]),now=Math.floor(Date.now()/1000);
   if(!Number.isSafeInteger(expiry)||expiry<=now||expiry>now+PRIVATE_SESSION_SECONDS+60)continue;
   const expected=await privateSignature(secret,parts[0]);
   if(timingSafeEqualStr(parts[1],expected))return true;
  }catch{}
 }
 return false;
}
function privateJson(data:unknown,status=200,headers:Record<string,string>={}){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...CORS,...headers}});}
async function privateAccess(request:Request,env:Env):Promise<Response|null>{
 const url=new URL(request.url),path=url.pathname;
 if(path==="/account.html")return null;
 if(path==="/access/login"&&request.method==="GET")return new Response(privateLoginPage(env.PATWIN_SITE_PASSWORD&&env.PATWIN_SESSION_SECRET?"Enter your private access password.":"Private mode is locked. Site owner must configure PATWIN_SITE_PASSWORD and PATWIN_SESSION_SECRET in Cloudflare Worker secrets."),{status:env.PATWIN_SITE_PASSWORD&&env.PATWIN_SESSION_SECRET?200:503,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"}});
 if(path==="/access/login"&&request.method==="POST"){
  if(!env.PATWIN_SITE_PASSWORD||!env.PATWIN_SESSION_SECRET)return privateJson({error:"Private site is locked until the owner configures both access secrets in Cloudflare."},503);
  let body:any={};try{body=await request.json();}catch{return privateJson({error:"Invalid login request."},400);}
  const supplied=typeof body.password==="string"?body.password:"";
  if(!timingSafeEqualStr(supplied,env.PATWIN_SITE_PASSWORD))return privateJson({error:"Incorrect private access password."},401);
  const expiry=String(Math.floor(Date.now()/1000)+PRIVATE_SESSION_SECONDS),sig=await privateSignature(env.PATWIN_SESSION_SECRET,expiry);
  return privateJson({ok:true,expires_in_seconds:PRIVATE_SESSION_SECONDS,session_token:expiry+"."+sig},200,{"Set-Cookie":PRIVATE_COOKIE+"="+encodeURIComponent(expiry+"."+sig)+"; Path=/; Max-Age="+PRIVATE_SESSION_SECONDS+"; HttpOnly; Secure; SameSite=None","X-Robots-Tag":"noindex, nofollow"});
 }
 if(path==="/access/logout"){return new Response(null,{status:303,headers:{"Location":"/access/login","Set-Cookie":PRIVATE_COOKIE+"=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax","Cache-Control":"no-store"}});}
 if(!env.PATWIN_SITE_PASSWORD||!env.PATWIN_SESSION_SECRET)return new Response(privateLoginPage("Private mode is locked. Owner setup is required before the site can be used."),{status:503,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"}});
 if(!(await validPrivateSession(request,env.PATWIN_SESSION_SECRET)) && !(await userSession(request,env.FLIP_DB))){
  if(path.startsWith("/api/")||path==="/market-data"||path==="/market-candles"||path==="/chat"||path==="/health"){
   const auth=request.headers.get("Authorization")||"";
   const cookie=request.headers.get("Cookie")||"";
   return privateJson({error:"Private Patwin AI access required.",login_url:"/access/login",auth_debug:{authorization_header_present:!!auth,bearer_token_present:auth.trim().toLowerCase().startsWith("bearer ")&&auth.trim().length>7,session_cookie_present:cookie.split(";").some(x=>x.trim().startsWith(PRIVATE_COOKIE+"="))}},401);
  }
  return new Response(privateLoginPage("This Patwin AI site is private. Enter your access password."),{status:401,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"}});
 }
 return null;
}

const json=(d:unknown,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{"Content-Type":"application/json; charset=utf-8",...CORS}});
async function metaApiSyncCall(env:Env, action:"connect"|"status"):Promise<Response>{
 if(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET){
  try{
   const base=env.MT5_BRIDGE_URL.replace(/\/+$/, "");
   const upstream=await fetch(base+(action==="connect"?"/connect":"/status"),{
    method:action==="connect"?"POST":"GET",
    headers:{"Accept":"application/json","X-Bridge-Secret":env.MT5_BRIDGE_SECRET},
    signal:AbortSignal.timeout(15000),
   });
   const body=await upstream.json().catch(()=>({error:"Invalid response from official MetaApi bridge."}));
   return new Response(JSON.stringify(body),{status:upstream.status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...CORS}});
  }catch(error){
   return json({configured:true,connected:false,authenticated:false,synchronized:false,error:"Official MetaApi bridge is unavailable: "+(error instanceof Error?error.message:"request failed")},503);
  }
 }

 const binding=(env as Env & {METAAPI_SYNC?:{idFromName:(name:string)=>unknown;get:(id:unknown)=>{fetch:(input:RequestInfo|URL,init?:RequestInit)=>Promise<Response>}}}).METAAPI_SYNC;
 if(!binding || typeof binding.idFromName!=="function" || typeof binding.get!=="function"){
  return json({configured:false,synchronized:false,error:"MetaApi Durable Object binding is unavailable in this deployed Worker.",diagnostic:{worker:"pat-ai",binding_name:"METAAPI_SYNC",binding_present:!!binding,id_from_name_available:typeof binding?.idFromName==="function",get_available:typeof binding?.get==="function",deployment_config:"worker/wrangler.toml",expected_class:"MetaApiSyncDurableObject",checked_at:new Date().toISOString()}},503);
 }
 try{
  const id=binding.idFromName("headway-real-cent");
  const stub=binding.get(id);
  return await stub.fetch("https://metaapi-sync/"+action,{method:action==="connect"?"POST":"GET"});
 }catch(error){
  return json({configured:false,synchronized:false,error:"MetaApi Durable Object binding exists but could not be reached.",diagnostic:{worker:"pat-ai",binding_name:"METAAPI_SYNC",failure:error instanceof Error?error.message.slice(0,240):"unknown",checked_at:new Date().toISOString()}},503);
 }
}

function timingSafeEqualStr(a:string,b:string):boolean{const x=new TextEncoder().encode(a),y=new TextEncoder().encode(b);if(x.length!==y.length)return false;let diff=0;for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;}
const enc=(b:Uint8Array)=>{let s="";for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode(...b.subarray(i,i+32768));return btoa(s)};
async function ai(env:Env,contents:unknown[],system:string,schema?:any){
 if(!env.GEMINI_API_KEY)throw Error("AI_PROVIDER_UNAVAILABLE: GEMINI_API_KEY is not configured.");
 const configuredModel=(env.GEMINI_MODEL||"gemini-3.5-flash-lite").trim();const model=/^gemini-2\.5-(flash|pro)(?:$|-)/i.test(configuredModel)?"gemini-3.5-flash-lite":configuredModel;
 const cfg:any={temperature:.2};if(/^gemini-2\.5/.test(model))cfg.thinkingConfig={thinkingBudget:8192};if(schema){cfg.responseMimeType="application/json";cfg.responseSchema=schema;}
 let lastError="request failed";
 for(let attempt=0;attempt<3;attempt++){
  try{
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000);
   let r:Response,d:any;
   try{r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},body:JSON.stringify({systemInstruction:{parts:[{text:system}]},contents,generationConfig:cfg}),signal:controller.signal});d=await r.json().catch(()=>({}));}
   finally{clearTimeout(timer);}
   if(!r.ok){lastError="Gemini "+r.status+": "+(d.error?.message||"request failed");if(![408,429,500,502,503,504].includes(r.status))break;}
   else{const t=d.candidates?.[0]?.content?.parts?.map((p:any)=>p.text||"").join("").trim();if(t)return t;lastError="Gemini returned an empty response.";}
  }catch(e){lastError=e instanceof Error?e.message:"network request failed";}
  if(attempt<2)await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
 }
 throw Error("AI_PROVIDER_UNAVAILABLE: "+lastError+". Live market-feed verification is a separate service and has not been changed by this AI error.");
}
function liquidityEvidence(rows:any[]){
 const bars=Array.isArray(rows)?rows.slice(-100):[];if(bars.length<20)return {status:"insufficient_data",equal_highs:[],equal_lows:[],sweeps:[],displacement:[],fair_value_gaps:[],note:"OHLC-derived proxies only; not actual resting orders or order-book liquidity."};
 const tr=bars.map((c:any,i:number)=>{const prev=bars[Math.max(0,i-1)];return Math.max(c.high-c.low,Math.abs(c.high-prev.close),Math.abs(c.low-prev.close));});
 const atr=tr.slice(1).reduce((sum:number,v:number)=>sum+v,0)/Math.max(1,tr.length-1);
 const pivotsHigh:any[]=[],pivotsLow:any[]=[];
 for(let i=2;i<bars.length-2;i++){const c=bars[i];if(c.high>bars[i-1].high&&c.high>bars[i-2].high&&c.high>=bars[i+1].high&&c.high>=bars[i+2].high)pivotsHigh.push({index:i,price:c.high});if(c.low<bars[i-1].low&&c.low<bars[i-2].low&&c.low<=bars[i+1].low&&c.low<=bars[i+2].low)pivotsLow.push({index:i,price:c.low});}
 const clusters=(items:any[])=>{const out:any[]=[];for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){if(Math.abs(items[i].price-items[j].price)<=Math.max(atr*.15,1e-8)&&items[j].index-items[i].index>=3){out.push({level:Number(((items[i].price+items[j].price)/2).toPrecision(9)),touches:2,first_index:items[i].index,last_index:items[j].index});break;}}return out.slice(-8);};
 const equalHighs=clusters(pivotsHigh),equalLows=clusters(pivotsLow),sweeps=[];
 // A sweep is recorded only when the same candle trades beyond a confirmed pivot and closes back through it.
 // Only recent events are retained; an old reclaim must not validate a new trade.
 for(const p of pivotsHigh.slice(-12)){for(let i=Math.max(p.index+1,bars.length-12);i<bars.length;i++){const c=bars[i];if(c.high>p.price+atr*.05&&c.close<p.price){sweeps.push({side:"buy_side_sweep_candidate",level:p.price,pivot_index:p.index,sweep_index:i,confirmed_by_close:true});break;}}}
 for(const p of pivotsLow.slice(-12)){for(let i=Math.max(p.index+1,bars.length-12);i<bars.length;i++){const c=bars[i];if(c.low<p.price-atr*.05&&c.close>p.price){sweeps.push({side:"sell_side_sweep_candidate",level:p.price,pivot_index:p.index,sweep_index:i,confirmed_by_close:true});break;}}}
 const displacement=[];for(let i=2;i<bars.length;i++){const c=bars[i],body=Math.abs(c.close-c.open);if(atr>0&&body>=atr*1.25)displacement.push({index:i,direction:c.close>c.open?"bullish":"bearish",body_atr:Number((body/atr).toFixed(2))});}
 const gaps=[];for(let i=2;i<bars.length;i++){const a=bars[i-2],c=bars[i];if(c.low>a.high)gaps.push({index:i,type:"bullish_fvg_candidate",low:a.high,high:c.low});if(c.high<a.low)gaps.push({index:i,type:"bearish_fvg_candidate",low:c.high,high:a.low});}
 return {status:"derived_from_ohlc",atr:Number(atr.toPrecision(8)),equal_highs:equalHighs,equal_lows:equalLows,sweeps:sweeps.slice(-8),displacement:displacement.slice(-8),fair_value_gaps:gaps.slice(-8),note:"These are OHLC-derived liquidity proxies, not verified resting orders, stop locations, dealer positioning or actual institutional flow."};
}
function marketStructureEvidence(rows:any[]){
 const bars=Array.isArray(rows)?rows.slice(-120):[];
 if(bars.length<30)return {status:"insufficient_data",bias:"unknown",trend:"unknown",bos:null,choch:null,external:{highs:[],lows:[]},internal:{highs:[],lows:[]},premium_discount:"unknown",dealing_range:null,protected_swing:null,liquidity_sweeps:[],fair_value_gaps:[],note:"At least 30 verified OHLC candles are required."};
 const pivot=(left:number,right:number)=>{const highs:any[]=[],lows:any[]=[];for(let i=left;i<bars.length-right;i++){const c=bars[i];if(bars.slice(i-left,i).every(x=>c.high>x.high)&&bars.slice(i+1,i+right+1).every(x=>c.high>=x.high))highs.push({index:i,price:c.high});if(bars.slice(i-left,i).every(x=>c.low<x.low)&&bars.slice(i+1,i+right+1).every(x=>c.low<=x.low))lows.push({index:i,price:c.low});}return {highs,lows};};
 const ext=pivot(2,2),intr=pivot(1,1),h=ext.highs.slice(-3),l=ext.lows.slice(-3),last=bars[bars.length-1],prev=bars[bars.length-2];
 const risingH=h.length>=2&&h[h.length-1].price>h[h.length-2].price,risingL=l.length>=2&&l[l.length-1].price>l[l.length-2].price,fallingH=h.length>=2&&h[h.length-1].price<h[h.length-2].price,fallingL=l.length>=2&&l[l.length-1].price<l[l.length-2].price;
 const swingBias=risingH&&risingL?"bullish":fallingH&&fallingL?"bearish":"range_or_transition";
 // Detect a live directional expansion independently of delayed swing-pivot confirmation.
 // This prevents a fast impulse from being mislabeled as consolidation simply because a new pivot has not formed yet.
 const tr=bars.slice(1).map((c,i)=>Math.max(c.high-c.low,Math.abs(c.high-bars[i].close),Math.abs(c.low-bars[i].close)));
 const atr=tr.slice(-14).reduce((a,b)=>a+b,0)/Math.max(1,tr.slice(-14).length);
 const recent=bars.slice(-6),impulseNet=recent.length?recent[recent.length-1]!.close-recent[0]!.open:0;
 const impulseRange=recent.reduce((a,c)=>a+Math.abs(c.close-c.open),0);
 const directionalBars=recent.filter(c=>impulseNet>=0?c.close>c.open:c.close<c.open).length;
 const directionalShare=recent.length?directionalBars/recent.length:0;
 const impulseAtr=atr>0?Math.abs(impulseNet)/atr:0;
 const bodyEfficiency=impulseRange>0?Math.abs(impulseNet)/impulseRange:0;
 const priorRange=bars.slice(-26,-6),priorHigh=priorRange.length?Math.max(...priorRange.map(c=>c.high)):null,priorLow=priorRange.length?Math.min(...priorRange.map(c=>c.low)):null;
 const impulseBreak=impulseNet>0?priorHigh!==null&&last.close>priorHigh:priorLow!==null&&last.close<priorLow;
 const hasDirectionalExpansion=recent.length>=4&&impulseAtr>=1.35&&directionalShare>=.6&&(impulseBreak||bodyEfficiency>=.62);
 const impulseBias=impulseNet>0?"bullish":"bearish";
 const recentMeanRange=recent.length?recent.reduce((a,c)=>a+(c.high-c.low),0)/recent.length:0;
 const priorMeanRange=priorRange.length?priorRange.reduce((a,c)=>a+(c.high-c.low),0)/priorRange.length:0;
 const compressed=atr>0&&priorMeanRange>0&&recentMeanRange<priorMeanRange*.72&&impulseAtr<.8;
 const bias=hasDirectionalExpansion?impulseBias:swingBias;
 const phase=hasDirectionalExpansion?"directional_expansion":compressed?"consolidation":swingBias==="range_or_transition"?"mixed_transition":"trend_continuation";
 const sh=ext.highs[ext.highs.length-1],sl=ext.lows[ext.lows.length-1],prevSh=ext.highs[ext.highs.length-2],prevSl=ext.lows[ext.lows.length-2];
 const bullishBreak=!!sh&&prev.close<=sh.price&&last.close>sh.price,bearishBreak=!!sl&&prev.close>=sl.price&&last.close<sl.price;
 const bos=bullishBreak?{direction:"bullish",level:sh.price,close:last.close,index:bars.length-1}:bearishBreak?{direction:"bearish",level:sl.price,close:last.close,index:bars.length-1}:null;
 const choch=bias==="bearish"&&bullishBreak?{direction:"bullish",level:sh.price,kind:"potential_reversal"}:bias==="bullish"&&bearishBreak?{direction:"bearish",level:sl.price,kind:"potential_reversal"}:null;
 const recentClose=last.close,rangeHigh=sh?.price,rangeLow=sl?.price,mid=Number.isFinite(rangeHigh)&&Number.isFinite(rangeLow)?(rangeHigh+rangeLow)/2:null;
 const pd=mid===null?"unknown":recentClose>mid?"premium":recentClose<mid?"discount":"equilibrium";
 const protectedSwing=bias==="bullish"&&sl?{side:"low",price:sl.price,index:sl.index}:bias==="bearish"&&sh?{side:"high",price:sh.price,index:sh.index}:null;
 const sweeps:any[]=[];
 for(const p of ext.highs.slice(-10)){for(let i=Math.max(p.index+1,bars.length-10);i<bars.length;i++){const c=bars[i];if(c.high>p.price+atr*.04&&c.close<p.price){sweeps.push({side:"buy_side_liquidity_sweep_candidate",level:p.price,index:i,reclaimed:true});break;}}}
 for(const p of ext.lows.slice(-10)){for(let i=Math.max(p.index+1,bars.length-10);i<bars.length;i++){const c=bars[i];if(c.low<p.price-atr*.04&&c.close>p.price){sweeps.push({side:"sell_side_liquidity_sweep_candidate",level:p.price,index:i,reclaimed:true});break;}}}
 const gaps:any[]=[];for(let i=2;i<bars.length;i++){if(bars[i].low>bars[i-2].high)gaps.push({type:"bullish_fvg_candidate",low:bars[i-2].high,high:bars[i].low,index:i,open:!bars.slice(i+1).some(c=>c.low<=bars[i].low&&c.high>=bars[i-2].high)});if(bars[i].high<bars[i-2].low)gaps.push({type:"bearish_fvg_candidate",low:bars[i].high,high:bars[i-2].low,index:i,open:!bars.slice(i+1).some(c=>c.high>=bars[i].high&&c.low<=bars[i-2].low)});}
 const equal=(pts:any[])=>{const out:any[]=[];for(let i=Math.max(0,pts.length-12);i<pts.length;i++)for(let j=i+1;j<pts.length;j++)if(Math.abs(pts[i].price-pts[j].price)<=Math.max(atr*.12,1e-8)){out.push({level:Number(((pts[i].price+pts[j].price)/2).toPrecision(9)),touches:2,last_index:pts[j].index});break;}return out.slice(-5);};
 return {status:"derived_from_ohlc",bias,phase,trend:phase==="directional_expansion"?(impulseBias+" directional expansion ("+impulseAtr.toFixed(2)+" ATR net move across "+recent.length+" closed candles)") :bias==="bullish"?"higher highs + higher lows":bias==="bearish"?"lower highs + lower lows":phase==="consolidation"?"contracting range / volatility compression":"mixed structure / transition",momentum:{direction:impulseBias,net_move:Number(impulseNet.toPrecision(8)),net_move_atr:Number(impulseAtr.toFixed(2)),directional_candle_share:Number(directionalShare.toFixed(2)),body_efficiency:Number(bodyEfficiency.toFixed(2)),breakout_of_prior_20_bar_range:impulseBreak,has_directional_expansion:hasDirectionalExpansion,range_compression:compressed},bos,choch,external:{highs:h,lows:l},internal:{highs:intr.highs.slice(-4),lows:intr.lows.slice(-4)},protected_swing:protectedSwing,dealing_range:mid===null?null:{high:rangeHigh,low:rangeLow,equilibrium:mid},premium_discount:pd,liquidity_pools:{equal_highs:equal(ext.highs),equal_lows:equal(ext.lows)},liquidity_sweeps:sweeps.slice(-5),fair_value_gaps:gaps.filter(g=>g.open).slice(-5),last_close:last.close,atr,note:"Structure, sweeps, equal highs/lows and FVGs are algorithmic OHLC interpretations, not direct order-book or institutional-flow observations."};
}
const SD_SCHEMA:any={type:"OBJECT",properties:{symbol:{type:"STRING"},timeframe:{type:"STRING"},market_structure:{type:"STRING",enum:["Bullish","Bearish","Consolidation","Transition"]},bias:{type:"STRING",enum:["Long (Demand)","Short (Supply)","Wait for Pullback"]},confidence:{type:"INTEGER"},entry_price:{type:"NUMBER"},stop_loss:{type:"NUMBER"},tp1:{type:"NUMBER"},tp2:{type:"NUMBER"},risk_reward:{type:"STRING"},why_we_take_trade:{type:"ARRAY",items:{type:"STRING"}},invalidation_rule:{type:"STRING"},voice_script:{type:"STRING"},zones:{type:"ARRAY",items:{type:"OBJECT",properties:{id:{type:"STRING"},type:{type:"STRING",enum:["demand","supply"]},pattern:{type:"STRING",enum:["DBR","RBD","RBR","DBD"]},freshness:{type:"STRING",enum:["Fresh (Untested)","Tested Once","Mitigated"]},strength_score:{type:"INTEGER"},proximal_price:{type:"NUMBER"},distal_price:{type:"NUMBER"},start_bar_ratio:{type:"NUMBER"},end_bar_ratio:{type:"NUMBER"},reason:{type:"STRING"}},required:["id","type","pattern","freshness","strength_score","proximal_price","distal_price","start_bar_ratio","end_bar_ratio","reason"]}}},required:["symbol","timeframe","market_structure","bias","confidence","entry_price","stop_loss","tp1","tp2","risk_reward","why_we_take_trade","invalidation_rule","voice_script","zones"]};

type BiquoteTick={symbol?:string;bid?:number;ask?:number;mid?:number;timestamp?:string|number;quoteAgeSeconds?:number;stale?:boolean;marketState?:string;source?:string};
function biquoteTimestamp(value:any):number|null{
 if(value===null||value===undefined||value==="")return null;
 const n=Number(value);if(Number.isFinite(n)&&n>0)return n<1e12?n*1000:n;
 const parsed=Date.parse(String(value));return Number.isFinite(parsed)?parsed:null;
}
async function fetchBiquoteMarket(symbol:string){
 const normalized=String(symbol||"").toUpperCase();
 if(!/^[A-Z0-9._-]{3,24}$/.test(normalized))throw Error("Invalid symbol.");
 const [quoteResponse,historyResponse]=await Promise.all([
  fetch("https://biquote.io/api/"+encodeURIComponent(normalized)+"?allowStale=false",{headers:{Accept:"application/json"}}),
  fetch("https://biquote.io/api/"+encodeURIComponent(normalized)+"/history?count=60",{headers:{Accept:"application/json"}})
 ]);
 const quotePayload:any=await quoteResponse.json().catch(()=>({}));
 if(!quoteResponse.ok)throw Error(quotePayload.message||quotePayload.error||"biquote quote unavailable ("+quoteResponse.status+").");
 const tick:BiquoteTick=quotePayload.tick||quotePayload.data||quotePayload;
 const bid=Number(tick.bid),ask=Number(tick.ask),mid=Number(tick.mid||((bid+ask)/2));
 if(!Number.isFinite(bid)||!Number.isFinite(ask)||!Number.isFinite(mid)||bid<=0||ask<bid||mid<=0)throw Error("biquote returned an invalid bid/ask quote.");
 const ts=biquoteTimestamp(tick.timestamp),reportedAge=Number(tick.quoteAgeSeconds);
 const age=Number.isFinite(reportedAge)&&reportedAge>=0?reportedAge:(ts===null?null:Math.max(0,(Date.now()-ts)/1000));
 if(tick.stale===true||age===null||age>300)throw Error("biquote quote is stale or has no verifiable timestamp.");
 let history:any[]=[];
 if(historyResponse.ok){const hp:any=await historyResponse.json().catch(()=>[]);history=Array.isArray(hp)?hp:(Array.isArray(hp.ticks)?hp.ticks:Array.isArray(hp.items)?hp.items:[]);}
 const mids=history.map((x:any)=>{const b=Number(x.bid),a=Number(x.ask),m=Number(x.mid||((b+a)/2));return Number.isFinite(m)&&m>0?m:null;}).filter((x:any)=>x!==null) as number[];
 let upticks=0,downticks=0,unchanged=0;
 for(let i=1;i<mids.length;i++){if(mids[i]!>mids[i-1]!)upticks++;else if(mids[i]!<mids[i-1]!)downticks++;else unchanged++;}
 const moves=upticks+downticks,score=moves?Math.round(50+50*(upticks-downticks)/moves):50;
 return {status:"live",provider:"biquote MT5-sourced indicative quotes",symbol:normalized,bid,ask,mid,spread:Number((ask-bid).toPrecision(10)),spread_bps:Number(((ask-bid)/mid*10000).toFixed(3)),timestamp_utc:ts===null?null:new Date(ts).toISOString(),quote_age_seconds:Number(age.toFixed(1)),market_state:tick.marketState||"unknown",history_ticks:mids.length,quote_upticks:upticks,quote_downticks:downticks,unchanged_quotes:unchanged,quote_momentum_proxy:score>=62?"upward_quote_pressure":score<=38?"downward_quote_pressure":"mixed_quote_pressure",quote_momentum_score:score,history_status:history.length?"available":"unavailable",interpretation:"Bid/ask quote movement proxy only. This is not executed-trade aggressor delta, full depth-of-market, hidden liquidity or proof of institutional orders.",retrieved_at_utc:new Date().toISOString()};
}
async function biquoteMarketRoute(url:URL){
 const symbol=String(url.searchParams.get("symbol")||"XAUUSD").toUpperCase();
 try{return json(await fetchBiquoteMarket(symbol));}
 catch(e){return json({status:"unavailable",provider:"biquote",symbol,error:e instanceof Error?e.message:"biquote feed unavailable",retrieved_at_utc:new Date().toISOString()},502);}
}

async function sd(req:Request,env:Env){
 const b:any=await req.json().catch(()=>null);if(!b)return json({error:"JSON body required."},400);
 const symbol=String(b.symbol||"XAUUSD").toUpperCase(),tf=String(b.timeframe||"H1").toUpperCase();
 if(!/^[A-Z0-9._-]{3,24}$/.test(symbol)||!["M5","M15","M30","H1","H4","D1"].includes(tf))return json({error:"Invalid symbol or timeframe."},400);
 const mode:string="institutional";
 const intervalMap:Record<string,string>={M5:"5min",M15:"15min",M30:"30min",H1:"1h",H4:"4h",D1:"1day"};
 if(!env.TWELVE_DATA_API_KEY&&!env.FINNHUB_API_KEY)return json({error:"No live market-data provider is configured. Eric will not analyze browser-supplied or simulated candles."},503);
 let candles:LiveCandleSet,price:number,primaryQuoteSource="Twelve Data",latestCandleAgeSeconds=0,candleAgeSeconds=0,quote:any,liveRows!:LiveCandleSet;
 try{
  const [rows,priceResponse]=await Promise.all([
   fetchLiveCandles(env,symbol,intervalMap[tf]!,100,true),
   fetchLiveQuote(env,symbol)
  ]);
  liveRows=rows;quote=priceResponse;primaryQuoteSource=String(quote.source||"Twelve Data");
  candleAgeSeconds=Math.max(0,(Date.now()-Date.parse(String(liveRows.feedTimestamp||"")))/1000);
  if(!Number.isFinite(Number(quote.price))||Number(quote.price)<=0||quote.stale||liveRows.feedStale)throw new Error("Fresh verified live candles and quote are required.");
  const candleSnapshotMaxAge=cacheTtl(intervalMap[tf]!)*1.5+30;
  if(!Number.isFinite(candleAgeSeconds)||candleAgeSeconds>candleSnapshotMaxAge)throw new Error("OHLC snapshot is "+(Number.isFinite(candleAgeSeconds)?Math.round(candleAgeSeconds):"unknown")+" seconds old; allowed cache age for "+tf+" is "+Math.round(candleSnapshotMaxAge)+" seconds.");
  if(primaryQuoteSource!==liveRows.feedSource)throw new Error("Live quote source ("+primaryQuoteSource+") does not match OHLC source ("+liveRows.feedSource+"). Cross-feed prices cannot validate one trade plan.");
  const latestBarTime=Date.parse(String(liveRows.at(-1)?.datetime||""));
  latestCandleAgeSeconds=(Date.now()-latestBarTime)/1000;
  const timeframeSeconds:Record<string,number>={M5:300,M15:900,M30:1800,H1:3600,H4:14400,D1:86400};
  if(!Number.isFinite(latestCandleAgeSeconds)||latestCandleAgeSeconds<0||latestCandleAgeSeconds>timeframeSeconds[tf]!*2.5)throw new Error("Latest "+tf+" candle is too old to represent the current market ("+(Number.isFinite(latestCandleAgeSeconds)?Math.round(latestCandleAgeSeconds):"unknown")+" seconds old). No signal was published.");
  candles=sliceLiveCandleSet(liveRows,-100);price=Number(quote.price);
 }catch(e){const diagnostics={quote_source:quote?.source||null,quote_stale:quote?.stale??null,quote_timestamp_utc:quote?.timestamp||null,candle_source:liveRows?.feedSource||null,candle_stale:liveRows?.feedStale??null,candle_count:liveRows?.length??0,candle_snapshot_age_seconds:Number.isFinite(candleAgeSeconds)?Number(candleAgeSeconds.toFixed(1)):null,latest_candle_time:liveRows?.at(-1)?.datetime||null,candle_fetch_error:liveRows?.feedError||(e instanceof Error?e.message:"Unknown candle fetch failure"),verification_error:e instanceof Error?e.message:"feed unavailable",requested_interval:intervalMap[tf]};return json({error:"Live market verification failed for "+symbol+" "+tf+": "+(e instanceof Error?e.message:"feed unavailable")+". No browser-supplied candles were used.",diagnostics},503);}
 if(candles.feedStale)return json({symbol,timeframe:tf,signal:"WAIT",bias:"Wait for Pullback",confidence:0,entry_price:0,stop_loss:0,tp1:0,tp2:0,risk_reward:"—",zones:[],reasons:["Cached candles are available for display only. Stale data cannot generate a trade signal."],summary:"WAIT — stale market data.",execution:"ANALYSIS_ONLY",market_data_source:candles.feedSource,feed_status:"stale"},200);
 if(candles.length<30)return json({symbol,timeframe:tf,signal:"WAIT",bias:"Wait for Pullback",confidence:0,entry_price:0,stop_loss:0,tp1:0,tp2:0,risk_reward:"—",zones:[],reasons:["Twelve Data returned fewer than 30 valid live candles. No setup was generated."],summary:"WAIT — insufficient verified live OHLC data.",execution:"ANALYSIS_ONLY",market_data_source:"Twelve Data"},200);
 // Institutional analyzer continues into the full multi-timeframe validation below.
 const higher:any={},timeframeFetchStatus:any={};
 if(mode!=="standard"){
  const tfRequests:[string,string][]=[["H4","4h"],["H1","1h"],["M15","15min"],["M5","5min"]];
  const results=await Promise.all(tfRequests.map(async([name,interval])=>{
   if(name===tf)return [name,candles,null] as const;
   try{
    const rows=await fetchLiveCandles(env,symbol,interval,100);
    const snapshotAge=(Date.now()-Date.parse(String(rows.feedTimestamp||"")))/1000;
    const candleTime=Date.parse(String(rows.at(-1)?.datetime||"").replace(" ","T")+"Z");
    const candleAge=(Date.now()-candleTime)/1000;
    const seconds:Record<string,number>={H4:14400,H1:3600,M15:900,M5:300};
    const intervalByName:Record<string,string>={H4:"4h",H1:"1h",M15:"15min",M5:"5min"};
    const snapshotMaxAge=cacheTtl(intervalByName[name]!)*1.5+30;
    const invalid=rows.feedStale||rows.length<20||!Number.isFinite(snapshotAge)||snapshotAge>snapshotMaxAge||!Number.isFinite(candleAge)||candleAge< -30||candleAge>seconds[name]!*2.5;
    return [name,invalid?[]:rows.slice(-100),invalid?"stale_or_invalid_snapshot":null] as const;
   }catch(e){return [name,[],e instanceof Error?e.message:"provider_request_failed"] as const;}
  }));
  for(const [name,rows,error] of results){if(rows.length)higher[name]=rows;timeframeFetchStatus[name]={status:error?"unavailable":rows.length>=20?"verified":"insufficient_history",candles:rows.length,error};}
  
 }
 if(mode==="scalping"&&(!["M5","M15"].includes(tf)||!higher.H1||higher.H1.length<20||!higher.H4||higher.H4.length<20))return json({symbol,timeframe:tf,signal:"WAIT",bias:"Wait for Pullback",confidence:0,entry_price:0,stop_loss:0,tp1:0,tp2:0,risk_reward:"—",zones:[],reasons:["Institutional scalping requires M5 or M15 entry candles plus at least 20 verified H1 and H4 candles. No setup was generated."],summary:"WAIT — multi-timeframe evidence is incomplete.",execution:"ANALYSIS_ONLY",analysis_mode:mode},200);
 if(candles.length<30||price===null)return json({symbol,timeframe:tf,signal:"WAIT",bias:"Wait for Pullback",confidence:0,entry_price:0,stop_loss:0,tp1:0,tp2:0,risk_reward:"—",zones:[],reasons:["At least 30 verified live candles and a current live price are required. No setup was generated."],summary:"WAIT — verified live market evidence is incomplete.",execution:"ANALYSIS_ONLY"},200);
 const learningSegments:any[]=[];
 const learningContext={status:learningSegments.some(g=>g.samples>=30)?"historical_sample_available":"insufficient_historical_sample",segments:learningSegments.map(g=>({timeframe:g.timeframe,setup_model:g.setup_model,samples:g.samples,wins:g.wins,losses:g.losses,win_rate_pct:g.win_rate_pct,average_r:g.average_r,decision:g.decision})),policy:"Descriptive evidence only. Do not alter setup rules, thresholds or risk automatically."};
 const liquidityContext:any={entry:liquidityEvidence(candles),timeframes:{}};for(const name of ["H4","H1","M15","M5"])if(higher[name]?.length)liquidityContext.timeframes[name]=liquidityEvidence(higher[name]);
 const entryStructure=marketStructureEvidence(candles);
 const timeframeFetchStatusSnapshot=timeframeFetchStatus;
 const anylaserDetectedZones=detectAnyLaserZones(candles.map((c:any)=>({time:String(c.datetime||c.time||""),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:c.volume==null?undefined:Number(c.volume)})));
 const newsContext=typeof b.newsContext==="string"?b.newsContext.slice(0,2500):"No separately verified News IQ context supplied.";

 const parts:any[]=[];if(b.imageBase64){if(typeof b.imageBase64!=="string"||b.imageBase64.length>11200000)return json({error:"Image too large."},413);parts.push({inline_data:{mime_type:String(b.mimeType||"image/png"),data:b.imageBase64}});}
 const modeGuide=mode==="scalping"?"INSTITUTIONAL SCALPING MODE: use M5/M15 candles only for precise entry timing, and align direction with the supplied H1 and H4 structure and zones. Reject counter-trend scalps unless a confirmed structure shift is visible. Prioritize fresh, compact RBR/DBR demand or RBD/DBD supply, liquidity sweep followed by decisive displacement, return to proximal/mitigation area, and a confirmed M5/M15 engulfing or break-and-retest trigger. Require spread-aware room to target, minimum 1:2.5 reward/risk and a clear invalidation. If H1 and H4 conflict, the zone is mitigated, no trigger closes, or price has already departed, return WAIT. Multi-timeframe candles H4/H1 for structure and M15/M5 for entry/liquidity context: "+JSON.stringify(higher)+". ":"";
 const modeGuideStandard=mode==="standard"?"STANDARD S&D MODE: identify clear supply/demand bases and displacement with conservative confirmation; do not force the advanced named Academy entry models. ":"";
 parts.push({text:"Analyze "+symbol+" "+tf+" using only verified live price "+price+" and supplied OHLC candles, oldest to newest: "+JSON.stringify(candles)+". Deterministic Anylaser classic S&D zone candidates from the server-side detector: "+JSON.stringify(anylaserDetectedZones)+". Treat this detector output as evidence to assess, not an instruction to force a trade. Supplied News IQ context (unverified unless timestamp/source are present): "+newsContext+". Never let stale or unverified news override verified price/structure. Identify classic Rally-Base-Rally (RBR) and Drop-Base-Rally (DBR) demand zones, and Rally-Base-Drop (RBD) and Drop-Base-Drop (DBD) supply zones. A valid base is compact (normally 1-5 candles), has overlapping/tight ranges, and is followed by decisive displacement. Measure departure against ATR. Define demand proximal as the highest base-body edge and distal as the lowest base wick; define supply proximal as the lowest base-body edge and distal as the highest base wick. Give exact start_bar_ratio and end_bar_ratio normalized from 0 to 1 against the supplied candle array. Grade freshness from candles after formation: Fresh (Untested), Tested Once, or Mitigated. Reject zones with multiple returns, weak departure, oversized bases, malformed bounds or no clear leg-base-leg pattern. Determine structure from confirmed swing highs/lows and recent closes. Liquidity sweeps may only be described as OHLC proxies; never claim to see resting orders or institutional fills. Prefer trades only when structure supports zone direction, price returns to or is inside a fresh zone, a clear confirmation candle exists, stop is beyond distal edge with a volatility buffer, target is before the next opposing zone or meaningful swing, and reward/risk is at least 1:2.5. If price is far from the zone, the zone is mitigated, confirmation is absent or evidence conflicts, choose Wait for Pullback and set trade levels to zero. Explain evidence and invalidation clearly. Confidence is evidence quality, not win probability. Never invent levels. "+modeGuide+modeGuideStandard+" Verified multi-timeframe context (H4/H1/M15/M5): "+JSON.stringify(higher)+"."});
 const raw=await ai(env,[{role:"user",parts}],"You are Eric, Patwin AI institutional Supply & Demand research analyst. Use only verified server-fetched OHLC and live quote. Analyze H4/H1 structure, M15 location and M5 trigger; identify compact RBR/DBR demand and RBD/DBD supply, displacement, freshness, liquidity sweep candidates, FVG candidates, candle pressure proxies and premium/discount context. Explicitly separate observed facts from OHLC-derived interpretations. Do not call OHLC proxies actual order flow. Grade zones and explain exact evidence, invalidation and missing timeframes. Require a valid standard S&D base and displacement, a fresh or once-tested zone, a closed-candle retest/rejection for an active setup, and at least 1:2.5 reward/risk. Multi-timeframe structure, BOS, liquidity sweep, FVG and premium/discount are supporting context, not mandatory zone qualification gates. If evidence is incomplete, price is not at the zone, the zone is mitigated or reward/risk is below 1:2.5, return Wait for Pullback with zero executable levels. Confidence is evidence strength, never win probability. Never invent levels. Include voice_script: a calm, concise 2–3 sentence Eric voice briefing stating the decision, strongest S&D evidence and key invalidation/wait condition. Return schema JSON.",SD_SCHEMA);
 let d:any;try{d=JSON.parse(raw)}catch{return json({error:"Invalid structured analysis."},502)}
 const deterministicZoneScan=scanLiveSupplyDemand(candles,price,symbol,tf,Object.fromEntries(Object.entries(higher).map(([name,rows]:any)=>[name,marketStructureEvidence(rows)])));
 const institutionalZoneFramework=evaluateInstitutionalZoneFramework(candles,higher,price);
 d.institutional_zone_framework=institutionalZoneFramework;
 const institutionalActivity=analyzeInstitutionalActivity(candles);
 d.institutional_activity=institutionalActivity;
 d.ohlc_zone_scan={status:deterministicZoneScan.setup_status||"SCANNED",diagnostics:deterministicZoneScan.zone_validation_diagnostics||null,reasons:deterministicZoneScan.reasons||[],forming_candle:deterministicZoneScan.forming_candle||null,zone_strength_score:deterministicZoneScan.zone_strength_score??deterministicZoneScan.confidence??null,plan_levels_status:deterministicZoneScan.plan_levels_status||"NOT_RETURNED",plan_status:deterministicZoneScan.plan_status||"NOT_RETURNED",validation_gates:deterministicZoneScan.validation_gates||[],failed_validation_gates:deterministicZoneScan.failed_validation_gates||[]};
 d.confidence=Math.max(0,Math.min(100,Number(d.confidence)||0));
 d.voice_script=typeof d.voice_script==="string"?d.voice_script.slice(0,900):"Eric AI: "+String(d.signal||"WAIT")+". "+String(d.summary||"Wait for a validated standard Supply & Demand setup.")+" No outcome is guaranteed.";
 // Server-side closed-candle structure overrides the model free-form regime label.
 d.market_structure=entryStructure.bias==="bullish"?"Bullish":entryStructure.bias==="bearish"?"Bearish":entryStructure.phase==="consolidation"?"Consolidation":"Transition";
 d.market_phase=entryStructure.phase;
 d.market_momentum=entryStructure.momentum||null;
 const hi=Math.max(...candles.map((c:any)=>c.high)),lo=Math.min(...candles.map((c:any)=>c.low));
 const validZones=(Array.isArray(d.zones)?d.zones:[]).filter((z:any)=>{
  const proximal=Number(z.proximal_price),distal=Number(z.distal_price),sr=Number(z.start_bar_ratio),er=Number(z.end_bar_ratio),score=Number(z.strength_score);
  if(!Number.isFinite(proximal)||!Number.isFinite(distal)||proximal<=0||distal<=0||proximal===distal||!Number.isFinite(sr)||!Number.isFinite(er)||sr<0||er>1||er<=sr||score<75)return false;const expectedPattern=z.type==="demand"?["DBR","RBR"]:["RBD","DBD"];if(!expectedPattern.includes(String(z.pattern)))return false;
  const low=Math.min(proximal,distal),high=Math.max(proximal,distal);if(low<lo||high>hi)return false;
  const si=Math.floor(sr*(candles.length-1)),ei=Math.floor(er*(candles.length-1));if(si<1||ei<=si||ei>=candles.length-2)return false;
  const base=candles.slice(si,ei+1);if(!base.length||!base.some((c:any)=>c.high>=low&&c.low<=high))return false;
  const atr=atrAt(candles,ei,14);if(!(atr>0)||high-low>atr*2.2)return false;
  const after=candles.slice(ei+1,Math.min(candles.length,ei+4));
  const departure=z.type==="demand"?Math.max(...after.map((c:any)=>c.close))-high:low-Math.min(...after.map((c:any)=>c.close));
  if(after.length<2||departure<atr*1.2)return false;
  const touches=candles.slice(ei+1).filter((c:any)=>c.high>=low&&c.low<=high).length;
  z.freshness=touches===0?"Fresh (Untested)":touches===1?"Tested Once":"Mitigated";
  z.retest_count=touches;z.zone_width=Number((high-low).toPrecision(8));
  return touches<=1;
 }).sort((a:any,b:any)=>Number(b.strength_score)-Number(a.strength_score)).slice(0,2);
 const engineZones=anylaserDetectedZones.map((z:any)=>{const index=Math.max(0,candles.findIndex((c:any)=>String(c.datetime||c.time||"")===z.formedAt));return {id:z.id,type:z.type.toLowerCase(),pattern:z.pattern,freshness:z.freshness==="FRESH"?"Fresh (Untested)":z.freshness==="TESTED_ONCE"?"Tested Once":"Mitigated",strength_score:z.score,proximal_price:z.proximal,distal_price:z.distal,start_bar_ratio:index/Math.max(1,candles.length-1),end_bar_ratio:Math.min(1,(index+1)/Math.max(1,candles.length-1)),reason:z.reasons.join("; "),anylaser_source:"deterministic_ohlc_engine",touches:z.touches,has_bos:z.hasBOS,has_fvg:z.hasFVG,has_sweep:z.hasSweep,zone_location:z.zoneLocation};});
 const mergedZones=[...validZones,...(Array.isArray(deterministicZoneScan.zones)?deterministicZoneScan.zones:[]),...engineZones];
 // Merge overlapping zones from Gemini and the deterministic OHLC scanner. Keep the strongest representative.
 const dedupedZones:any[]=[];
 for(const zone of mergedZones.sort((a:any,b:any)=>Number(b.strength_score||0)-Number(a.strength_score||0))){
  const zl=Math.min(Number(zone.proximal_price),Number(zone.distal_price)),zh=Math.max(Number(zone.proximal_price),Number(zone.distal_price));
  if(!Number.isFinite(zl)||!Number.isFinite(zh)||zh<=zl)continue;
  const duplicate=dedupedZones.some((kept:any)=>{
   if(kept.type!==zone.type)return false;
   const kl=Math.min(Number(kept.proximal_price),Number(kept.distal_price)),kh=Math.max(Number(kept.proximal_price),Number(kept.distal_price));
   const overlap=Math.max(0,Math.min(zh,kh)-Math.max(zl,kl)),smaller=Math.min(zh-zl,kh-kl);
   const midpointDistance=Math.abs((zl+zh)/2-(kl+kh)/2);
   const tolerance=Math.max(atrAt(candles,candles.length-1,14)*0.12,Math.min(zh-zl,kh-kl)*0.25);
   return (smaller>0&&overlap/smaller>=0.6)||midpointDistance<=tolerance;
  });
  if(!duplicate)dedupedZones.push(zone);
 }
 d.zones=dedupedZones.filter((zone:any)=>Number(zone.strength_score)>=75&&zone.freshness!=="Mitigated").slice(0,2);
 const liquidityByTf:any={};for(const name of ["H4","H1","M15","M5"])if(higher[name]?.length)liquidityByTf[name]=liquidityEvidence(higher[name]);const entryLiquidity=liquidityEvidence(candles);
 const bias=String(d.bias||"");
 const side=bias.startsWith("Long")?"BUY":bias.startsWith("Short")?"SELL":"WAIT";
 const entry=Number(d.entry_price),stop=Number(d.stop_loss),tp=Number(d.tp1);
 const alignedZone=dedupedZones.find((z:any)=>side==="BUY"?z.type==="demand":side==="SELL"?z.type==="supply":false);
 const zlo=alignedZone?Math.min(Number(alignedZone.proximal_price),Number(alignedZone.distal_price)):0;
 const zhi=alignedZone?Math.max(Number(alignedZone.proximal_price),Number(alignedZone.distal_price)):0;
 const atrNow=atrAt(candles,candles.length-1,14);
 const nearZone=!!alignedZone&&price>=zlo-atrNow*.15&&price<=zhi+atrNow*.15;
 const directionValid=side==="BUY"?stop>0&&stop<entry&&tp>entry:side==="SELL"?stop>entry&&tp<entry:false;
 const rr=directionValid&&Math.abs(entry-stop)>0?Math.abs(tp-entry)/Math.abs(entry-stop):0;
 const entryInsideZone=!!alignedZone&&entry>=zlo-atrNow*.15&&entry<=zhi+atrNow*.15;
 const stopBeyondDistal=!!alignedZone&&(side==="BUY"?stop<Math.min(Number(alignedZone.proximal_price),Number(alignedZone.distal_price)):side==="SELL"?stop>Math.max(Number(alignedZone.proximal_price),Number(alignedZone.distal_price)):false);
 const htfTrend=(rows:any[])=>marketStructureEvidence(rows).bias;
 const h1Bias=htfTrend(higher.H1),h4Bias=htfTrend(higher.H4),m15Bias=htfTrend(higher.M15),m5Bias=htfTrend(higher.M5);
 const institutionalTimeframesReady=["H4","H1","M15","M5"].every(name=>timeframeFetchStatus[name]?.status==="verified");
 const timeframeContext:any={H4:h4Bias,H1:h1Bias,M15:m15Bias,M5:m5Bias,entry_timeframe:tf,all_four_verified:institutionalTimeframesReady,alignment:h1Bias===h4Bias&&h1Bias!=="unknown"?"H4/H1 aligned":"Mixed or incomplete"};
 const htfAligned=side==="BUY"?h1Bias==="bullish"&&h4Bias==="bullish":side==="SELL"?h1Bias==="bearish"&&h4Bias==="bearish":false;
 const expectedSweep=side==="BUY"?"sell_side_sweep_candidate":side==="SELL"?"buy_side_sweep_candidate":"",expectedDisplacement=side==="BUY"?"bullish":"bearish";
 const recentSweep=entryLiquidity.sweeps.some((x:any)=>x.side===expectedSweep&&Number(x.sweep_index)>=candles.length-12);
 const postSweepDisplacement=entryLiquidity.displacement.some((x:any)=>x.direction===expectedDisplacement&&entryLiquidity.sweeps.some((sw:any)=>sw.side===expectedSweep&&Number(x.index)>Number(sw.sweep_index)));
 const m5Liquidity=higher.M5?.length?liquidityEvidence(higher.M5):null;
 const m5Sweep=!!m5Liquidity?.sweeps?.some((x:any)=>x.side===expectedSweep&&Number(x.sweep_index)>=(higher.M5.length-12));
 const m5Displacement=!!m5Liquidity?.displacement?.some((x:any)=>x.direction===expectedDisplacement&&m5Liquidity.sweeps.some((sw:any)=>sw.side===expectedSweep&&Number(x.index)>Number(sw.sweep_index)));
 const m15Aligned=side==="BUY"?m15Bias!=="bearish":side==="SELL"?m15Bias!=="bullish":false;
 const m5TriggerConfirmed=m5Sweep&&m5Displacement;
 const localStructureAligned=side==="BUY"?entryStructure.bias==="bullish"||entryStructure.bos?.direction==="bullish":side==="SELL"?entryStructure.bias==="bearish"||entryStructure.bos?.direction==="bearish":false;
 const liquidityConfirmed=mode==="standard"||(m5TriggerConfirmed&&recentSweep&&postSweepDisplacement);
 const aiExecutionEvidenceScore=(alignedZone?20:0)+(entryInsideZone?20:0)+(directionValid?10:0)+(stopBeyondDistal?10:0)+(rr>=2.5?20:0)+(deterministicZoneScan.setup_status==="CONFIRMED"?20:0);d.ai_execution_evidence_score=aiExecutionEvidenceScore;d.evidence_score=aiExecutionEvidenceScore;d.confidence=Math.min(Math.max(0,Math.min(100,Number(d.confidence)||0)),aiExecutionEvidenceScore);const setupQualified=side!=="WAIT"&&d.confidence>=65&&!!alignedZone&&entryInsideZone&&directionValid&&stopBeyondDistal&&rr>=2.5&&entry>=lo&&entry<=hi&&deterministicZoneScan.setup_status==="CONFIRMED";
 const qualified=setupQualified&&nearZone;
 d.analysis_mode=mode;
 const aiTradeReasons=Array.isArray(d.why_we_take_trade)?d.why_we_take_trade.filter((x:any)=>typeof x==="string"):[];
 // Preserve Eric's candle-based research narrative separately from the deterministic execution verdict.
 // These are interpretations, not verified order-book facts or permission to trade.
 d.ai_reasoning=aiTradeReasons;
 d.ai_reasoning_label="ERIC AI RESEARCH READ — OHLC-based interpretation; not an execution confirmation";
 const reasons:string[]=[];
 if(mode==="scalping"&&!htfAligned)reasons.push("H1 and H4 directional context do not both align with the proposed scalp. Wait for alignment.");if(!institutionalTimeframesReady)reasons.push("Institutional analysis requires fresh, verified H4, H1, M15 and M5 candles; at least one timeframe is missing, stale or invalid.");if(!m15Aligned)reasons.push("M15 structure conflicts with the proposed direction or is unavailable.");if(deterministicZoneScan.setup_status!=="CONFIRMED")reasons.push("A standard S&D zone retest and closed-candle rejection has not yet been confirmed.");
 if(!alignedZone&&!(deterministicZoneScan.zones||[]).length)reasons.push("No verified fresh zone of the required direction survived candle-by-candle validation.");else if(!alignedZone)reasons.push("A deterministic OHLC zone candidate was found and shown as a conditional research zone, but it has not passed every execution gate.");if(!localStructureAligned)reasons.push("Entry-timeframe swing structure is mixed; retained as supporting context, not a mandatory S&D zone filter.");if(mode!=="standard"&&!recentSweep)reasons.push("No recent liquidity sweep was detected; this is a missing confluence, not a rejection of a valid standard S&D zone.");if(mode!=="standard"&&recentSweep&&!postSweepDisplacement)reasons.push("No post-sweep displacement was detected; this is supporting context only.");
 if(alignedZone&&!entryInsideZone)reasons.push("The proposed entry is outside the validated zone; no limit setup is published.");
 if(!directionValid)reasons.push("AI entry, stop and target failed directional price validation.");
 if(directionValid&&rr<2.5)reasons.push("Risk-to-reward is below the 1:2.5 target required by this analysis profile.");
 d.why_we_take_trade=aiTradeReasons;
 d.research_bias=side;
 // Keep the model's richer explanation visible even when the deterministic gates correctly say WAIT.
 d.ai_market_context={market_structure:d.market_structure,bias:d.bias,entry_timeframe:tf,h1_bias:h1Bias,h4_bias:h4Bias,m15_bias:m15Bias,m5_bias:m5Bias,liquidity_interpretation:"OHLC-derived sweep and displacement candidates only; no direct order-book access.",zone_candidates:validZones.slice(0,3).map((z:any)=>({type:z.type,pattern:z.pattern,freshness:z.freshness,proximal_price:z.proximal_price,distal_price:z.distal_price,strength_score:z.strength_score,reason:z.reason})),institutional_zone_framework:institutionalZoneFramework};
 const deterministicRR=Number(String(deterministicZoneScan.risk_reward||"").split(":")[1]);
 const deterministicPlanStatus=String(deterministicZoneScan.plan_status||"");
 const deterministicLevelsStatus=String(deterministicZoneScan.plan_levels_status||"");
 const deterministicPlanHasLevels=Number(deterministicZoneScan.entry_price)>0&&Number(deterministicZoneScan.stop_loss)>0&&Number(deterministicZoneScan.tp1)>0&&Number.isFinite(deterministicRR)&&deterministicRR>=2.5;
 // The scanner's real statuses are PENDING_* / ZONE TESTED_*; the old wrapper only
 // accepted obsolete CONDITIONAL PLAN / WATCHLIST PLAN labels and silently discarded valid levels.
 const deterministicPlanStatusAllowsLevels=deterministicPlanStatus.startsWith("PENDING ")||deterministicPlanStatus.startsWith("ZONE TESTED ")||deterministicPlanStatus.startsWith("CONFIRMED ENTRY")||deterministicLevelsStatus==="PENDING_VALIDATION"||deterministicLevelsStatus==="WATCHLIST_ONLY_STRUCTURE";
 const deterministicPendingPlan=deterministicPlanHasLevels&&deterministicPlanStatusAllowsLevels?{direction:deterministicZoneScan.setup_signal,entry:Number(deterministicZoneScan.entry_price),stop_loss:Number(deterministicZoneScan.stop_loss),tp1:Number(deterministicZoneScan.tp1),tp2:Number(deterministicZoneScan.tp2)>0?Number(deterministicZoneScan.tp2):null,risk_reward:deterministicZoneScan.risk_reward,zone:deterministicZoneScan.zones?.[0]?{type:deterministicZoneScan.zones[0].type,proximal_price:deterministicZoneScan.zones[0].proximal_price,distal_price:deterministicZoneScan.zones[0].distal_price,freshness:deterministicZoneScan.zones[0].freshness}:null,status:"CONDITIONAL_NOT_VALIDATED",approved:false,activation_required:deterministicZoneScan.confirmation_rule||"Wait for the stated closed-candle and structure confirmation before considering entry.",source:"Deterministic OHLC zone scan"}:null;
 d.research_plan=deterministicPendingPlan;
 if(deterministicPendingPlan)d.research_bias=deterministicPendingPlan.direction;
 d.setup_signal=setupQualified?side:deterministicPendingPlan?deterministicPendingPlan.direction:"NONE";
 d.entry_status=setupQualified?(nearZone?"ENTRY_ZONE_ACTIVE":"PENDING_ZONE_RETEST"):deterministicPendingPlan?(deterministicZoneScan.entry_status||"PENDING_LIMIT_PLAN"):"NOT_VALIDATED";
 if(!setupQualified){d.signal="WAIT";d.bias=deterministicPendingPlan?(deterministicPendingPlan.direction==="SELL"?"Pending SELL — conditional":"Pending BUY — conditional"):"No qualified setup";d.entry_price=deterministicPendingPlan?deterministicPendingPlan.entry:0;d.stop_loss=deterministicPendingPlan?deterministicPendingPlan.stop_loss:0;d.tp1=deterministicPendingPlan?deterministicPendingPlan.tp1:0;d.tp2=deterministicPendingPlan?(deterministicPendingPlan.tp2||0):0;d.risk_reward=deterministicPendingPlan?deterministicPendingPlan.risk_reward:"—";d.pending_plan=deterministicPendingPlan;d.plan_status=deterministicPendingPlan?"PENDING "+deterministicPendingPlan.direction+" PLAN — CONDITIONAL, NOT AN ACTIVE TRADE":"NO QUALIFIED TRADE PLAN — SEE FAILED VALIDATION GATES";if(deterministicPendingPlan){d.setup_type=deterministicZoneScan.setup_type||d.setup_type;d.setup_status=deterministicZoneScan.setup_status||"PENDING_LIMIT_PLAN";d.trade_plan_score=Number(deterministicZoneScan.zone_strength_score??deterministicZoneScan.confidence)||null;d.plan_explanation=deterministicZoneScan.plan_explanation||("Conditional "+deterministicPendingPlan.direction+" plan from the validated "+(deterministicPendingPlan.zone?.type||"supply/demand")+" zone. Levels are research-only until the activation conditions pass.");}d.summary=deterministicPendingPlan?"PENDING "+deterministicPendingPlan.direction+" — Eric has calculated a conditional entry, stop and targets from the deterministic OHLC zone scan. This is not an active trade; wait for the stated confirmation and invalidation rules.":"No geometrically valid conditional plan passed the independent OHLC risk checks. Eric will not invent entry, stop or target levels.";d.reasons=[...(reasons.length?reasons:["No complete, risk-validated setup is currently present."]),...(deterministicZoneScan.reasons||[]),...(deterministicZoneScan.validation_gates||[]).filter((g:any)=>!g.passed).map((g:any)=>g.gate+": "+g.reason)]; }
 else if(!nearZone){d.signal="WAIT";d.bias="Wait for Pullback";d.summary=side+" setup validated. Keep it pending until live price returns to the validated "+alignedZone.type+" zone; no entry is active yet.";reasons.push("Valid setup identified, but price has not returned to the entry zone. Wait for the retest; do not chase price.");d.reasons=reasons;}
 else {d.signal=side;d.summary=side+" setup validated at a "+alignedZone.type+" zone. Entry zone is active. Evidence score "+d.confidence+"/100; this is not a probability of profit.";d.reasons=reasons;d.risk_reward="1:"+rr.toFixed(2);}
 d.eric_analysis={signal:d.signal==="BUY"||d.signal==="SELL"?d.signal:"WAIT",confidence:Number(d.confidence)||0,entry:Number(d.entry_price)||0,stop_loss:Number(d.stop_loss)||0,take_profit:Number(d.tp1)||0,risk_reward:String(d.risk_reward||"—"),valid_reasons:Array.isArray(d.reasons)?d.reasons.slice(0,12):[],invalidation:String(d.invalidation_rule||"No valid setup; wait for fresh zone evidence."),voice_script:d.voice_script};
 return json({...d,anylaser_zone_engine:{version:"1.0.0",status:"ANALYZED",method:"classic leg-base-leg Supply & Demand with ATR displacement and lifecycle checks",supporting_context:["BOS","FVG","liquidity sweep","premium/discount"],supporting_context_is_mandatory:false,zones:anylaserDetectedZones},learning_context:learningContext,timeframe_context:timeframeContext,timeframe_fetch_status:timeframeFetchStatusSnapshot,timeframes_checked:Object.keys(higher).filter(k=>higher[k]?.length>=20),market_data_source:candles.feedSource||"verified server-side OHLC provider",market_data_timestamp_utc:new Date().toISOString(),quote_timestamp_utc:quote.timestamp||null,quote_source:quote.source||primaryQuoteSource,quote_age_seconds:Math.max(0,(Date.now()-Date.parse(String(quote.timestamp||"")))/1000),candle_source:candles.feedSource||null,feed_timestamp_utc:candles.feedTimestamp||null,feed_age_seconds:Math.max(0,(Date.now()-Date.parse(String(candles.feedTimestamp||"")))/1000),feed_status:candles.feedStale?"stale":"live",feed_stale:!!candles.feedStale,latest_candle_time:candles.at(-1)?.datetime||null,liquidity_evidence:{entry_timeframe:entryLiquidity,multi_timeframe:liquidityByTf,interpretation:"Liquidity pools and sweeps are inferred from candle highs/lows and closes. OHLC does not expose actual resting orders or order-book depth."},order_flow_evidence:{...analyzeMarketIntelligence(candles),institutional_structure:analyzeInstitutionalStructure(candles)},multi_timeframe_structure_evidence:Object.fromEntries(["H4","H1","M15","M5"].filter(name=>higher[name]?.length).map(name=>[name,marketStructureEvidence(higher[name])])),higher_timeframe_structure:Object.fromEntries(["H4","H1","M15","M5"].filter(name=>higher[name]?.length).map(name=>[name,marketStructureEvidence(higher[name])])),market_structure_evidence:{...entryStructure,entry_timeframe:entryStructure,proposed_direction:side,local_structure_aligned:localStructureAligned,confirmed_recent_sweep:recentSweep,post_sweep_displacement:postSweepDisplacement,m5_sweep_confirmed:m5Sweep,m5_displacement_confirmed:m5Displacement},symbol,timeframe:tf,current_price:price,zone_validation:"OHLC range, compact base, displacement ATR, freshness, complete QM/MPL/engulfing/SNR model, structure alignment and live-price proximity checked",execution:"ANALYSIS_ONLY — no order was placed."});
}
async function geminiTTS(req:Request,env:Env){
 if(!env.GEMINI_API_KEY)return json({error:"Gemini API key is not configured on the Worker."},503);
 const b:any=await req.json().catch(()=>null),text=String(b?.text||"").trim();
 if(!text)return json({error:"Speech text is required."},400);
 if(text.length>6000)return json({error:"Speech text is too long. Send a shorter explanation."},413);
 const model=env.GEMINI_TTS_MODEL||"gemini-2.5-flash-preview-tts",voice="Algenib";
 const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},body:JSON.stringify({contents:[{role:"user",parts:[{text:"Speak this exactly as Eric, a deep, resonant, mature male market analyst. Use clear international English, a confident conversational delivery, steady deliberate pace, calm authority and a warm professional tone. Do not add or omit words.\n\n"+text}]}],generationConfig:{responseModalities:["AUDIO"],speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:voice}},languageCode:"en-US"}}})});
 const d:any=await r.json().catch(()=>({}));
 if(!r.ok)return json({error:"Gemini speech service "+r.status+": "+(d.error?.message||"request failed")},502);
 const encoded=d.candidates?.[0]?.content?.parts?.find((p:any)=>p.inlineData?.data)?.inlineData?.data;
 if(!encoded)return json({error:"Gemini returned no audio. Check that this API key has access to Gemini TTS."},502);
 const raw=Uint8Array.from(atob(encoded),(c)=>c.charCodeAt(0));
 const wav=new Uint8Array(44+raw.length),v=new DataView(wav.buffer);
 const put=(o:number,s:string)=>{for(let i=0;i<s.length;i++)wav[o+i]=s.charCodeAt(i);};
 put(0,"RIFF");v.setUint32(4,36+raw.length,true);put(8,"WAVE");put(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,24000,true);v.setUint32(28,48000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);put(36,"data");v.setUint32(40,raw.length,true);wav.set(raw,44);
 return new Response(wav,{status:200,headers:{"Content-Type":"audio/wav","Cache-Control":"no-store",...CORS}});
}
// Eric Analyst Chat: question-first Gemini reasoning with verified multi-timeframe context and no canned trade-summary fallback.
async function chat(req:Request,env:Env){
 const b:any=await req.json().catch(()=>null);
 if(!b||typeof b.message!=="string"||!b.message.trim())return json({error:"Message required."},400);
 const hist=Array.isArray(b.history)?b.history.slice(-12).filter((m:any)=>m&&["user","assistant"].includes(m.role)&&typeof m.text==="string"&&m.text.trim()).map((m:any)=>({role:m.role==="assistant"?"model":"user",parts:[{text:m.text.slice(0,3000)}]})): [];
 const mc=b.marketContext&&typeof b.marketContext==="object"?b.marketContext:{};
 const cleanRows=(rows:any[])=>rows.slice(-60).filter((c:any)=>c&&[c.open,c.high,c.low,c.close].every((v:any)=>Number.isFinite(Number(v)))).map((c:any)=>({datetime:String(c.datetime||""),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:c.volume==null?undefined:Number(c.volume)}));
 const candles=Array.isArray(mc.candles)?cleanRows(mc.candles):[];
 const tfData=mc.timeframes&&typeof mc.timeframes==="object"?Object.entries(mc.timeframes).filter(([k,v])=>["D1","H4","H1","M15","M5"].includes(k)&&Array.isArray(v)).map(([k,v])=>k+" verified OHLC (oldest to newest): "+JSON.stringify(cleanRows(v as any[]))):[];
 const intelligence={...analyzeMarketIntelligence(candles),institutional_structure:analyzeInstitutionalStructure(candles)};
 const context=[
  "MARKET CONTEXT — use only the supplied evidence.",
  "Selected market: "+String(mc.symbol||"not supplied"),
  "Selected chart timeframe: "+String(mc.timeframe||"not supplied"),
  Number.isFinite(Number(mc.currentPrice))?"Latest supplied price: "+Number(mc.currentPrice):"No verified current price supplied.",
  candles.length?"Selected-timeframe verified OHLC (oldest to newest): "+JSON.stringify(candles):"No selected-timeframe candles supplied.",
  tfData.length?"Additional verified timeframe candles:\n"+tfData.join("\n"):"No additional timeframe candles supplied.",
  "OHLC-derived structure/liquidity diagnostics (heuristics, not proof of resting orders): "+JSON.stringify(intelligence),
  mc.activeSetup?"Current engine setup (a candidate, not automatically the answer): "+JSON.stringify(mc.activeSetup).slice(0,3500):"No current engine setup supplied.",
  b.newsContext?"Verified news context supplied by app: "+String(b.newsContext).slice(0,2000):"No verified news context supplied."
 ].join("\n");
 const system=`You are Eric, the professional trading analyst inside Patwin AI. Apply the combined Anylaser framework: classic Supply & Demand is the location framework; AMD (Accumulation, Manipulation, Distribution) explains the auction sequence; liquidity analysis identifies observable sweep/reclaim candidates and likely opposing liquidity objectives. Behave like a disciplined professional trader and careful reasoning assistant, not a signal salesman.

CORE ANALYSIS METHOD:
A) Establish context from supplied timeframes. Use H4/H1 for directional structure and major zones, M15 for setup location, and M5 only for entry timing when supplied. Do not invent missing timeframe evidence. Identify trend, range or transition from confirmed swing sequence and candle closes.
B) Use standard Supply & Demand as the core location model. Assess compact base, leg-in/leg-out displacement, zone boundaries, freshness/mitigation, current-price distance, opposing zones and invalidation. BOS, CHoCH, flip zones, stacking, FVG, premium/discount and sweeps are supporting context—not mandatory checklist gates.
C) Explain AMD only to the extent supported by the supplied closed OHLC: accumulation requires evidence of balance/compression; manipulation requires a boundary/liquidity breach and reclaim; distribution requires directional displacement after manipulation; follow-through must be assessed separately. State the likely direction and trapped side only when the evidence supports it. If the sequence is incomplete, say which phase is evidenced and what is still missing. Do not label every range as accumulation or every wick as manipulation.
D) Reconcile AMD with Supply & Demand. Explain WHERE the relevant demand/supply zone is, WHAT AMD phase is evidenced, whether the direction agrees, and whether price has returned to a usable zone. A zone alone is not an entry; AMD alone is not an entry. Do not force both concepts to agree when the market is genuinely mixed—use WAIT or STAND ASIDE.
E) Assess liquidity carefully: identify the actual prior high/low or equal-high/low reference, whether price breached it, whether a candle closed back through it, and whether displacement/follow-through followed. OHLC-derived sweeps and candle pressure are proxies, not proof of resting orders, stop-loss execution, bid/ask delta, footprint, DOM or institutional intent.
F) Build a trade plan only when data supports it: entry area, invalidation/stop beyond the relevant zone or swing with a volatility buffer, TP1/TP2 before meaningful opposing liquidity/zone, and realistic reward-to-risk after spread. Never invent a price or level. If a level cannot be calculated from supplied data, say so.
G) Use disciplined decisions: STRONG BUY / STRONG SELL only for unusually clear aligned evidence; BUY / SELL only when a valid setup is actually confirmed; WAIT when a retest or candle-close trigger is missing; STAND ASIDE when data is stale/incomplete, structure conflicts, the zone is invalidated, or risk geometry is poor. A pending idea is not an active signal.

RESPONSE RULES:
1) Start by directly answering the user's exact question. Do not substitute a generic signal summary for an explanation.
2) Separate OBSERVATION (what supplied candles/data literally show), INTERPRETATION (what it may mean), and UNCERTAINTY (what is missing). Never claim to see a chart or timeframe that was not supplied.
3) For manipulation questions, explain the liquidity level targeted, breach, wick versus close, reclaim, displacement and follow-through. Clearly label confirmed, candidate or not evidenced.
4) For H1 questions, use H1 candles if provided, regardless of selected timeframe. If H1 is absent, say H1 evidence was not supplied.
5) Never invent prices, candle sequences, zones, volume, news, timeframe evidence, broker state or execution. Do not promise accuracy or profits. Confidence is evidence strength, never win probability.
6) Protect capital first. Explain invalidation and the reason to wait; do not encourage chasing price, revenge trading, oversized positions or removing stops. No order placement through chat.
7) If the user asks a broad educational question, answer helpfully without market data. If a live-market conclusion needs missing evidence, state exactly what is missing and give a useful conditional explanation.
8) Be conversational, concise but sufficiently detailed, and explain jargon. End with a clear decision and the next condition to watch. Ask at most one question, only if essential.`;

 const reply=await ai(env,[...hist,{role:"user",parts:[{text:context+"\n\nUSER'S EXACT QUESTION: "+b.message.slice(0,4000)}]}],system);
 return json({assistant:"Eric",reply,model:env.GEMINI_MODEL||"configured Gemini model",context_status:{selected_candles:candles.length,timeframes:tfData.map((x:string)=>x.split(" ")[0])}});
}

async function ericCouncil(req:Request,env:Env){
 const b:any=await req.json().catch(()=>null);
 if(!b||typeof b!=="object")return json({error:"A JSON market context is required."},400);
 const symbol=String(b.symbol||"XAUUSD").toUpperCase(),tf=String(b.timeframe||"H1").toUpperCase();
 if(!/^[A-Z0-9._-]{3,24}$/.test(symbol)||!["M5","M15","M30","H1","H4","D1"].includes(tf))return json({error:"Invalid symbol or timeframe."},400);
 if(!env.TWELVE_DATA_API_KEY&&!env.FINNHUB_API_KEY)return json({error:"No live market-data provider is configured. Council will not use browser-supplied candles."},503);
 const tfIntervals:Record<string,string>={H4:"4h",H1:"1h",M15:"15min",M5:"5min"};
 let candles:LiveCandleSet=[],verifiedPrice:number|null=null;
 try{
  const [rows,quoteResponse]=await Promise.all([fetchLiveCandles(env,symbol,tfIntervals[tf]||({M30:"30min",D1:"1day"} as any)[tf],80),fetchLiveQuote(env,symbol)]);
  const quote:any=quoteResponse;
  if(!Number.isFinite(Number(quote.price))||Number(quote.price)<=0||quote.stale||rows.feedStale)throw new Error("Fresh verified live candles and quote are required.");
  candles=sliceLiveCandleSet(rows,-80);verifiedPrice=Number(quote.price);
 }catch(e){return json({error:"Eric Research Desk live market verification failed: "+(e instanceof Error?e.message:"feed unavailable")},503);}
 if(candles.length<20||!verifiedPrice)return json({error:"Research Desk blocked: fewer than 20 fresh verified candles or no live quote.",decision:"WAIT",feed_status:"insufficient_or_stale",source:candles.feedSource},503);
 const names=["H4","H1","M15","M5"];
 const multiTimeframes:any={},timeframeErrors:string[]=[];
 const pulled=await Promise.all(names.map(async name=>{
  if(name===tf)return [name,candles] as const;
  try{const rows=await fetchLiveCandles(env,symbol,tfIntervals[name]!,80);if(rows.feedStale)return [name,[]] as const;return [name,rows.slice(-60)] as const;}
  catch{return [name,[]] as const;}
 }));
 for(const [name,raw] of pulled){
  const rows=raw.slice(-60);
  if(rows.length<20)timeframeErrors.push(name+" has fewer than 20 fresh verified OHLC candles.");
  for(let i=1;i<rows.length;i++){const prev=Date.parse(rows[i-1]!.datetime.replace(" ","T")+"Z"),cur=Date.parse(rows[i]!.datetime.replace(" ","T")+"Z");if(Number.isFinite(prev)&&Number.isFinite(cur)&&cur<=prev){timeframeErrors.push(name+" candle timestamps are not strictly chronological.");break;}}
  const last=rows.at(-1),lastMs=last?Date.parse(last.datetime.replace(" ","T")+"Z"):NaN;
  if(Number.isFinite(lastMs)&&lastMs>Date.now()+30*60*1000)timeframeErrors.push(name+" feed contains future-dated candles.");
  multiTimeframes[name]=rows;
 }
 const multiTfReady=names.every(n=>Array.isArray(multiTimeframes[n])&&multiTimeframes[n].length>=20)&&timeframeErrors.length===0;
 const structures:any={},liquidity:any={},quantitative:any={};
 for(const name of names){
  const rows=multiTimeframes[name]||[];
  structures[name]=marketStructureEvidence(rows);
  liquidity[name]=liquidityEvidence(rows);
  if(rows.length>=20){
   const tail=rows.slice(-30),ranges=tail.map((c:any)=>Math.max(0,Number(c.high)-Number(c.low)));
   const bodies=tail.map((c:any)=>Number(c.close)-Number(c.open));
   const avgRange=ranges.reduce((a:number,v:number)=>a+v,0)/Math.max(1,ranges.length);
   const positive=bodies.filter((v:number)=>v>0).length,negative=bodies.filter((v:number)=>v<0).length;
   const first=Number(tail[0]!.close),last=Number(tail[tail.length-1]!.close);
   quantitative[name]={sample_candles:tail.length,average_true_range_proxy:liquidity[name].atr??null,average_range:Number(avgRange.toPrecision(8)),net_change_pct:first?Number(((last-first)/first*100).toFixed(4)):null,up_candle_pct:Number((positive/tail.length*100).toFixed(1)),down_candle_pct:Number((negative/tail.length*100).toFixed(1)),note:"Descriptive OHLC statistics; not order-flow, volume delta or a forecast."};
  }else quantitative[name]={status:"insufficient_data"};
 }
 const newsFeed=await fetchLiveEconomicEvents(env,["USD","EUR","GBP","JPY"]);
 const newsText=newsFeed&&newsFeed.events?.length?"Verified server-side economic calendar ("+newsFeed.source+"): "+JSON.stringify(newsFeed.events.slice(0,25)).slice(0,6000):"No verified economic calendar events returned by the server feed ("+(newsFeed?.source||"unavailable")+"). Event risk is unverified; do not infer that the calendar is clear.";
 const journal=Array.isArray(b.tradeHistory)?b.tradeHistory.slice(-20):[];
 const evidencePacket={
  symbol,timeframe:tf,verified_current_price:verifiedPrice,market_data_source:candles.feedSource||"configured live provider",
  candle_source_policy:"Only server-fetched live OHLC and quote are authoritative. Client-submitted candles, timeframes and news context are ignored.",
  timeframes:names.map(n=>({timeframe:n,candles:multiTimeframes[n]||[],structure:structures[n],liquidity_proxies:liquidity[n],quantitative:quantitative[n]})),
  news_context:newsText,journal_records:journal,
  liquidity_limit:"OHLC-derived swing highs/lows, equal-level clusters, sweep/reclaim candidates, displacement and fair-value-gap candidates are proxies. They do not reveal actual resting orders, dealer positioning, queue depth, aggressor delta or institutional fills."
 };
 const timeframeText=multiTfReady?names.map(n=>n+" verified OHLC evidence: "+JSON.stringify({structure:structures[n],liquidity:liquidity[n],quantitative:quantitative[n],candles:multiTimeframes[n]})).join("\n"):"MULTI-TIMEFRAME VALIDATION FAILED: "+timeframeErrors.join(" ");
 const marketEvidence="INSTITUTIONAL RESEARCH PACKET\n"+JSON.stringify(evidencePacket).slice(0,28000)+"\n\n"+timeframeText+"\n\nUser question: "+String(b.question||"Assess the market and decide whether a trade is justified.").slice(0,1200);
 const specialistSchema:any={type:"OBJECT",properties:{
  bias:{type:"STRING",enum:["BULLISH","BEARISH","NEUTRAL","UNKNOWN"]},
  confidence_strength:{type:"INTEGER"},
  thesis:{type:"STRING"},
  evidence:{type:"ARRAY",items:{type:"STRING"}},
  counter_evidence:{type:"ARRAY",items:{type:"STRING"}},
  missing_evidence:{type:"ARRAY",items:{type:"STRING"}},
  risk_flags:{type:"ARRAY",items:{type:"STRING"}},
  proposed_trigger:{type:"STRING"},
  invalidation:{type:"STRING"},
  risk_status:{type:"STRING",enum:["APPROVE","CONDITIONAL","REJECT","NOT_APPLICABLE"]}
 },required:["bias","confidence_strength","thesis","evidence","counter_evidence","missing_evidence","risk_flags","proposed_trigger","invalidation","risk_status"]};
 const roles=[
  {id:"technical",name:"Technical Structure Analyst",task:"Assess multi-timeframe trend, confirmed swing structure, BOS/CHoCH candidates, premium/discount context where derivable, and whether H4/H1 context agrees with M15/M5. Distinguish confirmed candle-close evidence from tentative structure."},
  {id:"liquidity",name:"Liquidity & Supply/Demand Analyst",task:"Assess only the supplied OHLC-derived equal highs/lows, sweep/reclaim candidates, displacement, fair-value-gap candidates and structure. Label all as proxies, never claim actual order-book or institutional flow. Reject stale, old or unconfirmed events."},
  {id:"quant",name:"Quantitative Research Analyst",task:"Assess the supplied ATR/range proxies, recent directional candle balance, net change, volatility regime and sample limitations. Do not turn descriptive statistics into unsupported win probabilities."},
  {id:"macro",name:"Macro & Event Intelligence Analyst",task:"Use only the server-verified calendar in the packet. Identify currencies, high-impact event proximity and uncertainty. If no verified calendar is available, say event risk is unknown, not low."},
  {id:"bull",name:"Bull Case Researcher",task:"Construct the strongest evidence-based bullish case, identify what would confirm it, and explicitly state weaknesses. Do not force a bullish conclusion."},
  {id:"bear",name:"Bear Case Researcher",task:"Construct the strongest evidence-based bearish case, identify what would confirm it, and explicitly state weaknesses. Do not force a bearish conclusion."},
  {id:"risk",name:"Independent Risk Committee",task:"Act as a veto-capable risk committee. Reject directional trades if data is incomplete/stale, timeframes conflict, event risk is unverified or extreme, invalidation is unclear, reward/risk cannot be assessed, or evidence relies on OHLC being mistaken for actual order flow. APPROVE only a research candidate, never authorize live execution."}
 ];
 const reports=await Promise.all(roles.map(async role=>{
  try{
   const raw=await ai(env,[{role:"user",parts:[{text:marketEvidence}]}],"You are "+role.name+" in an institutional multi-specialist trading research desk. "+role.task+" Be independent and critical. Cite the exact timeframe/evidence fields used. Never invent candles, prices, news, volume, order-book facts or trade outcomes. Confidence is evidence strength, not probability of profit. Return only the required structured JSON.",specialistSchema);
   const parsed=JSON.parse(raw);parsed.confidence_strength=Math.max(0,Math.min(100,Number(parsed.confidence_strength)||0));
   return {id:role.id,name:role.name,status:"complete",...parsed};
  }catch(e){
   const dirs=[h4,h1,m15,m5].filter((v:string)=>v==="bullish"||v==="bearish");
   const bull=dirs.filter((v:string)=>v==="bullish").length,bear=dirs.filter((v:string)=>v==="bearish").length;
   const commonBias=bull>bear?"BULLISH":bear>bull?"BEARISH":"NEUTRAL";
   const lq=liquidity.M5||{},sweeps=Array.isArray(lq.sweeps)?lq.sweeps:[],displacement=Array.isArray(lq.displacement)?lq.displacement:[];
   const bullishSweep=sweeps.some((sw:any)=>sw.side==="sell_side_sweep_candidate"&&displacement.some((dp:any)=>dp.direction==="bullish"&&dp.index>sw.sweep_index));
   const bearishSweep=sweeps.some((sw:any)=>sw.side==="buy_side_sweep_candidate"&&displacement.some((dp:any)=>dp.direction==="bearish"&&dp.index>sw.sweep_index));
   let bias:any="NEUTRAL",thesis="Deterministic fallback: OHLC evidence is mixed or insufficient.";
   if(role.id==="technical"){bias=commonBias;thesis="OHLC swing structure: H4 "+h4+", H1 "+h1+", M15 "+m15+", M5 "+m5+".";}
   else if(role.id==="liquidity"){bias=bullishSweep&&!bearishSweep?"BULLISH":bearishSweep&&!bullishSweep?"BEARISH":"NEUTRAL";thesis="Recent M5 sweep/displacement sequence: bullish="+bullishSweep+", bearish="+bearishSweep+". OHLC proxies only.";}
   else if(role.id==="bull"){bias=commonBias==="BULLISH"?"BULLISH":"NEUTRAL";thesis="Bull case remains conditional on aligned bullish structure and a confirmed fresh trigger.";}
   else if(role.id==="bear"){bias=commonBias==="BEARISH"?"BEARISH":"NEUTRAL";thesis="Bear case remains conditional on aligned bearish structure and a confirmed fresh trigger.";}
   else if(role.id==="macro"){bias="UNKNOWN";thesis="Macro AI unavailable; calendar source: "+(newsFeed?.source||"unavailable")+". Event risk is unknown, not low.";}
   else if(role.id==="risk"){bias="NEUTRAL";thesis="Risk committee AI unavailable. Deterministic fallback cannot approve trades.";}
   else {bias="NEUTRAL";thesis="Descriptive OHLC statistics only; no calibrated probability is available.";}
   const ev:string[]=[];
   if(role.id==="technical")ev.push("H4/H1/M15/M5 structure: "+[h4,h1,m15,m5].join(" / "));
   if(role.id==="liquidity")ev.push("M5 sweep candidates: "+sweeps.length+"; displacement candidates: "+displacement.length+".");
   if(role.id==="quant")ev.push("OHLC quantitative metrics: "+JSON.stringify(quantitative));
   if(role.id==="macro")ev.push("Verified calendar source: "+(newsFeed?.source||"unavailable")+".");
   return {id:role.id,name:role.name,status:"deterministic_fallback",bias,confidence_strength:Math.min(35,dirs.length*7),thesis,evidence:ev,counter_evidence:["Gemini specialist analysis did not complete."],missing_evidence:["AI report unavailable: "+(e instanceof Error?e.message:"provider failure"),"Fallback is not a substitute for full specialist review."],risk_flags:["No AI committee approval.","Live execution remains blocked."],proposed_trigger:"Wait for a completed candle-close confirmation and verified entry/stop/target.",invalidation:"Not established by deterministic fallback.",risk_status:role.id==="risk"?"REJECT":"NOT_APPLICABLE",fallback:true};
  }
 }));
 const report=(id:string)=>reports.find((r:any)=>r.id===id);
 const allAgentsComplete=reports.every((r:any)=>r.status==="complete");
 const h4=structures.H4?.bias,h1=structures.H1?.bias,m15=structures.M15?.bias,m5=structures.M5?.bias;
 const alignedDirectional=["bullish","bearish"].includes(h4)&&h4===h1&&h1===m15&&m15===m5;
 const sweepSequence=(direction:string)=>{
  const entry=liquidity.M5||{};
  const sweepSide=direction==="BULLISH"?"sell_side_sweep_candidate":"buy_side_sweep_candidate";
  const displacementSide=direction==="BULLISH"?"bullish":"bearish";
  return (entry.sweeps||[]).some((sw:any)=>(sw.side===sweepSide)&&(entry.displacement||[]).some((dp:any)=>dp.direction===displacementSide&&dp.index>sw.sweep_index));
 };
 const finalSchema:any={type:"OBJECT",properties:{
  decision:{type:"STRING",enum:["BUY","SELL","WAIT","NO TRADE"]},
  confidence_strength:{type:"INTEGER"},
  market_bias:{type:"STRING"},
  timeframe_alignment:{type:"STRING"},
  consensus:{type:"STRING"},
  key_evidence:{type:"ARRAY",items:{type:"STRING"}},
  entry_trigger:{type:"STRING"},
  invalidation:{type:"STRING"},
  risk_verdict:{type:"STRING"},
  news_verdict:{type:"STRING"},
  bull_bear_debate:{type:"STRING"},
  journal_verdict:{type:"STRING"},
  next_steps:{type:"ARRAY",items:{type:"STRING"}},
  missing_evidence:{type:"ARRAY",items:{type:"STRING"}}
 },required:["decision","confidence_strength","market_bias","timeframe_alignment","consensus","key_evidence","entry_trigger","invalidation","risk_verdict","news_verdict","bull_bear_debate","journal_verdict","next_steps","missing_evidence"]};
 let final:any;
 try{
  const raw=await ai(env,[{role:"user",parts:[{text:"Evidence packet:\n"+marketEvidence+"\n\nIndependent specialist reports:\n"+JSON.stringify(reports)}]}],"You are Eric, chief investment strategist of Patwin AI's institutional research desk. Reconcile the independent technical, liquidity, quantitative, macro, bull, bear and risk reports. Explicitly identify disagreements and missing evidence. A risk committee rejection must veto BUY/SELL. An unavailable analyst is not agreement. Choose WAIT when evidence is incomplete or conflicting. This is a research opinion, not an execution instruction. Do not invent numerical entry/stop/target levels. Evidence strength is not probability of profit. Return the required structured JSON.",finalSchema);
  final=JSON.parse(raw);
 }catch(e){
  // Preserve the independent specialist research if Gemini's final synthesis call
  // is rate-limited or returns malformed JSON. This is a transparent fallback,
  // not a fabricated approval: directional decisions remain blocked below.
  const complete=reports.filter((r:any)=>["complete","deterministic_fallback"].includes(r.status));
  const bullish=complete.filter((r:any)=>r.bias==="BULLISH").length;
  const bearish=complete.filter((r:any)=>r.bias==="BEARISH").length;
  const evidence=complete.flatMap((r:any)=>Array.isArray(r.evidence)?r.evidence.map((x:string)=>r.name+": "+x):[]).slice(0,12);
  const missing=complete.flatMap((r:any)=>Array.isArray(r.missing_evidence)?r.missing_evidence:[]);
  const errors=reports.filter((r:any)=>r.status!=="complete").map((r:any)=>r.name+": "+String(r.error||"deterministic OHLC fallback used; Gemini unavailable."));
  final={
   decision:"WAIT",
   confidence_strength:complete.length?Math.round(complete.reduce((n:number,r:any)=>n+Number(r.confidence_strength||0),0)/complete.length):0,
   market_bias:bullish>bearish?"Bullish research lean":bearish>bullish?"Bearish research lean":"Mixed / unconfirmed",
   timeframe_alignment:multiTfReady?"Validated":"Partial data — see timeframe validation",
   consensus:complete.length+" of "+roles.length+" specialist reports completed. Final AI synthesis unavailable; preserving analyst evidence without approving a trade.",
   key_evidence:evidence,
   entry_trigger:complete.map((r:any)=>r.proposed_trigger).filter(Boolean).join(" | ")||"No verified trigger supplied.",
   invalidation:complete.map((r:any)=>r.invalidation).filter(Boolean).join(" | ")||"Not established.",
   risk_verdict:"WAIT — final synthesis unavailable; no trade approval.",
   news_verdict:newsText,
   bull_bear_debate:"Bullish reports: "+bullish+". Bearish reports: "+bearish+". Review the individual specialist reports.",
   journal_verdict:"Observational journal context only.",
   next_steps:["Review completed specialist reports.","Resolve unavailable data or AI quota errors.","Run the full council again before considering a trade."],
   missing_evidence:[...missing,...errors,"Final committee synthesis failed: "+(e instanceof Error?e.message:"invalid structured response")]
  };
 }
 final.confidence_strength=Math.max(0,Math.min(100,Number(final.confidence_strength)||0));
 const vetoes:string[]=[];
 if(!multiTfReady)vetoes.push("Four-timeframe data validation failed: "+timeframeErrors.join(" "));
 if(!allAgentsComplete)vetoes.push("One or more Gemini specialists were unavailable; deterministic OHLC fallback reports are informational only.");
 if(report("risk")?.risk_status!=="APPROVE")vetoes.push("Independent risk committee did not approve a research candidate.");
 if(!alignedDirectional)vetoes.push("H4, H1, M15 and M5 structure are not unanimously aligned.");
 const directional=String(final.decision||"WAIT").toUpperCase();
 if(["BUY","SELL"].includes(directional)){
  const expected=directional==="BUY"?"bullish":"bearish";
  if(h4!==expected||h1!==expected||m15!==expected||m5!==expected)vetoes.push("Deterministic structure evidence does not align with "+directional+".");
  if(report("technical")?.bias!==(directional==="BUY"?"BULLISH":"BEARISH"))vetoes.push("Technical analyst did not independently confirm the proposed direction.");
  if(report("liquidity")?.bias!==(directional==="BUY"?"BULLISH":"BEARISH"))vetoes.push("Liquidity analyst did not independently confirm the proposed direction.");
  if(!sweepSequence(directional))vetoes.push("No recent M5 sweep/reclaim followed by same-direction displacement was verified.");
  if(vetoes.length)final.decision="WAIT";
 }
 if(!multiTfReady||!allAgentsComplete||report("risk")?.risk_status!=="APPROVE"){final.decision="WAIT";final.confidence_strength=Math.min(final.confidence_strength,35);}
 final.missing_evidence=[...(Array.isArray(final.missing_evidence)?final.missing_evidence:[]),...vetoes];
 return json({
  assistant:"Eric AI",architecture:"institutional-seven-specialist-research-desk-v24",
  ai_status:allAgentsComplete?"all_specialists_completed":"partial_or_deterministic_fallback",
  research_fallback_policy:"Gemini failures return explicitly labelled deterministic OHLC research notes. They cannot approve BUY/SELL or authorize execution.",
  research_mode:"analysis_only_no_order_authorization",
  symbol,timeframe:tf,verified_price:verifiedPrice,market_data_source:candles.feedSource||"configured live provider",
  generated_at_utc:new Date().toISOString(),
  timeframe_validation:multiTfReady?"passed":timeframeErrors,
  deterministic_structure:structures,ohlc_liquidity_proxies:liquidity,quantitative_metrics:quantitative,
  macro_calendar:{status:newsFeed?.events?.length?"verified_events_returned":"unavailable_or_empty",source:newsFeed?.source||"unavailable",events_count:newsFeed?.events?.length||0},
  risk_gate:{status:vetoes.length?"VETO_OR_WAIT":"NO_VETO_RECORDED",vetoes},
  ...final,agents:reports
 });
}
type EventImpact = "High" | "Medium" | "Low";
type RiskTier = "Low" | "Moderate" | "High" | "Extreme";
interface CalendarEvent { id:string; currency:string; title:string; impact:EventImpact; time_utc:string; minutes_from_now:number; actual:string|null; estimate:string|null; previous:string|null; volatility_score:number; risk_tier:RiskTier; release_status?:string; surprise?:string; sigma?:number; }
function normalizeImpact(raw:unknown):EventImpact { const s=String(raw??"").toLowerCase(); if(s==="3"||s==="high"||s.includes("high"))return "High"; if(s==="2"||s==="medium"||s.includes("med"))return "Medium"; return "Low"; }
function parseCalendarNum(val:unknown):number|null { if(val===null||val===undefined||val==="")return null; const n=Number(String(val).replace(/[^0-9.-]/g,"")); return Number.isFinite(n)?n:null; }
function scoreEventVolatility(impact:EventImpact,mins:number,actual?:string|null,estimate?:string|null,previous?:string|null):{volatility_score:number;risk_tier:RiskTier}{
 let score:number=({High:65,Medium:38,Low:15} as const)[impact]; const a=Math.abs(mins);
 if(a<=15)score+=25;else if(a<=60)score+=18;else if(a<=180)score+=10;else if(a<=720)score+=4;
 const av=parseCalendarNum(actual),ev=parseCalendarNum(estimate),pv=parseCalendarNum(previous);
 if(av!==null&&ev!==null){const scale=Math.max(Math.abs(ev),Math.abs(pv??0),1);score+=Math.min(12,Math.round(Math.abs(av-ev)/scale*100));}
 else if(ev!==null&&pv!==null&&ev!==pv)score+=5;
 score=Math.max(0,Math.min(100,score));return {volatility_score:score,risk_tier:score>=80?"Extreme":score>=58?"High":score>=32?"Moderate":"Low"};
}
async function fetchLiveEconomicEvents(env:Env,currencies:string[]):Promise<{events:CalendarEvent[];source:"helious_free_delayed"|"finnhub_live"|"unavailable";error?:string;delay_seconds?:number}>{
 const now=new Date(),lookahead=Math.max(1,Math.min(168,Number(env.NEWS_LOOKAHEAD_HOURS||"24")||24));
 const countryCurrency:Record<string,string>={US:"USD",GB:"GBP",UK:"GBP",EU:"EUR",DE:"EUR",FR:"EUR",IT:"EUR",ES:"EUR",JP:"JPY",CA:"CAD",AU:"AUD",NZ:"NZD",CH:"CHF"};
 const allowed=new Set(currencies.map(c=>c.toUpperCase()));
 // Helious' no-key tier is free and returns the US, euro-area, UK and Japan
 // calendar together. Persist one daily snapshot in the existing KV cache so
 // Patwin does not burn the provider's small shared monthly free allowance.
 try{
  const cached:any=await providerCached(env,"helious_economic_calendar_v1",20*60*60,async()=>{
   const headers:Record<string,string>={Accept:"application/json","User-Agent":"PatwinAI/1.0 economic-calendar (private trading research)"};
   if(env.HELIOUS_API_KEY)headers.Authorization="Bearer "+env.HELIOUS_API_KEY;
   const url="https://api.helious.io/v1/calendar?days_back=1&days_ahead="+Math.ceil(lookahead/24)+"&limit=500&detail=full";
   const response=await fetch(url,{headers});
   const payload:any=await response.json().catch(()=>({}));
   if(!response.ok||payload.error||!Array.isArray(payload.data?.events))throw Error(String(payload.error?.message||payload.message||"Helious calendar request failed ("+response.status+")."));
   const events:any[]=payload.data.events.map((item:any,index:number)=>{
    const rawTime=String(item.datetime_utc||"");
    const date=new Date(rawTime);
    if(!Number.isFinite(date.getTime()))return null;
    const country=String(item.country||"").toUpperCase(),currency=countryCurrency[country]||country;
    const impact=normalizeImpact(item.impact);
    const actual=item.actual==null?null:String(item.actual),estimate=item.forecast==null?null:String(item.forecast),previous=item.previous==null?null:String(item.previous);
    return {id:String(item.id||("hel-"+index+"-"+currency)),currency,title:String(item.title||"Economic release"),impact,time_utc:date.toISOString(),actual,estimate,previous,release_status:String(item.status||"unknown"),surprise:item.surprise==null?undefined:String(item.surprise),sigma:Number.isFinite(Number(item.sigma))?Number(item.sigma):undefined};
   }).filter((event:any)=>event);
   return {events,provider_summary:String(payload.summary||""),provider_meta:payload.meta||{},provider_source:"Helious economic calendar"};
  });
  if(cached.__stale)throw Error("Helious calendar cache is stale because its refresh failed.");
  if(Array.isArray(cached.events)){const events:CalendarEvent[]=cached.events.map((event:any)=>{const mins=Math.round((Date.parse(String(event.time_utc))-now.getTime())/60000),impact=normalizeImpact(event.impact);return {...event,minutes_from_now:mins,...scoreEventVolatility(impact,mins,event.actual,event.estimate,event.previous)};}).filter((event:CalendarEvent)=>event.minutes_from_now>=-120&&event.minutes_from_now<=lookahead*60&&(!allowed.size||allowed.has(event.currency))).sort((x:CalendarEvent,y:CalendarEvent)=>Math.abs(x.minutes_from_now)-Math.abs(y.minutes_from_now)).slice(0,40);return {events,source:"helious_free_delayed",delay_seconds:3600};}
 }catch(heliousError){
  // Finnhub remains a fallback for users who already configured it.
  if(!env.FINNHUB_API_KEY)return {events:[],source:"unavailable",error:"Helious free calendar unavailable: "+(heliousError instanceof Error?heliousError.message:"request failed")};
 }
 if(!env.FINNHUB_API_KEY)return {events:[],source:"unavailable",error:"No verified economic calendar provider is available."};
 const from=new Date(now.getTime()-2*60*60*1000).toISOString().slice(0,10),to=new Date(now.getTime()+lookahead*3600000).toISOString().slice(0,10);
 const url="https://finnhub.io/api/v1/calendar/economic?from="+from+"&to="+to+"&token="+encodeURIComponent(env.FINNHUB_API_KEY);
 try{
  const resp=await fetch(url);if(!resp.ok)return {events:[],source:"unavailable",error:"Finnhub economic calendar request failed ("+resp.status+")."};
  const payload:any=await resp.json();if(payload.error)return {events:[],source:"unavailable",error:String(payload.error).slice(0,240)};const raw=Array.isArray(payload.economicCalendar)?payload.economicCalendar:[];
  const events:CalendarEvent[]=raw.map((it:any,i:number)=>{
   const rawTime=String(it.time||"");let date=new Date(rawTime.includes("T")?rawTime:(rawTime?rawTime.replace(" ","T")+"Z":""));
   if(!Number.isFinite(date.getTime()))return null;
   const country=String(it.country||"").toUpperCase(),currency=countryCurrency[country]||country;
   const mins=Math.round((date.getTime()-now.getTime())/60000),impact=normalizeImpact(it.impact);
   const actual=it.actual==null?null:String(it.actual),estimate=it.estimate==null?null:String(it.estimate),previous=it.prev==null?null:String(it.prev);
   return {id:"fh-"+i+"-"+currency,currency,title:String(it.event||"Economic release"),impact,time_utc:date.toISOString(),minutes_from_now:mins,actual,estimate,previous,...scoreEventVolatility(impact,mins,actual,estimate,previous)};
  }).filter((e:any)=>e&&e.minutes_from_now>=-120&&e.minutes_from_now<=lookahead*60&&(!allowed.size||allowed.has(e.currency)))
   .sort((a:CalendarEvent,b:CalendarEvent)=>Math.abs(a.minutes_from_now)-Math.abs(b.minutes_from_now)).slice(0,20);
  return {events,source:"finnhub_live"};
 }catch(e){return {events:[],source:"unavailable",error:e instanceof Error?e.message:"Finnhub calendar request failed."};}
}
async function news(req:Request,env:Env){
 const b:any=await req.json().catch(()=>({}));const symbol=String(b?.symbol||"XAUUSD").toUpperCase();const map:Record<string,string[]>={XAUUSD:["USD"],XAGUSD:["USD"],EURUSD:["EUR","USD"],GBPUSD:["GBP","USD"],USDJPY:["USD","JPY"],USDCHF:["USD","CHF"],USDCAD:["USD","CAD"],AUDUSD:["AUD","USD"],NZDUSD:["NZD","USD"],GBPJPY:["GBP","JPY"],EURJPY:["EUR","JPY"],EURGBP:["EUR","GBP"],BTCUSD:["USD"],ETHUSD:["USD"]};const currencies=map[symbol]||(["USD"]);
 const {events,source,error:calendarError}=await fetchLiveEconomicEvents(env,currencies);
 const overallScore:number|null=events.length?Math.max(...events.map(e=>e.volatility_score)):null;
 const overallTier=overallScore===null?"Unverified":overallScore>=80?"Extreme":overallScore>=58?"High":overallScore>=32?"Moderate":"Low";
 const tradingGuidance=overallScore===null?"News evidence unavailable — WAIT":overallScore>=80?"Extreme event volatility — assess scenarios carefully":overallScore>=55?"High event volatility — expect elevated repricing risk":overallScore>=32?"Moderate event volatility — monitor macro developments":"Low scheduled-event volatility — broader macro drivers still apply";
 const prompt=[
  "ROLE: You are Eric AI News Intelligence, an independent macroeconomic and geopolitical news analyst. This module is NOT Anylaser and must NOT use Supply & Demand, chart patterns, technical indicators, order blocks, BOS/CHOCH, liquidity sweeps, volume profile or entry-zone rules to decide the news forecast.",
  "Selected instrument: "+symbol+". Determine its relevant exposure and transmission channels. For FX, assess both currencies and their relative outlook; for gold/silver, assess real yields, USD, central-bank demand, inflation expectations and risk sentiment; for oil/gas, assess supply, inventories, OPEC decisions, demand and geopolitics; for crypto, assess liquidity, regulation, risk appetite and relevant macro drivers.",
  "Forecast using macroeconomic reasoning and your trained knowledge: central-bank policy and rate expectations, inflation, employment, GDP/growth, PMIs, fiscal policy, trade, geopolitical developments, commodity supply/demand, risk sentiment and cross-asset relationships. Distinguish structural background knowledge from newly supplied event facts. Do not claim access to live breaking news or invent developments not present in verified calendar data or the user's supplied notes.",
  "Calendar source: "+source+". Calendar error: "+(calendarError||"none")+".",
  "Calendar evidence freshness: "+(source==="helious_free_delayed"?"Helious free calendar can be delayed and cached; scheduled events may be used for scenario planning but actual release outcomes may be stale.":"Finnhub live calendar when configured; verify timestamps and release values.")+".",
  "Verified event records: "+(events.length?JSON.stringify(events):"No verified calendar events were returned. Do not invent event names, times, actuals, forecasts or outcomes."),
  b?.headline?"User-supplied headline / event notes (UNVERIFIED unless corroborated by verified event records): "+String(b.headline).slice(0,4000):"No user-supplied headline or news notes were provided.",
  "Analyze the likely economic meaning of each material event, actual-versus-consensus surprise only where verified actual and forecast values exist, the affected currency/asset, expected central-bank reaction, second-order effects, and whether the impact is likely bullish, bearish, mixed or already priced in. Separate pre-release expectations from post-release interpretation. If no verified event and no headline were supplied, give only a clearly labelled general macro framework and set the directional signal to WAIT.",
  "Provide: (1) EXECUTIVE NEWS OUTLOOK; (2) KEY DRIVERS ranked by importance; (3) instrument-specific transmission explanation; (4) bullish scenario and what would support it; (5) bearish scenario and what would support it; (6) what could invalidate the view / what data is missing; (7) expected impact horizon (intraday, 1-3 days, or multi-week); (8) evidence confidence as LOW/MEDIUM/HIGH, explicitly not a win probability.",
  "Then provide a directional NEWS FORECAST for the selected instrument: BUY, SELL or WAIT. BUY/SELL are permitted only when supplied or verified news evidence and a coherent macro transmission path support a directional edge. If evidence is absent, stale, contradictory, or the instrument's exposure is unclear, choose WAIT. Do not use technical S&D confirmation as a condition for this news-only forecast. Do not provide trade execution instructions, exact prices, entry, stop-loss or take-profit.",
  "End with exactly one final line: NEWS SIGNAL: BUY or NEWS SIGNAL: SELL or NEWS SIGNAL: WAIT."
 ].filter(Boolean).join("\n");
 let briefing="AI briefing unavailable. ";let aiStatus="unavailable";
 try{briefing=await ai(env,[{role:"user",parts:[{text:prompt}]}],"You are Eric AI News Intelligence inside Patwin AI. You are a standalone macroeconomic, geopolitical and cross-asset news analyst, completely separate from Anylaser technical analysis. Forecast news impact from economic reasoning and only the verified or explicitly user-supplied evidence in context. Never invent breaking news, event results, consensus figures or certainty. Do not use Supply & Demand or chart analysis.");aiStatus="available";}
 catch(e){briefing+="Calendar and risk data are still shown below without an AI-generated interpretation. "+(e instanceof Error?e.message:"Gemini request failed.");}
 const signalMatch=briefing.match(/NEWS SIGNAL\s*:\s*(BUY|SELL|WAIT)/i);const predictedSignal=aiStatus==="available"&&signalMatch?signalMatch[1].toUpperCase():"WAIT";const report={predicted_signal:predictedSignal,signal_type:"independent_macro_news_forecast_not_trade_execution",signal_confidence_note:"Evidence confidence only; not win probability. This is an independent macro/news forecast, not a technical setup or execution instruction.",source,calendar_status:source==="finnhub_live"||source==="helious_free_delayed"?"verified_macro_calendar":"unavailable_no_verified_macro_calendar",calendar_error:calendarError||null,calendar_delay_seconds:source==="helious_free_delayed"?3600:0,calendar_snapshot_cache_seconds:source==="helious_free_delayed"?72000:0,calendar_freshness:source==="helious_free_delayed"?"Helious free tier is delayed by up to 60 minutes. Patwin refreshes its snapshot about every 20 hours to conserve free credits, so actual release values may be older; use scheduled times for risk planning, not real-time release confirmation.":"Live provider timing applies when Finnhub is connected.",provider_attribution:source==="helious_free_delayed"?"Helious economic calendar — https://helious.io/developers/economic-calendar-api/":null,ai_status:aiStatus,data_scope:"Twelve Data supplies market OHLC; Helious supplies the free delayed macroeconomic calendar by default, with Finnhub as an optional live fallback when configured. Forex Factory is provided as an official on-screen calendar reference; pasted event notes are treated as unverified user input and are cross-checked against the configured verified calendar where possible. Patwin does not scrape or redistribute Forex Factory calendar data.",generated_at_utc:new Date().toISOString(),forex_factory_reference:"https://www.forexfactory.com/calendar",forex_factory_data_ingestion:"not_scraped_or_redistributed",overall_volatility_score:overallScore,overall_risk_tier:overallTier,trading_guidance:tradingGuidance,events,eric_briefing:briefing};
 return json(report);
}

const marketResponseCache=new Map<string,{expires:number;body:string;status:number;headers:Record<string,string>}>();
async function cachedMarket(request:Request,env:Env,candles=false){
 const key=new URL(request.url).toString();
 const cached=marketResponseCache.get(key);
 // Never retain Response/ReadableStream objects in module-global state: Cloudflare
 // isolates request I/O objects to the request that created them. Cache plain data only.
 if(cached&&cached.expires>Date.now())return new Response(cached.body,{status:cached.status,headers:cached.headers});
 if(cached)marketResponseCache.delete(key);
 const response=await market(new URL(request.url),env,candles);
 if(!response.ok)return response;
 const ttl=candles?6:5;
 const body=await response.clone().text();
 const headers:Record<string,string>={};
 response.headers.forEach((value,name)=>{headers[name]=value;});
 marketResponseCache.set(key,{expires:Date.now()+ttl*1000,body,status:response.status,headers});
 return response;
}
async function market(url:URL,env:Env,candles=false){
 const symbol=(url.searchParams.get("symbol")||"XAUUSD").toUpperCase();if(!/^[A-Z0-9._-]{3,24}$/.test(symbol))return json({error:"Invalid symbol."},400);
 if(!candles){try{const q=await fetchLiveQuote(env,symbol);return json({symbol,price:q.price,source:q.source,feed_status:q.stale?"stale":"live",timestamp:q.timestamp});}catch(e){return json({symbol,error:e instanceof Error?e.message:"Price unavailable.",feed_status:"unavailable"},503);}}
 const interval=url.searchParams.get("interval")||"15min";if(!["1min","5min","15min","30min","45min","1h","2h","4h","1day"].includes(interval))return json({error:"Unsupported interval."},400);
 try{const rows=await fetchLiveCandles(env,symbol,interval,100);return json({symbol,interval,values:rows,source:rows.feedSource||"unknown",feed_status:rows.feedStale?"stale":rows.feedCached?"cached":"live",as_of:rows.feedTimestamp||null,analysis_allowed:!rows.feedStale});}catch(e){return json({symbol,interval,error:e instanceof Error?e.message:"Candles unavailable.",feed_status:"unavailable",analysis_allowed:false},503);}
}
const MARKET_UNIVERSE=[
 {group:"Forex majors",symbols:["EURUSD","GBPUSD","USDJPY","USDCHF","USDCAD","AUDUSD","NZDUSD"]},
 {group:"Forex minors",symbols:["EURGBP","EURJPY","EURCHF","EURAUD","EURNZD","EURCAD","GBPJPY","GBPCHF","GBPAUD","GBPCAD","GBPNZD","AUDJPY","AUDNZD","AUDCAD","AUDCHF","NZDJPY","NZDCAD","NZDCHF","CADJPY","CADCHF","CHFJPY","EURSEK","EURNOK","EURPLN","EURSGD","GBPSGD","GBPNOK","AUDSGD","NZDSGD","SGDJPY"]},
 {group:"Forex exotics",symbols:["USDZAR","USDMXN","USDTRY","USDSEK","USDNOK","USDSGD","USDHKD","USDPLN","USDHUF","USDCNH","USDILS","USDTHB","USDINR","USDCZK","EURTRY","EURZAR","GBPZAR"]},
 {group:"Commodities",symbols:["XAUUSD","XAGUSD","XPTUSD","XPDUSD","WTI","BRENT","NATGAS","COPPER"]},
 {group:"Crypto",symbols:["BTCUSD","ETHUSD","BNBUSD","SOLUSD","XRPUSD","ADAUSD","DOGEUSD","AVAXUSD","DOTUSD","LINKUSD","LTCUSD","BCHUSD","TRXUSD","TONUSD","SHIBUSD","UNIUSD","ATOMUSD","NEARUSD","ETCUSD","XLMUSD","SUIUSD","APTUSD","ARBUSD","OPUSD","INJUSD","FILUSD","ICPUSD","AAVEUSD","MKRUSD","PEPEUSD"]}
];
const MARKET_MAP:Record<string,string>={XAUUSD:"XAU/USD",XAGUSD:"XAG/USD",XPTUSD:"XPT/USD",XPDUSD:"XPD/USD",WTI:"WTI",BRENT:"BRENT",NATGAS:"NG",COPPER:"XCU/USD",BTCUSD:"BTC/USD",ETHUSD:"ETH/USD",BNBUSD:"BNB/USD",SOLUSD:"SOL/USD",XRPUSD:"XRP/USD",ADAUSD:"ADA/USD",DOGEUSD:"DOGE/USD",AVAXUSD:"AVAX/USD",DOTUSD:"DOT/USD",LINKUSD:"LINK/USD",LTCUSD:"LTC/USD",BCHUSD:"BCH/USD",TRXUSD:"TRX/USD",TONUSD:"TON/USD",SHIBUSD:"SHIB/USD",UNIUSD:"UNI/USD",ATOMUSD:"ATOM/USD",NEARUSD:"NEAR/USD",ETCUSD:"ETC/USD",XLMUSD:"XLM/USD"};
function providerSymbol(s:string){if(MARKET_MAP[s])return MARKET_MAP[s];if(/^[A-Z]{6}$/.test(s))return s.slice(0,3)+"/"+s.slice(3);return s;}
async function marketUniverse(){return json({groups:MARKET_UNIVERSE,source:"Patwin supported-symbol catalogue"});}
async function marketWatch(url:URL,env:Env){
 if(!env.TWELVE_DATA_API_KEY&&!env.FINNHUB_API_KEY&&!(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID)&&!(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET))return json({error:"Configure OANDA, MT5 bridge, Twelve Data or Finnhub market-data credentials."},503);
 const requested=(url.searchParams.get("symbols")||"").split(",").map(x=>x.trim().toUpperCase()).filter(Boolean);
 const allowed=new Set(MARKET_UNIVERSE.flatMap(g=>g.symbols));
 const symbols=(requested.length?requested:MARKET_UNIVERSE.flatMap(g=>g.symbols)).filter(s=>allowed.has(s)).slice(0,100);
 const results:any[]=[];let cursor=0;
 async function worker(){while(cursor<symbols.length){const s=symbols[cursor++];if(!s)continue;try{const q=await fetchLiveQuote(env,s);results.push({symbol:s,price:q.price,status:q.stale?"stale":"live",source:q.source});}catch(e){results.push({symbol:s,price:null,status:"unavailable",error:e instanceof Error?e.message:"Feed error"});}}}
 await Promise.all(Array.from({length:4},()=>worker()));
 return json({generated_at:new Date().toISOString(),source:"MT5 broker terminal / OANDA v20 / Twelve Data / Finnhub",results:results.sort((a,b)=>symbols.indexOf(a.symbol)-symbols.indexOf(b.symbol))});
}


type LiveCandle={datetime:string;open:number;high:number;low:number;close:number;volume?:number};
type LiveCandleSet=LiveCandle[]&{feedSource?:string;feedCached?:boolean;feedStale?:boolean;feedTimestamp?:string;feedError?:string};
function sliceLiveCandleSet(rows:LiveCandleSet,start:number):LiveCandleSet{const sliced=rows.slice(start) as LiveCandleSet;sliced.feedSource=rows.feedSource;sliced.feedCached=rows.feedCached;sliced.feedStale=rows.feedStale;sliced.feedTimestamp=rows.feedTimestamp;sliced.feedError=rows.feedError;return sliced;}
type QuoteResult={price:number;source:string;timestamp:string;stale?:boolean};
const providerDataCache=new Map<string,{expires:number;storedAt:number;value:any}>();
function intervalSeconds(i:string){const m:Record<string,number>={"1min":60,"5min":300,"15min":900,"30min":1800,"45min":2700,"1h":3600,"2h":7200,"4h":14400,"1day":86400};return m[i]||900;}
function cacheTtl(i:string){
 // Cache completed OHLC snapshots close to their natural candle cadence.
 // Quote freshness is checked separately; cached candles never make an old quote valid.
 const seconds:Record<string,number>={"1min":20,"5min":45,"15min":90,"30min":120,"45min":180,"1h":180,"2h":240,"4h":300,"1day":600};
 return seconds[i]||90;
}
async function providerCached(env:Env,key:string,ttl:number,loader:()=>Promise<any>,forceRefresh=false){
 if(forceRefresh){
  const value=await loader(),now=Date.now(),entry={expires:now+ttl*1000,storedAt:now,value};
  providerDataCache.set(key,{...entry});
  if(env.EQUITY_STATE){try{await env.EQUITY_STATE.put("market_cache_v2_"+key,JSON.stringify(entry),{expirationTtl:86400});}catch{}}
  return {...value,__cached:false,__stale:false,__storedAt:now};
 }
 const now=Date.now(),mem=providerDataCache.get(key);if(mem&&mem.expires>now)return {...mem.value,__cached:true,__stale:false,__storedAt:mem.storedAt};
 // Do not share in-flight promises across Worker requests: Cloudflare request-bound
 // promises may only be settled within the request that created them. Reuse completed
 // values from the isolate/KV cache instead; concurrent misses may independently load.
 return await (async()=>{let stored:any=null;if(env.EQUITY_STATE){try{const raw=await env.EQUITY_STATE.get("market_cache_v2_"+key);if(raw)stored=JSON.parse(raw);}catch{}}
  if(stored&&Number(stored.expires)>now){providerDataCache.set(key,{expires:Number(stored.expires),storedAt:Number(stored.storedAt),value:stored.value});return {...stored.value,__cached:true,__stale:false,__storedAt:stored.storedAt};}
  try{const value=await loader(),entry={expires:now+ttl*1000,storedAt:Date.now(),value};providerDataCache.set(key,{...entry});if(env.EQUITY_STATE){try{await env.EQUITY_STATE.put("market_cache_v2_"+key,JSON.stringify(entry),{expirationTtl:86400});}catch{}}return {...value,__cached:false,__stale:false,__storedAt:entry.storedAt};}
  catch(err){const stale=mem||stored;if(stale?.value)return {...stale.value,__cached:true,__stale:true,__storedAt:stale.storedAt,__staleReason:err instanceof Error?err.message:String(err)};throw err;}
 })();
}
function finnhubSymbol(s:string):{kind:"forex"|"crypto";symbol:string}|null{
 if(["BTCUSD","ETHUSD","BNBUSD","SOLUSD","XRPUSD","ADAUSD","DOGEUSD","AVAXUSD","DOTUSD","LINKUSD","LTCUSD","BCHUSD","TRXUSD","TONUSD","SHIBUSD","UNIUSD","ATOMUSD","NEARUSD","ETCUSD","XLMUSD","SUIUSD","APTUSD","ARBUSD","OPUSD","INJUSD","FILUSD","ICPUSD","AAVEUSD","MKRUSD","PEPEUSD"].includes(s))return {kind:"crypto",symbol:"BINANCE:"+s.replace("USD","USDT")};
 if(/^[A-Z]{6}$/.test(s))return {kind:"forex",symbol:"OANDA:"+s.slice(0,3)+"_"+s.slice(3)};
 if(s==="XAUUSD"||s==="XAGUSD")return {kind:"forex",symbol:"OANDA:"+s.slice(0,3)+"_"+s.slice(3)};
 return null;
}
async function fetchFinnhubCandles(env:Env,symbol:string,interval:string,count:number):Promise<LiveCandle[]>{
 if(!env.FINNHUB_API_KEY)throw Error("Finnhub backup is not configured.");const m=finnhubSymbol(symbol);if(!m)throw Error("Finnhub backup does not support "+symbol+".");
 const resolution:Record<string,string>={"1min":"1","5min":"5","15min":"15","30min":"30","45min":"60","1h":"60","2h":"60","4h":"240","1day":"D"};
 const seconds=intervalSeconds(interval),to=Math.floor(Date.now()/1000),from=to-Math.max(count*seconds*2,86400),kind=m.kind==="crypto"?"crypto":"forex";
 const url="https://finnhub.io/api/v1/"+kind+"/candle?symbol="+encodeURIComponent(m.symbol)+"&resolution="+(resolution[interval]||"15")+"&from="+from+"&to="+to+"&token="+encodeURIComponent(env.FINNHUB_API_KEY);
 const r=await fetch(url),d:any=await r.json().catch(()=>({}));if(!r.ok||d.s!=="ok"||!Array.isArray(d.t))throw Error(d.error||"Finnhub returned no candles.");
 return d.t.map((t:number,i:number)=>({datetime:new Date(t*1000).toISOString().replace("T"," ").slice(0,19),open:Number(d.o[i]),high:Number(d.h[i]),low:Number(d.l[i]),close:Number(d.c[i]),volume:d.v?.[i]==null?undefined:Number(d.v[i])})).filter((c:LiveCandle)=>[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close)).slice(-count);
}
const CRYPTO_BINANCE:Record<string,string>={BTCUSD:"BTCUSDT",ETHUSD:"ETHUSDT",BNBUSD:"BNBUSDT",SOLUSD:"SOLUSDT",XRPUSD:"XRPUSDT",ADAUSD:"ADAUSDT",DOGEUSD:"DOGEUSDT",AVAXUSD:"AVAXUSDT",DOTUSD:"DOTUSDT",LINKUSD:"LINKUSDT",LTCUSD:"LTCUSDT",BCHUSD:"BCHUSDT",TRXUSD:"TRXUSDT",TONUSD:"TONUSDT",SHIBUSD:"SHIBUSDT",UNIUSD:"UNIUSDT",ATOMUSD:"ATOMUSDT",NEARUSD:"NEARUSDT",ETCUSD:"ETCUSDT",XLMUSD:"XLMUSDT"};
async function fetchBinanceCandles(symbol:string,interval:string,count:number):Promise<LiveCandle[]>{
 const pair=CRYPTO_BINANCE[symbol];if(!pair)throw Error("No Binance Spot mapping for "+symbol+".");
 const iv:Record<string,string>={"1min":"1m","5min":"5m","15min":"15m","30min":"30m","45min":"1h","1h":"1h","2h":"2h","4h":"4h","1day":"1d"};
 const r=await fetch("https://api.binance.com/api/v3/klines?symbol="+pair+"&interval="+(iv[interval]||"15m")+"&limit="+Math.min(500,Math.max(1,count)),{headers:{"Accept":"application/json"}});
 const data:any=await r.json().catch(()=>null);if(!r.ok||!Array.isArray(data))throw Error("Binance Spot candles unavailable ("+r.status+").");
 return data.map((k:any)=>({datetime:new Date(Number(k[0])).toISOString().replace("T"," ").slice(0,19),open:Number(k[1]),high:Number(k[2]),low:Number(k[3]),close:Number(k[4]),volume:Number(k[5])})).filter((c:LiveCandle)=>[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close)).slice(-count);
}
async function fetchBinanceQuote(symbol:string):Promise<QuoteResult>{
 const pair=CRYPTO_BINANCE[symbol];if(!pair)throw Error("No Binance Spot mapping for "+symbol+".");
 const r=await fetch("https://api.binance.com/api/v3/ticker/price?symbol="+pair,{headers:{"Accept":"application/json"}}),d:any=await r.json().catch(()=>({})),price=Number(d.price);
 if(!r.ok||!Number.isFinite(price)||price<=0)throw Error("Binance Spot quote unavailable ("+r.status+").");
 return {price,source:"Binance Spot "+pair,timestamp:new Date().toISOString()};
}
async function optionalProviderJson(response:Response){const data:any=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Provider unavailable");return data;}
async function fetchMt5Quote(env:Env,symbol:string):Promise<QuoteResult>{const r=await mt5BridgeMarket(new Request("https://internal/api/market/mt5/quote?symbol="+encodeURIComponent(symbol)),env);const d=await optionalProviderJson(r);const price=Number(d.price),stamp=String(d.timestamp||"");if(!Number.isFinite(price)||price<=0||d.stale===true)throw new Error(d.error||"MT5 bridge quote is stale or invalid.");return {price,source:"MT5 broker terminal",timestamp:stamp};}
async function fetchOandaQuote(env:Env,symbol:string):Promise<QuoteResult>{const r=await oandaMarket(new Request("https://internal/api/market/oanda/quote?symbol="+encodeURIComponent(symbol)),env);const d=await optionalProviderJson(r);const price=Number(d.price);if(!Number.isFinite(price)||price<=0||d.stale===true)throw new Error(d.error||"OANDA quote is stale or invalid.");return {price,source:"OANDA v20",timestamp:String(d.timestamp||"")};}
async function fetchMt5Candles(env:Env,symbol:string,interval:string,count:number){const tf:Record<string,string>={"1min":"M1","5min":"M5","15min":"M15","30min":"M30","1h":"H1","4h":"H4","1day":"D1"};if(!tf[interval])throw new Error("MT5 bridge does not support "+interval);const r=await mt5BridgeMarket(new Request("https://internal/api/market/mt5/candles?symbol="+encodeURIComponent(symbol)+"&timeframe="+(tf[interval]||"M15")+"&count="+Math.max(20,Math.min(500,count))),env);const d=await optionalProviderJson(r);const rows=Array.isArray(d.values)?d.values:[];if(rows.length<20)throw new Error("MT5 bridge returned fewer than 20 candles.");return rows.map((c:any)=>({datetime:String(c.datetime||""),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume||0)})).filter((c:any)=>[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high));}
async function fetchOandaCandles(env:Env,symbol:string,interval:string,count:number){const tf:Record<string,string>={"1min":"M1","5min":"M5","15min":"M15","30min":"M30","1h":"H1","4h":"H4","1day":"D1"};if(!tf[interval])throw new Error("OANDA does not support "+interval);const r=await oandaMarket(new Request("https://internal/api/market/oanda/candles?symbol="+encodeURIComponent(symbol)+"&timeframe="+(tf[interval]||"M15")+"&count="+Math.max(20,Math.min(500,count))),env);const d=await optionalProviderJson(r);const rows=Array.isArray(d.values)?d.values:[];if(rows.length<20)throw new Error("OANDA returned fewer than 20 candles.");return rows.map((c:any)=>({datetime:String(c.datetime||""),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume||0)})).filter((c:any)=>[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high));}
async function fetchLiveCandles(env:Env,symbol:string,interval:string,outputsize=200,forceRefresh=false):Promise<LiveCandleSet>{
 const bucket=Math.min(500,Math.max(100,Math.ceil(outputsize/100)*100));
 const payload=await providerCached(env,"ohlc_"+symbol+"_"+interval+"_"+bucket,cacheTtl(interval),async()=>{
  let errors:string[]=[];
  if(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET){try{return {rows:await fetchMt5Candles(env,symbol,interval,bucket),source:"MT5 broker terminal"};}catch(e){errors.push("MT5: "+(e instanceof Error?e.message:"unavailable"));}}
  if(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID){try{return {rows:await fetchOandaCandles(env,symbol,interval,bucket),source:"OANDA v20"};}catch(e){errors.push("OANDA: "+(e instanceof Error?e.message:"unavailable"));}}
  if(env.TWELVE_DATA_API_KEY){try{const u="https://api.twelvedata.com/time_series?symbol="+encodeURIComponent(providerSymbol(symbol))+"&interval="+encodeURIComponent(interval)+"&outputsize="+bucket+"&timezone=UTC&apikey="+encodeURIComponent(env.TWELVE_DATA_API_KEY),r=await fetch(u),d:any=await r.json().catch(()=>({}));if(r.ok&&d.status!=="error"&&Array.isArray(d.values)){const rows=d.values.slice().reverse().map((v:any)=>({datetime:String(v.datetime||""),open:Number(v.open),high:Number(v.high),low:Number(v.low),close:Number(v.close),volume:v.volume==null?undefined:Number(v.volume)})).filter((c:LiveCandle)=>[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high));if(rows.length>=20)return {rows,source:"Twelve Data"};}errors.push("Twelve Data: "+String(d.message||"insufficient valid candles"));}catch(e){errors.push("Twelve Data: "+(e instanceof Error?e.message:"request failed"));}}
  if(CRYPTO_BINANCE[symbol]){try{return {rows:await fetchBinanceCandles(symbol,interval,bucket),source:"Binance Spot "+CRYPTO_BINANCE[symbol]};}catch(e){errors.push("Binance: "+(e instanceof Error?e.message:"unavailable"));}}
  try{return {rows:await fetchFinnhubCandles(env,symbol,interval,bucket),source:"Finnhub backup"};}catch(e){errors.push("Finnhub: "+(e instanceof Error?e.message:"unavailable"));}
  throw Error(errors.join(" | ")||"No market-data provider is configured.");
 },forceRefresh);
 const rows=(payload.rows||[]).slice(-outputsize) as LiveCandleSet;rows.feedSource=payload.source||"unknown";rows.feedCached=!!payload.__cached;rows.feedStale=!!payload.__stale;rows.feedTimestamp=new Date(Number(payload.__storedAt)||Date.now()).toISOString();rows.feedError=payload.__staleReason?String(payload.__staleReason):undefined;return rows;
}
async function fetchFinnhubQuote(env:Env,symbol:string):Promise<QuoteResult>{
 if(!env.FINNHUB_API_KEY)throw Error("Finnhub backup is not configured.");const m=finnhubSymbol(symbol);if(!m)throw Error("Finnhub backup does not support "+symbol+".");
 const u="https://finnhub.io/api/v1/quote?symbol="+encodeURIComponent(m.symbol)+"&token="+encodeURIComponent(env.FINNHUB_API_KEY),r=await fetch(u),d:any=await r.json().catch(()=>({})),price=Number(d.c);
 if(!r.ok||!Number.isFinite(price)||price<=0)throw Error(d.error||"Finnhub backup quote unavailable.");return {price,source:"Finnhub backup",timestamp:new Date().toISOString()};
}
async function fetchLiveQuote(env:Env,symbol:string):Promise<QuoteResult>{
 const p=await providerCached(env,"quote_"+symbol,30,async()=>{const errors:string[]=[];
  if(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET){try{return await fetchMt5Quote(env,symbol);}catch(e){errors.push("MT5: "+(e instanceof Error?e.message:"unavailable"));}}
  if(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID){try{return await fetchOandaQuote(env,symbol);}catch(e){errors.push("OANDA: "+(e instanceof Error?e.message:"unavailable"));}}
  if(env.TWELVE_DATA_API_KEY){try{const u="https://api.twelvedata.com/price?symbol="+encodeURIComponent(providerSymbol(symbol))+"&apikey="+encodeURIComponent(env.TWELVE_DATA_API_KEY),r=await fetch(u),d:any=await r.json().catch(()=>({})),price=Number(d.price);if(r.ok&&d.status!=="error"&&Number.isFinite(price)&&price>0)return {price,source:"Twelve Data",timestamp:new Date().toISOString()};errors.push("Twelve Data: "+String(d.message||"quote unavailable"));}catch(e){errors.push("Twelve Data: "+(e instanceof Error?e.message:"request failed"));}}
  if(CRYPTO_BINANCE[symbol]){try{return await fetchBinanceQuote(symbol);}catch(e){errors.push("Binance: "+(e instanceof Error?e.message:"unavailable"));}}
  try{return await fetchFinnhubQuote(env,symbol);}catch(e){errors.push("Finnhub: "+(e instanceof Error?e.message:"unavailable"));}
  throw Error(errors.join(" | ")||"No market-data provider is configured.");
 });return {price:Number(p.price),source:p.source,timestamp:p.timestamp||new Date(Number(p.__storedAt)||Date.now()).toISOString(),stale:!!p.__stale};
}
async function liveCurrencyHeatmap(env:Env){
 if(!env.TWELVE_DATA_API_KEY&&!env.FINNHUB_API_KEY&&!(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID)&&!(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET))return json({error:"Configure OANDA, MT5 bridge, Twelve Data or Finnhub market-data credentials."},503);
 const fxGroups=MARKET_UNIVERSE.filter(g=>g.group==="Forex majors");
 const pairs=fxGroups.flatMap(g=>g.symbols);
 const changes:{symbol:string;base:string;quote:string;changePct:number}[]=[];
 const unavailable:{symbol:string;reason:string}[]=[];let cursor=0;
 async function pull(){while(cursor<pairs.length){const symbol=pairs[cursor++];if(!symbol)continue;try{
  const rows=await fetchLiveCandles(env,symbol,"1h",2);if(rows.length<2)throw new Error("Not enough hourly candles.");
  const first=rows[0]!,last=rows[rows.length-1]!,changePct=(last.close-first.close)/first.close*100;
  changes.push({symbol,base:symbol.slice(0,3),quote:symbol.slice(3,6),changePct});
 }catch(e){unavailable.push({symbol,reason:e instanceof Error?e.message:"Live feed unavailable"});}}}
 await Promise.all(Array.from({length:4},()=>pull()));
 const raw:Record<string,{sum:number;count:number}>={};
 for(const c of changes){for(const [currency,delta] of [[c.base,c.changePct],[c.quote,-c.changePct]] as [string,number][]){raw[currency]??={sum:0,count:0};raw[currency]!.sum+=delta;raw[currency]!.count++;}}
 const averages=Object.entries(raw).map(([currency,v])=>({currency,changePct:v.sum/v.count,pairsCovered:v.count}));
 if(!averages.length)return json({error:"No live FX candle data was returned; heatmap cannot be calculated.",unavailable},503);
 const min=Math.min(...averages.map(x=>x.changePct)),max=Math.max(...averages.map(x=>x.changePct)),span=max-min||1;
 const currencies=averages.map(x=>({...x,strength:Math.round(50+((x.changePct-min)/span-0.5)*100)})).sort((a,b)=>b.strength-a.strength);
 return json({source:"Selected live provider 1-hour candles",generated_at_utc:new Date().toISOString(),method:"Average percentage move across available major/minor FX pairs; base currency gets pair return and quote currency gets inverse return.",pairs_requested:pairs.length,pairs_covered:changes.length,partial:unavailable.length>0,currencies,pair_changes:changes,unavailable});
}
function atrAt(rows:LiveCandle[],end:number,period=14){const start=Math.max(1,end-period+1);let sum=0,n=0;for(let i=start;i<=end;i++){const c=rows[i]!,p=rows[i-1]!;sum+=Math.max(c.high-c.low,Math.abs(c.high-p.close),Math.abs(c.low-p.close));n++;}return n?sum/n:0;}
function detectHistoricalZone(rows:LiveCandle[],signalIndex:number){
 const earliest=Math.max(2,signalIndex-40);let best:any=null;
 for(let start=earliest;start<=signalIndex-4;start++){
  for(let len=1;len<=3;len++){
   const end=start+len-1,departEnd=Math.min(signalIndex-1,end+3);if(end+2>signalIndex)continue;
   const base=rows.slice(start,end+1),atr=atrAt(rows,end,14);if(!(atr>0))continue;
   const high=Math.max(...base.map(c=>c.high)),low=Math.min(...base.map(c=>c.low));
   if(high-low>atr*1.15)continue;
   const bodyHigh=Math.max(...base.map(c=>Math.max(c.open,c.close))),bodyLow=Math.min(...base.map(c=>Math.min(c.open,c.close)));
   const after=rows.slice(end+1,departEnd+1);if(after.length<2)continue;
   const up=Math.max(...after.map((c:any)=>c.close))-high,down=low-Math.min(...after.map((c:any)=>c.close));
   const upBody=after.filter(c=>c.close>c.open).length,downBody=after.filter(c=>c.close<c.open).length;
   let zone:any=null;
   if(up>=atr*1.4&&upBody>=2)zone={type:"demand",proximal:bodyHigh,distal:low};
   else if(down>=atr*1.4&&downBody>=2)zone={type:"supply",proximal:bodyLow,distal:high};
   if(!zone)continue;
   const touches=rows.slice(departEnd+1,signalIndex).filter(c=>c.high>=Math.min(zone.proximal,zone.distal)&&c.low<=Math.max(zone.proximal,zone.distal)).length;
   if(touches>0)continue;
   if(!best||start>best.start)best={...zone,start,end,departEnd,atr};
  }
 }
 return best;
}

function scanLiveSupplyDemand(rows:LiveCandle[],price:number,symbol:string,tf:string,mtf:any={}){
 const seconds:Record<string,number>={M5:300,M15:900,M30:1800,H1:3600,H4:14400,D1:86400};
 const interval=seconds[tf]||3600;
 const isClosed=(c:LiveCandle)=>{const t=Date.parse(c.datetime||"");return Number.isFinite(t)&&Date.now()>=t+interval*1000+2000;};
 const raw=rows.slice(-100),forming=raw.length&&!isClosed(raw[raw.length-1]!)?raw[raw.length-1]!:null;
 const bars=raw.filter(isClosed).slice(-80),lastIndex=bars.length-1,last=bars[lastIndex];
 const atr=lastIndex>=14?atrAt(bars,lastIndex,14):0,structure=marketStructureEvidence(bars),intelligence=analyzeMarketIntelligence(bars),liquidity=liquidityEvidence(bars);
 const formingTouch:any=forming?{datetime:forming.datetime,high:forming.high,low:forming.low,close:forming.close,body_pct:Number((Math.abs(forming.close-forming.open)/Math.max(forming.high-forming.low,1e-12)*100).toFixed(1)),direction:forming.close>forming.open?"bullish":forming.close<forming.open?"bearish":"doji"}:null;
 if(bars.length<35||!(atr>0)||!last)return {signal:"WAIT",setup_signal:"NONE",setup_status:"INSUFFICIENT_CLOSED_DATA",reason:"At least 35 verified, fully closed OHLC candles are required. The forming candle is monitored separately and cannot confirm a trade.",zones:[],market_structure:structure.bias,advanced_market_intelligence:intelligence,forming_candle:formingTouch,execution:"ANALYSIS_ONLY"};
 const higherBiases=Object.entries(mtf).filter(([,v]:any)=>v&&v.status==="derived_from_ohlc").map(([name,v]:any)=>({timeframe:name,bias:v.bias}));
 const candidates:any[]=[];
 const rejectionCounts={base_too_wide:0,weak_or_missing_departure:0,mitigated:0,too_far_from_price:0};
 const first=Math.max(3,bars.length-55);
 for(let start=first;start<=bars.length-5;start++){
  for(let len=1;len<=3;len++){
   const end=start+len-1,departEnd=Math.min(bars.length-2,end+4);
   if(end+2>=bars.length)continue;
   const base=bars.slice(start,end+1),baseHigh=Math.max(...base.map(x=>x.high)),baseLow=Math.min(...base.map(x=>x.low));
   const baseAtr=atrAt(bars,end,14);if(!(baseAtr>0))continue;if(baseHigh-baseLow>baseAtr*1.35){rejectionCounts.base_too_wide++;continue;}
   const bodyHigh=Math.max(...base.map(x=>Math.max(x.open,x.close))),bodyLow=Math.min(...base.map(x=>Math.min(x.open,x.close)));
   const departure=bars.slice(end+1,departEnd+1);if(departure.length<2)continue;
   const up=Math.max(...departure.map(x=>x.close))-baseHigh,down=baseLow-Math.min(...departure.map(x=>x.close));
   const upBodies=departure.filter(x=>x.close>x.open).length,downBodies=departure.filter(x=>x.close<x.open).length;
   let z:any=null;
   if(up>=baseAtr*1.15&&upBodies>=2)z={type:"demand",pattern:bars[start-1]!.close>bars[start-1]!.open?"RBR":"DBR",proximal:bodyHigh,distal:baseLow};
   if(down>=baseAtr*1.15&&downBodies>=2&&(!z||down>up))z={type:"supply",pattern:bars[start-1]!.close>bars[start-1]!.open?"RBD":"DBD",proximal:bodyLow,distal:baseHigh};
   if(!z){rejectionCounts.weak_or_missing_departure++;continue;}
   const lo=Math.min(z.proximal,z.distal),hi=Math.max(z.proximal,z.distal);
   const postDeparture=bars.slice(departEnd+1,bars.length-1);let priorTouches=0,wasInsideZone=false;for(const candle of postDeparture){const insideZone=candle.high>=lo&&candle.low<=hi;if(insideZone&&!wasInsideZone)priorTouches++;wasInsideZone=insideZone;}
   if(priorTouches>1){rejectionCounts.mitigated++;continue;}
   const lastClosedTouch=last.high>=lo&&last.low<=hi;
   const formingTouches=!!forming&&forming.high>=lo&&forming.low<=hi;
   const currentTouch=lastClosedTouch||formingTouches||(price>=lo&&price<=hi);
   const distance=price<lo?lo-price:price>hi?price-hi:0,proximity=distance/atr;
   // Keep untouched, structurally valid zones in the candidate set even when distant. Distance blocks immediate execution, not a pending limit-plan calculation.
   const departureAtr=(z.type==="demand"?up:down)/baseAtr,widthAtr=(hi-lo)/baseAtr;
   const aligned=z.type==="demand"?structure.bias==="bullish"||structure.bos?.direction==="bullish"||structure.choch?.direction==="bullish":structure.bias==="bearish"||structure.bos?.direction==="bearish"||structure.choch?.direction==="bearish";
   const opposed=z.type==="demand"?structure.bias==="bearish"&&structure.bos?.direction!=="bullish":structure.bias==="bullish"&&structure.bos?.direction!=="bearish";
   const pdAligned=structure.premium_discount==="unknown"||(z.type==="demand"?structure.premium_discount==="discount":structure.premium_discount==="premium");
   const expectedSweep=z.type==="demand"?"sell_side_sweep_candidate":"buy_side_sweep_candidate";
   const preZoneSweep=(liquidity.sweeps||[]).filter((x:any)=>x.side===expectedSweep&&Number(x.sweep_index)<start&&start-Number(x.sweep_index)<=12).sort((a:any,b:any)=>b.sweep_index-a.sweep_index)[0]||null;
   const fvgType=z.type==="demand"?"bullish_fvg_candidate":"bearish_fvg_candidate";
   const fvgAfterDeparture=(liquidity.fair_value_gaps||[]).some((g:any)=>g.type===fvgType&&g.index>=end&&g.index<=departEnd+5);
   const flowAligned=z.type==="demand"?intelligence.order_flow.pressure==="buying_pressure_proxy":intelligence.order_flow.pressure==="selling_pressure_proxy";
   const flowOpposed=z.type==="demand"?intelligence.order_flow.pressure==="selling_pressure_proxy":intelligence.order_flow.pressure==="buying_pressure_proxy";
   const htfAligned=higherBiases.filter(x=>x.bias===(z.type==="demand"?"bullish":"bearish"));
   const htfConflict=higherBiases.filter(x=>x.bias===(z.type==="demand"?"bearish":"bullish"));
   const departureVolumes=departure.map(x=>Number(x.volume||0)).filter(v=>v>0),priorVolumes=bars.slice(Math.max(0,start-20),start).map(x=>Number(x.volume||0)).filter(v=>v>0);
   const volumeRatio=departureVolumes.length&&priorVolumes.length?departureVolumes.reduce((a,b)=>a+b,0)/departureVolumes.length/(priorVolumes.reduce((a,b)=>a+b,0)/priorVolumes.length):null;
   const volumeExpansion=volumeRatio!==null&&volumeRatio>=1.35;
   const baseCompression=Math.max(0,1-widthAtr/1.35);
   const score=Math.max(0,Math.min(99,Math.round(58+Math.min(20,departureAtr*10)+baseCompression*8+(priorTouches===0?10:priorTouches===1?7:0)+(volumeExpansion?2:0)+(aligned?2:0)+(opposed?-2:0)+(pdAligned?2:0)+(preZoneSweep?2:0)+(fvgAfterDeparture?2:0)+(flowAligned?2:flowOpposed?-2:0)+(htfAligned.length?Math.min(2,htfAligned.length):0)-(htfConflict.length?Math.min(2,htfConflict.length):0))));
   const evidence=[departureAtr>=1.8?"strong displacement":departureAtr>=1.2?"valid displacement":"weak departure",priorTouches===0?"untouched before current retest":"previously tested",aligned?"structure aligned":opposed?"structure opposed":"structure mixed",preZoneSweep?"pre-formation liquidity sweep":"no pre-formation sweep",fvgAfterDeparture?"post-departure imbalance":"no matching imbalance",volumeExpansion?"departure volume expansion":"no volume expansion",flowAligned?"candle pressure aligned":flowOpposed?"candle pressure opposed":"pressure mixed",htfAligned.length?"higher timeframe alignment":"higher timeframe alignment unverified"];
   candidates.push({...z,lo,hi,start,end,departEnd,priorTouches,lastClosedTouch,formingTouches,currentTouch,proximity,departureAtr,widthAtr,score,atr:baseAtr,aligned,opposed,pdAligned,preZoneSweep,fvgAfterDeparture,flowAligned,flowOpposed,htfAligned,htfConflict,volumeRatio,volumeExpansion,baseCompression,evidence});
  }
 }
 candidates.sort((a,b)=>b.score-a.score||(a.priorTouches-b.priorTouches)||a.proximity-b.proximity);
 // Collapse overlapping candidates from adjacent base windows so one price area is not reported repeatedly.
 const uniqueCandidates:any[]=[];
 for(const candidate of candidates){
  const duplicate=uniqueCandidates.some((kept:any)=>{
   if(kept.type!==candidate.type)return false;
   const overlap=Math.max(0,Math.min(candidate.hi,kept.hi)-Math.max(candidate.lo,kept.lo));
   const smaller=Math.min(candidate.hi-candidate.lo,kept.hi-kept.lo);
   const midpointDistance=Math.abs((candidate.lo+candidate.hi-kept.lo-kept.hi)/2);
   const tolerance=Math.max(candidate.atr*0.12,Math.min(candidate.hi-candidate.lo,kept.hi-kept.lo)*0.25);
   return (smaller>0&&overlap/smaller>=0.6)||midpointDistance<=tolerance;
  });
  if(!duplicate)uniqueCandidates.push(candidate);
 }
 const z=uniqueCandidates.find((c:any)=>c.score>=75&&c.departureAtr>=1.15&&c.widthAtr<=1.35&&c.priorTouches<=1)||uniqueCandidates[0];
 const marketStory:string[]=[];
 marketStory.push("Higher-timeframe structure: "+(higherBiases.length?higherBiases.map(x=>x.timeframe+" "+x.bias).join(", "):"not verified")+".");
 marketStory.push("Closed-candle pressure: "+intelligence.order_flow.pressure.replaceAll("_"," ")+" ("+intelligence.order_flow.score+"/100 proxy).");
 if(intelligence.events.some((e:any)=>e.confirmed_on_close))marketStory.push("A recent liquidity sweep was confirmed by a candle close; the level is an OHLC-derived proxy.");
 else marketStory.push("No recent close-confirmed liquidity sweep was found in the monitored closed candles.");
 if(!z){
  const diagnostics:string[]=[];
  if(rejectionCounts.base_too_wide)diagnostics.push(rejectionCounts.base_too_wide+" candidate bases rejected: base width exceeded 1.35 ATR.");
  if(rejectionCounts.weak_or_missing_departure)diagnostics.push(rejectionCounts.weak_or_missing_departure+" candidate bases rejected: no qualifying directional departure of at least 1.15 ATR with two directional candles.");
  if(rejectionCounts.mitigated)diagnostics.push(rejectionCounts.mitigated+" candidate zones rejected: more than one prior retest/mitigation was detected.");
  if(rejectionCounts.too_far_from_price)diagnostics.push(rejectionCounts.too_far_from_price+" candidate zones rejected: price was more than 0.75 ATR away; distant zones were rejected.");
  if(!diagnostics.length)diagnostics.push("No compact 1–3 candle base followed by qualifying displacement was found in the recent closed-candle sample.");
  diagnostics.push("H4/H1 alignment: "+(higherBiases.length?higherBiases.map(x=>x.timeframe+" "+x.bias).join(", "):"not verified")+".");
  diagnostics.push("Next qualification: wait for a fresh compact base, a decisive displacement close, then a first retest with a fully closed rejection candle. Do not use the forming candle as confirmation.");
  const nextRule="No active zone exists yet. First require a compact base and directional displacement; only after a fresh zone forms should price retest it and close decisively away from the proximal boundary. H4/H1 must not conflict.";
  return {signal:"WAIT",setup_signal:"NONE",setup_status:"NO_VALID_ZONE",reason:"No qualifying institutional-style supply or demand zone survived the current validation scan.",confirmation_rule:nextRule,invalidation_rule:"No active zone thesis exists to invalidate. Once a zone is validated, a decisive candle close beyond its distal boundary invalidates that zone.",plan_explanation:"WAIT is required because no candidate zone passed the base, displacement, freshness and proximity checks. The engine will not invent entry, stop or target levels.",zone_validation_diagnostics:{candidate_scan_bars:Math.min(55,bars.length-5),rejected_candidates:rejectionCounts,explanations:diagnostics},reasons:diagnostics,zones:[],market_structure:structure.bias,market_structure_evidence:structure,liquidity_evidence:liquidity,advanced_market_intelligence:intelligence,forming_candle:formingTouch,market_story:[...marketStory,...diagnostics],summary:"WAIT — no validated zone. Eric has listed the failed checks and the conditions required for a new setup.",execution:"ANALYSIS_ONLY",signal_generated_at:new Date().toISOString(),signal_is_live:true};
 }
 const side=z.type==="demand"?"BUY":"SELL";
 const confirmedCandleTouches=z.lastClosedTouch;
 const confirmedRejection=confirmedCandleTouches&&(z.type==="demand"?last.close>last.open&&last.close>z.proximal&&last.close>=last.low+(last.high-last.low)*.68:last.close<last.open&&last.close<z.proximal&&last.close<=last.low+(last.high-last.low)*.32);
 const formingRejection=!!forming&&z.formingTouches&&(z.type==="demand"?forming.close>forming.open&&forming.close>z.proximal&&forming.close>=forming.low+(forming.high-forming.low)*.68:forming.close<forming.open&&forming.close<z.proximal&&forming.close<=forming.low+(forming.high-forming.low)*.32);
 const htfConflict=z.htfConflict,htfAlignmentCount=z.htfAligned.length;
 const structureAligned=z.aligned&&!z.opposed&&htfConflict.length===0&&higherBiases.length>=2&&htfAlignmentCount>=1; // Context only; not a mandatory S&D zone gate.
 // Separate zone quality from local M15/M5 execution confirmation. A strong fresh
 // zone can produce a conditional plan even while entry-timeframe structure is unconfirmed.
 const zoneQualityGate=z.score>=75&&z.departureAtr>=1.15&&z.widthAtr<=1.35&&z.priorTouches<=1;
 const qualityGate=zoneQualityGate;
 const buffer=atr*.20,plannedEntry=z.proximal,stop=z.type==="demand"?z.distal-buffer:z.distal+buffer,risk=Math.abs(plannedEntry-stop);
 const opposing=candidates.filter((c:any)=>c.type!==z.type).sort((a:any,b:any)=>Math.abs((z.type==="demand"?a.lo-plannedEntry:plannedEntry-a.hi))-Math.abs((z.type==="demand"?b.lo-plannedEntry:plannedEntry-b.hi)))[0];
 const rawTp1=z.type==="demand"?plannedEntry+risk*2.5:plannedEntry-risk*2.5,rawTp2=z.type==="demand"?plannedEntry+risk*3.5:plannedEntry-risk*3.5;
 const opposingDistance=opposing?Math.abs((z.type==="demand"?opposing.lo:opposing.hi)-plannedEntry):Infinity;
 const tp1=opposingDistance<Infinity?(z.type==="demand"?Math.min(rawTp1,plannedEntry+opposingDistance*.9):Math.max(rawTp1,plannedEntry-opposingDistance*.9)):rawTp1;
 const tp2=opposingDistance<Infinity?(z.type==="demand"?Math.min(rawTp2,plannedEntry+opposingDistance*.95):Math.max(rawTp2,plannedEntry-opposingDistance*.95)):rawTp2;
 const rr=risk>0?Math.abs(tp1-plannedEntry)/risk:0;
 const validRisk=risk>0&&rr>=2.5&&tp1>0&&tp2>0&&stop>0&&(z.type==="demand"?stop<plannedEntry&&tp1>plannedEntry:stop>plannedEntry&&tp1<plannedEntry);
 const liveNotInvalidated=z.type==="demand"?price>stop:price<stop;
 const stillNearZone=z.proximity<=0.75;
 // A pending limit order is allowed to wait at an untouched zone even when price is farther than 0.75 ATR away.
 // Proximity is an execution/rejection check, not a requirement for displaying a valid unfilled limit plan.
 const pendingOrderUnfilled=z.type==="demand"?price>plannedEntry:price<plannedEntry;
 // Publish risk-checked research levels when price is approaching OR actively testing the fresh zone.
 // A zone touch is not an entry: it remains WATCHLIST_ONLY until a closed-candle rejection and structure gates pass.
 const zoneBeingTested=!!(z.currentTouch||z.formingTouches||z.lastClosedTouch);
 const planLevelsAvailable=zoneQualityGate&&validRisk&&liveNotInvalidated&&(pendingOrderUnfilled||zoneBeingTested);
 const pendingQualified=planLevelsAvailable&&pendingOrderUnfilled;
 const actionable=!!confirmedRejection&&pendingQualified&&stillNearZone;
 const validationGates=[
  {gate:"zone_quality",passed:zoneQualityGate,reason:zoneQualityGate?"Standard S&D base, displacement, zone width and freshness checks passed (score ≥75).":"Standard S&D quality requires score ≥75, displacement ≥1.15 ATR, width ≤1.35 ATR and no more than one prior retest."},
  {gate:"closed_candle_rejection",passed:!!confirmedRejection,reason:confirmedRejection?"A fully closed candle rejected the zone.":"No fully closed retest-and-rejection candle has confirmed the zone."},
  {gate:"risk_reward",passed:validRisk,reason:validRisk?"Risk geometry clears the 1:1.5 minimum.":"Risk geometry or nearest opposing-zone distance fails the 1:1.5 minimum."},
  {gate:"live_price_invalidation",passed:liveNotInvalidated,reason:liveNotInvalidated?"Price has not crossed the zone invalidation boundary.":"Price crossed the zone invalidation boundary."},
  {gate:"pending_limit_order_unfilled",passed:pendingOrderUnfilled,reason:pendingOrderUnfilled?"Price remains on the approach side of the proximal boundary; the limit plan is still pending.":"Price has reached or crossed the planned entry; wait for a fresh retest/rejection instead of placing a stale pending order."},
  {gate:"execution_proximity",passed:stillNearZone,reason:stillNearZone?"Price is close enough for a rejection-based execution check.":"Price is more than 0.75 ATR away; no market execution/chasing is allowed. A valid pending limit plan may still be displayed."}
 ];
 const failedGates=validationGates.filter(g=>!g.passed);
 const status=actionable?"CONFIRMED":pendingQualified?"PENDING_LIMIT_PLAN":planLevelsAvailable?"ZONE_TEST_AWAITING_CLOSE":formingRejection?"FORMING_REJECTION_CANDIDATE":z.formingTouches?"FORMING_ZONE_INTERACTION":z.lastClosedTouch?"ZONE_TOUCHED_AWAITING_CONFIRMATION":z.currentTouch?"PRICE_AT_ZONE":"NO_QUALIFIED_PLAN";
 const entry_status=actionable?"ENTRY_ZONE_ACTIVE":pendingQualified?"PENDING_LIMIT_PLAN":planLevelsAvailable?"ZONE_TEST_AWAITING_CLOSE":"NOT_VALIDATED";
 const reason=z.type==="demand"?"Standard demand zone: "+z.pattern+" base, "+z.departureAtr.toFixed(2)+" ATR bullish departure.":"Standard supply zone: "+z.pattern+" base, "+z.departureAtr.toFixed(2)+" ATR bearish departure.";
 const flowReason=z.flowAligned?"Recent OHLC pressure proxy supports this zone direction.":z.flowOpposed?"Recent OHLC pressure proxy conflicts with this zone; the zone score is reduced.":"Recent candle pressure is mixed; it is not being treated as order-flow confirmation.";
 const confirmationRule=z.type==="demand"?"Wait for a fully closed candle to retest demand and close bullish back above the proximal boundary. A forming candle is only an early warning.":"Wait for a fully closed candle to retest supply and close bearish back below the proximal boundary. A forming candle is only an early warning.";
 const invalidationRule=z.type==="demand"?"A decisive closed-candle break below "+(z.distal-buffer).toFixed(5)+" invalidates the demand thesis.":"A decisive closed-candle break above "+(z.distal+buffer).toFixed(5)+" invalidates the supply thesis.";
 const planExplanation=(actionable?"Confirmed ":pendingQualified?"Validated pending ":"Qualified zone ")+side+" plan from standard "+z.type+" "+z.pattern+" supply/demand. Entry is the proximal boundary; stop is 0.20 ATR beyond the distal boundary. TP1 targets at least 2.5R and TP2 3.5R where opposing zones permit. Check spread, slippage and position size before entry.";
 marketStory.push(reason);
 marketStory.push(z.preZoneSweep?"Liquidity was swept before the zone formed, strengthening the reversal narrative.":"No nearby pre-formation sweep was verified; the zone is judged primarily by base quality and displacement.");
 marketStory.push(z.fvgAfterDeparture?"A matching fair-value-gap candidate followed the departure, supporting an imbalance narrative.":"No matching post-departure imbalance was detected.");
 marketStory.push(z.volumeExpansion?"Departure volume/tick-volume expanded versus the preceding sample.":"Volume expansion is unavailable or not pronounced; candle pressure remains a proxy.");
 marketStory.push(confirmedRejection?"The latest fully closed candle rejected the zone.":formingRejection?"The forming candle currently resembles a rejection, but it is not confirmed until close.":z.currentTouch?"Price is interacting with the zone; wait for a closed-candle response.":"Price has not completed a retest; do not chase.");
 marketStory.push(structureAligned?"H4/H1 context and entry structure support the candidate.":"Structure alignment is mixed or unavailable; it is recorded as context and does not invalidate an otherwise sound standard S&D zone.");
 marketStory.push(liveNotInvalidated?"Live price has not crossed the invalidation boundary.":"Live price has crossed the invalidation boundary; the setup is blocked.");
 marketStory.push(stillNearZone?"Price remains within 0.75 ATR of the zone.":"Price has moved too far from the zone; do not chase the reaction.");
 marketStory.push(validRisk?"Risk geometry clears the 1:1.5 minimum and targets respect the nearest opposing zone.":"The nearest opposing zone leaves insufficient reward/risk or levels are invalid; no trade is qualified.");
 return {signal:actionable?side:"WAIT",setup_signal:side,setup_status:status,entry_status,validation_gates:validationGates,failed_validation_gates:failedGates,setup_type:z.type.toUpperCase()+" • "+z.pattern+" • STANDARD S&D",invalidation_rule:invalidationRule,confirmation_rule:confirmationRule,plan_explanation:planExplanation,symbol,timeframe:tf,current_price:price,market_structure:structure.bias,market_structure_evidence:structure,liquidity_evidence:liquidity,structure_alignment:{aligned:z.aligned,opposed:z.opposed,premium_discount_aligned:z.pdAligned,pre_formation_sweep:!!z.preZoneSweep,post_departure_imbalance:z.fvgAfterDeparture,flow_aligned:z.flowAligned,flow_opposed:z.flowOpposed,volume_expansion:z.volumeExpansion,higher_timeframes_aligned:z.htfAligned,higher_timeframes_conflicting:htfConflict},higher_timeframe_structure:mtf,advanced_market_intelligence:intelligence,forming_candle:formingTouch,bias:actionable?(side==="BUY"?"Long (Institutional Demand)":"Short (Institutional Supply)"):"Wait for Pullback",confidence:planLevelsAvailable?z.score:null,evidence_score:planLevelsAvailable?z.score:null,trade_plan_score:planLevelsAvailable?z.score:null,entry_price:planLevelsAvailable?plannedEntry:null,entry_zone:planLevelsAvailable?z.lo.toFixed(5)+" – "+z.hi.toFixed(5):null,stop_loss:planLevelsAvailable?stop:null,tp1:planLevelsAvailable?tp1:null,tp2:planLevelsAvailable?tp2:null,risk_reward:planLevelsAvailable&&validRisk?"1:"+rr.toFixed(2):"—",zone_strength_score:z.score,plan_levels_status:actionable?"CONFIRMED":pendingQualified?"PENDING_VALIDATION":planLevelsAvailable?"WATCHLIST_ONLY_STRUCTURE_UNCONFIRMED":"NO_VALID_LEVELS",plan_status:actionable?"CONFIRMED ENTRY — CLOSED-CANDLE REJECTION PASSED":pendingQualified?"PENDING "+side+" LIMIT — FRESH ZONE AND RISK CHECKS PASSED":planLevelsAvailable?"ZONE TESTED — WAIT FOR CLOSED-CANDLE REJECTION":"NO QUALIFIED TRADE PLAN",zones:uniqueCandidates.filter((c:any)=>c.score>=75&&c.departureAtr>=1.15&&c.widthAtr<=1.35&&c.priorTouches<=1).slice(0,5).map((c:any)=>({id:"INST-"+c.start+"-"+c.end,type:c.type,pattern:c.pattern,freshness:c.priorTouches===0?"Fresh before current retest":c.priorTouches===1?"Tested Once":"Mitigated",strength_score:c.score,proximal_price:c.proximal,distal_price:c.distal,start_bar_ratio:c.start/(bars.length-1),end_bar_ratio:c.end/(bars.length-1),reason:c.type+" "+c.pattern+"; "+c.departureAtr.toFixed(2)+" ATR displacement; "+c.evidence.join("; ")+".",departure_atr:Number(c.departureAtr.toFixed(2)),zone_width_atr:Number(c.widthAtr.toFixed(2)),retest_count:c.priorTouches+(c.lastClosedTouch?1:0),pre_formation_sweep:!!c.preZoneSweep,post_departure_imbalance:c.fvgAfterDeparture,volume_ratio:c.volumeRatio===null?null:Number(c.volumeRatio.toFixed(2)),evidence:c.evidence})),reasons:[reason,flowReason,z.preZoneSweep?"A liquidity-sweep candidate occurred shortly before the base formed.":"No nearby pre-formation sweep was confirmed.",z.fvgAfterDeparture?"A directional FVG candidate appeared after departure.":"No matching post-departure FVG candidate.",confirmedRejection?"A fully closed candle rejected the zone.":formingRejection?"The live candle is showing a developing rejection; wait for close.":"No closed-candle rejection has been confirmed.",structureAligned?"H4/H1 and entry structure are directionally supportive.":"Higher-timeframe alignment is incomplete or conflicting.",validRisk?"Targets are capped before the nearest opposing zone and pass the 1:2.5 minimum.":"Risk/reward fails the 1:2.5 minimum or opposing-zone constraint.",actionable?"The standard supply/demand zone, closed-candle retest and risk checks passed. Optional structure and confluence evidence is shown separately.":"The setup remains conditional; no entry is approved."],market_story:marketStory,summary:actionable?side+" confirmed after a closed-candle reaction at a high-quality standard "+z.type+" zone.":"A "+side+" "+status.toLowerCase().replaceAll("_"," ")+" candidate is being monitored. The standard S&D zone is identified; wait for the closed-candle retest and risk checks where still pending.",market_data_source:"Verified server-side closed OHLC + live quote",execution:"ANALYSIS_ONLY — no order was placed.",signal_generated_at:new Date().toISOString(),strategy:"Standard Supply & Demand: RBR/DBR/RBD/DBD base and departure detection; BOS, flip, sweep, stacking, HTF, premium/discount and freshness are supporting analysis overlays, not mandatory confirmation rules.",signal_is_live:true};
}
async function runHistoricalBacktest(req:Request,env:Env){
 const b:any=await req.json().catch(()=>null);if(!b||typeof b!=="object")return json({error:"JSON backtest settings required."},400);
 const symbol=String(b.symbol||"XAUUSD").toUpperCase(),tf=String(b.timeframe||"H1").toUpperCase();
 const intervalMap:Record<string,string>={M5:"5min",M15:"15min",M30:"30min",H1:"1h",H4:"4h",D1:"1day"};
 if(!/^[A-Z0-9._-]{3,24}$/.test(symbol)||!intervalMap[tf])return json({error:"Select a supported symbol and timeframe."},400);
 const riskPct=Math.min(2,Math.max(.1,Number(b.riskPct)||1)),rr=Math.min(6,Math.max(1,Number(b.rewardRisk)||2));
 const initial=Math.max(100,Number(b.initialBalance)||10000);
 const spreadCostR=Math.min(1,Math.max(0,Number(b.spreadCostR)||0));
 const slippageCostR=Math.min(1,Math.max(0,Number(b.slippageCostR)||0));
 const commissionCostR=Math.min(1,Math.max(0,Number(b.commissionCostR)||0));
 const totalCostR=spreadCostR+slippageCostR+commissionCostR;
 if(totalCostR>=1.5)return json({error:"Combined execution costs must be below 1.5R."},400);
 let rows:LiveCandle[];try{rows=await fetchLiveCandles(env,symbol,intervalMap[tf]!,Math.min(500,Math.max(100,Number(b.candles)||400)));}catch(e){return json({error:e instanceof Error?e.message:"Historical live-feed request failed."},503);}
 if(rows.length<80)return json({error:"At least 80 verified historical candles are required. Returned: "+rows.length},503);
 const trades:any[]=[];let equity=initial,peak=initial,maxDd=0,win=0,loss=0,grossWin=0,grossLoss=0,ambiguousBars=0;
 for(let i=40;i<rows.length-2;i++){
  const zone=detectHistoricalZone(rows,i);if(!zone)continue;
  const c=rows[i]!,lo=Math.min(zone.proximal,zone.distal),hi=Math.max(zone.proximal,zone.distal);
  const touched=c.low<=hi&&c.high>=lo;
  const rejected=zone.type==="demand"?c.close>c.open&&c.close>zone.proximal:c.close<c.open&&c.close<zone.proximal;
  if(!touched||!rejected)continue;
  const side=zone.type==="demand"?"BUY":"SELL",entry=rows[i+1]!.open,stop=side==="BUY"?zone.distal-zone.atr*.15:zone.distal+zone.atr*.15,risk=Math.abs(entry-stop);
  if(!(risk>0))continue;
  const target=side==="BUY"?entry+risk*rr:entry-risk*rr;let outcome:"WIN"|"LOSS"|"OPEN"="OPEN",exit=rows[rows.length-1]!.close,exitIndex=rows.length-1,ambiguousIntrabar=false;
  for(let j=i+1;j<rows.length;j++){const bar=rows[j]!;const hitStop=side==="BUY"?bar.low<=stop:bar.high>=stop,hitTarget=side==="BUY"?bar.high>=target:bar.low<=target;
   if(hitStop&&hitTarget){ambiguousBars++;ambiguousIntrabar=true;}
   // Conservative OHLC assumption: if SL and TP both occur inside one candle, count SL first.
   if(hitStop){outcome="LOSS";exit=stop;exitIndex=j;break;}
   if(hitTarget){outcome="WIN";exit=target;exitIndex=j;break;}
  }
  const grossR=outcome==="WIN"?rr:outcome==="LOSS"?-1:((side==="BUY"?exit-entry:entry-exit)/risk);
  const netR=grossR-totalCostR;
  const pnl=equity*riskPct/100*netR;equity+=pnl;if(outcome!=="OPEN"){if(netR>0){win++;grossWin+=pnl;}else{loss++;grossLoss+=Math.abs(pnl);}}
  peak=Math.max(peak,equity);maxDd=Math.max(maxDd,(peak-equity)/peak*100);
  trades.push({time:rows[i]!.datetime,symbol,side,entry,stop_loss:stop,take_profit:target,outcome,gross_r_multiple:Number(grossR.toFixed(2)),net_r_multiple:Number(netR.toFixed(2)),r_multiple:Number(netR.toFixed(2)),execution_cost_r:totalCostR,pnl:Number(pnl.toFixed(2)),ambiguous_intrabar:ambiguousIntrabar});
  i=Math.max(i,exitIndex-1);
 }
 const closed=win+loss,profitFactor=grossLoss?grossWin/grossLoss:grossWin?null:0;
 return json({symbol,timeframe:tf,source:"Twelve Data/Finnhub historical OHLC",generated_at_utc:new Date().toISOString(),candles_tested:rows.length,first_candle:rows[0]!.datetime,last_candle:rows[rows.length-1]!.datetime,initial_balance:initial,final_equity:Number(equity.toFixed(2)),net_profit:Number((equity-initial).toFixed(2)),return_pct:Number(((equity/initial-1)*100).toFixed(2)),risk_per_trade_pct:riskPct,target_risk_reward:rr,total_trades:trades.length,closed_trades:closed,open_at_end:trades.filter(t=>t.outcome==="OPEN").length,wins:win,losses:loss,win_rate_pct:closed?Number((win/closed*100).toFixed(1)):0,profit_factor:profitFactor===null?"Not meaningful (no losses)":Number(profitFactor.toFixed(2)),max_drawdown_pct:Number(maxDd.toFixed(2)),execution_costs_r:{spread:spreadCostR,slippage:slippageCostR,commission:commissionCostR,total:totalCostR},ambiguous_intrabar_cases:ambiguousBars,limitations:"OHLC proxy backtest; max 500 available candles; no tick replay, broker-specific fills or walk-forward guarantee. If SL and TP both touch in one candle, SL is assumed first.",trades,equity_curve:[{label:"Start",equity:initial},...trades.map((t,i)=>({label:t.time,equity:Number((trades.slice(0,i+1).reduce((a,x)=>a+x.pnl,initial)).toFixed(2))}))]});
}

const DAILY_CANDIDATES=["XAUUSD","EURUSD","GBPUSD","USDJPY","AUDUSD"];
const DAILY_SCHEMA:any={type:"OBJECT",properties:{signal:{type:"STRING",enum:["BUY","SELL","WAIT"]},symbol:{type:"STRING"},confidence:{type:"INTEGER"},entry_zone:{type:"STRING"},stop_loss:{type:"STRING"},tp1:{type:"STRING"},tp2:{type:"STRING"},risk_reward:{type:"STRING"},reasons:{type:"ARRAY",items:{type:"STRING"}},invalidation:{type:"STRING"},setup_type:{type:"STRING"}},required:["signal","symbol","confidence","entry_zone","stop_loss","tp1","tp2","risk_reward","reasons","invalidation","setup_type"]};
async function signalOfDay(_req:Request,env:Env){
 if(!env.TWELVE_DATA_API_KEY)return json({error:"TWELVE_DATA_API_KEY is not configured."},503);
 const h1Candidates:any[]=[];const h1Failures:{symbol:string;reason:string}[]=[];let cursor=0;
 async function pullH1(){while(cursor<DAILY_CANDIDATES.length){const symbol=DAILY_CANDIDATES[cursor++];if(!symbol)continue;try{const candles=await fetchLiveCandles(env,symbol,"1h",60);if(candles.length>=30)h1Candidates.push({symbol,candles:candles.slice(-50).map(c=>({time:c.datetime,open:c.open,high:c.high,low:c.low,close:c.close}))});else h1Failures.push({symbol,reason:"Only "+candles.length+" valid H1 candles returned; 30 required."});}catch(e){h1Failures.push({symbol,reason:e instanceof Error?e.message:"Live H1 feed unavailable."});} }}
 await Promise.all([pullH1(),pullH1()]);
 if(!h1Candidates.length)return json({error:"No candidate markets returned enough verified H1 candles. No pulse signal was generated.",unavailable:h1Failures,markets_checked:DAILY_CANDIDATES},503);
 const shortlistRaw=await ai(env,[{role:"user",parts:[{text:"Rank these live H1 candle series for the strongest potential institutional supply/demand setup. Consider directional structure, compact base, displacement, liquidity sweep, and pullback potential. Return the symbol of the single best candidate from the supplied list only. This is a shortlist, not a trade signal; choose WAIT if none has useful evidence. Data: "+JSON.stringify(h1Candidates)}]}],"You are Eric's first-pass market scanner. Select only a candidate present in the supplied H1 data. Do not invent a trade or price levels.",DAILY_SCHEMA);
 let shortlist:any;try{shortlist=JSON.parse(shortlistRaw)}catch{return json({error:"Eric could not rank the live market shortlist."},502)}
 let selected=h1Candidates.find(x=>x.symbol===String(shortlist.symbol||"").toUpperCase());
 if(!selected)return json({signal:"WAIT",symbol:"—",confidence:0,reasons:["Eric could not select a supported market from the verified H1 shortlist. No trade was generated."],markets_checked:h1Candidates.map(x=>x.symbol),source:"Twelve Data H1 candles + Eric AI"},200);
 const extra:any={};for(const [tf,iv] of [["H4","4h"],["M15","15min"],["M5","5min"]] as [string,string][]){try{const rows=await fetchLiveCandles(env,selected.symbol,iv,60);if(rows.length<30)throw Error("Insufficient candles");extra[tf]=rows.slice(-50).map(c=>({time:c.datetime,open:c.open,high:c.high,low:c.low,close:c.close}));}catch(e){return json({error:"Pulse scan selected "+selected.symbol+" but "+tf+" live candles are unavailable. No signal was issued.",markets_checked:h1Candidates.map(x=>x.symbol)},503);}}
 const allTf={H1:selected.candles,...extra};
 const raw=await ai(env,[{role:"user",parts:[{text:"UTC date: "+new Date().toISOString().slice(0,10)+". Final multi-timeframe analysis for "+selected.symbol+". H4 = institutional bias, H1 = structure and swing direction, M15 = supply/demand base, departure displacement, freshness and liquidity, M5 = entry rejection/confirmation. Use only these verified live OHLC candles: "+JSON.stringify(allTf)+". Identify DBR/RBD/RBR/DBD. Return BUY or SELL only when a strong fresh/at-most-once-tested zone, directional structure, liquidity context, M5 confirmation and minimum 1:2 reward-to-risk all align. Otherwise WAIT. Numeric entry, stop and targets must be derived from supplied candles. No invented levels or guaranteed outcomes."}]}],"You are Eric, Patwin AI's strict institutional Supply & Demand analyst. Use only the supplied four timeframe candles. Never invent zones or price levels. A WAIT decision is correct whenever evidence is incomplete or conflicting. Confidence is evidence strength, not win probability.",DAILY_SCHEMA);
 let d:any;try{d=JSON.parse(raw)}catch{return json({error:"Eric returned invalid structured pulse analysis."},502)}
 const candidateSymbol=String(d.symbol||"").toUpperCase(),side=String(d.signal||"").toUpperCase();
 const numeric=(v:any)=>{const n=Number(String(v??"").replace(/,/g,"").match(/-?\d+(?:\.\d+)?/)?.[0]);return Number.isFinite(n)?n:null;};
 const entry=numeric(d.entry_zone),stop=numeric(d.stop_loss),tp=numeric(d.tp1),confidence=Math.max(0,Math.min(100,Math.round(Number(d.confidence)||0)));
 const validDirection=side==="BUY"?entry!==null&&stop!==null&&tp!==null&&stop<entry&&tp>entry:side==="SELL"?entry!==null&&stop!==null&&tp!==null&&stop>entry&&tp<entry:false;
 const rr=validDirection&&entry!==null&&stop!==null&&tp!==null?Math.abs(tp-entry)/Math.abs(entry-stop):0;
 const valid=candidateSymbol===selected.symbol&&["BUY","SELL"].includes(side)&&confidence>=75&&validDirection&&rr>=2&&String(d.invalidation||"").trim().length>8;
 d.confidence=confidence;d.signal=valid?side:"WAIT";
 if(!valid){d.entry_zone="No trade";d.stop_loss="—";d.tp1="—";d.tp2="—";d.risk_reward="—";d.invalidation="No setup qualified across verified H4/H1/M15/M5 evidence.";d.reasons=Array.isArray(d.reasons)&&d.reasons.length?d.reasons:["No market met the strict multi-timeframe S&D criteria."];}
 return json({...d,symbol:selected.symbol,generated_at_utc:new Date().toISOString(),timeframes_checked:["H4","H1","M15","M5"],markets_checked:h1Candidates.map(x=>x.symbol),source:"Twelve Data live H1 shortlist + H4/H1/M15/M5 validation + Eric AI",evidence_only:true,execution:"ANALYSIS_ONLY — no order was placed."});
}


interface TrustedAccountMetrics { balance:number; equity:number; dailyStartEquity:number; initialBalance:number; dailyDrawdownPct:number; totalDrawdownPct:number; utcDate:string; }
async function fetchTrustedAccountMetrics(env:Env,accountId:string):Promise<TrustedAccountMetrics>{
 if(!env.EQUITY_STATE)throw new Error("EQUITY_STATE KV binding is required; live execution is locked.");
 const base=(env.METAAPI_REGION_URL||"https://mt-client-api-v1.new-york.agiliumtrade.ai").replace(/\/+$/,"");
 const res=await fetch(`${base}/users/current/accounts/${encodeURIComponent(accountId)}/account-information`,{headers:{"Accept":"application/json","auth-token":env.METAAPI_TOKEN||""}});
 if(!res.ok)throw new Error(`Trusted account monitor failed (${res.status}).`);
 const info:any=await res.json();const balance=Number(info.balance),equity=Number(info.equity??info.balance);
 if(!(balance>0)||!(equity>0))throw new Error("MetaApi returned invalid account balance/equity.");
 const utcDate=new Date().toISOString().slice(0,10),key=`dd:${accountId}:${utcDate}`;
 const stored=await env.EQUITY_STATE.get(key);
 let dailyStartEquity:number;
 if(stored!==null){
  const n=Number(stored);
  if(!Number.isFinite(n)||n<=0)throw new Error("Stored daily equity baseline is invalid; risk monitor locked.");
  // Preserve the first observed equity for this UTC day; do not reset it on deposits or later snapshots.
  dailyStartEquity=n;
 }else{
  dailyStartEquity=equity;
  await env.EQUITY_STATE.put(key,String(dailyStartEquity),{expirationTtl:172800});
 }
 const initialBalance=Number(env.INITIAL_ACCOUNT_BALANCE);if(!(initialBalance>0))throw new Error("INITIAL_ACCOUNT_BALANCE must be configured to enforce total drawdown.");
 return {balance,equity,dailyStartEquity,initialBalance,dailyDrawdownPct:Math.max(0,(dailyStartEquity-equity)/dailyStartEquity*100),totalDrawdownPct:Math.max(0,(initialBalance-equity)/initialBalance*100),utcDate};
}
async function mt5ConnectionStatus(env:Env){
 if(!env.METAAPI_TOKEN||!env.METAAPI_ACCOUNT_ID)return json({configured:false,connected:false,funded:false,canExecute:false,riskMonitorReady:false,status:"not_configured",message:"MetaApi token or account ID is not configured in Worker secrets."});
 const base=(env.METAAPI_REGION_URL||"https://mt-client-api-v1.new-york.agiliumtrade.ai").replace(/\/+$/,"");
 const headers={"Accept":"application/json","auth-token":env.METAAPI_TOKEN};
 // Account existence and deployment metadata belong to the Provisioning API,
 // not the regional terminal API. The terminal API exposes subresources such
 // as /account-information; GET on the account root there returns 404.
 const accountRes=await fetch(`https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(env.METAAPI_ACCOUNT_ID)}`,{headers});
 if(!accountRes.ok){
  return json({configured:true,connected:false,funded:false,canExecute:false,riskMonitorReady:false,status:"account_check_failed",message:`MetaApi provisioning account lookup failed (${accountRes.status}).`,diagnostics:{provisioningHttpStatus:accountRes.status,configuredRegion:base.match(/mt-client-api-v1\\.([^.]+)/)?.[1]||"unknown"}},502);
 }
 const account:any=await accountRes.json().catch(()=>({}));
 const connection=String(account.connectionStatus||account.connection_status||"UNKNOWN").toUpperCase();
 const state=String(account.state||"UNKNOWN").toUpperCase();
 const infoRes=await fetch(`${base}/users/current/accounts/${encodeURIComponent(env.METAAPI_ACCOUNT_ID)}/account-information`,{headers});
 let info:any={},balance:number|null=null,equity:number|null=null,credit:number|null=null,margin:number|null=null,freeMargin:number|null=null,infoError:string|null=null;
 if(infoRes.ok){info=await infoRes.json().catch(()=>({}));const b=Number(info.balance),e=Number(info.equity??info.balance);balance=Number.isFinite(b)?b:null;equity=Number.isFinite(e)?e:null;credit=Number.isFinite(Number(info.credit))?Number(info.credit):null;margin=Number.isFinite(Number(info.margin))?Number(info.margin):null;freeMargin=Number.isFinite(Number(info.freeMargin))?Number(info.freeMargin):null;}
 else infoError=`Account metrics unavailable (${infoRes.status}).`;
 const connected=connection==="CONNECTED",funded=balance!==null&&balance>0;
 const initialConfigured=Number(env.INITIAL_ACCOUNT_BALANCE)>0;
 let canExecute=connected&&funded&&initialConfigured&&!!env.EQUITY_STATE&&!!env.MT5_EXECUTION_SECRET;
 let riskMetrics:TrustedAccountMetrics|null=null,riskMonitorError:string|null=null,riskMonitorReady=false;
 if(connected&&funded&&initialConfigured&&env.EQUITY_STATE){
  try{riskMetrics=await fetchTrustedAccountMetrics(env,String(env.METAAPI_ACCOUNT_ID));riskMonitorReady=true;}
  catch(e){riskMonitorError=e instanceof Error?e.message:"Trusted account risk monitor unavailable.";canExecute=false;}
 }else if(!initialConfigured)riskMonitorError="INITIAL_ACCOUNT_BALANCE is not configured; total drawdown cannot be calculated.";
 else if(!env.EQUITY_STATE)riskMonitorError="EQUITY_STATE KV binding is missing; persistent drawdown monitoring is unavailable.";
 if(!env.MT5_EXECUTION_SECRET)canExecute=false;
 let status="disconnected",message="MetaApi account is not connected. Check its broker login, server and deployment in MetaApi.";
 if(connected&&!funded){status="waiting_for_funds";message="MT5 is connected, but the broker reports zero or unavailable balance. No orders can be sent.";}
 else if(connected&&funded&&!riskMonitorReady){status="risk_monitor_locked";message="MT5 is connected, but live drawdown monitoring is incomplete: "+(riskMonitorError||"server-side controls are not configured.");}
 else if(connected&&funded&&riskMonitorReady&&!env.MT5_EXECUTION_SECRET){status="connected_monitor_only";message="Live Headway metrics and drawdown monitoring are verified. Execution secret is not configured; orders remain locked.";}
 else if(connected&&funded&&riskMonitorReady&&canExecute){status="connected";message="Live Headway metrics and server-side drawdown monitor are verified. Automatic strategy execution still requires separate safety validation.";}
 else if(state!=="DEPLOYED"){status="not_deployed";message="MetaApi account is not deployed. Deploy it in MetaApi dashboard; Patwin will then monitor the connection.";}
 else if(infoError){status="metrics_unavailable";message=infoError+" Connection state is separate from balance verification.";}
 return json({configured:true,connected,funded,balance,equity,credit,margin,freeMargin,currency:typeof info.currency==="string"?info.currency:null,broker:account.broker||info.broker||null,server:account.server||info.server||null,tradeAllowed:info.tradeAllowed===true,accountState:state,connectionStatus:connection,status,canExecute,riskMonitorReady,dailyDrawdownPct:riskMetrics?.dailyDrawdownPct??null,totalDrawdownPct:riskMetrics?.totalDrawdownPct??null,dailyStartEquity:riskMetrics?.dailyStartEquity??null,initialBalance:riskMetrics?.initialBalance??(initialConfigured?Number(env.INITIAL_ACCOUNT_BALANCE):null),riskMonitorError,message,checkedAt:new Date().toISOString()});
}

async function mt5ExecutionReadiness(env:Env){
 const checks:any[]=[];
 const credentials=!!(env.METAAPI_TOKEN&&env.METAAPI_ACCOUNT_ID);
 checks.push({id:"metaapi_credentials",ok:credentials,detail:credentials?"Server-side MetaApi credentials are present.":"MetaApi token/account ID are not configured."});
 const syncResponse=await metaApiSyncCall(env,"status");
 const sync:any=syncResponse.ok?await syncResponse.json().catch(()=>({})):({error:"MetaApi synchronization status unavailable."});
 const age=Date.now()-Date.parse(String(sync.lastEventAt||""));
 const synchronized=sync.synchronized===true&&sync.terminalSynchronized===true&&sync.connectedToBroker===true&&sync.authenticated===true&&Number.isFinite(age)&&age>=0&&age<=45000;
 checks.push({id:"broker_stream",ok:synchronized,detail:synchronized?"Broker terminal synchronization is fresh.":String(sync.error||"Broker terminal synchronization is not verified or is stale.")});
 checks.push({id:"durable_ledger",ok:!!env.FLIP_DB,detail:env.FLIP_DB?"Cloudflare D1 execution ledger binding is present.":"D1 execution ledger binding is missing."});
 checks.push({id:"server_order_lifecycle",ok:false,detail:"Order submission, durable intent lifecycle, fill verification, SL/TP protection and settlement are not yet enabled as one tested execution path."});
 checks.push({id:"owner_live_authorization",ok:false,detail:"Live trading remains locked until the owner explicitly authorizes it after end-to-end verification."});
 return json({service:"Patwin AI / Eric AI",mode:"cloud_monitoring_and_preflight",status:"locked",execution_enabled:false,broker_order_submitted:false,checks,broker_sync:{synchronized,connected:sync.connectedToBroker===true,authenticated:sync.authenticated===true,last_event_at:sync.lastEventAt||null,event_age_ms:Number.isFinite(age)?age:null},next_step:"Complete and verify the server-side order lifecycle and recovery tests, then request explicit owner activation. A phone-side setting cannot unlock trading."});
}


function candleTimeMs(value:unknown):number{
 const raw=String(value||"").trim();
 if(!raw)return NaN;
 const normalized=/Z$|[+-]\\d{2}:?\\d{2}$/.test(raw)?raw:raw.replace(" ","T")+"Z";
 return Date.parse(normalized);
}
async function mt5HtfM15Analysis(req:Request,env:Env){
 const body:any=await req.json().catch(()=>null);
 if(!body||typeof body!=="object")return json({error:"JSON analysis settings required."},400);
 const symbol=String(body.symbol||"XAUUSD").trim().toUpperCase();
 if(!/^[A-Z0-9._-]{3,24}$/.test(symbol))return json({error:"Invalid symbol."},400);
 const minScoreRaw=body.min_zone_score===undefined?75:Number(body.min_zone_score);
 if(!Number.isFinite(minScoreRaw)||minScoreRaw<50||minScoreRaw>95)return json({error:"min_zone_score must be between 50 and 95."},400);
 let h4:LiveCandleSet=[] as LiveCandleSet,m15:LiveCandleSet=[] as LiveCandleSet,quote:any=null;
 try{
  [h4,m15,quote]=await Promise.all([
   fetchLiveCandles(env,symbol,"4h",250,true),
   fetchLiveCandles(env,symbol,"15min",120,true),
   fetchLiveQuote(env,symbol)
  ]);
  if(h4.length<60||m15.length<60)throw new Error("Insufficient verified candle history: at least 60 H4 and 60 M15 candles are required.");
  if(h4.feedStale||m15.feedStale||quote?.stale)throw new Error("Stale market data cannot be used for H4 to M15 analysis.");
  if(!Number.isFinite(Number(quote?.price))||Number(quote.price)<=0)throw new Error("A valid live quote is required.");
  if(quote.source!==h4.feedSource||quote.source!==m15.feedSource)throw new Error("Quote, H4 candles and M15 candles must come from the same provider.");
  const now=Date.now();
  const h4Age=(now-candleTimeMs(h4.at(-1)?.datetime))/1000;
  const m15Age=(now-candleTimeMs(m15.at(-1)?.datetime))/1000;
  if(!Number.isFinite(h4Age)||h4Age< -30||h4Age>14400*2.5)throw new Error("Latest H4 candle is stale or has an invalid timestamp.");
  if(!Number.isFinite(m15Age)||m15Age< -30||m15Age>900*2.5)throw new Error("Latest M15 candle is stale or has an invalid timestamp.");
  const h4SnapshotAge=(now-Date.parse(String(h4.feedTimestamp||"")))/1000;
  const m15SnapshotAge=(now-Date.parse(String(m15.feedTimestamp||"")))/1000;
  if(!Number.isFinite(h4SnapshotAge)||h4SnapshotAge>cacheTtl("4h")*1.5+30||
     !Number.isFinite(m15SnapshotAge)||m15SnapshotAge>cacheTtl("15min")*1.5+30)throw new Error("Market-data snapshot is too old.");
 }catch(error){
  return json({engine:"Patwin AI H4->M15 Anylaser",symbol,analysis_allowed:false,execution_enabled:false,error:error instanceof Error?error.message:"Verified market data unavailable.",h4_count:h4?.length||0,m15_count:m15?.length||0,h4_source:h4?.feedSource||null,m15_source:m15?.feedSource||null},503);
 }
 const h4Rows=h4.map(c=>({open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume||0),datetime:String(c.datetime||"")}));
 const m15Rows=m15.map(c=>({time:String(c.datetime||""),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume||0)}));
 const h4Structure=analyzeInstitutionalStructure(h4Rows as any);
 const h4Bias=String((h4Structure as any)?.bias||"unknown").toLowerCase();
 const normalizedBias=h4Bias==="bullish"||h4Bias==="bearish"?h4Bias:"range_or_transition";
 const deterministic=analyzeH4M15({symbol,currentPrice:Number(quote.price),h4Bias:normalizedBias as any,m15Candles:m15Rows,minZoneScore:minScoreRaw});
 const currencyMap:Record<string,string[]>={XAUUSD:["USD"],EURUSD:["EUR","USD"],GBPUSD:["GBP","USD"],USDJPY:["USD","JPY"],BTCUSD:["USD"]};
 const newsFeed=await fetchLiveEconomicEvents(env,currencyMap[symbol]||["USD"]);
 const newsContext=newsFeed.events.length?newsFeed.events.map(e=>({title:e.title,currency:e.currency,impact:e.impact,minutes_from_now:e.minutes_from_now,risk_tier:e.risk_tier,actual:e.actual,estimate:e.estimate})).map(e=>e.impact==="High"&&Math.abs(e.minutes_from_now)<=60?"HIGH IMPACT event within 60 minutes: "+JSON.stringify(e):JSON.stringify(e)).join("\n"):"News IQ unavailable; source="+newsFeed.source+"; "+(newsFeed.error||"No verified events returned.");
 const result=await applyEricGeminiDecision(env,deterministic,newsContext);
 return json({...result,generated_at_utc:new Date().toISOString(),market_data:{source:quote.source,h4_count:h4.length,m15_count:m15.length,h4_last_candle:h4.at(-1)?.datetime,m15_last_candle:m15.at(-1)?.datetime,quote_timestamp:quote.timestamp,news_source:newsFeed.source,news_event_count:newsFeed.events.length},decision_engine:"Gemini Eric AI replacing deterministic BUY/SELL decision; standard Anylaser S&D detector remains the zone evidence source.",policy:"Read-only analysis. Standard Anylaser Supply & Demand zones are detected first; Gemini Eric AI makes the BUY/SELL/WAIT decision. H4 direction, zone score >=75, zone proximity, valid stop beyond distal edge and minimum 1:2.5 reward/risk are independently enforced. Supporting institutional concepts are not mandatory trade confirmations. No broker order can be submitted from this route."});
}

async function executeMetaApiTrade(req:Request,env:Env){return await executeControlledTrade(req,env);}
async function mt5(_req:Request,_env:Env){return json({error:"Legacy MT5 execution route is disabled. Client-supplied drawdown values are not trusted. Use /api/mt5/execute, which requires server-verified MetaApi equity and drawdown controls."},410);}

type SignalCandle={datetime?:string;open:number;high:number;low:number;close:number};
function signalStats(rows:SignalCandle[]){
 const tail=rows.slice(-24),last=tail.at(-1)!,prev=tail.at(-2)!;
 const ranges=tail.slice(-14).map(c=>c.high-c.low),atr=ranges.reduce((a,b)=>a+b,0)/Math.max(1,ranges.length);
 const base=tail[Math.max(0,tail.length-20)]!;
 const trend=last.close>base.close*1.00015?"BUY":last.close<base.close*0.99985?"SELL":"RANGE";
 const prior=tail.slice(-11,-1),priorLow=Math.min(...prior.map(c=>c.low)),priorHigh=Math.max(...prior.map(c=>c.high));
 const bullSweep=last.low<priorLow&&last.close>priorLow&&last.close>last.open;
 const bearSweep=last.high>priorHigh&&last.close<priorHigh&&last.close<last.open;
 const body=Math.abs(last.close-last.open),strong=atr>0&&body/atr>=0.45;
 const trigger=strong&&last.close>last.open?"BUY":strong&&last.close<last.open?"SELL":"WAIT";
 return {trend,atr,close:last.close,bullSweep,bearSweep,trigger,priorLow,priorHigh,prevClose:prev.close};
}
async function institutionalSignal(req:Request,env:Env){
 const b:any=await req.json().catch(()=>null);
 if(!b||typeof b!=="object")return json({error:"JSON market context required."},400);
 const symbol=String(b.symbol||"XAUUSD").toUpperCase();
 if(!/^[A-Z0-9._-]{3,24}$/.test(symbol))return json({error:"Invalid symbol."},400);
 const names=["H4","H1","M15","M5"],data:any={};
 if(!env.TWELVE_DATA_API_KEY&&!env.FINNHUB_API_KEY&&!(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID)&&!(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET))return json({engine:"Patwin Institutional Signal Engine",symbol,decision:"WAIT",score:0,blocked:true,reason:"No live provider is configured; no client-supplied candle data was accepted."},503);
 const intervals:Record<string,string>={H4:"4h",H1:"1h",M15:"15min",M5:"5min"};
 const liveSets=await Promise.all(names.map(async name=>{try{return [name,await fetchLiveCandles(env,symbol,intervals[name]!,80)] as const;}catch(e){return [name,[]] as const;}}));
 for(const [name,rows] of liveSets)data[name]=rows;
 if(names.some(name=>data[name]?.feedStale))return json({engine:"Patwin Institutional Signal Engine",symbol,decision:"WAIT",score:0,blocked:true,feed_status:"stale",reason:"Cached candles are for display only; a fresh feed is required to score a signal."},200);
 const sets:Record<string,SignalCandle[]>={};
 const problems:string[]=[];
 for(const name of names){
  const raw=Array.isArray(data[name])?data[name]:[];
  const rows=raw.slice(-60).filter((c:any)=>c&&["open","high","low","close"].every(k=>Number.isFinite(Number(c[k]))&&Number(c[k])>0)&&Number(c.high)>=Math.max(Number(c.open),Number(c.close),Number(c.low))&&Number(c.low)<=Math.min(Number(c.open),Number(c.close),Number(c.high))).map((c:any)=>({datetime:String(c.datetime||""),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close)}));
  if(rows.length<20)problems.push(name+" requires at least 20 valid candles.");
  for(let i=1;i<rows.length;i++){const p=Date.parse(String(rows[i-1].datetime||"").replace(" ","T")+"Z"),n=Date.parse(String(rows[i].datetime||"").replace(" ","T")+"Z");if(Number.isFinite(p)&&Number.isFinite(n)&&n<=p){problems.push(name+" timestamps are not chronological.");break;}}
  const last=rows.at(-1),ms=last?Date.parse(String(last.datetime||"").replace(" ","T")+"Z"):NaN;
  if(Number.isFinite(ms)&&ms>Date.now()+30*60*1000)problems.push(name+" contains future-dated candles.");
  sets[name]=rows;
 }
 if(problems.length)return json({engine:"Patwin Institutional Signal Engine",symbol,decision:"WAIT",score:0,blocked:true,reason:"Market evidence validation failed.",missing_evidence:problems},200);
 const stats:any={};for(const n of names)stats[n]=signalStats(sets[n]);
 const m15=stats.M15,m5=stats.M5,h4=stats.H4,h1=stats.H1;
 // Institutional hierarchy: H4/H1 establish directional regime; M15 must agree;
 // M5 is an execution trigger, not a vote that can reverse higher-timeframe structure.
 const htfBull=h4.trend==="BUY"&&h1.trend==="BUY";
 const htfBear=h4.trend==="SELL"&&h1.trend==="SELL";
 const bull=htfBull&&m15.trend==="BUY",bear=htfBear&&m15.trend==="SELL";
 const side=bull?"BUY":bear?"SELL":"WAIT";
 const sweep=side==="BUY"?m15.bullSweep:side==="SELL"?m15.bearSweep:false;
 const m15Zone=detectHistoricalZone(sets.M15.map(c=>({...c,datetime:c.datetime||""})),sets.M15.length-1);
 const zoneLow=m15Zone?Math.min(m15Zone.proximal,m15Zone.distal):0,zoneHigh=m15Zone?Math.max(m15Zone.proximal,m15Zone.distal):0;
 const zoneNear=!!m15Zone&&((side==="BUY"&&m15Zone.type==="demand")||(side==="SELL"&&m15Zone.type==="supply"))&&m15.close>=zoneLow-m15.atr*1.5&&m15.close<=zoneHigh+m15.atr*1.5;
 const trigger=side!=="WAIT"&&m5.trigger===side;
 const components={structure:(htfBull||htfBear)?25:0,timeframe_confluence:side!=="WAIT"?20:0,liquidity_sweep:sweep?20:0,supply_demand_proximity:zoneNear?20:0,entry_momentum:trigger?15:0};
 let score=Object.values(components).reduce((a:any,v:any)=>a+v,0) as number;
 const currencyMap:Record<string,string[]>={XAUUSD:["USD"],XAGUSD:["USD"],EURUSD:["EUR","USD"],GBPUSD:["GBP","USD"],USDJPY:["USD","JPY"],GBPJPY:["GBP","JPY"],EURJPY:["EUR","JPY"],AUDUSD:["AUD","USD"],USDCAD:["USD","CAD"],NZDUSD:["NZD","USD"],USDCHF:["USD","CHF"]};
 const currencies=currencyMap[symbol]||["USD"];
 const calendar=await fetchLiveEconomicEvents(env,currencies);
 const blockers=calendar.events.filter(e=>e.impact==="High"&&Math.abs(e.minutes_from_now)<=30);
 const newsVerified=calendar.source==="finnhub_live"||calendar.source==="helious_free_delayed";
 const newsBlocked=blockers.length>0;
 const aligned=side!=="WAIT"&&trigger&&sweep&&zoneNear;
 let decision: "BUY"|"SELL"|"WAIT"="WAIT";
 if(score>=75&&aligned&&!newsBlocked&&newsVerified)decision=side as "BUY"|"SELL";
 const entry=decision!=="WAIT"?m5.close:null;
 const riskAtr=m5.atr;
 let stop:number|null=null,targets:number[]=[];
 if(entry!==null&&riskAtr>0){
  const swing=sets.M5.slice(-8);
  stop=decision==="BUY"?Math.min(...swing.map(c=>c.low))-riskAtr*.2:Math.max(...swing.map(c=>c.high))+riskAtr*.2;
  const risk=Math.abs(entry-stop);
  if(risk>0){targets=[1.5,2,3].map(r=>decision==="BUY"?entry+r*risk:entry-r*risk);}
 }
 const reasons:string[]=[];
 if(!(htfBull||htfBear))reasons.push("H4 and H1 do not establish the same directional regime.");
 if((htfBull||htfBear)&&!bull&&!bear)reasons.push("M15 has not confirmed the higher-timeframe direction.");
 if(!sweep)reasons.push("No confirmed M15 liquidity sweep in the supplied recent candles.");
 if(!zoneNear)reasons.push("Price is not close enough to the recent M15 range edge to qualify as a zone reaction.");
 if(!trigger)reasons.push("M5 has no strong directional confirmation candle.");
 if(newsBlocked)reasons.push("Blocked: high-impact event within 30 minutes ("+blockers.map(e=>e.currency+" "+e.title).join(", ")+").");
 if(!newsVerified)reasons.push("Blocked: macroeconomic calendar is unverified. No BUY/SELL signal is issued until a verified event feed is available.");
 if(decision==="WAIT"&&!reasons.length)reasons.push("Score or safety gates did not meet the 75/100 threshold.");
 return json({engine:"Patwin Institutional Signal Engine",version:"15.0",symbol,generated_at_utc:new Date().toISOString(),decision,score,score_meaning:"Deterministic evidence score, not win probability or expected return.",components,timeframe_bias:{H4:h4.trend,H1:h1.trend,M15:m15.trend,M5:m5.trend},alignment:bull?"H4/H1 regime + M15 direction aligned; M5 trigger checked separately":bear?"H4/H1 regime + M15 direction aligned; M5 trigger checked separately":"Higher-timeframe or M15 conflict",market_evidence:{last_close:{H4:h4.close,H1:h1.close,M15:m15.close,M5:m5.close},atr:{H4:h4.atr,H1:h1.atr,M15:m15.atr,M5:m5.atr},m15_sweep_levels:{prior_low:m15.priorLow,prior_high:m15.priorHigh},m5_trigger:trigger?m5.trigger:"WAIT",method:"OHLC candle-derived proxies; not exchange order-book or institutional flow data."},liquidity_sweep:sweep?"Confirmed OHLC sweep and close-back-through": "Not confirmed",zone_proximity:zoneNear?"Direction-aligned M15 OHLC zone near price":"No fresh direction-aligned M15 supply/demand zone near price",supply_demand_zone:m15Zone?{type:m15Zone.type,proximal_price:m15Zone.proximal,distal_price:m15Zone.distal,base_start_index:m15Zone.start,base_end_index:m15Zone.end,departure_end_index:m15Zone.departEnd,freshness:"Candidate fresh zone; verify chart and retest status"}:null,entry_trigger:trigger?"M5 directional momentum confirmed":"Waiting for M5 confirmation",news:{source:calendar.source,verified:newsVerified,blocked:newsBlocked,blocking_events:blockers,policy:newsVerified?"High-impact event within ±30 minutes blocks new setup.":"Unverified macro calendar blocks BUY/SELL."},plan:entry===null?null:{entry,stop_loss:stop,tp1:targets[0],tp2:targets[1],tp3:targets[2],risk_reward:["1:1.5","1:2","1:3"]},reasons,missing_evidence:[],execution:"ANALYSIS_ONLY — no order was placed."});
}

async function ericMultiPairScan(req:Request,env:Env){
 const body:any=await req.json().catch(()=>null);
 if(!body||typeof body!=="object")return json({error:"JSON scan settings required."},400);
 const universe=MARKET_UNIVERSE.flatMap(g=>g.symbols);
 const requested=Array.isArray(body.symbols)?body.symbols.map((x:any)=>String(x).trim().toUpperCase()).filter(Boolean):[];
 const offset=Math.max(0,Math.floor(Number(body.offset)||0));
 const limit=Math.min(8,Math.max(1,Math.floor(Number(body.limit)||8)));
 const symbols:string[]=requested.length?[...new Set<string>(requested)]:universe.slice(offset,offset+limit);
 if(!symbols.length)return json({error:"No symbols selected for this scan batch."},400);
 const unknown=symbols.filter((x:string)=>!universe.includes(x));
 if(unknown.length)return json({error:"Unsupported symbols: "+unknown.join(", ")},400);
 if(symbols.length>8)return json({error:"Scan up to 8 symbols per batch to protect market-data rate limits."},400);
 if(!env.TWELVE_DATA_API_KEY&&!env.FINNHUB_API_KEY&&!(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID)&&!(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET))return json({error:"No live market-data provider is configured."},503);
 const results:any[]=new Array(symbols.length);let cursor=0;
 async function run(){while(cursor<symbols.length){const i=cursor++,symbol=symbols[i]!;try{
   const response=await institutionalSignal(new Request("https://patwin-internal/api/institutional-signal",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({symbol})}),env);
   const data:any=await response.json().catch(()=>({}));
   const signal=String(data.decision||"WAIT").toUpperCase();
   const evidenceScore=Number(data.score)||0;
   const zone=data.supply_demand_zone&&typeof data.supply_demand_zone==="object"?data.supply_demand_zone:null;
   const selectedZoneId=zone?symbol+"_M15_"+String(zone.base_start_index)+"_"+String(zone.base_end_index):null;
   const qualifyingZones=zone&&((signal==="BUY"&&String(zone.type).toLowerCase()==="demand")||(signal==="SELL"&&String(zone.type).toLowerCase()==="supply"))?[{id:selectedZoneId,type:zone.type}]:[];
   const plan=data.plan&&typeof data.plan==="object"?data.plan:null;
   const entry=Number(plan?.entry),stop=Number(plan?.stop_loss),target=Number(plan?.tp1);
   const priceGeometry=!!plan&&[entry,stop,target].every(Number.isFinite)&&entry>0&&stop>0&&target>0&&(signal==="BUY"?stop<entry&&target>entry:signal==="SELL"?stop>entry&&target<entry:false);
   const dryRun=body.dryRun!==false;
   const precheckVetoed=signal==="WAIT"||!priceGeometry||!qualifyingZones.some(z=>z.id===selectedZoneId);
   const candidateGatePassed=!dryRun&&!precheckVetoed&&qualifyingZones.length>0&&(signal==="BUY"||signal==="SELL")&&evidenceScore>=75;
   // Live orders remain hard-locked: this scanner is analysis-only and the
   // server-side order lifecycle/owner authorization has not been enabled.
   const canExecute=false;
   results[i]={symbol,status:response.ok&&!data.blocked?"analyzed":"blocked",decision:signal,score:evidenceScore,score_meaning:data.score_meaning||"Evidence score, not win probability.",timeframe_bias:data.timeframe_bias||null,zone,plan,reasons:Array.isArray(data.reasons)?data.reasons:(data.reason?[data.reason]:[]),missing_evidence:data.missing_evidence||[],news:data.news||null,feed_status:data.feed_status||null,execution_gate:{dry_run:dryRun,selected_zone_id:selectedZoneId,qualifying_zone_count:qualifyingZones.length,price_geometry_verified:priceGeometry,precheck_vetoed:precheckVetoed,candidate_gate_passed:candidateGatePassed,can_execute:canExecute,execution_locked:true,lock_reason:"Live execution remains locked until the complete server-side order lifecycle, recovery tests and explicit owner activation are verified."}};
  }catch(e){results[i]={symbol,status:"unavailable",decision:"WAIT",score:0,reasons:[e instanceof Error?e.message:"Analysis unavailable"]};}}}
 await Promise.all(Array.from({length:2},()=>run()));
 const analyzed=results.filter(x=>x.status==="analyzed"),setups=analyzed.filter(x=>x.decision==="BUY"||x.decision==="SELL").sort((a,b)=>b.score-a.score);
 const nextOffset=requested.length?null:offset+symbols.length;
 return json({engine:"Eric multi-pair evidence scanner",generated_at_utc:new Date().toISOString(),batch:{offset,scanned:symbols.length,limit,universe_size:universe.length,next_offset:nextOffset,has_more:nextOffset!==null&&nextOffset<universe.length},summary:{analyzed:analyzed.length,unavailable:results.length-analyzed.length,qualified_setups:setups.length,wait:results.filter(x=>x.decision==="WAIT").length},setups,results,policy:"BUY/SELL only when all four timeframe, liquidity, fresh-zone, M5 trigger and news safety gates pass. WAIT is a valid result. OHLC liquidity is a proxy, not direct institutional order-book data."});
}

async function ericRiskCheck(req:Request){
 const b:any=await req.json().catch(()=>null);
 if(!b||typeof b!=="object")return json({error:"Risk calculation settings are required."},400);
 const equity=Number(b.equity),riskPct=Number(b.risk_pct),entry=Number(b.entry),stop=Number(b.stop_loss);
 const tickSize=Number(b.tick_size),tickValue=Number(b.tick_value_per_lot),lotStep=Number(b.lot_step),minLot=Number(b.min_lot),maxLot=Number(b.max_lot);
 if(![equity,riskPct,entry,stop,tickSize,tickValue,lotStep,minLot,maxLot].every(Number.isFinite)||equity<=0||riskPct<=0||riskPct>2||entry<=0||stop<=0||tickSize<=0||tickValue<=0||lotStep<=0||minLot<=0||maxLot<minLot)return json({error:"Provide positive equity, entry, stop and broker contract specifications. Risk is limited to 2%."},400);
 const side=String(b.side||"").toUpperCase();
 if(!["BUY","SELL"].includes(side))return json({error:"Side must be BUY or SELL."},400);
 if((side==="BUY"&&stop>=entry)||(side==="SELL"&&stop<=entry))return json({error:"Stop loss is on the wrong side of entry."},400);
 const distance=Math.abs(entry-stop),ticks=distance/tickSize,riskPerLot=ticks*tickValue,budget=equity*riskPct/100;
 if(!Number.isFinite(riskPerLot)||riskPerLot<=0)return json({error:"Cannot calculate monetary risk from supplied broker specifications."},400);
 const rawLots=budget/riskPerLot,rounded=Math.floor((rawLots+1e-10)/lotStep)*lotStep;
 const lots=Number(rounded.toFixed(8)),actualRisk=lots*riskPerLot,actualPct=actualRisk/equity*100;
 const executable=lots>=minLot-1e-9&&lots<=maxLot+1e-9&&actualPct<=riskPct+1e-8;
 return json({status:executable?"sized":"blocked",side,equity,risk_budget:budget,risk_pct:riskPct,entry,stop_loss:stop,price_distance:distance,tick_size:tickSize,tick_value_per_lot_in_account_currency:tickValue,risk_per_lot:riskPerLot,raw_lot_size:rawLots,lot_size:executable?lots:null,estimated_cash_risk:executable?actualRisk:null,estimated_risk_pct:executable?Number(actualPct.toFixed(4)):null,min_lot:minLot,max_lot:maxLot,lot_step:lotStep,reason:executable?"Lot size rounded down to broker step within the requested risk budget.":"Minimum broker lot or maximum lot would breach the risk budget. Do not force a minimum lot.",disclaimer:"Calculation only. Tick value, contract size, conversion and lot rules must match the live broker symbol specification; no order is placed."});
}
async function ericJournal(req:Request,env:Env){
 if(!env.EQUITY_STATE)return json({error:"Journal storage is not configured. Configure EQUITY_STATE KV."},503);
 const ownerPattern=/^[a-zA-Z0-9_-]{12,80}$/;
 if(req.method==="GET"){
  const owner=String(new URL(req.url).searchParams.get("owner")||"");
  if(!ownerPattern.test(owner))return json({error:"Valid learning profile is required."},400);
  const raw=await env.EQUITY_STATE.get("eric_journal_v1_"+owner);let records:any[]=[];try{records=raw?JSON.parse(raw):[]}catch{}
  const outcomes=records.filter(x=>x.type==="OUTCOME"),wins=outcomes.filter(x=>x.result==="WIN").length,losses=outcomes.filter(x=>x.result==="LOSS").length;
  const rValues=outcomes.map(x=>Number(x.r_multiple)).filter(Number.isFinite);
  return json({count:records.length,signals:records.filter(x=>x.type==="SIGNAL").length,outcomes:outcomes.length,win_rate_pct:wins+losses?Number((wins/(wins+losses)*100).toFixed(1)):null,average_r:rValues.length?Number((rValues.reduce((a,v)=>a+v,0)/rValues.length).toFixed(2)):null,records:records.slice(-100),storage:"Cloudflare KV best-effort journal; not a transactional broker ledger."});
 }
 const b:any=await req.json().catch(()=>null);if(!b||typeof b!=="object"||!ownerPattern.test(String(b.owner_id||"")))return json({error:"Valid owner_id is required."},400);
 const type=String(b.type||"").toUpperCase(),symbol=String(b.symbol||"").toUpperCase();
 if(!["SIGNAL","OUTCOME"].includes(type)||!/^[A-Z0-9._-]{3,24}$/.test(symbol))return json({error:"Valid SIGNAL/OUTCOME type and symbol required."},400);
 if(type==="OUTCOME"&&!["WIN","LOSS","BREAKEVEN","INVALIDATED","MISSED"].includes(String(b.result||"").toUpperCase()))return json({error:"Invalid outcome."},400);
 if(type==="SIGNAL"&&!["BUY","SELL","WAIT"].includes(String(b.decision||"WAIT").toUpperCase()))return json({error:"Signal decision must be BUY, SELL or WAIT."},400);
 const key="eric_journal_v1_"+b.owner_id,raw=await env.EQUITY_STATE.get(key);let records:any[]=[];try{records=raw?JSON.parse(raw):[]}catch{}
 const record={id:String(b.id||crypto.randomUUID()),type,symbol,decision:type==="SIGNAL"?String(b.decision||"WAIT").toUpperCase():undefined,result:type==="OUTCOME"?String(b.result).toUpperCase():undefined,signal_id:String(b.signal_id||"").slice(0,100),strategy_version:String(b.strategy_version||"15.0").slice(0,30),timeframe:String(b.timeframe||"H1").slice(0,8),score:Number.isFinite(Number(b.score))?Math.max(0,Math.min(100,Number(b.score))):null,r_multiple:b.r_multiple!==null&&b.r_multiple!==undefined&&b.r_multiple!==""&&Number.isFinite(Number(b.r_multiple))?Math.max(-20,Math.min(20,Number(b.r_multiple))):null,market_timestamp:String(b.market_timestamp||"").slice(0,50),recorded_at:new Date().toISOString(),evidence:b.evidence&&typeof b.evidence==="object"?JSON.stringify(b.evidence).slice(0,6000):null,notes:String(b.notes||"").slice(0,500)};
 if(records.some(x=>x.id===record.id))return json({ok:true,duplicate:true,record});
 records.push(record);records=records.slice(-500);await env.EQUITY_STATE.put(key,JSON.stringify(records),{expirationTtl:31536000});
 return json({ok:true,count:records.length,record,storage:"Cloudflare KV best-effort journal; not a transactional broker ledger."});
}
async function ericOutcomes(req:Request,env:Env){
 if(!env.EQUITY_STATE)return json({error:"Learning storage is not configured. Configure the EQUITY_STATE KV binding."},503);
 const owner=String(new URL(req.url).searchParams.get("owner")||"").slice(0,80);
 if(req.method==="GET"&&!/^[a-zA-Z0-9_-]{12,80}$/.test(owner))return json({error:"Learning profile is invalid."},400);
 const bodyForKey=req.method==="POST"?await req.clone().json().catch(()=>({})):null;
 const ownerId=String(bodyForKey?.owner_id||owner);if(!/^[a-zA-Z0-9_-]{12,80}$/.test(ownerId))return json({error:"Learning profile ID is required."},400);
 const key="eric_learning_outcomes_v1_"+ownerId;
 if(req.method==="GET"){const raw=await env.EQUITY_STATE.get(key);let rows:any[]=[];try{rows=raw?JSON.parse(raw):[]}catch{};return json({count:rows.length,records:rows.slice(-100),review:learningReview(rows)});}
 const b:any=bodyForKey;if(!b||typeof b!=="object")return json({error:"Outcome record required."},400);
 const result=String(b.result||"").toUpperCase(),symbol=String(b.symbol||"").toUpperCase(),setup=String(b.setup_model||"Unclassified"),mode=String(b.analysis_mode||"super");
 if(!["WIN","LOSS","BREAKEVEN","INVALIDATED","MISSED"].includes(result)||!/^[A-Z0-9._-]{3,24}$/.test(symbol))return json({error:"Valid symbol and result (WIN, LOSS, BREAKEVEN, INVALIDATED, MISSED) required."},400);
 const raw=await env.EQUITY_STATE.get(key);let rows:any[]=[];try{rows=raw?JSON.parse(raw):[]}catch{}
 const record={id:String(b.id||crypto.randomUUID()),symbol,timeframe:String(b.timeframe||"H1"),setup_model:setup,analysis_mode:mode,result,r_multiple:Number.isFinite(Number(b.r_multiple))?Math.max(-20,Math.min(20,Number(b.r_multiple))):null,session:String(b.session||"unknown"),news_risk:String(b.news_risk||"unknown"),recorded_at:new Date().toISOString(),notes:String(b.notes||"").slice(0,500)};
 if(rows.some(x=>x.id===record.id))return json({ok:true,duplicate:true,record});
 rows.push(record);rows=rows.slice(-500);await env.EQUITY_STATE.put(key,JSON.stringify(rows),{expirationTtl:31536000});
 return json({ok:true,count:rows.length,record,review:learningReview(rows)});
}
function learningReview(rows:any[]){
 const groups:Record<string,any>={};for(const r of rows){const k=[r.symbol,r.timeframe,r.setup_model,r.analysis_mode].join("|");const g=groups[k]||(groups[k]={symbol:r.symbol,timeframe:r.timeframe,setup_model:r.setup_model,analysis_mode:r.analysis_mode,samples:0,wins:0,losses:0,breakeven:0,invalidated:0,missed:0,totalR:0,rCount:0});g.samples++;if(r.result==="WIN")g.wins++;if(r.result==="LOSS")g.losses++;if(r.result==="BREAKEVEN")g.breakeven++;if(r.result==="INVALIDATED")g.invalidated++;if(r.result==="MISSED")g.missed++;if(Number.isFinite(r.r_multiple)){g.totalR+=r.r_multiple;g.rCount++;}}
 const segments=Object.values(groups).map((g:any)=>({...g,win_rate_pct:g.wins+g.losses?Number((g.wins/(g.wins+g.losses)*100).toFixed(1)):null,average_r:g.rCount?Number((g.totalR/g.rCount).toFixed(2)):null,decision:g.samples<30?"INSUFFICIENT SAMPLE — keep strategy unchanged":"REVIEW EVIDENCE ONLY — no automatic strategy changes"}));
 return {records:rows.length,min_samples_for_review:30,segments,policy:"Learning is observational. It records outcomes and reports evidence; it never changes prompts, thresholds, setup rules, risk or execution automatically. Any strategy revision requires a separate human-approved version and out-of-sample test."};
}


async function ericSetups(req:Request,env:Env){
 if(!env.EQUITY_STATE)return json({error:"Setup storage is not configured. Configure EQUITY_STATE KV."},503);
 const body=req.method==="GET"?null:await req.json().catch(()=>null);
 const owner=String(req.method==="GET"?new URL(req.url).searchParams.get("owner")||"":body?.owner_id||"");
 if(!/^[a-zA-Z0-9_-]{12,80}$/.test(owner))return json({error:"Valid owner_id is required."},400);
 const key="eric_active_setups_v1_"+owner;let rows:any[]=[];
 try{const raw=await env.EQUITY_STATE.get(key);rows=raw?JSON.parse(raw):[];}catch{}
 if(req.method==="GET")return json({count:rows.length,active:rows.filter(x=>["ACTIVE","TRIGGERED"].includes(x.status)),records:rows.slice(-100)});
 if(!body||typeof body!=="object")return json({error:"Setup payload required."},400);
 if(req.method==="POST"){
  const symbol=String(body.symbol||"").toUpperCase(),side=String(body.side||"").toUpperCase();
  const entry=Number(body.entry),stop=Number(body.stop_loss),target=Number(body.target);
  if(!/^[A-Z0-9._-]{3,24}$/.test(symbol)||!["BUY","SELL"].includes(side)||![entry,stop,target].every(Number.isFinite)||entry<=0||stop<=0||target<=0||(side==="BUY"?(stop>=entry||target<=entry):(stop<=entry||target>=entry)))return json({error:"Valid symbol, direction and correctly ordered entry, stop and target prices are required."},400);
  const record={id:String(body.id||crypto.randomUUID()),symbol,side,timeframe:String(body.timeframe||"H1").slice(0,8),setup_type:String(body.setup_type||"SMC").slice(0,80),setup_model:String(body.setup_model||body.setup_type||"Unclassified").slice(0,80),analysis_mode:String(body.analysis_mode||"super").slice(0,20),entry,stop_loss:stop,target,status:"ACTIVE",created_at:new Date().toISOString(),updated_at:new Date().toISOString(),source:String(body.source||"Eric OHLC analysis").slice(0,80),reason:String(body.reason||"").slice(0,1000),last_price:null,closed_at:null,close_reason:null};
  if(rows.some(x=>x.id===record.id))return json({ok:true,duplicate:true,record:rows.find(x=>x.id===record.id)});
  rows.push(record);rows=rows.slice(-200);await env.EQUITY_STATE.put(key,JSON.stringify(rows),{expirationTtl:31536000});return json({ok:true,record,count:rows.length});
 }
 const id=String(body.id||"");const idx=rows.findIndex(x=>x.id===id);if(idx<0)return json({error:"Setup not found."},404);
 const status=String(body.status||"").toUpperCase();
 if(!["TRIGGERED","INVALIDATED","CLOSED","CANCELLED"].includes(status))return json({error:"Status must be TRIGGERED, INVALIDATED, CLOSED or CANCELLED."},400);
 if(!["ACTIVE","TRIGGERED"].includes(rows[idx].status))return json({error:"This setup is already terminal and cannot be changed."},409);
 rows[idx]={...rows[idx],status,triggered_at:status==="TRIGGERED"?(rows[idx].triggered_at||new Date().toISOString()):rows[idx].triggered_at,updated_at:new Date().toISOString(),closed_at:["INVALIDATED","CLOSED","CANCELLED"].includes(status)?new Date().toISOString():null,close_reason:String(body.reason||"").slice(0,300),last_price:Number.isFinite(Number(body.last_price))?Number(body.last_price):rows[idx].last_price};
 await env.EQUITY_STATE.put(key,JSON.stringify(rows),{expirationTtl:31536000});return json({ok:true,record:rows[idx]});
}


const SETUP_INTERVALS:Record<string,string>={M5:"5min",M15:"15min",M30:"30min",H1:"1h",H4:"4h",D1:"1day"};
async function monitorEricOwner(owner:string,env:Env){
 if(!env.EQUITY_STATE)return {owner,status:"storage_unavailable",checked:0,updated:0};
 const key="eric_active_setups_v1_"+owner,raw=await env.EQUITY_STATE.get(key);let rows:any[]=[];
 try{rows=raw?JSON.parse(raw):[]}catch{return {owner,status:"invalid_storage",checked:0,updated:0};}
 let checked=0,updated=0;const events:any[]=[];
 for(let i=0;i<rows.length;i++){
  const plan=rows[i];if(!["ACTIVE","TRIGGERED"].includes(plan.status))continue;
  const interval=SETUP_INTERVALS[String(plan.timeframe||"H1").toUpperCase()];if(!interval)continue;
  try{
   const [candles,quote]=await Promise.all([fetchLiveCandles(env,plan.symbol,interval,4),fetchLiveQuote(env,plan.symbol)]);
   if(candles.feedStale||quote.stale||candles.length<2)continue;
   checked++;const now=new Date().toISOString(),latest=candles[candles.length-1]!,closed=candles[candles.length-2]!;
   let next={...plan,last_price:quote.price,last_checked_at:now,last_candle_at:latest.datetime};
   const buy=plan.side==="BUY",entry=Number(plan.entry),stop=Number(plan.stop_loss),target=Number(plan.target);
   if(plan.status==="ACTIVE"){
    const quoteTriggered=buy?quote.price<=entry:quote.price>=entry;
    const freshCandle=Date.parse(String(latest.datetime).replace(" ","T")+"Z")>Date.parse(plan.created_at||now);
    const candleTriggered=freshCandle&&(buy?latest.low<=entry:latest.high>=entry);
    if(quoteTriggered||candleTriggered){
     next={...next,status:"TRIGGERED",triggered_at:now,trigger_price:quote.price,trigger_source:quoteTriggered?"live_quote":"new_ohlc_candle",updated_at:now};
     events.push({id:plan.id,symbol:plan.symbol,event:"ENTRY_TRIGGERED",price:quote.price});
    }
   }
   if(next.status==="TRIGGERED"){
    const quoteStop=buy?quote.price<=stop:quote.price>=stop,quoteTarget=buy?quote.price>=target:quote.price<=target;
    const candleTime=Date.parse(String(closed.datetime).replace(" ","T")+"Z");
    const afterTrigger=Number.isFinite(candleTime)&&candleTime>Date.parse(next.triggered_at||now);
    const candleStop=afterTrigger&&(buy?closed.low<=stop:closed.high>=stop);
    const candleTarget=afterTrigger&&(buy?closed.high>=target:closed.low<=target);
    const both=(candleStop&&candleTarget)||(quoteStop&&quoteTarget);
    if(quoteStop||candleStop||quoteTarget||candleTarget){
     const stopped=both||quoteStop||candleStop;
     const terminal=stopped?"STOPPED_OUT":"TARGET_HIT";
     next={...next,status:terminal,closed_at:now,close_reason:both?"Stop and target touched in the same observed candle; conservatively recorded as stop.":stopped?"Stop-loss reached by verified live quote/candle.":"Take-profit reached by verified live quote/candle.",exit_price:stopped?stop:target,updated_at:now};
     const risk=Math.abs(entry-stop),reward=Math.abs(target-entry),r=stopped?-1:(risk>0?reward/risk:1);
     const outcomeKey="eric_learning_outcomes_v1_"+owner,prior=await env.EQUITY_STATE.get(outcomeKey);let outcomes:any[]=[];try{outcomes=prior?JSON.parse(prior):[]}catch{}
     const outcomeId="setup-"+String(plan.id);
     if(!outcomes.some((x:any)=>x.id===outcomeId)){
      outcomes.push({id:outcomeId,symbol:plan.symbol,timeframe:plan.timeframe||"H1",setup_model:plan.setup_model||plan.setup_type||"Unclassified",analysis_mode:plan.analysis_mode||"super",result:stopped?"LOSS":"WIN",r_multiple:Number(r.toFixed(3)),recorded_at:now,notes:"Automatically resolved from verified "+(candles.feedSource||"market")+" OHLC/quote monitoring; no broker order was placed."});
      outcomes=outcomes.slice(-500);await env.EQUITY_STATE.put(outcomeKey,JSON.stringify(outcomes),{expirationTtl:31536000});
     }
     events.push({id:plan.id,symbol:plan.symbol,event:terminal,price:next.exit_price});
    }else if(afterTrigger&&closed.datetime!==plan.last_processed_candle){next={...next,last_processed_candle:closed.datetime};}
   }
   if(JSON.stringify(next)!==JSON.stringify(plan)){rows[i]=next;updated++;}
  }catch(e){events.push({id:plan.id,symbol:plan.symbol,event:"MONITOR_UNAVAILABLE",reason:e instanceof Error?e.message:"Market feed unavailable"});}
 }
 if(updated)await env.EQUITY_STATE.put(key,JSON.stringify(rows),{expirationTtl:31536000});
 return {owner,status:"ok",checked,updated,events};
}
async function monitorAllEricSetups(env:Env){
 if(!env.EQUITY_STATE?.list)return {status:"kv_list_unavailable",owners:0};
 let cursor:string|undefined,owners=0,checked=0,updated=0;
 do{
  const page=await env.EQUITY_STATE.list({prefix:"eric_active_setups_v1_",limit:1000,...(cursor?{cursor}:{})});
  for(const item of page.keys){const owner=item.name.slice("eric_active_setups_v1_".length);if(!/^[a-zA-Z0-9_-]{12,80}$/.test(owner))continue;owners++;const result=await monitorEricOwner(owner,env);checked+=result.checked;updated+=result.updated;}
  cursor=page.list_complete?undefined:page.cursor;
 }while(cursor);
 return {status:"ok",owners,checked,updated};
}


/**
 * Real-account scheduled Flip monitor. It reads the configured Headway account
 * directly through MetaApi, uses broker-native historical candles and asks Eric
 * for a strict research proposal. This first live-account stage is read-only:
 * it never submits an order. Execution stays disabled until atomic idempotency,
 * deal-history reconciliation and post-fill protection are implemented.
 */
async function runFlipAutoCycle(env:Env){
 const key="flip_auto_last_cycle_v1";
 const save=async(value:any)=>{if(env.EQUITY_STATE)await env.EQUITY_STATE.put(key,JSON.stringify(value),{expirationTtl:60*60*24*14});return value;};
 const blocked=async(reason:string,extra:any={})=>save({status:"BLOCKED",execution_enabled:false,reason,checked_at:new Date().toISOString(),...extra});
 if(!env.METAAPI_TOKEN||!env.METAAPI_ACCOUNT_ID)return blocked("MetaApi real-account credentials are not configured.");
 if(!env.EQUITY_STATE)return blocked("EQUITY_STATE storage is required for persistent monitoring.");
 if(!env.GEMINI_API_KEY)return blocked("Gemini is not configured; no automated decision can be generated.");
 let metrics:TrustedAccountMetrics;
 try{metrics=await fetchTrustedAccountMetrics(env,String(env.METAAPI_ACCOUNT_ID));}
 catch(e){return blocked("Live account risk monitor failed: "+(e instanceof Error?e.message:"unknown error"));}
 const accountId=String(env.METAAPI_ACCOUNT_ID),base=(env.METAAPI_REGION_URL||"https://mt-client-api-v1.new-york.agiliumtrade.ai").replace(/\/+$/,"");
 const headers={"Accept":"application/json","auth-token":env.METAAPI_TOKEN};
 const get=async(url:string)=>{const r=await fetch(url,{headers,signal:AbortSignal.timeout(12000)});const d:any=await r.json().catch(()=>null);if(!r.ok)throw new Error("MetaApi HTTP "+r.status);return d;};
 let account:any,accountInfo:any,positions:any[],orders:any[];
 try{
  [account,accountInfo,positions,orders]=await Promise.all([
   get(base+"/users/current/accounts/"+encodeURIComponent(accountId)),
   get(base+"/users/current/accounts/"+encodeURIComponent(accountId)+"/account-information?refreshTerminalState=true"),
   get(base+"/users/current/accounts/"+encodeURIComponent(accountId)+"/positions?refreshTerminalState=true"),
   get(base+"/users/current/accounts/"+encodeURIComponent(accountId)+"/orders?refreshTerminalState=true")
  ]);
 }catch(e){return blocked("Could not verify live broker connection, positions and pending orders: "+(e instanceof Error?e.message:"unknown error"),{daily_drawdown_pct:metrics.dailyDrawdownPct,total_drawdown_pct:metrics.totalDrawdownPct});}
 const connection=String(account.connectionStatus||account.connection_status||"").toUpperCase();
 const tradeAllowed=account.tradeAllowed===true||accountInfo.tradeAllowed===true;
 if(connection!=="CONNECTED"||!tradeAllowed)return blocked("Headway account is not fully connected and trade-enabled in MetaApi.",{connection_status:connection,trade_allowed:tradeAllowed,daily_drawdown_pct:metrics.dailyDrawdownPct,total_drawdown_pct:metrics.totalDrawdownPct});
 if(metrics.dailyDrawdownPct>=Math.min(5,Number(env.MAX_DAILY_DD_PCT||5)))return blocked("Daily drawdown limit reached.",{daily_drawdown_pct:metrics.dailyDrawdownPct,total_drawdown_pct:metrics.totalDrawdownPct});
 if(metrics.totalDrawdownPct>=Math.min(10,Number(env.MAX_TOTAL_DD_PCT||10)))return blocked("Total drawdown limit reached.",{daily_drawdown_pct:metrics.dailyDrawdownPct,total_drawdown_pct:metrics.totalDrawdownPct});
 const allocation=Number(env.FLIP_GROWTH_ALLOCATION_CASH||"2.69");
 if(!(allocation>0))return blocked("The separate 2.69 USC Flip allocation is invalid.");
 const streakKey="flip_auto_loss_streak_cache_v1";
 let lossStreak:any=null;
 try{
  const cached=await env.EQUITY_STATE.get(streakKey);
  if(cached){const parsed=JSON.parse(cached);if(Number(parsed.expires_at)>Date.now())lossStreak=parsed;}
  if(!lossStreak){
   const end=new Date(),start=new Date(Date.now()-30*24*60*60*1000);
   const deals=await get(base+"/users/current/accounts/"+encodeURIComponent(accountId)+"/history-deals/time/"+encodeURIComponent(start.toISOString())+"/"+encodeURIComponent(end.toISOString())+"?limit=1000");
   if(!Array.isArray(deals))throw new Error("MetaApi deal history response is not an array.");
   const closed=deals.filter((d:any)=>["DEAL_ENTRY_OUT","DEAL_ENTRY_OUT_BY","DEAL_ENTRY_INOUT"].includes(String(d.entryType||""))).sort((a:any,b:any)=>Date.parse(String(b.time||""))-Date.parse(String(a.time||"")));
   let consecutive=0;
   for(const deal of closed){const net=Number(deal.profit||0)+Number(deal.swap||0)+Number(deal.commission||0);if(!Number.isFinite(net))throw new Error("Deal history contains invalid P/L.");if(net<0)consecutive++;else break;}
   lossStreak={consecutive,closed_deals:closed.length,checked_at:new Date().toISOString(),expires_at:Date.now()+60000};
   await env.EQUITY_STATE.put(streakKey,JSON.stringify(lossStreak),{expirationTtl:120});
  }
 }catch(e){return blocked("Broker deal history could not verify the consecutive-loss lockout: "+(e instanceof Error?e.message:"unknown error"));}
 if(Number(lossStreak.consecutive)>=3)return blocked("Three consecutive closed losses: Flip is paused.",{consecutive_losses:lossStreak.consecutive});

 const symbols=["XAUUSD","EURUSD","GBPUSD","USDJPY"];
 const cursorKey="flip_auto_symbol_cursor_v1";
 const cursorRaw=Number(await env.EQUITY_STATE.get(cursorKey)||"0");
 const cursor=Number.isInteger(cursorRaw)&&cursorRaw>=0?cursorRaw%symbols.length:0;
 const symbol=symbols[cursor]!;
 await env.EQUITY_STATE.put(cursorKey,String((cursor+1)%symbols.length),{expirationTtl:31536000});
 const marketBase=base.replace("mt-client-api-v1","mt-market-data-client-api-v1");
 const tfs:[string,string][]=[["H4","4h"],["H1","1h"],["M15","15m"],["M5","5m"]];
 let multi:any={};
 try{
  const pulled=await Promise.all(tfs.map(async([name,tf])=>{
   const url=marketBase+"/users/current/accounts/"+encodeURIComponent(accountId)+"/historical-market-data/symbols/"+encodeURIComponent(symbol)+"/timeframes/"+tf+"/candles?limit=80";
   const rows=await get(url);
   if(!Array.isArray(rows)||rows.length<30)throw new Error(name+" broker history returned fewer than 30 candles.");
   const candles=rows.map((c:any)=>({time:String(c.time||""),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),tickVolume:Number(c.tickVolume||0)}));
   if(candles.some((c:any)=>![c.open,c.high,c.low,c.close].every(Number.isFinite)||c.high<Math.max(c.open,c.close,c.low)||c.low>Math.min(c.open,c.close,c.high)))throw new Error(name+" broker candles failed OHLC validation.");
   const last=Date.parse(candles[candles.length-1]!.time);
   if(!Number.isFinite(last)||last>Date.now()+60000||Date.now()-last>(tf==="5m"?12:tf==="15m"?35:tf==="1h"?130:500)*60000)throw new Error(name+" broker candles are stale or future-dated.");
   return [name,candles.slice(-60)] as const;
  }));
  for(const [name,candles] of pulled)multi[name]=candles;
 }catch(e){return blocked("Broker-native candle feed unavailable; no external Twelve Data fallback was used: "+(e instanceof Error?e.message:"unknown error"),{symbol,connection_status:connection});}
 const currencyMap:Record<string,string[]>={XAUUSD:["USD"],EURUSD:["EUR","USD"],GBPUSD:["GBP","USD"],USDJPY:["USD","JPY"]};
 let calendar:any;
 try{calendar=await fetchLiveEconomicEvents(env,currencyMap[symbol]||["USD"]);}
 catch{calendar={source:"unavailable",events:[]};}
 const calendarVerified=calendar.source==="finnhub_live"||calendar.source==="helious_free_delayed";
 const eventBlocked=!calendarVerified||!Array.isArray(calendar.events)||calendar.events.some((e:any)=>e.impact==="High"&&Math.abs(Number(e.minutes_from_now))<=30);
 const schema:any={type:"OBJECT",properties:{
  decision:{type:"STRING",enum:["BUY","SELL","WAIT"]},symbol:{type:"STRING"},entry_price:{type:"NUMBER"},stop_loss:{type:"NUMBER"},take_profit:{type:"NUMBER"},max_risk_pct:{type:"NUMBER"},confidence:{type:"INTEGER"},setup_grade:{type:"STRING",enum:["A+","A","B","NO_SETUP"]},reward_risk:{type:"NUMBER"},rationale:{type:"STRING"},invalidation:{type:"STRING"},evidence:{type:"ARRAY",items:{type:"STRING"}}
 },required:["decision","symbol","entry_price","stop_loss","take_profit","max_risk_pct","confidence","setup_grade","reward_risk","rationale","invalidation","evidence"]};
 let proposal:any;
 try{
  const raw=await ai(env,[{role:"user",parts:[{text:"Analyze only these broker-native Headway OHLC candles for "+symbol+". Timeframes: "+JSON.stringify(multi)+". Verified server economic calendar: "+JSON.stringify({source:calendar.source,events:(calendar.events||[]).slice(0,20)})+". Return a trade proposal only if H4/H1 bias, M15 supply/demand and liquidity evidence, M5 candle-close trigger, clear invalidation and at least 2:1 reward/risk all align. Entry must be close to current broker price, stop and target must have correct geometry. Otherwise WAIT. Never invent levels. max_risk_pct must never exceed 1."}]}],"You are Eric AI, a strict institutional Supply & Demand and price-action analyst. This is a proposal only, not execution authorization. Use only supplied broker candles and verified calendar. Do not claim actual order flow or resting liquidity from OHLC. Return schema-compliant JSON.",schema);
  proposal=JSON.parse(raw);
 }catch(e){return blocked("Eric could not return a valid strict trade schema: "+(e instanceof Error?e.message:"invalid JSON"),{symbol,connection_status:connection});}
 const side=String(proposal.decision||"").toUpperCase(),entry=Number(proposal.entry_price),stop=Number(proposal.stop_loss),target=Number(proposal.take_profit);
 const validSide=side==="BUY"||side==="SELL";
 const geometry=side==="BUY"?stop>0&&stop<entry&&target>entry:side==="SELL"?stop>entry&&target>0&&target<entry:false;
 const rr=geometry?Math.abs(target-entry)/Math.abs(entry-stop):0;
 const proposalValid=proposal.symbol===symbol&&validSide&&geometry&&Number(proposal.confidence)>=75&&["A+","A"].includes(proposal.setup_grade)&&Number(proposal.max_risk_pct)>0&&Number(proposal.max_risk_pct)<=1&&rr>=2&&String(proposal.invalidation||"").length>8&&Array.isArray(proposal.evidence)&&proposal.evidence.length>=3;
 if(!proposalValid||eventBlocked){
  return save({status:"NO_TRADE",execution_enabled:false,symbol,decision:"WAIT",proposal:proposalValid?proposal:null,calendar_source:calendar.source,calendar_blocked:eventBlocked,open_positions:Array.isArray(positions)?positions.length:null,pending_orders:Array.isArray(orders)?orders.length:null,consecutive_losses:lossStreak?.consecutive??null,daily_drawdown_pct:metrics.dailyDrawdownPct,total_drawdown_pct:metrics.totalDrawdownPct,checked_at:new Date().toISOString(),reason:eventBlocked?"Calendar unavailable or high-impact event inside the 30-minute block.": "No proposal passed strict schema, confidence, structure and 2R checks."});
 }
 let specification:any,price:any;
 try{
  [specification,price]=await Promise.all([
   get(base+"/users/current/accounts/"+encodeURIComponent(accountId)+"/symbols/"+encodeURIComponent(symbol)+"/specification"),
   get(base+"/users/current/accounts/"+encodeURIComponent(accountId)+"/symbols/"+encodeURIComponent(symbol)+"/current-price")
  ]);
 }catch(e){return blocked("Broker contract specification or live quote unavailable: "+(e instanceof Error?e.message:"unknown error"),{symbol});}
 const quoteTime=Date.parse(String(price.time||"")),quoteAge=Date.now()-quoteTime;
 const liveEntry=side==="BUY"?Number(price.ask):Number(price.bid);
 const liveGeometry=side==="BUY"?stop<liveEntry&&target>liveEntry:side==="SELL"?stop>liveEntry&&target<liveEntry:false;
 const liveRr=liveGeometry?Math.abs(target-liveEntry)/Math.abs(liveEntry-stop):0;
 const tickSize=Number(specification.tickSize),tickValue=Number(price.lossTickValue);
 const allocationBase=Math.min(metrics.balance,allocation),riskCash=allocationBase*.01;
 const lossPerLot=Math.abs(liveEntry-stop)/tickSize*tickValue;
 const step=Number(specification.volumeStep),min=Number(specification.minVolume),max=Number(specification.maxVolume);
 const rawLots=riskCash/lossPerLot,volume=Number((Math.floor((Math.min(rawLots,max)+1e-10)/step)*step).toFixed(8));
 const reasons:string[]=[];
 if(!Number.isFinite(quoteAge)||quoteAge< -30000||quoteAge>10000)reasons.push("Broker quote is stale.");
 if(!Number.isFinite(liveEntry)||liveEntry<=0||Math.abs(liveEntry-entry)>Math.max(Math.abs(entry-stop)*.25,Number(price.ask)-Number(price.bid)))reasons.push("Live broker price moved too far from Eric's proposed entry.");
 if(!liveGeometry||liveRr<2)reasons.push("Live broker entry no longer preserves valid stop/target geometry and minimum 2R.");
 if(!(tickSize>0&&tickValue>0&&step>0&&min>0&&max>=min&&lossPerLot>0))reasons.push("Broker contract or loss-per-lot facts are invalid.");
 if(volume<min||!Number.isFinite(volume))reasons.push("Minimum broker volume exceeds the 1% risk budget; skip.");
 if(!Array.isArray(positions)||!Array.isArray(orders))reasons.push("Broker position/order state is not a verified array.");
 if(Array.isArray(positions)&&positions.length>0)reasons.push("An open broker position already exists; Flip will not stack account risk.");
 if(Array.isArray(orders)&&orders.length>0)reasons.push("A pending broker order already exists; Flip will not stack account risk.");
 if(metrics.dailyDrawdownPct>=5||metrics.totalDrawdownPct>=10)reasons.push("Server-side drawdown limit reached.");
 const result={status:reasons.length?"BLOCKED_PREFLIGHT":"PREFLIGHT_PASSED_NO_ORDER_SENT",execution_enabled:false,symbol,side,proposal:{entry,stop_loss:stop,take_profit:target,confidence:proposal.confidence,setup_grade:proposal.setup_grade,reward_risk:Number(liveRr.toFixed(2)),rationale:proposal.rationale,evidence:proposal.evidence},broker:{balance:metrics.balance,equity:metrics.equity,currency:accountInfo.currency||account.currency||null,credit:accountInfo.credit??account.credit??null,trade_allowed:tradeAllowed,quote:{bid:price.bid,ask:price.ask,time:price.time,age_ms:quoteAge},volume:{calculated:volume,minimum:min,step,max}},risk:{growth_allocation_cash:allocation,risk_base_cash:Number(allocationBase.toFixed(8)),risk_pct:1,risk_cash:Number(riskCash.toFixed(8)),daily_drawdown_pct:Number(metrics.dailyDrawdownPct.toFixed(3)),total_drawdown_pct:Number(metrics.totalDrawdownPct.toFixed(3))},calendar_source:calendar.source,consecutive_losses:lossStreak?.consecutive??null,open_positions:Array.isArray(positions)?positions.length:null,pending_orders:Array.isArray(orders)?orders.length:null,reasons,checked_at:new Date().toISOString(),note:"Real Headway account is monitored. No demo account and no order has been placed. Automatic order submission remains disabled pending atomic idempotency and broker fill/SL/TP reconciliation."};
 return save(result);
}

export default {async fetch(request:Request,env:Env):Promise<Response>{const u=new URL(request.url);if(request.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});try{
const userRoute=await multiUserRoute(request,env);if(userRoute)return userRoute;
if(u.pathname==="/api/signal-latest"&&request.method==="GET"){
 const supplied=request.headers.get("X-Execution-Secret")||"";
 if(!env.MT5_EXECUTION_SECRET)return json({error:"MT5 execution secret is not configured.",active:false},503);
 if(!timingSafeEqualStr(supplied,env.MT5_EXECUTION_SECRET))return json({error:"MT5 execution authorization required.",active:false},401);
 // No automated trade signal is published until the verified signal pipeline is enabled.
 return json({active:false,status:"no_verified_signal",symbol:null,direction:null,entry:null,sl:null,tp1:null,tp2:null,message:"No verified execution signal is available. Executor must remain idle."});
}
const access=await privateAccess(request,env);if(access)return access;
if(u.pathname.startsWith("/api/mt5/lifecycle/")||u.pathname.startsWith("/api/mt5/controller/")){
 const isController=u.pathname.startsWith("/api/mt5/controller/");
 const prefix=isController?"/api/mt5/controller":"/api/mt5/lifecycle";
 const action=u.pathname.slice(prefix.length);
 const allowed=["/status","/arm","/disarm","/reserve","/update-order"];
 if(!allowed.includes(action))return json({error:"Unknown controller action."},404);
 // The private site session is the owner identity for the mobile status/arm/disarm screen.
 // Keep the separate execution secret on lifecycle reservation and mutation endpoints;
 // never require or embed that secret in the Android APK.
 const ownerUiAction=isController&&(action==="/status"||action==="/arm"||action==="/disarm");
 if(!ownerUiAction){
  const supplied=request.headers.get("X-Execution-Secret")||"";
  if(!env.MT5_EXECUTION_SECRET||!timingSafeEqualStr(supplied,env.MT5_EXECUTION_SECRET))return json({error:"Owner execution authorization required."},401);
 }
 const methodOk=(action==="/status"&&request.method==="GET")||(action!=="/status"&&request.method==="POST");
 if(!methodOk)return json({error:"Method not allowed."},405);
 const stub=getControllerStub(env);
 if(!stub)return json({error:"MT5_CONTROLLER Durable Object binding is unavailable."},503);
 const body=request.method==="POST"?(await request.text())||"{}":undefined;
 const forwarded=new Request("https://mt5-controller"+action,{method:request.method,headers:{"Content-Type":"application/json"},body});
 return await stub.fetch(forwarded);
}
if(u.pathname==="/api/market/ticks"&&request.method==="GET")return twelveTickStream(request,env);if(u.pathname==="/api/flip-mode/auto-status"&&request.method==="GET"){const raw=await env.EQUITY_STATE?.get("flip_auto_last_cycle_v1");let data:any=null;try{data=raw?JSON.parse(raw):null;}catch{}return json({configured:!!(env.METAAPI_TOKEN&&env.METAAPI_ACCOUNT_ID),schedule:"every minute; one broker symbol per cycle",last_cycle:data,execution_enabled:false});}if(u.pathname.startsWith("/api/flip-mode/"))return await flipModeRoute(request,env);if(u.pathname==="/api/candles"&&request.method==="GET"){
 const rawSymbol=String(u.searchParams.get("symbol")||"").toUpperCase();
 const symbol=rawSymbol.replace(/[^A-Z0-9]/g,"");
 const tf=String(u.searchParams.get("tf")||"H1").toUpperCase();
 const limit=Math.min(500,Math.max(140,Number(u.searchParams.get("limit"))||140));
 const intervals:Record<string,string>={M5:"5min",M15:"15min",M30:"30min",H1:"1h",H4:"4h",D1:"1day"};
 if(!/^[A-Z0-9]{3,20}$/.test(symbol)||!intervals[tf])return json({error:"Valid symbol and timeframe are required."},400);
 try{
  const rows=await fetchLiveCandles(env,symbol,intervals[tf],limit,false);
  if(rows.feedStale||rows.length<30)return json({error:"Fresh verified candles are unavailable.",feed_status:rows.feedStale?"stale":"insufficient",source:rows.feedSource||"unknown",analysis_allowed:false},503);
  const candles=rows.map((c:any,i:number)=>({time:new Date(c.datetime).getTime(),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),vol:Number(c.volume||0),idx:i}));
  if(candles.some((c:any)=>![c.time,c.open,c.high,c.low,c.close].every(Number.isFinite)))return json({error:"Provider returned invalid OHLC candles.",feed_status:"invalid",analysis_allowed:false},502);
  return json({symbol,tf,candles,source:rows.feedSource||"configured provider",feed_status:rows.feedCached?"cached":"live",as_of:rows.feedTimestamp,cache_policy:"interval-aware shared cache; live ticks are supplied only by supported exchange streams",tick_stream_available:!!CRYPTO_BINANCE[symbol],analysis_allowed:true});
 }catch(e){return json({error:e instanceof Error?e.message:"Live candle provider unavailable.",feed_status:"unavailable",analysis_allowed:false},503);}
}
if(u.pathname==="/api/analyze"&&request.method==="POST"){
 const b:any=await request.json().catch(()=>null);
 if(!b||typeof b.question!=="string"||!b.question.trim())return json({error:"Question required."},400);
 const bridged=new Request(request.url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({message:b.question,marketContext:{symbol:b.pair,timeframe:b.tf,currentPrice:Number.isFinite(Number(b.currentPrice))?Number(b.currentPrice):undefined,candles:Array.isArray(b.candles)?b.candles.slice(-60):[],timeframes:b.timeframes&&typeof b.timeframes==="object"?b.timeframes:{},activeSetup:b.analysis||null}})});
 return await chat(bridged,env);
}
if(u.pathname==="/api/calendar"&&request.method==="GET"){
 const currencies=["USD","EUR","GBP","JPY","CAD","AUD","NZD","CHF"];
 const result=await fetchLiveEconomicEvents(env,currencies);
 const events=result.events.map((e:any)=>({id:e.id,title:e.title,currency:e.currency,impact:e.impact,time:new Date(new Date(e.time_utc).getTime()+3*60*60*1000).toISOString().slice(11,16),time_utc:e.time_utc,volatility_score:e.volatility_score,risk_tier:e.risk_tier}));
 return json({events,source:result.source,calendar_status:result.source==="unavailable"?"unavailable":"verified",error:result.error||null});
}
if(u.pathname==="/api/alerts"&&request.method==="POST"){
 if(!env.EQUITY_STATE)return json({error:"Private alert storage is not configured."},503);
 const b:any=await request.json().catch(()=>null);
 const pair=String(b?.pair||"").toUpperCase(),dir=String(b?.dir||"").toUpperCase(),price=Number(b?.price),id=String(b?.id||crypto.randomUUID());
 if(!/^[A-Z]{3,8}\/[A-Z]{3,8}$/.test(pair)||!["LTE","GTE"].includes(dir)||!Number.isFinite(price)||price<=0)return json({error:"Valid pair, comparison and positive alert price are required."},400);
 const key="pipnex_private_alerts_v1";let rows:any[]=[];
 try{const raw=await env.EQUITY_STATE.get(key);rows=raw?JSON.parse(raw):[];}catch{}
 const alert={id,pair,dir,price,note:String(b.note||"Price alert").slice(0,180),created_at:new Date().toISOString(),triggered:false};
 const existing=rows.findIndex((x:any)=>String(x.id)===id);if(existing>=0)rows[existing]=alert;else rows.push(alert);
 rows=rows.slice(-200);await env.EQUITY_STATE.put(key,JSON.stringify(rows),{expirationTtl:31536000});
 return json({ok:true,saved:true,alert,count:rows.length});
}
if(u.pathname==="/api/eric/setups/monitor"&&request.method==="POST"){const b:any=await request.json().catch(()=>null);const owner=String(b?.owner_id||"");if(!/^[a-zA-Z0-9_-]{12,80}$/.test(owner))return json({error:"Valid owner_id is required."},400);return json(await monitorEricOwner(owner,env));}if(u.pathname==="/api/eric/setups"&&(request.method==="GET"||request.method==="POST"||request.method==="PATCH"))return await ericSetups(request,env);if(u.pathname==="/api/eric/outcomes"&&(request.method==="GET"||request.method==="POST"))return await ericOutcomes(request,env);if(u.pathname==="/api/eric/journal"&&(request.method==="GET"||request.method==="POST"))return await ericJournal(request,env);if(u.pathname==="/api/eric/risk-check"&&request.method==="POST")return await ericRiskCheck(request);if(u.pathname==="/api/tts"&&request.method==="POST")return await geminiTTS(request,env);if(u.pathname==="/api/market/oanda/status"||u.pathname==="/api/market/oanda/quote"||u.pathname==="/api/market/oanda/candles")return await oandaMarket(request,env);if(u.pathname==="/api/market/mt5/status"||u.pathname==="/api/market/mt5/quote"||u.pathname==="/api/market/mt5/candles")return await mt5BridgeMarket(request,env);if(u.pathname==="/api/mt5/status"&&request.method==="GET")return await mt5ConnectionStatus(env);if(u.pathname==="/api/mt5/execution-readiness"&&request.method==="GET")return await mt5ExecutionReadiness(env);if(u.pathname==="/api/mt5/sync/status"&&request.method==="GET")return await metaApiSyncCall(env,"status");if(u.pathname==="/api/mt5/sync/connect"&&request.method==="POST")return await metaApiSyncCall(env,"connect");if(u.pathname==="/health"){const syncResponse=await metaApiSyncCall(env,"status");const sync:any=syncResponse.ok?await syncResponse.json():{};const syncAge=Date.now()-Date.parse(String(sync.lastEventAt||""));const syncFresh=sync.synchronized===true&&sync.connectedToBroker===true&&sync.authenticated===true&&sync.terminalSynchronized===true&&Number.isFinite(syncAge)&&syncAge>=0&&syncAge<=45000;return json({status:"ok",platform:"Patwin AI",assistant:"Eric",geminiConfigured:!!env.GEMINI_API_KEY,finnhubConfigured:!!env.FINNHUB_API_KEY,marketDataConfigured:!!(env.TWELVE_DATA_API_KEY||env.FINNHUB_API_KEY||(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID)||(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET)),twelveDataConfigured:!!env.TWELVE_DATA_API_KEY,finnhubBackupConfigured:!!env.FINNHUB_API_KEY,metaApiCredentialsPresent:!!(env.METAAPI_TOKEN&&env.METAAPI_ACCOUNT_ID),metaApiSyncConfigured:!!env.METAAPI_SYNC,metaApiSynchronized:syncFresh,metaApiSyncStatus:syncFresh?"synchronized":sync.error||"not_synchronized",metaApiExecutionReady:!!(env.METAAPI_TOKEN&&env.METAAPI_ACCOUNT_ID&&env.MT5_EXECUTION_SECRET&&env.EQUITY_STATE&&Number(env.INITIAL_ACCOUNT_BALANCE)>0&&syncFresh),serverSideDrawdownMonitor:!!env.EQUITY_STATE,mt5BridgeConfigured:!!(env.MT5_BRIDGE_URL&&env.MT5_BRIDGE_SECRET),oandaConfigured:!!(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID),oandaEnvironment:env.OANDA_ENVIRONMENT?.toLowerCase()==="live"?"live":"practice",liveExecution:"requires_final_execution_safety_validation"});}if(u.pathname==="/api/supply-demand/analyze"&&request.method==="POST")return await sd(request,env);if(u.pathname==="/api/eric/council"&&request.method==="POST")return await ericCouncil(request,env);if(["/api/eric/chat","/chat"].includes(u.pathname)&&request.method==="POST")return await chat(request,env);if(u.pathname==="/api/news-iq"&&request.method==="POST")return await news(request,env);if(u.pathname==="/api/signal-of-day"&&request.method==="POST")return await signalOfDay(request,env);if(u.pathname==="/api/market/heatmap"&&request.method==="GET")return await liveCurrencyHeatmap(env);if(u.pathname==="/api/market/biquote"&&request.method==="GET")return await biquoteMarketRoute(u);if(u.pathname==="/api/backtest"&&request.method==="POST")return await runHistoricalBacktest(request,env);if(u.pathname==="/api/eric/scan"&&request.method==="POST")return await ericMultiPairScan(request,env);if(u.pathname==="/api/institutional-signal"&&request.method==="POST")return await institutionalSignal(request,env);if(u.pathname==="/market-universe"&&request.method==="GET")return await marketUniverse();if(u.pathname==="/market-watch"&&request.method==="GET")return await marketWatch(u,env);if(u.pathname==="/market-data"&&request.method==="GET")return await cachedMarket(request,env);if(u.pathname==="/market-candles"&&request.method==="GET")return await cachedMarket(request,env,true);if(u.pathname==="/api/mt5/htf-analysis"&&request.method==="POST")return await mt5HtfM15Analysis(request,env);if(u.pathname==="/api/mt5/execute"&&request.method==="POST")return await executeMetaApiTrade(request,env);if(u.pathname==="/api/execute-mt5"&&request.method==="POST")return await mt5(request,env);if(u.pathname==="/api/analyze-chart"&&request.method==="POST"){const f=await request.formData(),file=f.get("file") as File|null;if(!file||typeof file.arrayBuffer!=="function")return json({error:"Chart image required."},400);if(!file.type.startsWith("image/")||file.size>8*1024*1024)return json({error:"Upload an image up to 8 MB."},415);const prompt="You are Patwin AI Trade Lens, a rigorous standard Supply & Demand chart analyst. Analyze ONLY evidence genuinely visible in this uploaded "+String(f.get("pair")||"XAUUSD")+ " "+String(f.get("timeframe")||"H1")+ " screenshot. Return two separate layers: (1) market read; (2) actionable setup plan. Always classify setup_status as ACTIVE, PENDING or NO_TRADE. ACTIVE means every entry trigger is already visible and confirmed. PENDING means a conditional setup is not yet triggered but its zone/structure, exact entry, stop, targets and invalidation can be read and calculated from the screenshot. NO_TRADE means there is no defensible plan or required prices are unreadable. Before deciding, reconcile every directional fact: a bullish CHoCH cannot coexist with a confirmed candle close below the same active structural low without explicitly explaining the sequence and which break is most recent. If a confirmed close below the bullish setup invalidation/structural low is visible, the bullish setup is INVALIDATED and cannot be labelled pending; update bias to Bearish or Range as evidence warrants, and choose NO_TRADE unless a separate bearish plan independently qualifies. A bullish bias is not proof of a tradable demand setup. A demand-zone retest label only means price revisited a candidate zone; it does not mean the zone passed validation or has a qualified trade plan. Distinguish candidate zone, validated zone, pending setup and active setup consistently in every field and in the summary. The summary, bias, setup status, entry levels and decision explanation must never contradict one another. For PENDING, set signal=WAIT, setup_direction=BUY or SELL, and populate entry_zone, entry_price, stop_loss, stop_price, tp1, tp1_price, tp2, tp2_price, risk_reward, entry_trigger, pending_trigger, pending_order_type and pending_expiry. Clearly label all prices as conditional, not an instruction to place an order now. Never leave a qualified pending plan with blank levels. Do not invent any price: only use legible price scale / visible candle levels; if exact prices cannot be read, choose NO_TRADE and say which level is unreadable. Identify the actual supply/demand origin, not an arbitrary horizontal line: DBR/RBR demand or RBD/DBD supply only if base and departure are visible; assess compactness, departure, freshness, mitigation, proximal/distal boundaries. Keep STANDARD Supply & Demand zone detection as the foundation. Apply the seven S&D confluence checks as scoring and explanation overlays, NOT as mandatory gates; a valid standard supply or demand zone remains eligible even when some checks are absent. Explicitly assess and report each check separately: (1) Break of Structure (BOS) with candle-close evidence; (2) Flip Zone (a former supply/demand zone demonstrably changes role after a break and retest); (3) Sweep Zone (visible liquidity sweep and reclaim); (4) Stacking Zones (overlapping or closely aligned valid zones); (5) Higher-Timeframe alignment (only if higher timeframe evidence is actually visible or supplied, otherwise NOT SHOWN); (6) Well-priced zone (premium/discount only when a dealing range is visible); (7) Freshness (untouched, tested once, mitigated or invalidated based on visible price interaction). For each, state PASS, NOT MET or NOT SHOWN and one concise evidence reason. Do not reject a standard S&D zone solely because a confluence check is missing. Do not call the approach institutional-only or claim hidden institutional orders. Then apply the following structure and price-action checks: (a) market regime and multi-swing structure, HH/HL or LH/LL, BOS versus CHoCH with candle-close evidence. Do not call a sharp directional move consolidation merely because a new swing pivot has not yet confirmed: inspect the latest 3-6 visible candles for net displacement, body dominance, range expansion and closes beyond prior swing/range levels. If those show a strong one-way move, label it directional expansion/impulse (bullish or bearish), even if the broader swing structure is still developing. Reserve consolidation for repeated candle overlap, compressed ranges, limited net progress and price remaining bounded between visible highs/lows; (b) supply/demand origin using DBR/RBR demand and RBD/DBD supply, base compactness, departure strength, imbalance, freshness, mitigation count and proximal/distal edges; (c) liquidity map distinguishing buy-side liquidity above equal/relative highs, sell-side liquidity below equal/relative lows, internal versus external range liquidity, inducement and likely draw-on-liquidity, only when swing points are visible; (d) sweep mechanics—level taken, wick/body close back inside, reclaim and follow-through; (e) price action—displacement, rejection, engulfing, compression, failed break and retest; (f) fair value gap only if the three-candle imbalance is visible, and premium/discount only when dealing-range boundaries are visible. VISUAL ANNOTATION OUTPUT: Return overlay_elements as an array of chart annotations. Coordinates x1,y1,x2,y2 must be normalized integers from 0 to 1000 relative to the FULL uploaded image, origin at top-left. For SUPPLY_ZONE and DEMAND_ZONE use x1,y1 as top-left and x2,y2 as bottom-right of the visible zone rectangle. For ENTRY, STOP, TP1, TP2, BOS, CHOCH, LIQUIDITY and FVG use a line/box matching the visible chart geometry. Keep horizontal price levels within the chart plot area, not the price-axis labels. Each item must include kind (SUPPLY_ZONE, DEMAND_ZONE, ENTRY, STOP, TP1, TP2, BOS, CHOCH, LIQUIDITY, FVG or NOTE), a short label, x1,y1,x2,y2 and confidence 0-100. Add at most 16 annotations. Only draw locations genuinely visible and sufficiently clear; omit uncertain geometry rather than guessing. Coordinates are approximate visual placement, not pixel-perfect price mapping. Never draw a level that is not supported by the screenshot. ORDER FLOW: inspect visible footprint/cluster, bid-ask delta, cumulative delta, DOM/level-2, volume profile or volume bars if actually present. State exactly which tool is visible. If footprint/delta/DOM is absent, explicitly mark true order flow as NOT AVAILABLE and use only candle/volume behaviour as a clearly labelled proxy; never invent aggressive buying/selling, absorption, iceberg orders or institutional positioning. Describe absorption only when repeated tests plus failure to progress and supporting displayed volume/delta are visible; otherwise say unconfirmed. Explain buyer/seller control from price response, not assumptions. Describe swing sequence, observable facts, candle progression, and HTF as NOT SHOWN unless shown. For ACTIVE BUY/SELL, require visible trigger and complete valid plan. For PENDING BUY/SELL, the plan must be conditional and use either a validated A/A+ zone retest or a confirmed structure-break retest; define exact activation condition (for example a limit retest into the zone OR candle close/retest—choose only what the chart supports), invalidation, expiry/cancellation condition, and exact numeric entry/SL/TP1/TP2. Ensure correct directional geometry and TP1 reward/risk >=1.5. If a zone is already materially mitigated, price has moved away, levels conflict, or the plan is stale, do not offer it as pending. Prefer one best setup; optionally give an alternate only if independently supported. A pending plan is NOT an active trade and must not be represented as a live BUY/SELL signal. Confidence is evidence completeness, never win probability. Always give 3-6 visible facts, candle sequence, interpretation, zone audit, reasons, next confirmation and evidence gaps even when NO_TRADE. Never fabricate volume, order flow, news, HTF evidence or unreadable prices. Screenshot-only analysis; no live data and no execution.";
const schema={type:"OBJECT",properties:{pair:{type:"STRING"},timeframe:{type:"STRING"},signal:{type:"STRING",enum:["BUY","SELL","WAIT"]},setup_status:{type:"STRING",enum:["ACTIVE","PENDING","NO_TRADE"]},setup_direction:{type:"STRING",enum:["BUY","SELL","NONE"]},pending_order_type:{type:"STRING"},pending_trigger:{type:"STRING"},pending_expiry:{type:"STRING"},setup_type:{type:"STRING"},bias:{type:"STRING",enum:["Bullish","Bearish","Range"]},confidence:{type:"INTEGER"},trade_quality:{type:"STRING",enum:["A+","A","B","NO_SETUP"]},structure_summary:{type:"STRING"},structure_break:{type:"STRING"},structure_break_confirmed:{type:"BOOLEAN"},htf_alignment:{type:"STRING"},zone_quality:{type:"STRING"},zone_grade:{type:"STRING",enum:["A+","A","B","NO_SETUP"]},zone_validated:{type:"BOOLEAN"},zone_freshness:{type:"STRING",enum:["Fresh","Tested once","Mitigated","Unknown"]},sd_rule_checks:{type:"ARRAY",items:{type:"STRING"}},liquidity_evidence:{type:"STRING"},liquidity_map:{type:"STRING"},inducement_evidence:{type:"STRING"},liquidity_targets:{type:"ARRAY",items:{type:"STRING"}},order_flow_evidence:{type:"STRING"},order_flow_confidence:{type:"STRING",enum:["DIRECT_VISIBLE","CANDLE_PROXY","NOT_AVAILABLE"]},buy_sell_pressure:{type:"STRING"},absorption_imbalance:{type:"STRING"},observable_facts:{type:"ARRAY",items:{type:"STRING"}},candle_sequence:{type:"ARRAY",items:{type:"STRING"}},interpretation:{type:"ARRAY",items:{type:"STRING"}},zone_assessment:{type:"STRING"},entry_zone:{type:"STRING"},entry_price:{type:"NUMBER"},stop_loss:{type:"STRING"},stop_price:{type:"NUMBER"},tp1:{type:"STRING"},tp1_price:{type:"NUMBER"},tp2:{type:"STRING"},tp2_price:{type:"NUMBER"},price_levels_readable:{type:"BOOLEAN"},risk_reward:{type:"STRING"},entry_trigger:{type:"STRING"},trigger_visible:{type:"BOOLEAN"},invalidation:{type:"STRING"},key_zones:{type:"ARRAY",items:{type:"STRING"}},visible_tools:{type:"ARRAY",items:{type:"STRING"}},visible_drawings:{type:"ARRAY",items:{type:"STRING"}},indicator_readings:{type:"ARRAY",items:{type:"STRING"}},reasons:{type:"ARRAY",items:{type:"STRING"}},risk_flags:{type:"ARRAY",items:{type:"STRING"}},evidence_gaps:{type:"ARRAY",items:{type:"STRING"}},confirmation_needed:{type:"STRING"},next_confirmation:{type:"STRING"},decision_explanation:{type:"STRING"},chart_readability:{type:"STRING"},overlay_elements:{type:"ARRAY",items:{type:"OBJECT",properties:{kind:{type:"STRING",enum:["SUPPLY_ZONE","DEMAND_ZONE","ENTRY","STOP","TP1","TP2","BOS","CHOCH","LIQUIDITY","FVG","NOTE"]},label:{type:"STRING"},x1:{type:"NUMBER"},y1:{type:"NUMBER"},x2:{type:"NUMBER"},y2:{type:"NUMBER"},confidence:{type:"INTEGER"}},required:["kind","label","x1","y1","x2","y2","confidence"]}},summary:{type:"STRING"}},required:["pair","timeframe","signal","setup_status","setup_direction","pending_order_type","pending_trigger","pending_expiry","setup_type","bias","confidence","trade_quality","structure_summary","structure_break","structure_break_confirmed","htf_alignment","zone_quality","zone_grade","zone_validated","zone_freshness","sd_rule_checks","liquidity_evidence","liquidity_map","inducement_evidence","liquidity_targets","order_flow_evidence","order_flow_confidence","buy_sell_pressure","absorption_imbalance","observable_facts","candle_sequence","interpretation","zone_assessment","entry_zone","entry_price","stop_loss","stop_price","tp1","tp1_price","tp2","tp2_price","price_levels_readable","risk_reward","entry_trigger","trigger_visible","invalidation","key_zones","visible_tools","visible_drawings","indicator_readings","reasons","risk_flags","evidence_gaps","confirmation_needed","next_confirmation","decision_explanation","chart_readability","overlay_elements","summary"]};
const raw=await ai(env,[{role:"user",parts:[{inline_data:{mime_type:file.type,data:enc(new Uint8Array(await file.arrayBuffer()))}},{text:prompt}]}],"You are a strict standard Supply & Demand chart analyst. Report all seven confluence checks individually, but never make them mandatory zone gates. Do not fabricate chart evidence or force trades. Return only schema-compliant JSON.",schema);
try{
 const result=JSON.parse(raw);
 const entry=Number(result.entry_price),stop=Number(result.stop_price),target=Number(result.tp1_price);
 const rr=(Number.isFinite(entry)&&Number.isFinite(stop)&&Number.isFinite(target)&&entry>0&&stop>0&&target>0&&Math.abs(entry-stop)>0)?Math.abs(target-entry)/Math.abs(entry-stop):null;
 const complete=rr!==null&&Number.isFinite(rr);
 const direction=result.setup_status==="PENDING"?result.setup_direction:result.signal;
 const geometry=direction==="BUY"?complete&&stop<entry&&target>entry:direction==="SELL"?complete&&stop>entry&&target<entry:false;
 const zoneGrade=["A+","A"].includes(result.zone_grade)&&result.zone_validated===true;
 const structureRetest=result.structure_break_confirmed===true&&String(result.pending_trigger||"").length>12;
 const zoneRetest=zoneGrade&&String(result.pending_trigger||"").length>12;
 const activePass=result.setup_status==="ACTIVE"&&result.signal!=="WAIT"&&Number(result.confidence)>=78&&["A+","A"].includes(result.trade_quality)&&zoneGrade&&result.trigger_visible===true&&result.price_levels_readable===true&&geometry&&rr!==null&&rr>=1.5&&String(result.entry_trigger||"").length>8&&String(result.invalidation||"").length>8&&Array.isArray(result.observable_facts)&&result.observable_facts.length>=3&&Array.isArray(result.reasons)&&result.reasons.length>=3&&(!Array.isArray(result.risk_flags)||result.risk_flags.length===0);
 const pendingPass=result.setup_status==="PENDING"&&result.signal==="WAIT"&&["BUY","SELL"].includes(result.setup_direction)&&Number(result.confidence)>=72&&["A+","A"].includes(result.trade_quality)&& (zoneRetest||structureRetest)&&result.price_levels_readable===true&&geometry&&rr!==null&&rr>=1.5&&String(result.pending_trigger||"").length>12&&String(result.invalidation||"").length>8&&String(result.pending_expiry||"").length>3&&Array.isArray(result.observable_facts)&&result.observable_facts.length>=3&&Array.isArray(result.reasons)&&result.reasons.length>=3&&(!Array.isArray(result.risk_flags)||result.risk_flags.length===0);
 const accepted=activePass||pendingPass;
 if(!accepted){const originalSummary=String(result.summary||"");const blockerText=[...(Array.isArray(result.risk_flags)?result.risk_flags:[]),...(Array.isArray(result.evidence_gaps)?result.evidence_gaps:[])].filter(Boolean).slice(0,5).join(" ");result.setup_status="NO_TRADE";result.setup_direction="NONE";result.signal="WAIT";result.trade_quality="NO_SETUP";result.entry_zone="No qualified setup";result.entry_price=0;result.stop_loss="—";result.stop_price=0;result.tp1="—";result.tp1_price=0;result.tp2="—";result.tp2_price=0;result.risk_reward="Not qualified";result.pending_order_type="";result.pending_trigger="";result.pending_expiry="";result.summary="NO TRADE — no active or conditional setup passed all evidence, price-readability, structure/zone, directional-consistency and minimum 1.5R checks. "+(blockerText||"The visible chart may show a directional bias or candidate zone, but neither alone qualifies a trade.")+(originalSummary&&!/pending\s+(bullish|bearish|buy|sell)|active\s+(bullish|bearish|buy|sell)/i.test(originalSummary)?" Supporting chart context: "+originalSummary:"");result.decision_explanation="Final decision: NO TRADE / WAIT. "+(blockerText||"A bias or candidate zone is not an entry signal.")+" No pending or active trade plan is qualified.";if(!Array.isArray(result.reasons))result.reasons=[];result.reasons.unshift("Final decision is NO TRADE: setup did not pass every deterministic qualification gate.");}
 else if(pendingPass){result.signal="WAIT";result.entry_zone="PENDING "+result.setup_direction+" • "+String(result.entry_zone||result.entry_price);result.summary="PENDING "+result.setup_direction+" SETUP — conditional only; wait for activation: "+result.pending_trigger+". "+(result.summary||"");}
 result.confidence=Math.max(0,Math.min(100,Number(result.confidence)||0));
 const overlayKinds=new Set(["SUPPLY_ZONE","DEMAND_ZONE","ENTRY","STOP","TP1","TP2","BOS","CHOCH","LIQUIDITY","FVG","NOTE"]);
 result.overlay_elements=(Array.isArray(result.overlay_elements)?result.overlay_elements:[]).filter((a:any)=>a&&overlayKinds.has(String(a.kind))&&[a.x1,a.y1,a.x2,a.y2].every((v:any)=>Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=1000)&&typeof a.label==="string").slice(0,16).map((a:any)=>({...a,confidence:Math.max(0,Math.min(100,Number(a.confidence)||0))}));
 result.overlay_coordinate_system="normalized_0_to_1000_full_image";
 result.screenshot_only=true;result.twelve_data_requested=false;const blockers:string[]=[];
 if(Number(result.confidence)<72)blockers.push("Evidence confidence below pending-plan minimum.");
 if(!zoneGrade&&!structureRetest)blockers.push("No validated A-grade zone retest or confirmed structure-break retest.");
 if(result.price_levels_readable!==true)blockers.push("Exact entry, stop and target prices are not readable.");
 if(!geometry)blockers.push("Entry/stop/target geometry is invalid or incomplete.");
 if(rr===null||rr<1.5)blockers.push("TP1 reward/risk is below 1:1.5 or cannot be calculated.");
 if(String(result.pending_trigger||"").length<=12)blockers.push("Conditional activation trigger is not specific.");
 if(String(result.invalidation||"").length<=8)blockers.push("Invalidation condition is not specific.");
 if(Array.isArray(result.risk_flags)&&result.risk_flags.length)blockers.push("Unresolved risk flags remain.");
 result.quality_gate={passed:activePass, pending_qualified:pendingPass,setup_status:result.setup_status,minimum_reward_risk:1.5,zone_validated:zoneGrade,structure_retest:structureRetest,trigger_visible:result.trigger_visible===true,price_levels_readable:result.price_levels_readable===true,price_geometry_verified:geometry,calculated_tp1_rr:rr===null?null:Number(rr.toFixed(2)),blockers};
 result.confidence=Math.max(0,Math.min(100,Number(result.confidence)||0));
 return json(result);
}catch{return json({error:"Invalid chart analysis JSON."},502)}}if(u.pathname.startsWith("/api/"))return json({error:"Not found"},404);return env.ASSETS.fetch(request)}catch(e){const message=e instanceof Error?e.message:"Worker error";const aiUnavailable=message.startsWith("AI_PROVIDER_UNAVAILABLE:");return json({error:message,error_code:aiUnavailable?"AI_PROVIDER_UNAVAILABLE":"WORKER_ERROR",service:aiUnavailable?"gemini":"worker",market_feed_affected:false},aiUnavailable?503:500)}},async scheduled(_controller:any,env:Env,ctx:any){ctx.waitUntil(Promise.allSettled([monitorAllEricSetups(env),runFlipAutoCycle(env),metaApiSyncCall(env,"connect")]));}};

// Deployment trigger: ensure the restored Eric AI worker revision is published.
