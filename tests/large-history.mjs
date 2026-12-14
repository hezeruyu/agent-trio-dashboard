// Synthetic CJK stress test. Run with node --expose-gc --max-old-space-size=128 tests/large-history.mjs
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createLiveStore} from '../tools/live-store.mjs';
const dir=mkdtempSync(join(tmpdir(),'Trio 长回复 '));
const store=createLiveStore({dir,dbPath:join(dir,'unused.db'),historyLimit:200});
const rows=60, chars=500000;
const report={node:process.version,platform:process.platform,rows,chars,sourceBytes:0,pages:0,maxRows:0,maxPageBytes:0,heapSampleMiB:0};
const round=n=>Math.round(n*10)/10;
try {
  for(let i=0;i<rows;i++){
    const id=randomUUID();
    const line=(kind,data)=>JSON.stringify({kind,id,version:1,at:new Date(1e12+i).toISOString(),...data})+'\n';
    const response='长'.repeat(chars-2)+String(i).padStart(2,'0');
    const data=line('dispatch',{from:'codex',to:'zcode',title:'记录 '+i})+line('result',{ok:true,response});
    writeFileSync(join(dir,id+'.jsonl'),data);
    report.sourceBytes+=Buffer.byteLength(data);
  }
  global.gc?.();
  const start=performance.now();
  const seen=new Set();
  let before;
  do {
    const page=await store.snapshot({before});
    if(!report.pages) report.initialMs=round(performance.now()-start);
    report.pages++;
    report.maxRows=Math.max(report.maxRows,page.runs.length);
    const bytes=Buffer.byteLength(JSON.stringify(page));
    report.maxPageBytes=Math.max(report.maxPageBytes,bytes);
    report.heapSampleMiB=Math.max(report.heapSampleMiB,round(process.memoryUsage().heapUsed/1048576));
    assert.ok(bytes<=9*1024*1024);
    assert.equal(page.history.total,rows);
    assert.ok(page.runs.length>0);
    for(const r of page.runs) {
      assert.ok(!seen.has(r.id));
      assert.equal(r.response.length,chars);
      assert.equal(Number(r.response.slice(-2)),rows-1-seen.size);
      seen.add(r.id);
    }
    before=page.history.next;
  } while(before);
  assert.equal(seen.size,rows);
  report.readAllMs=round(performance.now()-start);
  console.log(JSON.stringify(report));
} finally {
  store.close();
  rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
