import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,readdirSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {mockHome} from './mock-home.mjs';
import {configureDesktop,setDesktop} from '../tools/desktop.mjs';
import {desktopProfile,dashboardDirectory,observerDirectory} from '../tools/profile.mjs';

function fixture(t) {
  const entry=resolve(process.env.TRIO_TEST_ENTRY || join(import.meta.dirname,'../../agent-trio/scripts/trio.mjs'));
  const x=mockHome(entry);
  t.after(x.dispose);
  delete x.env.AGENT_TRIO_MONITOR;
  delete x.env.AGENT_TRIO_DASHBOARD_DIR;
  const invoke=wrapped=>{
    const args=wrapped?[resolve(import.meta.dirname,'../tools/dispatch.mjs')]:[entry,'exec','--json'];
    args.push('--title','demo','--from','codex','--target','gemini','--prompt-stdin');
    const r=spawnSync(process.execPath,args,{env:x.env,cwd:x.home,input:'PRIVATE-PROMPT',encoding:'utf8',timeout:15000});
    assert.equal(r.status,0,r.stderr);
  };
  return {...x,invoke,entry};
}
test('初始不写用户目录，菜单需要明确确认，关闭保留日志',async t=>{
  const {home}=fixture(t);
  const ask=answer=>configureDesktop({home,env:{},ask:()=>answer,print:()=>{}});
  const before=await ask('');
  assert.equal(before.enabled,false);
  assert.equal(existsSync(before.base),false);
  const linked=await ask('YES');
  assert.equal(linked.enabled,true);
  writeFileSync(join(linked.history,'keep.txt'),'keep');
  assert.equal((await ask('no')).enabled,true);
  assert.equal((await ask('YES')).enabled,false);
  assert.equal(readFileSync(join(linked.history,'keep.txt'),'utf8'),'keep');
});
test('链接仅选择固定目录，不变更已有手动设置，显式关闭优先',t=>{
  const {home,dir}=fixture(t);
  const variables={AGENT_TRIO_DASHBOARD_DIR:dir};
  assert.equal(observerDirectory({},home),null);
  assert.equal(dashboardDirectory(dir,{},home),dir);
  const info=setDesktop(true,home);
  assert.equal(dashboardDirectory(dir,{},home),info.history);
  assert.equal(observerDirectory({},home),info.history);
  assert.equal(observerDirectory(variables,home),null);
  assert.equal(observerDirectory({...variables,AGENT_TRIO_MONITOR:'1'},home),dir);
  assert.equal(observerDirectory({AGENT_TRIO_MONITOR:'0'},home),null);
  assert.equal(dashboardDirectory('other',variables,home),dir);
});
test('非法关联文件不可用，开关不会覆盖或删除用户文件',t=>{
  const {home}=fixture(t);
  const info=desktopProfile(home);
  mkdirSync(info.base);
  writeFileSync(info.marker,'LOCAL CONTENT');
  assert.equal(observerDirectory({},home),null);
  assert.throws(()=>setDesktop(true,home));
  assert.throws(()=>setDesktop(false,home));
  assert.equal(readFileSync(info.marker,'utf8'),'LOCAL CONTENT');
});
test('全新进程无需环境变量即可关联，直接调用只有元数据，封装调用只写一次',t=>{
  const {home,invoke,env,entry}=fixture(t);
  assert.deepEqual(readFileSync(resolve(entry,'../profile.mjs')),readFileSync(resolve(import.meta.dirname,'../tools/profile.mjs')));
  invoke(false);
  const info=desktopProfile(home);
  assert.equal(existsSync(info.base),false);
  setDesktop(true,home);
  invoke(false);
  const [name]=readdirSync(info.history);
  const log=readFileSync(join(info.history,name),'utf8');
  assert.doesNotMatch(log,/MOCK-ANSWER|PRIVATE-PROMPT/);
  assert.ok(log.includes('"metadataOnly":true'));
  invoke(true);
  assert.equal(readdirSync(info.history).length,2);
  env.AGENT_TRIO_MONITOR='0';
  invoke(false);
  assert.equal(readdirSync(info.history).length,2);
  delete env.AGENT_TRIO_MONITOR;
  setDesktop(false,home);
  invoke(false);
  assert.equal(readdirSync(info.history).length,2);
});
