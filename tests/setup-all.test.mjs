import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {install,setupAll} from '../tools/setup-all.mjs';
import {ensureSkill} from '../tools/paired-skill.mjs';

function scenario(overrides={}) {
  const calls=[];
  const options={info:{},current:()=>false,running:()=>false,ask:async()=>' y ',print:()=>{},
    source:()=>{calls.push('source');return 'skill';},
    syncHosts:dir=>calls.push(dir),installWindow:()=>calls.push('build'),
    shortcut:()=>calls.push('shortcut'),open:()=>calls.push('open')};
  return {calls,run:()=>setupAll({...options,...overrides})};
}

test('empty confirmation does not fetch, install or launch',async()=>{
  const {run,calls}=scenario({ask:async()=>''});
  assert.equal(await run(),'cancel');
  assert.deepEqual(calls,[]);
});

test('first setup checks the Skill before building and opening the desktop',async()=>{
  const {run,calls}=scenario();
  await run();
  assert.deepEqual(calls,['source','skill','build','shortcut','open']);
});

test('repeat setup still checks all hosts, without rebuilding an up-to-date window',async()=>{
  const {run,calls}=scenario({current:()=>true,running:()=>true});
  assert.equal(await run(),'current');
  assert.deepEqual(calls,['source','skill','shortcut','open']);
});

test('failed installs create no link, an unavailable Desktop still allows launch',async()=>{
  const failed=scenario({installWindow:()=>{throw Error('failed');}});
  await assert.rejects(failed.run,/failed/);
  assert.deepEqual(failed.calls,['source','skill']);
  const messages=[];
  const ok=scenario({shortcut:()=>{throw Error('denied');},print:m=>messages.push(m)});
  await ok.run();
  assert.deepEqual(ok.calls,['source','skill','build','open']);
  assert.ok(messages.some(m=>m.includes('Open-Dashboard.cmd')));
});

test('an active outdated tray or invalid config blocks updates before sync',async()=>{
  for(const options of [{running:()=>true},{info:{invalid:true}}]) {
    const {run,calls}=scenario(options);
    await assert.rejects(run);
    assert.deepEqual(calls,[]);
  }
});

test('host conflicts stop the installation before enabling the window',async()=>{
  const {run,calls}=scenario({syncHosts:()=>{throw Error('conflict');}});
  await assert.rejects(run,/conflict/);
  assert.deepEqual(calls,['source']);
});

test('only unavailable dependencies permit the Edge fallback',()=>{
  const save=(_on,_dir,native)=>{
    if(native)throw Object.assign(Error('offline'),{code:'SDK_DOWNLOAD_FAILED'});
    return {entry:'wake.mjs',enabled:true};
  };
  assert.equal(install({save,edge:()=>true,verify:(info,options)=>info.enabled && options.allowEdge}),'edge');
  assert.throws(()=>install({save,edge:()=>false}),/offline/);
  assert.throws(()=>install({save:()=>{throw Error('SHA-256');},edge:()=>true}),/SHA-256/);
  assert.throws(()=>install({save:()=>({}),verify:()=>false,edge:()=>true}),/校验失败/);
});

test('never replace a modified sibling or promote a corrupt download',t=>{
  const parent=mkdtempSync(join(tmpdir(),'trio-pair-'));
  t.after(()=>rmSync(parent,{recursive:true,force:true}));
  assert.throws(()=>ensureSkill(parent,dir=>dir),/SHA-256/);
  assert.deepEqual(readdirSync(parent),[]);
  const dir=join(parent,'agent-trio');
  mkdirSync(dir);
  writeFileSync(join(dir,'SKILL.md'),'local edits');
  assert.throws(()=>ensureSkill(parent,()=>assert.fail('unexpected fetch')),/保留原目录/);
  assert.equal(readFileSync(join(dir,'SKILL.md'),'utf8'),'local edits');
});

test('Windows launchers use CRLF even in a source archive',()=>{
  for(const file of ['Setup-All.cmd','Open-Dashboard.cmd','tools/run-node.cmd']) {
    const contents=readFileSync(new URL('../'+file,import.meta.url),'utf8');
    assert.match(contents,/^@echo off\r\n/i);
    assert.doesNotMatch(contents,/(?<!\r)\n/);
  }
});
