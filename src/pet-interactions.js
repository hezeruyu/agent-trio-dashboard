(() => {
  'use strict';

  const menu = document.getElementById('pet-menu');
  let menuOwner = null;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const pick = (items) => items?.[Math.floor(Math.random() * items.length)] ?? '';

  function closeMenu(restoreFocus = false) {
    menu.hidden = true;
    if (!menuOwner) return;
    menuOwner.button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) menuOwner.button.focus();
    menuOwner = null;
  }

  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !menuOwner?.button.contains(event.target)) closeMenu();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      closeMenu(true);
    }
  });
  window.addEventListener('resize', () => closeMenu());
  window.addEventListener('scroll', () => closeMenu(), { passive: true });

  function greetPose() {
    const hour = new Date().getHours();
    if (hour < 6) return 'greet_dawn';
    if (hour < 11) return 'greet_morning';
    if (hour < 14) return 'greet_noon';
    if (hour < 18) return 'greet_afternoon';
    if (hour < 23) return 'greet_evening';
    return 'greet_night';
  }

  window.attachCrossPet = ({ shell, room, character, profile, draw, company, agent }) => {
    const body = shell.querySelector('.actor-body');
    const button = shell.querySelector('.pet-options');
    const speech = shell.querySelector('.pet-speech');
    const owner = { button };
    const restingActions = ['hum', 'stretch', 'yawn', ...['eat', 'swim', 'slack', 'filming', 'conduct', 'float'].filter((name) => profile.lines[name])];
    let idle;
    let edge = '';
    let sleeping = false;
    let sulking = false;
    let coax = 0;
    let lastTouched = Date.now();
    let responseTimer;
    let idleTimer;
    let sayTimer;
    let gesture;
    let together = false;
    let napping = false;
    let swallowClick = false;
    let offset = { x: 0, y: 0 };

    body.setAttribute('aria-label', '摸摸' + character);
    button.setAttribute('aria-label', character + '的互动');
    button.setAttribute('aria-controls', 'pet-menu');
    function clearReaction() {
      clearTimeout(responseTimer);
      clearTimeout(sayTimer);
      speech.hidden = true;
      delete shell.dataset.reaction;
      delete shell.dataset.saying;
    }

    function position(x, y) {
      offset = { x, y };
      shell.style.translate = x + 'px ' + y + 'px';
      // In mini mode keep each reaction in its own column even during a drag.
      speech.style.setProperty('--seat-offset', -x + 'px ' + -y + 'px');
    }

    function resting() {
      clearReaction();
      if (!idle) return;
      if (edge) draw('edge_' + edge, '贴边待机');
      else if (sleeping) draw('sleeping', '睡着了');
      else if (sulking) draw('sulk', '在闹别扭');
      else draw('wait', '待机');
    }

    function scheduleIdle() {
      clearTimeout(idleTimer);
      if (!idle || sleeping || sulking || edge || together) return;
      idleTimer = setTimeout(() => {
        if (gesture || document.visibilityState !== 'visible' || menuOwner || company.active()) {
          scheduleIdle();
        } else if (Date.now() - lastTouched >= 600000) {
          sleeping = true;
          resting();
        } else if (company.allowSolo()) {
          react(pick(restingActions), '', 2300);
        } else scheduleIdle();
      }, 18000 + Math.random() * 12000);
    }

    function react(name, line = '', duration = 1900) {
      clearTimeout(responseTimer);
      clearTimeout(sayTimer);
      delete shell.dataset.saying;
      if (idle) draw(name, sleeping ? '睡着了' : '待机');
      shell.dataset.reaction = name;
      speech.textContent = line || pick(profile.lines[name]);
      speech.hidden = !speech.textContent;
      clearTimeout(idleTimer);
      responseTimer = setTimeout(() => {
        resting();
        scheduleIdle();
      }, duration);
    }

    // A scene line only borrows the idle caption; it never touches the live
    // bubble and retires itself on one short timer.
    function hush() {
      clearTimeout(sayTimer);
      if (!shell.dataset.saying) return;
      delete shell.dataset.saying;
      speech.hidden = true;
    }

    function whisper(line) {
      if (!line || shell.dataset.reaction) return false;
      hush();
      speech.textContent = line;
      speech.hidden = false;
      shell.dataset.saying = '1';
      sayTimer = setTimeout(hush, 2200);
      return true;
    }

    function touch() {
      hush();
      company.interrupt();
      lastTouched = Date.now();
    }

    function wake() {
      sleeping = false;
      react('yawn', '唔……你回来啦。');
    }

    function unpin() {
      edge = '';
      delete shell.dataset.edge;
      position(0, 0);
      resting();
    }

    function pat() {
      const drowsy = napping;
      touch();
      if (edge) unpin();
      if (idle) company.notice(agent);
      if (sleeping || drowsy) return wake();
      if (sulking && ++coax >= 3) {
        sulking = false;
        react('forgiven');
      } else react(sulking ? 'coaxed' : 'pat');
    }

    function poke() {
      touch();
      if (edge) unpin();
      if (sleeping) return wake();
      react(profile.poke);
    }

    function toggleSleep() {
      touch();
      if (sleeping) return wake();
      if (edge) unpin();
      sulking = false;
      sleeping = true;
      clearTimeout(idleTimer);
      resting();
    }

    function showMenu(x, y) {
      if (menuOwner === owner && !menu.hidden) return closeMenu(true);
      closeMenu();
      touch();
      const invite = company.canPlay(agent);
      menuOwner = owner;
      button.setAttribute('aria-expanded', 'true');
      const actions = [
        ['摸摸头', pat],
        ['戳一下', poke],
        ['打个招呼', () => { if (sleeping) wake(); else react(greetPose()); }],
      ];
      if (idle) {
        if (invite) actions.push(['叫上伙伴', () => company.invite(agent)]);
        actions.push([sleeping ? '叫醒她' : '让她休息', toggleSleep]);
        if (edge) actions.push(['回到舞台', () => { unpin(); scheduleIdle(); }]);
      }
      menu.replaceChildren(...actions.map(([label, activate]) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.textContent = label;
        item.addEventListener('click', () => { closeMenu(true); activate(); });
        return item;
      }));
      menu.hidden = false;
      menu.style.left = clamp(x, 8, Math.max(8, innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = clamp(y, 8, Math.max(8, innerHeight - menu.offsetHeight - 8)) + 'px';
      menu.firstElementChild.focus({ preventScroll: true });
    }

    button.addEventListener('click', () => {
      const rect = button.getBoundingClientRect();
      showMenu(rect.left, rect.bottom + 4);
    });
    body.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      showMenu(event.clientX, event.clientY);
    });
    body.addEventListener('click', (event) => {
      if ((!swallowClick || !event.detail) && !company.pass?.(agent)) pat();
      swallowClick = false;
    });

    body.addEventListener('pointerdown', (event) => {
      swallowClick = false;
      if (!idle || event.button !== 0 || !event.isPrimary) return;
      gesture = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        offset, lastX: event.clientX, direction: 0, reversals: 0, changedAt: performance.now(), moved: false,
      };
      body.setPointerCapture(event.pointerId);
    });

    body.addEventListener('pointermove', (event) => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) < 8) return;
      if (!gesture.moved) {
        company.interrupt();
        gesture.moved = true;
        edge = '';
        sleeping = false;
        delete shell.dataset.edge;
        resting();
      }
      const rect = shell.getBoundingClientRect();
      const bounds = room.getBoundingClientRect();
      const left = bounds.left - rect.left + offset.x;
      const top = bounds.top - rect.top + offset.y;
      const right = bounds.right - rect.right + offset.x;
      const bottom = bounds.bottom - rect.bottom + offset.y;
      position(clamp(gesture.offset.x + dx, left, right), clamp(gesture.offset.y + dy, top, bottom));
      gesture.edge = event.clientX < bounds.left + 35 ? 'left' : event.clientX > bounds.right - 35 ? 'right' : '';
      const delta = event.clientX - gesture.lastX;
      if (Math.abs(delta) < 11) return;
      const direction = Math.sign(delta);
      const now = performance.now();
      if (gesture.direction && direction !== gesture.direction) {
        gesture.reversals = now - gesture.changedAt < 340 ? gesture.reversals + 1 : 1;
        gesture.changedAt = now;
      }
      gesture.direction = direction;
      gesture.lastX = event.clientX;
      if (gesture.reversals >= 3) draw('dizzy', '有点晕');
    });

    function finishDrag(event, cancelled) {
      if (!gesture || event.pointerId !== gesture.id) return;
      const moved = gesture;
      gesture = null;
      if (!moved.moved) return;
      swallowClick = true;
      touch();
      if (cancelled) {
        resting();
        scheduleIdle();
        return;
      }
      if (moved.reversals >= 3) {
        const mood = moved.reversals >= 8 ? 'redhot' : moved.reversals >= 5 ? 'puffed' : 'annoyed';
        if (mood === 'redhot') {
          sulking = true;
          coax = 0;
        }
        react(mood);
      } else if (moved.edge) {
        edge = moved.edge;
        shell.dataset.edge = edge;
        resting();
        scheduleIdle();
      } else {
        resting();
        scheduleIdle();
      }
    }

    body.addEventListener('pointerup', (event) => finishDrag(event, false));
    body.addEventListener('pointercancel', (event) => finishDrag(event, true));
    body.addEventListener('lostpointercapture', (event) => finishDrag(event, true));
    body.addEventListener('pointerenter', () => {
      if (edge && !gesture) draw('edge_' + edge + '_peek', '探出头');
    });
    body.addEventListener('pointerleave', () => { if (edge && !gesture) resting(); });

    return {
      resetSeat() {
        if (menuOwner === owner) closeMenu();
        if (!idle || (!gesture && !edge && !offset.x && !offset.y)) return;
        const pointer = gesture?.id;
        gesture = null;
        if (pointer != null && body.hasPointerCapture(pointer)) body.releasePointerCapture(pointer);
        unpin();
        scheduleIdle();
      },
      available() {
        return idle && !sleeping && !sulking && !edge && !gesture && !menuOwner &&
          !shell.dataset.reaction && !offset.x && !offset.y;
      },
      join(name, label) {
        clearTimeout(idleTimer);
        together = true;
        napping = name === 'sleeping';
        draw(name, label);
      },
      // A restrained neighbourly line, shown in the idle caption only.
      say(line) {
        if (!idle || gesture || menuOwner) return false;
        return whisper(line);
      },
      hush,
      leave() {
        if (!together) return;
        together = false;
        napping = false;
        resting();
        scheduleIdle();
      },
      setIdle(value) {
        if (idle === value) return;
        idle = value;
        if (idle) {
          lastTouched = Date.now();
          resting();
          scheduleIdle();
          return;
        }
        if (menuOwner === owner) closeMenu();
        if (gesture && body.hasPointerCapture(gesture.id)) body.releasePointerCapture(gesture.id);
        gesture = null;
        sleeping = false;
        sulking = false;
        unpin();
        clearTimeout(idleTimer);
      },
      destroy() {
        clearReaction();
        clearTimeout(idleTimer);
        if (menuOwner === owner) closeMenu();
      },
    };
  };
})();
