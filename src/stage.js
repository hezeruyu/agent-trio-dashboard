(() => {
  'use strict';

  const agents = {
    codex: { name: 'Codex', art: 'gpt', character: 'GPT 白龙' },
    zcode: { name: 'ZCode', art: 'deepseek', character: 'DeepSeek 大肥鱼' },
  };
  const statusLabels = {
    queued: '已派单', running: '执行中', completed: '已回报', failed: '执行失败', interrupted: '执行中断',
  };
  const poses = {
    codex: { wait: 'idle', ready: 'listening', toss: 'delegating', cheer: 'happy', trouble: 'oops' },
    zcode: {
      wait: 'idle', ready: 'listening', thinking: 'thinking', reading: 'reading',
      searching: 'searching', writing: 'writing', running: 'running',
      toss: 'delegating', cheer: 'happy', trouble: 'oops',
    },
  };
  const connectionLabels = {
    connecting: '正在连接',
    live: '实时连接',
    offline: '离线浏览',
    lost: '连接中断',
  };
  const emptyStates = {
    connecting: ['等待连接本地服务', ''],
    live: ['当前没有活跃派单', '点击摸头，右键互动。'],
    offline: ['正在离线浏览', '启动本地服务后即可查看实时派单。'],
    lost: ['暂时无法获取实时状态', '正在尝试重新连接。'],
  };
  const timeFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  const byId = (id) => document.getElementById(id);
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const text = (element, value) => {
    if (element.textContent !== value) element.textContent = value;
  };
  const active = (run) => run.status === 'queued' || run.status === 'running';
  const routeLabel = (from, to) => agents[from].name + ' → ' + agents[to].name;
  const artPath = (agent, pose) => 'assets/crosspet/' + agents[agent].art + '/' + pose + '.webp';

  const elements = {
    connection: byId('connection'),
    quiet: byId('quiet'),
    cast: byId('cast'),
    workroom: byId('workroom'),
    flight: byId('flight-path'),
    picker: byId('active-picker'),
    select: byId('active-run'),
    taskBar: byId('task-bar'),
    taskFooter: byId('task-footer'),
    archive: byId('run-history'),
    announcement: byId('announcement'),
  };

  let snapshot = null;
  let selectedId = null;
  let stageId = null;
  let cue = null;
  let pickerKey = '';
  let historyKey = '';
  const actors = new Map();
  let participants = ['codex', 'zcode'];

  function setConnection(mode) {
    elements.connection.dataset.mode = mode;
    text(elements.connection, connectionLabels[mode]);
    text(byId('quiet-title'), emptyStates[mode][0]);
    text(byId('quiet-message'), emptyStates[mode][1]);
  }

  function makeActor(agent) {
    const shell = byId('actor-template').content.firstElementChild.cloneNode(true);
    shell.dataset.agent = agent;
    shell.title = agents[agent].character;
    shell.querySelector('strong').textContent = agents[agent].name;
    shell.querySelector('.blink').src = artPath(agent, 'idle-blink');
    const actor = { agent, shell, frames: shell.querySelectorAll('.pose'), caption: shell.querySelector('.nameplate span'), frame: 0 };
    actor.pet = window.attachCrossPet({
      shell, room: elements.workroom, character: agents[agent].character,
      profile: window.crossPetProfiles[agents[agent].art],
      draw: (name, label) => pose(actor, name, label),
    });
    return actor;
  }

  function pose(actor, name, label) {
    if (actor.shell.dataset.pose !== name) {
      const next = actor.frames[1 - actor.frame];
      const source = artPath(actor.agent, poses[actor.agent][name] ?? name);
      next.setAttribute('src', source);
      next.classList.add('on');
      actor.frames[actor.frame].classList.remove('on');
      actor.frame = 1 - actor.frame;
      actor.shell.dataset.pose = name;
    }
    text(actor.caption, label);
  }

  function activityFor(run) {
    if (run.status === 'queued') return { pose: 'ready', label: '等待启动', detail: '派单已登记' };
    const activity = run.activity;
    if (activity?.kind === 'tool' && activity.name) {
      const tool = activity.name.toLowerCase();
      const type = /search|glob|grep|web/.test(tool) ? ['searching', '查找资料']
        : /read|view|list/.test(tool) ? ['reading', '读取内容']
        : /edit|write|patch/.test(tool) ? ['writing', '修改内容']
        : ['running', '调用工具'];
      const recent = Date.now() - Date.parse(activity.at) < 9000;
      return { pose: recent ? type[0] : 'thinking', label: recent ? '刚刚' + type[1] : '执行中', detail: '最近记录 · ' + activity.name };
    }
    if (activity?.kind === 'model') {
      return { pose: 'thinking', label: '执行中', detail: '已观测到模型调用' };
    }
    return run.sessionId
      ? { pose: 'thinking', label: '执行中', detail: 'ZCode 会话已连接' }
      : { pose: 'ready', label: '进程已启动', detail: '等待 ZCode 会话出现' };
  }

  function liveSelection() {
    const runs = snapshot?.runs.filter(active) ?? [];
    const run = runs.find((item) => item.id === selectedId) ?? runs[0];
    selectedId = run?.id ?? null;
    const key = JSON.stringify(runs.map(({ id, title }) => [id, title]));
    if (pickerKey !== key) {
      elements.select.replaceChildren(...runs.map((item) => new Option(item.title, item.id)));
      pickerKey = key;
    }
    elements.picker.hidden = runs.length < 2;
    if (run) elements.select.value = run.id;
    return run;
  }

  function renderScene() {
    const current = liveSelection();
    const run = cue && cue.kind !== 'dispatch' ? cue.run : current;
    elements.quiet.hidden = Boolean(run);
    elements.taskBar.hidden = !run;
    elements.taskFooter.hidden = !run;
    elements.workroom.dataset.idle = String(!run);
    if (run) participants = [run.from, run.to];
    if (participants.join() !== [...actors.keys()].join()) {
      for (const [agent, actor] of actors) if (!participants.includes(agent)) actor.pet.destroy();
      const lineup = participants.map((agent) => actors.get(agent) ?? makeActor(agent));
      actors.clear();
      for (const actor of lineup) actors.set(actor.agent, actor);
      elements.cast.replaceChildren(...lineup.map((actor) => actor.shell));
    }
    stageId = run?.id ?? null;
    for (const actor of actors.values()) actor.pet.setIdle(!run);
    if (!run) return;

    const phase = cue?.run.id === run.id ? cue : null;
    const returning = phase?.kind === 'return';
    const status = phase?.kind === 'dispatch' && !phase.landed ? '派单中'
      : returning && !phase.landed ? '回报中' : statusLabels[run.status];
    text(byId('task-route'), returning ? routeLabel(run.to, run.from) : routeLabel(run.from, run.to));
    text(byId('task-title'), run.title);
    const statusElement = byId('task-status');
    statusElement.dataset.state = run.status;
    text(statusElement, status);
    text(byId('task-model'), run.modelId ? run.modelId : run.requestedModel ? '请求模型 · ' + run.requestedModel : '');

    const sender = actors.get(run.from);
    const worker = actors.get(run.to);
    const activity = activityFor(run);
    if (returning) {
      pose(sender, phase.landed ? 'cheer' : 'ready', phase.landed ? '收到回复' : '接收回复');
      pose(worker, phase.landed ? 'cheer' : 'toss', phase.landed ? '已回报' : '正在交付');
      text(byId('task-detail'), phase.landed ? '回复已写入历史记录' : 'ZCode 正在交回结果');
    } else if (phase?.kind === 'trouble') {
      pose(sender, 'ready', '收到状态');
      pose(worker, 'trouble', statusLabels[run.status]);
      text(byId('task-detail'), run.error || statusLabels[run.status]);
    } else if (phase?.kind === 'dispatch' && !phase.landed) {
      pose(sender, 'toss', '正在派单');
      pose(worker, 'ready', '准备接收');
      text(byId('task-detail'), 'Codex 已提交派单');
    } else {
      pose(sender, 'wait', '等待回报');
      pose(worker, activity.pose, activity.label);
      text(byId('task-detail'), activity.detail);
    }
  }

  function clearCue() {
    if (!cue) return;
    clearTimeout(cue.timer);
    cue.flight?.cancel();
    cue = null;
    elements.flight.replaceChildren();
    for (const actor of actors.values()) delete actor.shell.dataset.gesture;
  }

  function deliver(phase) {
    if (cue !== phase) return;
    phase.landed = true;
    const target = phase.kind === 'return' ? phase.run.from : phase.run.to;
    const actor = actors.get(target);
    if (actor) actor.shell.dataset.gesture = 'catch';
    renderScene();
  }

  function flyEnvelope(phase) {
    if (motionPreference.matches || !Element.prototype.animate) {
      deliver(phase);
      return;
    }
    const isReturn = phase.kind === 'return';
    const room = elements.workroom.getBoundingClientRect();
    const origin = actors.get(isReturn ? phase.run.to : phase.run.from).shell.querySelector('.actor-motion').getBoundingClientRect();
    const destination = actors.get(isReturn ? phase.run.from : phase.run.to).shell.querySelector('.actor-motion').getBoundingClientRect();
    const direction = isReturn ? -1 : 1;
    const x1 = origin.left - room.left + origin.width * (.5 + direction * .18);
    const x2 = destination.left - room.left + destination.width * (.5 - direction * .14);
    const y = origin.top - room.top + origin.height * .58;
    const height = Math.min(76, room.height * .22);
    const at = (x, y, angle, scale) => 'translate(' + (x - 23) + 'px,' + (y - 16) + 'px) rotate(' + angle + 'deg) scale(' + scale + ')';

    const envelope = node('i', 'envelope' + (isReturn ? ' returning' : ''));
    elements.flight.replaceChildren(envelope);
    phase.flight = envelope.animate([
      { transform: at(x1 - direction * 7, y + 9, -direction * 18, .65), opacity: 0 },
      { transform: at(x1, y, -direction * 12, 1), opacity: 1, offset: .18 },
      { transform: at((x1 + x2) / 2, y - height, direction * 14, 1.16), opacity: 1, offset: .55 },
      { transform: at(x2, y - 9, direction * 8, .94), opacity: 1, offset: .9 },
      { transform: at(x2, y + 3, 0, .67), opacity: 0 },
    ], { duration: 820, easing: 'ease-in-out', fill: 'both' });
    phase.flight.finished.then(() => {
      envelope.remove();
      deliver(phase);
    }, () => {});
  }

  function startCue(kind, run) {
    clearCue();
    const phase = { kind, run, landed: false };
    cue = phase;
    text(elements.announcement, routeLabel(run.from, run.to) + ' · ' + run.title +
      ' · ' + (kind === 'dispatch' ? '已派单' : statusLabels[run.status]));
    renderScene();
    if (kind !== 'trouble') flyEnvelope(phase);
    phase.timer = setTimeout(() => {
      if (cue !== phase) return;
      clearCue();
      renderScene();
    }, kind === 'dispatch' ? 1220 : 2650);
  }

  function historyEntry(run) {
    const item = node('li');
    const details = node('details', 'history-entry');
    const summary = node('summary');
    details.dataset.id = run.id;
    const meta = node('span', 'entry-top');
    const chip = node('span', 'chip', statusLabels[run.status]);
    chip.dataset.state = run.status;
    meta.append(node('span', 'entry-route', routeLabel(run.from, run.to)), chip);
    summary.append(meta, node('span', 'entry-title', run.title));
    const reply = run.response || run.error;
    if (reply) summary.append(node('span', 'entry-preview', reply.slice(0, 170)));
    const content = node('div', 'entry-content');
    const timestamp = run.finishedAt ?? run.updatedAt;
    const date = new Date(timestamp);
    const when = Number.isNaN(date.getTime()) ? '' : timeFormat.format(date);
    if (when) {
      const time = node('time', '', when);
      time.dateTime = timestamp;
      const dateLine = node('p', 'entry-date');
      dateLine.append(time);
      if (run.response) dateLine.append(' · ' + routeLabel(run.to, run.from));
      if (run.modelId) dateLine.append(' · ' + run.modelId);
      content.append(dateLine);
    }
    content.append(node('p', 'entry-reply', reply || statusLabels[run.status]));
    details.append(summary, content);
    item.append(details);
    return item;
  }

  function updateHistory(runs) {
    const entries = runs.filter((run) => !active(run));
    const key = entries.map((run) => run.id + ':' + run.status + ':' + run.finishedAt).join(',');
    if (key === historyKey) return;
    historyKey = key;

    const existing = new Map(Array.from(elements.archive.children, (item) => [item.firstElementChild.dataset.id, item]));
    entries.forEach((run, index) => {
      const item = existing.get(run.id);
      const signature = JSON.stringify([run.status, run.response, run.error, run.modelId, run.finishedAt]);
      let view = item;
      if (!item || item.dataset.signature !== signature) {
        view = historyEntry(run);
        view.dataset.signature = signature;
        view.firstElementChild.open = item?.firstElementChild.open ?? false;
        item?.remove();
      }
      const current = elements.archive.children[index];
      if (view !== current) elements.archive.insertBefore(view, current ?? null);
      existing.delete(run.id);
    });
    for (const item of existing.values()) item.remove();
    byId('history-empty').hidden = entries.length > 0;
  }

  function fresh(time) {
    const elapsed = Date.now() - Date.parse(time);
    return elapsed >= -1000 && elapsed < 9000;
  }

  function applySnapshot(next) {
    const before = snapshot?.runs;
    const viewing = before?.find((run) => run.id === stageId && active(run));
    snapshot = next;
    setConnection('live');
    updateHistory(next.runs);

    const now = viewing && next.runs.find((run) => run.id === viewing.id);
    if (document.visibilityState === 'visible' && now && !active(now) && fresh(now.finishedAt ?? now.updatedAt)) {
      startCue(now.status === 'completed' ? 'return' : 'trouble', now);
      return;
    }
    const incoming = next.runs.find((run) => run.id === selectedId && active(run)) ?? next.runs.find(active);
    if (cue?.kind === 'dispatch' && cue.run.id !== incoming?.id) clearCue();
    const newEntry = before && incoming && !before.some((run) => run.id === incoming.id);
    if (!cue && newEntry && document.visibilityState === 'visible' && fresh(incoming.at)) {
      startCue('dispatch', incoming);
      return;
    }
    renderScene();
  }

  async function poll() {
    let delay = 750;
    try {
      const reply = await fetch('/api/live', { cache: 'no-store', signal: AbortSignal.timeout(4500) });
      if (!reply.ok) throw new Error('Live API unavailable');
      const next = await reply.json();
      if (!Array.isArray(next.runs)) throw new Error('Invalid live snapshot');
      applySnapshot(next);
    } catch {
      snapshot = null;
      clearCue();
      setConnection('lost');
      renderScene();
      delay = 2300;
    }
    setTimeout(poll, delay);
  }

  elements.select.addEventListener('change', () => {
    selectedId = elements.select.value;
    clearCue();
    renderScene();
  });

  for (const message of window.trioDemoHistory) {
    const item = node('li');
    item.append(node('small', '', message.route), node('h3', '', message.title));
    if (message.body) item.append(node('p', '', message.body));
    byId('demo-messages').append(item);
  }

  renderScene();
  if (location.protocol === 'file:') setConnection('offline');
  else poll();
})();
