import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const env = {window:{}};
for (const name of ['handoff','office'])
  vm.runInNewContext(readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8'), env);
const {roles,flourish} = env.window.trioOffice;
const {arc,approach} = env.window.trioHandoff;
const hosts = ['codex','zcode','gemini'];
const job = {id:'job',from:'codex',to:'zcode',status:'running'};

test('all six routes elevate the sender first and the worker only on a successful landing',()=>{
  for (const from of hosts) for (const to of hosts) {
    if (from === to) continue;
    const row={...job,from,to};
    assert.equal(roles(row,[],{kind:'dispatch'}).top,from);
    assert.equal(roles(row,[],null).mode,'wait');
    assert.equal(roles(row,[],null).top,from);
    const done = {...row,status:'completed'};
    assert.equal(roles(done,[],{kind:'return',landed:false}).top,from);
    assert.equal(roles(done,[],{kind:'return',landed:true}).top,to);
    assert.equal(roles(done,[],null),null);
  }
});
test('a child sending work still reports to the original lead',()=>{
  const child={...job,id:'child',from:'zcode',to:'gemini',parentId:job.id};
  const chain=[job,child];
  assert.equal(roles(child,chain,null).top,'codex');
  assert.equal(roles(child,chain,{kind:'dispatch'}).top,'codex');
  assert.equal(roles(child,chain,{kind:'return',landed:true}).top,'gemini');
});
test('idle, uncertainty, queueing, cancellation and errors have no comedy prompt',()=>{
  for (const row of [null,{...job,position:1},{...job,status:'queued'},{...job,cancelling:true},
    {...job,activity:{kind:'unknown'}},{...job,status:'failed'}]) assert.equal(roles(row,[],null),null);
  assert.equal(roles(job,[],null,true),null);
  for (const kind of ['trouble','cancelled']) assert.equal(roles(job,[],{kind}),null);
});
test('both directions of the comic stroke meet the paper halfway along its flight',()=>{
  for(const width of [370,760,1350]) for(const side of [-1,1]) {
    const room={left:12,top:61,width,height:360};
    const box=i=>({left:12+i*width/3,width:width*.29,top:125,height:204});
    const start=box(1), end=box(1+side);
    const stride=approach(start,end,true);
    const snap=flourish(room,start,end,stride);
    const frame=arc(room,start,end,false,stride)[16];
    const [,x,y]=frame.transform.match(/translate\(([.\d]+)%, ([.\d]+)%/);
    assert.equal(snap.dir,side);
    assert.ok(Math.abs(snap.x-width*x/100)<.001 && Math.abs(snap.y-room.height*y/100)<.001);
  }
});
