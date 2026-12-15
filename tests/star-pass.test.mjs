import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8');

// Step through the real pass and idle logic. Only the drawing primitives,
// clock and browser elements are stand-ins.
function setup() {
  let time=0, frame=null, timer=null, layer=null, resize, dialog=false;
  const listeners={}, documentElement={dataset:{view:'full'}};
  const room={clientWidth:840,clientHeight:600,append(el){layer=el;},
    getBoundingClientRect:()=>({left:0,top:0,width:840,height:600})};
  const pen=new Proxy({}, {get:()=>()=>pen});
  const window={devicePixelRatio:1};
  const document={documentElement, hidden:false,querySelector:()=>dialog,
    addEventListener:(type,fn)=>{listeners[type]=fn;},
    createElement:()=>({setAttribute(){},getContext:()=>pen,remove(){layer=null;}})};
  const motion={matches:false,addEventListener(k,fn){this.change=fn;}};
  const context=vm.createContext({window,document,
    performance:{now:()=>time},
    Path2D:class {constructor(){return pen;}},
    ResizeObserver:class {constructor(cb){resize=cb;}observe(){}disconnect(){resize=null;}},
    requestAnimationFrame(cb){assert.equal(frame,null);frame=cb;return 1;},
    cancelAnimationFrame(){frame=null;},
    clearTimeout(){timer=null;},setTimeout(cb,delay){timer={cb,delay};return 1;},
  });
  for(const name of ['company','star-pass']) vm.runInContext(read(name),context);
  const caught=[];
  const cast=['codex','zcode','gemini'].map((agent,i)=>{
    const body={label:agent,getAttribute(){return this.label;},setAttribute(k,v){this.label=v;},
      getBoundingClientRect:()=>({left:40+i*280,top:255,width:200,height:225})};
    const shell={dataset:{},style:{setProperty(){},removeProperty(){}},closest:()=>room,
      getBoundingClientRect:()=>({top:120}),toggleAttribute(){},removeAttribute(){},
      querySelector:s=>s==='strong'?{textContent:agent}:body};
    const pet={available(){return !this.rest;},join(pose){
      shell.dataset.pose=pose;
      if(shell.dataset.star==='catch') caught.push(agent);
    },leave(){shell.dataset.pose='wait';},say(line){this.line=line;},hush(){this.line='';}};
    return {agent,shell,pet,body};
  });
  const company=window.trioCompany.mount(new Map(cast.map(a=>[a.agent,a])),motion,window.trioStarPass.start);
  company.setIdle(true);
  return {company,cast,caught,arc:window.trioStarPass.arc,
    tick(ms){
      const end=time+ms;
      while(time<end && frame){
        time=Math.min(end,time+40);
        const f=frame;frame=null;f(time);
      }
    },
    escape(){listeners.keydown({key:'Escape'});},
    resize(){room.clientWidth=639;resize();},
    hide(){document.hidden=true;listeners.visibilitychange();},
    reduce(){motion.matches=true;motion.change();},
    dialog(){dialog=true;},
    clear(){
      assert.equal(frame,null);
      assert.equal(layer,null);
      assert.equal(resize,null);
      assert.equal(company.inRound(),false);
      assert.equal(company.active(),false);
      for(const a of cast){
        assert.equal(a.shell.dataset.star,undefined);
        assert.equal(a.body.label,a.agent);
        assert.ok(!a.pet.line);
      }
    },scheduled:()=>timer?.delay};
}

test('arc is continuous, stays above heads and inside the small window',()=>{
  const {arc}=setup();
  for(const [from,to,r] of [[{x:60,y:39},{x:296,y:43},14],[{x:700,y:260},{x:150,y:255},32]]){
    assert.equal(arc(from,to,0,r).x,from.x);
    assert.equal(arc(from,to,1,r).y,to.y);
    for(let i=0;i<=20;i++) assert.ok(arc(from,to,i/20,r).y>=r);
    assert.ok(arc(from,to,.5,r).y<Math.min(from.y,to.y));
  }
});

test('manual invitation interrupts ambient reading, honors the caller, then visits each seat once',()=>{
  const s=setup(),c=s.company;
  c.ambient();
  assert.equal(s.cast[0].shell.dataset.pose,'reading');
  c.invite('gemini');
  assert.ok(c.inRound());
  s.tick(900);
  c.setIdle(true);
  s.tick(10000);
  assert.deepEqual(s.caught,['gemini','zcode','codex']);
  s.clear();
  assert.ok(s.scheduled()>20000);
});

test('a click changes the next catch, including a request made during flight',()=>{
  const s=setup(),c=s.company;
  c.invite('codex');
  s.tick(400);
  assert.ok(c.pass('gemini'));
  s.tick(2600);
  assert.deepEqual(s.caught,['codex','gemini']);
  c.pass('zcode');
  s.tick(1500);
  assert.deepEqual(s.caught,['codex','gemini','zcode']);
  c.pass('codex');
  s.tick(6000);
  assert.deepEqual(s.caught,['codex','gemini','zcode','codex']);
  s.clear();
});

test('tapping an incoming receiver never queues the star back to the same pet',()=>{
  const s=setup();
  s.company.invite('codex');
  s.tick(220);
  s.company.pass('codex');
  s.tick(10000);
  assert.deepEqual(s.caught,['codex','zcode','gemini']);
  s.clear();
});

test('manual rest is respected and one available pet cannot start a relay',()=>{
  const s=setup(),c=s.company;
  s.cast[1].pet.rest=true;
  assert.equal(c.canPlay('zcode'),false);
  c.invite('codex');s.tick(12000);
  assert.deepEqual(s.caught,['codex','gemini']);
  s.cast[2].pet.rest=true;
  c.invite('codex');
  s.clear();
});

test('dispatch, manual gestures, escape, motion preference, resize and page changes retire the canvas',()=>{
  for(const event of ['dispatch','interrupt','escape','reduce','resize','hide','dialog']){
    const s=setup(),c=s.company;
    c.invite('zcode');s.tick(1100);
    if(event==='dispatch') c.setIdle(false);
    else if(event==='interrupt') c.interrupt();
    else s[event]();
    s.tick(200);
    s.clear();
    if(['dispatch','reduce','hide','dialog'].includes(event)) assert.equal(c.canPlay(),false);
  }
});
