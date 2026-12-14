import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createLiveStore } from '../tools/live-store.mjs';

test('dispatch → real Trio CLI → simulated ZCode stdio → history', { skip: !process.env.TRIO_TEST_ENTRY }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'Trio 测试 '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  for (const d of ['resources/glm', 'resources/config/provider', '.zcode/v2']) mkdirSync(join(dir, d), {recursive:true});
  writeFileSync(join(dir, 'resources/config/provider/zcode-builtin.json'), '{}');
  writeFileSync(join(dir, '.zcode/v2/provider_config.json'), JSON.stringify({config: {
    providerConfigRules: {providerRules: [{providerId: 'mock', config: {modelOrder: ['local-test']}}]},
  }}));
  writeFileSync(join(dir, 'resources/glm/zcode.cjs'), `
    const sessionId = 'sess_offline';
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      let result = {};
      if(method==='session/create') {
        if(params.mode!=='plan') process.exit(2);
        result={session:{id:sessionId}, messages:[]};
      }
      if(method==='session/send') console.log(JSON.stringify({method:'state.updated',params:{sessionId,reason:'prompt_completed'}}));
      if(method==='session/read') result={messages:[{info:{role:'assistant'},parts:[{type:'text', text:'已检查项目说明，建议补充 Windows 安装步骤。'}]}]};
      console.log(JSON.stringify({id,result}));
    });
  `);
  const run = spawnSync(process.execPath,[resolve(import.meta.dirname,'../tools/dispatch.mjs'), '--title','检查项目说明','--permission-mode','plan','--prompt-stdin','--timeout','5'],{
    cwd:dir, input:'PRIVATE', encoding:'utf8', timeout:20000,
    env:{HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,APPDATA:dir,TEMP:dir,TMP:dir,
      ...(process.env.SystemRoot && {SystemRoot:process.env.SystemRoot}),
      AGENT_TRIO_ENTRY:resolve(process.env.TRIO_TEST_ENTRY),ZCODE_INSTALL_DIR:dir, AGENT_TRIO_DASHBOARD_DIR:dir}
  });
  assert.equal(run.status,0,run.stderr);
  const store = createLiveStore({dir, dbPath:join(dir,'unused.db')});
  const [r] = (await store.snapshot()).runs;
  store.close();
  assert.equal(r.status,'completed');
  assert.equal(r.sessionId,'sess_offline');
  assert.equal(r.permissionMode,'plan');
  assert.equal(r.modelId,'local-test');
  assert.match(r.response,/Windows/);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
});
