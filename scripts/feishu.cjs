'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const formatTime=t=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(t);
const fmtPrice=p=>Number(p).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4});
function validateWebhook(v){
 let u;try{u=new URL(v)}catch{throw Error('FEISHU_WEBHOOK 未配置或格式无效')}
 if(u.protocol!=='https:'||u.hostname!=='open.feishu.cn'||!/^\/open-apis\/bot\/v2\/hook\/[\w-]+$/.test(u.pathname)||u.port||u.username||u.password||u.search||u.hash)throw Error('FEISHU_WEBHOOK 不是允许的飞书群机器人地址');
 return u;
}
async function sendFeishu(text, env=process.env){
 const url=validateWebhook(env.FEISHU_WEBHOOK);
 const body={msg_type:'text',content:{text}};
 if(env.FEISHU_SIGNING_SECRET){
  const timestamp=Math.floor(Date.now()/1000).toString();
  body.timestamp=timestamp;
  body.sign=crypto.createHmac('sha256',timestamp+'\n'+env.FEISHU_SIGNING_SECRET).update('').digest('base64');
 }
 let res;try{res=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'})}catch{throw Error('飞书机器人网络请求失败')}
 if(!res.ok)throw Error('飞书 HTTP '+res.status);
 let x;try{x=await res.json()}catch{throw Error('飞书返回非 JSON 响应')}
 const code=x?.code??x?.StatusCode;
 if(code!==0&&code!=='0')throw Error('飞书未接受消息，返回码 '+String(code??'unknown').replace(/[^0-9a-z_-]/gi,'').slice(0,40));
 return true;
}
function testText(now=Date.now()){
 return '【行情信号助手｜连接测试】\n飞书群通知连接测试成功。\n北京时间 '+formatTime(now)+'\n此次为连接验证，不是入场建议，不产生模拟或真实订单。';
}
function signalText(s){
 const label={'10m':'10分钟','30m':'30分钟','1h':'1小时','1d':'1天'}[s.horizon];
 const history=s.samples>=30&&Number.isFinite(s.accuracy)?s.accuracy.toFixed(1)+'%（'+s.samples+'笔，历史正确率非未来概率）':'样本不足，不显示预测概率';
 return '【行情信号｜模拟观察】\n'+s.symbol.replace('USDT','/USDT')+' · '+label+' · '+(s.direction==='up'?'偏多':'偏空')+'\n当前参考指数 '+fmtPrice(s.price)+' USDT（非实际成交价）\n入场参考时间 '+formatTime(s.entryAt)+'\n到期参考时间 '+formatTime(s.expiresAt)+'\n历史正确率 '+history+'\n仅为固定策略的模拟信号，不是实际交易指令。\nhttps://fzs-888.github.io/event-market-lab/';
}
if(require.main===module){
 if(process.argv[2]!=='--test'){console.error('Specify --test explicitly');process.exitCode=1}
 else sendFeishu(testText()).then(()=>console.log('Feishu accepted connection test (code 0).')).catch(e=>{console.error(e.message);process.exitCode=1});
}
module.exports={sendFeishu,testText,signalText,formatTime,validateWebhook};
