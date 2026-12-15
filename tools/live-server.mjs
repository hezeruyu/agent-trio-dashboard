#!/usr/bin/env node
// Local live status service for the Agent Trio dashboard.
//
//   node tools/live-server.mjs [--port N] [--allow-cancel] [--dispatch-root DIR]
//
// Binds 127.0.0.1 only. Serves:
//   GET /api/live                      live run snapshot (no-store)
//   GET /, /index.html, /src/*, /assets/*   static project files
//
// Nothing else is reachable: no work directory, no tools, no DB, no logs.

import workflow from '../src/workflow.js';
import archiveData from '../src/archive-data.js';
import { createHealth,createCatalog } from './health.mjs';
import { dashboardDirectory } from './profile.mjs';
import { createQueue } from './queue.mjs';
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLiveStore,historyCursor } from './live-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.dirname(HERE);

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
]);

// Only the shipped UI is public. An accidentally misplaced journal, config,
// development file or install backup must not become a static resource.
const uiFiles = new Set([
  'src/star-pass.css', 'src/star-pass.js',
  'index.html', 'assets/agent-trio.svg', 'assets/crosspet/LICENSE.md', 'assets/stage/workroom.png',
  'src/stage.css', 'src/glass.css', 'src/lens.css', 'src/handoff.js', 'src/companion.js', 'src/companion.css', 'src/window-focus.js', 'src/stage.js', 'src/composer.js', 'src/activity.js', 'src/archive-data.js',
  'src/archive-panel.js', 'src/demo-history.js', 'src/job-tools.js',
  'src/speech.js', 'src/speech.css', 'src/office.js', 'src/office.css', 'src/island.js', 'src/island.css',
  'src/ensemble.js', 'src/ensemble.css', 'src/nordify-glass.css', 'src/nordify-glass.js', 'src/material.js',
  'src/identity.js', 'src/pet-interactions.js', 'src/pet-profiles.js', 'src/company.js', 'src/thread-data.js', 'src/workflow.js',
]);
export function isUiFile(relative) {
  return uiFiles.has(relative) || /^assets\/crosspet\/(?:gpt|gemini|deepseek|kimi|minimax)\/[a-z0-9_-]+\.webp$/.test(relative);
}

function usage() {
  return 'usage: node tools/live-server.mjs [--port N] [--allow-cancel] [--dispatch-root DIR]';
}

function parsePort(raw) {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null;
}

function parseArgs(argv) {
  let portArg = null;
  let allowCancel = false, root;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }
    if (arg === '--dispatch-root') {
      root = argv[++index];
      if (!root?.trim() || root.startsWith('--')) return { error:'Expected project directory' };
      allowCancel = true;
      continue;
    }
    if (arg === '--allow-cancel') { allowCancel = true; continue; }
    if (arg === '--port') {
      const next = argv[index + 1];
      const parsed = parsePort(next);
      if (parsed === null) return { error: `invalid --port value: ${next ?? '(missing)'}` };
      portArg = parsed;
      index += 1;
      continue;
    }
    if (arg.startsWith('--port=')) {
      const parsed = parsePort(arg.slice('--port='.length));
      if (parsed === null) return { error: `invalid --port value: ${arg.slice('--port='.length)}` };
      portArg = parsed;
      continue;
    }
    return { error: `unknown argument: ${arg}` };
  }

  const envPort = process.env.PORT ? parsePort(process.env.PORT) : null;
  const port = portArg ?? envPort ?? 4318;
  return { port, allowCancel, root };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  send(res, status, body, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
}

// Map a URL pathname to an absolute file path, or null when it is not a
// served resource. Only /index.html, /src/** and /assets/** are addressable.
function resolveStatic(filePathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(filePathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes(':')) return null;
  if (decoded === '/' || decoded === '/index.html' || decoded === '/index.htm') {
    return path.join(PROJECT_ROOT, 'index.html');
  }

  if (!decoded.startsWith('/') || !isUiFile(decoded.slice(1))) return null;
  return path.join(PROJECT_ROOT, decoded.slice(1));
}

function statStatic(candidate) {
  let stat;
  try {
    stat = fs.statSync(candidate);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  let realRoot;
  try {
    realRoot = fs.realpathSync(PROJECT_ROOT);
  } catch {
    return null;
  }
  const relative = path.relative(realRoot, real);
  if (!isUiFile(relative.split(path.sep).join('/'))) return null;
  return { real, stat };
}

function serveStatic(req, res, pathname) {
  const candidate = resolveStatic(pathname);
  if (!candidate) {
    send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
    return;
  }

  const found = statStatic(candidate);
  if (!found) {
    send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
    return;
  }

  const { real, stat } = found;
  const type = MIME.get(path.extname(real).toLowerCase()) ?? 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }

  res.writeHead(200, headers);
  const stream = fs.createReadStream(real);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

export function buildServer(store, allowCancel = false, control = null, wake = null) {
  const server = http.createServer((req, res) => {
    handle(store, req, res, allowCancel, control, wake).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { observedAt: new Date().toISOString(), runs: [] });
      } else {
        res.destroy();
      }
    });
  });
  return server;
}

async function handle(store, req, res, allowCancel, control, wake) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
    const authorized = control && req.headers['x-trio-key'] === control.key;

    if (!/^(127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host ?? '')) {
      send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
      return;
    }

    // Cancellation requests only signal the owner. The CLI that owns this UUID
    // decides whether the request is still timely and stops its own child.
    if (allowCancel && req.method === 'POST') {
      const host = req.headers.host.toLowerCase();
      const catalog=/^\/api\/catalog\/(codex|zcode)$/.exec(req.url)?.[1];
      const managing = req.url === '/api/queue';
      const receipt = req.url === '/api/receipt';
      const health = req.url === '/api/health';
      const submitting = req.url === '/api/dispatch';
      if ((control && !authorized) || req.headers.origin !== 'http://' + host ||
          req.headers['x-trio-action'] !== (catalog ? 'catalog' : managing ? 'queue' : receipt ? 'receipt' : health ? 'health' : submitting ? 'dispatch' : 'cancel') ||
          !host.endsWith(':' + req.socket.localPort)) {
        return sendJson(res, 403, {error: 'origin'});
      }
      if (catalog) {
        if (!authorized || !control.catalog) return sendJson(res,403,{error:'disabled'});
        try { return sendJson(res,200,await control.catalog(catalog)); }
        catch { return sendJson(res,503,{error:'catalog unavailable'}); }
      }
      if (health) {
        if (!authorized || !control.health) return sendJson(res,403,{error:'disabled'});
        try { return sendJson(res,200,await control.health()); }
        catch { return sendJson(res,503,{error:'doctor unavailable'}); }
      }
      if (submitting || managing || receipt) {
        if (!authorized || req.headers['content-type'] !== 'application/json') return sendJson(res,403,{error:'disabled'});
        const chunks=[];
        let bytes=0;
        for await (const chunk of req) {
          bytes+=chunk.length;
          if(bytes>(submitting?160000:2048)) return sendJson(res,413,{error:'too large'});
          chunks.push(chunk);
        }
        try {
          const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (receipt) {
            const known=control.queue.receipt(input);
            return known ? sendJson(res,200,known) : sendJson(res,404,{error:'unknown receipt'});
          }
          if(managing) return sendJson(res,200,control.queue.control(input));
          const id=control.queue.submit(input);
          return sendJson(res,202,{id});
        } catch(e) {
          if(e.message==='conflict') return sendJson(res,409,{error:'conflict'});
          return sendJson(res,e.message==='full'?429:400,{error:'rejected'});
        }
      }
      const id = /^\/api\/cancel\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(req.url)?.[1];
      if (!id) return sendJson(res, 404, {error:'unknown request'});
      if(control?.queue.cancel(id)) return sendJson(res,202,{requested:true});
      const run = (await store.snapshot()).runs.find(r => r.id === id);
      if (!run?.cancellable) return sendJson(res, 409, {error:'not active'});
      const file = path.join(store.dir, id + '.jsonl');
      try {
        fs.renameSync(file + '.ready', file + '.cancel');
      } catch {
        return sendJson(res, 409, {error:'request unavailable'});
      }
      return sendJson(res, 202, {requested:true});
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'Method Not Allowed', {
        'Content-Type': 'text/plain; charset=utf-8',
        Allow: 'GET, HEAD',
      });
      return;
    }

    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      send(res, 400, 'Bad Request', { 'Content-Type': 'text/plain; charset=utf-8' });
      return;
    }

    if (url.pathname.startsWith('/api/related/')) {
      const related=url.pathname.slice('/api/related/'.length);
      if (!workflow.validId(related)) return sendJson(res,400,{error:'invalid id'});
      const thread=await store.snapshot({related});
      if (!thread) return sendJson(res,404,{error:'history unavailable'});
      return sendJson(res,200,thread);
    }

    if (url.pathname === '/api/live' || url.pathname === '/api/archive') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      const before=url.searchParams.get('before');
      let archive;
      try {
        historyCursor(before);
        if (url.pathname==='/api/archive') archive=archiveData.filters(url.searchParams);
      }
      catch { return sendJson(res,400,{error:'invalid page'}); }
      let snapshot;
      try {
        if (!archive && req.headers['x-trio-progress']==='1') {
          const indexing=await store.prepare?.();
          if (indexing) return sendJson(res,202,{indexing});
        }
        snapshot = await store.snapshot({before,archive});
        if (archive) return sendJson(res,200,snapshot);
      } catch {
        sendJson(res, 500, { observedAt: new Date().toISOString(), runs: [] });
        return;
      }
      // A log revision changes on every reparse. Include volatile activity too,
      // without serializing the potentially large history bodies on each poll.
      if (authorized) {
        snapshot.dispatchRoot=control.queue.root;
        snapshot.practice=Boolean(control.practice);
        snapshot.metadataOnly=Boolean(control.queue.metadataOnly);
        snapshot.queueState=control.queue.state();
        control.queue.annotate(snapshot.runs);
      } else if (control) {
        for (const run of snapshot.runs) run.cancellable=false;
      }
      const state = snapshot.runs.map(({response, error, ...rest}) => rest);
      const tag = 'W/"' + createHash('sha256').update(JSON.stringify([snapshot.dispatchRoot,snapshot.practice,snapshot.metadataOnly,snapshot.queueState,snapshot.history,before,state])).digest('hex') + '"';
      res.setHeader('ETag', tag);
      if (wake && req.headers['x-trio-window'] === 'visible') {
        const id = wake.take(snapshot.runs);
        if (id) snapshot.wakeId = id;
      }
      if (!snapshot.wakeId && req.headers['if-none-match'] === tag) {
        res.writeHead(304, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      sendJson(res, 200, snapshot);
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }

    serveStatic(req, res, url.pathname);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (args.error) {
    process.stderr.write(`${args.error}\n${usage()}\n`);
    process.exitCode = 2;
    return;
  }

  return startLive(args);
}

export function startLive(args) {
  const runDir = dashboardDirectory(path.join(PROJECT_ROOT, 'work', 'live'));
  const historyLimitRaw = process.env.AGENT_TRIO_HISTORY_LIMIT;
  const historyLimit = historyLimitRaw ? Number(historyLimitRaw) : 60;

  const store = createLiveStore({
    dir: runDir, allowCancel: args.allowCancel,
    historyLimit: Number.isInteger(historyLimit) && historyLimit >= 0 ? historyLimit : 60,
  });
  const control=args.root ? {health:createHealth(),catalog:createCatalog(),queue:createQueue({dir:runDir,root:args.root}),key:randomUUID()} : null;
  const server = buildServer(store, args.allowCancel,control);

  server.on('error', (error) => {
    process.stderr.write(`live: server error (${error?.code ?? 'error'})\n`);
    store.close();
    process.exitCode = 1;
  });

  server.listen(args.port, '127.0.0.1', () => {
    const address = server.address();
    const shown = typeof address === 'object' && address ? address.port : args.port;
    if (control) {
      process.stdout.write(`Local dispatch enabled. Keep this link private.\nhttp://127.0.0.1:${shown}/#dispatch=${control.key}\n`);
      return;
    }
    process.stdout.write(`Agent Trio live status: http://127.0.0.1:${shown}/ (${args.allowCancel ? 'cancellation enabled' : 'read-only'})\n`);
  });

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    control?.queue.close();
    // Stop accepting connections, let in-flight requests and the pending
    // process snapshot settle, then release the read-only DB handle.
    const finish = () => {
      store.close();
      server.closeAllConnections?.();
      process.exitCode = 0;
    };
    server.close(finish);
    setTimeout(finish, 2500).unref();
  };
  server.on('close', () => {
    if (closing) store.close();
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))) main();
