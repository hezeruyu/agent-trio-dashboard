import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../src/window-focus.js', import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox);
const choose = sandbox.window.trioWindowFocus.choose;
const NOW = Date.parse('2026-01-01T00:00:00.000Z');
const U = n => `00000000-0000-4000-8000-00000000000${n}`;
const AT = ms => new Date(NOW - ms).toISOString();
const run = o => ({ id: U(1), status: 'running', at: AT(0), position: 0, ...o });
const call = (wakeId, runs, visible = true, now = NOW) => choose({ wakeId, runs, visible, now });
const expect = (r, w) => w === null ? assert.equal(r, null) : [assert.equal(r?.id, w.id), assert.equal(r?.action, w.action)];

test('selects the specified run among parallel runs', () => {
  const runs = [run({ id: U(1), position: 1 }), run({ id: U(2) }), run({ id: U(3), status: 'queued' }), run({ id: U(4), status: 'completed' })];
  expect(call(U(2), runs), { id: U(2), action: 'dispatch' });
  expect(call(U(3), runs), { id: U(3), action: 'dispatch' });
  expect(call(U(4), runs), { id: U(4), action: 'receipt' });
  expect(call(U(1), runs), null);
  expect(call(U(9), runs), null);
});

test('rejects missing, invalid or invisible wake ids', () => {
  const runs = [run({ id: U(1), status: 'completed' }), run({ id: 'not-a-uuid', status: 'completed' })];
  expect(call(U(1), runs, false), null);
  expect(call(undefined, runs), null);
  expect(call('', runs), null);
  expect(call('not-a-uuid', runs), null);
  expect(call(U(2), runs), null);
  expect(call(U(1), []), null);
});

test('enforces the -1000ms to 20000ms window', () => {
  for (const [delta, action] of [[-1001, null], [-1000, 'dispatch'], [0, 'dispatch'], [19999, 'dispatch'], [20000, null], [60000, null]]) {
    const id = U(1);
    expect(call(id, [run({ id, at: AT(delta) })]), action && { id, action });
  }
});

test('handles positions, cancellation and quick terminal finishes', () => {
  for (const position of [0, -3, undefined, null]) {
    const id = U(1);
    expect(call(id, [run({ id, position })]), { id, action: 'dispatch' });
  }
  for (const status of ['completed', 'failed', 'cancelled', 'interrupted']) {
    const id = U(1);
    expect(call(id, [run({ id, status, position: 4 })]), { id, action: 'receipt' });
  }
  const id = U(1);
  expect(call(id, [run({ id, status: 'queued', position: 2 })]), null);
  expect(call(id, [run({ id, cancelling: true })]), null);
  expect(call(id, [run({ id, position: -1, status: 'running', cancelling: true })]), null);
});

test('a minimized window can receive a snapshot before restoration without losing the dispatch', () => {
  const wakes = sandbox.window.trioWindowFocus.tracker();
  const runs = [run()];
  assert.equal(wakes.next({runs}, false, NOW), null);
  expect(wakes.next({wakeId:U(1), runs}, true, NOW), {id:U(1), action:'dispatch'});
  wakes.started(U(1));
  assert.equal(wakes.next({wakeId:U(1), runs}, true, NOW), null);
  const nextRuns = [run({id:U(2)})];
  assert.equal(wakes.next({wakeId:U(2), runs:nextRuns}, false, NOW), null);
  expect(wakes.next({runs:nextRuns}, true, NOW), {id:U(2), action:'dispatch'});
  assert.equal(wakes.next({runs:nextRuns}, true, NOW), null);
});
