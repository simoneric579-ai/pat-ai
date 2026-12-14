export interface OandaEnv { OANDA_API_TOKEN?: string; OANDA_ACCOUNT_ID?: string; OANDA_ENVIRONMENT?: string; }
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const instruments:Record<string,string>={XAUUSD:"XAU_USD",XAGUSD:"XAG_USD",EURUSD:"EUR_USD",GBPUSD:"GBP_USD",USDJPY:"USD_JPY",USDCHF:"USD_CHF",USDCAD:"USD_CAD",AUDUSD:"AUD_USD",NZDUSD:"NZD_USD",EURGBP:"EUR_GBP",EURJPY:"EUR_JPY",GBPJPY:"GBP_JPY"};
const granularities:Record<string,string>={M1:"M1",M5:"M5",M15:"M15",M30:"M30",H1:"H1",H4:"H4",D1:"D"};
function base(env:OandaEnv){return env.OANDA_ENVIRONMENT?.toLowerCase()==="live"?"https://api-fxtrade.oanda.com":"https://api-fxpractice.oanda.com";}
function credentials(env:OandaEnv){return !!(env.OANDA_API_TOKEN&&env.OANDA_ACCOUNT_ID);}
async function callOanda(env:OandaEnv,path:string){const response=await fetch(base(env)+path,{headers:{Authorization:"Bearer "+env.OANDA_API_TOKEN,Accept:"application/json"}});const data:any=await response.json().catch(()=>({}));if(!response.ok)throw new Error("OANDA request failed (HTTP "+response.status+", "+String(data.errorMessage||data.errorCode||"provider error")+").");return data;}
export async function oandaMarket(request:Request,env:OandaEnv){
 if(!credentials(env))return json({provider:"OANDA",configured:false,connected:false,error:"Configure OANDA_API_TOKEN and OANDA_ACCOUNT_ID as Cloudflare Worker secrets/variables."},503);
 const url=new URL(request.url),path=url.pathname,symbol=(url.searchParams.get("symbol")||"XAUUSD").toUpperCase(),instrument=instruments[symbol];
 if(path.endsWith("/status")){
  try{const data=await callOanda(env,"/v3/accounts/"+encodeURIComponent(env.OANDA_ACCOUNT_ID!));return json({provider:"OANDA v20",configured:true,connected:!!data.account,environment:env.OANDA_ENVIRONMENT?.toLowerCase()==="live"?"live":"practice",account_alias:data.account?.alias||null,checked_at:new Date().toISOString(),read_only:true});}
  catch(e){return json({provider:"OANDA v20",configured:true,connected:false,error:e instanceof Error?e.message:"Connection failed"},502);}
 }
 if(!instrument)return json({error:"Unsupported OANDA instrument. Supported examples: XAUUSD, EURUSD, GBPUSD, USDJPY."},400);
 try{
  if(path.endsWith("/quote")){
   const data=await callOanda(env,"/v3/accounts/"+encodeURIComponent(env.OANDA_ACCOUNT_ID!)+"/pricing?instruments="+encodeURIComponent(instrument));
   const p=data.prices?.[0],bid=Number(p?.bids?.[0]?.price),ask=Number(p?.asks?.[0]?.price),time=String(p?.time||"");
   if(!p||!Number.isFinite(bid)||!Number.isFinite(ask)||bid<=0||ask<bid||!time)return json({symbol,provider:"OANDA",error:"OANDA returned no valid bid/ask price."},502);
   const age=Math.max(0,(Date.now()-Date.parse(time))/1000);
   return json({symbol,instrument,bid,ask,price:(bid+ask)/2,spread:ask-bid,timestamp:time,quote_age_seconds:Number.isFinite(age)?age:null,stale:!Number.isFinite(age)||age>120,market_state:p.status||"unknown",source:"OANDA v20",environment:env.OANDA_ENVIRONMENT?.toLowerCase()==="live"?"live":"practice"});
  }
  if(path.endsWith("/candles")){
   const tf=(url.searchParams.get("timeframe")||"M15").toUpperCase(),granularity=granularities[tf];if(!granularity)return json({error:"Unsupported timeframe. Use M1, M5, M15, M30, H1, H4 or D1."},400);
   const count=Math.max(20,Math.min(500,Number(url.searchParams.get("count")||200)||200));
   const data=await callOanda(env,"/v3/accounts/"+encodeURIComponent(env.OANDA_ACCOUNT_ID!)+"/instruments/"+encodeURIComponent(instrument)+"/candles?price=M&granularity="+granularity+"&count="+count);
   const values=(data.candles||[]).filter((c:any)=>c.complete&&c.mid).map((c:any)=>({datetime:c.time,open:Number(c.mid.o),high:Number(c.mid.h),low:Number(c.mid.l),close:Number(c.mid.c),volume:Number(c.volume||0),complete:!!c.complete})).filter((c:any)=>[c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high));
   if(values.length<20)return json({symbol,instrument,timeframe:tf,source:"OANDA v20",feed_status:"insufficient_data",values,error:"Fewer than 20 valid completed candles returned."},502);
   return json({symbol,instrument,timeframe:tf,source:"OANDA v20",environment:env.OANDA_ENVIRONMENT?.toLowerCase()==="live"?"live":"practice",feed_status:"live",as_of:values[values.length-1]?.datetime,values});
  }
  return json({error:"Unknown OANDA market endpoint."},404);
 }catch(e){return json({provider:"OANDA",symbol,error:e instanceof Error?e.message:"Provider unavailable",feed_status:"unavailable"},502);}
}
