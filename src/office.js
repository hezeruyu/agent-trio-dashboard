// Local comic timing only. No client bridge, task mutation or message traffic.
(() => {
  'use strict';
  function roles(run, routes, phase, cancelling) {
    if (!run || cancelling || run.position > 0 || run.cancelling) return null;
    if (phase?.kind === 'return') {
      return phase.landed ? {top:run.to, mode:'star'} : {top:routes[0]?.from ?? run.from, mode:'receive'};
    }
    if (phase && phase.kind !== 'dispatch') return null;
    if (!phase && (run.status !== 'running' || run.activity?.kind === 'unknown' ||
        routes.some(r => r.cancelling || r.activity?.kind === 'unknown'))) return null;
    const lead = routes[0]?.from ?? run.from;
    return {top:lead, mode:phase ? 'assign' : 'wait'};
  }

  // The tip meets the paper at the apex of its trajectory, clear of both pets.
  function flourish(room, from, to, stride) {
    const {a,b,lift,dir} = window.trioHandoff.geometry(room,from,to,false,stride);
    const width = Math.min(Math.abs(to.left - from.left) * .48, Math.max(60, Math.abs(b.x-a.x) * room.width * .5 + 24));
    const height = Math.min(104,room.height * .29);
    return {dir, x:(a.x+b.x)*room.width/2, y:((a.y+b.y)/2-lift)*room.height, width, height};
  }

  function snap(layer, room, from, to, stride) {
    return draw(layer, room, flourish(room, from, to, stride));
  }
  function draw(layer, room, {dir,x,y,width,height}) {
    const box = document.createElement('div');
    box.className = 'paper-snap';
    box.style.left = x / room.width * 100 + '%';
    box.style.top = y / room.height * 100 + '%';
    box.style.width = width / room.width * 100 + '%';
    box.style.height = height / room.height * 100 + '%';
    box.style.setProperty('--dir', dir);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox','0 0 100 100');
    svg.setAttribute('preserveAspectRatio','none');
    for (const d of ['M-7 76 C-2 3 81 -8 69 40 C59 75 29 26 61 27 Q89 26 99 68',
                     'M13 45 Q27 8 60 8', 'M79 30 Q94 36 99 51']) {
      const path = document.createElementNS(svg.namespaceURI,'path');
      path.setAttribute('d',d);
      path.setAttribute('pathLength','1');
      svg.append(path);
    }
    const pop = document.createElement('b');
    pop.textContent = '啪!';
    box.append(svg,pop);
    layer.append(box);
    pop.onanimationend = () => box.remove();
    return box;
  }

  function mount(actors, motion, layer) {
    let auto, finish, key, playing = false, pending, mark;
    function stop() {
      clearTimeout(auto);
      clearTimeout(finish);
      mark?.remove();
      mark = null;
      playing = false;
      actors.forEach(({shell}) => delete shell.dataset.quip);
    }
    function nudge() {
      if (!key || playing || motion.matches || document.hidden || document.querySelector('dialog[open]')) return;
      clearTimeout(auto);
      playing = true;
      for (const {shell,art} of actors.values()) {
        if (art === 'unknown') continue;
        if (shell.dataset.podium === 'wait') shell.dataset.quip = 'boss';
        else if (shell.hasAttribute('data-working')) shell.dataset.quip = 'rush';
      }
      // The waiting pair already has a paper icon. Leave the parallel and
      // compact layouts alone when that icon is hidden.
      const paper = layer.parentElement.querySelector('.link-signal .envelope');
      if (actors.size === 2 && paper && getComputedStyle(paper).visibility === 'visible' &&
          document.documentElement.dataset.view !== 'mini' && layer.clientWidth >= 530) {
        const r = layer.getBoundingClientRect(), note = paper.getBoundingClientRect();
        if (note.width) mark = draw(layer,r,{dir:1,x:note.left + note.width/2 - r.left,
          y:note.top + note.height/2 - r.top, width:r.width*.135,height:Math.min(94,r.height*.26)});
      }
      finish = setTimeout(stop, 1820);
    }
    function update(run, routes, phase, cancelling) {
      const role = roles(run,routes,phase,cancelling);
      const waiting = role?.mode === 'wait' && !motion.matches && !document.hidden &&
        actors.get(role.top)?.art !== 'unknown';
      const next = waiting ? [run.id,role.top,...routes.map(r=>r.id)].join('/') : null;
      if (next !== key) stop();
      key = next;
      if (role?.mode === 'assign' && !document.hidden && !motion.matches) pending = run.id;
      else {
        if (pending && key && pending === run.id) auto = setTimeout(nudge, 3200);
        pending = null;
      }
      actors.forEach(({agent,shell,art}) => {
        const top = role?.top === agent;
        const stand = shell.querySelector('.rostrum');
        stand.hidden = !top;
        if (!top) { delete shell.dataset.podium; return; }
        shell.dataset.podium = role.mode;
        const button = stand.querySelector('button');
        button.hidden = !waiting || art === 'unknown';
        button.onclick = button.hidden ? null : nudge;
        const label = stand.querySelector('span');
        label.hidden = !button.hidden;
        const caption = {assign:'派活', wait:'等回报', receive:'验收', star:'交卷啦！'}[role.mode];
        if (label.textContent !== caption) label.textContent = caption;
      });
      return role;
    }
    return {update};
  }
  window.trioOffice = {roles, mount, snap, flourish};
})();
