import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {} };
vm.runInNewContext(readFileSync(new URL('../src/speech.js', import.meta.url), 'utf8'), sandbox);
const receipt = (run, allowPreview) => sandbox.window.trioSpeech.receipt(run, allowPreview);
const makeRun = (extra = {}) => ({ status: 'completed', metadataOnly: false, response: '第一行\n第二行', ...extra });

test('reply requires completed, non-metadata, and allowPreview === true', () => {
  assert.equal(receipt(makeRun(), true).kind, 'reply');
  for (const flag of [false, 0, 1, 'true', null, undefined]) {
    const hidden = receipt(makeRun({ response: '私密回复' }), flag);
    assert.equal(hidden.kind, 'status');
    assert.ok(!hidden.text.includes('私密回复'));
  }
  const meta = receipt(makeRun({ metadataOnly: true, response: '私密回复' }), true);
  assert.equal(meta.kind, 'status');
  assert.ok(!meta.text.includes('私密回复'));
});

test('non-completed statuses never leak response or error', () => {
  for (const status of ['queued', 'running', 'failed', 'cancelled', 'interrupted']) {
    const out = receipt(makeRun({ status, response: '私密回复', error: '私密错误' }), true);
    if (status === 'running' || status === 'queued') { assert.equal(out, null); continue; }
    assert.notEqual(out.kind, 'reply');
    assert.ok(!out.text.includes('私密回复') && !out.text.includes('私密错误'));
  }
});

test('empty, non-string, fenced, link, path, and whitespace fall back', () => {
  for (const response of ['', ' \t\n ', null, 42, {}, '```js\nx\n```', '参考 https://example.com', '打开 C:\\work\\out.txt', '见 /var/log/app.log']) {
    assert.equal(receipt(makeRun({ response }), true).kind, 'status');
  }
});

test('first line and code-point truncation', () => {
  assert.equal(receipt(makeRun({ response: '第一行\n第二行' }), true).text, '第一行');
  const out = receipt(makeRun({ response: '😀'.repeat(19) + '\n尾' }), true);
  assert.equal(out.kind, 'reply');
  assert.equal([...out.text].length, 18);
  assert.ok(out.text.endsWith('…'));
});

test('private records and disabled previews do not even access the reply', () => {
  const bad = { status:'completed', get response() { throw Error('unexpected read'); } };
  assert.equal(receipt(bad, false).kind, 'status');
  bad.metadataOnly = true;
  assert.equal(receipt(bad, true).kind, 'status');
});

const {line, progress} = sandbox.window.trioSpeech;
const now = Date.parse('2026-12-14T08:00:00Z');
const job = {
  status:'running', id:'a', from:'codex', to:'zcode',
  activity:{kind:'event', phase:'search', at:new Date(now).toISOString()},
};

test('only recent, observed actions produce progress and never interpolate payloads', () => {
  assert.equal(progress(job, 'searching', now).text, '正在检索资料');
  assert.equal(progress(job, 'searching', now + 6999).until, now + 7000);
  for (const time of [now + 7000, now - 1001]) assert.equal(progress(job, 'searching', time), null);
  for (const changes of [{status:'queued'}, {cancelling:true}, {position:1},
    {activity:{...job.activity, phase:'constructor'}}, {activity:{kind:'unknown'}}])
    assert.equal(progress({...job,...changes}, 'ready', now), null);
  const tool = {...job, activity:{...job.activity, kind:'tool', name:'untrusted text'}};
  assert.equal(progress(tool, 'reading', now).text, '刚读取了内容');
});

test('parallel return quotes the right agent and leaves the other worker live', () => {
  const run = {...job, status:'completed', response:'检查完成'};
  const ctx = {run, now, phase:{kind:'return'}, allowPreview:true};
  assert.equal(line({...ctx, agent:'codex'}), null);
  assert.equal(line({...ctx, agent:'zcode'}).text, run.response);
  assert.equal(line({...ctx, agent:'gemini', job:{...job,to:'gemini'}}).text, '正在检索资料');
  assert.equal(line({...ctx, agent:'codex', phase:{kind:'return',landed:true}}).text,'收到回报了');
  assert.equal(line({...ctx, run:null, agent:'zcode'}), null);
});

test('a real dispatch and landing speak for different participants', () => {
  const ctx = {run:job, now, job, phase:{kind:'dispatch'}, target:'ZCode'};
  assert.match(line({...ctx,agent:'codex'}).text,/ZCode/);
  assert.equal(line({...ctx,agent:'zcode'}),null);
  ctx.phase.landed=true;
  assert.equal(line({...ctx,agent:'zcode'}).text,'已收到派单');
});
