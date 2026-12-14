import test from 'node:test';
import assert from 'node:assert/strict';
import identity from '../src/identity.js';
const {identify,participant}=identity;
test('角色跟随模型，执行客户端可以不变',()=>{
  for(const [id,art] of [['custom/deepseek-v4.1-flash','deepseek'],['MiniMax-M4','minimax'],['kimi-k3.1-pro','kimi'],['gpt-6.2-sol','gpt'],['gpt-6.3-astra','gpt'],['gemini-3-pro','gemini']]){
    const run={from:'codex',to:'zcode',requestedModel:id};
    assert.equal(participant('zcode',run,[]).art,art);
    assert.equal(identify(run).source,'请求模型');
  }
});
test('实报优先，旧记录和请求回退不冒充实报',()=>{
  const run={requestedModel:'deepseek-v4',modelId:'MiniMax-M4',modelSource:'reported'};
  assert.equal(identify(run).art,'minimax');
  assert.match(identify(run).detail,/实际模型.*MiniMax.*请求 deepseek/);
  assert.equal(identify({modelId:'kimi'}).source,'记录模型');
  assert.equal(identify({modelId:'kimi',modelSource:'requested'}).source,'请求模型');
  for(const modelId of ['','my-deepseek','other/vendor','../../asset.png']){
    assert.equal(participant('zcode',{to:'zcode',modelId},[]).art,'unknown');
  }
});
test('中转方只继承对应父任务的模型',()=>{
  const run={from:'zcode',to:'gemini',parentId:'a',modelId:'gemini'};
  const rows=[{id:'b',to:'zcode',modelId:'deepseek'}, {id:'a',to:'zcode',modelId:'kimi'}];
  assert.equal(participant('zcode',run,rows).art,'kimi');
  assert.equal(participant('gemini',run,rows).art,'gemini');
  assert.equal(participant('zcode',run,rows.slice(0,1)).art,'unknown');
});
