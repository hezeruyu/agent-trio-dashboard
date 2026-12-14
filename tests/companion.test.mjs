import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(new URL('../src/companion.js', import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(src, sandbox);
const next = sandbox.window.trioCompanion.next;
const init = () => ({ view: 'mini', auto: true, busy: false });
const run = (events, state = init()) => events.reduce((s, e) => next(s, e), state);
const eq = (s, view, auto, busy) =>
  assert.deepEqual([s.view, s.auto, s.busy], [view, auto, busy]);
test('new expands to stage and marks busy unless full', () => {
  eq(next(init(), 'new'), 'stage', true, true);
  eq(run(['new', 'new']), 'stage', true, true);
  eq(run(['full', 'new']), 'full', true, true);
});
test('idle leaves stage for mini but keeps manual full', () => {
  eq(run(['new', 'idle']), 'mini', true, false);
  eq(run(['full', 'idle', 'new', 'idle']), 'full', true, false);
});
test('mini and full force views without changing auto or busy', () => {
  eq(next(init(), 'full'), 'full', true, false);
  const busy = run(['new']);
  eq(next(busy, 'full'), 'full', true, true);
  eq(next(next(busy, 'full'), 'mini'), 'mini', true, true);
  eq(next(run(['toggle']), 'full'), 'full', false, false);
});
test('toggle flips auto only', () => {
  const paused = next(run(['new']), 'toggle');
  eq(paused, 'stage', false, true);
  eq(next(paused, 'toggle'), 'stage', true, true);
});
test('paused dispatch never auto expands', () => {
  eq(run(['toggle', 'new']), 'mini', false, true);
  eq(run(['toggle', 'new', 'idle']), 'mini', false, false);
  eq(run(['new', 'toggle', 'idle']), 'stage', false, false);
});
test('collapsing while busy reopens on the next dispatch', () => {
  eq(run(['new', 'mini']), 'mini', true, true);
  eq(run(['new', 'mini', 'new']), 'stage', true, true);
  eq(run(['new', 'mini', 'idle']), 'mini', true, false);
});
test('unknown events and input state are stable', () => {
  eq(next(run(['new', 'mini']), 'bogus'), 'mini', true, true);
  eq(run(['idle']), 'mini', true, false);
  const s = init();
  next(s, 'new');
  eq(s, 'mini', true, false);
});
