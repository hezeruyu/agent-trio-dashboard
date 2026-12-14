import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,linkSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const windows = process.platform === 'win32';
const entries = ['Open-Dashboard.cmd','Setup-All.cmd'];

// Run the actual batch files against harmless entry modules, with no host profile or installer.
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'Trio launcher ! '));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'Agent Trio'), local=join(root,'Local Data');
  mkdirSync(join(repo,'tools'),{recursive:true});
  for(const file of [...entries,'tools/run-node.cmd'])
    copyFileSync(new URL('../'+file,import.meta.url),join(repo,file));
  for(const name of ['open-dashboard','setup-all'])
    writeFileSync(join(repo,'tools',name+'.mjs'),
      "import {basename} from 'node:path';console.log('ran:'+basename(import.meta.filename));process.exit(Number(process.env.TEST_EXIT||0));");
  const env={SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,Path:join(process.env.SystemRoot,'System32'),
    ProgramFiles:join(root,'Programs'),LOCALAPPDATA:local,TEMP:root,TMP:root};
  function launch(entry,extra={}) {
    const result=spawnSync(env.ComSpec,['/d','/c',entry],{
      cwd:repo,env:{...env,...extra},input:'\r\n',encoding:'utf8',windowsHide:true,timeout:15000
    });
    assert.ifError(result.error);
    return {code:result.status,output:result.stdout+result.stderr};
  }
  function install(dir) {
    mkdirSync(dir,{recursive:true});
    const target=join(dir,'node.exe');
    try { linkSync(process.execPath,target); }
    catch { copyFileSync(process.execPath,target); }
    return target;
  }
  return {launch,install,root,local};
}

test('Windows launchers explain missing Node and preserve a failing exit code',{skip:!windows},t=>{
  const {launch}=fixture(t);
  for(const entry of entries) {
    const {code,output}=launch(entry);
    assert.equal(code,1,output);
    assert.match(output,/Node\.js 24/);
    assert.match(output,/https:\/\/nodejs\.org/);
    assert.doesNotMatch(output,/ran:/);
  }
});

test('Windows launchers find a user ZIP and respect an explicit Node path',{skip:!windows},t=>{
  const {launch,install,root,local}=fixture(t);
  const zip=install(join(local,'Programs','node-'+process.version+'-win-x64'));
  for(const [entry,name] of [[entries[0],'open-dashboard'],[entries[1],'setup-all']]) {
    const {code,output}=launch(entry);
    assert.equal(code,0,output);
    assert.ok(output.includes(zip),output);
    assert.ok(output.includes('ran:'+name+'.mjs'),output);
  }
  const custom=install(join(root,'custom runtime'));
  const pinned=launch(entries[0],{AGENT_TRIO_NODE:custom,TEST_EXIT:'7'});
  assert.equal(pinned.code,7,pinned.output);
  assert.ok(pinned.output.includes(custom),pinned.output);
  const bad=launch(entries[1],{AGENT_TRIO_NODE:join(root,'missing','node.exe')});
  assert.equal(bad.code,1,bad.output);
  assert.match(bad.output,/AGENT_TRIO_NODE/);
  assert.doesNotMatch(bad.output,/ran:/);
});

// Exercise the actual two-version Windows setup when an older system Node is available.
test('an old system Node does not mask a user ZIP or a later PATH entry',{skip:!windows},t=>{
  const system=join(process.env.ProgramFiles,'nodejs');
  const probe=spawnSync(join(system,'node.exe'),['-p','process.versions.node'],{encoding:'utf8',windowsHide:true});
  if(probe.status!==0 || Number(probe.stdout.split('.')[0])>=24)
    return t.skip('requires a pre-24 system Node');
  const {launch,install,root,local}=fixture(t);
  const Path=system+';'+join(process.env.SystemRoot,'System32');
  const missing=launch(entries[0],{Path});
  assert.equal(missing.code,1,missing.output);
  assert.match(missing.output,/Node\.js 24/);
  const extra=join(root,'other node');
  const later=install(extra);
  const fallback=launch(entries[0],{Path:Path+';'+extra});
  assert.equal(fallback.code,0,fallback.output);
  assert.ok(fallback.output.includes(later),fallback.output);
  const zip=install(join(local,'Programs','node-'+process.version+'-win-x64'));
  for(const entry of entries) {
    const result=launch(entry,{Path});
    assert.equal(result.code,0,result.output);
    assert.ok(result.output.includes(zip),result.output);
  }
});
