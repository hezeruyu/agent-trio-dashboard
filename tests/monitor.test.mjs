import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _internals } from '../tools/live-store.mjs';
const {parseWindowsSnapshot,checkProcessAlive,descendantPids,ProcessSnapshot}=_internals;
test('解析 Windows 创建时间并排除早于父进程的复用 PID',()=>{
  const tree=parseWindowsSnapshot([
    '101|1|2026-12-12T15:00:00.1234567Z',
    '102|101|2026-12-12T15:00:01.1234567Z',
    '103|101|2026-12-12T14:59:55.1234567Z',
    '104|102|2026-12-12T15:00:03.0000000Z',
    'not a process',
  ].join('\r\n'));
  assert.equal(tree.procs.size,4);
  assert.deepEqual(descendantPids(101,tree),[{pid:102,depth:1},{pid:104,depth:2}]);
  const at=Date.parse('2026-12-12T15:00:00.123Z');
  const run={process:{pid:101,atMs:at},dispatch:{atMs:at-10}};
  const memo={};
  assert.equal(checkProcessAlive(run,{...tree,capturedAt:at-1},memo),'unknown');
  assert.equal(checkProcessAlive(run,{...tree,capturedAt:at+1},memo),'alive');
  tree.procs.get(101).createdAt+=1000;
  assert.equal(checkProcessAlive(run,{...tree,capturedAt:at+1001},memo),'dead');
});
test('快照不可用时，存在的 PID 不能作为特定任务仍在运行的证据',()=>{
  assert.equal(checkProcessAlive({process:{pid:process.pid}},null,{}),'unknown');
});
test('多页面并发只启动一次进程查询，连续失败有退避，恢复后重新读数',async()=>{
  let count=0;
  const snap=new ProcessSnapshot();
  snap.warned=true;
  snap.read=async()=>{count++;throw Error('unavailable');};
  assert.deepEqual(await Promise.all([snap.ensure(),snap.ensure()]),[null,null]);
  assert.equal(await snap.ensure(),null);
  assert.equal(count,1);
  snap.read=async()=>{ count++;return parseWindowsSnapshot('123|1|2026-01-02T00:00:00.000Z'); };
  snap.retryAt=0;
  const available=await snap.ensure();
  assert.ok(available.procs.has(123));
  assert.equal(count,2);
});
