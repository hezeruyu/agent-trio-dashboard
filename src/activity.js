(() => {
  'use strict';
  const descriptions = {
    session: ['listening', '会话已连接'],
    processing: ['thinking', '客户端处理中'],
    command: ['running', '执行命令'],
    files: ['writing', '文件变更'],
    search: ['searching', '检索资料'],
    tool: ['running', '调用工具'],
    reply: ['reading', '返回内容'],
  };
  function elapsed(ms) {
    const n = Math.floor(Math.max(0, ms) / 1000);
    const part = (x) => String(x).padStart(2, '0');
    return (
      (n >= 3600 ? part(Math.floor(n / 3600)) + ':' : '') + part(Math.floor(n / 60) % 60) + ':' + part(n % 60)
    );
  }
  // This only describes the last visible evidence. A quiet client may still
  // be thinking or working on a tool, and the renderer cannot stop a task.
  function quietNotice(run, now = Date.now()) {
    if (run?.status !== 'running' || !run.startedAt || run.cancelling || run.position > 0) return null;
    const times = [run.startedAt, run.updatedAt, run.activity?.at, run.timeline?.at(-1)?.at]
      .map(value => Date.parse(value)).filter(Number.isFinite);
    if (!times.length) return null;
    const minutes = Math.floor((now - Math.max(...times)) / 60000);
    if (minutes < 10) return null;
    return {level:minutes < 30 ? 'yellow' : 'orange', text:minutes + ' 分钟未见新动态'};
  }
  function limits(run) {
    const parts = [];
    if (run.timeoutSeconds === 0) parts.push('总时长不限');
    else if (run.timeoutSeconds) parts.push('上限 ' + elapsed(run.timeoutSeconds * 1000));
    if (run.idleTimeoutSeconds) parts.push('无活动上限 ' + elapsed(run.idleTimeoutSeconds * 1000));
    return parts.join(' · ');
  }
  const timeFormat = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  function install({ byId, node, text, active, routeLabel, statusLabels, getSnapshot, isDemo, auth }) {
    const modal = byId('trace-dialog'),
      bar = byId('run-clock');
    const button = byId('trace-live');
    let displayed, showing, timer;
    function draw(run) {
      const list = byId('trace-list');
      const entries = [];
      const row = (when, title) => {
        const item = node('li');
        const time = new Date(when);
        if (!when || !Number.isFinite(time.getTime())) return;
        const stamp = node('time', '', timeFormat.format(time));
        stamp.dateTime = time.toISOString();
        item.append(stamp, node('span', '', title));
        entries.push(item);
      };
      text(byId('trace-title'), run.title);
      text(byId('trace-route'), routeLabel(run.from, run.to) + ' · ' + statusLabels[run.status]);
      text(byId('trace-id'), run.id);
      const facts = [];
      if (limits(run)) facts.push(limits(run));
      if (run.startedAt) facts.push('启动前 ' + elapsed(Date.parse(run.startedAt) - Date.parse(run.at)));
      if (Number.isFinite(run.durationMs))
        facts.push('执行耗时 ' + (run.durationMs / 1000).toFixed(2) + ' 秒');
      text(byId('trace-facts'), facts.join(' · '));
      row(run.at, '已登记派单');
      row(run.startedAt, '派单进程启动');
      for (const item of run.timeline || []) {
        if (Object.hasOwn(descriptions, item.phase)) row(item.at, descriptions[item.phase][1]);
      }
      if (run.finishedAt) row(run.finishedAt, statusLabels[run.status]);
      else if (run.status === 'interrupted') row(run.updatedAt, '最后一次写入日志');
      list.replaceChildren(...entries);
    }
    const relations = { parent: '子任务', retry: '重试', handoff: '交接', workflow: '接力' };
    const lookup = byId('thread-open'),
      thread = byId('thread-list'),
      message = byId('thread-status');
    let controller;
    function clearThread() {
      controller?.abort();
      controller = null;
      lookup.disabled = false;
      lookup.hidden = !isDemo() && getSnapshot()?.history?.limit === 0;
      text(lookup, '跨页查看调用链');
      message.hidden = true;
      thread.replaceChildren();
    }
    function showThread(data) {
      const details = ['共 ' + data.total + ' 项'];
      if (data.truncated) details.push('只列出关系最近的 ' + data.runs.length + ' 项');
      if (data.missing) details.push('部分来源记录缺失');
      details.push(data.total > 1 ? '按派单时间排列，选择一项查看时间线。' : '暂未发现其他关联。');
      text(message, details.join(' · '));
      text(lookup, '刷新调用链');
      thread.replaceChildren(
        ...data.runs.map((run, index) => {
          const item = node('li');
          const action = node('button');
          action.type = 'button';
          const origin = run.source ? '#' + run.source : '来源缺失';
          const relation = run.relation ? relations[run.relation] + ' ← ' + origin : '发起';
          const step = run.step ? ' · 第 ' + run.step + ' 步' : '';
          const stamp = node('small', '', '#' + (index + 1) + ' · ' + relation + step);
          const label = node('strong', '', run.title);
          const route = node('span', '', routeLabel(run.from, run.to) + ' · ' + statusLabels[run.status]);
          action.append(stamp, label, route);
          if (run.id === showing) action.setAttribute('aria-current', 'true');
          action.onclick = () => {
            showing = run.id;
            draw(getSnapshot()?.runs.find((r) => r.id === showing) ?? run);
            for (const other of thread.querySelectorAll('[aria-current]'))
              other.removeAttribute('aria-current');
            action.setAttribute('aria-current', 'true');
            byId('trace-heading').focus({ preventScroll: true });
            modal.scrollTop = 0;
          };
          item.append(action);
          return item;
        })
      );
    }
    lookup.onclick = async () => {
      if (!showing || lookup.disabled) return;
      clearThread();
      const request = (controller = new AbortController());
      lookup.disabled = true;
      message.hidden = false;
      text(message, '正在查找关联任务…');
      try {
        let data;
        if (isDemo()) data = window.trioThread.collect(getSnapshot().runs, showing);
        else {
          const res = await fetch('/api/related/' + encodeURIComponent(showing), {
            headers: auth,
            cache: 'no-store',
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
          });
          if (!res.ok) throw Error('history unavailable');
          data = await res.json();
        }
        if (controller === request) showThread(data);
      } catch {
        if (controller === request) text(message, '未能读取调用链，请检查本机连接和历史记录。');
      } finally {
        if (controller === request) lookup.disabled = false;
      }
    };
    function open(run) {
      if (!run) return;
      clearThread();
      showing = run.id;
      draw(run);
      modal.showModal();
      modal.scrollTop = 0;
    }
    byId('trace-close').onclick = () => modal.close();
    modal.onclose = () => {
      showing = null;
      clearThread();
    };
    button.onclick = () => open(displayed);
    function updateTimer() {
      clearTimeout(timer);
      if (!displayed || !active(displayed)) return;
      const waiting = !displayed.startedAt;
      const time = Date.parse(displayed.startedAt || displayed.at);
      const ms = Math.max(0, Date.now() - time);
      const limit = displayed.timeoutSeconds;
      const hint = waiting ? '等待启动' : displayed.activity?.kind === 'unknown' ? '启动至今' : '已执行';
      const policy = limits(displayed);
      const stamp = Number.isFinite(ms) ? elapsed(ms) : '';
      const line = hint + (stamp ? ' ' + stamp : '') + (policy ? ' · ' + policy : '');
      text(byId('island-elapsed'),stamp);
      const detail=byId('run-elapsed');
      text(detail,(!waiting && displayed.activity?.kind!=='unknown') ? policy : hint+(policy ? ' · '+policy : ''));
      detail.title=line;
      const notice = quietNotice(displayed);
      const hintBox = byId('quiet-notice');
      hintBox.hidden = !notice;
      text(hintBox, notice?.text ?? '');
      hintBox.dataset.level = notice?.level ?? '';
      bar.classList.toggle('near-timeout', Boolean(!waiting && limit && ms >= limit * 900));
      if (!document.hidden) timer = setTimeout(updateTimer, 1000);
    }
    document.addEventListener('visibilitychange', updateTimer);
    function render(run) {
      displayed = run;
      bar.hidden = !run || !active(run);
      updateTimer();
      if (modal.open && showing) {
        const latest = getSnapshot()?.runs.find((item) => item.id === showing);
        if (latest) draw(latest);
      }
    }
    function link(run) {
      const action = node('button', 'entry-action', '时间线');
      action.type = 'button';
      action.onclick = () => open(run);
      return action;
    }
    return { render, link };
  }
  window.trioActivity = { install, descriptions, quietNotice };
})();
