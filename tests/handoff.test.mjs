import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const sandbox = { window: {} };
vm.runInNewContext(readFileSync(new URL("../src/handoff.js", import.meta.url), "utf8"), sandbox);
const decide = sandbox.window.trioHandoff.decide;
const NOW = Date.parse("2026-01-01T00:00:00.000Z");
const at = (ms) => new Date(NOW + ms).toISOString();
const snap = (patch = {}) => ({ id: "job", status: "running", at: at(0), position: 0, cancelling: false, ...patch });
const run = (previous, current, { visible = true, now = NOW } = {}) => decide({ previous, current, visible, now });

test("first fresh active task dispatches", () => {
  for (const status of ["queued", "running"])
    for (const position of [-2, 0])
      assert.equal(run(null, snap({ status, position })), "dispatch");
});

test("active freshness boundaries", () => {
  for (const [offset, expected] of [[1000, "dispatch"], [-8999, "dispatch"], [1001, null], [-9000, null]])
    assert.equal(run(null, snap({ at: at(offset) })), expected);
});

test("hidden, missing, inactive, non-front, cancelling and stale tasks do not dispatch", () => {
  assert.equal(run(null, snap(), { visible: false }), null);
  assert.equal(run(snap(), snap({ status: "completed", finishedAt: at(0) }), { visible: false }), null);
  assert.equal(run(snap(), null), null);
  for (const status of ["completed", "failed", "interrupted", "cancelled"])
    assert.equal(run(null, snap({ status })), null);
  assert.equal(run(null, snap({ position: 1 })), null);
  assert.equal(run(null, snap({ cancelling: true })), null);
  assert.equal(run(null, snap({ at: at(-9000) })), null);
});

test("fresh terminal transitions map to return, trouble or cancelled", () => {
  for (const [status, expected] of [["completed", "return"], ["failed", "trouble"], ["interrupted", "trouble"], ["cancelled", "cancelled"]])
    assert.equal(run(snap(), snap({ status, finishedAt: at(0) })), expected);
  assert.equal(run(snap({ status: "queued" }), snap({ status: "completed", finishedAt: at(-8999) })), "return");
  assert.equal(run(snap(), snap({ status: "completed", finishedAt: at(1000) })), "return");
});

test("terminal freshness uses finishedAt then updatedAt", () => {
  assert.equal(run(snap(), snap({ status: "completed", finishedAt: at(0), updatedAt: at(-9000) })), "return");
  assert.equal(run(snap(), snap({ status: "failed", updatedAt: at(0) })), "trouble");
  assert.equal(run(snap(), snap({ status: "completed", finishedAt: at(-9000), updatedAt: at(0) })), null);
  assert.equal(run(snap(), snap({ status: "cancelled", finishedAt: at(-9000) })), null);
  assert.equal(run(snap(), snap({ status: "interrupted", updatedAt: at(9000) })), null);
});

test("duplicate, continued and cross-id snapshots are ignored", () => {
  const active = snap();
  const done = snap({ status: "completed", finishedAt: at(0) });
  assert.equal(run(active, active), null);
  assert.equal(run(done, done), null);
  assert.equal(run(snap({ status: "queued" }), snap({ status: "running" })), null);
  assert.equal(run(snap({ id: "a" }), snap({ id: "b", status: "completed", finishedAt: at(0) })), null);
  assert.equal(run(snap({ status: "failed", finishedAt: at(0) }), snap({ status: "completed", finishedAt: at(0) })), null);
});

test('letters launch on the inside, stay in the room and return on a higher arc', () => {
  const { arc } = sandbox.window.trioHandoff;
  for (const width of [320, 760, 1340]) {
    const room = { left: 40, top: 85, width, height: 360 };
    const a = { left: 40 + width * .06, top: 95, width: width * .4, height: 250 };
    const b = { ...a, left: 40 + width * .54 };
    const positions = frames => Array.from(frames, frame => {
      const [,x,y] = frame.transform.match(/^translate\(([0-9.]+)%, ([0-9.]+)%\)/);
      assert.ok(+x > 0 && +x < 100 && +y > 0 && +y < 100);
      return [+x, +y];
    });
    const outbound = positions(arc(room, a, b, false));
    const inbound = positions(arc(room, b, a, true));
    assert.deepEqual(outbound[0], inbound.at(-1));
    assert.deepEqual(outbound.at(-1), inbound[0]);
    assert.ok(outbound[0][0] < outbound.at(-1)[0]);
    const peak = path => Math.min(...path.map(point => point[1]));
    assert.ok(peak(inbound) < peak(outbound));
  }
});

test('a waiting queue entry only launches on a confirmed fresh start', () => {
  const queued = snap({status:'queued', position:2});
  assert.equal(run(queued, snap({startedAt:at(0)})), 'dispatch');
  assert.equal(run(queued, snap({startedAt:at(-9000)})), null);
  assert.equal(run(queued, snap({startedAt:at(0), cancelling:true})), null);
  assert.equal(run(queued, snap()), null);
});

test('a short approach keeps hands apart and the sender centred during a split', () => {
  const {approach, arc} = sandbox.window.trioHandoff;
  for (const width of [320, 780, 1400]) {
    const room = {left:0, top:0, width, height:360};
    for (const seats of [2, 3]) {
      const slot = width / seats;
      const box = i => ({left:i * slot, width:slot * .91, top:54, height:218});
      for (const [from,to] of seats === 2 ? [[0,1],[1,0]] : [[1,0],[1,2]]) {
        const a = box(from), b = box(to);
        const steps = approach(a,b,seats===3);
        assert.equal(steps.send === 0, seats === 3);
        assert.ok(steps.receive > 0 && steps.receive <= .14);
        const frames = arc(room,a,b,false,steps);
        const x = frames.map(frame => parseFloat(frame.transform.slice(10)));
        assert.ok(x.every((n,i) => n > 0 && n < 100 && (!i || (n-x[i-1])*(to-from)>0)));
        assert.ok(Math.abs(x[1]-x[0]) < Math.abs(x[16]-x[15]));
        assert.equal(frames[0].opacity,0);
        assert.equal(frames.at(-1).opacity,0);
      }
    }
  }
});

test('a detached seat cannot produce a non-finite stride', () => {
  const {approach} = sandbox.window.trioHandoff;
  const step = approach({left:0,width:0}, {left:200,width:100});
  assert.equal(step.send,0);
  assert.equal(step.receive,0);
});
