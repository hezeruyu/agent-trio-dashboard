import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createLiveStore } from '../tools/live-store.mjs';

function fixture(t, historyLimit = 1, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), '交接 测试 '));
  const store = createLiveStore({ ...options, dir, historyLimit, dbPath: join(dir, 'empty.db') });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  function log(title, start, end, result = {}) {
    const id = randomUUID();
    const entry = (kind, ms, data) => JSON.stringify({ kind, version: 1, at: new Date(ms).toISOString(), id, ...data }) + '\n';
    writeFileSync(join(dir, id + '.jsonl'), entry('dispatch', start, { from: 'codex', to: 'zcode', title }) +
      (end ? entry('result', end, { ok: true, response: 'OK', ...result }) : '{"version":'));
  }
  return { dir, store, log };
}

test('earlier dispatch finishing last remains in a full history', async t => {
  const { store, log } = fixture(t);
  log('long', 1000, 4000);
  log('short', 2000, 3000);
  assert.deepEqual((await store.snapshot()).runs.map(r => r.title), ['long']);
});
test('active and partial logs survive the history limit', async t => {
  const { store, log } = fixture(t, 0);
  log('pending', 1000);
  log('done', 2000, 3000);
  assert.deepEqual((await store.snapshot()).runs.map(r => r.status), ['queued']);
});
test('legacy logs, missing fields and failed replies', async t => {
  const { store, log } = fixture(t);
  log('old', 1000, 2000, { ok: false, response: '', error: 'failed', exitCode: 3 });
  const [run] = (await store.snapshot()).runs;
  assert.equal(run.status, 'failed');
  assert.equal(run.exitCode, 3);
  assert.equal(run.durationMs, 1000);
  assert.equal(run.usage, null);
});
test('dispatch records only allowlisted counters and sanitized model', async t => {
  const { dir, store } = fixture(t);
  const fake = join(dir, 'mock.mjs');
  writeFileSync(fake, 'console.log(JSON.stringify({ok:true,response:"OK",durationMs:123,permissionMode:"plan",usage:{inputTokens:0,outputTokens:45,debug:"PRIVATE"}}))');
  // Pin the mock route so a test launched inside ZCode cannot inherit a self-call.
  const result = spawnSync(process.execPath, [resolve(import.meta.dirname, '../tools/dispatch.mjs'), '--title', 'test',
    '--from', 'codex', '--target', 'zcode',
    '--model', 'sk-fakevalue1234567', '--prompt-stdin'], { input: 'PRIVATE', encoding: 'utf8',
    env: { ...process.env, AGENT_TRIO_ENTRY: fake, AGENT_TRIO_DASHBOARD_DIR: dir } });
  assert.equal(result.status, 0, result.stderr);
  const raw = readFileSync(join(dir, readdirSync(dir).find(f => f.endsWith('.jsonl'))), 'utf8');
  assert.doesNotMatch(raw, /PRIVATE|fakevalue/);
  const [run] = (await store.snapshot()).runs;
  assert.equal(run.permissionMode, 'plan');
  assert.equal(run.durationMs, 123);
  assert.deepEqual(run.usage, { inputTokens: 0, outputTokens: 45 });
});
test('reject unsupported senders even in manually imported history', async t=>{
  const { dir, store, log } = fixture(t);
  log('bad',100,200);
  const file=join(dir,readdirSync(dir)[0]);
  writeFileSync(file,readFileSync(file,'utf8').replace('codex','unknown'));
  assert.deepEqual((await store.snapshot()).runs, []);
});

import { unlinkSync,appendFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { once } from 'node:events';
import { buildServer } from '../tools/live-server.mjs';
test('同一时刻完成的派单跨页不重复，翻页期间新任务不会挤掉旧任务',async t=>{
  const {store,log}=fixture(t,2);
  for(let i=0;i<5;i++) log('task-'+i,1000,2000,{response:'body'+i});
  log('waiting',1010);
  const first=await store.snapshot();
  const all=[];
  let page=first;
  assert.equal(first.history.total,5);
  assert.equal(first.runs[0].status,'queued');
  log('new',2500,3000);
  await pause(230);
  for (let i=0; i<4;i++) {
    assert.equal(page.runs[0].status,'queued');
    for(const r of page.runs.slice(1)){
      assert.equal(r.response,'body'+r.title.at(-1));
      all.push(r.title);
    }
    if (!page.history.next) break;
    page=await store.snapshot({before:page.history.next});
  }
  assert.equal(page.history.next,null);
  assert.deepEqual(all.sort(),['task-0','task-1','task-2','task-3','task-4']);
  assert.equal((await store.snapshot()).runs[1].title,'new');
  assert.equal((await store.snapshot()).history.total,6);
});
test('移走最近记录后旧回复可以重新读取，未完成日志继续跟踪',async t=>{
  const {dir,store,log}=fixture(t,1);
  log('cold',1,2,{response:'较早的内容'});
  log('hot',1,3);
  log('partial',4);
  const [pending,last]=(await store.snapshot()).runs;
  unlinkSync(join(dir,last.id+'.jsonl'));
  await pause(230);
  const page=await store.snapshot();
  assert.equal(page.runs[1].response,'较早的内容');
  appendFileSync(join(dir,pending.id+'.jsonl'),'\n'+JSON.stringify({id:pending.id,at:new Date(6).toISOString(),version:1,kind:'result',ok:false,error:'中断'}));
  await pause(230);
  const final=await store.snapshot();
  assert.equal(final.runs[0].error,'中断');
  assert.equal(final.history.total,2);
});
test('无历史的配置不开放翻页，非法游标被拒绝',async t=>{
  const {store,log}=fixture(t,0);
  log('hidden',4,6);
  const page=await store.snapshot();
  assert.equal(page.history.next,null);
  assert.equal(page.runs.length,0);
  await assert.rejects(store.snapshot({before:'invalid'}),/cursor/);
});
test('翻页时 ETag 不共用，同页未变化时可返回 304',async t=>{
  const {store,log}=fixture(t);
  log('one',1,2);log('two',3,4);
  const server=buildServer(store);
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const root='http://127.0.0.1:'+server.address().port+'/api/live';
  const first=await fetch(root);
  const etag=first.headers.get('etag');
  const options={headers:{'if-none-match':etag}};
  const {history}=await first.json();
  assert.equal((await fetch(root,options)).status,304);
  const next=await fetch(root+'?before='+history.next,options);
  assert.equal(next.status,200);
  assert.equal((await next.json()).runs[0].title,'one');
  assert.equal((await fetch(root+'?before=wrong')).status,400);
});

import { truncateSync } from 'node:fs';
test('过大日志和翻页时消失的文件不会阻断正在执行的派单',async t=>{
  const {store,dir,log}=fixture(t,1);
  const oversized=join(dir,randomUUID()+'.jsonl');
  writeFileSync(oversized,'');
  truncateSync(oversized,17*1024*1024);
  log('done',1,2);
  log('latest',3,4);
  log('waiting',5);
  const first=await store.snapshot();
  assert.equal(first.history.unreadable,1);
  const cold=readdirSync(dir).map(x=>join(dir,x)).filter(x=>x!==oversized).find(x=>readFileSync(x,'utf8').includes('done'));
  unlinkSync(cold);
  const next=await store.snapshot({before:first.history.next});
  assert.equal(next.runs.length,1);
  assert.equal(next.runs[0].status,'queued');
});
test('旧日志若标为仅元数据，即使混入了回复也不返回正文',async t=>{
  const {dir,store,log}=fixture(t);
  log('private',1,2,{response:'do not show'});
  const file=join(dir,readdirSync(dir)[0]);
  const [first,second]=readFileSync(file,'utf8').trim().split('\n');
  writeFileSync(file,JSON.stringify({...JSON.parse(first),metadataOnly:true})+'\n'+second);
  assert.equal((await store.snapshot()).runs[0].response,'');
});
test('导入历史只保留最近 12 个有效活动，忽略未知类别与回报后的事件',async t=>{
  const {dir,store,log}=fixture(t);
  log('history',1000,3000);
  const file=join(dir,readdirSync(dir)[0]);
  const [head,last]=readFileSync(file,'utf8').trim().split('\n');
  const event=(phase,t)=>JSON.stringify({version:1,id:JSON.parse(head).id,at:new Date(t).toISOString(),kind:'activity',phase,extra:'not public'});
  writeFileSync(file,[head,event('search',1500),...Array.from({length:12},(_,i)=>event('files',2000+i)),event('unrecognized',2100),last,event('reply',4000)].join('\n'));
  const [row]=(await store.snapshot()).runs;
  assert.equal(row.timeline.length,12);
  assert.ok(row.timeline.every(x=>x.phase==='files'));
  assert.doesNotMatch(JSON.stringify(row.timeline),/not public/);
});

test('目录无新增时能读到补全的首行、正在追加的结果和被替换的可见回复',async t=>{
  const {dir,store,log}=fixture(t,3);
  const id=randomUUID();
  const partial=join(dir,id+'.jsonl');
  const draft=JSON.stringify({kind:'dispatch',version:1,at:new Date(400).toISOString(),id,from:'gemini',to:'codex',title:'追加'});
  writeFileSync(partial,draft.slice(0,20));
  log('original',100,200);
  const initial=await store.snapshot();
  assert.equal(initial.runs.length,1);
  const full=join(dir,initial.runs[0].id+'.jsonl');
  appendFileSync(partial,draft.slice(20)+'\n');
  writeFileSync(full,readFileSync(full,'utf8').replace('"OK"','"更新后"'));
  await pause(230);
  const next=await store.snapshot();
  assert.deepEqual(next.runs.map(r=>r.status),['queued','completed']);
  assert.equal(next.runs[1].response,'更新后');
  appendFileSync(partial,JSON.stringify({id,at:new Date(500).toISOString(),version:1,kind:'result',ok:true,response:'完成'}));
  await pause(230);
  assert.deepEqual((await store.snapshot()).runs.map(r=>r.response),['完成','更新后']);
});

test('冷页在两次扫描之间被覆写后，下一次读取重新索引',async t=>{
  const {dir,store,log}=fixture(t,1);
  log('old',100,150);
  log('new',300,450);
  const {runs,history}=await store.snapshot();
  const cold=join(dir,readdirSync(dir).find(f=>f!==runs[0].id+'.jsonl'));
  writeFileSync(cold,readFileSync(cold,'utf8').replace('"OK"','"已修改的内容"'));
  const page=await store.snapshot({before:history.next});
  assert.ok(page.runs[0]?.response==='已修改的内容' || page.history.unreadable===1);
  const next=await store.snapshot({before:history.next});
  assert.equal(next.runs[0].response,'已修改的内容');
  assert.equal(next.history.unreadable,0);
});

test('只有请求进度的界面会收到建索引状态，其他读取保持兼容',async t=>{
  const {store,log}=fixture(t);
  log('built',1,2);
  const initial=store.prepare;
  store.prepare=async()=>({checked:17,entries:42});
  const server=buildServer(store);
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const live='http://127.0.0.1:'+server.address().port+'/api/live';
  const options={headers:{'X-Trio-Progress':'1'}};
  const building=await fetch(live,options);
  assert.equal(building.status,202);
  assert.deepEqual(await building.json(),{indexing:{checked:17,entries:42}});
  assert.equal((await (await fetch(live)).json()).runs[0].title,'built');
  store.prepare=initial;
  assert.equal((await fetch(live,options)).status,200);
});

test('多个页面首次同时查询时只提交一份完整索引',async t=>{
  const {store,log}=fixture(t,3);
  for(let i=0;i<160;i++) log('item'+i,i,i+1);
  const pages=await Promise.all(Array.from({length:8},()=>store.snapshot()));
  assert.ok(pages.every(p=>p.history.total===160 && p.runs[0].title==='item159'));
  assert.equal(new Set(pages.map(p=>p.runs[0].revision)).size,1);
  assert.equal(await store.prepare(),null);
});

test('历史导入也过滤旧版会话 ID、标题、模型和回复中的演示口令',async t=>{
  const {log,store}=fixture(t);
  log('password="PRIVATE VALUE"',1,2,{response:'refresh_token=PRIVATE',sessionId:'Bearer PRIVATE_VALUE',modelId:'sk-PRIVATE_1234567'});
  const [run]=(await store.snapshot()).runs;
  assert.doesNotMatch(JSON.stringify(run),/PRIVATE|VALUE/);
  for(const key of ['title','modelId','sessionId','response']) assert.match(run[key],/\[redacted\]/);
});

test('长回复按源文件总量分批显示，单项超过预算仍返回，跨页统计不受影响',async t=>{
  const {store,log}=fixture(t,60,{pageBytes:2000});
  const titles=[];
  for(let i=0;i<12;i++){
    titles.unshift('long'+i);
    log('long'+i,50,100+i,{response:'汉'.repeat(i===9?4000:160)+i});
  }
  log('pending',10);
  for(const archive of [undefined,{}]){
    const seen=[];
    let before=null;
    do {
      const page=await store.snapshot({before,archive});
      assert.equal(page.history.total,12);
      if(archive) assert.equal(page.report.total.count,12);
      else assert.equal(page.runs[0].status,'queued');
      const records=page.runs.filter(r=>r.status==='completed');
      assert.ok(records.length>0 && records.length<=3);
      if(page.history.next) assert.equal(page.history.shortPage,true);
      for(const run of records) {
        seen.push(run.title);
        if (run.title==='long9'){
          assert.equal(records.length,1);
          assert.equal(run.response,'汉'.repeat(4000)+'9');
        }
      }
      before=page.history.next;
    } while(before && seen.length<15);
    assert.deepEqual(seen,titles);
  }
});
