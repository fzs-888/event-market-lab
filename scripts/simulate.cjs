'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {MS,horizonDefs,analyze,strategySignal}=require('./strategy.cjs');
const MIN=60000, DAY=86400000, START=1798455480000, SYMBOLS=['BTCUSDT','ETHUSDT'];
const DURATION={'10m':10*MIN,'30m':30*MIN,'1h':60*MIN,'1d':DAY};
const VERSION='v2-walk-forward-1';
const floor=(n,s)=>Math.floor(n/s)*s;
const dayName=t=>new Date(t).toISOString().slice(0,10);
const output=process.argv[2]||'simulation-data',cacheDir=process.env.MARKET_CACHE||'.market-cache';
const statePath=path.join(output,'ledger.json'), summaryPath=path.join(output,'simulation.json');
const positive=x=>Number.isFinite(x)&&x>0;
const rowFrom=r=>{
 const a=Number(r[0]), z=Number(r[6]), t=a>1e14?Math.floor(a/1000):a, close=z>1e14?Math.floor(z/1000):z;
 const o=Number(r[1]),h=Number(r[2]),l=Number(r[3]),c=Number(r[4]);
 if(!Number.isInteger(t)||t%MIN||close!==t+MIN-1||![o,h,l,c].every(positive)||h<Math.max(o,c)||l>Math.min(o,c))return null;
 return [t,o,h,l,c,0,close];
};
function continuous(rows,start,end){
 if(rows.length!==(end-start)/MIN)return false;
 return rows.every((r,i)=>r&&r[0]===start+i*MIN);
}
function parseArchive(csv,t){
 const rows=csv.trim().split(/\r?\n/).map(line=>rowFrom(line.split(','))).filter(Boolean);
 if(!continuous(rows,t,t+DAY))throw Error('官方日归档一分钟数据不完整');
 return rows;
}
async function request(url,timeout=15000){
 const r=await fetch(url,{signal:AbortSignal.timeout(timeout),headers:{'accept':'*/*'}});
 if(!r.ok){const e=Error('HTTP '+r.status); e.status=r.status; throw e}
 return r;
}
async function archive(s,t){
 const name=s+'-1m-'+dayName(t), file=path.join(cacheDir,name+'.csv');
 try {if(fs.existsSync(file))return parseArchive(fs.readFileSync(file,'utf8'),t)}catch{fs.rmSync(file,{force:true})}
 const url='https://data.binance.vision/data/futures/um/daily/indexPriceKlines/'+s+'/1m/'+name+'.zip';
 const res=await request(url),buf=Buffer.from(await res.arrayBuffer());
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'index-'));
 try{
  const zip=path.join(d,'daily.zip');fs.writeFileSync(zip,buf);
  const csv=execFileSync('unzip',['-p',zip],{encoding:'utf8',maxBuffer:8*1024*1024});
  const rows=parseArchive(csv,t);
  fs.mkdirSync(cacheDir,{recursive:true});fs.writeFileSync(file,csv);return rows;
 }finally{fs.rmSync(d,{recursive:true,force:true})}
}
let restBlocked=false;
async function rest(s,t,end){
 if(restBlocked)throw Error('实时指数 REST 受限或限流；等待官方日归档');
 const query=new URLSearchParams({pair:s,interval:'1m',startTime:String(t),endTime:String(end-1),limit:'1500'});
 try{
  const r=await request('https://fapi.binance.com/fapi/v1/indexPriceKlines?'+query);
  const json=await r.json();
  if(!Array.isArray(json))throw Error('无效指数数据');
  const rows=json.map(rowFrom).filter(Boolean).filter(x=>x[0]>=t&&x[0]<end);
  if(!continuous(rows,t,end))throw Error('REST 一分钟数据尚不完整');
  return rows;
 }catch(e){
  if([401,403,418,429,451].includes(e.status))restBlocked=true;
  throw e;
 }
}
// Prefer official published daily index archive; use REST only where no archive exists.
// A blocked or missing segment is not silently skipped, substituted with spot, or scored.
async function loadMinutes(s,first,end,now){
 const starts=[];for(let t=first;t<end;t+=DAY)starts.push(t);
 const archived=new Map(),archiveErrors=new Map();let next=0;
 await Promise.all(Array.from({length:6},async()=>{
  while(next<starts.length){
   const t=starts[next++];
   if(t+DAY>now)continue;
   try{archived.set(t,await archive(s,t))}catch(e){archiveErrors.set(t,String(e.message).slice(0,100));}
  }
 }));
 let rows=[],error=null;
 for(const t of starts){
  const until=Math.min(t+DAY,end);
  let got=archived.get(t);
  if(!got){
   try{got=await rest(s,t,until)}
   catch(e){const a=t+DAY>now?'当日尚未归档':'官方日归档 '+(archiveErrors.get(t)||'未取得');error=dayName(t)+' '+a+'；REST '+String(e.message).slice(0,100);break}
  }
  got=got.filter(x=>x[0]<until);
  if(!continuous(got,t,until)){error=dayName(t)+' 指数缺失；暂停在缺口前';break}
  rows.push(...got);
 }
 return {rows,through:first+rows.length*MIN,error};
}
// Aggregate exact contiguous official 1m index candles into higher time frames.
// Never include any candle whose close time is at or after the evaluated boundary.
function aggregate(rows,iv){
 const width=MS[iv], count=width/MIN,out=[];
 for(let i=0;i<rows.length;){
  const t=rows[i][0];
  if(t%width){i++;continue}
  if(i+count>rows.length)break;
  let h=-Infinity,l=Infinity,ok=true;
  for(let k=0;k<count;k++){const r=rows[i+k];if(r[0]!==t+k*MIN){ok=false;break}h=Math.max(h,r[2]);l=Math.min(l,r[3])}
  if(ok)out.push([t,rows[i][1],h,l,rows[i+count-1][4],0,t+width-1]);
  i+=ok?count:1;
 }
 return out;
}
function makeReader(rows){
 const ivs=[...new Set(horizonDefs.flatMap(h=>[h.main,h.context]))];
 const groups=Object.fromEntries(ivs.map(iv=>[iv,aggregate(rows,iv)])), memo={};
 return (iv,b)=>{
  const a=groups[iv],width=MS[iv],last=floor(b,width)-width;
  if(!a.length)return null;
  const i=(last-a[0][0])/width;
  if(!Number.isInteger(i)||i<179||i>=a.length||a[i][0]!==last)return null;
  if(memo[iv]?.last===last)return memo[iv].value;
  const window=a.slice(i-179,i+1);
  if(window.some((r,j)=>r[0]!==last-(179-j)*width))return null;
  const value=analyze({rows:window,asOf:b,source:'archive'});
  memo[iv]={last,value};return value;
 };
}
function runSymbol(state,s,rows,through,now){
 const found=new Map(rows.map(r=>[r[0],r[1]]));
 const read=makeReader(rows),initial=state.next[s],ids=new Set(state.records.map(r=>r.id));
 let scanned=0,added=0,missing=false;
 for(let b=initial;b<=through;b+=MIN){
  // Only advance the cursor when all required windows are valid; retry gaps, don't skip them.
  const due=horizonDefs.filter(h=>b%MS[h.main]===0);
  const pairs=due.map(h=>[h,read(h.main,b),read(h.context,b)]);
  if(pairs.some(([,a,c])=>!a||!c)){missing=true;break}
  for(const [h,a,c] of pairs){
   const signal=strategySignal(a,c);
   scanned++;
   if(!signal.direction)continue;
   const entry=b+MIN,id=[s,h.key,entry].join('|');
   if(ids.has(id))continue;
   ids.add(id);added++;
   state.records.push({id,symbol:s,horizon:h.key,direction:signal.direction>0?'up':'down',
    signal_at:b,recorded_at:now,signal_price:a.p,entry_at:entry,expires_at:entry+DURATION[h.key],
    actual_entry_price:null,entry_price:null,settlement_price:null,status:'pending',version:3,mode:'walk-forward'});
  }
  state.next[s]=b+MIN;
 }
 for(const r of state.records){
  if(r.symbol!==s||r.status!=='pending')continue;
  if(r.actual_entry_price===null && found.has(r.entry_at)){
   r.actual_entry_price=found.get(r.entry_at);r.entry_price=r.actual_entry_price;
  }
  if(r.actual_entry_price===null||!found.has(r.expires_at))continue;
  const p=found.get(r.expires_at);
  r.settlement_price=p;r.status=p===r.actual_entry_price?'draw':((p>r.actual_entry_price)===(r.direction==='up')?'win':'loss');r.settled_at=now;
 }
 return {scanned,added,missing};
}
function summarize(state){
 const zero=()=>({win:0,loss:0,draw:0,pending:0});
 const buckets={},recent=[];
 for(const r of state.records){
  const k=[r.symbol,r.horizon,r.direction].join('|');
  const x=buckets[k]??={symbol:r.symbol,horizon:r.horizon,direction:r.direction,...zero(),late:0,records:[]};
  x[r.status]++;if(r.status==='pending'&&r.expires_at<=state.checkedAt)x.late++;
  x.records.push(r);
 }
 for(const x of Object.values(buckets)){
  x.records.sort((a,b)=>b.entry_at-a.entry_at);
  recent.push(...x.records.slice(0,100));delete x.records;
 }
 return {schema:1,strategy:VERSION,startedAt:state.startedAt,checkedAt:state.checkedAt,
  through:Object.fromEntries(SYMBOLS.map(s=>[s,state.next[s]-MIN])),
  evaluated:state.evaluated,errors:state.errors,buckets:Object.values(buckets),
  records:recent.sort((a,b)=>b.entry_at-a.entry_at)};
}
function freshState(){return {strategy:VERSION,startedAt:START,next:Object.fromEntries(SYMBOLS.map(s=>[s,START])),evaluated:{BTCUSDT:0,ETHUSDT:0},errors:{},records:[]}}
function readState(){
 if(!fs.existsSync(statePath))return freshState();
 const state=JSON.parse(fs.readFileSync(statePath,'utf8'));
 if(state.strategy!==VERSION||!Array.isArray(state.records))throw Error('策略版本不符，拒绝混合旧记录');
 return state;
}
async function main(){
 const now=Date.now(),state=readState();state.checkedAt=now;
 for(const s of SYMBOLS){
  try{
   const first=floor(state.next[s]-31*DAY,DAY);
   const end=Math.min(floor(now,MIN),state.next[s]+3*DAY);
   if(end<first)throw Error('系统时间异常');
   const data=await loadMinutes(s,first,end,now);
   if(data.through<state.next[s]-MIN){state.errors[s]=data.error||'缺少预热数据';console.log(s,JSON.stringify({status:'waiting_for_data',through:new Date(data.through-MIN).toISOString(),cursor:new Date(state.next[s]).toISOString(),error:state.errors[s]}));continue}
   const run=runSymbol(state,s,data.rows,data.through,now);
   state.evaluated[s]+=run.scanned;
   state.errors[s]=run.missing?('缺少完整预热K线，保留原进度'+(data.error?'；'+data.error:'')):data.error;
   console.log(s,JSON.stringify({through:new Date(state.next[s]-MIN).toISOString(),scanned:run.scanned,added:run.added,error:state.errors[s]}));
  }catch(e){state.errors[s]=String(e.message).slice(0,180);console.error(s,state.errors[s])}
 }
 fs.mkdirSync(output,{recursive:true});
 fs.writeFileSync(statePath,JSON.stringify(state));fs.writeFileSync(summaryPath,JSON.stringify(summarize(state)));
 console.log('records',state.records.length);
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
module.exports={MIN,DAY,START,rowFrom,parseArchive,continuous,aggregate,makeReader,runSymbol,summarize,freshState};
