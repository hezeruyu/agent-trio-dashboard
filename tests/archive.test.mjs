import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createLiveStore} from '../tools/live-store.mjs';
import {buildServer} from '../tools/live-server.mjs';
import data from '../src/archive-data.js';

function setup(t,historyLimit=2) {
  const dir=mkdtempSync(join(tmpdir(),'Trio 跨页 '));
  const store=createLiveStore({dir,historyLimit,dbPath:join(dir,'none')});
  t.after(()=>{store.close();rmSync(dir,{force:true,recursive:true,maxRetries:3});});
  function row(title,ms,to='zcode',extra={}) {
    const id=randomUUID();
    const record=(kind,time,body)=>JSON.stringify({kind,id,version:1,at:new Date(time).toISOString(),...body})+'\n';
    writeFileSync(join(dir,id+'.jsonl'),record('dispatch',ms-1000,{from:'codex',to,title})+
      (extra.active?'':record('result',ms,{ok:true,response:'PRIVATE_REPLY',...extra})));
    return id;
  }
  const first=row('PRIVATE-TITLE Alpha',2000,'zcode',{usage:{inputTokens:0,outputTokens:15}});
  row('Beta',3000,'gemini',{ok:false,exitCode:1,modelId:'model-X',usage:{inputTokens:100}});
  row('Alpha II',4000,'gemini',{usage:{inputTokens:100,outputTokens:5},durationMs:2000});
  row('Alpha III',5000,'zcode',{ok:false,cancelled:true,exitCode:6});
  row('Active',6000,'gemini',{active:true});
  return {store,first};
}
const query=(store,search='',before)=>store.snapshot({archive:data.filters(new URLSearchParams(search)),before});
test('汇总覆盖全部匹配页，不计正在执行的任务或缺失用量',async t=>{
  const {store}=setup(t);
  const a=await query(store);
  assert.equal(a.runs.length,2);
  assert.equal(a.history.total,4);
  assert.equal(a.report.total.count,4);
  assert.equal(a.report.total.failed,1);
  assert.equal(a.report.total.cancelled,1);
  assert.equal(a.report.total.metered,2);
  assert.equal(a.report.total.input,100);
  assert.equal(a.report.total.output,20);
  const b=await query(store,'',a.history.next);
  assert.deepEqual(b.report,a.report);
  assert.equal(b.history.next,null);
  assert.ok(!b.runs.some(r=>a.runs.some(x=>x.id===r.id)));
  assert.equal((await store.snapshot()).runs.length,3);
});
test('日期采用起始包含和结束排除，标题、任务 ID 和模型可跨页，不扫描回复',async t=>{
  const {store,first}=setup(t);
  assert.equal((await query(store,'start=2000&end=4000')).history.total,2);
  assert.equal((await query(store,'q=alpha&state=completed')).history.total,2);
  assert.equal((await query(store,'q=ALPHA&to=zcode')).history.total,2);
  assert.equal((await query(store,'q='+first)).runs[0].id,first);
  assert.equal((await query(store,'q=model-x')).runs[0].title,'Beta');
  assert.equal((await query(store,'q=PRIVATE_REPLY')).history.total,0);
  assert.equal((await query(store,'state=cancelled')).history.total,1);
});
test('CSV 只包含固定的标签和汇总数字，保留零值',async t=>{
  const {store}=setup(t);
  const {report}=await query(store);
  const csv=data.csv(report);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.doesNotMatch(csv,/PRIVATE|model-X|Alpha|Beta/);
  assert.match(csv,/ZCode,2,1,0,1,0,2,1.00,1,0,15/);
  assert.equal(csv.trim().split('\r\n').length,5);
});
test('禁用历史后，跨页接口同样无记录和用量',async t=>{
  const {store}=setup(t,0);
  const {report,runs,history}=await query(store);
  assert.equal(report.total.count,0);
  assert.equal(runs.length,0);
  assert.equal(history.total,0);
  assert.equal(history.next,null);
});
test('检索端点按条件返回完整统计，拒绝不支持的日期和状态',async t=>{
  const {store}=setup(t);
  const server=buildServer(store);
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/archive?';
  const r=await fetch(url+'state=failed');
  assert.equal(r.status,200);
  assert.equal((await r.json()).report.total.failed,1);
  for(const arg of ['state=other','start=30&end=20','to=unknown','start=abc']){
    assert.equal((await fetch(url+arg)).status,400);
  }
});
