import { workflowSource } from './live-store.mjs';
import workflow from '../src/workflow.js';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { dispatch } from './dispatch.mjs';
import { redact } from './redact.mjs';

const modes = new Map([
  ['codex', ['read-only', 'workspace-write', 'full-access']],
  ['zcode', ['plan', 'guarded', 'edit', 'build', 'yolo']],
  ['gemini', ['plan', 'auto', 'accept-edits']],
]);
function workspace(root, subdir) {
  if (typeof subdir !== 'string' || subdir.length > 500 || isAbsolute(subdir) || /[:\p{Cc}]/u.test(subdir))
    throw Error('directory');
  const path = realpathSync(resolve(root, subdir || '.'));
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || !statSync(path).isDirectory())
    throw Error('directory');
  return path;
}
function validate(task, root) {
  const { from, target, title, model = '', mode, prompt, subdir = '.', timeout = 600, idleTimeout = 0, confirmed } = task;
  if (!modes.has(from) || from === target || !modes.get(target)?.includes(mode)) throw Error('route');
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 120 ||
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    prompt.length > 32000 ||
    typeof model !== 'string' ||
    (model && !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model)) ||
    ![timeout, idleTimeout].every(value => Number.isInteger(value) &&
      (value === 0 || (value >= 5 && value <= 86400))) ||
    confirmed !== true
  )
    throw Error('arguments');
  // Optional provenance is informational. It never grants access to a previous session or prompt.
  const link = {};
  for (const field of ['retryOf', 'handoffOf']) {
    if (task[field] === undefined) continue;
    if (
      typeof task[field] !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(task[field]) ||
      Object.keys(link).length
    )
      throw Error('source');
    link[field] = task[field];
  }
  if (task.metadataOnly !== undefined && typeof task.metadataOnly !== 'boolean') throw Error('metadataOnly');
  const options = {
    from,
    target,
    title: title.trim(),
    cwd: workspace(root, subdir),
    'permission-mode': mode,
    'prompt-stdin': true,
    timeout: String(timeout),
  };
  if (idleTimeout) options['idle-timeout'] = String(idleTimeout);
  if (model) options.model = model;
  if (target === 'zcode' && mode === 'plan') options['disallowed-tools'] = 'Bash,Edit,Write';
  return { options, prompt, subdir, link };
}

// Exclusive creation of a stable UUIDv8 journal prevents a lost response
// causing a second invocation, even after a restart or RAM cache eviction.
// Only random request IDs or predecessor UUIDs enter the persistent identity.
function journalId(source, requestId) {
  const key = source ? 'workflow/1/' + source : 'dispatch/1/' + requestId;
  const bytes = createHash('sha256')
    .update('agent-trio/' + key)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x80;
  bytes[8] = (bytes[8] & 63) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
function requestDigest(task) {
  const keys = [
    'from',
    'target',
    'title',
    'prompt',
    'model',
    'mode',
    'subdir',
    'timeout',
    'idleTimeout',
    'confirmed',
    'retryOf',
    'handoffOf',
    'workflow',
    'metadataOnly',
  ];
  return createHash('sha256')
    .update(JSON.stringify(keys.map((key) => task[key])))
    .digest('hex');
}

// Single consumer per server. Dispatch metadata goes to disk before acknowledgement.
// Requests and prompts stay in RAM, and are never replayed after a restart.
export function createQueue({ dir, root, env = process.env, execute = dispatch }) {
  root = realpathSync(root);
  if (!statSync(root).isDirectory()) throw Error('Invalid dispatch root');
  const metadataOnly = env.AGENT_TRIO_METADATA_ONLY === '1';
  const pending = [];
  const recent = new Map();
  let current = null,
    closed = false,
    paused = false,
    pauseOnFailure = false,
    reason = null,
    revision = 0;
  const state = () => ({ paused, pauseOnFailure, reason, revision });
  const file = (id) => join(dir, id + '.jsonl');
  const line = (id, kind, fields) =>
    JSON.stringify({ version: 1, id, kind, at: new Date().toISOString(), ...fields }) + '\n';
  function finish(id, cancelled) {
    appendFileSync(
      file(id),
      line(id, 'result', {
        ok: false,
        exitCode: cancelled ? 6 : 1,
        cancelled,
        durationMs: 0,
        error: cancelled ? '已从等待队列取消，未启动客户端。' : '无法启动任务，请检查工作目录和客户端。',
      })
    );
  }
  async function pump() {
    if (current || closed || paused || !pending.length) return;
    current = pending.shift();
    const { id, options, prompt, subdir } = current;
    let failed = false;
    try {
      if (workspace(root, subdir) !== options.cwd) throw Error('workspace changed');
      const code = await execute(options, { id, dir, prompt, env });
      failed = Number.isInteger(code) && code !== 0 && code !== 6;
    } catch {
      failed = true;
      try {
        finish(id, false);
      } catch {
        console.error('queue: cannot record failure', id);
      }
    } finally {
      current = null;
      if (failed && pauseOnFailure && !paused) {
        paused = true;
        reason = 'failure';
      }
      revision++;
      void pump();
    }
  }
  return {
    root,
    metadataOnly,
    state,
    control(input) {
      if (closed || input?.revision !== revision) throw Error('conflict');
      if (input.action === 'pause') {
        paused = true;
        reason = 'manual';
      } else if (input.action === 'resume') {
        paused = false;
        reason = null;
      } else if (input.action === 'failure-policy' && typeof input.enabled === 'boolean') {
        pauseOnFailure = input.enabled;
      } else if (input.action === 'promote') {
        const n = pending.findIndex((item) => item.id === input.id);
        if (n < 0) throw Error('conflict');
        pending.unshift(...pending.splice(n, 1));
      } else throw Error('action');
      revision++;
      void pump();
      return state();
    },
    // A receipt is a lookup only. The random form ID is enough to answer it.
    // Neither task contents nor the in-memory request digest leave this method.
    receipt(input) {
      if (!workflow.validId(input?.requestId) || Object.keys(input).length !== 1) throw Error('request');
      const id = recent.get(input.requestId)?.id;
      return id ? { id } : null;
    },
    submit(task) {
      if (closed || !workflow.validId(task?.requestId)) throw Error('request');
      const digest = requestDigest(task);
      const previous = recent.get(task.requestId);
      if (previous) {
        if (previous.digest !== digest) throw Error('conflict');
        return previous.id;
      }
      if (pending.length >= 20) throw Error('full');
      const { options, prompt, subdir, link } = validate(task, root);
      options['metadata-only'] = metadataOnly || task.metadataOnly === true;
      const sourceId = task.workflow && (link.retryOf || link.handoffOf);
      const id = journalId(sourceId, task.requestId);
      const flow = workflow.plan(task, id, sourceId && workflowSource(dir, sourceId));
      if (flow) link.flow = flow;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const initial = line(id, 'dispatch', {
        ...link,
        timeoutSeconds: Number(options.timeout),
        idleTimeoutSeconds: Number(options['idle-timeout'] ?? 0),
        metadataOnly: options['metadata-only'],
        from: options.from,
        to: options.target,
        title: redact(options.title),
        command: 'exec',
        requestedModel: options.model ? redact(options.model) : null,
        launcherPid: process.pid,
        launcherStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      });
      try {
        writeFileSync(file(id), initial, { flag: 'wx', mode: 0o600 });
      } catch (e) {
        if (e.code === 'EEXIST') throw Error('conflict');
        throw e;
      }
      recent.set(task.requestId, { id, digest });
      if (recent.size > 512) recent.delete(recent.keys().next().value);
      pending.push({ id, options, prompt, subdir });
      revision++;
      void pump();
      return id;
    },
    annotate(runs) {
      for (const run of runs) {
        const n = pending.findIndex((job) => job.id === run.id);
        if (n >= 0) {
          run.position = n + 1;
          run.cancellable = true;
        }
        if (current?.id === run.id) run.position = 0;
      }
    },
    cancel(id) {
      const n = pending.findIndex((job) => job.id === id);
      if (n < 0) return false;
      finish(id, true);
      pending.splice(n, 1);
      revision++;
      return true;
    },
    close() {
      closed = true;
      for (const { id } of pending.splice(0)) {
        try {
          finish(id, true);
        } catch {
          console.error('queue: cannot close', id);
        }
      }
    },
  };
}
