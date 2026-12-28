// Cloudflare Worker: public read-only USD-M index market-data gateway.
const SYMBOLS=new Set(["BTCUSDT","ETHUSDT"]);
const INTERVALS=["1m","5m","15m","30m","1h","4h","1d"];
const FAPI="https://fapi.binance.com/fapi/v1", DAPI="https://dapi.binance.com/dapi/v1", SPOT="https://data-api.binance.vision/api/v3";
const ORIGIN="https://fzs-888.github.io";
let cooldown=0;
const inflight=new Map();
class MarketError extends Error{constructor(status,message){super(message);this.status=status}}
const transient=e=>!e?.status||[502,503,504].includes(e.status);
async function upstream(url){
 if(Date.now()<cooldown)throw new MarketError(429,"Upstream rate limit; retry later.");
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),6500);
 try{
  const res=await fetch(url,{signal:ctrl.signal,redirect:"error",headers:{accept:"application/json"}});
  if(!res.ok){if(res.status===429||res.status===418)cooldown=Date.now()+(res.status===418?300000:60000);throw new MarketError(res.status,"Binance upstream HTTP "+res.status)}
  return await res.json();
 }catch(e){if(e?.status)throw e;throw new MarketError(e?.name==="AbortError"?504:502,"Binance market data connection failed")}
 finally{clearTimeout(timer)}
}
async function indexCandles(params){
 const query=new URLSearchParams(params).toString();let data;
 try{data=await upstream(FAPI+"/indexPriceKlines?"+query)}
 catch(e){if(!transient(e))throw e;data=await upstream(DAPI+"/indexPriceKlines?"+query)}
 if(!Array.isArray(data)||!data.length||!data.every(r=>Array.isArray(r)&&r.length>=7&&[0,1,2,3,4,6].every(i=>Number.isFinite(Number(r[i])))))throw new MarketError(502,"Invalid index candles");
 return data;
}
function response(body,status=200){return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json; charset=utf-8","Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Methods":"GET, OPTIONS","Vary":"Origin","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}})}
async function cached(url,key,ttl,loader,ctx){
 const cacheUrl=new URL("/__cached_market_data",url.origin);cacheUrl.searchParams.set("k",key);
 const cacheKey=new Request(cacheUrl.toString(),{method:"GET"});
 const cache=Reflect.get(globalThis, 'caches')?.default;
 if(cache){try{const hit=await cache.match(cacheKey);if(hit)return await hit.json()}catch{}}
 const inflightKey=url.origin+"|"+key;if(inflight.has(inflightKey))return inflight.get(inflightKey);
 const job=Promise.resolve().then(loader).then(value=>{
  if(cache){const obj=new Response(JSON.stringify(value),{headers:{"Content-Type":"application/json","Cache-Control":"public, max-age="+ttl}});ctx.waitUntil(cache.put(cacheKey,obj).catch(()=>{}))}
  return value;
 }).finally(()=>inflight.delete(inflightKey));
 inflight.set(inflightKey,job);return job;
}
export default {async fetch(request,env,ctx){
 const url=new URL(request.url);
 if(request.method==="OPTIONS")return new Response(null,{status:204,headers:{"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Methods":"GET, OPTIONS","Access-Control-Max-Age":"86400","Vary":"Origin"}});
 if(request.method!=="GET")return response({error:"GET only"},405);
 const origin=request.headers.get("Origin");if(origin&&origin!==ORIGIN)return response({error:"Origin not allowed"},403);
 if(url.pathname!=="/api/market"&&url.pathname!=="/")return response({error:"Not found"},404);
 const p=url.searchParams;const route=p.get("route"),s=p.get("symbol")??p.get("pair"),interval=p.get("interval"),startTime=p.get("startTime"),endTime=p.get("endTime"),limit=p.get("limit");
 if(!route||route==="health")return response({service:"event-market-lab",version:2,readOnly:true});
 try{
  if(!SYMBOLS.has(s))throw new MarketError(400,"Unsupported symbol");
  let result;
  if(route==="index-price"){
   result=await cached(url,route+":"+s,2,async()=>{
    const q=await upstream(FAPI+"/premiumIndex?symbol="+s);
    if(q?.symbol!==s||!(Number(q.indexPrice)>0)||!Number.isFinite(Number(q.time)))throw new MarketError(502,"Invalid index quote");
    return q;
   },ctx);
  }else if(route==="spot-price"){
   result=await cached(url,route+":"+s,3,()=>upstream(SPOT+"/ticker/price?symbol="+s),ctx);
  }else if(route==="index-batch"){
   result=await cached(url,route+":"+s,10,async()=>{
    const all=await Promise.allSettled(INTERVALS.map(iv=>indexCandles({pair:s,interval:iv,limit:"180"})));
    const series={},errors={};all.forEach((r,i)=>{if(r.status==="fulfilled")series[INTERVALS[i]]=r.value;else errors[INTERVALS[i]]={status:r.reason?.status||502,error:String(r.reason?.message||"Failed")}})
    if(!Object.keys(series).length){const e=all.find(r=>r.status==="rejected")?.reason;throw e||new MarketError(502,"No Binance candles")}
    return {series,errors};
   },ctx);
  }else if(route==="index-klines"){
   if(!INTERVALS.includes(interval))throw new MarketError(400,"Unsupported interval");
   const historical=startTime!==null||endTime!==null;
   if(historical){
    const t=Number(startTime),u=Number(endTime);
    if(interval!=="1m"||Number(limit)!==1||!Number.isSafeInteger(t)||t%60000!==0||u!==t+59999||t<Date.now()-366*86400000||t>Date.now()+60000)throw new MarketError(400,"Unsupported historical request");
    result=await cached(url,route+":"+s+":"+t,60,()=>indexCandles({pair:s,interval:"1m",limit:"1",startTime:String(t),endTime:String(u)}),ctx);
   }else{
    if(Number(limit)!==180)throw new MarketError(400,"Unsupported limit");
    result=await cached(url,route+":"+s+":"+interval,10,()=>indexCandles({pair:s,interval,limit:"180"}),ctx);
   }
  }else throw new MarketError(400,"Unsupported route");
  return response(result);
 }catch(e){const status=Number(e?.status)||502;return response({error:String(e.message||"Market data unavailable").slice(0,180)},status>=400&&status<=599?status:502)}
}};
