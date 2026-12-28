const assert=require('node:assert/strict');
const {MIN,DAY,START,rowFrom,continuous,aggregate,makeReader,runSymbol,summarize,freshState}=require('./simulate.cjs');
const t=Math.floor((START-31*DAY)/DAY)*DAY;
const end=START+2*DAY;
const rows=[];let price=1000,seed=71831;function rand(){seed=(seed*1664525+1013904223)>>>0;return seed/4294967296}
for(let x=t,i=0;x<end;x+=MIN,i++){
 const o=price,c=price=Math.max(50,o+(rand()-.48)*.7+Math.sin(i/500)*.035);
 rows.push([x,o,Math.max(o,c)+.02,Math.min(o,c)-.02,c,0,x+MIN-1]);
}
assert.equal(continuous(rows,t,end),true);
assert.equal(aggregate(rows,'5m')[0][6],t+5*MIN-1);
const r=makeReader(rows),prior=makeReader(rows.filter(x=>x[0]<START));
for(const iv of ['1m','5m','15m','30m','1h','4h']){
 const a=r(iv,START),b=prior(iv,START);
 assert.ok(a&&b);
 assert.deepEqual(a,b,'No future data: '+iv);
}
const s=freshState();s.checkedAt=end;
let x=runSymbol(s,'BTCUSDT',rows,end,end);
assert.ok(x.scanned>0);assert.equal(x.missing,false);
const count=s.records.length;assert.ok(count>0,'synthetic signals generated');
runSymbol(s,'BTCUSDT',rows,end,end+MIN);assert.equal(s.records.length,count);
for(const rec of s.records){
 assert.ok(rec.signal_at<rec.entry_at);
 const get=k=>rows.find(x=>x[0]===k)?.[1];
 if(rec.status==='pending')continue;
 assert.equal(rec.actual_entry_price,get(rec.entry_at));assert.equal(rec.settlement_price,get(rec.expires_at));
 assert.equal(rec.status,rec.settlement_price===rec.actual_entry_price?'draw':(rec.settlement_price>rec.actual_entry_price)===(rec.direction==='up')?'win':'loss');
}
const summary=summarize(s);
assert.equal(summary.buckets.reduce((n,x)=>n+x.win+x.loss+x.draw+x.pending,0),count);
console.log('PASS',x,'records',count);
