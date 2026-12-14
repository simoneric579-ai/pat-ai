export interface Mt5BridgeEnv { MT5_BRIDGE_URL?:string; MT5_BRIDGE_SECRET?:string; }
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export async function mt5BridgeMarket(request:Request,env:Mt5BridgeEnv){
 if(!env.MT5_BRIDGE_URL||!env.MT5_BRIDGE_SECRET)return json({provider:"MT5 bridge",configured:false,connected:false,error:"MT5_BRIDGE_URL and MT5_BRIDGE_SECRET are not configured."},503);
 const incoming=new URL(request.url),suffix=incoming.pathname.endsWith("/status")?"/health":incoming.pathname.endsWith("/candles")?"/market-candles":"/market-data";
 const target=new URL(env.MT5_BRIDGE_URL.replace(/\\/+$/ ,"")+suffix);if(target.protocol!=="https:")return json({provider:"MT5 bridge",connected:false,error:"MT5_BRIDGE_URL must use HTTPS."},400);for(const [k,v] of incoming.searchParams)target.searchParams.set(k,v);
 try{const upstream=await fetch(target.toString(),{headers:{Accept:"application/json","X-Bridge-Secret":env.MT5_BRIDGE_SECRET},signal:AbortSignal.timeout(10000)});const body:any=await upstream.json().catch(()=>({error:"Invalid response from MT5 bridge."}));if(!upstream.ok)return json({provider:"MT5 bridge",connected:false,error:body.error||"MT5 bridge request failed (HTTP "+upstream.status+")."},502);return json({...body,provider:"MT5 terminal bridge",source:"MT5 broker terminal",read_only:true});}catch(e){return json({provider:"MT5 bridge",connected:false,error:e instanceof Error?e.message:"MT5 bridge unavailable"},502);}
}
