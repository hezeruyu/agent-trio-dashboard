// Detached, Windows-only observer. A per-user pipe serializes simultaneous launches.
// The UI server has no dispatch root and no cancellation route.
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { desktopWindow } from './profile.mjs';
import { edgePath } from './window.mjs';
import { buildServer } from './live-server.mjs';
import { createLiveStore } from './live-store.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function wakeQueue(info, now = Date.now) {
  let pending, expires;
  return {
    offer(id) {
      if (!uuid.test(id) || !existsSync(join(info.history,id + '.jsonl'))) return false;
      pending = id;
      expires = now() + 20_000;
      return true;
    },
    take(runs) {
      if (!pending || expires <= now() || !runs.some(r => r.id === pending)) return;
      const id = pending;
      pending = null;
      return id;
    },
  };
}

const focusCommand = String.raw`$Port = [int]$env:TRIO_WINDOW_PORT
$Check = $env:TRIO_WINDOW_CHECK -eq "1"
$ErrorActionPreference = 'Stop'
# Match the port-specific app window only. Never restore an unrelated Edge window.
$prefix = "Agent Trio Live [$Port]"
$window = Get-Process -Name msedge -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle.StartsWith($prefix) } |
  Select-Object -First 1
if (-not $window) { exit 3 }
if ($Check) { exit 0 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrioWindow {
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
$handle = $window.MainWindowHandle
if ([TrioWindow]::IsIconic($handle)) { [void][TrioWindow]::ShowWindowAsync($handle, 9) }
[void][TrioWindow]::SetForegroundWindow($handle)
`;

function focus(port, check = false) {
  return new Promise(resolve => {
    const shell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    execFile(shell, ['-NoProfile','-NonInteractive','-Command',focusCommand], {
      windowsHide:true,timeout:6500,
      env:{...process.env,TRIO_WINDOW_PORT:String(port),TRIO_WINDOW_CHECK:check?'1':'0'},
    },
      error => resolve(error ? error.code : 0));
  });
}

function run(info, first) {
  const pipeName = '\\\\.\\pipe\\trio-window-' + createHash('sha256').update(info.base.toLowerCase() + info.version).digest('hex').slice(0,24);
  const queue = wakeQueue(info);
  let server, store, port, checking = false, lastSeen = Date.now(), lastOpen = 0;
  let companion = null;
  const exe = join(import.meta.dirname,'../native/TrioCompanion.exe');
  function show(command) {
    if (companion) {
      if (companion.stdin.writable) companion.stdin.write(command === 'open' ? 'open\n' : 'wake\n');
      return;
    }
    if (!port || checking || Date.now() - lastOpen < 3000) return;
    checking = true;
    (async () => {
      if (lastOpen && await focus(port) !== 3) return;
      const edge = edgePath();
      if (!edge) return;
      lastOpen = Date.now();
      const browser = spawn(edge, [
        '--user-data-dir=' + join(info.base,'window-edge'), '--no-first-run', '--no-default-browser-check',
        '--disable-sync', '--disable-background-mode', '--window-size=1280,860',
        '--app=http://127.0.0.1:' + port + '/?desktop=1',
      ], {stdio:'ignore',detached:true});
      browser.on('error', () => { lastOpen = 0; }).unref();
    })().finally(() => { checking = false; });
  }
  const hub = createServer(socket => {
    let message = '';
    socket.setTimeout(1500, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', bytes => {
      message += bytes.toString('ascii');
      if (message.length > 36) socket.destroy();
    });
    socket.on('end', () => {
      if (message === 'open' || queue.offer(message)) {
        lastSeen = Date.now();
        show(message);
      }
    });
  });
  hub.on('error', error => {
    if (error.code !== 'EADDRINUSE') return;
    const client = createConnection(pipeName);
    client.setTimeout(2000, () => client.destroy());
    client.on('error', () => {});
    client.once('connect', () => client.end(first));
  });
  hub.listen(pipeName, () => {
    if (first !== 'open' && !queue.offer(first)) return hub.close();
    store = createLiveStore({dir:info.history,allowCancel:false});
    server = buildServer(store,false,null,queue);
    server.on('request', req => {
      if (req.headers['x-trio-window']) lastSeen = Date.now();
    });
    server.once('error', () => { store.close(); hub.close(); });
    server.listen(0,'127.0.0.1', () => {
      port = server.address().port;
      if (existsSync(exe)) {
        const child = spawn(exe,[String(port)],{cwd:join(import.meta.dirname,'../native'),stdio:['pipe','ignore','ignore']});
        companion = child;
        child.stdin.on('error', () => {});
        child.on('error', () => {});
        child.once('close',code => {
          companion = null;
          if (code !== 0) {
            startEdge();
            return;
          }
          hub.close();
          server.close(() => store.close());
          server.closeAllConnections();
        });
      } else startEdge();
    });
    function startEdge() {
      show(first);
      // Hidden windows can be throttled by Edge. Check for an actual close before retiring.
      const timer = setInterval(async () => {
        if (Date.now() - lastSeen < 30000 || checking) return;
        const seen = lastSeen;
        if (await focus(port,true) === 0 || seen !== lastSeen) return;
        clearInterval(timer);
        hub.close();
        server.close(() => store.close());
        server.closeAllConnections();
      },10000);
    }
  });
}

if ((import.meta.main ?? (process.argv[1] && resolve(process.argv[1])===import.meta.filename)) && process.platform === 'win32') {
  const info = desktopWindow();
  const id = process.argv[2];
  if (info.enabled && info.entry === import.meta.filename && (id === 'open' || uuid.test(id))) run(info,id);
}
