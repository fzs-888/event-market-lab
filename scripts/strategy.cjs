const INTERVALS=["1m","5m","15m","30m","1h","4h","1d"];
const INTERVAL_NAME={"1m":"1分钟","5m":"5分钟","15m":"15分钟","30m":"30分钟","1h":"1小时","4h":"4小时","1d":"1天"};
const MS={"1m":60000,"5m":300000,"15m":900000,"30m":1800000,"1h":3600000,"4h":14400000,"1d":86400000};
const horizonDefs=[{key:"10m",label:"10 分钟",main:"1m",context:"5m"},{key:"30m",label:"30 分钟",main:"5m",context:"15m"},{key:"1h",label:"1 小时",main:"15m",context:"30m"},{key:"1d",label:"1 天",main:"1h",context:"4h"}];
const avg=a=>a.reduce((sum,x)=>sum+x,0)/a.length;
const finite=x=>Number.isFinite(x);
function ema(a,n){const alpha=2/(n+1);let e=a[0];return a.map((v,i)=>i?(e=v*alpha+e*(1-alpha)):e);}
function rolling(a,n,fn){return a.map((_,i)=>i<n-1?null:fn(a.slice(i-n+1,i+1)));}
function wilder(a,n){const out=Array(a.length).fill(null);let start=a.findIndex(finite);if(start<0||a.length<start+n)return out;let r=avg(a.slice(start,start+n));out[start+n-1]=r;for(let i=start+n;i<a.length;i++){r=(r*(n-1)+a[i])/n;out[i]=r;}return out;}
function rsi(a,n=14){let g=a.map((x,i)=>i?Math.max(0,x-a[i-1]):null),l=a.map((x,i)=>i?Math.max(0,a[i-1]-x):null);const ag=wilder(g,n),al=wilder(l,n);return ag.map((x,i)=>x===null?null:al[i]===0?(x===0?50:100):100-100/(1+x/al[i]));}
function signedScore(s,cutoff=25){return s>=cutoff?1:s<=-cutoff?-1:0;}
function direction(s){return s===null?{name:"无数据",cls:"muted",dir:0}:signedScore(s)>0?{name:"偏多",cls:"up",dir:1}:signedScore(s)<0?{name:"偏空",cls:"down",dir:-1}:{name:"中性",cls:"neutral",dir:0};}
const sign=(v,eps=0)=>v>eps?1:v<-eps?-1:0;
function analyze(entry){
 if(!entry||!Array.isArray(entry.rows))return null;
 const rows=entry.rows.filter(r=>r.length>=7&&r.slice(0,7).every(finite)&&r[6]<entry.asOf&&r[4]>0);
 if(rows.length<60)return null;
 const c=rows.map(r=>r[4]),last=rows.at(-1),p=c.at(-1),fast=ema(c,20),slow=ema(c,50),e12=ema(c,12),e26=ema(c,26),mac=e12.map((x,i)=>x-e26[i]),macSignal=ema(mac,9),hist=mac.map((x,i)=>x-macSignal[i]);
 const rsis=rsi(c),mid=rolling(c,20,avg),std=rolling(c,20,a=>{const m=avg(a);return Math.sqrt(avg(a.map(x=>(x-m)**2)));}),up=mid.map((x,i)=>x===null?null:x+2*std[i]),low=mid.map((x,i)=>x===null?null:x-2*std[i]);
 const tr=rows.map((r,i)=>i?Math.max(r[2]-r[3],Math.abs(r[2]-c[i-1]),Math.abs(r[3]-c[i-1])):null);
 const pdm=rows.map((r,i)=>{if(!i)return null;const u=r[2]-rows[i-1][2],d=rows[i-1][3]-r[3];return u>d&&u>0?u:0;});
 const mdm=rows.map((r,i)=>{if(!i)return null;const u=r[2]-rows[i-1][2],d=rows[i-1][3]-r[3];return d>u&&d>0?d:0;});
 const atr=wilder(tr,14),pos=wilder(pdm,14),neg=wilder(mdm,14);
 const dx=atr.map((a,i)=>{if(a===null)return null;if(a===0)return 0;const plus=100*pos[i]/a,minus=100*neg[i]/a;return plus+minus?100*Math.abs(plus-minus)/(plus+minus):0;});
 const adx=wilder(dx,14).at(-1);
 const rv=rsis.at(-1),histNow=hist.at(-1),ema20=fast.at(-1),ema50=slow.at(-1),midNow=mid.at(-1),upper=up.at(-1),lower=low.at(-1),atrPct=atr.at(-1)/p*100;
 const trendDir=sign((ema20-ema50)/p,.00015),macDir=sign(histNow/p,.00005),rsiDir=rv>=55?1:rv<=45?-1:0,bandDir=sign((p-midNow)/p,.0005);
 const factors=[{name:"EMA 趋势",detail:"EMA20 与 EMA50",weight:40,dir:trendDir,measure:trendDir>0?"20 > 50":trendDir<0?"20 < 50":"均线接近"},{name:"MACD 动量",detail:"12 / 26 / 9 柱状图",weight:22,dir:macDir,measure:histNow.toFixed(Math.abs(histNow)<1?3:2)},{name:"RSI 相对强弱",detail:"RSI(14)，45–55 中性",weight:22,dir:rsiDir,measure:rv.toFixed(1)+(rv>=70?" · 超买区":rv<=30?" · 超卖区":"")},{name:"布林带位置",detail:"收盘价相对中轨",weight:16,dir:bandDir,measure:p>upper?"上轨外":p<lower?"下轨外":bandDir>0?"中轨上方":bandDir<0?"中轨下方":"中轨附近"}];
 const score=factors.reduce((s,f)=>s+f.dir*f.weight,0),recent=rows.slice(-20),support=Math.min(...recent.map(r=>r[3])),resistance=Math.max(...recent.map(r=>r[2]));
 const bandPct=upper===lower?.5:(p-lower)/(upper-lower),rangePct=resistance===support?.5:(p-support)/(resistance-support);
 return {rows,score,factors,ema20,ema50,rv,histNow,histPrev:hist.at(-3),midNow,upper,lower,adx,atrPct,atrAbs:atr.at(-1),p,support,resistance,rangePct,bandPct,lastTime:last[6],lines:{fast,slow,mid,up,low},source:entry.source,asOf:entry.asOf};
}
function strategySignal(main,context){
 const empty={direction:0,reason:"数据不足",checks:[]};
 if(!main||!context||!Number.isFinite(main.atrAbs)||main.atrAbs<=0||!Number.isFinite(context.adx))return empty;
 const diff=(context.ema20-context.ema50)/context.p;
 const slope=context.ema20-context.lines.fast.at(-4);
 const d=sign(diff,.00015);
 if(!d||d*slope<=0||context.adx<20)return {...empty,reason:"背景震荡或趋势减弱"};
 const c=main.rows.map(r=>r[4]),p=main.p,atr=main.atrAbs;
 const momentum=(p-c.at(-4))*d/atr;
 const extension=(p-main.ema20)*d/atr;
 const checks=[
  {name:"背景趋势",pass:true},
  {name:"短期动量",pass:momentum>=.25&&d*(main.ema20-main.lines.fast.at(-4))>0},
  {name:"动量未衰减",pass:d*main.histNow>0&&d*(main.histNow-main.histPrev)>0},
  {name:"不过度追价",pass:extension>0&&extension<=1.5&&(d>0?main.rv>=52&&main.rv<=68:main.rv>=32&&main.rv<=48)}
 ];
 const failed=checks.filter(x=>!x.pass);
 if(failed.length)return {...empty,checks,reason:failed.map(x=>x.name==="不过度追价"?"价格过远或RSI不确认":x.name==="动量未衰减"?"动量衰减或反转":x.name+"未确认").join(" · ")};
 return {direction:d,checks,reason:"趋势与短期动量确认"};
}
module.exports={MS,horizonDefs,analyze,strategySignal};
