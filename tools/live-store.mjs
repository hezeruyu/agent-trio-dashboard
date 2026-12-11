// Read-only live run store for the Agent Trio dashboard.
//
// Inputs:
//   - One <uuid>.jsonl per dispatched task, written by the dispatcher.
//   - The local ZCode session database (optional, best effort).
//   - A low-frequency Windows process snapshot (PIDs and creation times only).
//
// The store never writes to disk, never reads prompts/RPC payloads, and never
// exposes raw database rows or provider diagnostics.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { redact } from './redact.mjs';

const UUID_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
const KINDS = new Set(['dispatch', 'process', 'result']);

const GRACE_MS = 2500;
const SNAPSHOT_TTL_MS = 2500;
const SCAN_INTERVAL_MS = 200;
const DB_REFRESH_MS = 900;
const DB_BACKOFF_MS = 5000;
const OLD_FILE_IDLE_MS = 15000;
const MAX_RESPONSE_CHARS = 500000;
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
  const cleaned = smallText(value);
  return cleaned === '' ? null : cleaned;
}

function parseJsonlFile(rawText, fileId) {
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
    result: null,
    updatedAtMs: 0,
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
      if (from !== 'codex' || to !== 'zcode' || typeof entry.title !== 'string') continue;
      const launcherAtMs = timeMs(entry.launcherStartedAt);
      parsed.dispatch = {
        at: iso(atMs),
        atMs,
        from,
        to,
        title: text(entry.title, MAX_TITLE_CHARS),
        requestedModel: nullableSmallText(entry.requestedModel),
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

    if (entry.kind === 'result') {
      if (parsed.result) continue;
      if (typeof entry.ok !== 'boolean') continue;
      parsed.result = {
        at: iso(atMs),
        atMs,
        ok: entry.ok,
        exitCode: Number.isInteger(entry.exitCode) ? entry.exitCode : null,
        response: text(entry.response, MAX_RESPONSE_CHARS),
        error: text(entry.error, MAX_RESPONSE_CHARS),
        sessionId: nullableSmallText(entry.sessionId),
        modelId: nullableSmallText(entry.modelId),
      };
    }
  }

  if (!parsed.id || !parsed.dispatch) return null;
  if (parsed.updatedAtMs < parsed.dispatch.atMs) parsed.updatedAtMs = parsed.dispatch.atMs;
  return parsed;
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
  }

  get() {
    const now = Date.now();
    if (!this.data || now - this.fetchedAt >= this.ttlMs) this.refresh();
    return this.data;
  }

  async ensure(waitMs = 5000) {
    const now = Date.now();
    if (this.data) {
      // Serve the last snapshot immediately and refresh behind the scenes so a
      // browser poll never blocks on PowerShell.
      if (now - this.fetchedAt >= this.ttlMs) this.refresh();
      return this.data;
    }
    const pending = this.refresh();
    if (!pending) return this.data;
    await Promise.race([
      pending,
      new Promise((resolve) => setTimeout(resolve, waitMs).unref?.()),
    ]);
    return this.data;
  }

  refresh() {
    if (this.pending) return this.pending;
    const capturedAt = Date.now();
    this.pending = this.read()
      .then((data) => {
        if (!data.procs.size) throw new Error('Empty process snapshot');
        this.data = { ...data, capturedAt };
        this.fetchedAt = Date.now();
      })
      .catch(() => {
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
          'powershell.exe',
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
    const sinceMs = run.dispatch.atMs - 5000;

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
        sessionId,
        modelId: model?.modelId ?? null,
        activity,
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
  if (!snapshot) return 'unknown';
  const node = snapshot.procs.get(watched.pid);
  if (!node) return snapshot.capturedAt < watched.atMs ? 'unknown' : 'dead';
  if (node.createdAt === null) return 'unknown';
  const notBefore = watched === run.process ? (run.dispatch?.atMs ?? watched.atMs) : watched.atMs;
  if (node.createdAt < notBefore - 5000 || node.createdAt > watched.atMs + 5000) return 'dead';
  if (memo.pidCreatedAt && memo.pidCreatedAt !== node.createdAt) return 'dead';
  memo.pidCreatedAt = node.createdAt;
  return 'alive';
}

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

  snapshot.refresh();

  function scanFiles() {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      entries = [];
      if (error?.code !== 'ENOENT' && !warnedMissingDir) {
        console.error(`live: cannot read run directory (${error?.code ?? 'error'}); serving empty state`);
        warnedMissingDir = true;
      }
    }

    const present = new Set();
    for (const entry of entries) {
      if (!entry.isFile() || !UUID_FILE.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      present.add(full);

      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }

      const cached = fileCache.get(full);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) continue;

      try {
        const raw = fs.readFileSync(full, 'utf8');
        const fileId = entry.name.slice(0, -'.jsonl'.length);
        fileCache.set(full, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          parsed: parseJsonlFile(raw, fileId),
        });
      } catch {
        // File is being replaced or locked: keep the previous snapshot.
      }
    }

    for (const key of [...fileCache.keys()]) {
      if (!present.has(key)) fileCache.delete(key);
    }
  }

  async function snapshotResponse() {
    const now = Date.now();
    if (now - lastScanAt >= SCAN_INTERVAL_MS) {
      scanFiles();
      lastScanAt = now;
    }

    const parsedRuns = [];
    for (const item of fileCache.values()) {
      if (item.parsed) parsedRuns.push(item.parsed);
    }

    const hasPendingProcess = parsedRuns.some((run) => !run.result && (run.process || run.dispatch.launcher));
    const processData = hasPendingProcess ? await snapshot.ensure() : null;
    const presentIds = new Set(parsedRuns.map((run) => run.id));

    const runs = [];
    for (const run of parsedRuns) {
      let memo = runtime.get(run.id);
      if (!memo) {
        memo = {};
        runtime.set(run.id, memo);
      }

      let status;
      let info = null;
      let alive = 'unknown';
      const watched = run.process ?? run.dispatch.launcher;

      if (run.result) {
        status = run.result.ok ? 'completed' : 'failed';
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

      if (status === 'running' && alive === 'alive') {
        if (memo.dbInfo && now - memo.dbInfo.fetchedAt < DB_REFRESH_MS) {
          info = memo.dbInfo.data;
        } else {
          info = monitor.infoForRun(run, processData);
          memo.dbInfo = { fetchedAt: now, data: info };
        }
        if (info?.sessionId) memo.lastSessionId = info.sessionId;
        if (info?.modelId) memo.lastModelId = info.modelId;
      }
      if (status === 'interrupted') memo.interruptedAt ??= now;

      let activity = null;
      if (status === 'running') {
        activity = info?.activity ?? { kind: 'process', name: null, at: run.process.at };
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

      runs.push({
        id: run.id,
        from: run.dispatch.from,
        to: run.dispatch.to,
        title: run.dispatch.title,
        at: run.dispatch.at,
        status,
        requestedModel: run.dispatch.requestedModel,
        modelId,
        sessionId,
        activity,
        startedAt: run.process?.at ?? null,
        finishedAt: run.result?.at ?? null,
        updatedAt: iso(status === 'interrupted' ? memo.interruptedAt : run.updatedAtMs),
        response: run.result?.response ?? '',
        error: run.result?.error ?? (status === 'interrupted' ? '派单进程已中断，缺少回报。' : ''),
        _atMs: run.dispatch.atMs,
      });
    }

    for (const id of [...runtime.keys()]) {
      if (!presentIds.has(id)) runtime.delete(id);
    }

    runs.sort((left, right) => right._atMs - left._atMs || left.id.localeCompare(right.id));

    const active = runs.filter((run) => run.status === 'queued' || run.status === 'running');
    const activeIds = new Set(active.map((run) => run.id));
    const recentTerminal = runs
      .filter((run) => !activeIds.has(run.id))
      .slice(0, historyLimit);

    const selected = new Set([...activeIds, ...recentTerminal.map((run) => run.id)]);
    const output = runs
      .filter((run) => selected.has(run.id))
      .map(({ _atMs, ...rest }) => rest);

    return { observedAt: new Date().toISOString(), runs: output };
  }

  return {
    dir,
    async snapshot() {
      return snapshotResponse();
    },
    close() {
      monitor.close();
    },
  };
}

export const _internals = {
  parseJsonlFile,
  descendantPids,
  checkProcessAlive,
  buildProcessTree,
  timeMs,
  iso,
};
