import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {once} from 'node:events';
import {isUiFile,buildServer} from '../tools/live-server.mjs';

const root=resolve(import.meta.dirname,'..');
test('静态文件范围与页面依赖匹配，不接受意外落在界面目录下的日志或配置',()=>{
  for(const part of ['index.html',...readdirSync(join(root,'src')).map(name=>'src/'+name),
      ...readdirSync(join(root,'assets'),{recursive:true,withFileTypes:true})
        .filter(info=>info.isFile()).map(info=>join(info.parentPath,info.name).slice(root.length+1).replaceAll('\\','/'))]) {
    assert.ok(isUiFile(part),part);
  }
  for(const file of ['src/backup.js','src/settings.json','src/secrets.txt','src/.env','assets/history.jsonl',
      'assets/crosspet/gpt/config.json','work/live/log.jsonl','tools/start.mjs','tests/mock-home.mjs']) {
    assert.ok(!isUiFile(file),file);
  }
});

test('本机只读服务正常提供页面、许可证和脚本，回环响应限制跨来源读取',async t=>{
  const server=buildServer({});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await (await fetch(origin+'/')).text();
  assert.equal(page,readFileSync(join(root,'index.html'),'utf8'));
  for(const [,file] of page.matchAll(/(?:src|href)="((?:src|assets)\/[^"]+)"/g)) {
    const result=await fetch(origin+'/'+file,{method:'HEAD'});
    assert.equal(result.status,200,file);
    assert.equal(result.headers.get('cross-origin-resource-policy'),'same-origin');
    assert.equal(result.headers.get('x-content-type-options'),'nosniff');
  }
  assert.equal((await fetch(origin+'/tools/live-server.mjs')).status,404);
});
