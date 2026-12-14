// Read-only live run store for the Agent Trio dashboard.
//
// Inputs:
//   - One <uuid>.jsonl per dispatched task, written by the dispatcher.
//   - The local ZCode session database (optional, best effort).
//   - A low-frequency Windows process snapshot (PIDs and creation times only).
//
// The store never writes to disk, never reads prompts/RPC payloads, and never
// exposes raw database rows or provider diagnostics.

import { setImmediate as yieldToIO } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import threadData from '../src/thread-data.js';
import workflow from '../src/workflow.js';
import archiveData from '../src/archive-data.js';
import { redact, resultMetrics, MAX_REPLY, clipReply } from './redact.mjs';

const UUID_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
const AGENTS = new Set(['codex', 'gemini', 'zcode']);
const KINDS = new Set(['dispatch','process','activity','heartbeat','result']);
const PHASES = new Set(['session','processing','command','files','search','tool','reply']);

const GRACE_MS = 2500;
const SNAPSHOT_TTL_MS = 2500;
const SCAN_INTERVAL_MS = 200;
const DB_REFRESH_MS = 900;
const DB_BACKOFF_MS = 5000;
const OLD_FILE_IDLE_MS = 15000;
const MAX_RESPONSE_CHARS = MAX_REPLY;
const MAX_JOURNAL_BYTES = 16 * 1024 * 1024;
// Target source bytes per page. A single valid journal may exceed this.
const PAGE_BYTES = 8 * 1024 * 1024;
const MAX_TITLE_CHARS = 300;
const MAX_FIELD_CHARS = 200;

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function timeMs(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function text(value, max) {
  if (typeof value !== 'string') return '';
  return redact(value).slice(0, max);
}

function smallText(value, max = MAX_FIELD_CHARS) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function nullableSmallText(value) {
  const cleaned = typeof value==='string' ? smallText(redact(value)) : '';
  return cleaned === '' ? null : cleaned;
}

function parseJsonlFile(rawText, fileId, metadataOnly=false) {
  if (typeof rawText !== 'string') return null;
  let body = rawText;
  if (body.charCodeAt(0) === 0xfeff) body = body.slice(1);

  // Every line is parsed on its own. A trailing fragment that is still being
  // appended fails JSON.parse and is skipped, leaving the last committed
  // snapshot in force; a complete final record without a trailing newline still
  // parses and is used.
  const lines = body.split('\n');

  const parsed = {
    id: null,
    dispatch: null,
    process: null,
    timeline: [],
    result: null,
    updatedAtMs: 0,
    revision: randomUUID(),
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length > 4_000_000) continue;

    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (entry.version !== 1) continue;
    if (typeof entry.id !== 'string' || entry.id === '') continue;
    if (entry.id.toLowerCase() !== fileId.toLowerCase()) continue;
    if (typeof entry.kind !== 'string' || !KINDS.has(entry.kind)) continue;

    const atMs = timeMs(entry.at);
    if (atMs === null) continue;
    if (!parsed.id) parsed.id = entry.id;
    if (atMs > parsed.updatedAtMs) parsed.updatedAtMs = atMs;

    if (entry.kind === 'dispatch') {
      if (parsed.dispatch) continue;
      const from = smallText(entry.from, 64);
      const to = smallText(entry.to, 64);
      if (!AGENTS.has(from) || !AGENTS.has(to) || from === to || typeof entry.title !== 'string') continue;
      const launcherAtMs = timeMs(entry.launcherStartedAt);
      parsed.dispatch = {
        at: iso(atMs),
        atMs,
        from,
        to,
        flow:workflow.clean(entry.flow),
        command: entry.command === 'resume' ? 'resume' : 'exec',
        parentId: typeof entry.parentId === 'string' && UUID_FILE.test(entry.parentId + '.jsonl') &&
          entry.parentId !== entry.id ? entry.parentId : null,
        retryOf: typeof entry.retryOf==='string' && UUID_FILE.test(entry.retryOf+'.jsonl') && entry.retryOf!==entry.id ? entry.retryOf:null,
        handoffOf: typeof entry.handoffOf==='string' && UUID_FILE.test(entry.handoffOf+'.jsonl') && entry.handoffOf!==entry.id ? entry.handoffOf:null,
        metadataOnly: entry.metadataOnly === true,
        timeoutSeconds: Number.isInteger(entry.timeoutSeconds) && entry.timeoutSeconds>=0 && entry.timeoutSeconds<=86400
          ? entry.timeoutSeconds : null,
        idleTimeoutSeconds: Number.isInteger(entry.idleTimeoutSeconds) && entry.idleTimeoutSeconds>0 &&
          entry.idleTimeoutSeconds<=86400 ? entry.idleTimeoutSeconds : 0,
        title: text(entry.title, MAX_TITLE_CHARS),
        requestedModel: text(entry.requestedModel, MAX_FIELD_CHARS) || null,
        launcher: Number.isInteger(entry.launcherPid) && entry.launcherPid > 0 && launcherAtMs !== null
          ? { pid: entry.launcherPid, atMs: launcherAtMs } : null,
      };
      continue;
    }

    if (entry.kind === 'process') {
      if (parsed.process) continue;
      if (!Number.isInteger(entry.pid) || entry.pid <= 0) continue;
      parsed.process = { pid: entry.pid, at: iso(atMs), atMs };
      continue;
    }

    if (entry.kind==='activity') {
      if (!parsed.dispatch || parsed.result || !PHASES.has(entry.phase) || atMs<parsed.dispatch.atMs) continue;
      parsed.timeline.push({phase:entry.phase,at:iso(atMs)});
      if (parsed.timeline.length>12) parsed.timeline.shift();
      continue;
    }
    if (entry.kind === 'result') {
      if (parsed.result) continue;
      if (typeof entry.ok !== 'boolean') continue;
      parsed.result = {
        at: iso(atMs),
        atMs,
        ok: entry.ok,
        cancelled: entry.cancelled === true && entry.exitCode === 6,
        ...resultMetrics(entry),
        exitCode: Number.isInteger(entry.exitCode) ? entry.exitCode : null,
        truncated: entry.truncated===true || (typeof entry.response==='string' && entry.response.length>MAX_REPLY),
        response: metadataOnly ? null : clipReply(typeof entry.response==='string'?redact(entry.response):''),
        error: metadataOnly ? null : text(entry.error, MAX_RESPONSE_CHARS),
        sessionId: nullableSmallText(entry.sessionId),
        modelId: text(entry.modelId, MAX_FIELD_CHARS) || null,
      };
    }
  }

  if (!parsed.id || !parsed.dispatch) return null;
  if (parsed.dispatch.metadataOnly && parsed.result) {
    parsed.result.response='';
    parsed.result.truncated=false;
  }
  if (parsed.updatedAtMs < parsed.dispatch.atMs) parsed.updatedAtMs = parsed.dispatch.atMs;
  return parsed;
}

// Forwarding never reads a previous prompt, session or reply into a new task.
export function workflowSource(dir,id) {
  if (!workflow.validId(id)) return null;
  const file=path.join(dir,id+'.jsonl');
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!stat?.isFile() || stat.size>MAX_JOURNAL_BYTES) return null;
  const run=parseJsonlFile(fs.readFileSync(file,'utf8'),id,true);
  if (!run?.result || !run.dispatch.flow) return null;
  const {from,to,flow}=run.dispatch;
  const status=run.result.ok?'completed':run.result.cancelled?'cancelled':'failed';
  return {id,from,to,flow,status};
}

function buildProcessTree(entries) {
  const procs = new Map();
  const children = new Map();
  for (const entry of entries) {
    const pid = Number(entry.pid);
    const ppid = Number(entry.ppid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!Number.isInteger(ppid) || ppid < 0) continue;
    const createdAt = Number.isFinite(entry.createdAt) ? entry.createdAt : null;
    procs.set(pid, { pid, ppid, createdAt });
    if (ppid > 0) {
      const list = children.get(ppid);
      if (list) list.push(procs.get(pid));
      else children.set(ppid, [procs.get(pid)]);
    }
  }
  return { procs, children };
}

function descendantPids(rootPid, snapshot, maxDepth = 8) {
  const found = [];
  if (!snapshot || !snapshot.procs || !snapshot.children) return found;
  if (!snapshot.procs.has(rootPid)) return found;

  const seen = new Set([rootPid]);
  const queue = [[rootPid, 0]];
  while (queue.length > 0) {
    const [pid, depth] = queue.shift();
    if (depth >= maxDepth) continue;
    const parent = snapshot.procs.get(pid);
    for (const child of snapshot.children.get(pid) || []) {
      if (seen.has(child.pid)) continue;
      // PID-reuse defense: a child cannot have been created before its parent.
      if (parent?.createdAt && child.createdAt && child.createdAt < parent.createdAt - 1000) {
        continue;
      }
      seen.add(child.pid);
      found.push({ pid: child.pid, depth: depth + 1 });
      queue.push([child.pid, depth + 1]);
    }
  }
  return found;
}

function parseWindowsSnapshot(stdout) {
  const entries = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('|');
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const createdAt = parts[2] ? timeMs(parts[2]) : null;
    entries.push({ pid, ppid, createdAt });
  }
  return buildProcessTree(entries);
}

function parsePosixSnapshot(stdout) {
  const entries = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    entries.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      createdAt: timeMs(match[3]),
    });
  }
  return buildProcessTree(entries);
}

class ProcessSnapshot {
  constructor({ ttlMs = SNAPSHOT_TTL_MS, timeoutMs = 8000 } = {}) {
    this.ttlMs = ttlMs;
    this.timeoutMs = timeoutMs;
    this.data = null;
    this.fetchedAt = 0;
    this.pending = null;
    this.warned = false;
    this.retryAt = 0;
  }

  get() {
    const now = Date.now();
    if (!this.data || now - this.fetchedAt >= this.ttlMs) this.refresh();
    return this.data;
  }

  async ensure(waitMs = 5000) {
    const now = Date.now();
    if (this.data && now - this.fetchedAt < 15000) {
      // Serve the last snapshot immediately and refresh behind the scenes so a
      // browser poll never blocks on PowerShell.
      if (now - this.fetchedAt >= this.ttlMs) this.refresh();
      return this.data;
    }
    const pending = this.refresh();
    if (!pending) return null;
    let timer;
    try {
      await Promise.race([
        pending,
        new Promise(resolve => { timer=setTimeout(resolve,waitMs);timer.unref(); }),
      ]);
    } finally { clearTimeout(timer); }
    return Date.now() - this.fetchedAt < 15000 ? this.data : null;
  }

  refresh() {
    if (this.pending) return this.pending;
    if (Date.now()<this.retryAt) return null;
    const capturedAt = Date.now();
    this.pending = this.read()
      .then((data) => {
        if (!data.procs.size) throw new Error('Empty process snapshot');
        this.retryAt=0;
        this.data = { ...data, capturedAt };
        this.fetchedAt = Date.now();
      })
      .catch(() => {
        this.retryAt=Date.now()+15000;
        // Keep the previous snapshot. Process-level activity degrades rather
        // than flipping runs to a wrong terminal state.
        if (!this.warned) {
          console.error('live: process snapshot unavailable; using last known process state');
          this.warned = true;
        }
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  read() {
    if (process.platform === 'win32') {
      const script = [
        "$ErrorActionPreference='Stop'",
        'Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object {',
        "  $created = ''",
        "  if ($_.CreationDate) { $created = $_.CreationDate.ToUniversalTime().ToString('o') }",
        "  '{0}|{1}|{2}' -f [int]$_.ProcessId,[int]$_.ParentProcessId,$created",
        '}',
      ].join('\n');
      return new Promise((resolve, reject) => {
        execFile(
          path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
          ['-NoProfile', '-NonInteractive', '-Command', script],
          { windowsHide: true, timeout: this.timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
          (error, stdout) => {
            if (error) reject(error);
            else resolve(parseWindowsSnapshot(stdout));
          },
        );
      });
    }

    return new Promise((resolve, reject) => {
      execFile(
        'ps',
        ['-Ao', 'pid=,ppid=,lstart='],
        { timeout: this.timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(parsePosixSnapshot(stdout));
        },
      );
    });
  }
}

class SessionMonitor {
  constructor({ dbPath = defaultDbPath(), backoffMs = DB_BACKOFF_MS } = {}) {
    this.dbPath = dbPath;
    this.backoffMs = backoffMs;
    this.db = null;
    this.nextOpenAt = 0;
  }

  close() {
    if (!this.db) return;
    try {
      this.db.close();
    } catch {
      // ignore
    }
    this.db = null;
  }

  open() {
    if (this.db) return this.db;
    const now = Date.now();
    if (now < this.nextOpenAt) return null;
    if (!fs.existsSync(this.dbPath)) {
      this.nextOpenAt = now + 10000;
      return null;
    }
    try {
      const db = new DatabaseSync(this.dbPath, { readOnly: true, timeout: 700 });
      db.exec('PRAGMA query_only = ON');
      db.exec('PRAGMA busy_timeout = 700');
      this.db = db;
      this.nextOpenAt = 0;
      return db;
    } catch {
      this.nextOpenAt = now + this.backoffMs;
      return null;
    }
  }

  fail() {
    this.close();
    this.nextOpenAt = Date.now() + this.backoffMs;
  }

  findMainSession(processIds, since) {
    if (processIds.length === 0) return null;
    const db = this.open();
    if (!db) return null;
    const statement = db.prepare(
      `SELECT p.session_id AS sessionId
         FROM session_runtime_presence p
         JOIN session s ON s.id = p.session_id
        WHERE p.process_id = ?
          AND (s.parent_id IS NULL OR s.parent_id = '')
          AND s.time_created >= ?
        ORDER BY s.time_created DESC
        LIMIT 1`,
    );
    // Caller supplies pids deepest-first, so the app-server wins over wrappers.
    for (const pid of processIds) {
      const row = statement.get(pid, since);
      if (row?.sessionId) return row.sessionId;
    }
    return null;
  }

  latestModel(sessionId, sinceMs) {
    const db = this.open();
    if (!db) return null;
    return (
      db
        .prepare(
          `SELECT model_id AS modelId, status, started_at AS startedAt, completed_at AS completedAt
             FROM model_usage
            WHERE session_id = ? AND started_at >= ?
            ORDER BY started_at DESC
            LIMIT 1`,
        )
        .get(sessionId, sinceMs) ?? null
    );
  }

  runningTool(sessionId, sinceMs) {
    const db = this.open();
    if (!db) return null;
    return (
      db
        .prepare(
          `SELECT tool_name AS name, started_at AS startedAt
             FROM tool_usage
            WHERE session_id = ? AND completed_at IS NULL AND started_at >= ?
            ORDER BY started_at DESC
            LIMIT 1`,
        )
        .get(sessionId, sinceMs) ?? null
    );
  }

  latestTool(sessionId, sinceMs) {
    const db = this.open();
    if (!db) return null;
    return (
      db
        .prepare(
          `SELECT tool_name AS name, started_at AS startedAt, completed_at AS completedAt
             FROM tool_usage
            WHERE session_id = ? AND started_at >= ?
            ORDER BY started_at DESC
            LIMIT 1`,
        )
        .get(sessionId, sinceMs) ?? null
    );
  }

  infoForRun(run, snapshot) {
    if (!snapshot || !run.process) return null;
    const descendants = descendantPids(run.process.pid, snapshot);
    if (descendants.length === 0) return null;
    // Prefer the deepest descendant (the native app-server sits ~2 levels
    // below the Trio child) when several PIDs report a session.
    descendants.sort((left, right) => right.depth - left.depth);

    // Only rows from this run's own process lifetime are candidates. A resumed
    // session can carry older rows; those are not this dispatch's activity.
    const sinceMs = run.process.atMs - 5000;

    try {
      const sessionId = this.findMainSession(descendants.map((item) => item.pid), sinceMs);
      if (!sessionId) return null;

      const model = this.latestModel(sessionId, sinceMs);
      const running = this.runningTool(sessionId, sinceMs);
      const latest = running ? null : this.latestTool(sessionId, sinceMs);

      let activity = null;
      if (running) {
        activity = { kind: 'tool', name: running.name, at: iso(running.startedAt) };
      } else {
        const modelAt = model ? (model.completedAt ?? model.startedAt) : null;
        const toolAt = latest ? (latest.completedAt ?? latest.startedAt) : null;
        if (toolAt !== null && (modelAt === null || toolAt >= modelAt || Date.now() - toolAt < 4500)) {
          activity = { kind: 'tool', name: latest.name, at: iso(toolAt) };
        } else if (modelAt !== null) {
          activity = { kind: 'model', name: model.modelId, at: iso(modelAt) };
        }
      }

      return {
        sessionId:nullableSmallText(sessionId),
        modelId:nullableSmallText(model?.modelId),
        activity:activity && {...activity,name:nullableSmallText(activity.name)},
      };
    } catch {
      this.fail();
      return null;
    }
  }
}

function defaultDbPath() {
  return path.join(os.homedir(), '.zcode', 'cli', 'db', 'db.sqlite');
}

function checkProcessAlive(run, snapshot, memo, watched = run.process) {
  if (!snapshot) {
    // Signal zero asks the OS about existence without stopping a process.
    // A positive check cannot establish identity, so only trust ESRCH here.
    try { process.kill(watched.pid,0); }
    catch(e) { if(e.code==='ESRCH') return 'dead'; }
    return 'unknown';
  }
  if (snapshot.capturedAt<watched.atMs) return 'unknown';
  const node = snapshot.procs.get(watched.pid);
  if (!node) return 'dead';
  if (node.createdAt === null) return 'unknown';
  const notBefore = watched === run.process ? (run.dispatch?.atMs ?? watched.atMs) : watched.atMs;
  if (node.createdAt < notBefore - 5000 || node.createdAt > watched.atMs + 5000) return 'dead';
  if (memo.pidCreatedAt && memo.pidCreatedAt !== node.createdAt) return 'dead';
  memo.pidCreatedAt = node.createdAt;
  return 'alive';
}

// The cursor uses the same total ordering as the result list. New jobs arriving
// on page one cannot shift the next page. The token never names a file.
export function historyCursor(value) {
  if (!value) return null;
  const [stamp,id,...extra]=value.split('_');
  if (extra.length || !/^-?\d{1,16}$/.test(stamp) || !UUID_FILE.test(id+'.jsonl') || !Number.isSafeInteger(Number(stamp))) throw Error('cursor');
  return {at:Number(stamp),id};
}
const compareHistory=(timeA,idA,timeB,idB)=>timeB-timeA || idA.localeCompare(idB);
const after=(at,id,cursor)=>!cursor || compareHistory(at,id,cursor.at,cursor.id)>0;

export function createLiveStore(options = {}) {
  const dir = path.resolve(options.dir || process.cwd());
  const historyLimit = Number.isInteger(options.historyLimit) && options.historyLimit >= 0
    ? options.historyLimit
    : 60;
  const snapshot = new ProcessSnapshot(options);
  const monitor = new SessionMonitor({ dbPath: options.dbPath || defaultDbPath() });

  const fileCache = new Map();
  const runtime = new Map();
  let lastScanAt = 0;
  let warnedMissingDir = false;
  let unreadable=0;
  let completed=[], unfinished=[];
  const bodies=new Map();
  // Directory timestamps allow skipping a full listing on quiet polls. Check
  // active, incomplete and visible files even when the directory did not change.
  // A periodic inventory also covers coarse or delayed directory timestamps.
  const coldMs=options.archiveRefreshMs ?? 15000;
  const inventoryMs=Math.min(2500,coldMs);
  let directoryStamp=null, lastInventory=0;
  const tracked=new Set();

  function directoryVersion() {
    try {
      const d=fs.statSync(dir,{bigint:true});
      return [d.dev,d.ino,d.ctimeNs,d.mtimeNs].join('/');
    } catch { return null; }
  }

  let pendingScan=null, initialProgress=null, indexed=false;

  async function scanFiles() {
    const now=Date.now();
    const stamp=directoryVersion();
    const fullScan=!lastScanAt || unreadable || !stamp || stamp!==directoryStamp ||
      now-lastInventory>=inventoryMs || now<lastInventory;
    unreadable=0;
    let dirty=false;

    function inspect(full) {
      const cached=fileCache.get(full);
      try {
        const stat=fs.lstatSync(full);
        if (!stat.isFile() || stat.size>MAX_JOURNAL_BYTES) {
          unreadable++;
          if (fileCache.delete(full)) dirty=true;
          return;
        }
        if (cached && cached.mtimeMs===stat.mtimeMs && cached.size===stat.size &&
            cached.ctimeMs===stat.ctimeMs && cached.ino===stat.ino) {
          cached.checkedAt=now;
          return;
        }
        const raw=fs.readFileSync(full,'utf8');
        const fileId=path.basename(full).slice(0,-'.jsonl'.length);
        fileCache.set(full,{
          full, checkedAt:now, mtimeMs:stat.mtimeMs, ctimeMs:stat.ctimeMs, ino:stat.ino, size:stat.size,
          parsed:parseJsonlFile(raw,fileId,true),
        });
        dirty=true;
      } catch (error) {
        if (error?.code==='ENOENT') {
          if (fileCache.delete(full)) dirty=true;
        } else {
          // A temporary sharing violation should not make the task disappear.
          unreadable++;
        }
      }
    }

    if (fullScan) {
      let entries;
      try {
        entries=fs.readdirSync(dir,{withFileTypes:true});
      } catch (error) {
        entries=[];
        if (error?.code!=='ENOENT') {
          unreadable++;
          if (!warnedMissingDir) {
            console.error('live: cannot read run directory ('+(error?.code ?? 'error')+'); serving empty state');
            warnedMissingDir=true;
          }
        }
      }
      const present=new Set();
      if (!indexed) initialProgress={checked:0,entries:entries.length};
      let nextYield=performance.now()+12;
      for (const entry of entries) {
        // Keep local HTTP traffic, process exit callbacks and cancellation
        // responsive while indexing a large folder on Windows.
        if (performance.now()>=nextYield) {
          await yieldToIO();
          nextYield=performance.now()+12;
        }
        if (!indexed) initialProgress.checked++;
        if (!entry.isFile() || !UUID_FILE.test(entry.name)) continue;
        const full=path.join(dir,entry.name);
        present.add(full);
        const cached=fileCache.get(full);
        if (cached?.parsed?.result && !bodies.has(cached.parsed.revision) &&
            now>=cached.checkedAt && now-cached.checkedAt<coldMs) continue;
        inspect(full);
      }
      for (const key of fileCache.keys()) {
        if (!present.has(key)) { fileCache.delete(key); dirty=true; }
      }
      lastInventory=Date.now();
      directoryStamp=stamp;
    } else {
      for (const full of tracked) inspect(full);
      for (const {full} of bodies.values()) inspect(full);
    }
    if (dirty) {
      tracked.clear();
      completed=[];
      unfinished=[];
      const ids=new Set();
      for (const item of fileCache.values()) {
        if (!item.parsed?.result) tracked.add(item.full);
        if (!item.parsed) continue;
        ids.add(item.parsed.id);
        if (item.parsed.result) completed.push(item);
        else unfinished.push(item.parsed);
      }
      completed.sort(({parsed:a},{parsed:b})=>compareHistory(a.result.atMs,a.id,b.result.atMs,b.id));
      for (const id of runtime.keys()) if (!ids.has(id)) runtime.delete(id);
    }
  }

  function ensureScan() {
    if (pendingScan) return pendingScan;
    const now=Date.now();
    if (lastScanAt && now>=lastScanAt && now-lastScanAt<SCAN_INTERVAL_MS) return;
    pendingScan=scanFiles().then(()=>{
      lastScanAt=Date.now();
      indexed=true;
      initialProgress=null;
    }).finally(()=>{pendingScan=null;});
    return pendingScan;
  }

  // The UI opts in to short progress responses. Other API consumers still
  // receive a complete snapshot and never see partially populated history.
  async function prepare(waitMs=250) {
    if (indexed) return null;
    let timer;
    try {
      await Promise.race([ensureScan(),new Promise(resolve=>{timer=setTimeout(resolve,waitMs);})]);
      return initialProgress ? {...initialProgress} : null;
    } finally {clearTimeout(timer);}
  }

  // Materialize only the page being returned. The index never retains replies.
  function hydrate(item,cache) {
    const {parsed,full}=item;
    let result=bodies.get(parsed.revision)?.result;
    if (!result) {
      const stat=fs.lstatSync(full);
      if (!stat.isFile() || stat.size!==item.size || stat.ino!==item.ino || stat.mtimeMs!==item.mtimeMs || stat.ctimeMs!==item.ctimeMs) {
        item.checkedAt=0;
        lastScanAt=0;
        throw Error('journal changed during read');
      }
      result=parseJsonlFile(fs.readFileSync(full,'utf8'),parsed.id)?.result;
      if (!result) throw Error('journal unavailable');
      if (cache) bodies.set(parsed.revision,{full,result});
    }
    return {...parsed,result};
  }

  // Yield compact references from the same inventory used for the live view.
  // No archive body is hydrated while looking up a family of related calls.
  function* relatedRecords(finished,pending) {
    yield* pending;
    for (const {parsed:run} of finished) {
      const {dispatch,result,id}=run;
      yield {
        id, from:dispatch.from, to:dispatch.to, title:dispatch.title,
        parentId:dispatch.parentId, retryOf:dispatch.retryOf, handoffOf:dispatch.handoffOf,
        flow:dispatch.flow, at:dispatch.at, timeoutSeconds:dispatch.timeoutSeconds, idleTimeoutSeconds:dispatch.idleTimeoutSeconds,
        status:result.ok?'completed':result.cancelled?'cancelled':'failed',
        startedAt:run.process?.at ?? null, finishedAt:result.at, updatedAt:iso(run.updatedAtMs),
        timeline:run.timeline, durationMs:result.durationMs ?? Math.max(0,result.atMs-dispatch.atMs),
      };
    }
  }

  async function snapshotResponse({before,archive,related}={}) {
    if (related && !historyLimit) return null;
    const cursor=historyCursor(before);
    await ensureScan();
    const now=Date.now();
    const unreadableAtScan=unreadable;
    const parsedRuns=unfinished.slice();
    const finished=completed;
    const report=archive ? archiveData.createReport() : null;
    const limit=archive ? Math.min(historyLimit,20) : historyLimit;
    // Cross-page search scans the compact index only. No secondary store of replies.
    const matches=related ? [] : !archive ? completed : !limit ? [] : completed.filter(({parsed:r})=>{
      const {result,dispatch}=r;
      const row={...dispatch,id:r.id,_atMs:result.atMs,sessionId:result.sessionId,
        modelId:result.modelId,usage:result.usage,status:result.ok?'completed':result.cancelled?'cancelled':'failed',
        durationMs:result.durationMs ?? Math.max(0,result.atMs-dispatch.atMs)};
      if (!archiveData.matches(row,archive)) return false;
      archiveData.count(report,row);
      return true;
    });
    const start=cursor?matches.findIndex(({parsed:r})=>after(r.result.atMs,r.id,cursor)):0;
    // Bound page materialization before reading reply strings. With large CJK
    // replies or high page-size settings, a single poll could otherwise retain
    // hundreds of MB in the store, the JSON encoder and the browser at once.
    const page=[];
    let pageBytes=0, effectiveLimit=limit;
    for (let i=start;i>=0 && i<matches.length && page.length<limit;i++) {
      const item=matches[i];
      if (page.length && pageBytes+item.size>(options.pageBytes ?? PAGE_BYTES)) {
        effectiveLimit=page.length;
        break;
      }
      page.push(item);
      pageBytes+=item.size;
    }
    if (!archive && !related) {
      const retained=new Set(page.map(item=>item.parsed.revision));
      for (const key of bodies.keys()) if (!retained.has(key)) bodies.delete(key);
    }
    let missing=0;
    for (const item of page) {
      try { parsedRuns.push(hydrate(item,!archive)); }
      catch {
        // A single missing or locked archive file must not hide live tasks.
        item.checkedAt=0;
        lastScanAt=0;
        missing++;
      }
    }
    const hasPendingProcess = parsedRuns.some((run) => !run.result && (run.process || run.dispatch.launcher));
    const processData = hasPendingProcess ? await snapshot.ensure(400) : null;


    const runs = [];
    for (const run of parsedRuns) {
      let memo = runtime.get(run.id);
      if (!memo) {
        memo = {};
        if (!run.result) runtime.set(run.id, memo);
      }

      let status;
      let info = null;
      let alive = 'unknown';
      const watched = run.process ?? run.dispatch.launcher;

      if (run.result) {
        status = run.result.ok ? 'completed' : run.result.cancelled ? 'cancelled' : 'failed';
        memo.deadSince = null;
      } else if (watched) {
        const watchedMemo = run.process ? memo : (memo.launcher ??= {});
        alive = checkProcessAlive(run, processData, watchedMemo, watched);
        const pending = run.process ? 'running' : 'queued';
        if (alive === 'alive' || alive === 'unknown') {
          if (alive === 'alive') memo.deadSince = null;
          status = pending;
        } else {
          if (memo.deadSince === null || memo.deadSince === undefined) {
            // If the file has been untouched for a long time, the process was
            // already gone before this server started: no extra wait needed.
            const idle = now - run.updatedAtMs;
            memo.deadSince = idle > OLD_FILE_IDLE_MS ? now - GRACE_MS - 1 : now;
          }
          status = now - memo.deadSince >= GRACE_MS ? 'interrupted' : pending;
        }
      } else {
        // Only a dispatch line is present. There is no evidence the process
        // ever started, so report the factual state rather than guessing an
        // interruption.
        status = 'queued';
        memo.deadSince = null;
      }

      if (status === 'running' && alive === 'alive' && run.dispatch.to === 'zcode' && run.dispatch.command === 'exec') {
        if (memo.dbInfo && now - memo.dbInfo.fetchedAt < DB_REFRESH_MS) {
          info = memo.dbInfo.data;
        } else {
          info = monitor.infoForRun(run, processData);
          memo.dbInfo = { fetchedAt: now, data: info };
        }
        if (info?.sessionId) memo.lastSessionId = info.sessionId;
        if (info?.modelId) memo.lastModelId = info.modelId;
      }

      let activity = null;
      if (status === 'running') {
        const recent=run.timeline.at(-1);
        activity = info?.activity ?? (recent && alive==='alive' ? {kind:'event',...recent}
          : {kind:alive==='unknown'?'unknown':'process',name:null,at:run.process.at});
      }

      let sessionId;
      let modelId;
      if (run.result) {
        sessionId = run.result.sessionId ?? memo.lastSessionId ?? null;
        modelId = run.result.modelId ?? info?.modelId ?? memo.lastModelId ?? null;
      } else if (status === 'running') {
        sessionId = info?.sessionId ?? memo.lastSessionId ?? null;
        modelId = info?.modelId ?? memo.lastModelId ?? null;
      } else {
        sessionId = memo.lastSessionId ?? null;
        modelId = memo.lastModelId ?? null;
      }

      const control = status === 'running' && options.allowCancel && alive !== 'dead'
        ? path.join(dir, run.id + '.jsonl') : null;
      runs.push({
        cancellable: Boolean(control && fs.existsSync(control + '.ready')),
        cancelling: Boolean(control && fs.existsSync(control + '.cancel')),
        id: run.id,
        revision: run.revision,
        from: run.dispatch.from,
        command: run.dispatch.command,
        parentId: run.dispatch.parentId,
        flow:run.dispatch.flow,
        retryOf: run.dispatch.retryOf,
        handoffOf: run.dispatch.handoffOf,
        metadataOnly: run.dispatch.metadataOnly,
        to: run.dispatch.to,
        title: run.dispatch.title,
        timeoutSeconds:run.dispatch.timeoutSeconds, idleTimeoutSeconds:run.dispatch.idleTimeoutSeconds,
        timeline:run.timeline,
        at: run.dispatch.at,
        status,
        requestedModel: run.dispatch.requestedModel,
        modelId,
        modelSource: run.result?.modelId ? run.result.modelSource : modelId ? 'reported' : null,
        sessionId,
        activity,
        startedAt: run.process?.at ?? null,
        finishedAt: run.result?.at ?? null,
        updatedAt: iso(run.updatedAtMs),
        exitCode: run.result?.exitCode ?? null,
        failureKind: run.result?.failureKind ?? null,
        permissionMode: run.result?.permissionMode ?? null,
        usage: run.result?.usage ?? null,
        durationMs: run.result ? (run.result.durationMs ?? Math.max(0, run.result.atMs - run.dispatch.atMs)) : null,
        truncated: run.result?.truncated ?? false,
        response: run.result?.response ?? '',
        error: run.result?.error ?? (status === 'interrupted' ? '派单进程已中断，缺少回报。' : ''),
        _atMs: run.result?.atMs ?? run.updatedAtMs,
      });
    }

    if (related) return threadData.collect(relatedRecords(finished,runs),related);

    const active=[], terminal=[];
    let interrupted=0;
    for (const run of runs) {
      if (run.status==='queued' || run.status==='running') {
        if(!archive) active.push(run);
      } else {
        if (run.status==='interrupted') {
          if (archive && (!limit || !archiveData.matches(run,archive))) continue;
          if (report) archiveData.count(report,run);
          interrupted++;
        }
        if (after(run._atMs,run.id,cursor)) terminal.push(run);
      }
    }
    active.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
    terminal.sort((a,b)=>compareHistory(a._atMs,a.id,b._atMs,b.id));
    const recent=terminal.slice(0,effectiveLimit);
    const last=recent.at(-1);
    const more=terminal.length>effectiveLimit || (start>=0 && start+page.length<matches.length);
    // If the whole page vanished between listing and reading, let the
    // caller advance past its last known position instead of getting stuck.
    const skipped=page.at(-1)?.parsed;
    const next=!more ? null : last ? last._atMs+'_'+last.id :
      skipped ? skipped.result.atMs+'_'+skipped.id : null;
    return {
      observedAt:new Date().toISOString(),
      history:{next,total:matches.length+interrupted,limit,shortPage:effectiveLimit<limit,unreadable:unreadableAtScan+missing},
      ...(report && {report}),
      runs:[...active,...recent].map(({_atMs,...rest})=>rest),
    };
  }

  return {
    dir,
    prepare,
    async snapshot(request) {
      return snapshotResponse(request);
    },
    close() {
      monitor.close();
    },
  };
}

export const _internals = {
  parseJsonlFile,
  parseWindowsSnapshot,
  ProcessSnapshot,
  descendantPids,
  checkProcessAlive,
  buildProcessTree,
  timeMs,
  iso,
};
