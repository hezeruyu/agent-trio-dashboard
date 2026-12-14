import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const identityCode = fs.readFileSync(path.join(root, 'src/identity.js'), 'utf8');
const stageCode = fs.readFileSync(path.join(root, 'src/stage.js'), 'utf8');
const htmlCode = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractPickerSlice() {
  const start = stageCode.indexOf('function pickerState(run)');
  const end = stageCode.indexOf('// Keep links within the returned window.');
  assert.ok(start > 0 && end > start, 'picker functions exist in src/stage.js');
  return stageCode.slice(start, end);
}

class FakeElement {
  constructor(tag = 'div', className = '', text = '') {
    this.tagName = tag.toUpperCase();
    this.className = className;
    this.textContent = text;
    this.hidden = false;
    this.value = '';
    this.title = '';
    this.type = '';
    this.tabIndex = 0;
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.children = [];
    this.classList = {
      set: new Set(className ? className.split(/\s+/).filter(Boolean) : []),
      toggle: (name, force) => {
        const on = force === undefined ? !this.classList.set.has(name) : Boolean(force);
        if (on) this.classList.set.add(name);
        else this.classList.set.delete(name);
        this.className = [...this.classList.set].join(' ');
        return on;
      },
      contains: (name) => this.classList.set.has(name),
    };
  }
  append(...nodes) {
    for (const n of nodes) this.children.push(typeof n === 'string' ? new FakeElement('#text', '', n) : n);
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  removeAttribute(k) { this.attributes.delete(k); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type, event = {}) {
    const e = { type, preventDefault() { this.defaultPrevented = true; }, ...event };
    for (const fn of this.listeners.get(type) ?? []) fn(e);
    return e;
  }
  focus() { this._doc.activeElement = this; }
  scrollIntoView() { this.scrolled = true; }
  querySelectorAll(selector) {
    const out = [];
    const match = (el) => {
      if (selector === '.switcher-item') return el.classList.contains('switcher-item');
      const m = selector.match(/^\[data-run-id="(.+)"\]$/);
      if (m) return el.dataset?.runId === m[1];
      if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
      return false;
    };
    const walk = (el) => {
      for (const child of el.children) {
        if (child instanceof FakeElement) {
          if (match(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createHarness(runs) {
  const doc = { activeElement: null };
  const mk = (tag, cls, txt) => {
    const el = new FakeElement(tag, cls, txt);
    el._doc = doc;
    return el;
  };
  const ids = new Map([
    ['active-picker', mk('label', 'active-picker')],
    ['active-summary', mk('span')],
    ['active-run', mk('select')],
    ['active-switcher', mk('div', 'active-switcher')],
  ]);
  const windowObj = {};
  const sandbox = {
    window: windowObj,
    CSS: { escape: (s) => String(s) },
    Option: class Option extends FakeElement {
      constructor(label, value) {
        super('option', '', label);
        this.value = value;
      }
    },
    document: {
      get activeElement() { return doc.activeElement; },
      getElementById: (id) => ids.get(id) ?? null,
      createElement: (tag) => mk(tag),
    },
    agents: { gemini: { name: 'Antigravity' }, codex: { name: 'Codex' }, zcode: { name: 'ZCode' } },
    statusLabels: { cancelled: '已取消', queued: '已派单', running: '执行中', completed: '已回报', failed: '执行失败', interrupted: '执行中断' },
    snapshot: { runs },
    selectedId: null,
    stageId: null,
    cue: null,
    pickerKey: '',
    renderCount: 0,
  };
  vm.createContext(sandbox);
  vm.runInContext(identityCode, sandbox);
  const setup = `
    const { identify } = window.trioIdentity;
    const byId = (id) => document.getElementById(id);
    const node = (tag, className, text) => {
      const el = document.createElement(tag);
      if (className) {
        el.className = className;
        for (const c of className.split(/\\s+/).filter(Boolean)) el.classList.set.add(c);
      }
      if (text !== undefined) el.textContent = text;
      return el;
    };
    const text = (el, val) => { if (el.textContent !== val) el.textContent = val; };
    const active = (run) => run.status === 'queued' || run.status === 'running';
    const routeLabel = (from, to) => agents[from].name + ' → ' + agents[to].name;
    const stateLabel = (run) => run.position > 0 ? '排队中' : run.activity?.kind === 'unknown' ? '状态待确认' : statusLabels[run.status];
    const elements = { picker: byId('active-picker'), select: byId('active-run') };
    function clearCue() {}
    function renderScene() { renderCount++; liveSelection(); }
    ${extractPickerSlice()}
    globalThis.liveSelection = liveSelection;
    globalThis.getSelectedId = () => selectedId;
    globalThis.setRuns = (next) => { snapshot = { runs: next }; };
  `;
  vm.runInContext(setup, sandbox);
  return { ids, sandbox, doc };
}

test('index.html retains native picker and adds active-switcher toolbar', () => {
  assert.match(htmlCode, /id="active-picker"/);
  assert.match(htmlCode, /id="active-run"/);
  assert.match(htmlCode, /id="active-switcher"[^>]*role="toolbar"/);
});

test('single active run hides both switcher and native picker without redundancy', () => {
  const { ids, sandbox } = createHarness([
    { id: 'r1', title: '单任务检查', from: 'codex', to: 'zcode', status: 'running', modelId: 'deepseek-v4', modelSource: 'reported' },
  ]);
  const current = sandbox.liveSelection();
  assert.equal(current.id, 'r1');
  assert.equal(ids.get('active-picker').hidden, true);
  assert.equal(ids.get('active-switcher').hidden, true);
});

test('multiple active runs render compact cards with route, execution/queue status, and requested/reported/unknown models', () => {
  const longTitle = '这是一个非常长的桌面派单任务标题用于验证省略号截断与完整悬停提示能力不会撑破布局';
  const { ids, sandbox, doc } = createHarness([
    { id: 'r1', title: longTitle, from: 'codex', to: 'zcode', status: 'running', position: 0, modelId: 'deepseek-v4.1', modelSource: 'reported' },
    { id: 'r2', title: '排队评审方案', from: 'zcode', to: 'gemini', status: 'queued', position: 2, requestedModel: 'gemini-2.5-pro', modelSource: 'requested' },
    { id: 'r3', title: '未知模型探针', from: 'gemini', to: 'codex', status: 'queued', position: 0 },
  ]);
  const selected = sandbox.liveSelection();
  assert.equal(selected.id, 'r1');
  assert.equal(ids.get('active-picker').hidden, false);
  assert.equal(ids.get('active-switcher').hidden, false);

  const items = ids.get('active-switcher').querySelectorAll('.switcher-item');
  assert.equal(items.length, 3);

  assert.equal(items[0].getAttribute('aria-current'), 'true');
  assert.equal(items[0].querySelector('.switcher-title').textContent, longTitle);
  assert.equal(items[0].querySelector('.switcher-state').textContent, '执行中');
  assert.equal(items[0].querySelector('.switcher-route').textContent, 'Codex → ZCode');
  assert.equal(items[0].querySelector('.switcher-model').textContent, '实报 · DeepSeek');
  assert.ok(items[0].title.includes(longTitle));

  assert.equal(items[1].getAttribute('aria-current'), null);
  assert.equal(items[1].querySelector('.switcher-state').textContent, '排队 #2');
  assert.equal(items[1].querySelector('.switcher-route').textContent, 'ZCode → Antigravity');
  assert.equal(items[1].querySelector('.switcher-model').textContent, '请求 · Gemini');

  assert.equal(items[2].querySelector('.switcher-state').textContent, '已派单');
  assert.equal(items[2].querySelector('.switcher-route').textContent, 'Antigravity → Codex');
  assert.equal(items[2].querySelector('.switcher-model').textContent, '模型未知');

  // Click switch
  items[1].dispatch('click');
  assert.equal(sandbox.getSelectedId(), 'r2');
  assert.equal(ids.get('active-run').value, 'r2');
  assert.equal(items[1].getAttribute('aria-current'), 'true');
  assert.equal(items[0].getAttribute('aria-current'), null);

  // Keyboard navigation (ArrowRight -> r3, Home -> r1)
  items[1].focus();
  assert.equal(doc.activeElement, items[1]);
  ids.get('active-switcher').dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(sandbox.getSelectedId(), 'r3');
  assert.equal(doc.activeElement, items[2]);

  ids.get('active-switcher').dispatch('keydown', { key: 'Home' });
  assert.equal(sandbox.getSelectedId(), 'r1');
  assert.equal(doc.activeElement, items[0]);
});

test('a receipt does not mark another running job as selected, but the toolbar is focusable', () => {
  const {ids,sandbox} = createHarness(['a','b'].map(id => ({
    id, title:id, from:'codex', to:'zcode', status:'running',
  })));
  sandbox.cue = { kind:'return' };
  sandbox.liveSelection();
  const items = ids.get('active-switcher').querySelectorAll('.switcher-item');
  assert.equal(items[0].getAttribute('aria-current'), null);
  assert.equal(items[0].tabIndex, 0);
  sandbox.cue = null;
  sandbox.liveSelection();
  assert.equal(items[0].getAttribute('aria-current'), 'true');
});
