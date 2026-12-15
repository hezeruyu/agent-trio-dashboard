// Bundle only public UI assets and synthetic data. This script never reads work/ or the ZCode DB.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

function example({applySnapshot,setConnection,node,byId,workflow,clearCue,select,active,getStageId}) {
  const now = Date.now();
  const titles = [
    ['zcode', 'gemini', '复核桌面交接动效'],
    ['codex', 'zcode', '准备 Windows 先行版'],
    ['gemini', 'codex', '检查任务日志'],
    ['codex', 'gemini', '核对历史记录的排序'],
    ['gemini', 'zcode', '检查 Windows 安装步骤'],
    ['zcode', 'codex', '确认调用链状态'],
  ];
  const runs = titles.map(([from, to, title], i) => ({
    from,
    to,
    title,
    id: String(i),
    parentId: i === 0 ? '1' : null,
    startedAt: new Date(now - (i + 2) * 60000 + 500).toISOString(),
    timeoutSeconds: 0,
    timeline: [{ phase: 'session', at: new Date(now - (i + 2) * 60000 + 1000).toISOString() }],
    command: i === 4 ? 'resume' : 'exec',
    at: new Date(now - (i + 2) * 60000).toISOString(),
    requestedModel: {zcode:'deepseek-v4.1-flash',codex:'gpt-6.3-astra',gemini:'gemini'}[to],
    activity: { kind: 'process' },
    cancellable: true,
    status: 'running',
    response: '',
    error: '',
  }));
  const finish = (r, i) =>
    Object.assign(r, {
      cancellable: false,
      status: 'completed',
      modelId: r.requestedModel, modelSource: 'requested',
      permissionMode: r.to === 'codex' ? 'full-access' : 'plan',
      durationMs: 2800 + i * 300,
      usage: { inputTokens: 320 + i * 20, outputTokens: 56 + i * 12 },
      finishedAt: new Date(now - i * 60000).toISOString(),
      updatedAt: new Date(now - i * 60000).toISOString(),
      response: [
        '已验证桌面交接动效。',
        '已整理测试结果。',
        '日志里没有任务正文。',
        '最近完成的任务排在列表顶部。',
        '已核对 Node.js 24 的版本要求。',
        '父任务和子任务各有独立记录。',
      ][i],
    });
  for (let i = 3; i < runs.length; i++) finish(runs[i], i);
  // Simulate a confirmed receiver alongside requests that are still pending.
  for (const i of [1, 4]) {
    runs[i].modelId = runs[i].requestedModel;
    runs[i].modelSource = 'reported';
  }
  runs[1].activity = { kind: 'tool', name: 'Read', at: new Date(now).toISOString() };
  if (window.trioOfficeSample) runs.length = 0;
  function display() {
    applySnapshot({ runs: structuredClone(runs), queueState: { ...queueState } });
    setConnection('demo');
  }
  const actions = node('div', 'demo-controls');
  const complete = node('button', '', '模拟当前任务完成');
  complete.id = 'demo-finish';
  const reset = node('button', '', '重置演示');
  const fail = node('button', '', '模拟失败');
  fail.id = 'demo-fail';
  const send = node('button', '', '模拟派单 · Codex → ZCode');
  send.id = 'demo-send';
  const parallel = node('button', '', '模拟并行派单');
  parallel.id = 'demo-parallel';
  parallel.className = 'glass-button';
  byId('connection').after(parallel);
  actions.append(send, complete, fail, reset);
  byId('family').before(actions);
  const fifo = [];
  const queueState = { paused: false, pauseOnFailure: false, reason: null, revision: 0 };
  let clock;
  const steps = new Set();
  function scheduleActivity(run, phase, delay) {
    const timer = setTimeout(() => {
      steps.delete(timer);
      if (fifo[0] !== run || run.status !== 'running') return;
      const event = {phase, at:new Date().toISOString()};
      run.timeline.push(event);
      run.activity = {kind:'event', ...event};
      display();
    }, delay);
    steps.add(timer);
  }
  function pump() {
    queueState.revision++;
    const idle = queueState.paused && !clock;
    fifo.forEach((r, i) => {
      r.position = i + Number(idle);
      r.status = r.position ? 'queued' : 'running';
    });
    send.disabled = Boolean(fifo.length || idle);
    parallel.disabled = send.disabled || runs.some(r => r.parallel && active(r));
    if (fifo.length && !clock && !idle) {
      const current = fifo[0];
      current.startedAt = new Date().toISOString();
      current.timeline = [{ phase: 'session', at: current.startedAt }];
      current.activity = { kind: 'event', ...current.timeline[0] };
      scheduleActivity(current, 'search', 2600);
      if (window.trioOfficeSample) scheduleActivity(current, 'files', 3900);
      scheduleActivity(current, 'processing', 5400);
      scheduleActivity(current, 'reply', 9300);
      clock = setTimeout(() => settle(current.id, false), 12000);
    }
  }
  const simulateQueue = ({ action, enabled, id }) => {
    if (action === 'pause') {
      queueState.paused = true;
      queueState.reason = 'manual';
    }
    if (action === 'resume') {
      queueState.paused = false;
      queueState.reason = null;
    }
    if (action === 'failure-policy') queueState.pauseOnFailure = enabled;
    if (action === 'promote') {
      const index = fifo.findIndex((r) => r.id === id && r.position > 0);
      if (index < 0) throw Error('conflict');
      fifo.splice(clock ? 1 : 0, 0, ...fifo.splice(index, 1));
    }
    pump();
    display();
  };
  const simulateSubmit = (job) => {
    if (fifo.length - (clock ? 1 : 0) >= 20) throw Error('full');
    const sourceId = job.retryOf || job.handoffOf;
    const flow = workflow.plan(
      job,
      job.requestId,
      runs.find((r) => r.id === sourceId)
    );
    if (flow && sourceId && runs.some((r) => r.flow && (r.retryOf === sourceId || r.handoffOf === sourceId)))
      throw Error('conflict');
    const r = {
      id: job.requestId,
      flow,
      metadataOnly: job.metadataOnly,
      retryOf: job.retryOf,
      handoffOf: job.handoffOf,
      from: job.from,
      to: job.target,
      requestedModel: job.model || {zcode:'deepseek-v4.1-flash',codex:'gpt-6.3-astra',gemini:'gemini'}[job.target],
      title: job.title,
      command: 'exec',
      timeoutSeconds: job.timeout, idleTimeoutSeconds: job.idleTimeout,
      permissionMode: job.mode,
      at: new Date().toISOString(),
      activity: { kind: 'process' },
      cancellable: true,
    };
    fifo.push(r);
    runs.unshift(r);
    pump();
    clearCue();
    select(r.id);
    display();
  };
  function settle(id, cancelled, failed = false) {
    const r = runs.find((r) => r.id === id && active(r));
    if (!r) return;
    const pos = fifo.indexOf(r);
    if (pos >= 0) {
      if (pos === 0 && clock) {
        clearTimeout(clock);
        for (const timer of steps) clearTimeout(timer);
        steps.clear();
        clock = null;
        if (failed && queueState.pauseOnFailure) {
          queueState.paused = true;
          queueState.reason = 'failure';
        }
      }
      fifo.splice(pos, 1);
      Object.assign(r, {
        cancellable: false,
        status: 'completed',
        modelId: r.requestedModel, modelSource: 'requested',
        durationMs: r.startedAt ? Date.now() - Date.parse(r.startedAt) : 0,
        response: r.metadataOnly ? '' : '模拟回报 · ' + r.title + '。本次演示没有调用模型或修改文件。',
      });
      delete r.position;
      pump();
    } else if (r.parallel) {
      Object.assign(r, {
        status:'completed', cancellable:false, durationMs:Date.now() - Date.parse(r.startedAt),
        response: r.to === 'zcode' ? '核对完成，三方模型标识均可区分。' : '动效检查完成，已核对两条交接路线。',
      });
      parallel.disabled = send.disabled || runs.some(item => item.parallel && active(item));
    } else finish(r, Number(r.id));
    if (failed)
      Object.assign(r, {
        status: 'failed',
        error: '模拟请求超时',
        exitCode: 1,
        failureKind: 'timeout',
        usage: null,
        response: '',
      });
    if (cancelled)
      Object.assign(r, {
        status: 'cancelled',
        error: '已取消模拟任务',
        exitCode: 6,
        usage: null,
        response: '',
      });
    r.finishedAt = r.updatedAt = new Date().toISOString();
    if (r.status === 'completed') r.timeline?.push({ phase: 'reply', at: r.finishedAt });
    runs.sort(
      (a, b) =>
        Number(active(b)) - Number(active(a)) ||
        (active(a) ? 0 : Date.parse(b.finishedAt) - Date.parse(a.finishedAt))
    );
    display();
  }
  // Independent simulated clients. Do not change the serial dispatch queue.
  parallel.onclick = () => {
    if (parallel.disabled) return;
    parallel.disabled = true;
    const at = new Date().toISOString();
    const pair = [
      ['zcode','deepseek-v4.1-flash','核对看板里的模型标识'],
      ['gemini','gemini-pro-orchestrator-neon','检查交接动效与两条路线'],
    ].map(([to, modelId, title], i) => {
      const r = {
        id:crypto.randomUUID(), from:'codex', to, modelId, modelSource:'reported', title, parallel:true,
        at, startedAt:at, timeoutSeconds:0, status:'running', command:'exec', cancellable:true,
        activity:{kind:'event', phase:'session', at}, timeline:[{phase:'session', at}],
      };
      const advance = (phase, delay) => setTimeout(() => {
        if (!active(r)) return;
        const event = {phase, at:new Date().toISOString()};
        r.timeline.push(event);
        r.activity = {kind:'event', ...event};
        display();
      }, delay);
      advance(i ? 'processing' : 'search', 2300);
      advance('reply', i ? 12500 : 7100);
      setTimeout(() => settle(r.id, false), i ? 15100 : 9400);
      return r;
    });
    clearCue();
    runs.unshift(...pair);
    select(pair[0].id);
    display();
  };
  send.onclick = () => simulateSubmit({
    requestId: crypto.randomUUID(), from: 'codex', target: 'zcode',
    title: '检查桌面看板的交接状态', model: 'deepseek-v4.1-flash',
    mode: 'plan', timeout: 0, idleTimeout: 0,
  });
  complete.onclick = () => {
    if (!complete.disabled) settle(getStageId(), false);
  };
  fail.onclick = () => {
    if (!complete.disabled) settle(getStageId(), false, true);
  };
  const simulateStop = (id) => settle(id, true);
  reset.onclick = () => location.reload();
  if (window.trioOfficeSample) {
    // Synthetic dispatch only, never a replay of local tasks.
    send.textContent = '派一单';
    send.className = 'glass-button';
    parallel.before(send);
    setTimeout(() => {
      if (!runs.length && !document.hidden) send.click();
    }, 1250);
  }
  return { simulateQueue, simulateSubmit, simulateStop, display };
}

const scripts = [];
const policy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
let html = read('index.html')
  .replaceAll('src="assets/agent-trio.svg"', 'src="data:image/svg+xml;base64,'+Buffer.from(read('assets/agent-trio.svg')).toString('base64')+'"')
  .replace('<head>', () => '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace(/<link rel="stylesheet" href="(src\/(?:glass|lens|companion|nordify-glass|ensemble|speech|office|island|star-pass)\.css)">/g, (_, file) => '<style>' + read(file) + '</style>')
  .replace('<title>', '<title>离线模拟 · ')
  .replace(
    '<link rel="stylesheet" href="src/stage.css">',
    () =>
      '<style>' +
      read('src/stage.css') +
      '.app-bar #demo-parallel{color:var(--lilac);font-size:13px;min-height:34px;padding-inline:14px;white-space:nowrap}.app-bar #demo-parallel:disabled{opacity:.6;cursor:default}@media(min-width:831px) and (max-width:980px){.workspace .app-bar{gap:7px}.workspace .app-bar button{padding-inline:11px}}.demo-controls{display:flex;flex-wrap:wrap;gap:7px;margin-top:14px}.demo-controls button{border:1px solid var(--line);background:var(--paper);border-radius:10px;padding:10px 11px;color:var(--lilac);cursor:pointer}.demo-controls button{border-radius:22px;box-shadow:var(--sheen);background:#ffffff99}.demo-controls button:first-child{background:var(--lilac);color:white}.demo-controls button:disabled{opacity:.55}</style>'
  )
  .replace(/<script defer src="(src\/[a-z0-9-]+\.js)"><\/script>/g, (_, name) => {
    // Follow the dashboard's script order, including future UI modules.
    scripts.push(read(name));
    return '';
  })
  .replace(
    // Standalone HTML ships without the README. Keep the credits inside the offline example.
    '<ol class="demo-messages" id="demo-messages"></ol>',
    list => list +
      '<details><summary>CrossPet 角色授权与署名</summary><pre style="white-space:pre-wrap;text-align:left;overflow-wrap:anywhere">' +
      read('assets/crosspet/LICENSE.md').replaceAll('&', '&amp;').replaceAll('<', '&lt;') +
      '</pre></details>'
  );
const assets = {};
for (const art of ['gpt', 'deepseek', 'gemini', 'kimi', 'minimax']) {
  for (const pose of [
    'idle',
    'idle-blink',
    'listening',
    'happy',
    'thinking',
    'searching',
    'delegating',
    'reading',
    'pat', 'surprised', 'writing', 'running', 'conduct', 'filming',
    'oops', 'hum', 'yawn', 'sleeping', 'stretch', 'swim', 'slack', 'eat', 'float', 'proud',
    'annoyed', 'puffed', 'redhot', 'sulk', 'coaxed', 'forgiven', 'pout',
    'edge_left', 'edge_left_peek', 'edge_right', 'edge_right_peek',
    'greet_dawn', 'greet_morning', 'greet_noon', 'greet_afternoon', 'greet_evening', 'greet_night',
  ]) {
    const file = 'assets/crosspet/' + art + '/' + pose + '.webp';
    try {
      assets[file] = 'data:image/webp;base64,' + readFileSync(new URL(file, root)).toString('base64');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
if (!html.includes('CC BY-NC-SA 4.0')) throw Error('Missing offline character credits');
if (/<script\b|<link\b|<a href="assets\//i.test(html)) throw Error('Unbundled script, stylesheet or license');
scripts.unshift('window.trioOfflineDemo=' + example.toString() + ';');
if (process.argv.includes('--office')) scripts.unshift('window.trioOfficeSample=true;');
scripts.unshift('window.trioBundledArt=' + JSON.stringify(assets) + ';');
html = html.replace(
  '</body>',
  () => '<script>' + scripts.join('\n').replaceAll('</script>', '<\\/script>') + '</script></body>'
);
writeFileSync(process.argv[2] || fileURLToPath(new URL('demo.html', root)), html);
