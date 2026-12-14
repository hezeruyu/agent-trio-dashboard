import {test} from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import {tmpdir} from 'node:os';
import { spawnSync } from 'node:child_process';
import {Script} from 'node:vm';

test('演示构建与当前脚本清单一致，合成数据独立于日志目录，保留授权和离线限制',t=>{
  const base=resolve(import.meta.dirname,'..');
  const dir=mkdtempSync(join(tmpdir(),'离线演示 '));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const demo=join(dir,'demo.html');
  const build=spawnSync(process.execPath,[join(base,'tools/build-demo.mjs'),demo],{
    cwd:dir,encoding:'utf8',windowsHide:true,timeout:15000,
    env:{...process.env,AGENT_TRIO_DASHBOARD_DIR:join(dir,'sensitive-test-path')},
  });
  assert.equal(build.status,0,build.stderr);
  const html=readFileSync(demo,'utf8');
  assert.doesNotMatch(html,/sensitive-test-path|<script[^>]+src=|<link rel="stylesheet"|@inject-offline-demo/i);
  assert.match(html,/Content-Security-Policy/);
  assert.match(html,/connect-src 'none'/);
  const example=html.split('<details class="history-entry demo-entry">')[1]?.split('</details>')[0];
  assert.ok(example?.includes('CrossPet 角色授权与署名') && example.includes('ZipZipPipe'));
  assert.match(html,/CC BY-NC-SA 4\.0/);
  assert.match(html,/window\.trioBundledArt=/);
  const script=html.match(/<script>([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);
  assert.match(script,/window\.trioOfflineDemo=/);
  new Script(script);
  const original=readFileSync(join(base,'index.html'),'utf8');
  for(const [,href] of original.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)){
    assert.ok(html.includes(readFileSync(join(base,href),'utf8')),href);
  }
  for(const [,src] of original.matchAll(/<script defer src="([^"]+)"/g)){
    const code=readFileSync(join(base,src),'utf8');
    assert.ok(script.includes(code),src);
  }
});
