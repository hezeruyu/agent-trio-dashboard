import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import threadData from '../src/thread-data.js';
import {createLiveStore} from '../tools/live-store.mjs';
import {buildServer} from '../tools/live-server.mjs';

const make=(seq,extra={})=>({
  id:randomUUID(),from:'codex',to:'gemini',at:new Date(seq*1000).toISOString(),
  title:'same',sessionId:'PRIVATE',status:'completed',response:'PRIVATE',error:'PRIVATE',...extra,
});

test('调用链只根据明确关系连接父子、重试和交接，忽略相同会话与同名任务',()=>{
  const a=make(1);
  const b=make(2,{parentId:a.id});
  const c=make(3,{retryOf:b.id});
  const d=make(4,{handoffOf:c.id});
  const e=make(5,{flow:{id:a.id,step:3}});
  const f=make(6,{parentId:a.id});
  const data=threadData.collect([make(100),c,a,f,e,d,b],d.id);
  assert.equal(data.total,6);
  assert.deepEqual(data.runs.map(r=>r.id),[a,b,c,d,e,f].map(x=>x.id));
  assert.deepEqual(data.runs.map(r=>r.source),[null,1,2,3,1,1]);
  assert.deepEqual(data.runs.map(r=>r.relation),[null,'parent','retry','handoff','workflow','parent']);
  assert.equal(data.missing,false);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|sessionId|response|error/);
});

test('调用链处理循环引用和已删除的上游任务，限制返回条数且保留选中项',()=>{
  const root=make(1,{handoffOf:randomUUID()});
  const rows=[root];
  for(let i=0;i<230;i++) rows.push(make(i+2,{parentId:rows.at(-1).id}));
  root.parentId=rows.at(-1).id;
  const data=threadData.collect(rows,rows[150].id);
  assert.equal(data.missing,true);
  assert.equal(data.total,231);
  assert.equal(data.truncated,true);
  assert.equal(data.runs.length,100);
  assert.ok(data.runs.some(r=>r.id===rows[150].id));
  assert.equal(threadData.collect(rows,randomUUID()),null);
});

async function serverFor(t,historyLimit){
  const dir=mkdtempSync(join(tmpdir(),'调用链 '));
  const store=createLiveStore({dir,historyLimit,dbPath:join(dir,'unused.db')});
  const server=buildServer(store);
  server.listen(0,'127.0.0.1');
  t.after(()=>{server.close();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  await once(server,'listening');
  const root=make(1);
  const child=make(2,{parentId:root.id});
  const pending=make(3,{parentId:child.id});
  for (const r of [root,child,pending,make(10)]) {
    const entry=(kind,fields)=>JSON.stringify({version:1,kind,at:r.at,id:r.id,...fields})+'\n';
    writeFileSync(join(dir,r.id+'.jsonl'),entry('dispatch',r)+entry('activity',{phase:'files',path:'PRIVATE'})+
      (r===pending?'':entry('result',{ok:true,sessionId:'PRIVATE',response:'PRIVATE',error:'PRIVATE'})));
  }
  const get=id=>fetch('http://127.0.0.1:'+server.address().port+'/api/related/'+id);
  return {store,root,child,pending,get};
}
test('历史跨页调用链包含在途任务且不泄露回复，不改变当前页',async t=>{
  const {store,root,child,pending,get}=await serverFor(t,1);
  const before=await store.snapshot();
  assert.ok(!before.runs.some(r=>r.id===root.id));
  const data=await (await get(child.id)).json();
  assert.deepEqual(data.runs.map(r=>r.id),[root.id,child.id,pending.id]);
  assert.equal(data.runs[2].status,'queued');
  assert.equal(data.runs[0].timeline[0].phase,'files');
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|sessionId|response|error/);
  assert.deepEqual((await store.snapshot()).history,before.history);
  assert.equal((await get(randomUUID())).status,404);
  assert.equal((await get('no-id')).status,400);
});
test('历史关闭时不允许通过关联查询重新读取记录',async t=>{
  const {root,get}=await serverFor(t,0);
  assert.equal((await get(root.id)).status,404);
});
