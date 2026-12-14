import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync,readFileSync,readdirSync,mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createQueue } from '../tools/queue.mjs';
import { createLiveStore,workflowSource } from '../tools/live-store.mjs';
import workflow from '../src/workflow.js';

const job=(from='codex',target='zcode',link={})=>({
  requestId:randomUUID(),workflow:'review',confirmed:true,title:'接力',
  from,target,mode:target==='codex'?'read-only':'plan',prompt:'NEW INPUT',...link,
});
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'接力 '));
  const starts=[];
  const execute=async (options,{id,prompt})=>{
    starts.push({options,prompt});
    appendFileSync(join(dir,id+'.jsonl'),JSON.stringify({
      version:1,at:new Date().toISOString(),id,kind:'result',ok:prompt!=='FAIL',
      exitCode:prompt==='FAIL'?1:0,response:'PREVIOUS ANSWER',sessionId:'session-old',
    })+'\n');
  };
  const queues=[];
  const create=()=>{const q=createQueue({dir,root:dir,execute});queues.push(q);return q;};
  const store=createLiveStore({dir,dbPath:join(dir,'unused.db')});
  t.after(()=>{for(const q of queues)q.close();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  return {dir,starts,store,create,queue:create()};
}
const tick=()=>new Promise(resolve=>{ setImmediate(resolve); });

test('三方逐步手动确认，重新启动后仍能接力，每一步只受理一次',async t=>{
  const {queue,create,store,starts,dir}=fixture(t);
  const first=queue.submit(job());
  await tick();
  assert.equal(starts.length,1);
  assert.deepEqual(workflowSource(dir,first).flow,{id:first,step:1,kind:'review'});
  const second=job('zcode','gemini',{handoffOf:first});
  const mid=queue.submit(second);
  assert.equal(queue.submit({...second}),mid);
  await tick();
  const restarted=create();
  assert.throws(()=>restarted.submit({...second,requestId:randomUUID()}),/conflict/);
  const last=restarted.submit(job('gemini','codex',{handoffOf:mid,prompt:'final'}));
  await tick();
  assert.equal(starts.length,3);
  assert.equal(starts[2].prompt,'final');
  assert.equal(starts[2].options['session-id'],undefined);
  const {runs}=await store.snapshot();
  for(const [i,id] of [first,mid,last].entries()){
    const row=runs.find(r=>r.id===id);
    assert.deepEqual(row.flow,{id:first,step:i+1,kind:'review'});
    assert.equal(row.status,'completed');
    assert.equal(row.parentId,null);
    assert.doesNotMatch(readFileSync(join(dir,id+'.jsonl'),'utf8'),/NEW INPUT/);
  }
  assert.throws(()=>queue.submit(job('codex','zcode',{handoffOf:last})),/workflow/);
});
test('失败不会自动推进，重试保留原步骤且不会沿用旧会话',async t=>{
  const {queue,dir,starts}=fixture(t);
  const first=queue.submit({...job(),prompt:'FAIL'});
  await tick();
  assert.throws(()=>queue.submit(job('zcode','gemini',{handoffOf:first})),/workflow/);
  assert.throws(()=>queue.submit(job('gemini','zcode',{retryOf:first})),/workflow/);
  assert.equal(starts.length,1);
  const retry=queue.submit({...job(),retryOf:first});
  await tick();
  assert.deepEqual(workflowSource(dir,retry).flow,{id:first,step:1,kind:'review'});
  assert.throws(()=>queue.submit({...job(),retryOf:first}),/conflict/);
  assert.throws(()=>queue.submit({...job(),retryOf:retry}),/workflow/);
  const second=queue.submit(job('zcode','gemini',{handoffOf:retry}));
  assert.equal(workflowSource(dir,second).flow.step,2);
});
test('工作流拒绝错序、未完成、被改写的请求及未支持类型',async t=>{
  const {queue,dir}=fixture(t);
  const a=job();
  const first=queue.submit(a);
  await tick();
  assert.throws(()=>queue.submit({...a,prompt:'changed'}),/conflict/);
  for (const next of [
    job('codex','gemini',{handoffOf:first}),job('zcode','codex',{handoffOf:first}),
    job('zcode','gemini',{handoffOf:first,workflow:'release'}),job('zcode','gemini',{handoffOf:randomUUID()}),
    {...job(),workflow:'constructor'}, {...job(),workflow:0},
  ]) assert.throws(()=>queue.submit(next),/workflow/);
  assert.equal(readdirSync(dir).length,1);
  const source={...workflowSource(dir,first),status:'running'};
  assert.throws(()=>workflow.plan(job('zcode','gemini',{handoffOf:first}),randomUUID(),source),/workflow/);
});
test('两个模板覆盖六种起始方向，第三步回到发起方',()=>{
  for(const kind of Object.keys(workflow.presets)) {
    for(const from of ['zcode','codex','gemini']) for(const to of ['zcode','codex','gemini']) {
      if (from===to) continue;
      const mid=workflow.nextAgent(from,to);
      const a=randomUUID(), b=randomUUID(), c=randomUUID();
      const flow=workflow.plan({...job(from,to),workflow:kind},a);
      const step2=workflow.plan(job(to,mid,{handoffOf:a,workflow:kind}),b,{id:a,flow,from,to,status:'completed'});
      const step3=workflow.plan(job(mid,from,{handoffOf:b,workflow:kind}),c,{id:b,flow:step2,from:to,to:mid,status:'completed'});
      assert.equal(step3.step,3);
      assert.equal(step3.id,a);
    }
  }
});
