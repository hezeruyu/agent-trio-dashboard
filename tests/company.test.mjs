import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import vm from 'node:vm';

function stage() {
  let now = 100000, timer;
  const document = {hidden:false, querySelector:()=>null, addEventListener(_,fn){this.change=fn;}};
  const motion = {matches:false, addEventListener(_,fn){this.change=fn;}};
  const context = {window:{},document,Date:{now:()=>now},
    clearTimeout(){ timer=null; }, setTimeout(fn,delay) {timer={at:now+delay,fn};return timer;}};
  vm.runInNewContext(readFileSync(new URL('../src/company.js',import.meta.url),'utf8'),context);
  const cast = ['codex','zcode','gemini'].map(agent => ({
    agent,shell:{dataset:{}},pet:{available(){return !this.busy;},join(name){this.pose=name;},leave(){this.pose=null;}},
  }));
  const director = context.window.trioCompany.mount(new Map(cast.map(actor=>[actor.agent, actor])),motion);
  director.setIdle(true);
  return {director,cast,document,motion,poses:()=>cast.map(actor=>actor.pet.pose||'-').join(' '),
    tick(ms) {
      const end=now+ms;
      while (timer && timer.at<=end) {
        const {at,fn}=timer;
        timer=null; now=at; fn();
      }
      now=end;
    }};
}

test('polls preserve page sharing, and starting work cancels the whole sequence',()=>{
  const {tick,director,poses,cast}=stage();
  tick(5400);director.setIdle(true);tick(4000);
  assert.equal(poses(),'reading listening -');
  assert.equal(cast[1].shell.dataset.lean,'-1');
  director.setIdle(false);
  tick(120000);
  assert.equal(poses(),'- - -');
  assert.ok(cast.every(actor=>!actor.shell.dataset.lean));
  director.setIdle(true);tick(6500);
  assert.equal(poses(),'- - happy');
});
test('a pat gets one delayed glance, respects cooldown, and never wakes a resting neighbour',()=>{
  const {director,tick,poses,cast}=stage();
  director.notice('gemini');tick(279);
  assert.equal(poses(),'- - -');
  tick(1);assert.equal(poses(),'- listening -');
  director.interrupt();director.notice('gemini');tick(500);
  assert.equal(poses(),'- - -');
  tick(8000);cast[1].pet.busy=true;director.notice('gemini');tick(500);
  assert.equal(poses(),'- - -');
});
test('an ambient scene respects manual actions, visibility and reduced motion',()=>{
  const {director,tick,poses,cast,document,motion}=stage();
  cast[0].pet.busy=true; director.ambient();tick(6600);
  assert.equal(poses(),'- - -');
  cast[0].pet.busy=false;director.ambient();tick(2500);
  assert.equal(poses(),'reading listening -');
  document.hidden=true;document.change();tick(180000);
  assert.equal(poses(),'- - -');
  document.hidden=false;document.change();director.ambient();tick(3200);
  director.ambient();tick(9700);assert.equal(poses(),'sleeping sleeping sleeping');
  motion.matches=true;motion.change();director.ambient();tick(100000);
  assert.equal(poses(),'- - -');
  assert.equal(director.allowSolo(),false);
});
test('all families have actual working, idle and joint interaction poses',()=>{
  const {window}=vm.runInNewContext(readFileSync(new URL('../src/pet-profiles.js',import.meta.url),'utf8')+';({window})',{window:{}});
  for(const name of ['gpt','gemini','deepseek','kimi','minimax']) {
    assert.ok(window.crossPetProfiles[name].lines.pat.length);
    for(const pose of 'idle reading writing running searching thinking delegating happy listening surprised pat yawn sleeping stretch hum oops edge_left edge_right'.split(' ')){
      assert.ok(existsSync(new URL('../assets/crosspet/'+name+'/'+pose+'.webp',import.meta.url)),name+'/'+pose);
    }
  }
});
