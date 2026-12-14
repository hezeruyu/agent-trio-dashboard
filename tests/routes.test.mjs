import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { mockHome } from './mock-home.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { createLiveStore } from '../tools/live-store.mjs';

const entry = resolve(process.env.TRIO_TEST_ENTRY || join(import.meta.dirname, '../../agent-trio/scripts/trio.mjs'));
const launcher = resolve(import.meta.dirname, '../tools/dispatch.mjs');
const agents = ['codex','gemini','zcode'];
function setup(t) {
  const {home,dir,env,dispose}=mockHome(entry);
  t.after(dispose);
  function turn(from,to, {wrapped=false, resume=false, extra={}, code=0, mode, limits=[]}={}) {
    const sid = to === 'zcode' ? 'sess_test' : 'c0de1234-5555-6666-7777-888888888888';
    const args = wrapped ? [launcher] : [entry,resume?'resume':'exec','--json'];
    args.push('--title','offline','--from',from,'--target',to,'--prompt-stdin','--cwd',home);
    args.push(...limits);
    if (mode) args.push('--permission-mode',mode);
    if (resume) args.push('--session-id',sid);
    const r = spawnSync(process.execPath,args,{env:{...env,...extra}, cwd:home, input:'PRIVATE',encoding:'utf8',timeout:15000});
    assert.equal(r.status,code,r.stderr+r.stdout);
    return wrapped ? r.stdout : JSON.parse(r.stdout);
  }
  async function rows(){
    const store = createLiveStore({dir,dbPath:join(home,'unused.db')});
    const { runs } = await store.snapshot();
    store.close();
    return runs;
  }
  return {turn,rows,dir,home,env};
}
for(const from of agents) for(const to of agents) if(from!==to) {
  test(from+' → '+to+' direct and wrapper, exec and resume',async t=>{
    const {turn,rows,dir} = setup(t);
    for(const resume of [false,true]) for(const wrapped of [false,true]) {
      const output = turn(from,to,{resume,wrapped});
      if(!wrapped) assert.equal(output.response,'MOCK-ANSWER');
    }
    const runs = await rows();
    assert.equal(runs.length,4);
    assert.equal(readdirSync(dir).length,4);
    assert.equal(runs.filter(r=>r.command==='resume').length,2);
    assert.equal(runs.filter(r=>r.metadataOnly).length,2);
    for(const r of runs){
      assert.equal(r.from,from); assert.equal(r.to,to); assert.equal(r.status,'completed');
      assert.equal(r.response,r.metadataOnly?'':'MOCK-ANSWER');
      assert.equal(r.parentId,null);
      assert.equal(r.timeoutSeconds,0);
      assert.equal(r.idleTimeoutSeconds,0);
      if (to==='gemini') assert.equal(r.modelSource,'reported');
      if (to==='zcode' && r.modelId) assert.equal(r.modelSource,'requested');
      if(to!=='zcode') assert.equal(r.usage.inputTokens,to==='codex'?25:13);
      const log=readFileSync(join(dir,r.id+'.jsonl'),'utf8');
      assert.doesNotMatch(log,/PRIVATE/);
      if(r.metadataOnly) assert.doesNotMatch(log,/MOCK-ANSWER/);
    }
  });
}
for(const wrapped of [true,false]) test('child belongs to the correct root, wrapped='+wrapped,async t=>{
  const {turn,rows}=setup(t);
  turn('zcode','gemini',{wrapped,extra:{NEST:'yes'}});
  const runs=await rows();
  assert.equal(runs.length,2);
  const child=runs.find(r=>r.parentId);
  assert.equal(child.parentId,runs.find(r=>!r.parentId).id);
  assert.equal(child.from,'gemini');
  assert.equal(child.to,'codex');
});
test('observer disabled or unable to write preserves successful CLI result',async t=>{
  const {turn,rows,home}=setup(t);
  for (const extra of [{AGENT_TRIO_MONITOR:'0'},{AGENT_TRIO_DASHBOARD_DIR:join(home,'resources/glm/zcode.cjs')}]) {
    assert.equal(turn('codex','gemini',{extra}).response,'MOCK-ANSWER');
  }
  assert.deepEqual(await rows(),[]);
});
test('backend failure records a terminal status', async t=>{
  const {turn,rows}=setup(t);
  const reply=turn('codex','gemini',{extra:{FAIL_TEST:'1'},code:1});
  const [run]=await rows();
  assert.equal(run.status,'failed');
  assert.equal(run.id,reply.dispatchId);
});
test('unknown or identical routes cannot appear in history',async t=>{
  const {turn,rows}=setup(t);
  turn('zcode','zcode',{wrapped:true,code:5});
  turn('invalid','codex',{wrapped:true,code:5});
  assert.deepEqual(await rows(),[]);
});

import { buildServer } from '../tools/live-server.mjs';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
async function startServer(t,dir,allowCancel){
  const store=createLiveStore({dir,allowCancel,dbPath:join(dir,'none')});
  const server=buildServer(store,allowCancel);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();store.close()});
  return 'http://127.0.0.1:'+server.address().port;
}
const requestStop = async (url,id,origin=url) => (await fetch(url+'/api/cancel/'+id,{
  method:'POST', headers:{Origin:origin,'X-Trio-Action':'cancel'},
})).status;
test('readonly by default, POST disabled',async t=>{
  const {dir}=setup(t);
  const url=await startServer(t,dir,false);
  assert.equal(await requestStop(url,'any'),405);
});
for (const wrapped of [false,true]) test('cancel one of two concurrent tasks, wrapped='+wrapped,{timeout:25000},async t=>{
  const {dir,env,home}=setup(t);
  const url=await startServer(t,dir,true);
  function launch(title,hold) {
    const args=wrapped?[launcher]:[entry,'exec','--json'];
    args.push('--from','codex','--target','gemini','--prompt-stdin','--title',title,'--timeout',wrapped?'0':'12');
    const child=spawn(process.execPath,args,{cwd:home,env:{...env,HOLD_MS:String(hold)}});
    child.stdin.end('PRIVATE');
    child.stderr.resume();
    child.stdout.resume();
    return once(child,'close').then(([code])=>code);
  }
  const one=launch('stop',9500), two=launch('keep',4000);
  const live=async()=> (await (await fetch(url+'/api/live')).json()).runs;
  let runs;
  for(let i=0;i<40;i++){
    runs=await live();
    if(runs.filter(r=>r.cancellable).length===2)break;
    await pause(100);
  }
  assert.equal(runs.filter(r=>r.cancellable).length,2);
  const id=runs.find(r=>r.title==='stop').id;
  assert.equal(await requestStop(url,id,'https://example.invalid'),403);
  assert.equal(await requestStop(url,id),202);
  assert.equal(await requestStop(url,id),409);
  assert.deepEqual(await Promise.all([one,two]),[6,0]);
  await pause(250);
  const done=await live();
  assert.equal(done.find(r=>r.id===id).status,'cancelled');
  assert.equal(done.find(r=>r.title==='keep').status,'completed');
  assert.equal(await requestStop(url,id),409);
  assert.equal(readdirSync(dir).length,2);
});

for (const mode of ['read-only','workspace-write']) test('Codex 新会话权限 '+mode+' 且无全权限参数',async t=>{
  const {turn,rows}=setup(t);
  for (const wrapped of [true,false]) {
    turn('gemini','codex',{mode,wrapped,extra:{EXPECT_SANDBOX:mode}});
  }
  assert.deepEqual((await rows()).map(r=>r.permissionMode),[mode,mode]);
  turn('gemini','codex',{mode,resume:true,code:5});
});
test('失败原因仅保留分类，原始诊断不会写入看板',async t=>{
  const {turn,rows,dir}=setup(t);
  for(const wrapped of [true,false]){
    turn('zcode','codex',{wrapped,extra:{FAIL_TEST:'429 quota exceeded INTERNAL_PRIVATE_ERROR'},code:1});
    turn('codex','gemini',{wrapped,extra:{FAIL_TEST:'401 unauthorized INTERNAL_PRIVATE_ERROR'},code:1});
  }
  assert.deepEqual((await rows()).map(x=>x.failureKind).sort(),['auth','auth','limit','limit']);
  for(const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir,file),'utf8'),/INTERNAL_PRIVATE_ERROR/);
});

test('大量工具事件与中间回复只取最后有效答复',async t=>{
  const {turn,rows}=setup(t);
  for(const to of ['codex','gemini']){
    const result=turn('zcode',to,{extra:{BUSY_STREAM:'1'}});
    assert.equal(result.response,'MOCK-ANSWER');
  }
  assert.equal((await rows()).length,2);
});
test('长回复在历史明确标记并保留完整字符，命令行仍收到全文',async t=>{
  const {turn,rows}=setup(t);
  const output=turn('zcode','gemini',{wrapped:true,extra:{LONG_REPLY:'1'}});
  assert.ok(output.trimEnd().endsWith('🚀done'));
  const [r]=await rows();
  assert.equal(r.status,'completed');
  assert.equal(r.truncated,true);
  assert.equal(r.response.length,499999);
  assert.ok(r.response.isWellFormed());
});

test('时间线记录事件类别和超时，不写入中间内容或工具参数',async t=>{
  const {turn,rows,dir}=setup(t);
  turn('zcode','codex',{wrapped:true,extra:{BUSY_STREAM:'1'}});
  turn('zcode','gemini');
  const all=await rows();
  const codex=all.find(r=>r.to==='codex');
  const gemini=all.find(r=>r.to==='gemini');
  assert.equal(codex.timeoutSeconds,0);
  assert.equal(gemini.timeoutSeconds,0);
  assert.deepEqual(codex.timeline.map(x=>x.phase),['tool','reply','session','reply']);
  assert.deepEqual(gemini.timeline.map(x=>x.phase),['session','reply']);
  for (const r of all){
    const raw=readFileSync(join(dir,r.id+'.jsonl'),'utf8');
    assert.ok(raw.length<8000);
    assert.doesNotMatch(raw,/tool details|old intermediate|PRIVATE/);
    assert.ok(r.timeline.every(x=>Object.keys(x).sort().join(',')==='at,phase'));
  }
});

test('指定客户端路径失效时不会回退到 PATH 上的其他程序',t=>{
  const {turn,home}=setup(t);
  for (const [target,key,file] of [['codex','AGENT_TRIO_CODEX_EXE','codex'],['gemini','AGENT_TRIO_AGY_EXE','agy']]) {
    for(const value of ['relative.exe',join(home,'missing.exe')]) {
      const answer=turn('zcode',target,{extra:{[key]:value},code:3});
      assert.equal(answer.ok,false);
    }
    const good=join(home,file+(process.platform==='win32'?'.exe':''));
    assert.equal(turn('zcode',target,{extra:{[key]:good,PATH:''}}).ok,true);
  }
});

for (const origin of agents) for (const via of agents) if (origin!==via) {
  const destination=agents.find(a=>a!==origin && a!==via);
  test('嵌套派单 '+origin+' → '+via+' → '+destination+'，继承父任务和两跳调用链',async t=>{
    const {turn,rows}=setup(t);
    turn(origin,via,{wrapped:true,extra:{NEST:'yes',NEST_TO:destination}});
    const all=await rows();
    assert.equal(all.length,2);
    const parent=all.find(r=>!r.parentId);
    const child=all.find(r=>r.parentId);
    assert.equal(parent.from,origin);
    assert.equal(parent.to,via);
    assert.equal(child.from,via);
    assert.equal(child.to,destination);
    assert.equal(child.parentId,parent.id);
    assert.equal(child.metadataOnly,true);
    assert.equal(child.response,'');
    assert.equal(all.every(r=>r.status==='completed'),true);
  });
}
test('真实子进程继承的环路与深度限制在创建新日志前生效',async t=>{
  const {turn,rows}=setup(t);
  for(const options of [{NEST_TO:'gemini'},{NEST_TO:'zcode',AGENT_TRIO_MAX_DEPTH:'1'}]){
    turn('gemini','codex',{extra:{NEST:'yes',EXPECT_NEST_CODE:'4',...options}});
  }
  const all=await rows();
  assert.equal(all.length,2);
  assert.ok(all.every(r=>r.status==='completed' && !r.parentId));
});

test('客户端正常退出后后台进程继承错误管道，不应让已完成的回复被误判超时',t=>{
  const {home,env}=setup(t);
  const result=spawnSync(process.execPath,[entry,'exec','--target','codex','--from','gemini',
    '--permission-mode','read-only','--prompt-stdin','--timeout','3','--json'],{
      cwd:home,env:{...env,TRIO_TEST_INHERITED_PIPE:'1'},input:'offline',encoding:'utf8',timeout:10000,
    });
  assert.ifError(result.error);
  const answer=JSON.parse(result.stdout);
  assert.equal(result.status,0,answer.error);
  assert.equal(answer.response,'MOCK-ANSWER');
});

test('three unlimited routes record zero, ZCode reports phases for exec and resume', async t=>{
  const {turn,rows}=setup(t);
  for (const to of agents) {
    turn(to==='codex'?'gemini':'codex',to,{limits:['--timeout','0'],extra:{EXPECT_UNLIMITED:'1'}});
  }
  turn('codex','zcode',{wrapped:true,resume:true,limits:['--timeout','0']});
  const runs=await rows();
  assert.equal(runs.length,4);
  for(const run of runs){
    assert.equal(run.timeoutSeconds,0);
    assert.equal(run.status,'completed');
    if(run.to==='zcode') assert.deepEqual(run.timeline.map(e=>e.phase),['session','processing','reply']);
  }
});
test('idle deadline stops silent CLI and survives history sanitization', async t=>{
  const {turn,rows}=setup(t);
  for (const to of ['codex','gemini']) {
    turn('zcode',to,{wrapped:to==='gemini',limits:['--timeout','0','--idle-timeout','1'],extra:{HOLD_MS:'3500'},code:1});
  }
  const runs=await rows();
  assert.equal(runs.length,2);
  for(const run of runs) {
    assert.equal(run.failureKind,'idle-timeout');
    assert.equal(run.idleTimeoutSeconds,1);
  }
});
