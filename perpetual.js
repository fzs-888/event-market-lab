(() => {
'use strict';
const MIN=60000, H=60*MIN;
const profiles={short:['15m','1h',15*MIN,H],day:['1h','4h',H,4*H],swing:['4h','1d',4*H,24*H]};
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const ema=(a,n)=>{const k=2/(n+1);let p=a[0];return a.map(x=>(p=k*x+(1-k)*p));};
const smooth=(a,n)=>{let p=mean(a.slice(0,n));return a.map((x,i)=>i<n-1?NaN:i===n-1?p:(p=(p*(n-1)+x)/n));};
const last=a=>a[a.length-1], num=Number, finite=x=>Number.isFinite(x);
function bars(rows,now,interval){
 if(!Array.isArray(rows))throw Error('K线数据无效');
 const a=rows.map(r=>({t:num(r[0]),o:num(r[1]),h:num(r[2]),l:num(r[3]),p:num(r[4]),v:num(r[5]),end:num(r[6])})).filter(r=>r.end<now);
 if(a.length<100 || a.some((r,i)=>!Object.values(r).every(finite)||r.p<=0||r.l<=0||r.h<Math.max(r.o,r.p)||r.l>Math.min(r.o,r.p)||r.v<0||r.end!==r.t+interval-1||(i&&r.t-a[i-1].t!==interval)))throw Error('K线不足或存在缺口');
 if(now-last(a).end>interval+90*1000)throw Error('已收盘K线不够新');
 return a;
}
function indicators(a){
 const c=a.map(r=>r.p), e20=ema(c,20),e50=ema(c,50),e12=ema(c,12),e26=ema(c,26),macd=e12.map((v,i)=>v-e26[i]),sig=ema(macd,9),hist=macd.map((v,i)=>v-sig[i]);
 const gain=[],loss=[],tr=[],plus=[],minus=[];
 for(let i=1;i<a.length;i++){let r=a[i],b=a[i-1],d=r.p-b.p,u=r.h-b.h,l=b.l-r.l;gain.push(Math.max(d,0));loss.push(Math.max(-d,0));tr.push(Math.max(r.h-r.l,Math.abs(r.h-b.p),Math.abs(r.l-b.p)));plus.push(u>l&&u>0?u:0);minus.push(l>u&&l>0?l:0);}
 const atr=smooth(tr,14),g=last(smooth(gain,14)),l=last(smooth(loss,14)),pdm=smooth(plus,14),mdm=smooth(minus,14);
 const dx=atr.map((x,i)=>!finite(x)?NaN:(pdm[i]+mdm[i])?100*Math.abs(pdm[i]-mdm[i])/(pdm[i]+mdm[i]):0).filter(finite);
 return {p:last(c),e20:last(e20),e50:last(e50),slope:last(e20)-e20[e20.length-4],rsi:!g&&!l?50:!l?100:100-100/(1+g/l),atr:last(atr),adx:last(smooth(dx,14)),hist:last(hist),prevHist:hist[hist.length-2],volume:last(a).v/Math.max(mean(a.slice(-21,-1).map(r=>r.v)),1e-12),low:Math.min(...a.slice(-8).map(r=>r.l)),high:Math.max(...a.slice(-8).map(r=>r.h)),end:last(a).end};
}
function tech(m,b){
 const checks=d=>[
 ['背景趋势',d*(b.e20-b.e50)>b.p*.00025&&d*b.slope>0],
 ['主周期趋势',d*(m.e20-m.e50)>0&&d*(m.p-m.e20)>0],
 ['MACD动量',d*m.hist>0&&d*(m.hist-m.prevHist)>=0],
 ['RSI区间',d===1?m.rsi>=50&&m.rsi<=70:m.rsi>=30&&m.rsi<=50],
 ['趋势强度',b.adx>=18],
 ['价格不过度偏离',m.atr>0&&Math.abs(m.p-m.e20)<=1.5*m.atr],
 ['成交量确认',m.volume>=.85]];
 const a=checks(1),z=checks(-1),score=x=>x.filter(c=>c[1]).length,sa=score(a),sz=score(z);
 let dir=0;if(a.every(c=>c[1]))dir=1;else if(z.every(c=>c[1]))dir=-1;
 return {dir,sa,sz,checks:dir===-1||(!dir&&sz>sa)?z:a,m,b};
}
const pos=/\b(etfs?\b[^.!?]{0,65}\binflows?|record inflows?|rate cut[s]?|cuts? (?:interest )?rates?|approv(?:es|ed|al of) .{0,40}etf|institutional adoption|strategic bitcoin reserve|eases monetary policy|easing monetary policy|spot etf approval)\b/i;
const neg=/\b(etfs?\b[^.!?]{0,65}\boutflows?|record outflows?|rate hike[s]?|raises? (?:interest )?rates?|hikes? (?:interest )?rates?|crypto ban|ban[s]? crypto|reject(?:s|ed) .{0,40}etf|exchange hack|crypto hack|capital outflows?|tightens monetary policy|tightening monetary policy)\b/i;
const risky=/\b(hack(?:ed|s)?|exploit(?:ed|s)?|breach|insolvency|bankruptcy|liquidation cascade|emergency rate|fed (?:decision|rate decision)|fomc statement|monetary policy statement)\b/i;
function newsSignal(data,symbol,now){
 const sources=data?.sources||{}, live=Object.entries(sources).filter(([,s])=>s.ok&&now-Date.parse(s.lastSuccessAt)>=-5*MIN&&now-Date.parse(s.lastSuccessAt)<=60*MIN).map(x=>x[0]);
 const seen=new Set(), items=[];let up=0,down=0,risk=false;
 for(const i of Array.isArray(data?.items)?data.items:[]){
  const title=String(i.title||''), age=now-Date.parse(i.publishedAt);
  if(!finite(age)||age< -5*MIN||age>24*H||!live.includes(i.source))continue;
  const btc=/\b(bitcoin|btc)\b/i.test(title),eth=/\b(ethereum|ether|eth)\b/i.test(title), macro=i.source==='Federal Reserve'||/\b(fed|fomc|cpi|inflation|interest rates?|rate cuts?|rate hikes?|federal reserve|tariffs?)\b/i.test(title);
  const generic=(!btc&&!eth&&/\b(crypto|cryptocurrency|digital assets?|stablecoin|binance)\b/i.test(title));
  if(!(macro||generic||(symbol==='BTCUSDT'?btc:eth)))continue;
  const key=title.toLowerCase().replace(/[^a-z0-9]+/g,'');if(seen.has(key))continue;seen.add(key);
  let p=pos.test(title),n=neg.test(title),r=risky.test(title)&&age<=3*H;
  if(/\b(no|not|unlikely|rules out|without)\b[^.!?]{0,25}\b(rate cut|rate hike|inflows?|outflows?)\b/i.test(title)){p=false;n=false;}
  let tone=p&&!n?1:n&&!p?-1:0;
  // Recent headlines are weighted more, not interpreted as probability.
  if(age<=12*H){let w=age<=3*H?2:1;if(tone===1)up+=w;if(tone===-1)down+=w;}
  if(r)risk=true;items.push({...i,tone,risk:r});
 }
 const score=up-down, dir=score>=2?1:score<=-2?-1:0, mixed=up>0&&down>0;
 return {live,healthy:live.some(name=>name==='CoinDesk'||name==='Cointelegraph'),items:items.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)),score,dir,mixed,risk,sources,checked:data?.checkedAt};
}
function levels(m,d,price){
 const center=m.p,a=m.atr,half=.25*a;
 const stop=d===1?Math.min(m.low-.15*a,center-1.25*a):Math.max(m.high+.15*a,center+1.25*a);
 const r=Math.abs(center-stop),lo=center-half,hi=center+half,tp1=center+d*1.5*r,tp2=center+d*2.5*r;
 if(![center,a,stop,lo,hi,tp1,tp2,r,price].every(finite)||a<=0||r>3*a||Math.min(stop,lo,tp1,tp2)<=0)return {reason:'结构止损距离异常或过宽，暂不生成点位'};
 const inside=price>=lo&&price<=hi;
 return {center,lo,hi,stop,tp1,tp2,r,inside,reason:inside?'成交价位于模拟观察区间':'成交价已离开观察区间，等待重新确认'};
}
function decide(m,b,price,news,mode){
 const t=tech(m,b);let reason='',plan=null,dir=t.dir;
 if(!dir)reason='多空条件尚未全部满足，继续观望';
 else if(mode==='combined'&&!news.healthy)reason='消息源未就绪，联合信号暂停';
 else if(mode==='combined'&&news.risk)reason='近期可能有重大事件，联合信号暂停';
 else if(mode==='combined'&&(news.mixed||news.dir===-dir))reason='消息方向冲突或与技术方向相反，联合信号暂停';
 else {plan=levels(m,dir,price);reason=plan.reason;if(!plan.inside)dir=0;}
 if(!plan?.inside)dir=0;
 return {t,dir,reason,plan};
}
if(typeof module==='object'&&module.exports){module.exports={profiles,bars,indicators,tech,newsSignal,levels,decide};return;}
const $=id=>document.getElementById(id), root=$('perpetualModule');
if(!root)return;
const fmt=v=>finite(v)?v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const signed=v=>finite(v)?(v>0?'+':'')+v.toFixed(2):'—';
const clock=x=>finite(x)?new Date(x).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
const set=(id,v)=>{$(id).textContent=v;};
const tone=(el,d)=>{el.classList.remove('p-up','p-down');if(d)el.classList.add(d>0?'p-up':'p-down');};
const dirText=d=>d===1?'偏多':d===-1?'偏空':'观望';
let active=false,symbol='BTCUSDT',profile='day',mode='combined',gen=0,busy=false,quote=null,mark=null,main=null,background=null,news=null,err='',newsErr='',markErr='',lastK=0,lastNews=0,cooldown=0,newsBusy=false,controller=null;
const API='https://fapi.binance.com',NEWS='https://raw.githubusercontent.com/fzs-888/event-market-lab/news-data/news.json';
async function get(url,signal){
 const ac=new AbortController(),abort=()=>ac.abort(),timer=setTimeout(abort,12000);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 try{const r=await fetch(url,{signal:ac.signal,cache:'no-store',credentials:'omit'});if(!r.ok){let e=Error('HTTP '+r.status);e.status=r.status;throw e;}return await r.json();}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
function freshQuote(q,now){return q&&finite(q.time)&&q.time<=now+5000&&now-q.time<=30000&&finite(q.price)&&q.price>0;}
function renderNews(n,now){
 let status=n.healthy?(n.risk?'近期事件风险':n.mixed?'消息方向分歧':n.dir?dirText(n.dir):'无明确方向消息'):'新闻接口未就绪';
 set('pNewsStatus',status);tone($('pNewsStatus'),n.healthy&&!n.risk&&!n.mixed?n.dir:0);
 set('pNewsScore',n.healthy?'关键词权重 '+signed(n.score)+' · 非概率':'暂无可用新闻评分');
 set('pNewsChecked','最近采集 '+clock(Date.parse(n.checked))+(newsErr?' · '+newsErr:''));
 const health=$('pFeedHealth');health.replaceChildren();
 for(const [name,s] of Object.entries(n.sources)){const line=document.createElement('span');line.className='p-source';line.textContent=name+' · '+(n.live.includes(name)?'可用':'未就绪')+' · '+clock(Date.parse(s.lastSuccessAt));health.append(line);}
 if(!Object.keys(n.sources).length)health.textContent='等待新闻服务首次采集';
 const list=$('pNewsList');list.replaceChildren();
 for(const i of n.items.slice(0,8)){
  const item=document.createElement('li'),a=document.createElement('a'),meta=document.createElement('small');
  try{const u=new URL(i.url);if(u.protocol!=='https:')continue;a.href=u.href;}catch{continue;}
  a.target='_blank';a.rel='noopener noreferrer';a.textContent=i.title;meta.textContent=i.source+' · '+clock(Date.parse(i.publishedAt))+' · '+(i.risk?'事件风险':i.tone===1?'偏多关键词':i.tone===-1?'偏空关键词':'未分类');tone(meta,i.tone);item.append(meta,a);list.append(item);
 }
 if(!list.children.length){const li=document.createElement('li');li.textContent=n.healthy?'当前无可用于该币种的近24小时标题。':'等待可验证的新闻源。';list.append(li);}
}
function render(){
 if(!active)return;const now=Date.now(),qFresh=freshQuote(quote,now),n=newsSignal(news,symbol,now),p=profiles[profile];
 set('pPrice',qFresh?fmt(quote.price):'—');set('pQuoteTime',qFresh?'币安 USDⓈ-M 永续 · '+clock(quote.time):'实时成交价不可用'+(err?' · '+err:''));
 const markValid=mark&&finite(mark.time)&&now-mark.time<=60000&&mark.time<=now+5000&&finite(mark.markPrice)&&mark.markPrice>0;
 set('pMark',markValid?fmt(mark.markPrice):'—');set('pFunding',markValid&&finite(mark.funding)?(mark.funding*100).toFixed(4)+'%':'—');
 set('pMarkTime',markValid?'更新 '+clock(mark.time):markErr||'等待标记价格');
 window.dispatchEvent(new CustomEvent('marketlab:perp-state',{detail:{active:true,symbol,mark:markValid?mark:null}}));
 set('pStatus',qFresh?'实时成交价已连接':err?'行情不可用':'等待实时行情');tone($('pStatus'),qFresh?1:0);
 renderNews(n,now);
 const kFresh=main&&background&&now-main.end<=p[2]+90000&&now-background.end<=p[3]+90000;
 set('pKlineTime',kFresh?'已收盘 '+p[0]+' / '+p[1]+' · '+clock(main.end):'等待完整已收盘 K 线');
 let t=kFresh?tech(main,background):null,d=qFresh&&kFresh?decide(main,background,quote.price,n,mode):null;
 set('pDirection',d?dirText(d.dir):'观望');tone($('pDirection'),d?.dir||0);
 set('pReason',d?.reason||(!qFresh?'实时行情不可用，暂停模拟点位':'完整已收盘 K 线未就绪，暂停模拟点位'));
 set('pModeLabel',mode==='combined'?'技术 + 消息联合观察':'仅技术观察 · 不含消息面确认');
 set('pTechCounts',t?'多 '+t.sa+'/7 · 空 '+t.sz+'/7':'—');
 set('pTechDir',t?dirText(t.dir):'等待数据');tone($('pTechDir'),t?.dir||0);
 set('pRsi',t?main.rsi.toFixed(1):'—');set('pAdx',t?background.adx.toFixed(1):'—');set('pAtr',t?fmt(main.atr):'—');set('pVolume',t?main.volume.toFixed(2)+'×':'—');
 const checklist=$('pChecks');checklist.replaceChildren();
 if(t)for(const [label,ok] of t.checks){const span=document.createElement('span');span.className='p-check '+(ok?'ok':'');span.textContent=(ok?'✓ ':'○ ')+label;checklist.append(span);}
 const plan=d?.dir&&d.plan?.inside?d.plan:null;
 set('pEntry',plan?fmt(plan.lo)+' – '+fmt(plan.hi):'—');set('pCenter',plan?'中心 '+fmt(plan.center):'有效条件未满足时不显示点位');
 set('pStop',plan?fmt(plan.stop):'—');set('pTp1',plan?fmt(plan.tp1):'—');set('pTp2',plan?fmt(plan.tp2):'—');
 set('pRisk',plan?fmt(plan.r)+' USDT / 1币':'—');set('pExpiry',plan?'最迟 '+clock(main.end+p[2]+1)+' 或成交价离开区间后失效':'—');
 for(const id of ['pStop','pTp1','pTp2'])tone($(id),plan?(id==='pStop'?-1:1):0);
}
async function refreshNews(force=false){
 if(newsBusy||(!force&&Date.now()-lastNews<5*MIN))return;newsBusy=true;lastNews=Date.now();
 try{const data=await get(NEWS+'?t='+Date.now());if(data.schema!==1)throw Error('新闻格式异常');news=data;newsErr='';}catch(e){newsErr='最新采集读取失败';}finally{newsBusy=false;render();}
}
async function refresh(force=false){
 if(!active||busy)return;
 if(Date.now()<cooldown){err='接口访问受限或限频，稍后重试';render();return;}
 busy=true;const g=gen,s=symbol,p=profiles[profile];controller=new AbortController();const signal=controller.signal;
 const now=Date.now(),needK=force||!main||!background||now-lastK>45000||now-main.end>=p[2];
 const jobs=[
  get(API+'/fapi/v2/ticker/price?symbol='+s,signal),
  get(API+'/fapi/v1/premiumIndex?symbol='+s,signal),
  ...(needK?[get(API+'/fapi/v1/klines?symbol='+s+'&interval='+p[0]+'&limit=250',signal),get(API+'/fapi/v1/klines?symbol='+s+'&interval='+p[1]+'&limit=250',signal)]:[])
 ];
 const res=await Promise.allSettled(jobs);if(gen!==g)return;
 busy=false;
 if(res.some(r=>r.status==='rejected'&&[403,418,429,451].includes(r.reason?.status)))cooldown=Date.now()+5*MIN;
 const value=i=>res[i]?.status==='fulfilled'?res[i].value:null;
 try{const q=value(0);if(!q||q.symbol!==s)throw Error(res[0]?.reason?.message||'报价格式异常');quote={price:num(q.price),time:num(q.time)};if(!freshQuote(quote,Date.now()))throw Error('报价时间过旧');err='';}catch(e){quote=null;err=e.message==='Failed to fetch'?'网络连接失败':e.message;}
 const mq=value(1);if(mq?.symbol===s){mark={time:num(mq.time),markPrice:num(mq.markPrice),funding:num(mq.lastFundingRate)};markErr='';}else{mark=null;markErr='标记价格接口不可用';}
 if(needK){try{const tm=Date.now();main=indicators(bars(value(2),tm,p[2]));background=indicators(bars(value(3),tm,p[3]));lastK=tm;}catch(e){main=null;background=null;if(!err)err='K线接口不可用或未收齐';}}
 render();
}
function resetQuote(){gen++;controller?.abort();busy=false;quote=null;mark=null;main=null;background=null;err='';lastK=0;render();void refresh(true);}
function changeView(){
 const next=location.hash==='#perpetual';active=next;
 $('eventModule').hidden=next;root.hidden=!next;
 const nav=document.querySelector('.nav-actions');if(nav)nav.classList.toggle('p-hidden',next);
 for(const b of document.querySelectorAll('[data-lab-tab]')){const selected=(b.dataset.labTab==='perpetual')===next;b.classList.toggle('selected',selected);b.setAttribute('aria-selected',String(selected));}
 if(next){render();void refresh(true);void refreshNews();}else{gen++;controller?.abort();busy=false;window.dispatchEvent(new CustomEvent('marketlab:perp-state',{detail:{active:false,symbol,mark:null}}));window.dispatchEvent(new Event('resize'));}
}
for(const b of document.querySelectorAll('[data-lab-tab]'))b.addEventListener('click',()=>{const target=b.dataset.labTab==='perpetual'?'#perpetual':'#event';if(location.hash===target)changeView();else location.hash=target;});
for(const b of root.querySelectorAll('[data-perp-symbol]'))b.addEventListener('click',()=>{const next=b.dataset.perpSymbol;if(symbol===next)return;symbol=next;for(const x of root.querySelectorAll('[data-perp-symbol]')){x.classList.toggle('selected',x===b);x.setAttribute('aria-pressed',String(x===b));}resetQuote();});
$('pProfile').addEventListener('change',e=>{profile=e.target.value;resetQuote();});
$('pMode').addEventListener('change',e=>{mode=e.target.value;render();});
$('pRefresh').addEventListener('click',()=>{void refresh(true);void refreshNews(true);});
window.addEventListener('hashchange',changeView);
document.addEventListener('visibilitychange',()=>{if(active&&!document.hidden){void refresh(true);void refreshNews();}});
setInterval(()=>{if(active){render();void refresh();void refreshNews();}},10000);
changeView();
})();
