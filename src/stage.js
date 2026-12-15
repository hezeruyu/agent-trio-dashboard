(() => {
  'use strict';

  const desktop = location.protocol === 'http:' && location.hostname === '127.0.0.1'
    && new URLSearchParams(location.search).get('desktop') === '1';
  const companion = desktop && new URLSearchParams(location.search).get('companion') === '1'
    ? window.trioCompanion.mount(window.chrome?.webview, resetSeats) : null;
  const wakes = desktop && window.trioWindowFocus.tracker();
  const windowTitle = 'Agent Trio Live [' + location.port + ']';
  if (desktop) document.title = windowTitle;
  const agents = { gemini:{name:'Antigravity'}, codex:{name:'Codex'}, zcode:{name:'ZCode'} };
  const {identify, participant} = window.trioIdentity;
  const statusLabels = {
    cancelled: '已取消', queued: '已派单', running: '执行中', completed: '已回报', failed: '执行失败', interrupted: '执行中断',
  };
  const poses = {wait:'idle', ready:'listening', toss:'delegating', cheer:'happy', trouble:'oops'};
  const connectionLabels = {
    connecting: '正在连接',
    indexing: '正在读取',
    live: '实时连接',
    offline: '离线浏览',
    lost: '连接中断',
  };
  const emptyStates = {
    connecting: ['等待连接本地服务', ''],
    indexing: ['首次读取任务历史', ''],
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
  const artPath = (family, pose) => {
    const image = poses[pose] ?? pose;
    const folder = 'assets/crosspet/' + family + '/';
    const url=folder+image+'.webp';
    const art=window.trioBundledArt;
    return art ? art[url] ?? art[folder+'idle.webp'] : url;
  };
  const stateLabel = run => run.position > 0 ? '排队中' : run.activity?.kind === 'unknown' ? '状态待确认' : statusLabels[run.status];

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
  let offlineHistory=[];
  let selectedId = null;
  let stageId = null;
  let cue = null;
  let pickerKey = '';
  let historyKey = null;
  const actors = new Map();
  const company = window.trioCompany.mount(actors, motionPreference, window.trioStarPass.start);
  const island = window.trioIsland.mount({byId, text, company, motion:motionPreference, active});
  const office = window.trioOffice.mount(actors, motionPreference, elements.flight);
  // One measurement per hovered control and surface, even during fast mouse moves.
  let highlightFrame, pointer;
  document.addEventListener('pointermove', event => {
    if (motionPreference.matches || event.pointerType !== 'mouse') return;
    pointer = event;
    if (highlightFrame) return;
    highlightFrame = requestAnimationFrame(() => {
      highlightFrame = null;
      const {target, clientX, clientY} = pointer;
      if (!target?.isConnected || motionPreference.matches) return;
      const surface = target.closest('.stage, .app-bar, .archive');
      const lens = target.closest('.app-bar button, .switcher-item, .history-entry, dialog button');
      for (const el of [surface, lens]) {
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const prefix = el === lens ? '--lens-' : '--glint-';
        el.style.setProperty(prefix + 'x', (clientX - rect.left) * 100 / rect.width + '%');
        el.style.setProperty(prefix + 'y', (clientY - rect.top) * 100 / rect.height + '%');
      }
    });
  }, { passive: true });

  const historyToggle = byId('history-toggle');
  const archivePane = byId('archive-pane');
  // Drag offsets belong to the current layout, never to the next set of seats.
  function resetSeats() {
    if (company.inRound()) company.interrupt();
    for (const {pet} of actors.values()) pet.resetSeat?.();
  }
  historyToggle.onclick = () => {
    resetSeats();
    const collapsing = !archivePane.hidden;
    archivePane.hidden = collapsing;
    historyToggle.setAttribute('aria-expanded', String(!collapsing));
    historyToggle.title = collapsing ? '展开历史记录' : '收起历史记录';
    if (!collapsing && matchMedia('(max-width: 830px)').matches)
      archivePane.scrollIntoView({block: 'start', behavior: motionPreference.matches ? 'instant' : 'smooth'});
  };

  function updateIdleNotice() {
    const idle = elements.workroom.dataset.idle === 'true';
    const live = elements.connection.dataset.mode === 'live';
    elements.quiet.hidden = !idle || live || elements.connection.dataset.mode === 'demo';
    const badge = companion ? byId('pet-state') : elements.connection;
    const hint = idle && live ? '暂无派单。点击角色摸头，右键查看更多互动。' : '';
    if (badge.title !== hint) badge.title = hint;
  }

  function setConnection(mode) {
    elements.connection.dataset.mode = mode;
    text(elements.connection, connectionLabels[mode]);
    const [title, message] = emptyStates[mode] ?? ['', ''];
    text(byId('quiet-title'), title);
    text(byId('quiet-message'), message);
    updateIdleNotice();
  }

  function makeActor(agent, identity) {
    const shell = byId('actor-template').content.firstElementChild.cloneNode(true);
    const {art, character} = identity;
    shell.dataset.agent = agent;
    shell.dataset.art = art;
    shell.querySelector('.nameplate b').textContent = agents[agent].name;
    const actor = {agent, art, shell, frames:shell.querySelectorAll('.pose'), caption:shell.querySelector('.nameplate em'), frame:0};
    actor.speech = shell.querySelector('.live-speech');
    if (art === 'unknown') {
      shell.querySelector('.pet-options').hidden = true;
      shell.querySelector('.actor-body').hidden = true;
      shell.querySelector('.actor-motion').append(node('i','envelope'));
      actor.pet = {setIdle() {}, destroy() {}};
      return actor;
    }
    if (art !== 'gemini') shell.querySelector('.blink').src = artPath(art, 'idle-blink');
    actor.pet = window.attachCrossPet({
      shell, room: elements.workroom, character, company, agent,
      profile: window.crossPetProfiles[art] ?? { poke: 'surprised', lines: {} },
      draw: (name, label) => pose(actor, name, label),
    });
    return actor;
  }

  function pose(actor, name, label) {
    if (actor.art !== 'unknown' && actor.shell.dataset.pose !== name) {
      const next = actor.frames[1 - actor.frame];
      const source = artPath(actor.art, name);
      next.setAttribute('src', source);
      next.classList.add('on');
      actor.frames[actor.frame].classList.remove('on');
      actor.frame = 1 - actor.frame;
      actor.shell.dataset.pose = name;
    }
    text(actor.caption, label);
  }

  function activityFor(run) {
    if (run.status === 'queued') return { pose: 'ready', label: '等待启动', detail: run.position > 0 ? '等待队列第 ' + run.position + ' 位' : '派单已登记' };
    const activity = run.activity;
    if (activity?.kind === 'unknown') return { pose: 'ready', label: '待确认', detail: '等待进程状态更新' };
    if (activity?.kind==='event' && Object.hasOwn(window.trioActivity.descriptions,activity.phase)) {
      const [pose,label]=window.trioActivity.descriptions[activity.phase];
      const recent=Date.now()-Date.parse(activity.at)<9000;
      return {pose:recent?pose:'thinking',label:recent?label:'执行中',detail:'最近记录 · '+label};
    }
    if (run.to !== 'zcode' || run.command === 'resume') {
      return { pose: 'thinking', label: '执行中', detail: agents[run.to].name + ' · 派单进程运行中' };
    }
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

  function pickerState(run) {
    if (run.cancelling) return '取消中';
    if (run.position > 0) return '排队 #' + run.position;
    return stateLabel(run);
  }

  function pickerModelBadge(run, info = identify(run)) {
    const prefix = info.source === '实际模型' ? '实报 · '
      : info.source === '请求模型' ? '请求 · '
      : info.source === '记录模型' ? '记录 · ' : '';
    const raw = (run?.modelId || run?.requestedModel || '').split('/').at(-1);
    const label = info.source === '模型待确认' ? '模型未知' : prefix + (info.art !== 'unknown' ? info.name : raw || info.name);
    return { label, source: info.source, detail: info.detail };
  }

  function selectActiveRun(id, focusTarget = false) {
    if (!id || (selectedId === id && stageId === id)) return;
    selectedId = id;
    clearCue();
    renderScene();
    if (focusTarget) {
      const strip = byId('active-switcher');
      const target = strip?.querySelector('[data-run-id="' + CSS.escape(id) + '"]');
      target?.focus();
    }
  }

  function bindSwitcherKeys(strip) {
    if (!strip || strip.dataset.bound) return;
    strip.dataset.bound = '1';
    strip.addEventListener('keydown', (event) => {
      const buttons = [...strip.querySelectorAll('.switcher-item')];
      if (!buttons.length) return;
      const index = buttons.indexOf(document.activeElement);
      if (index === -1) return;
      let next = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % buttons.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = buttons.length - 1;
      if (next >= 0) {
        event.preventDefault();
        const button = buttons[next];
        button.focus();
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        selectActiveRun(button.dataset.runId);
      }
    });
  }

  function liveSelection() {
    const runs = snapshot?.runs.filter(active) ?? [];
    const run = runs.find((item) => item.id === selectedId) ?? runs[0];
    selectedId = run?.id ?? null;
    const strip = byId('active-switcher');
    bindSwitcherKeys(strip);
    const key = JSON.stringify(runs.map((item) => [
      item.id, item.title, item.from, item.to, item.status, item.position,
      item.cancelling, item.activity?.kind, item.modelId, item.requestedModel, item.modelSource,
    ]));
    if (pickerKey !== key) {
      elements.select.replaceChildren(...runs.map((item) => {
        const model = pickerModelBadge(item);
        return new Option(item.title + ' · ' + routeLabel(item.from, item.to) + ' · ' + pickerState(item) + ' · ' + model.label, item.id);
      }));
      text(byId('active-summary'), runs.length + ' 项任务');
      if (strip) {
        strip.replaceChildren(...runs.map((item) => {
          const button = node('button', 'switcher-item');
          button.type = 'button';
          button.dataset.runId = item.id;
          button.dataset.state = item.position > 0 ? 'queued-wait' : item.status;
          const routeText = routeLabel(item.from, item.to);
          const stateText = pickerState(item);
          const model = pickerModelBadge(item);
          button.title = item.title + '\n' + routeText + ' · ' + stateText + '\n' + model.detail;
          const top = node('span', 'switcher-top');
          top.append(node('span', 'switcher-title', item.title));
          const stateBadge = node('span', 'switcher-state', stateText);
          stateBadge.dataset.state = item.position > 0 ? 'queued' : item.status;
          top.append(stateBadge);
          const meta = node('span', 'switcher-meta');
          meta.append(node('span', 'switcher-route', routeText));
          const modelSpan = node('span', 'switcher-model', model.label);
          modelSpan.dataset.source = model.source;
          meta.append(modelSpan);
          button.append(top, meta);
          button.addEventListener('click', () => selectActiveRun(item.id));
          return button;
        }));
      }
      pickerKey = key;
    }
    const multi = runs.length >= 2;
    const showingResult = cue && cue.kind !== 'dispatch';
    elements.picker.hidden = !multi;
    if (strip) {
      strip.hidden = !multi;
      for (const button of strip.querySelectorAll('.switcher-item')) {
        const selected = button.dataset.runId === run?.id;
        const current = selected && !showingResult;
        button.classList.toggle('is-current', current);
        if (current) {
          button.setAttribute('aria-current', 'true');
          button.tabIndex = 0;
        } else {
          button.removeAttribute('aria-current');
          button.tabIndex = selected ? 0 : -1;
        }
      }
    }
    if (run) elements.select.value = run.id;
    return run;
  }

  // Keep links within the returned window. Never infer a parent from session IDs.
  function reveal(id) {
    const run = snapshot?.runs.find(r => r.id === id);
    if (!run) return;
    if (active(run)) {
      selectedId = id;
      clearCue();
      renderScene();
      elements.taskBar.scrollIntoView({ block: 'nearest' });
    } else {
      if (![...elements.archive.querySelectorAll('details')].some(d=>d.dataset.id===id)) resetFilters();
      const details = [...elements.archive.querySelectorAll('details')].find(d => d.dataset.id === id);
      if (!details) return;
      if (archivePane.hidden) historyToggle.click();
      details.open = true;
      details.querySelector('summary').focus();
      details.scrollIntoView({ block: 'nearest' });
    }
  }

  let familyKey;
  function renderFamily(current) {
    const box = byId('family');
    const runs = snapshot?.runs ?? [];
    const byRun = new Map(runs.map(r => [r.id, r]));
    const children = new Map();
    for (const r of runs) {
      if (!r.parentId || !byRun.has(r.parentId)) continue;
      if (!children.has(r.parentId)) children.set(r.parentId, []);
      children.get(r.parentId).push(r);
    }
    let root = current || runs.find(r => children.has(r.id) || byRun.has(r.parentId));
    const seen = new Set();
    while (root && byRun.has(root.parentId) && !seen.has(root.id)) {
      seen.add(root.id);
      root = byRun.get(root.parentId);
    }
    box.hidden = !root || !children.has(root.id);
    if (box.hidden) return;
    const rows = [];
    const stack = [[root, 0]];
    seen.clear();
    while (stack.length) {
      const [r, depth] = stack.pop();
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      rows.push([r, depth]);
      for (const child of children.get(r.id) ?? []) stack.push([child, depth + 1]);
    }
    const key = JSON.stringify([current?.id, rows.map(([r,d]) => [r.id, d, r.status, r.title, r.activity?.kind])]);
    if (key === familyKey) return;
    familyKey = key;
    text(byId('family-title'), current ? '当前调用链' : '最近一次嵌套调用');
    byId('family-list').replaceChildren(...rows.map(([r, depth]) => {
      const button = node('button', depth ? 'family-row child' : 'family-row');
      button.type = 'button';
      button.style.marginInlineStart = Math.min(depth, 3) * 14 + 'px';
      if (r.id === current?.id) button.setAttribute('aria-current', 'true');
      button.append(node('span', 'route', routeLabel(r.from, r.to)),
        node('span', 'family-task', r.title));
      const chip = node('span', 'chip', stateLabel(r));
      chip.dataset.state = r.status;
      button.append(chip);
      button.addEventListener('click', () => reveal(r.id));
      return button;
    }));
  }

  const workflow=window.trioFlow;
  const dispatchKey=new URLSearchParams(location.hash.slice(1)).get('dispatch');
  const auth=dispatchKey?{'X-Trio-Key':dispatchKey}:{};
  let simulateSubmit,simulateQueue,queueKey;
  const ui={byId,node,text,routeLabel,auth,getSnapshot:()=>snapshot,isDemo:()=>Boolean(simulateSubmit)};
  const trace=window.trioActivity.install({...ui,active,statusLabels});
  window.installArchive({...ui,trace,statusLabels});
  const {fromHistory,showAvailability,forgetDraft}=window.installTrioComposer({
    ...ui,agents,relaySteps,
    sendDemo:job=>simulateSubmit(job),
    onAccepted(id){
      selectedId=id;
      goTo([null]);
    },
  });

  function relaySteps(list,kind,number,from,to,finished) {
    const names=[to,workflow.nextAgent(from,to),from];
    const preset=workflow.presets[kind];
    list.replaceChildren(...preset.steps.map((label,i)=>{
      const person=names[(i-number+4)%3];
      const item=node('li');
      item.dataset.phase=i+1<number || (i+1===number && finished)?'done':i+1===number?'now':'later';
      if(i+1===number) item.setAttribute('aria-current','step');
      item.append(node('span','',String(i+1)+' · '+label),node('strong','',agents[person].name));
      return item;
    }));
  }
  function actionLabel(run) {
    if (run.status!=='completed') return '重试派单';
    if (!run.flow || run.flow.step===3) return '交给下一位';
    return '准备'+workflow.presets[run.flow.kind].steps[run.flow.step];
  }
  let relayKey;
  function renderRelay(run) {
    const rows=snapshot?.runs ?? [];
    const focus=(run?.flow && rows.find(r=>r.id===run.id)) || rows.find(r=>r.flow);
    const box=byId('relay');
    box.hidden=!focus;
    if (!focus) { relayKey=null; return; }
    const {kind,step:number}=focus.flow;
    const completed=focus.status==='completed';
    const next=rows.find(r=>r.flow && (r.handoffOf===focus.id || r.retryOf===focus.id));
    const enabled=Boolean(simulateSubmit || snapshot?.dispatchRoot);
    const key=JSON.stringify([focus.id,focus.status,focus.revision,enabled,next?.id]);
    if (key===relayKey) return;
    relayKey=key;
    text(byId('relay-heading'),workflow.presets[kind].name+' · 三方接力');
    relaySteps(byId('relay-steps'),kind,number,focus.from,focus.to,completed);
    const waiting=completed && number<3 && !next;
    const failed=!active(focus) && !completed;
    const state=next?'已有后续任务':waiting?'等待确认下一步':completed?'全部回报':failed?'已暂停 · '+statusLabels[focus.status]:stateLabel(focus);
    text(byId('relay-note'),state+' · '+focus.title);
    const action=byId('relay-action');
    const canAdvance=(waiting || failed) && enabled && !next;
    text(action,next?'查看后续':canAdvance?actionLabel(focus):'查看任务');
    action.onclick=()=>canAdvance?fromHistory(focus,failed):reveal(next?.id || focus.id);
  }
  const toggleQueue=byId('queue-toggle'), promote=byId('queue-first'), policy=byId('queue-policy');
  let changingQueue=false, queueError='';
  async function changeQueue(action,values={}) {
    if(!snapshot?.queueState || changingQueue) return;
    changingQueue=true;
    queueError='';
    const body={action,...values,revision:snapshot.queueState.revision};
    byId('queue-tools').inert=true;
    try {
      if(simulateQueue) simulateQueue(body);
      else {
        const reply=await fetch('/api/queue',{method:'POST',headers:{...auth,'Content-Type':'application/json','X-Trio-Action':'queue'},
          body:JSON.stringify(body),signal:AbortSignal.timeout(6000)});
        if (reply.status===409) queueError='队列刚有变化，请核对后再操作。';
        else if (!reply.ok) queueError='无法调整队列，请检查本机派单链接。';
        // Polling may have advanced the queue while this request was in flight.
        // Refresh order and controls together instead of applying a stale reply.
        await reply.text();
        revision++;
        clearTimeout(timer);
        snapshotTag=null;
        await poll();
      }
    } catch { queueError='操作状态待确认，请先检查队列。'; }
    finally {
      changingQueue=false;
      byId('queue-tools').inert=false;
      renderQueue(liveSelection());
    }
  }
  toggleQueue.onclick=()=>changeQueue(snapshot.queueState.paused?'resume':'pause');
  policy.onchange=()=>changeQueue('failure-policy',{enabled:policy.checked});
  promote.onclick=()=>changeQueue('promote',{id:promote.dataset.id});
  function renderQueue(run) {
    byId('archive-open').hidden=!simulateSubmit && (!snapshot || snapshot.history?.limit===0);
    byId('compose').hidden=!simulateSubmit && !snapshot?.dispatchRoot;
    const rows=(snapshot?.runs??[]).filter(r=>active(r)&&Number.isInteger(r.position)).sort((a,b)=>a.position-b.position);
    const state=snapshot?.queueState;
    byId('queue').hidden=!rows.length && !state?.paused && !state?.pauseOnFailure;
    byId('queue-tools').hidden=!state;
    if (state) {
      text(toggleQueue,state.paused?'继续队列':'暂停队列');
      policy.checked=state.pauseOnFailure;
      promote.hidden=!(run?.position>1);
      promote.dataset.id=run?.id??'';
      const reason=state.reason==='failure'?'上一项执行失败，队列已暂停。':'队列已暂停，运行中的任务会继续。';
      const notice=queueError || (state.paused?reason:'');
      text(byId('queue-notice'),notice);
      byId('queue-notice').hidden=!notice;
    }
    const key=JSON.stringify([run?.id,rows.map(r=>[r.id,r.title,r.position,r.cancelling])]);
    if(queueKey===key) return;
    queueKey=key;
    text(byId('queue-count'),rows.filter(r=>r.position>0).length+' 项等待');
    byId('queue-list').replaceChildren(...rows.map(r=>{
      const button=node('button','family-row');
      if (r.id===run?.id) button.setAttribute('aria-current','true');
      button.append(node('span','route',routeLabel(r.from,r.to)),node('span','family-task',r.title),
        node('span','chip',r.cancelling?'取消中':r.position?'等待 '+r.position:stateLabel(r)));
      button.onclick=()=>reveal(r.id);
      return button;
    }));
  }

  // Reply previews are scoped to this window. Automatic desktop wakes and
  // live links start with status-only bubbles, even after a previous opt-in.
  const preview = byId('preview-replies');
  if (companion) byId('pet-rail').insertBefore(preview, historyToggle);
  let allowPreview = typeof window.trioOfflineDemo === 'function';
  function labelPreview() {
    preview.setAttribute('aria-pressed', String(allowPreview));
    preview.title = allowPreview ? '气泡显示回复原文 · 点击隐藏' : '仅显示动态 · 点击允许本窗口显示回复首行';
  }
  labelPreview();
  preview.onclick = () => {
    allowPreview = !allowPreview;
    labelPreview();
    renderScene();
  };

  function speak(actor, line) {
    const box = actor.speech;
    if (!line) {
      box.hidden = true;
      text(box.lastChild, '');
      return;
    }
    box.dataset.kind = line.kind;
    text(box.firstChild, {reply:'原文', issue:'提醒', status:'动态'}[line.kind]);
    text(box.lastChild, line.text);
    box.hidden = false;
  }
  let expiry;

  const links = byId('ensemble-links');
  const originNode = node('span','route-origin');
  const lanes = [0,1].map(() => {
    const wire=node('span','route-wire');
    wire.setAttribute('aria-hidden','true');
    const button=node('button','branch');
    button.type='button';
    button.append(node('span','route'), node('span','phase'));
    return {wire,button};
  });
  links.append(originNode,...lanes.flatMap(({wire,button})=>[wire,button]));
  let ensemble = null;

  function showLinks(runs, focus) {
    links.hidden = !ensemble;
    elements.workroom.dataset.ensemble = ensemble?.kind ?? '';
    if (!ensemble) return;
    const chain = ensemble.kind === 'chain';
    links.dataset.layout=ensemble.kind;
    text(originNode,agents[runs[0].from].name);
    links.setAttribute('aria-label', chain ? '嵌套调用' : '同一客户端的并行派单');
    runs.forEach((item, i) => {
      const {button,wire}=lanes[i];
      const route = routeLabel(item.from, item.to);
      const inFlight = cue && !cue.landed && (cue.run.id === item.id || cue.peer?.id === item.id);
      const state = inFlight && cue.kind === 'return' ? '回报中'
        : inFlight && cue.kind === 'dispatch' ? '派单中'
        : active(item) ? activityFor(item).label : stateLabel(item);
      text(button.firstChild, agents[item.to].name);
      const notice = !inFlight && window.trioActivity.quietNotice(item);
      text(button.lastChild, notice?.text ?? state);
      button.setAttribute('aria-label',route+' · '+(notice?.text ?? state));
      wire.dataset.flow=inFlight ? cue.kind : '';
      wire.classList.toggle('selected',item.id===focus?.id);
      button.lastChild.dataset.level = notice?.level ?? '';
      button.title = item.title + ' · ' + identify(item).detail;
      button.setAttribute('aria-pressed', String(item.id === focus.id));
      button.disabled = !active(item);
      button.onclick = () => selectActiveRun(item.id);
    });
  }

  function renderScene() {
    const current = liveSelection();
    // Polling can retire, restart or cancel the task a cue belongs to. Drop
    // its flight and gesture instead of landing a stale envelope on a new scene.
    if (cue && snapshot) {
      const source = snapshot.runs.find(r => r.id === cue.run.id);
      const stale = !source || (cue.kind === 'dispatch'
        ? !active(source) || source.cancelling || awaiting.has(source.id)
        : source.status !== cue.run.status);
      if (stale) clearCue();
    }
    const run = cue && cue.kind !== 'dispatch' ? cue.run : current;
    if (run) company.setIdle(false);
    renderFamily(run);
    renderQueue(run);
    renderRelay(run);
    trace.render(run);
    if (desktop && !run) {
      document.title = windowTitle;
      companion?.update(null, elements.connection.dataset.mode === 'live' ? '待机' : elements.connection.textContent);
    }
    elements.taskBar.hidden = !run;
    elements.taskFooter.hidden = !run;
    elements.workroom.dataset.idle = String(!run);
    updateIdleNotice();
    const rows = snapshot?.runs ?? [];
    const phase = run && cue?.run.id === run.id ? cue : null;
    // Preserve the actual seats for the duration of a live receipt only.
    const receipt = phase && phase.kind !== 'dispatch';
    ensemble = !run ? null : receipt ? phase.seats : window.trioEnsemble.plan(rows, run.id);
    let routes = ensemble?.ids.map(id => rows.find(r => r.id === id)) ?? [];
    if (routes.some(r => !r || (r.id !== run.id && (!active(r) || r.cancelling || awaiting.has(r.id))))) {
      ensemble = null;
      routes = [];
    }
    if (phase?.peer && !routes.some(r => r.id === phase.peer.id)) {
      phase.secondFlight?.cancel();
      phase.secondSnap?.remove();
      phase.peer = null;
    }
    showLinks(routes, run);
    const members = window.trioEnsemble.members(run, ensemble);
    const inbound = agent => routes.find(r => r.to === agent);
    const lineup = members.map(agent => {
      const current = actors.get(agent);
      // Keep ZCode's last familiar mascot without duplicating GPT or Gemini.
      const identity = !run && agent === 'zcode' && ['deepseek','kimi','minimax'].includes(current?.art)
        ? { ...identify({modelId:current.art}), source:'形象', detail:'待机角色' }
        : participant(agent, inbound(agent) ?? routes[0] ?? run, rows);
      const actor = current?.art === identity.art ? current : makeActor(agent, identity);
      const requested = identity.source === '请求模型';
      const label = actor.shell.querySelector('strong');
      text(label, (requested ? '请求 · ' : '') + identity.name);
      const harness = actor.shell.querySelector('.nameplate b');
      harness.hidden = !run;
      harness.setAttribute('aria-label', '执行客户端 ' + agents[agent].name);
      actor.shell.title = agents[agent].name + ' · ' + identity.detail;
      return actor;
    });
    if (lineup.length !== elements.cast.children.length || lineup.some((actor, i) => elements.cast.children[i] !== actor.shell)) {
      window.trioCompany.changeCast(elements.cast, actors, lineup, motionPreference);
    }
    if (stageId !== run?.id || !run || !active(run)) stopNotice.hidden = true;
    stageId = run?.id ?? null;
    const cancelling = run && (run.cancelling || awaiting.has(run.id));
    const demoAction=document.getElementById("demo-finish");
    if (demoAction) {
      demoAction.disabled=!run || !active(run) || run.position>0;
      byId('demo-fail').disabled=demoAction.disabled;
    }
    stopButton.hidden = !run || !active(run) || !(run.cancellable || cancelling);
    stopButton.disabled = Boolean(cancelling);
    text(stopButton, cancelling ? '取消请求中…' : '取消任务');
    elements.workroom.dataset.handoff = phase?.kind ?? '';
    elements.workroom.toggleAttribute('data-landed', Boolean(phase?.landed));
    // Gestures belong to one cue only. Without an active handoff, retire them
    // so a later switch or failure never inherits an old landing effect.
    if (!phase) for (const actor of actors.values()) delete actor.shell.dataset.gesture;
    const role = office.update(run, routes, phase, cancelling);
    clearTimeout(expiry);
    const now = Date.now();
    let nextExpiry = Infinity;
    const waiting = run && !phase && !cancelling && active(run) ? routes[0]?.from ?? run.from : null;
    for (const actor of actors.values()) {
      actor.pet.setIdle(!run);
      const job = inbound(actor.agent) ?? (actor.agent === run?.to ? run : null);
      const line = !document.hidden && run && window.trioSpeech.line({
        agent:actor.agent, job, run, phase, now, cancelling,
        pose:job && activityFor(job).pose, target:agents[run.to].name,
        allowPreview:allowPreview && !snapshot?.metadataOnly,
      });
      speak(actor, line);
      if (line?.until) nextExpiry = Math.min(nextExpiry, line.until);
      const handingOff = phase && !phase.landed && [run.from,run.to,phase.peer?.to].includes(actor.agent);
      actor.shell.toggleAttribute('data-working', job?.status === 'running' && !handingOff &&
        !job.cancelling && !awaiting.has(job.id));
      if (ensemble && actor.agent !== run.to && actor.agent !== run.from) {
        if (handingOff) pose(actor, 'surprised', '准备接收');
        else if (job) {
          const other = activityFor(job);
          pose(actor, other.pose, other.label);
        } else pose(actor, 'wait', '等待回报');
      }
      actor.shell.toggleAttribute('data-waiting', Boolean(waiting) && actor.agent === waiting);
    }
    // Offline demonstrations have no polling clock to expire old activity.
    if (Number.isFinite(nextExpiry)) expiry = setTimeout(renderScene, Math.max(1, nextExpiry - Date.now()));
    if (!run) {
      company.setIdle(true);
      island.render(null);
      return;
    }

    const returning = phase?.kind === 'return';
    const status = cancelling && active(run) ? '正在取消'
      : phase?.kind === 'dispatch' && !phase.landed ? '派单中'
      : returning && !phase.landed ? '回报中'
      : active(run) ? stateLabel(run) : statusLabels[run.status];
    const context = !ensemble ? '' : ensemble.kind === 'chain' ? '嵌套调用 · ' : '并行派单 · ';
    text(byId('task-route'), context + (run.command === 'resume' ? '续接 · ' : '') + (returning ? routeLabel(run.to, run.from) : routeLabel(run.from, run.to)));
    text(byId('task-title'), run.title);
    const statusElement = byId('task-status');
    statusElement.dataset.state = cancelling && active(run) ? 'cancelling' : run.status;
    text(statusElement, status);
    companion?.update(run,status,byId('task-route').textContent,phase?.kind === 'dispatch');
    if (desktop) document.title = windowTitle + ' · ' + status;
    const modelDetail=identify(run).detail;
    text(byId('task-model'),modelDetail);
    island.render(run,phase,cancelling,rows,modelDetail);

    const sender = actors.get(run.from);
    const worker = actors.get(run.to);
    const activity = activityFor(run);
    if (returning) {
      pose(sender, phase.landed ? 'surprised' : 'ready', phase.landed ? '收到回复' : '接收回复');
      pose(worker, phase.landed ? 'cheer' : 'toss', phase.landed ? '已回报' : '正在交付');
      text(byId('task-detail'), phase.landed ? (run.metadataOnly?'已记录状态，未保存回复':'回复已写入历史记录') : agents[run.to].name + ' 正在交回结果');
    } else if (phase?.kind === 'cancelled' || cancelling) {
      const done = phase?.kind === 'cancelled';
      pose(sender, 'wait', done ? '已收回' : '请求取消');
      pose(worker, 'ready', done ? '已取消' : '等待确认');
      text(byId('task-detail'), done ? '取消记录已保存' : '正在等待客户端确认取消');
    } else if (phase?.kind === 'trouble') {
      pose(sender, 'ready', '收到状态');
      pose(worker, 'trouble', statusLabels[run.status]);
      text(byId('task-detail'), run.error || statusLabels[run.status]);
    } else if (phase?.kind === 'dispatch' && !phase.landed) {
      pose(sender, 'toss', '正在派单');
      pose(worker, 'surprised', '准备接收');
      text(byId('task-detail'), agents[run.from].name + ' 已提交派单');
    } else {
      if (ensemble?.kind === 'chain' && inbound(run.from)) {
        const parent = activityFor(inbound(run.from));
        pose(sender, parent.pose, parent.label);
      } else {
        const supervise = role?.mode === 'wait' && role.top === sender.agent;
        pose(sender, supervise ? (sender.art === 'gpt' ? 'proud' : 'toss') : 'wait',
          run.position > 0 ? '等待队列' : '等待回报');
      }
      pose(worker, activity.pose, activity.label);
      text(byId('task-detail'), activity.detail);
    }
  }

  function clearCue() {
    if (!cue) return;
    clearTimeout(cue.timer);
    if (cue.frame) cancelAnimationFrame(cue.frame);
    cue.receipt?.removeAttribute('data-received');
    cue.flight?.cancel();
    cue.secondFlight?.cancel();
    cue = null;
    elements.flight.replaceChildren();
    for (const actor of actors.values()) delete actor.shell.dataset.gesture;
  }

  function linger(phase, duration) {
    if (cue !== phase) return;
    if (phase.kind !== 'dispatch') {
      phase.receipt = [...elements.archive.querySelectorAll('details')].find(d => d.dataset.id === phase.run.id);
      phase.receipt?.setAttribute('data-received', phase.kind);
    }
    phase.timer = setTimeout(() => {
      if (cue !== phase) return;
      clearCue();
      renderScene();
    }, duration);
  }

  function deliver(phase) {
    if (cue !== phase) return;
    phase.landed = true;
    if (phase.kind === 'return') companion?.arrived();
    const target = phase.kind === 'return' ? phase.run.from : phase.run.to;
    const actor = actors.get(target);
    if (actor && phase.flight) {
      actor.shell.dataset.gesture = 'catch';
      const source = phase.kind === 'return' ? phase.run.to : phase.run.from;
      actors.get(source).shell.dataset.gesture = 'release';
    }
    if (phase.peer && phase.secondFlight) actors.get(phase.peer.to).shell.dataset.gesture = 'catch';
    renderScene();
    // A slow paint must not shorten the reaction or erase it before landing.
    linger(phase, phase.kind === 'return' ? 1580 : 630);
  }

  function flyEnvelope(phase) {
    if (cue !== phase) return;
    // WebView2 applies the native resize asynchronously. Measuring the stage
    // inside the mini viewport can give a zero-height route on the first frame.
    if (companion && document.documentElement.dataset.view === 'stage' &&
        (innerWidth < 580 || innerHeight < 400) && !motionPreference.matches) {
      phase.resizeDeadline ??= performance.now() + 850;
      if (performance.now() < phase.resizeDeadline) {
        phase.frame = requestAnimationFrame(() => flyEnvelope(phase));
        return;
      }
    }
    if (motionPreference.matches || !Element.prototype.animate) {
      deliver(phase);
      return;
    }
    const isReturn = phase.kind === 'return';
    const from = actors.get(isReturn ? phase.run.to : phase.run.from);
    const to = actors.get(isReturn ? phase.run.from : phase.run.to);
    if (!from || !to) return deliver(phase);
    const room = elements.workroom.getBoundingClientRect();
    const origin = from.shell.querySelector('.actor-motion').getBoundingClientRect();
    const destination = to.shell.querySelector('.actor-motion').getBoundingClientRect();
    if (!room.width || !room.height) return deliver(phase);
    const direction = destination.left > origin.left ? 1 : -1;
    const prepare = (actor, gesture, toward, step) => {
      actor.shell.style.setProperty('--toward', toward);
      actor.shell.style.setProperty('--stride', toward * step * 100 + '%');
      actor.shell.dataset.gesture = gesture;
    };
    const {approach, arc, launch} = window.trioHandoff;
    const steps = approach(origin, destination, Boolean(phase.peer));
    prepare(from, 'send', direction, steps.send);
    prepare(to, 'expect', -direction, steps.receive);
    const frames = arc(room, origin, destination, isReturn, steps);
    if (!isReturn) window.trioOffice.snap(elements.flight, room, origin, destination, steps);
    if (phase.peer) {
      const peer = actors.get(phase.peer.to);
      const dest = peer.shell.querySelector('.actor-motion').getBoundingClientRect();
      const opposite = approach(origin, dest, true);
      prepare(peer, 'expect', dest.left > origin.left ? -1 : 1, opposite.receive);
      const path = arc(room, origin, dest, false, opposite);
      phase.secondSnap = window.trioOffice.snap(elements.flight, room, origin, dest, opposite);
      phase.secondFlight = launch(elements.flight, path, false, () => {});
    }
    phase.flight = launch(elements.flight, frames, isReturn, () => deliver(phase));
  }

  function startCue(kind, run, peer = null) {
    clearCue();
    const seats = ensemble?.ids.includes(run.id) ? ensemble : null;
    const phase = { kind, run, peer, seats, landed: false };
    cue = phase;
    text(elements.announcement, routeLabel(run.from, run.to) + ' · ' + run.title +
      ' · ' + (kind === 'dispatch' ? '已派单' : statusLabels[run.status]));
    renderScene();
    if (cue !== phase) return;
    if (desktop && kind === 'dispatch') {
      wakes.started(run.id);
      if (phase.peer) wakes.started(phase.peer.id);
    }
    if (kind === 'dispatch' || kind === 'return') flyEnvelope(phase);
    else linger(phase, kind === 'cancelled' ? 1680 : 2650);
  }

  function historyEntry(run) {
    const item = node('li');
    const details = node('details', 'history-entry');
    const summary = node('summary');
    const model = identify(run);
    const kind = run.status === 'cancelled' ? 'note' : run.error || run.status === 'failed' || run.status === 'interrupted' ? 'error'
      : run.metadataOnly ? 'record' : 'reply';
    details.dataset.id = run.id;
    details.dataset.state = run.status;
    details.dataset.kind = kind;

    const timestamp = run.finishedAt ?? run.updatedAt;
    const date = new Date(timestamp);
    const when = Number.isNaN(date.getTime()) ? '' : timeFormat.format(date);

    const head = node('span', 'entry-head');
    const avatar = node('span', 'entry-avatar');
    avatar.dataset.art = model.art;
    if (model.art !== 'unknown') {
      const img = document.createElement('img');
      img.src = artPath(model.art, 'idle');
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      avatar.append(img);
    } else {
      avatar.append(node('i', 'entry-avatar-dot'));
      avatar.setAttribute('aria-hidden', 'true');
    }
    avatar.title = model.detail;

    const main = node('span', 'entry-main');
    const topRow = node('span', 'entry-top');
    const routeText = (run.command === 'resume' ? '续接 · ' : '') + routeLabel(run.from, run.to);
    topRow.append(node('span', 'entry-route', routeText));
    if (run.flow) {
      topRow.append(node('span', 'entry-step', run.flow.step + '/3 · ' + workflow.presets[run.flow.kind].steps[run.flow.step - 1]));
    }
    if (when) {
      const sumTime = node('time', 'entry-time', when);
      sumTime.dateTime = timestamp;
      topRow.append(sumTime);
    }
    const chip = node('span', 'chip', statusLabels[run.status]);
    chip.dataset.state = run.status;
    const titleRow = node('span', 'entry-heading');
    titleRow.append(node('span', 'entry-title', run.title), chip);

    const subRow = node('span', 'entry-sub');
    const badge = node('span', 'entry-model', pickerModelBadge(run, model).label);
    badge.dataset.source = model.source;
    badge.title = model.detail;
    subRow.append(badge);
    if (run.metadataOnly) subRow.append(node('span', 'entry-note', '仅记录'));

    main.append(titleRow, topRow, subRow);
    head.append(avatar, main);
    summary.append(head);

    const reply = run.response || run.error;
    if (reply) {
      const preview = node('span', 'entry-preview', reply.slice(0, 170));
      preview.dataset.kind = kind;
      summary.append(preview);
    }

    const content = node('div', 'entry-content');
    if (when || model.detail) {
      const dateLine = node('p', 'entry-date');
      if (when) {
        const time = node('time', '', when);
        time.dateTime = timestamp;
        dateLine.append(time);
      }
      if (run.response) dateLine.append((when ? ' · ' : '') + routeLabel(run.to, run.from));
      if (model.detail) dateLine.append((dateLine.childNodes.length ? ' · ' : '') + model.detail);
      content.append(dateLine);
    }
    if (run.parentId) {
      const parent = (snapshot?.runs ?? offlineHistory).find(item => item.id === run.parentId);
      if (parent) {
        const link = node('button', 'parent-link', '上级任务 · ' + parent.title);
        link.type = 'button';
        link.addEventListener('click', () => reveal(run.parentId));
        content.append(link);
      } else content.append(node('p', 'entry-date', '上级任务未在当前列表中'));
    }
    const facts = [];
    if (Number.isFinite(run.durationMs)) facts.push('耗时 ' + (run.durationMs / 1000).toFixed(2) + ' 秒');
    if (run.permissionMode) facts.push('权限 ' + run.permissionMode);
    if (run.exitCode != null && run.exitCode !== 0) facts.push('退出码 ' + run.exitCode);
    for (const [key, label] of [['inputTokens', '输入'], ['outputTokens', '输出']]) {
      const n = run.usage?.[key];
      if (Number.isSafeInteger(n)) facts.push(label + ' ' + n.toLocaleString('zh-CN') + ' tokens');
    }
    if (facts.length) content.append(node('p', 'entry-date', facts.join(' · ')));

    const bodyKind = run.status === 'cancelled' ? 'note' : run.response ? 'reply' : run.error || run.status === 'failed' || run.status === 'interrupted' ? 'error' : run.metadataOnly ? 'record' : 'note';
    const kindCaption = bodyKind === 'reply' ? '回报正文' : bodyKind === 'error' ? '异常说明' : bodyKind === 'record' ? '仅记录调用' : '状态记录';
    const replyWrap = node('div', 'entry-outcome');
    replyWrap.dataset.kind = bodyKind;
    replyWrap.append(
      node('span', 'entry-outcome-tag', kindCaption),
      node('p', 'entry-reply', reply || (run.metadataOnly && run.status === 'completed' ? '仅记录调用信息，未保存回复正文。' : statusLabels[run.status]))
    );
    content.append(replyWrap);

    if (run.truncated) content.append(node('p', 'failure-hint', '回复过长，历史只保留了开头部分。完整内容请在原客户端查看。'));
    const hint = window.trioJobTools.failureHint(run);
    if (hint) content.append(node('p', 'failure-hint', hint));
    const sourceId = run.retryOf || run.handoffOf;
    if (sourceId) {
      const source = (snapshot?.runs ?? offlineHistory).find(r => r.id === sourceId);
      const caption = run.retryOf ? '重试自' : '交接自';
      if (source) {
        const button = node('button', 'parent-link', caption + ' · ' + source.title);
        button.type = 'button';
        button.onclick = () => reveal(sourceId);
        content.append(button);
      } else content.append(node('p', 'entry-date', caption + ' · ' + sourceId.slice(0, 8)));
    }
    const actions = node('div', 'entry-actions');
    if (simulateSubmit || snapshot?.dispatchRoot) {
      const retry = run.status !== 'completed';
      const next = run.flow && snapshot.runs.find(r => r.flow && (r.handoffOf === run.id || r.retryOf === run.id));
      const button = node('button', 'entry-action', next ? '查看后续' : actionLabel(run));
      button.type = 'button';
      button.onclick = () => next ? reveal(next.id) : fromHistory(run, retry);
      actions.append(button);
    }
    actions.append(trace.link(run));
    content.append(actions);
    details.append(summary, content);
    item.append(details);
    return item;
  }

  const search = byId('search');
  const receiver = byId('target-filter');
  const statusFilter = byId('state-filter');
  const grouping = byId('group');
  const format = n => n.toLocaleString('zh-CN');
  const localDay = new Intl.DateTimeFormat('sv-SE');
  const index = new WeakMap();
  function matches(run, query) {
    if (receiver.value && receiver.value !== run.to) return false;
    if (statusFilter.value && statusFilter.value !== run.status) return false;
    if (!query) return true;
    if (!index.has(run)) index.set(run, [run.title, run.response, run.error, run.modelId,
      run.requestedModel, run.sessionId, run.id, routeLabel(run.from, run.to)].join('\n').toLowerCase());
    return index.get(run).includes(query);
  }
  function usageSummary(entries, loaded) {
    const counted = entries.filter(r => r.usage?.inputTokens != null && r.usage?.outputTokens != null);
    const tokens = counted.reduce((sum, r) => sum + r.usage.inputTokens + r.usage.outputTokens, 0);
    byId('usage').hidden = !entries.length;
    text(byId('totals'), entries.length + ' / ' + loaded + ' 条 · 用量统计' +
      (counted.length ? ' · ' + format(tokens) + ' tokens（' + counted.length + ' 条）' : ''));
    const groups = new Map();
    for (const r of entries) {
      const label = grouping.value === 'day' ? localDay.format(new Date(r.finishedAt || r.updatedAt))
        : grouping.value === 'model' ? (r.modelId || '未回报模型') : agents[r.to].name;
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(r);
    }
    const cards = [];
    for (const [label, rows] of groups) {
      const card = node('div', 'usage-row');
      const successes = rows.filter(r => r.status === 'completed').length;
      const durations = rows.map(r => r.durationMs).filter(Number.isFinite);
      const mean = durations.length ? (durations.reduce((a,b)=>a+b,0)/durations.length/1000).toFixed(1) : null;
      card.append(node('strong','',label), node('p','', '已回报 ' + successes + '/' + rows.length +
        (mean == null ? '' : ' · 平均耗时 ' + mean + ' 秒')));
      const values = node('div', 'counters');
      for (const [key, name] of [['inputTokens','输入'],['outputTokens','输出'],['cacheReadTokens','缓存读取'],['reasoningTokens','推理']]) {
        const data = rows.map(r=>r.usage?.[key]).filter(Number.isSafeInteger);
        values.append(node('span','',name + ' ' + (data.length ? format(data.reduce((a,b)=>a+b,0)) : '—')));
      }
      card.append(values);
      cards.push(card);
    }
    byId('breakdown').replaceChildren(...cards);
  }
  function resetFilters() {
    search.value = receiver.value = statusFilter.value = '';
    updateHistory(snapshot?.runs ?? offlineHistory);
  }
  byId('clear-filters').onclick = resetFilters;
  for (const control of [search, receiver, statusFilter, grouping]) {
    control.addEventListener('input', () => updateHistory(snapshot?.runs ?? offlineHistory));
  }

  const stopDialog = byId('stop-dialog');
  const stopButton = byId('stop-task');
  const stopNotice = byId('stop-notice');
  const awaiting = new Set();
  let simulateStop;
  stopButton.onclick = () => {
    const run = snapshot?.runs.find(r => r.id === stageId);
    if (!run?.cancellable || !active(run)) return;
    stopDialog.dataset.task = run.id;
    text(byId('stop-title').nextElementSibling,run.position>0?'这项任务尚未启动，确认后将从等待队列移除。':
      simulateStop?'只会结束本页的模拟任务。':'将停止本次本地派单及其子进程。已写入的文件不会回滚，远端服务可能仍在运行。');
    stopDialog.returnValue = '';
    text(byId('stop-title'), routeLabel(run.from,run.to) + ' · ' + run.title);
    stopDialog.showModal();
  };
  stopDialog.onclose = async () => {
    if (stopDialog.returnValue !== 'stop') return;
    const id = stopDialog.dataset.task;
    if (!snapshot?.runs.some(r=>r.id === id && active(r) && r.cancellable)) return;
    if (simulateStop) return simulateStop(id);
    awaiting.add(id);
    renderScene();
    try {
      const response = await fetch('/api/cancel/' + encodeURIComponent(id), {
        method:'POST', headers:{...auth,'X-Trio-Action':'cancel'}, signal:AbortSignal.timeout(8000),
      });
      if (response.status !== 202) throw new Error();
    } catch {
      awaiting.delete(id);
      if (stageId === id) {
        stopNotice.hidden = false;
        text(stopNotice, '无法确认取消请求，请检查任务状态和本地服务。');
      }
      renderScene();
    }
  };

  const historySignatures = new WeakMap();
  function updateHistory(runs) {
    const all = runs.filter(r => !active(r));
    for (const run of all) if (run.status==='completed') forgetDraft(run.id);
    const query = search.value.toLowerCase().trim();
    const entries = all.filter(r=>matches(r,query));
    byId('filters').hidden = !all.length && !query && !receiver.value && !statusFilter.value;
    text(byId('history-empty'), all.length ? '已载入的历史中没有匹配记录。' : '完成和中断的派单会留在这里。');
    document.querySelector('.demo-entry').hidden = Boolean(query || receiver.value || statusFilter.value);
    const parents = new Map(runs.map(r => [r.id, r.title]));
    const followups=new Map(runs.filter(r=>r.flow).map(r=>[r.retryOf || r.handoffOf,r.id]));
    const signatureOf = r => JSON.stringify([r.id, r.revision, r.status, r.updatedAt, r.finishedAt, followups.get(r.id),parents.get(r.parentId),parents.get(r.retryOf || r.handoffOf),Boolean(snapshot?.dispatchRoot)]);
    const key = JSON.stringify([all.length, grouping.value, entries.map(signatureOf)]);
    if (key === historyKey) return;
    historyKey = key;
    usageSummary(entries, all.length);
    const existing = new Map(Array.from(elements.archive.children, (item) => [item.firstElementChild.dataset.id, item]));
    entries.forEach((run, index) => {
      const item = existing.get(run.id);
      const signature = signatureOf(run);
      let view = item;
      if (!item || historySignatures.get(item) !== signature) {
        view = historyEntry(run);
        historySignatures.set(view, signature);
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

  function applySnapshot(next) {
    const before = snapshot?.runs;
    // During a receipt the surviving branch is still visible and can finish too.
    const watched = cue?.seats?.ids.includes(selectedId) ? selectedId : stageId;
    const viewing = before?.find((run) => run.id === watched && active(run));
    snapshot = next;
    offlineHistory=[];
    showAvailability();
    for (const id of awaiting) if (!next.runs.some(r=>r.id===id && active(r))) awaiting.delete(id);
    setConnection('live');
    if(next.practice) text(elements.connection,'本地演练');
    updateHistory(next.runs);

    // Only visible routes are eligible for a live receipt. History never replays.
    const visible = Boolean(before) && document.visibilityState === 'visible';
    const now = Date.now();
    // The one-shot desktop wake targets exactly one dispatch, including a
    // cold first snapshot. A normal page load never replays existing runs.
    const focus = desktop && wakes.next(next, !document.hidden, now);
    const dispatch = run => startCue('dispatch', run,
      window.trioEnsemble.coStart(before, next.runs, run.id, visible, now));
    if (focus?.action === 'dispatch') {
      selectedId = focus.id;
      return dispatch(next.runs.find(r => r.id === focus.id));
    } else if (focus?.action === 'receipt' && viewing?.id !== focus.id) {
      reveal(focus.id);
    }
    const finished = viewing && next.runs.find(run => run.id === viewing.id);
    const outcome = viewing && window.trioHandoff.decide({previous:viewing, current:finished, visible, now});
    if (outcome) {
      const peer = ensemble?.ids.find(id => id !== viewing.id);
      if (outcome !== 'dispatch' && peer && next.runs.some(r => r.id === peer && active(r))) selectedId = peer;
      return startCue(outcome, finished);
    }
    if (visible && viewing && ensemble && (!cue || cue.landed) && finished && active(finished)) {
      const peer = ensemble.ids.find(id => id !== viewing.id);
      const previous = before.find(r => r.id === peer);
      const current = next.runs.find(r => r.id === peer);
      const result = window.trioHandoff.decide({previous, current, visible, now});
      if (result && result !== 'dispatch') return startCue(result, current);
    }
    const incoming = next.runs.find(run => run.id === selectedId && active(run)) ?? next.runs.find(active);
    if (cue?.kind === 'dispatch' && cue.run.id !== incoming?.id) clearCue();
    const previous = incoming && before?.find(run => run.id === incoming.id);
    if (!cue && window.trioHandoff.decide({previous, current:incoming, visible, now}) === 'dispatch') {
      return dispatch(incoming);
    }
    renderScene();
  }

  let snapshotTag, timer, revision=0;
  let pages=[null];
  const pager=byId('pager');
  function renderPages(info) {
    byId('archive-warning').hidden=!info?.unreadable;
    pager.hidden=!info || (!info.next && pages.length===1);
    if (pager.hidden) return;
    text(byId('page-status'),'第 '+pages.length+' 页 · 共 '+info.total+' 条'+(info.shortPage?' · 长记录分批显示':''));
    byId('newer').disabled=byId('newest').disabled=pages.length===1;
    byId('older').disabled=!info.next;
  }
  function goTo(next) {
    pages=next;
    revision++;
    snapshotTag=null;
    clearTimeout(timer);
    for(const b of pager.querySelectorAll('button')) b.disabled=true;
    text(byId('page-status'),'正在读取…');
    poll();
  }
  byId('newest').onclick=()=>goTo([null]);
  byId('newer').onclick=()=>goTo(pages.slice(0,-1));
  byId('older').onclick=()=>{
    if(snapshot?.history?.next) goTo([...pages,snapshot.history.next]);
  };
  function pauseLive(mode,message) {
    if (company.inRound()) company.interrupt();
    // Keep the open form and its request ID. Prior snapshots must never
    // authorize new actions while reconnection is pending.
    if (snapshot) offlineHistory=snapshot.runs.filter(r=>!active(r));
    snapshot=null;
    snapshotTag=null;
    clearCue();
    setConnection(mode);
    showAvailability(message);
    if (stopDialog.open) stopDialog.close('dismiss');
    renderPages(null);
    updateHistory(offlineHistory);
    renderScene();
  }

  async function poll() {
    const turn=revision;
    const before=pages.at(-1);
    let delay = document.hidden ? 5000 : 750;
    try {
      const headers = {...auth,'X-Trio-Progress':'1'};
      if (desktop) headers['X-Trio-Window'] = document.hidden ? 'hidden' : 'visible';
      if (snapshot && snapshotTag) headers['If-None-Match']=snapshotTag;
      const reply = await fetch(before?'/api/live?before='+encodeURIComponent(before):'/api/live', { headers, cache: 'no-store', signal: AbortSignal.timeout(4500) });
      if (turn!==revision) return;
      if (reply.status === 304 && snapshot) {
        renderScene();
      } else {
        if (!reply.ok) throw new Error('Live API unavailable');
        const next = await reply.json();
        if (turn!==revision) return;
        if (reply.status===202 && Number.isSafeInteger(next.indexing?.checked) && Number.isSafeInteger(next.indexing.entries)) {
          pauseLive('indexing','正在建立历史索引，请稍候。');
          text(byId('quiet-message'),'已检查 '+next.indexing.checked+' / '+next.indexing.entries+' 个目录项');
          delay=document.hidden?5000:450;
        } else {
          if (!Array.isArray(next.runs)) throw new Error('Invalid live snapshot');
          renderPages(next.history);
          applySnapshot(next);
          snapshotTag = reply.headers.get('ETag');
        }
      }
    } catch {
      if (turn!==revision) return;
      pauseLive('lost','连接中断，暂时无法提交新任务。正在重连，已入队任务可能仍在运行。历史可能已过期。');
      delay = 2300;
    }
    timer=setTimeout(poll, delay);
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

  function retireMotion() {
    clearCue();
    renderScene();
  }
  motionPreference.addEventListener('change', retireMotion);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearCue();
    renderScene();
  });

  renderScene();
  if (typeof window.trioOfflineDemo === 'function') {
    connectionLabels.demo = '离线模拟';
    emptyStates.demo = ['演示任务已完成', '重置演示可再次查看调用链。'];
    const demo=window.trioOfflineDemo({
      applySnapshot,setConnection,node,byId,workflow,clearCue,active,
      select:id=>{selectedId=id;},getStageId:()=>stageId,
    });
    ({simulateSubmit,simulateQueue,simulateStop}=demo);
    demo.display();
    return;
  }
  if (location.protocol === 'file:') setConnection('offline');
  else {
    document.addEventListener('visibilitychange',()=>{
      if (!document.hidden) {
        if (desktop) snapshotTag = null;
        revision++; clearTimeout(timer); poll();
      }
    });
    poll();
  }
})();
