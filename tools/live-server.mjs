#!/usr/bin/env node
// Read-only local live status service for the Agent Trio dashboard.
//
//   node tools/live-server.mjs [--port N]
//
// Binds 127.0.0.1 only. Serves:
//   GET /api/live                      live run snapshot (no-store)
//   GET /, /index.html, /src/*, /assets/*   static project files
//
// Nothing else is reachable: no work directory, no tools, no DB, no logs.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLiveStore } from './live-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.dirname(HERE);

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
]);

function usage() {
  return 'usage: node tools/live-server.mjs [--port N]';
}

function parsePort(raw) {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null;
}

function parseArgs(argv) {
  let portArg = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }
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
  return { port };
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

  const parts = decoded.split('/').filter((part) => part !== '');
  if (parts.length < 2) return null;
  if (parts.some((part) => part === '.' || part === '..' || part === '')) return null;
  const [top] = parts;
  if (top !== 'src' && top !== 'assets') return null;

  return path.join(PROJECT_ROOT, ...parts);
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
  const top = relative.split(path.sep)[0];
  if (relative !== 'index.html' && top !== 'src' && top !== 'assets') return null;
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

function buildServer(store) {
  const server = http.createServer((req, res) => {
    handle(store, req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { observedAt: new Date().toISOString(), runs: [] });
      } else {
        res.destroy();
      }
    });
  });
  return server;
}

async function handle(store, req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (!/^(127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host ?? '')) {
      send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
      return;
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

    if (url.pathname === '/api/live') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      let snapshot;
      try {
        snapshot = await store.snapshot();
      } catch {
        sendJson(res, 500, { observedAt: new Date().toISOString(), runs: [] });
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

  const runDir = path.resolve(
    process.env.AGENT_TRIO_DASHBOARD_DIR?.trim() || path.join(PROJECT_ROOT, 'work', 'live'),
  );
  const historyLimitRaw = process.env.AGENT_TRIO_HISTORY_LIMIT;
  const historyLimit = historyLimitRaw ? Number(historyLimitRaw) : 60;

  const store = createLiveStore({
    dir: runDir,
    historyLimit: Number.isInteger(historyLimit) && historyLimit >= 0 ? historyLimit : 60,
  });
  const server = buildServer(store);

  server.on('error', (error) => {
    process.stderr.write(`live: server error (${error?.code ?? 'error'})\n`);
    store.close();
    process.exitCode = 1;
  });

  server.listen(args.port, '127.0.0.1', () => {
    const address = server.address();
    const shown = typeof address === 'object' && address ? address.port : args.port;
    process.stdout.write(`Agent Trio live status: http://127.0.0.1:${shown}/ (read-only)\n`);
  });

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    // Stop accepting connections, let in-flight requests and the pending
    // process snapshot settle, then release the read-only DB handle.
    const finish = () => {
      store.close();
      server.closeAllConnections?.();
      process.exit(0);
    };
    server.close(finish);
    setTimeout(finish, 2500).unref();
  };
  server.on('close', () => {
    if (closing) store.close();
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
