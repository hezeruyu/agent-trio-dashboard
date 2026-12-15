import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../src/' + name + '.js', import.meta.url), 'utf8');

// The director only knows the pet API, so a fake pet can record every short
// line without any DOM, network or model access.
function stage() {
  let now = 100000, timer;
  const start = now;
  const document = {hidden:false, querySelector:()=>null, addEventListener(_,fn){this.change=fn;}};
  const motion = {matches:false, addEventListener(_,fn){this.change=fn;}};
  const context = {window:{},document,Date:{now:()=>now},
    clearTimeout(){ timer=null; }, setTimeout(fn,delay) {timer={at:now+delay,fn};return timer;}};
  vm.runInNewContext(source('company'), context);
  const cast = ['codex','zcode','gemini'].map(agent => {
    const pet = {
      said:null, heard:[],
      available(){ return !this.busy; },
      join(name){ this.pose=name; },
      leave(){ this.pose=null; },
      say(line){ this.said=line; this.heard.push({line,at:now-start}); },
      hush(){ this.said=null; },
    };
    return {agent, shell:{dataset:{}}, pet};
  });
  const director = context.window.trioCompany.mount(new Map(cast.map(a=>[a.agent,a])),motion);
  director.setIdle(true);
  return {director,cast,document,motion,start,
    poses:()=>cast.map(a=>a.pet.pose||'-').join(' '),
    spoken:()=>cast.flatMap(a=>a.pet.heard.map(entry=>({...entry,agent:a.agent}))).sort((a,b)=>a.at-b.at),
    tick(ms) {
      const end=now+ms;
      while (timer && timer.at<=end) {
        const {at,fn}=timer;
        timer=null; now=at; fn();
      }
      now=end;
    }};
}

test('the opening scene adds two short replies inside its first two seconds',()=>{
  const {director,cast,tick}=stage();
  director.ambient();
  tick(2000);
  assert.deepEqual(cast[0].pet.heard.map(e=>e.line),['这行有意思']);
  assert.deepEqual(cast[1].pet.heard.map(e=>e.line),['让我看看']);
  assert.ok(cast[0].pet.heard[0].at<=2000 && cast[0].pet.heard[0].at>0);
  assert.ok(cast[1].pet.heard[0].at>cast[0].pet.heard[0].at);
  // The neighbour's own line retires the first speaker's caption.
  assert.equal(cast[0].pet.said,null);
  tick(450); // the original lean-in at 2450ms is untouched
  assert.equal(cast[1].pet.pose,'listening');
  assert.equal(cast[1].shell.dataset.lean,'-1');
  tick(1800); // 4250ms, between the smile and the return to rest
  assert.equal(cast[1].pet.pose,'happy');
});

test('two appended scenes trade neighbourly lines about a book and a stretch',()=>{
  const {director,spoken,tick}=stage();
  const scenes=[['这行有意思','让我看看'],[],[],[],['这段好绕','我瞧瞧','慢慢来'],['骨头响了','我也是','舒服多了']];
  const heard=[];
  for (let i=0;i<scenes.length;i++) {
    director.ambient();
    const before=spoken().length;
    tick(22000);
    heard.push(spoken().slice(before).map(e=>e.line));
  }
  assert.deepEqual(heard,scenes);
  for (const line of heard.flat()) {
    assert.ok([...line].length<=8,line);
    assert.match(line,/^[\u4e00-\u9fa5]+$/);
    // Ordinary life only: no invented tasks, progress or results.
    assert.ok(!/任务|派单|完成|进度|状态|失败|模型|回复/.test(line),line);
  }
});

test('the original four scenes keep their order, timing and poses',()=>{
  const {director,tick,poses,spoken}=stage();
  director.ambient();tick(5400);
  assert.equal(poses(),'reading happy -');
  assert.equal(spoken().length,2); // only the two new opening replies
  director.interrupt();tick(10);
  director.ambient();tick(2000);
  assert.equal(poses(),'happy listening -');
  assert.equal(spoken().length,2);
  director.interrupt();tick(10);
  director.ambient();tick(9600);
  assert.equal(poses(),'sleeping sleeping sleeping');
  assert.equal(spoken().length,2);
  director.interrupt();tick(10);
  director.ambient();tick(4200);
  assert.equal(poses(),'- listening happy');
  assert.equal(spoken().length,2);
});

test('a pat glance stays silent, so scene lines never borrow live bubbles',()=>{
  const {director,tick,spoken,poses}=stage();
  director.notice('gemini');tick(279);
  assert.equal(poses(),'- - -');
  tick(1);
  assert.equal(poses(),'- listening -');
  tick(3000);
  assert.deepEqual(spoken(),[]);
});

// The real pet keeps scene lines in .pet-speech and clears them on its own
// timer, a manual pat, leaving idle, or destruction.
function petHarness() {
  let now=0, seq=0;
  const pending=new Map();
  const setTimeout=(fn,ms)=>{ const id=++seq; pending.set(id,{at:now+ms,fn}); return id; };
  const clearTimeout=id=>pending.delete(id);
  const advance=ms=>{
    const end=now+ms;
    for (;;) {
      let next;
      for (const [id,t] of pending) if (t.at<=end && (!next || t.at<next[1].at)) next=[id,t];
      if (!next) break;
      pending.delete(next[0]);
      now=next[1].at;
      next[1].fn();
    }
    now=end;
  };
  const document={visibilityState:'visible',addEventListener(){},getElementById:()=>({hidden:true})};
  const window={addEventListener(){}};
  vm.runInNewContext(source('pet-interactions'),{window,document,performance:{now:()=>now},setTimeout,clearTimeout});
  const speech={hidden:true,textContent:'',style:{setProperty(){}}};
  const live={hidden:true,textContent:'实时'};
  const handlers={};
  const body={setAttribute(){},addEventListener(k,fn){handlers[k]=fn;}};
  const shell={dataset:{},style:{setProperty(){}},
    querySelector:sel=>sel==='.actor-body'?body:sel==='.pet-speech'?speech:sel==='.live-speech'?live:{setAttribute(){},addEventListener(){}}};
  const pet=window.attachCrossPet({shell,room:{},character:'GPT',profile:{lines:{pat:['hi']}},draw(){},
    company:{interrupt(){},notice(){},active:()=>false,allowSolo:()=>false,canPlay:()=>false},agent:'codex'});
  pet.setIdle(true);
  return {pet,speech,live,shell,handlers,advance};
}

test('scene lines live in .pet-speech, expire, and yield to a manual pat',()=>{
  const {pet,speech,live,shell,handlers,advance}=petHarness();
  assert.equal(pet.say('这行有意思'),true);
  assert.equal(speech.hidden,false);
  assert.equal(speech.textContent,'这行有意思');
  assert.equal(shell.dataset.saying,'1');
  assert.equal(live.hidden,true);
  assert.equal(live.textContent,'实时');
  advance(2200);
  assert.equal(speech.hidden,true);
  assert.equal(shell.dataset.saying,undefined);

  pet.say('让我看看');
  assert.equal(speech.textContent,'让我看看');
  handlers.click({detail:1});
  assert.equal(shell.dataset.saying,undefined);
  assert.equal(speech.textContent,'hi');
  assert.equal(live.textContent,'实时');

  pet.say('慢慢来');
  pet.setIdle(false);
  assert.equal(speech.hidden,true);
  assert.equal(shell.dataset.saying,undefined);

  pet.setIdle(true);
  pet.say('我瞧瞧');
  pet.destroy();
  assert.equal(speech.hidden,true);
  advance(5000);
  assert.equal(speech.hidden,true);
});