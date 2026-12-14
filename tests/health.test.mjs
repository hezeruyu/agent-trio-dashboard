import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { createHealth } from '../tools/health.mjs';
import { buildServer } from '../tools/live-server.mjs';
import { mockHome } from './mock-home.mjs';

test('并发检查合并，只返回白名单状态，下一次手动检查重新运行',async()=>{
  let n=0;
  const check=createHealth({check:async()=>{
    n++;
    return {codex:{status:'check-login',detail:'private'},zcode:{status:'secret'},other:'token'};
  }});
  const [a,b]=await Promise.all([check(),check()]);
  assert.equal(n,1);
  assert.deepEqual(a,b);
  assert.deepEqual(a.backends,{codex:'check-login',zcode:'probe-failed',gemini:'probe-failed'});
  assert.deepEqual(Object.keys(a),['checkedAt','backends']);
  await check();
  assert.equal(n,2);
});
test('健康检查需要工作区授权和同源操作，失败信息不回显',async t=>{
  let n=0;
  const server=buildServer({},true,{key:'temp',health:async()=>{ n++; throw Error('private'); }});
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const send=headers=>fetch(origin+'/api/health',{method:'POST',headers});
  const headers={origin,'x-trio-action':'health'};
  assert.equal((await send(headers)).status,403);
  headers['x-trio-key']='temp';
  assert.equal((await send({...headers,origin:''})).status,403);
  assert.equal(n,0);
  const response=await send(headers);
  assert.equal(response.status,503);
  assert.equal(n,1);
  assert.deepEqual(await response.json(),{error:'doctor unavailable'});
});
test('使用三套离线替身运行 Skill doctor，不产生模型任务', {skip:!process.env.TRIO_TEST_ENTRY},async t=>{
  const fixture=mockHome(resolve(process.env.TRIO_TEST_ENTRY));
  t.after(fixture.dispose);
  const result=await createHealth({env:fixture.env})();
  assert.deepEqual(result.backends,{codex:'ready',zcode:'ready',gemini:'cli-ready'});
});

import {createCatalog} from '../tools/health.mjs';
test('模型列表只返回合规且已启用的 ID，不带供应商说明或内部配置',async()=>{
  let reads=0;
  const catalog=createCatalog({read:async()=>{
    reads++;
    return [
      {providerId:'demo',modelId:'alpha',enabled:true,config:{details:'PRIVATE'}},
      {providerId:'demo',modelId:'alpha',enabled:true},
      {providerId:'off',modelId:'alpha',enabled:false},
      {providerId:'demo',modelId:'invalid model',enabled:true},
      {providerId:'demo',modelId:'sk-0123456789012345',enabled:true},
      {providerId:'demo',modelId:'family/large',enabled:true},
    ];
  }});
  const [first,last]=await Promise.all([catalog('zcode'),catalog('zcode')]);
  assert.equal(reads,1);
  assert.deepEqual(first,last);
  assert.deepEqual(first,{target:'zcode',models:['demo/alpha','demo/family/large'],truncated:false});
  await assert.rejects(catalog('gemini'));
  assert.equal(reads,1);
});
test('通过配套 Skill 读取模拟 Codex 和 ZCode 结构化目录', {skip:!process.env.TRIO_TEST_ENTRY},async t=>{
  const fixture=mockHome(resolve(process.env.TRIO_TEST_ENTRY));
  t.after(fixture.dispose);
  const catalog=createCatalog({env:fixture.env});
  assert.deepEqual((await catalog('codex')).models,['offline-codex']);
  assert.deepEqual((await catalog('zcode')).models,['mock/offline']);
});
