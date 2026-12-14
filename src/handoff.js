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

  // The track fills the room. Percentage translations keep the path responsive
  // when the archive is opened mid-flight without measuring layout every frame.
  function arc(room, start, end, returning) {
    const dir = Math.sign(end.left - start.left) || 1;
    const hand = (box, side) => ({
      x: (box.left - room.left + box.width * (.5 + side * .26)) / room.width,
      y: (box.top - room.top + box.height * .64) / room.height,
    });
    const a = hand(start, dir);
    const b = hand(end, -dir);
    const lift = Math.max(0, Math.min(returning ? .29 : .225, Math.min(a.y, b.y) - .12));
    return Array.from({ length: 33 }, (_, i) => {
      const t = i / 32;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t - 4 * lift * t * (1 - t);
      // Keep the envelope mostly upright, inclining along the tangent.
      const tilt = dir * 21 * (2 * t - 1);
      const scale = .65 + .48 * Math.sin(Math.PI * t);
      return {
        transform: 'translate(' + x * 100 + '%, ' + y * 100 + '%) rotate(' + tilt + 'deg) scale(' + scale + ')',
        opacity: Math.min(1, t * 9, (1 - t) * 11),
      };
    });
  }

  function launch(layer, frames, returning, onLand) {
    const duration = returning ? 930 : 810;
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
      animation.onfinish = () => carrier.remove();
      return animation;
    };
    layer.replaceChildren();
    for (let i = 5; i > 0; i--) track('wake', 165 + 29 * i, 9 - i);
    const letter = track('envelope' + (returning ? ' returning' : ''), 165);
    letter.finished.then(onLand, () => {});
    return { cancel() { for (const animation of animations) animation.cancel(); } };
  }

  window.trioHandoff = { decide, arc, launch };
})();
