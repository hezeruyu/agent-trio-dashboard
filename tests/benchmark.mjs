// Synthetic history only. Use: node --expose-gc tests/benchmark.mjs [rows] [replyChars]
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createLiveStore } from '../tools/live-store.mjs';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const count=Number(process.argv[2]??2000), length=Number(process.argv[3]??12000);
if (![count,length].every(n=>Number.isInteger(n)&&n>0) || count>10000 || length>100000 || count*length>36000000) throw Error('Choose a smaller fixture');
const dir=mkdtempSync(join(tmpdir(),'Trio-Perf-'));
const store=createLiveStore({dir,dbPath:join(dir,'unused.db')});
const sample=()=>{global.gc?.();return process.memoryUsage().heapUsed;};
const one=n=>Math.round(n*10)/10;
try {
  for(let i=0;i<count;i++){
    const id=randomUUID();
    const line=(kind,data)=>JSON.stringify({kind,id,version:1,at:new Date(1e12+i).toISOString(),...data})+'\n';
    writeFileSync(join(dir,id+'.jsonl'),line('dispatch',{from:'gemini',to:'zcode',title:'任务'+i})+
      line('result',{ok:true,response:'测'.repeat(length)+i}));
  }
  const base=sample(), start=performance.now();
  let result=await store.snapshot();
  const loadMs=one(performance.now()-start);
  const heapMiB=one((sample()-base)/1048576);
  const hot=[];
  for (let i=0;i<6;i++){
    await wait(230);
    const t=performance.now();
    result=await store.snapshot();
    hot.push(one(performance.now()-t));
    assert.equal(result.runs.length,Math.min(count,60));
    assert.equal(result.runs[0].response,'测'.repeat(length)+(count-1));
  }
  console.log(JSON.stringify({node:process.version,count,length,loadMs,heapMiB,hotMs:hot,medianMs:hot.toSorted((a,b)=>a-b)[3]}));
} finally {store.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});}
