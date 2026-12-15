// A small, local director for idle pets. One timer advances a scene, including
// pauses. Neither a poll nor the duration of a task advances the idle clock.
(() => {
  'use strict';
  const seats = ['codex', 'zcode', 'gemini'];
  // Offset in ms, seat, pose, direction toward neighbour, caption, spoken line.
  // A step without a pose but with a line only shows a short .pet-speech reply.
  const scenes = [
    [
      [0, 0, 'reading', 0, '看书'],
      [800, 0, null, 0, null, '这行有意思'],
      [1700, 1, null, 0, null, '让我看看'],
      [2450, 1, 'listening', -1, '探头看看'],
      [4180, 1, 'happy', 0, '看懂啦'],
      [5600, 1],
      [6700, 2, 'yawn', 0, '打哈欠'],
      [9100, 2],
      [12100, 0],
    ],
    [
      [0, 2, 'happy', -1, '打招呼'],
      [330, 1, 'listening', 1, '听见啦'],
      [750, 0, 'happy', 1, '打招呼'],
      [1850, 2], [2120, 1], [2500, 0],
    ],
    [
      [0, 0, 'yawn', 0, '打哈欠'], [1900, 0, 'sleeping', 0, '打盹'],
      [3900, 1, 'yawn', 0, '打哈欠'], [5650, 1, 'sleeping', 0, '打盹'],
      [7400, 2, 'yawn', 0, '打哈欠'], [9100, 2, 'sleeping', 0, '打盹'],
      [15700, 2, 'stretch', 0, '伸懒腰'], [16700, 0, 'stretch', 0, '伸懒腰'],
      [17700, 2], [18100, 1, 'stretch', 0, '伸懒腰'], [18900, 0], [20100, 1],
    ],
    [
      [0, 2, 'reading', 0, '看书'], [1800, 1, 'listening', 1, '凑近看看'],
      [3300, 2, 'happy', -1, '一起看'], [4600, 1], [5100, 2],
    ],
    // Appended daily scenes: a neighbourly book exchange and a stretch break.
    // The first four scenes keep their original order and timings.
    [
      [0, 1, 'reading', 0, '看书'],
      [900, 1, null, 0, null, '这段好绕'],
      [1900, 2, null, 0, null, '我瞧瞧'],
      [2700, 2, 'listening', -1, '凑近看看'],
      [3900, 1, null, 0, null, '慢慢来'],
      [4900, 2, 'happy', 0, '有点懂了'],
      [5900, 1], [6400, 2],
    ],
    [
      [0, 0, 'stretch', 0, '伸懒腰'],
      [1200, 1, null, 0, null, '骨头响了'],
      [2200, 0, null, 0, null, '我也是'],
      [3100, 0, 'yawn', 0, '打哈欠'],
      [4200, 1, 'stretch', 0, '伸懒腰'],
      [5300, 1, null, 0, null, '舒服多了'],
      [6500, 0], [7000, 1],
    ],
  ];
  function mount(actors, motion, startRound) {
    let idle = false, timer, playing = false, next = 0, voice = null;
    let round = null, starter = 0, changed;
    let noticeAfter = 0, soloAfter = 0;
    const present = () => idle && !document.hidden && !motion.matches;
    const canInvite = () => present() && !playing && !document.querySelector('dialog[open]') &&
      seats.every(id => actors.get(id)?.pet.available?.());
    function leave(actor) {
      delete actor.shell.dataset.lean;
      actor.pet.leave?.();
    }
    function reset(delay) {
      clearTimeout(timer);
      const previous = round;
      round = null;
      previous?.stop();
      if (playing) {
        voice = null;
        actors.forEach(actor => { actor.pet.hush?.(); leave(actor); });
      }
      playing = false;
      if (previous) changed?.();
      if (present() && delay) timer = setTimeout(() => {
        if (canInvite()) ambient();
        else reset(12000);
      }, delay);
    }
    function play(steps) {
      clearTimeout(timer);
      // A new scene always retires whatever short line the last one left open.
      voice?.pet.hush?.();
      voice = null;
      playing = true;
      function step(i) {
        if (!present() || i === steps.length) return reset(31000 + Math.random() * 14000);
        const [at, seat, name, lean, label, line] = steps[i];
        const actor = actors.get(seats[seat]);
        if (!actor || document.querySelector('dialog[open]') || !actor.pet.available()) return reset(12000);
        if (name) {
          actor.shell.dataset.lean = String(lean);
          actor.pet.join(name, label);
        } else if (line) {
          // A reply only borrows the idle caption; the pose stays as it is.
          if (voice && voice !== actor) voice.pet.hush?.();
          actor.pet.say?.(line);
          voice = actor;
        } else leave(actor);
        const after = steps[i + 1];
        if (!after) return reset(31000 + Math.random() * 14000);
        timer = setTimeout(() => step(i + 1), after[0] - at);
      }
      if (steps[0][0]) timer = setTimeout(() => step(0), steps[0][0]);
      else step(0);
    }
    function ambient() {
      if (!canInvite()) return;
      play(scenes[next]);
      next = (next + 1) % scenes.length;
    }
    // A deliberate invitation can interrupt a scheduled skit. Respect manual
    // sleep, pinned seats and a pet that is still being dragged.
    const players = () => seats.map(id=>actors.get(id)).filter(a=>a?.pet.available?.());
    function canPlay(agent) {
      if (!present() || round || document.querySelector('dialog[open]')) return false;
      const cast=players();
      return cast.length>=2 && (!agent || cast.some(a=>a.agent===agent));
    }
    function invite(agent) {
      if (!canPlay(agent)) return;
      reset(0);
      const cast=players();
      const first=agent ? cast.findIndex(a=>a.agent===agent) : starter++ % cast.length;
      playing=true;
      round=startRound(cast,first,()=>reset(34000),()=>changed?.());
      if (!round) return reset(12000);
      changed?.();
    }
    function notice(id) {
      if (!present() || Date.now() < noticeAfter) return;
      const seat = seats.indexOf(id);
      const other = seat === 1 ? (Math.random() < .5 ? 0 : 2) : 1;
      if (!actors.get(seats[other])?.pet.available()) return;
      noticeAfter = Date.now() + 8000;
      play([[280, other, 'listening', seat - other, '看过来'], [1580, other]]);
    }
    const interrupt = () => reset(25000 + Math.random() * 12000);
    document.addEventListener('keydown',event=>{
      if (round && event.key==='Escape') interrupt();
    });
    document.addEventListener('visibilitychange', interrupt);
    motion.addEventListener('change', interrupt);
    return {
      setIdle(value) {
        if (idle === value) return;
        idle = value;
        reset(6500);
      },
      active: () => playing, interrupt, notice, canPlay, invite, ambient,
      inRound: () => !!round,
      finishing: () => !!round?.finishing(),
      pass: agent => round?.pass(agent),
      onRound(fn) { changed=fn; },
      allowSolo() {
        if (!present() || playing || Date.now() < soloAfter) return false;
        soloAfter = Date.now() + 8500;
        return true;
      },
    };
  }
  // Animate the figures, keeping seats fixed for the live envelope's geometry.
  function changeCast(cast, previous, lineup, motion) {
    const room = cast.parentElement;
    room.querySelectorAll('.departing-pet').forEach(image => image.remove());
    const animate = !motion.matches && !document.hidden && previous.size && cast.animate;
    const positions = new Map();
    if (animate) {
      const bounds = room.getBoundingClientRect();
      previous.forEach(({shell, agent}) => {
        const body = shell.querySelector('.actor-body');
        const r = body.getBoundingClientRect();
        if (!r.width) return;
        positions.set(agent, r.left + r.width / 2);
        if (lineup.some(a => a.agent === agent)) return;
        const pose = body.querySelector('.pose.on');
        if (!pose?.naturalWidth) return;
        const copy = new Image();
        copy.className = 'departing-pet';
        copy.alt = '';
        copy.src = pose.src;
        Object.assign(copy.style, {left:r.left - bounds.left + 'px', top:r.top - bounds.top + 'px',
          width:r.width + 'px', height:r.height + 'px'});
        room.append(copy);
        const dx = (r.left + r.width / 2 - bounds.left) / bounds.width - .5;
        const x = Math.abs(dx) < .1 ? 0 : Math.sign(dx) * 10;
        const exit = copy.animate([{opacity:1}, {opacity:0, transform:'translate('+x+'px, 8px) scale(.92)'}],
          {duration:285, easing:'ease-in', fill:'forwards'});
        exit.onfinish = exit.oncancel = () => copy.remove();
      });
    }
    for (const actor of previous.values()) if (!lineup.includes(actor)) actor.pet.destroy();
    previous.clear();
    for (const actor of lineup) previous.set(actor.agent, actor);
    cast.replaceChildren(...lineup.map(actor => actor.shell));
    if (!animate) return;
    lineup.forEach(({agent, shell}, i) => {
      const body = shell.querySelector('.actor-body');
      const r = body.getBoundingClientRect();
      const old = positions.get(agent);
      const dx = old == null ? (i - 1) * 12 : Math.max(-32, Math.min(32, old - r.left - r.width / 2));
      if (!r.width || old != null && Math.abs(dx) < 1) return;
      body.animate([{translate:dx + 'px ' + (old == null ? 7 : 0) + 'px', opacity:old == null ? 0 : 1},
        {translate:'0px 0px', opacity:1}], {duration:320, easing:'cubic-bezier(.2,.76,.28,1)'});
    });
  }
  window.trioCompany = {mount, changeCast};
})();
