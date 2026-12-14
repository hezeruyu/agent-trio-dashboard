(() => {
  'use strict';

  function decide({ previous, current, visible, now }) {
    if (!visible || !current || (previous && previous.id !== current.id)) return null;
    const active = run => run.status === 'running' || run.status === 'queued';
    const fresh = time => {
      const age = now - Date.parse(time);
      return age >= -1000 && age < 9000;
    };
    if (!previous) {
      return active(current) && !current.cancelling && !(current.position > 0) && fresh(current.at)
        ? 'dispatch' : null;
    }
    if (previous.status === 'queued' && previous.position > 0 && current.status === 'running') {
      return !current.cancelling && !(current.position > 0) && fresh(current.startedAt) ? 'dispatch' : null;
    }
    if (!active(previous) || !fresh(current.finishedAt ?? current.updatedAt)) return null;
    switch (current.status) {
      case 'completed': return 'return';
      case 'cancelled': return 'cancelled';
      case 'failed':
      case 'interrupted': return 'trouble';
      default: return null;
    }
  }

  // Leave room for the silhouettes and a letter between them. Fractions of
  // each seat also work when the user opens the history pane mid-flight.
  function approach(start, end, split = false) {
    if (!start.width || !end.width) return {send:0, receive:0};
    const gap = Math.abs(end.left + end.width / 2 - start.left - start.width / 2);
    const room = Math.max(0, gap - .37 * (start.width + end.width) - 16);
    return {
      send: split ? 0 : Math.min(.17, room * .56 / start.width),
      receive: Math.min(.14, room * (split ? .86 : .44) / end.width),
    };
  }

  // Percentage translations use the room as a common coordinate system.
  function geometry(room, start, end, returning, stride = {send:0, receive:0}) {
    const dir = Math.sign(end.left - start.left) || 1;
    const hand = (box, side, step) => ({
      x: (box.left - room.left + box.width * (.5 + side * (.24 + step))) / room.width,
      y: (box.top - room.top + box.height * .62) / room.height,
    });
    const a = hand(start, dir, stride.send);
    const b = hand(end, -dir, stride.receive);
    const lift = Math.max(0, Math.min(returning ? .19 : .155, Math.min(a.y, b.y) - .12));
    return {a,b,lift,dir};
  }

  function arc(room, start, end, returning, stride) {
    const {a,b,lift,dir} = geometry(room,start,end,returning,stride);
    return Array.from({ length: 33 }, (_, i) => {
      const time = i / 32;
      const t = time * time * (3 - 2 * time);
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t - 4 * lift * t * (1 - t);
      const tilt = dir * 8 * (2 * t - 1);
      const scale = .8 + .26 * Math.sin(Math.PI * time);
      return {
        transform: 'translate(' + x * 100 + '%, ' + y * 100 + '%) rotate(' + tilt + 'deg) scale(' + scale + ')',
        opacity: Math.min(1, time * 7, (1 - time) * 9),
      };
    });
  }

  function launch(layer, frames, returning, onLand) {
    const duration = returning ? 670 : 590;
    const release = 360; // matches meet-partner in stage.css
    const animations = [];
    const track = (name, delay, size) => {
      const carrier = document.createElement('div');
      carrier.className = 'carrier';
      const item = document.createElement('i');
      item.className = name;
      if (size) item.style.setProperty('--bead', size + 'px');
      carrier.append(item);
      layer.append(carrier);
      const animation = carrier.animate(frames, { duration, delay, fill: 'backwards' });
      animations.push(animation);
      animation.onfinish = animation.oncancel = () => carrier.remove();
      return animation;
    };
    for (let i = 2; i > 0; i--) track('wake', release + 31 * i, 6 - i);
    const letter = track('envelope' + (returning ? ' returning' : ''), release);
    letter.finished.then(onLand, () => {});
    return { cancel() { for (const animation of animations) animation.cancel(); } };
  }

  window.trioHandoff = { decide, approach, arc, launch, geometry };
})();
