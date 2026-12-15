import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function harness(){
  const els=new Map();
  const events={};
  const listen=(type,fn)=>{events[type]=fn;};
  const byId=id=>{
    if(!els.has(id)) els.set(id,{
      dataset:{},hidden:true,textContent:'',addEventListener(){},
      contains:t=>t?.inside===id,focus(){document.activeElement=this;},
      setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];},
    });
    return els.get(id);
  };
  let resize,invites=0;
  const document={documentElement:{dataset:{view:'full'}},addEventListener:listen};
  const motion={matches:false,addEventListener(){}};
  const company={canPlay:()=>true,invite(){invites++;},inRound:()=>false,onRound(){}};
  class MutationObserver{constructor(fn){resize=fn;}observe(){}}
  const window={};
  vm.runInNewContext(readFileSync(new URL('../src/island.js',import.meta.url),'utf8'),
    {window,document,MutationObserver});
  const {mode,mount}=window.trioIsland;
  const app=mount({byId,company,motion,text:(e,v)=>{e.textContent=v;},active:r=>['queued','running'].includes(r.status)});
  return {byId,mode,app,events,resize,document,invites:()=>invites};
}

test('only current handoffs change the signal and cancellation never celebrates',()=>{
  const {mode}=harness();
  const run={status:'running'};
  assert.equal(mode(null),'idle');
  assert.equal(mode(run),'working');
  assert.equal(mode(run,{kind:'dispatch'}),'dispatch');
  assert.equal(mode(run,{kind:'dispatch',landed:true}),'working');
  assert.equal(mode({...run,activity:{kind:'unknown'}}),'waiting');
  assert.equal(mode({...run,position:1}),'waiting');
  assert.equal(mode(run,null,true),'waiting');
  const done={status:'completed'};
  assert.equal(mode(done,{kind:'return'}),'return');
  assert.equal(mode(done,{kind:'return',landed:true}),'completed');
  assert.equal(mode({status:'cancelled'}),'cancelled');
  for(const status of ['failed','interrupted'])assert.equal(mode({status}),'trouble');
});

test('a lost connection never displays green idle or keeps old details open',()=>{
  const {app,byId,invites}=harness();
  for(const state of ['connecting','indexing','offline','lost']){
    byId('connection').dataset.mode=state;
    app.render(null);
    assert.ok(byId('island').hidden);
  }
  byId('connection').dataset.mode='live';
  app.render(null);
  assert.ok(!byId('island').hidden && !byId('island-idle').hidden);
  assert.doesNotMatch(readFileSync(new URL('../index.html',import.meta.url),'utf8'), /id="island-time"/);
  byId('island-invite').onclick();
  assert.equal(invites(),1);
  const run={id:'a',status:'running',title:'one'};
  app.render(run,null,false,[run],'test');
  byId('task-bar').onclick();
  assert.equal(byId('island-panel').hidden,false);
  byId('connection').dataset.mode='lost';
  app.render(null);
  assert.ok(byId('island').hidden && byId('island-panel').hidden);
});

test('task sheet preserves keyboard navigation across polls, ignores history, closes on Escape, blur or mode change',()=>{
  const {app,byId,document,events,resize}=harness();
  const run={id:'a',status:'running',title:'<svg>'};
  const other={...run,id:'b',title:'two'};
  const runs=[run,other,{status:'completed'}];
  const bar=byId('task-bar'),panel=byId('island-panel');
  bar.hidden=false;
  app.render(run,null,false,runs,'model');
  assert.equal(byId('island-title').textContent,'<svg>');
  assert.equal(byId('island-count').textContent,'2 项');
  bar.onclick();
  document.activeElement={inside:'island-panel'};
  app.render(other,null,false,runs,'model');
  assert.equal(bar['aria-expanded'],'true');
  events.keydown({key:'Escape',preventDefault(){}});
  assert.equal(document.activeElement,bar);
  assert.equal(panel.hidden,true);
  bar.onclick();
  events.pointerdown({target:{}});
  assert.equal(panel.hidden,true);
  bar.onclick();
  resize();
  assert.equal(panel.hidden,true);
});
