(() => {
'use strict';
const LEVS=[5,10,20,50,100],MMR=.005,IV=15*60*1000,DAY=24*60*60*1000;
const finite=Number.isFinite, last=a=>a[a.length-1];
function liquidation(entry,leverage,side,mmr=MMR){
 if(!finite(entry)||entry<=0||!finite(leverage)||leverage<=1||!finite(mmr)||mmr<0||mmr>=1/leverage||!['long','short'].includes(side))return null;
 const p=side==='long'?entry*(1-1/leverage)/(1-mmr):entry*(1+1/leverage)/(1+mmr);
 return finite(p)&&p>0?p:null;
}
function parseCandles(rows,now){
 if(!Array.isArray(rows))throw Error('K线格式异常');
 const a=rows.map(r=>({start:Number(r[0]),end:Number(r[6]),h:Number(r[2]),l:Number(r[3]),c:Number(r[4]),q:Number(r[7])})).filter(r=>finite(r.end)&&r.end<now).slice(-96);
 if(a.length!==96||a.some((r,i)=>!Object.values(r).every(finite)||r.l<=0||r.h<r.l||r.c<r.l||r.c>r.h||r.q<0||r.end-r.start!==IV-1||(i&&r.start-a[i-1].start!==IV))||now-last(a).end>IV+90000)throw Error('近24h K线不完整或已过期');
 if(!a.some(r=>r.q>0))throw Error('成交额数据无效');
 return a;
}
function niceStep(mark){
 const target=mark*.0025,p=10**Math.floor(Math.log10(target)),k=target/p;
 return (k<1.5?1:k<3.5?2:k<7.5?5:10)*p;
}
function model(candles,mark,range=.12,oiQty=null){
 if(!finite(mark)||mark<=0||!Array.isArray(candles)||candles.length!==96)return null;
 const step=niceStep(mark),long=new Map(),short=new Map();
 for(const r of candles){
  const anchor=(r.h+r.l+r.c)/3;
  for(const lev of LEVS){
   for(const side of ['long','short']){
    const p=liquidation(anchor,lev,side);
    if(!p||(side==='long'?p>=mark:p<=mark))continue;
    const k=Math.floor(p/step),lo=k*step,hi=(k+1)*step;
    // Separate price bands from the current mark. No crossed band is reported.
    if(side==='long'?hi>mark:lo<mark)continue;
    const m=side==='long'?long:short;
    const row=m.get(k)||{lo,hi,center:(lo+hi)/2,weight:0,levs:new Set()};
    row.weight+=r.q/LEVS.length;row.levs.add(lev);m.set(k,row);
   }
  }
 }
 const inside=r=>r.weight>0&&Math.abs(r.center/mark-1)<=range;
 const all=[...long.values(),...short.values()].filter(inside),max=Math.max(0,...all.map(r=>r.weight));
 const ranges=m=>{const rows=[...m.values()],sum=rows.reduce((s,r)=>s+r.weight,0);return rows.filter(inside).sort((a,b)=>b.weight-a.weight).slice(0,6).map(r=>{const units=finite(oiQty)&&oiQty>0&&sum>0?oiQty*r.weight/sum:null;return {...r,strength:Math.max(1,Math.round(100*r.weight/max)),distance:100*(r.center/mark-1),levs:[...r.levs].sort((a,b)=>a-b),estimatedQty:units,estimatedNotional:units===null?null:units*r.center};}).sort((a,b)=>b.center-a.center);};
 return {step,short:ranges(short),long:ranges(long)};
}
function parseOI(data,symbol,now){
 const qty=Number(data?.openInterest),time=Number(data?.time);
 if(data?.symbol!==symbol||!finite(qty)||qty<=0||!finite(time)||now-time>90000||time>now+5000)throw Error('未平仓量无效或过期');
 return {qty,time};
}
function parseForce(raw,symbol,now){
 try{
  const packet=typeof raw==='string'?JSON.parse(raw):raw,d=packet?.data||packet,o=d?.o;
  if(d?.e!=='forceOrder'||o?.s!==symbol||!['SELL','BUY'].includes(o.S)||!['FILLED','PARTIALLY_FILLED'].includes(o.X))return null;
  if(o.st!=null&&Number(o.st)!==1 || d.st!=null&&Number(d.st)!==1)return null;
  const price=Number(o.ap),qty=Number(o.z),time=Number(o.T),eventTime=Number(d.E);
  if(![price,qty,time,eventTime].every(finite)||price<=0||qty<=0||time<=0||Math.abs(now-eventTime)>120000||time>now+5000)return null;
  const amount=price*qty;if(!finite(amount))return null;
  return {time,eventTime,price,qty,amount,side:o.S==='SELL'?'long':'short',key:[symbol,o.S,time,o.p,o.q,o.z,o.ap].join('|')};
 }catch{return null;}
}
if(typeof module==='object'&&module.exports){module.exports={liquidation,parseCandles,model,parseOI,parseForce,niceStep,LEVS,MMR};return;}
const $=id=>document.getElementById(id);
const root=$('liqPanel');if(!root)return;
const fmt=x=>finite(x)?x.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const clock=x=>finite(x)?new Date(x).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
const pct=x=>finite(x)?(x>=0?'+':'')+x.toFixed(2)+'%':'—';
const compact=x=>!finite(x)?'—':x>=1e8?(x/1e8).toFixed(2)+'亿':x>=1e4?(x/1e4).toFixed(1)+'万':x.toLocaleString('en-US',{maximumFractionDigits:2});
const set=(id,t)=>{$(id).textContent=t;};
const txt=(tag,value,cls)=>{const el=document.createElement(tag);el.textContent=value;if(cls)el.className=cls;return el;};
let active=false,symbol='',mark=null,candles=null,lastFetch=0,dataError='',aborter=null,generation=0,fetching=false,retryAt=0,range=.12,ws=null,wsStatus='等待连接',wsSince=0,lastSeen=0,events=[],keys=new Set(),reconnectTimer=null,reconnectDelay=5000,wsGen=0,oi=null,oiError='',oiFetching=false,oiLastFetch=0,oiRetryAt=0,oiAborter=null;
function freshMark(){return mark&&finite(mark.markPrice)&&mark.markPrice>0&&finite(mark.time)&&Date.now()-mark.time<=60000&&mark.time<=Date.now()+5000;}
function modelReady(){return freshMark()&&candles&&Date.now()-last(candles).end<=IV+90000;}
function oiReady(){return oi&&finite(oi.qty)&&oi.qty>0&&Date.now()-oi.time<=90000&&oi.time<=Date.now()+5000;}
function drawBand(parent,rows,side){
 parent.replaceChildren();
 if(!rows.length){parent.append(txt('div',modelReady()?'当前范围暂无可显示的模型带':'等待标记价及24小时成交数据','liq-empty'));return;}
 for(const r of rows){
  const row=document.createElement('div');row.className='liq-band '+side;
  const label=document.createElement('div');label.className='liq-band-price';
  label.append(txt('strong',fmt(r.center)),txt('small',fmt(r.lo)+' – '+fmt(r.hi)));
  const meter=document.createElement('div');meter.className='liq-meter';const fill=document.createElement('span');fill.style.width=r.strength+'%';meter.append(fill);
  const intensity=document.createElement('div');intensity.className='liq-intensity';intensity.append(txt('strong',String(r.strength)),txt('small',pct(r.distance)));
  const amount=document.createElement('div');amount.className='liq-amount';
  amount.append(txt('strong',finite(r.estimatedNotional)?'≈ '+compact(r.estimatedNotional)+' U':'—'),txt('small',finite(r.estimatedQty)?'≈ '+compact(r.estimatedQty)+' '+symbol.replace('USDT',''):'OI 数据未就绪'));
  if(finite(r.estimatedNotional))amount.title='OI 情景分摊名义额约 '+fmt(r.estimatedNotional)+' USDT；非真实市场待清算金额';
  row.title='假设杠杆 '+r.levs.map(x=>x+'×').join(', ')+' · 仅为模型估算';
  row.append(label,amount,meter,intensity);parent.append(row);
 }
}
function drawTable(){
 const body=$('liqTableBody');body.replaceChildren();
 const m=freshMark()?mark.markPrice:null;
 for(const lev of LEVS){
  const tr=document.createElement('tr'),l=m?liquidation(m,lev,'long'):null,s=m?liquidation(m,lev,'short'):null;
  const a=txt('td',lev+'×'),b=txt('td',fmt(l),'p-down'),c=txt('td',fmt(s),'p-up');
  tr.append(a,b,c);body.append(tr);
 }
}
function drawEvents(){
 const body=$('liqEventBody');body.replaceChildren();
 const rows=events.slice(0,12);
 if(!rows.length){const tr=document.createElement('tr'),td=txt('td',wsStatus==='连接已打开'?'尚未收到已成交强平快照（不等于没有强平）':'等待实时强平快照');td.colSpan=5;tr.append(td);body.append(tr);}
 for(const e of rows){
  const tr=document.createElement('tr');
  tr.append(txt('td',clock(e.time)),txt('td',e.side==='long'?'多头被强平':'空头被强平',e.side==='long'?'p-down':'p-up'),txt('td',fmt(e.price)),txt('td',e.qty.toLocaleString('en-US',{maximumFractionDigits:6})),txt('td',fmt(e.amount)));
  body.append(tr);
 }
 set('liqWSStatus',wsStatus+(wsSince?' · 本次连接 '+clock(wsSince):'')+(lastSeen?' · 最近快照 '+clock(lastSeen):''));
}
function render(){
 if(!active)return;
 const ready=modelReady(),m=freshMark()?mark.markPrice:null;
 set('liqSymbol',symbol.replace('USDT','/USDT'));
 set('liqMark',fmt(m));set('liqMarkTime',m?'标记价 · '+clock(mark.time):'标记价未就绪，清算估算暂停');
 set('liqSourceTime',ready?'24h 已收盘15m合约成交数据 · 截至 '+clock(last(candles).end)+(dataError?' · '+dataError:''):'成交数据未就绪'+(dataError?' · '+dataError:''));
 const hasOI=oiReady();
 set('liqOIStatus',hasOI?'币安实时 OI：'+compact(oi.qty)+' '+symbol.replace('USDT','')+' · '+clock(oi.time)+(oiError?' · '+oiError:''):'实时 OI 未就绪，清算量留空'+(oiError?' · '+oiError:''));
 const result=ready?model(candles,m,range,hasOI?oi.qty:null):null;
 set('liqMapState',result?'每档约 '+fmt(result.step)+' USDT · 仅显示上下各6个高强度模型带':'等待有效市场数据');
 drawBand($('liqShortBands'),result?.short||[],'short');
 drawBand($('liqLongBands'),result?.long||[],'long');
 drawTable();drawEvents();
}
async function fetchCandles(force=false){
 if(!active||fetching||Date.now()<retryAt)return;
 const now=Date.now(),stale=!candles||now-last(candles).end>=IV+5000;
 if(!force&&now-lastFetch<(stale?30000:5*60000))return;
 fetching=true;lastFetch=now;const g=generation,s=symbol;
 const ac=new AbortController();aborter=ac;const timer=setTimeout(()=>ac.abort(),12000);
 try{
  const r=await fetch('https://fapi.binance.com/fapi/v1/klines?symbol='+s+'&interval=15m&limit=100',{signal:ac.signal,cache:'no-store',credentials:'omit'});
  if(!r.ok){const e=Error('HTTP '+r.status);e.status=r.status;throw e;}
  const a=parseCandles(await r.json(),Date.now());if(g!==generation)return;candles=a;dataError='';retryAt=0;
 }catch(e){if(g!==generation)return;dataError=e.message==='Failed to fetch'?'网络连接失败':e.name==='AbortError'?'连接超时':e.message;retryAt=Date.now()+([403,418,429,451].includes(e.status)?5*60000:60000);}
 finally{clearTimeout(timer);if(g===generation){fetching=false;render();}}
}
async function fetchOI(force=false){
 if(!active||oiFetching||Date.now()<oiRetryAt||(!force&&Date.now()-oiLastFetch<30000))return;
 oiFetching=true;oiLastFetch=Date.now();const g=generation,s=symbol,ac=new AbortController();oiAborter=ac;const timer=setTimeout(()=>ac.abort(),12000);
 try{const r=await fetch('https://fapi.binance.com/fapi/v1/openInterest?symbol='+s,{signal:ac.signal,cache:'no-store',credentials:'omit'});
  if(!r.ok){const e=Error('HTTP '+r.status);e.status=r.status;throw e;}
  const item=parseOI(await r.json(),s,Date.now());if(g!==generation)return;oi=item;oiError='';oiRetryAt=0;
 }catch(e){if(g!==generation)return;oi=null;oiError=e.name==='AbortError'?'连接超时':e.message==='Failed to fetch'?'网络连接失败':e.message;oiRetryAt=Date.now()+([403,418,429,451].includes(e.status)?5*60000:30000);}
 finally{clearTimeout(timer);if(g===generation){oiFetching=false;render();}}
}
function closeWS(){
 wsGen++;clearTimeout(reconnectTimer);reconnectTimer=null;
 if(ws){try{ws.close();}catch{}ws=null;}
 wsSince=0;wsStatus='等待连接';
}
function connect(){
 if(!active||ws||reconnectTimer)return;
 const g=++wsGen,s=symbol;wsStatus='正在连接';render();
 let sock;try{sock=new WebSocket('wss://fstream.binance.com/market/ws/'+s.toLowerCase()+'@forceOrder');}catch{schedule();return;}
 ws=sock;let timeout=setTimeout(()=>{if(g===wsGen&&sock.readyState!==1)sock.close();},15000);
 sock.onopen=()=>{if(g!==wsGen)return;clearTimeout(timeout);wsStatus='连接已打开';wsSince=Date.now();reconnectDelay=5000;render();};
 sock.onmessage=e=>{if(g!==wsGen)return;const item=parseForce(e.data,s,Date.now());if(!item||keys.has(item.key))return;keys.add(item.key);events.unshift(item);events=events.slice(0,100);keys=new Set(events.map(x=>x.key));lastSeen=item.eventTime;render();};
 sock.onerror=()=>{if(g!==wsGen)return;wsStatus='连接异常';render();try{sock.close();}catch{}};
 sock.onclose=()=>{clearTimeout(timeout);if(g!==wsGen)return;ws=null;wsSince=0;wsStatus='已断开，稍后重连';render();schedule();};
 function schedule(){if(!active||g!==wsGen||reconnectTimer)return;reconnectTimer=setTimeout(()=>{reconnectTimer=null;connect();},reconnectDelay);reconnectDelay=Math.min(60000,reconnectDelay*2);}
}
function state(e){
 const d=e.detail;if(!d?.active){if(active){active=false;generation++;aborter?.abort();fetching=false;oiAborter?.abort();oiFetching=false;closeWS();}return;}
 const switched=symbol!==d.symbol;
 if(switched){symbol=d.symbol;mark=null;candles=null;lastFetch=0;retryAt=0;dataError='';generation++;aborter?.abort();fetching=false;oiAborter?.abort();oiFetching=false;oi=null;oiError='';oiLastFetch=0;oiRetryAt=0;closeWS();events=[];keys.clear();lastSeen=0;reconnectDelay=5000;}
 active=true;mark=d.mark||null;render();void fetchCandles();void fetchOI();connect();
}
window.addEventListener('marketlab:perp-state',state);
$('liqRange').addEventListener('change',e=>{range=Number(e.target.value);render();});
$('liqRefresh').addEventListener('click',()=>{void fetchCandles(true);void fetchOI(true);if(!ws&&!reconnectTimer)connect();});
})();
