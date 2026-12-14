import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {isCurrent,setWindow} from '../tools/window.mjs';
import {desktopWindow} from '../tools/profile.mjs';
import {wakeQueue} from '../tools/wake.mjs';
import {buildServer} from '../tools/live-server.mjs';

function homeFor(t) {
  const home = mkdtempSync(join(tmpdir(),'Trio 窗口 '));
  t.after(() => rmSync(home,{recursive:true,force:true,maxRetries:4}));
  return home;
}

test('auto-open uses a local application copy, not a checkout path, and disabling preserves history', t => {
  const home = homeFor(t);
  const initial = desktopWindow(home);
  assert.equal(initial.entry,null);
  assert.equal(existsSync(initial.base),false);
  const info = setWindow(true,home);
  assert.ok(info.enabled && info.entry && existsSync(info.entry));
  assert.match(info.version,/^[a-f0-9]{64}$/);
  assert.equal(setWindow(true,home).entry,info.entry);
  const note = join(info.history,'keep');
  writeFileSync(note,'kept');
  const off = setWindow(false,home);
  assert.equal(off.entry,null);
  assert.equal(off.enabled,true);
  assert.equal(readFileSync(note,'utf8'),'kept');
});

test('an offline Edge fallback reopens without a rebuild, but setup still retries native',t=>{
  const info=setWindow(true,homeFor(t));
  assert.equal(isCurrent(info),false);
  assert.equal(isCurrent(info,{allowEdge:true}),true);
  writeFileSync(info.entry,'changed');
  assert.throws(()=>isCurrent(info,{allowEdge:true}),/副本已变化/);
});

test('invalid marker cannot name a launcher or be silently overwritten', t => {
  const home = homeFor(t);
  const profile = desktopWindow(home);
  mkdirSync(profile.base);
  writeFileSync(profile.windowMarker,'../bad.exe');
  assert.ok(desktopWindow(home).invalid);
  assert.throws(()=>setWindow(true,home));
  assert.throws(()=>setWindow(false,home));
});

test('only a visible desktop poll can take a fresh wake, even with a matching ETag', async t => {
  const history = homeFor(t);
  let now = 100;
  const wake = wakeQueue({history},()=>now);
  const id = randomUUID(), runs = [{id,status:'running'}];
  assert.equal(wake.offer('../bad'),false);
  assert.equal(wake.offer(id),false);
  writeFileSync(join(history,id+'.jsonl'),'');
  assert.equal(wake.offer(id),true);
  assert.equal(wake.take([]),undefined);
  const server = buildServer({snapshot:async()=>({runs})},false,null,wake);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url = 'http://127.0.0.1:'+server.address().port+'/api/live';
  const poll = headers=>fetch(url,{headers});
  const normal = await poll({});
  assert.equal((await normal.json()).wakeId,undefined);
  const headers={'If-None-Match':normal.headers.get('etag'),'X-Trio-Window':'hidden'};
  assert.equal((await poll(headers)).status,304);
  headers['X-Trio-Window']='visible';
  assert.equal((await (await poll(headers)).json()).wakeId,id);
  assert.equal((await poll(headers)).status,304);
  assert.notEqual((await fetch(url,{method:'POST'})).status,200);
  wake.offer(id);
  now += 20001;
  assert.equal(wake.take(runs),undefined);
});
