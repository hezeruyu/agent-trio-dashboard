import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=name=>readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8');

test('mini background and title bar move the window, controls and pets keep their own gestures',()=>{
  const els={},messages=[],window={scrollTo(){}};
  const document={documentElement:{dataset:{}},getElementById:id=>els[id]??={insertBefore(){}}};
  vm.runInNewContext(source('companion'),{window,document});
  window.trioCompanion.mount({postMessage:msg=>messages.push(msg),addEventListener(){}},()=>{});
  const down=(id,control=false,button=0)=>{
    let prevented=false;
    els[id].onmousedown({button,target:{closest:s=>s==='button' && control},preventDefault(){prevented=true;}});
    return prevented;
  };
  assert.equal(down('workroom'),true);
  assert.equal(down('workroom',true),false);
  assert.equal(down('workroom',false,2),false);
  assert.equal(down('pet-rail',true),false);
  els['pet-full'].onclick();
  assert.equal(down('workroom'),false);
  assert.equal(down('pet-rail'),true);
  assert.deepEqual(messages,['mini','ready','drag','full','drag']);
});

test('idle mini has no hint, active task remains accessible, only view changes reset seats',()=>{
  const els=new Map();
  const get=id=>{
    if(!els.has(id)) els.set(id,{hidden:true,querySelector:get,insertBefore(){}});
    return els.get(id);
  };
  const root={dataset:{}};
  const window={scrollTo(){}},document={documentElement:root,getElementById:get};
  vm.runInNewContext(source('companion'),{window,document,clearTimeout});
  let resets=0;
  const bridge={postMessage(){},addEventListener(_,fn){this.receive=fn;}};
  const app=window.trioCompanion.mount(bridge,()=>resets++);
  app.update(null,'待机');
  assert.equal(get('pet-strip').hidden,true);
  assert.equal(get('.pet-title').textContent,'');
  assert.equal(resets,0);
  get('pet-full').onclick();
  app.update(null,'待机');
  assert.equal(resets,1);
  bridge.receive({data:'mini'});
  bridge.receive({data:'pause'});
  app.update({id:'t',title:'Task'},'执行中','Codex → ZCode',true);
  assert.equal(resets,2);
  assert.equal(get('pet-strip').hidden,false);
  assert.equal(get('.pet-title').textContent,'Task');
});

test('seat reset clears drag, edge pin and pointer capture while interactions remain usable',()=>{
  const listeners={},style={setProperty(k,v){this[k]=v;}};
  const speech={style:{}},body={
    addEventListener(k,f){listeners[k]=f;},setAttribute(){},
    setPointerCapture(id){this.id=id;},hasPointerCapture(id){return id===this.id;},
    releasePointerCapture(){this.id=null;}
  };
  speech.style.setProperty=style.setProperty;
  const shell={dataset:{},style,getBoundingClientRect(){
    // Browser bounds already include the translation from the last move.
    const [x,y]=(style.translate??'0px 0px').split(' ').map(parseFloat);
    return {left:120+x,right:240+x,top:10+y,bottom:190+y};
  },
    querySelector:k=>k==='.actor-body'?body:k==='.pet-speech'?speech:{setAttribute(){},addEventListener(){}}};
  const window={addEventListener(){}},document={addEventListener(){},getElementById:()=>({hidden:true})};
  vm.runInNewContext(source('pet-interactions'),{window,document,performance,setTimeout:()=>1,clearTimeout});
  const pet=window.attachCrossPet({shell,room:{getBoundingClientRect:()=>({left:0,right:360,top:0,bottom:200})},
    character:'GPT',profile:{lines:{pat:['hi']}},company:{interrupt(){},notice(){}},draw(){}});
  pet.setIdle(true);
  const down={button:0,pointerId:1,isPrimary:true,clientX:180,clientY:90};
  listeners.pointerdown(down);
  listeners.pointermove({...down,clientX:196,clientY:65});
  assert.equal(style.translate,'16px -10px');
  assert.equal(speech.style['--seat-offset'],'-16px 10px');
  listeners.pointermove({...down,clientY:129});
  assert.equal(style.translate,'0px 10px');
  listeners.pointerup(down);
  pet.resetSeat();
  listeners.pointerdown(down);
  listeners.pointermove({...down,clientX:6});
  listeners.pointerup(down);
  assert.equal(shell.dataset.edge,'left');
  assert.equal(style.translate,'-120px 0px');
  assert.equal(speech.style['--seat-offset'],'120px 0px');
  pet.resetSeat();
  assert.equal(style.translate,'0px 0px');
  assert.equal(shell.dataset.edge,undefined);
  listeners.pointerdown(down);
  listeners.pointermove({...down,clientX:249});
  pet.resetSeat();
  listeners.pointermove({...down,clientX:280});
  assert.equal(body.id,null);
  assert.equal(style.translate,'0px 0px');
  listeners.click({detail:0});
  assert.equal(speech.textContent,'hi');
  assert.equal(speech.hidden,false);
  assert.equal(typeof listeners.contextmenu,'function');
});
