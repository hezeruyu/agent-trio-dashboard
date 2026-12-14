import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseLaunch,projectRoot } from '../tools/start.mjs';
const choose=(...answers)=>chooseLaunch({print:()=>{},entry:import.meta.filename,history:'history',ask:()=>answers.shift()});
test('启动菜单只读、演练和退出不启用派单',async()=>{
  assert.equal(await choose(''),null);
  assert.deepEqual(await choose('1'),{allowCancel:false,port:0});
  assert.deepEqual(await choose('2'),{practice:true});
  await assert.rejects(choose('other'));
});
test('拖放中文与特殊字符路径，必须显式确认后启用派单',async t=>{
  const path=mkdtempSync(join(tmpdir(),'仓库 & (test) ! '));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  assert.equal(await choose('3',path,'no'),null);
  const answer=await choose('3','"'+path+'"','YES');
  assert.equal(answer.root,realpathSync(path));
  assert.equal(answer.allowCancel,true);
  assert.equal(answer.port,0);
  for(const value of ['.','',import.meta.filename,join(path,'missing')]) assert.throws(()=>projectRoot(value));
});
