export interface FeedKV {
  get(key:string):Promise<string|null>;
  put(key:string,value:string,options?:{expirationTtl?:number}):Promise<void>;
  list?(options?:{prefix?:string;limit?:number;cursor?:string}):Promise<{keys:{name:string}[];list_complete:boolean;cursor?:string}>;
}
export interface FeedEnv {
  EQUITY_STATE?:FeedKV;
  OANDA_API_TOKEN?:string;
  OANDA_ACCOUNT_ID?:string;
  OANDA_ENV?:string;
  MT5_BRIDGE_SECRET?:string;
}
export type FeedCandle={datetime:string;open:number;high:number;low:number;close:number;volume?:number};
const intervals:Record<string,string>={"1min":"M1","5min":"M5","15min":"M15","30min":"M30","1h":"H1","2h":"H2","4h":"H4","1day":"D"};
const seconds:Record<string,number>={"1min":60,"5min":300,"15min":900,"30min":1800,"45min":2700,"1h":3600,"2h":7200,"4h":14400,"1day":86400};
export function oandaInstrument(symbol:string){
  const s=String(symbol||"").toUpperCase().replace("/","");
  if(s==="XAUUSD")return "XAU_USD";
  if(s==="XAGUSD")return "XAG_USD";
  if(/^[A-Z]{6}$/.test(s))return s.slice(0,3)+"_"+s.slice(3);
  throw new Error("OANDA instrument mapping is not configured for "+s+".");
}
function oandaBase(env:FeedEnv){return String(env.OANDA_ENV||"practice").toLowerCase()==="live"?"https://api-fxtrade.oanda.com":"https://api-fxpractice.oanda.com";}
function oandaHeaders(env:FeedEnv){if(!env.OANDA_API_TOKEN||!env.OANDA_ACCOUNT_ID)throw new Error("OANDA_API_TOKEN and OANDA_ACCOUNT_ID are required.");return {Authorization:"Bearer "+env.OANDA_API_TOKEN,Accept:"application/json"};}
export async function fetchOandaQuote(env:FeedEnv,symbol:string){
  const instrument=oandaInstrument(symbol),headers=oandaHeaders(env),url=oandaBase(env)+"/v3/accounts/"+encodeURIComponent(env.OANDA_ACCOUNT_ID!)+"/pricing?instruments="+encodeURIComponent(instrument);
  const r=await fetch(url,{headers}),d:any=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error("OANDA pricing request failed ("+r.status+"): "+String(d.errorMessage||d.message||"provider error").slice(0,180));
  const p=d.prices?.[0];if(!p)throw new Error("OANDA returned no price for "+instrument+".");
  const bid=Number(p.closeoutBid??p.bids?.[0]?.price),ask=Number(p.closeoutAsk??p.asks?.[0]?.price),price=(bid+ask)/2;
  if(!(bid>0&&ask>0&&ask>=bid&&Number.isFinite(price)))throw new Error("OANDA returned an invalid bid/ask quote.");
  return {price,bid,ask,source:"OANDA v20",timestamp:String(p.time||new Date().toISOString()),stale:false};
}
export async function fetchOandaCandles(env:FeedEnv,symbol:string,interval:string,count:number):Promise<FeedCandle[]>{
  const instrument=oandaInstrument(symbol),granularity=intervals[interval];if(!granularity)throw new Error("OANDA does not support interval "+interval+".");
  const headers=oandaHeaders(env),limit=Math.min(500,Math.max(20,Math.floor(count)));
  const url=oandaBase(env)+"/v3/accounts/"+encodeURIComponent(env.OANDA_ACCOUNT_ID!)+"/instruments/"+encodeURIComponent(instrument)+"/candles?granularity="+granularity+"&price=M&count="+limit;
  const r=await fetch(url,{headers}),d:any=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error("OANDA candle request failed ("+r.status+"): "+String(d.errorMessage||d.message||"provider error").slice(0,180));
  if(!Array.isArray(d.candles))throw new Error("OANDA returned no candle array.");
  return d.candles.map((c:any)=>({datetime:String(c.time||""),open:Number(c.mid?.o),high:Number(c.mid?.h),low:Number(c.mid?.l),close:Number(c.mid?.c),volume:Number(c.volume||0)}))
    .filter((c:FeedCandle)=>[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.open>0&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high)).slice(-limit);
}
function safeEqual(a:string,b:string){const x=new TextEncoder().encode(a),y=new TextEncoder().encode(b);if(x.length!==y.length)return false;let n=0;for(let i=0;i<x.length;i++)n|=x[i]^y[i];return n===0;}
function validSymbol(value:unknown){const s=String(value||"").toUpperCase();if(!/^[A-Z0-9._-]{3,24}$/.test(s))throw new Error("Invalid MT5 symbol.");return s;}
function validInterval(value:unknown){const s=String(value||"");if(!Object.prototype.hasOwnProperty.call(seconds,s))throw new Error("Unsupported MT5 interval.");return s;}
export async function ingestMt5Bridge(request:Request,env:FeedEnv){
  if(!env.MT5_BRIDGE_SECRET)return Response.json({error:"MT5_BRIDGE_SECRET is not configured on the Worker."},{status:503});
  const provided=request.headers.get("X-MT5-Bridge-Secret")||"";
  if(!provided||!safeEqual(provided,env.MT5_BRIDGE_SECRET))return Response.json({error:"Unauthorized MT5 bridge request."},{status:401});
  if(!env.EQUITY_STATE)return Response.json({error:"EQUITY_STATE KV storage is unavailable."},{status:503});
  const length=Number(request.headers.get("Content-Length")||"0");if(length>900000)return Response.json({error:"MT5 payload is too large."},{status:413});
  const body:any=await request.json().catch(()=>null);if(!body||typeof body!=="object")return Response.json({error:"Valid JSON payload required."},{status:400});
  let symbol:string,interval:string;try{symbol=validSymbol(body.symbol);interval=validInterval(body.interval);}catch(e){return Response.json({error:e instanceof Error?e.message:"Invalid symbol or interval."},{status:400});}
  const q=body.quote||{},bid=Number(q.bid),ask=Number(q.ask),quoteTime=Date.parse(String(q.time||body.timestamp_utc||""));
  if(!(bid>0&&ask>=bid&&Number.isFinite(ask))||!Number.isFinite(quoteTime)||Math.abs(Date.now()-quoteTime)>120000)return Response.json({error:"Quote must contain a valid bid/ask and timestamp within 120 seconds."},{status:400});
  if(!Array.isArray(body.candles)||body.candles.length<20||body.candles.length>500)return Response.json({error:"Provide between 20 and 500 OHLC candles."},{status:400});
  const candles:FeedCandle[]=[];for(const c of body.candles){const rawTime=Number(c.time)>0?Number(c.time)*1000:Date.parse(String(c.datetime||c.time||""));if(!Number.isFinite(rawTime))return Response.json({error:"MT5 candle timestamp is invalid."},{status:400});candles.push({datetime:new Date(rawTime).toISOString(),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume||0)});}
  if(candles.some(c=>![c.open,c.high,c.low,c.close].every(Number.isFinite)||c.open<=0||c.high<Math.max(c.open,c.close,c.low)||c.low>Math.min(c.open,c.close,c.high)))return Response.json({error:"One or more MT5 candles have invalid OHLC geometry."},{status:400});
  for(let i=1;i<candles.length;i++)if(Date.parse(candles[i]!.datetime)<=Date.parse(candles[i-1]!.datetime))return Response.json({error:"MT5 candles must be strictly chronological."},{status:400});
  const now=Date.now(),last=Date.parse(candles[candles.length-1]!.datetime);
  if(!Number.isFinite(last)||last>now+30000||now-last>Math.max(900,seconds[interval]*2.5))return Response.json({error:"Latest MT5 candle is stale or future-dated."},{status:400});
  const payload={symbol,interval,quote:{bid,ask,price:(bid+ask)/2,timestamp:new Date(quoteTime).toISOString()},candles,received_at_utc:new Date(now).toISOString()};
  await env.EQUITY_STATE.put("mt5_bridge_"+symbol+"_"+interval,JSON.stringify(payload),{expirationTtl:86400});
  await env.EQUITY_STATE.put("mt5_bridge_quote_"+symbol,JSON.stringify(payload.quote),{expirationTtl:86400});
  return Response.json({ok:true,provider:"MT5 Broker Feed",symbol,interval,candles_received:candles.length,quote_received:true,received_at_utc:payload.received_at_utc});
}
export async function readMt5Quote(env:FeedEnv,symbol:string){
  if(!env.EQUITY_STATE)return null;const raw=await env.EQUITY_STATE.get("mt5_bridge_quote_"+symbol);if(!raw)return null;
  const q:any=JSON.parse(raw),age=(Date.now()-Date.parse(String(q.timestamp||"")))/1000;
  if(!Number.isFinite(age)||age< -5||age>60)return null;
  return {price:Number(q.price),source:"MT5 Broker Feed",timestamp:String(q.timestamp),stale:false};
}
export async function readMt5Candles(env:FeedEnv,symbol:string,interval:string,count:number){
  if(!env.EQUITY_STATE)return null;const raw=await env.EQUITY_STATE.get("mt5_bridge_"+symbol+"_"+interval);if(!raw)return null;
  const p:any=JSON.parse(raw),age=(Date.now()-Date.parse(String(p.received_at_utc||"")))/1000;
  if(!Number.isFinite(age)||age< -5||age>Math.max(90,seconds[interval]*1.5))return null;
  const rows=(Array.isArray(p.candles)?p.candles:[]).slice(-count);
  if(rows.length<20)return null;
  (rows as any).feedSource="MT5 Broker Feed";(rows as any).feedTimestamp=String(p.received_at_utc);(rows as any).feedCached=true;(rows as any).feedStale=false;
  return rows;
}
export async function oandaFeedTest(env:FeedEnv,symbol:string){
  const [quote,candles]=await Promise.all([fetchOandaQuote(env,symbol),fetchOandaCandles(env,symbol,"15min",30)]);
  if(candles.length<20)throw new Error("OANDA returned fewer than 20 valid M15 candles.");
  return {status:"connected",provider:"OANDA v20",symbol,quote,candles_count:candles.length,latest_candle:candles.at(-1)?.datetime,environment:String(env.OANDA_ENV||"practice").toLowerCase(),tested_at_utc:new Date().toISOString()};
}
export async function mt5BridgeStatus(env:FeedEnv){
  if(!env.EQUITY_STATE)return Response.json({configured:!!env.MT5_BRIDGE_SECRET,connected:false,status:"storage_unavailable"});
  const prefix="mt5_bridge_",page=await env.EQUITY_STATE.list?.({prefix,limit:100});
  const keys=page?.keys||[],quotes=keys.filter(k=>k.name.startsWith("mt5_bridge_quote_"));
  const live:any[]=[];
  for(const k of quotes){const raw=await env.EQUITY_STATE.get(k.name);if(!raw)continue;try{const q=JSON.parse(raw),age=(Date.now()-Date.parse(q.timestamp))/1000;if(age>=0&&age<=60)live.push({symbol:k.name.slice("mt5_bridge_quote_".length),age_seconds:Number(age.toFixed(1))});}catch{}}
  return Response.json({configured:!!env.MT5_BRIDGE_SECRET,connected:live.length>0,status:live.length?"connected":"waiting_for_terminal",live_symbols:live,checked_at_utc:new Date().toISOString(),note:"Read-only market-data bridge. It cannot place trades."});
}
