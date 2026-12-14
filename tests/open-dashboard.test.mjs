import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare} from '../tools/open-dashboard.mjs';

test('opening a current copy never reinstalls, stale local sources trigger one update',async()=>{
  let called=0;
  const info={enabled:true,entry:'known',current:true};
  const setup={info,current:i=>i.current,running:()=>false,install(){called++;return {...info,current:true};}};
  assert.equal(await prepare(setup),'open');
  assert.equal(called,0);
  info.current=false;
  assert.equal(await prepare(setup),'updated');
  assert.equal(called,1);
  await assert.rejects(prepare({...setup,running:()=>true}),/托盘/);
  assert.equal(called,1);
});
test('first use needs consent and installation must verify',async()=>{
  const setup={info:{},current:()=>false,ask:async()=>'',running:()=>false,install:()=>({})};
  assert.equal(await prepare(setup),'cancel');
  await assert.rejects(prepare({...setup,ask:async()=>'y'}),/校验/);
  await assert.rejects(prepare({...setup,info:{invalid:true}}),/异常/);
});
