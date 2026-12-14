import { spawn } from 'node:child_process';
import { buildNative, nativeFiles } from './build-native.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { desktopWindow } from './profile.mjs';
import { setDesktop } from './desktop.mjs';
import { isUiFile } from './live-server.mjs';

const root = resolve(import.meta.dirname, '..');
const tools = ['build-native.mjs','window.mjs','desktop.mjs','wake.mjs','live-server.mjs','live-store.mjs','queue.mjs',
  'profile.mjs','redact.mjs','dispatch.mjs','health.mjs'];

export function edgePath(env = process.env) {
  return [env['ProgramFiles(x86)'],env.ProgramFiles,env.LOCALAPPDATA].filter(Boolean)
    .map(base => join(base,'Microsoft','Edge','Application','msedge.exe')).find(p => existsSync(p));
}

function bundle(native, installed = null) {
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
  if (native) {
    const source = digest.copy().update(readFileSync(join(root,'native','Companion.cs')))
      .update(readFileSync(join(root,'native','agent-trio.ico'))).digest('hex');
    const stamp = {name:'native/source.sha256',bytes:Buffer.from(source)};
    if (installed) {
      const dir = join(installed,'native');
      if (!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) return null;
      const path = join(installed,stamp.name);
      if (!lstatSync(path,{throwIfNoEntry:false})?.isFile() || !stamp.bytes.equals(readFileSync(path))) return null;
    }
    const parts = installed ? nativeFiles.map(file => {
      const path = join(installed,'native',file);
      if (!lstatSync(path,{throwIfNoEntry:false})?.isFile()) throw Error('本机看板组件不完整。');
      return {name:'native/'+file,bytes:readFileSync(path)};
    }) : buildNative();
    for (const item of [stamp,...parts]) {
      digest.update(item.name + '\0' + item.bytes.length + '\0').update(item.bytes);
      data.push(item);
    }
  }
  return {version:digest.digest('hex'),data};
}

export function isCurrent(info,{allowEdge=false}={}) {
  if (info.invalid || !info.entry || !info.enabled) return false;
  const dir = join(info.root,info.version);
  const native = !allowEdge || existsSync(join(dir,'native'));
  const current = bundle(native,dir);
  if (!current || (!native && current.version !== info.version)) return false;
  if (current.version !== info.version || !current.data.every(({name,bytes}) => {
    const path = join(dir,name);
    return lstatSync(path,{throwIfNoEntry:false})?.isFile() && readFileSync(path).equals(bytes);
  })) throw Error('本机看板副本已变化，请检查后再打开。');
  return true;
}

// Copy only the reviewed application, never logs, user profiles or a checkout path.
// Existing running copies can finish from their immutable version directory.
export function setWindow(enabled,home,native=false) {
  const info = desktopWindow(home);
  if (info.invalid || typeof enabled !== 'boolean') throw Error('窗口设置异常，已保留原状。');
  if (!enabled) {
    if (info.version) unlinkSync(info.windowMarker);
    return desktopWindow(home);
  }
  const {version,data} = bundle(native);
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
  if (!['native','enable','disable','status','open'].includes(action)) throw Error('node tools/window.mjs native|enable|disable|status|open');
  if (action === 'enable' && (process.platform !== 'win32' || !edgePath())) throw Error('需要 Windows 和 Microsoft Edge。');
  const info = ['status','open'].includes(action) ? desktopWindow()
    : setWindow(action !== 'disable',undefined,action === 'native');
  if (action === 'open') {
    if (!info.entry || !info.enabled || process.platform !== 'win32') throw Error('请先启用窗口。');
    spawn(process.execPath,[info.entry,'open'],{cwd:info.base,detached:true,windowsHide:true,stdio:'ignore'}).unref();
  }
  if (info.invalid) throw Error('窗口设置异常。');
  console.log(JSON.stringify({autoOpen:Boolean(info.enabled && info.entry),monitor:info.enabled,native:!!info.entry && existsSync(join(dirname(info.entry),"../native/TrioCompanion.exe")),version:info.version}));
}
if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1])===import.meta.filename))
  runWindow(process.argv[2] || 'status');
