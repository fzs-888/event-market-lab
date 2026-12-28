'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {MS,horizonDefs,analyze,strategySignal}=require('./strategy.cjs');
const {sendFeishu,signalText}=require('./feishu.cjs');
const MIN=60000, SYMBOLS=['BTCUSDT','ETHUSDT'], DURATION={'10m':10*MIN,'30m':30*MIN,'1h':60*MIN,'1d':1440*MIN};
const BASE='https://fapi.binance.com/fapi/v1/';
const out=process.argv[2]||'notification-data';
const file=path.join(out,'notification-status.json');
let halt=false;
function err(status,text){const e=Error(text);e.status=status;return e}
async function get(route,params){
 if(halt)throw err(451,'本次检查已停止');
 const url=BASE+route+'?'+new URLSearchParams(params);
 let r;try{r=await fetch(url,{signal:AbortSignal.timeout(7000),redirect:'error',headers:{accept:'application/json'}})}
 catch{throw err(0,'官方实时指数连接超时或不可用')}
 if(!r.ok){if([401,403,418,429,451].includes(r.status))halt=true;throw err(r.status,'官方实时指数 HTTP '+r.status)}
 try{return await r.json()}catch{throw err(0,'官方实时指数响应格式无效')}
}
function quoteFresh(q,s,t=Date.now()){
 const p=Number(q?.indexPrice), stamp=Number(q?.time);
 return q?.symbol===s&&Number.isFinite(p)&&p>0&&Number.isFinite(stamp)&&stamp<=t+5000&&t-stamp<=20000;
}
async function getBars(s,iv){
 const raw=await get('indexPriceKlines',{pair:s,interval:iv,limit:'180'});
 if(!Array.isArray(raw))throw err(0,'指数K线格式无效');
 const rows=raw.map(r=>[Number(r[0]),Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4]),0,Number(r[6])]);
 const now=Date.now(),width=MS[iv];
 const closed=rows.filter(r=>r[6]<now);
 if(closed.length<60||closed.at(-1)?.[6]!==Math.floor(now/width)*width-1||closed.some((r,i)=>!r.every(Number.isFinite)||r[4]<=0||r[6]!==r[0]+width-1||(i&&r[0]!==closed[i-1][0]+width)))throw err(0,'指数K线未及时更新或有缺口');
 return analyze({rows,asOf:now,source:'api'});
}
function candidate(s,h,a,c,q,now){
 if(!a||!c||!quoteFresh(q,s,now))return null;
 const b=a.lastTime+1,entryAt=b+MIN;
 if(b>now||now+11000>=entryAt||b%MS[h.main]||c.lastTime+1!==Math.floor(now/MS[h.context])*MS[h.context]||now-a.asOf<0||now-c.asOf<0||now-a.asOf>20000||now-c.asOf>20000)return null;
 const sig=strategySignal(a,c);
 if(!sig.direction)return null;
 return {id:[s,h.key,entryAt].join('|'),symbol:s,horizon:h.key,direction:sig.direction>0?'up':'down',price:Number(q.indexPrice),entryAt,expiresAt:entryAt+DURATION[h.key],samples:0};
}
function readState(){
 if(!fs.existsSync(file))return {version:1,sent:{},lastCheck:null,lastSuccess:null,lastMessage:null,retryAt:0,errors:{}};
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function save(state){fs.mkdirSync(out,{recursive:true});fs.writeFileSync(file,JSON.stringify(state))}
async function main(){
 const state=readState(),start=Date.now();
 if(state.retryAt>start){console.log('Realtime source temporarily paused; next permitted check',new Date(state.retryAt).toISOString());return}
 state.lastCheck=start;state.errors={};state.retryAt=0;state.sent=Object.fromEntries(Object.entries(state.sent||{}).filter(([,t])=>t>start-2*1440*MIN));
 if(!process.env.FEISHU_WEBHOOK){state.errors.config='飞书密钥未配置';save(state);return}
 let sent=0,checked=0;
 for(const s of SYMBOLS){
  if(halt)break;
  try{
   let quote=await get('premiumIndex',{symbol:s});
   if(!quoteFresh(quote,s))throw err(0,'实时指数报价不新鲜');
   // Evaluate only horizon boundaries that can still be notified before the fixed entry minute.
   const b=Math.floor(Date.now()/MIN)*MIN, due=horizonDefs.filter(h=>b%MS[h.main]===0);
   const ivs=[...new Set(due.flatMap(h=>[h.main,h.context]))];
   const pairs=await Promise.allSettled(ivs.map(async iv=>[iv,await getBars(s,iv)]));
   const a=Object.fromEntries(pairs.filter(x=>x.status==='fulfilled').map(x=>x.value));
   const failure=pairs.find(x=>x.status==='rejected');
   if(failure)throw failure.reason;
   if(!quoteFresh(quote,s))quote=await get('premiumIndex',{symbol:s});
   if(!quoteFresh(quote,s))throw err(0,'实时指数报价不新鲜');
   state.lastSuccess=Date.now();
   for(const h of due){
    checked++;
    const x=candidate(s,h,a[h.main],a[h.context],quote,Date.now());
    if(!x||state.sent[x.id]||Date.now()+11000>=x.entryAt)continue;
    try{
     await sendFeishu(signalText(x));
     state.sent[x.id]=Date.now();state.lastMessage={symbol:s,horizon:h.key,direction:x.direction,entryAt:x.entryAt,sentAt:Date.now()};sent++;
     save(state);
    }catch(e){state.errors.feishu=String(e.message).slice(0,120);break}
   }
  }catch(e){
   state.errors[s]=String(e.message).slice(0,150);
   if([401,403,451].includes(e.status))state.retryAt=Date.now()+12*60*MIN;
   else if([418,429].includes(e.status))state.retryAt=Date.now()+30*MIN;
  }
 }
 state.mode=state.retryAt?'paused-on-source-error':Object.keys(state.errors).length?'degraded':'running';
 save(state);
 console.log(JSON.stringify({checked,sent,errors:state.errors,retryAt:state.retryAt}));
}
if(require.main===module)main().catch(e=>{console.error(String(e.message).slice(0,150));process.exitCode=1});
module.exports={quoteFresh,candidate};
