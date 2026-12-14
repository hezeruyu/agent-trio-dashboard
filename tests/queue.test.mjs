import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { join,resolve } from 'node:path';
import { readdirSync,readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { mockHome } from './mock-home.mjs';
import { createQueue } from '../tools/queue.mjs';
import { createLiveStore } from '../tools/live-store.mjs';
import { buildServer } from '../tools/live-server.mjs';

function fixture(t,execute){
  const entry=resolve(import.meta.dirname,'../../agent-trio/scripts/trio.mjs');
  const {dir,home,env,dispose}=mockHome(entry);
  env.HOLD_MS='450';
  const queue=createQueue({dir,root:home,env,execute});
  const store=createLiveStore({dir,dbPath:join(home,'none'),allowCancel:true});
  t.after(()=>{queue.close();store.close();dispose()});
  return {dir,queue,store};
}
const job=(title='检查说明')=>({requestId:randomUUID(),confirmed:true,title,from:'codex',target:'gemini',mode:'plan',prompt:'PRIVATE-CONTENT'});
test('serial execution, duplicate submissions, no prompt in journal',async t=>{
  const {dir,queue,store}=fixture(t);
  const a=job('alpha');
  const id=queue.submit(a);
  assert.equal(queue.submit(a),id);
  const idB=queue.submit(job('beta'));
  const {runs}=await store.snapshot();
  queue.annotate(runs);
  assert.equal(runs.find(r=>r.id===idB).position,1);
  let done;
  for(let i=0;i<40;i++){
    await pause(240);
    done=(await store.snapshot()).runs;
    if(done.length===2&&done.every(r=>r.status==='completed'))break;
  }
  assert.equal(done.filter(r=>r.status==='completed').length,2);
  assert.ok(Date.parse(done.find(r=>r.id===idB).startedAt)>=Date.parse(done.find(r=>r.id===id).finishedAt));
  for(const f of readdirSync(dir))assert.doesNotMatch(readFileSync(join(dir,f),'utf8'),/PRIVATE-CONTENT/);
});
test('bad route, directory, permission, blank text and timeout never launch',t=>{
  let calls=0;
  const {queue}=fixture(t,()=>{calls++});
  for(const overrides of [{target:'codex'},{from:'bad'},{mode:'yolo'},{prompt:' '},{timeout:1},{timeout:86401},{idleTimeout:4},{idleTimeout:null},{idleTimeout:86401},{subdir:'..'},{confirmed:false},{model:'--option'}]){
    assert.throws(()=>queue.submit({...job(),...overrides}));
  }
  assert.equal(calls,0);
});
test('failed launch releases slot, pending cancellation never launches',async t=>{
  const started=[];
  const gate=Promise.withResolvers();
  const {queue,store}=fixture(t,async options=>{started.push(options.title);await gate.promise;throw Error('simulated')});
  queue.submit(job('one'));
  const id=queue.submit(job('two'));
  queue.submit(job('three'));
  assert.equal(queue.cancel(id),true);
  gate.resolve();
  await pause(20);
  assert.deepEqual(started,['one','three']);
  const {runs}=await store.snapshot();
  assert.equal(runs.find(r=>r.id===id).status,'cancelled');
  assert.equal(runs.filter(r=>r.status==='failed').length,2);
});
test('local form needs launch key; queued task cancels over HTTP',async t=>{
  const gate=Promise.withResolvers();
  const {queue,store}=fixture(t,()=>gate.promise);
  const key=randomUUID();
  const server=buildServer(store,true,{queue,key});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{gate.resolve();server.close()});
  const root='http://127.0.0.1:'+server.address().port;
  const send=(token,action='dispatch',id='')=>fetch(root+'/api/'+action+id,{method:'POST',headers:{origin:root,'x-trio-key':token,'x-trio-action':action,'content-type':'application/json'},body:JSON.stringify(job())});
  assert.equal((await send('missing')).status,403);
  assert.equal((await send(key)).status,202);
  const {id}=await (await send(key)).json();
  assert.equal((await send(key,'cancel','/'+id)).status,202);
  assert.equal((await (await fetch(root+'/api/live')).json()).dispatchRoot,undefined);
});
test('backpressure and shutdown cancel pending work without running it',async t=>{
  const gate=Promise.withResolvers();
  let launched=0;
  const {queue,store}=fixture(t,()=>{launched++;return gate.promise});
  queue.submit(job('running'));
  const repeat=job('pending');
  const id=queue.submit(repeat);
  for(let i=1;i<20;i++)queue.submit(job('pending '+i));
  assert.equal(queue.submit(repeat),id);
  assert.throws(()=>queue.submit(job('overflow')),/full/);
  queue.close();
  gate.resolve();
  const {runs}=await store.snapshot();
  assert.equal(launched,1);
  assert.equal(runs.filter(r=>r.status==='cancelled').length,20);
  assert.throws(()=>queue.submit(job('closed')));
});
test('new task dispatch records all target modes through the actual CLI',async t=>{
  const {queue,store}=fixture(t);
  queue.submit({...job('plan'),target:'zcode'});
  queue.submit({...job('codex'),from:'zcode',target:'codex',mode:'full-access'});
  queue.submit({...job('gemini'),target:'gemini',timeout:600,idleTimeout:120});
  let runs;
  for(let i=0;i<45;i++){
    await pause(250);
    ({runs}=await store.snapshot());
    if(runs.length===3&&runs.every(r=>r.status==='completed'))break;
  }
  assert.equal(runs.filter(r=>r.status==='completed').length,3);
  assert.equal(runs.find(r=>r.to==='zcode').timeoutSeconds,0);
  assert.equal(runs.find(r=>r.to==='codex').timeoutSeconds,0);
  assert.equal(runs.find(r=>r.to==='gemini').timeoutSeconds,600);
  assert.equal(runs.find(r=>r.to==='gemini').idleTimeoutSeconds,120);
  assert.equal(runs.find(r=>r.to==='zcode').permissionMode,'plan');
  assert.equal(runs.find(r=>r.to==='codex').permissionMode,'full-access');
  assert.equal(runs.find(r=>r.to==='gemini').permissionMode,'plan');
});
test('重试与交接分别保留来源，不恢复原会话或重放历史内容',async t=>{
  const started=[];
  const {queue,store}=fixture(t,async (options,{prompt})=>{started.push({options,prompt});throw Error('mock')});
  const first=queue.submit(job());
  const retry=queue.submit({...job(),retryOf:first,prompt:'重试'});
  const next=queue.submit({...job(),handoffOf:retry,prompt:'复核'});
  assert.throws(()=>queue.submit({...job(),retryOf:first,handoffOf:retry}));
  assert.throws(()=>queue.submit({...job(),retryOf:'invalid'}));
  await pause(40);
  const {runs}=await store.snapshot();
  assert.equal(new Set([first,retry,next]).size,3);
  assert.equal(runs.find(r=>r.id===retry).retryOf,first);
  assert.equal(runs.find(r=>r.id===next).handoffOf,retry);
  assert.deepEqual(started.map(s=>s.prompt),['PRIVATE-CONTENT','重试','复核']);
  assert.ok(started.every(s=>s.options['session-id']===undefined));
});
test('仅记录选项不落盘回复，强制模式不能从网页关闭',async t=>{
  for(const enforced of [true,false]){
    const home=mockHome(resolve(import.meta.dirname,'../../agent-trio/scripts/trio.mjs'));
    const {dir,env}=home;
    if (enforced) env.AGENT_TRIO_METADATA_ONLY='1';
    const queue=createQueue({dir,root:home.home,env});
    const store=createLiveStore({dir,dbPath:join(home.home,'none')});
    t.after(()=>{queue.close();store.close();home.dispose()});
    assert.equal(queue.metadataOnly,enforced);
    assert.throws(()=>queue.submit({...job(),metadataOnly:'yes'}));
    const id=queue.submit({...job(),metadataOnly:!enforced});
    let run;
    for(let i=0;i<50;i++){
      await pause(225);
      [run]=(await store.snapshot()).runs;
      if(run?.status==='completed') break;
    }
    assert.equal(run.status,'completed');
    assert.equal(run.metadataOnly,true);
    assert.equal(run.response,'');
    assert.equal(run.truncated,false);
    assert.equal(run.usage.outputTokens,6);
    assert.doesNotMatch(readFileSync(join(dir,id+'.jsonl'),'utf8'),/MOCK-ANSWER|PRIVATE-CONTENT/);
  }
});
test('暂停不影响当前任务，提到队首先于其余等待项，旧操作会拒绝',async t=>{
  const gate=Promise.withResolvers(), started=[];
  const {queue}=fixture(t,async x=>{started.push(x.title);await gate.promise;return 0;});
  const control=(action,values={})=>queue.control({action,revision:queue.state().revision,...values});
  const a=queue.submit(job('A'));
  queue.submit(job('B'));
  const c=queue.submit(job('C'));
  const old=queue.state();
  control('pause');
  assert.throws(()=>control('promote',{id:a}),/conflict/);
  assert.throws(()=>control('resume',{revision:old.revision}),/conflict/);
  gate.resolve();
  await pause(20);
  assert.deepEqual(started,['A']);
  control('promote',{id:c});
  const rows=[{id:c}];
  queue.annotate(rows);
  assert.equal(rows[0].position,1);
  control('resume');
  await pause(20);
  assert.deepEqual(started,['A','C','B']);
});
test('遇错暂停可选，主动取消不会触发失败策略',async t=>{
  const order=[];
  const {queue}=fixture(t,async options=>{order.push(options.title);return options.title==='cancel'?6:options.title==='fail'?1:0;});
  queue.control({action:'failure-policy',enabled:true,revision:0});
  for(const name of ['cancel','fail','blocked'])queue.submit(job(name));
  await pause(30);
  assert.equal(queue.state().reason,'failure');
  assert.deepEqual(order,['cancel','fail']);
  queue.control({action:'resume',revision:queue.state().revision});
  await pause(30);
  assert.deepEqual(order,['cancel','fail','blocked']);
  assert.equal(queue.state().paused,false);
});
test('服务仅向本次派单链接开放队列控制，不同页面需核对版本',async t=>{
  const {queue,store}=fixture(t,async()=>0);
  const key=randomUUID();
  const server=buildServer(store,true,{queue,key});
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const send=(token,body)=>fetch(origin+'/api/queue',{method:'POST',headers:{
    origin,'X-Trio-Key':token,'X-Trio-Action':'queue','Content-Type':'application/json'},body:JSON.stringify(body)});
  const live=()=>fetch(origin+'/api/live',{headers:{'X-Trio-Key':key}}).then(r=>r.json());
  assert.equal((await (await fetch(origin+'/api/live')).json()).queueState,undefined);
  const control={action:'pause',revision:(await live()).queueState.revision};
  assert.equal((await send('expired',control)).status,403);
  assert.equal((await send(key,control)).status,200);
  assert.equal((await send(key,{...control,action:'resume'})).status,409);
  assert.equal((await live()).queueState.paused,true);
  const id=queue.submit(job('waiting'));
  const rows=(await live()).runs;
  // Give the journal scan interval a chance to elapse, if necessary.
  if(!rows.length)await pause(230);
  const fresh=await live();
  assert.equal(fresh.runs[0].position,1);
  assert.equal(fresh.runs[0].id,id);
  assert.equal(queue.cancel(id),true);
});

test('同一已受理请求在服务重启后也不会再次启动客户端，日志不保存提示词或请求 ID',async t=>{
  const home=mockHome('unused');
  const {dir}=home;
  const started=[];
  const options={dir,root:home.home,execute:async o=>{started.push(o.title);return 0;}};
  const q1=createQueue(options),q2=createQueue(options);
  t.after(()=>{q1.close();q2.close();home.dispose()});
  const task=job('一次提交');
  const id=q1.submit(task);
  await pause(5);
  q1.close();
  assert.throws(()=>q2.submit({...task}),/conflict/);
  assert.throws(()=>q2.submit({...task,prompt:'a change'}),/conflict/);
  assert.equal(readdirSync(dir).length,1);
  const log=readFileSync(join(dir,id+'.jsonl'),'utf8');
  assert.equal(log.includes(task.requestId),false);
  assert.equal(log.includes(task.prompt),false);
  assert.deepEqual(started,['一次提交']);
});
test('超过 512 项内存去重窗口后仍不能重放最早请求',async t=>{
  let starts=0;
  const {queue}=fixture(t,async()=>{starts++;return 0;});
  const first=job('first');
  queue.submit(first);
  for(let i=0;i<512;i++){
    await new Promise(resolve=>{ setImmediate(resolve); });
    queue.submit(job('new-'+i));
  }
  await new Promise(resolve=>{ setImmediate(resolve); });
  assert.throws(()=>queue.submit(first),/conflict/);
  assert.equal(starts,513);
});

test('查询受理结果只需要随机请求 ID，不取回内容，不改动队列，不再次执行',async t=>{
  let starts=0;
  const {queue,store,dir}=fixture(t,async()=>{starts++;});
  const server=buildServer(store,true,{key:'test',queue,practice:true});
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const task=job('PRIVATE TITLE');
  const {requestId}=task;
  const read=(body,overrides={})=>fetch(origin+'/api/receipt',{
    method:'POST',headers:{origin,'Content-Type':'application/json','X-Trio-Key':'test','X-Trio-Action':'receipt',...overrides},
    body:JSON.stringify(body),
  });
  assert.equal((await read({requestId})).status,404);
  queue.control({action:'pause',revision:queue.state().revision});
  const id=queue.submit(task);
  const paused=queue.state();
  assert.deepEqual(await (await read({requestId})).json(),{id});
  assert.equal(starts,0);
  assert.deepEqual(queue.state(),paused);
  queue.control({action:'resume',revision:paused.revision});
  await Promise.resolve(); // Let the fixture executor finish before comparing.
  const state=queue.state();
  assert.equal((await read({requestId},{'X-Trio-Key':'stale'})).status,403);
  assert.equal((await read({requestId},{origin:'http://example.invalid'})).status,403);
  assert.equal((await read({requestId},{'X-Trio-Action':'dispatch'})).status,403);
  assert.equal((await read(task)).status,400);
  assert.equal((await read({requestId:'bad'})).status,400);
  for(let i=0;i<3;i++) assert.deepEqual(await (await read({requestId})).json(),{id});
  assert.deepEqual(queue.state(),state);
  assert.equal(starts,1);
  assert.equal(readdirSync(dir).length,1);
});

test('long jobs keep their policy through queue, receipt and history',async t=>{
  const {queue,store}=fixture(t);
  const task={...job(),timeout:0,idleTimeout:900};
  const id=queue.submit(task);
  assert.equal(queue.submit(task),id);
  assert.throws(()=>queue.submit({...task,idleTimeout:0}),/conflict/);
  queue.submit({...job(),timeout:86400});
  let runs;
  for(let i=0;i<50;i++){
    await pause(200);
    runs=(await store.snapshot()).runs;
    if(runs.length===2&&runs.every(r=>r.status==='completed'))break;
  }
  assert.equal(runs.filter(r=>r.status==='completed').length,2);
  assert.equal(runs.find(r=>r.id===id).timeoutSeconds,0);
  assert.equal(runs.find(r=>r.id===id).idleTimeoutSeconds,900);
  assert.equal(runs.find(r=>r.id!==id).timeoutSeconds,86400);
});
