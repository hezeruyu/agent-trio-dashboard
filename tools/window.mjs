import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { desktopWindow } from './profile.mjs';
import { setDesktop } from './desktop.mjs';
import { isUiFile } from './live-server.mjs';

const root = resolve(import.meta.dirname, '..');
const tools = ['window.mjs','desktop.mjs','wake.mjs','live-server.mjs','live-store.mjs','queue.mjs',
  'profile.mjs','redact.mjs','dispatch.mjs','health.mjs'];

export function edgePath(env = process.env) {
  return [env['ProgramFiles(x86)'],env.ProgramFiles,env.LOCALAPPDATA].filter(Boolean)
    .map(base => join(base,'Microsoft','Edge','Application','msedge.exe')).find(p => existsSync(p));
}

function bundle() {
  const files = ['index.html', ...tools.map(name => 'tools/' + name)];
  for (const folder of ['src','assets']) {
    for (const path of readdirSync(join(root,folder), {recursive:true})) {
      const name = folder + '/' + path.split(sep).join('/');
      if (isUiFile(name)) files.push(name);
    }
  }
  const digest = createHash('sha256');
  const data = files.sort().map(name => {
    const path = join(root, name);
    if (!lstatSync(path).isFile()) throw Error('Unexpected bundle file');
    const bytes = readFileSync(path);
    digest.update(name + '\0' + bytes.length + '\0').update(bytes);
    return {name,bytes};
  });
  return {version:digest.digest('hex'),data};
}

// Copy only the reviewed application, never logs, user profiles or a checkout path.
// Existing running copies can finish from their immutable version directory.
export function setWindow(enabled,home) {
  const info = desktopWindow(home);
  if (info.invalid || typeof enabled !== 'boolean') throw Error('窗口设置异常，已保留原状。');
  if (!enabled) {
    if (info.version) unlinkSync(info.windowMarker);
    return desktopWindow(home);
  }
  const {version,data} = bundle();
  mkdirSync(info.root, {recursive:true,mode:0o700});
  const destination = join(info.root,version);
  if (!existsSync(destination)) {
    const staging = join(info.root,'.stage-' + randomUUID());
    mkdirSync(staging, {mode:0o700});
    for (const {name,bytes} of data) {
      const file = join(staging,name);
      mkdirSync(dirname(file), {recursive:true,mode:0o700});
      writeFileSync(file,bytes,{flag:'wx',mode:0o600});
    }
    renameSync(staging,destination);
  } else {
    for (const {name,bytes} of data) {
      const file = join(destination,name);
      if (!lstatSync(file).isFile() || !readFileSync(file).equals(bytes)) throw Error('本机看板副本已变化。');
    }
  }
  setDesktop(true,home);
  if (version !== info.version) {
    const tmp = info.windowMarker + '.' + randomUUID();
    writeFileSync(tmp,version + '\n',{flag:'wx',mode:0o600,flush:true});
    renameSync(tmp,info.windowMarker);
  }
  return desktopWindow(home);
}

export function runWindow(action) {
  if (!['enable','disable','status'].includes(action)) throw Error('node tools/window.mjs enable|disable|status');
  if (action === 'enable' && (process.platform !== 'win32' || !edgePath())) throw Error('需要 Windows 和 Microsoft Edge。');
  const info = action === 'status' ? desktopWindow() : setWindow(action === 'enable');
  if (info.invalid) throw Error('窗口设置异常。');
  console.log(JSON.stringify({autoOpen:Boolean(info.enabled && info.entry),monitor:info.enabled,version:info.version}));
}
if (import.meta.main) runWindow(process.argv[2] || 'status');
