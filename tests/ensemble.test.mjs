import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const sandbox = { window: {} };
vm.runInNewContext(await readFile(new URL('../src/ensemble.js', import.meta.url), 'utf8'), sandbox);
const plan = sandbox.window.trioEnsemble.plan;

const run = (id, from, to, extra = {}) => ({
  id, from, to, status: 'running', parentId: null, position: 0, cancelling: false, ...extra,
});
const order = (value) => Array.from(value).sort();
const expectPlan = (kind, runs, selectedId, ids) => {
  const result = plan(runs, selectedId);
  assert.ok(result, `expected a ${kind} plan for ${selectedId}`);
  assert.equal(result.kind, kind);
  assert.deepEqual(order(result.members), ['codex', 'gemini', 'zcode']);
  assert.deepEqual(order(result.ids), ids);
};

const parallel = [run('c', 'codex', 'zcode'), run('g', 'codex', 'gemini')];
const chain = [run('a', 'codex', 'zcode'), run('b', 'zcode', 'gemini', { parentId: 'a' })];

test('idle shows everyone on startup and after a two-person receipt', () => {
  const {members} = sandbox.window.trioEnsemble;
  const trio = ['codex', 'zcode', 'gemini'];
  assert.deepEqual(Array.from(members(null, null)), trio);
  for (const task of parallel) {
    const pair = [task.from, task.to];
    assert.deepEqual(Array.from(members(task, null)), pair);
    assert.deepEqual(Array.from(members({...task, status:'completed'}, null)), pair);
    assert.deepEqual(Array.from(members(null, null)), trio);
  }
  const seats = plan(parallel, 'c');
  assert.deepEqual(members(parallel[0], seats), seats.members);
});

test('two roots from one host form a parallel plan', () => {
  for (const selectedId of ['c', 'g']) expectPlan('parallel', parallel, selectedId, ['c', 'g']);
});

test('parent-linked codex -> zcode -> gemini forms a chain', () => {
  for (const selectedId of ['a', 'b']) expectPlan('chain', chain, selectedId, ['a', 'b']);
});

test('unrelated runs are ignored', () => {
  const runs = [...parallel, run('x', 'gemini', 'zcode', { parentId: 'ghost' })];
  expectPlan('parallel', runs, 'c', ['c', 'g']);
  expectPlan('parallel', runs, 'g', ['c', 'g']);
});

test('malformed groupings return null', () => {
  const cases = [
    [run('c', 'codex', 'zcode', { parentId: 'p' }), run('g', 'codex', 'gemini', { parentId: 'q' })],
    [parallel[0], run('g', 'codex', 'gemini', { parentId: 'elsewhere' })],
    [run('r1', 'codex', 'zcode'), run('r2', 'codex', 'zcode')],
    [run('a', 'codex', 'zcode', { parentId: 'b' }), run('b', 'zcode', 'gemini', { parentId: 'a' })],
    [parallel[0]],
  ];
  for (const runs of cases) assert.equal(plan(runs, runs[0].id), null);
  assert.equal(plan(parallel, 'ghost'), null);
});

test('terminal, cancelling, queued runs are not eligible', () => {
  const runs = [
    run('done', 'codex', 'zcode', { status: 'done' }),
    run('cancel', 'codex', 'gemini', { cancelling: true }),
    run('queued', 'codex', 'gemini', { status: 'queued' }),
  ];
  for (const selectedId of ['done', 'cancel', 'queued', 'ghost']) assert.equal(plan(runs, selectedId), null);
  assert.equal(plan(chain), null);
  assert.equal(plan(chain, null), null);
});

test('stable seats, matching parents and explicit lineage before concurrency', () => {
  const siblings = parallel.map(r => ({...r, parentId:'same'}));
  for (const id of ['c','g']) {
    const seats = plan(siblings.toReversed(), id);
    assert.deepEqual(Array.from(seats.members), ['zcode','codex','gemini']);
    assert.deepEqual(Array.from(seats.ids), ['c','g']);
  }
  expectPlan('chain', [parallel[1], ...chain], 'a', ['a','b']);
  assert.equal(plan([parallel[1], ...chain], 'g'), null);
  expectPlan('parallel', [...chain, ...parallel], 'g', ['c','g']);
});

test('addresses alone never establish lineage, and a queued branch is not a worker', () => {
  for (const peer of [
    {...chain[1], parentId:null}, {...chain[1], to:'codex'}, {...parallel[1], position:2},
    {...parallel[1], status:'completed'}, {...parallel[1], cancelling:true},
  ]) assert.equal(plan([chain[0], peer], 'a'), null);
});

test('double launch only on two fresh visible starts, not on cold wake or refocus', async () => {
  vm.runInNewContext(await readFile(new URL('../src/handoff.js', import.meta.url), 'utf8'), sandbox);
  const now = Date.now();
  const pair = parallel.map(r => ({...r, at:new Date(now).toISOString()}));
  const {coStart} = sandbox.window.trioEnsemble;
  assert.equal(coStart([], pair, 'c', true, now), pair[1]);
  assert.equal(coStart(undefined, pair, 'c', true, now), null);
  assert.equal(coStart([pair[1]], pair, 'c', true, now), null);
  assert.equal(coStart([], pair, 'c', false, now), null);
  assert.equal(coStart([], pair, 'c', true, now + 10000), null);
});
