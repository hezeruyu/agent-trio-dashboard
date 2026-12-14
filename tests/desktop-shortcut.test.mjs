import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {ensureShortcut} from '../tools/desktop-shortcut.mjs';

test('both headers use the transparent mark and the ICO contains alpha at tray and desktop sizes',()=>{
  const read=file=>readFileSync(new URL('../'+file,import.meta.url));
  const html=read('index.html').toString();
  assert.equal(html.match(/class="trio-mark" src="assets\/agent-trio\.svg"/g)?.length,2);
  assert.doesNotMatch(read('assets/agent-trio.svg').toString(),/<rect\b|<image\b/);
  const ico=read('native/agent-trio.ico');
  assert.equal(ico.readUInt16LE(2),1);
  const sizes=new Set();
  for(let i=0;i<ico.readUInt16LE(4);i++) {
    const entry=6+16*i, n=ico[entry]||256, start=ico.readUInt32LE(entry+12);
    sizes.add(n);
    assert.equal(ico[entry+1]||256,n);
    assert.equal(ico.readUInt16LE(entry+6),32);
    assert.ok(start+ico.readUInt32LE(entry+8)<=ico.length);
    if(n===16 || n===32) {
      const alpha=(x,y)=>ico[start+40+4*(y*n+x)+3];
      assert.equal(alpha(0,0),0);
      assert.equal(alpha(n/2,n/2),0);
      assert.ok(Array.from({length:n},(_,y)=>alpha(n/2,y)).includes(255));
    }
  }
  for(const n of [16,24,32,48,64,128,256]) assert.ok(sizes.has(n));
});

test('redirected desktop, spaces, collisions and repeat setup',{skip:process.platform!=='win32'},t=>{
  const base=mkdtempSync(join(tmpdir(),"Trio & 测试 ' "));
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const desktop=join(base,'云 Desktop'),root=resolve(import.meta.dirname,'..');
  mkdirSync(desktop);
  const other=join(desktop,'Agent Trio Dashboard.lnk');
  writeFileSync(other,'unrelated');
  const link=ensureShortcut({desktop,root});
  assert.equal(link,join(desktop,'Agent Trio Dashboard (2).lnk'));
  assert.equal(readFileSync(other,'utf8'),'unrelated');
  const original=readFileSync(link);
  unlinkSync(other);
  assert.equal(ensureShortcut({desktop,root}),link);
  assert.deepEqual(readFileSync(link),original);
  assert.equal(readdirSync(desktop).length,1);
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const fields=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',`
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    (New-Object -ComObject WScript.Shell).CreateShortcut($env:CHECK_LINK) |
      Select-Object TargetPath,Arguments,WorkingDirectory,IconLocation | ConvertTo-Json`],
    {windowsHide:true,encoding:'utf8',env:{...process.env,CHECK_LINK:link}});
  const data=JSON.parse(fields);
  assert.equal(data.TargetPath,join(root,'Open-Dashboard.cmd'));
  assert.equal(data.WorkingDirectory,root);
  assert.equal(data.Arguments,'');
  assert.equal(data.IconLocation.replace(/,\s*0$/,''),join(root,'native','agent-trio.ico'));
});
