// Public, read-only Binance market data gateway for Event Market Lab.
const SYMBOLS = new Set(["BTCUSDT","ETHUSDT"]);
const INTERVALS = ["1m","5m","15m","30m","1h","4h","1d"];
const FAPI = "https://fapi.binance.com/fapi/v1";
const DAPI = "https://dapi.binance.com/dapi/v1";
const SPOT = "https://data-api.binance.vision/api/v3";
const ALLOWED_ORIGIN = "https://fzs-888.github.io";
const cache = new Map(), inflight = new Map();
let cooldown = 0;
class MarketError extends Error {
 constructor(status,message){super(message);this.status=status}
}
const networkError = e => !e?.status || [502,503,504].includes(e.status);
async function upstream(url) {
 if(Date.now()<cooldown)throw new MarketError(429,"Upstream rate limit; retry later.");
 const ctrl=new AbortController(), timeout=setTimeout(()=>ctrl.abort(),6500);
 try {
  const r=await fetch(url,{signal:ctrl.signal,headers:{accept:"application/json"}});
  if(!r.ok){
   if(r.status===429||r.status===418) cooldown=Date.now()+(r.status===418?300000:60000);
   throw new MarketError(r.status,"Binance upstream HTTP "+r.status);
  }
  return await r.json();
 } catch(e){
  if(e?.status)throw e;
  throw new MarketError(e?.name==="AbortError"?504:502,"Binance market data connection failed");
 } finally {clearTimeout(timeout)}
}
async function indexCandles(params) {
 const query=new URLSearchParams(params).toString();
 let data;
 try{data=await upstream(FAPI+"/indexPriceKlines?"+query)}
 catch(e){
  // Same USDⓈ-M pair in the official merged index-candle endpoint, never a spot/COIN-M substitute.
  // Explicit upstream denials and rate limits are never retried via the backup.
  if(!networkError(e))throw e;
  data=await upstream(DAPI+"/indexPriceKlines?"+query)
 }
 if(!Array.isArray(data)||!data.length||!data.every(r=>Array.isArray(r)&&r.length>=7&&[0,1,2,3,4,6].every(i=>Number.isFinite(Number(r[i])))))throw new MarketError(502,"Invalid index candles");
 return data;
}
async function cached(key,ttl,loader){
 const hit=cache.get(key);if(hit&&hit.until>Date.now())return hit.value;
 if(inflight.has(key))return inflight.get(key);
 const task=Promise.resolve().then(loader).then(value=>{if(cache.size>=200)cache.clear();cache.set(key,{value,until:Date.now()+ttl});return value}).finally(()=>inflight.delete(key));
 inflight.set(key,task);return task;
}
export default async function handler(req,res){
 const origin=req.headers.origin;
 if(origin===ALLOWED_ORIGIN)res.setHeader("Access-Control-Allow-Origin",ALLOWED_ORIGIN);
 res.setHeader("Vary","Origin");
 res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");
 res.setHeader("Content-Type","application/json; charset=utf-8");
 res.setHeader("Cache-Control","no-store");
 if(req.method==="OPTIONS"){return res.status(204).end()}
 if(req.method!=="GET")return res.status(405).json({error:"GET only"});
 if(origin&&origin!==ALLOWED_ORIGIN&&!origin.endsWith(".vercel.app"))return res.status(403).json({error:"Origin not allowed"});
 try{
  const {route,symbol,pair,interval,startTime,endTime,limit}=req.query;
  const s=symbol??pair;
  if(route==="health"){return res.status(200).json({service:"event-market-lab",version:1,readOnly:true})}
  if(typeof s!=="string"||!SYMBOLS.has(s))throw new MarketError(400,"Unsupported symbol");
  let result,ttl;
  if(route==="index-price"){
   ttl=2000;result=await cached(route+":"+s,ttl,async()=>{
    const data=await upstream(FAPI+"/premiumIndex?symbol="+s);
    if(data?.symbol!==s||!(Number(data.indexPrice)>0)||!(Number(data.time)>0))throw new MarketError(502,"Invalid index quote");
    return data;
   })
  }else if(route==="spot-price"){
   ttl=3000;result=await cached(route+":"+s,ttl,()=>upstream(SPOT+"/ticker/price?symbol="+s))
  }else if(route==="index-batch"){
   ttl=10000;result=await cached(route+":"+s,ttl,async()=>{
    const all=await Promise.allSettled(INTERVALS.map(iv=>indexCandles({pair:s,interval:iv,limit:"180"})));
    const series={},errors={};all.forEach((r,i)=>{if(r.status==="fulfilled")series[INTERVALS[i]]=r.value;else errors[INTERVALS[i]]={status:r.reason?.status||502,error:String(r.reason?.message||"Failed")}})
    if(!Object.keys(series).length){const e=all.find(r=>r.status==="rejected")?.reason;throw e||new MarketError(502,"No Binance candles")}
    return {series,errors};
   })
  }else if(route==="index-klines"){
   if(!INTERVALS.includes(interval))throw new MarketError(400,"Unsupported interval");
   const historical=startTime!==undefined||endTime!==undefined;
   if(historical){
    const t=Number(startTime),u=Number(endTime);
    if(interval!=="1m"||Number(limit)!==1||!Number.isSafeInteger(t)||t%60000!==0||u!==t+59999||t< Date.now()-366*86400000||t>Date.now()+60000)throw new MarketError(400,"Unsupported historical request");
    ttl=60000;result=await cached(route+":"+s+":"+t,ttl,()=>indexCandles({pair:s,interval:"1m",limit:"1",startTime:String(t),endTime:String(u)}));
   }else{
    if(Number(limit)!==180)throw new MarketError(400,"Unsupported limit");
    ttl=10000;result=await cached(route+":"+s+":"+interval,ttl,()=>indexCandles({pair:s,interval,limit:"180"}))
   }
  }else throw new MarketError(400,"Unsupported route");
  // Never promise freshness from CDN; preserve exchange timestamps in payload.
  res.setHeader("Vercel-CDN-Cache-Control","public, s-maxage="+Math.floor(ttl/1000));
  return res.status(200).json(result);
 }catch(e){
  const status=Number(e?.status)||502;
  return res.status(status>=400&&status<=599?status:502).json({error:String(e.message||"Market data unavailable").slice(0,180)});
 }
}
