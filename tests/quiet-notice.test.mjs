import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox = {window:{}};
vm.runInNewContext(readFileSync(new URL('../src/activity.js',import.meta.url),'utf8'),sandbox);
const {quietNotice} = sandbox.window.trioActivity;
const start = Date.parse('2026-12-14T03:00:00Z');
const iso = minutes => new Date(start + minutes * 60000).toISOString();
const active = {status:'running', startedAt:iso(0), timeoutSeconds:0};

test('quiet notices are advisory at 10 and 30 minutes, including explicitly limited tasks', () => {
  assert.equal(quietNotice(active, start+599999), null);
  assert.equal(quietNotice(active, start+600000).level, 'yellow');
  assert.equal(quietNotice(active, start+1799999).level, 'yellow');
  assert.equal(quietNotice(active, start+1800000).level, 'orange');
  assert.equal(quietNotice({...active,timeoutSeconds:3600}, start+1800000).level, 'orange');
  assert.equal(active.status,'running');
});

test('last heartbeat, timeline or observed tool resets only its own warning', () => {
  const now = start+1800000;
  for(const evidence of [{updatedAt:iso(29)}, {timeline:[{at:iso(28)}]}, {activity:{at:iso(27)}}]) {
    assert.equal(quietNotice({...active,...evidence}, now),null);
  }
  for(const change of [{position:1},{status:'queued'},{cancelling:true},{status:'completed'},{startedAt:null}])
    assert.equal(quietNotice({...active,...change},now),null);
  assert.equal(quietNotice(active,now).level,'orange');
});
