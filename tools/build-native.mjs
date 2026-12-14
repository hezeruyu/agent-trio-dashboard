// Windows x64, .NET Framework and the installed Evergreen runtime. The NuGet
// package is pinned and verified before extracting the two managed assemblies,
// native loader and notices. No SDK or network is needed at dispatch time.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';

const sdk = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg';
const checksum = 'ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74';
const valid = file => existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === checksum;
export const nativeFiles = ['Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll',
  'WebView2Loader.dll','LICENSE.txt','NOTICE.txt','TrioCompanion.exe'];

export function buildNative() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('原生悬浮窗需要 Windows x64。');
  const system = join(process.env.SystemRoot,'System32');
  const compiler = join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const work = resolve(import.meta.dirname,'../work');
  mkdirSync(work,{recursive:true});
  let archive = join(work,'webview2-1.0.2903.40.zip');
  const base = mkdtempSync(join(tmpdir(),'TrioBuild-'));
  const run = (exe,args) => execFileSync(exe,args,{cwd:base,windowsHide:true,timeout:90000});
  try {
    if (!existsSync(archive)) {
      archive = join(base,'sdk.zip');
      try { run(join(system,'curl.exe'),['-q','-fsS','--max-time','60',sdk,'-o',archive]); }
      catch (cause) {
        const error=new Error('下载 WebView2 SDK 失败，请检查 NuGet 网络连接。',{cause});
        error.code='SDK_DOWNLOAD_FAILED';
        throw error;
      }
    }
    if (!valid(archive)) throw Error('WebView2 SDK 校验失败。请检查 ' + archive);
    const lib = 'lib/net462/Microsoft.Web.WebView2.';
    const names = [lib+'Core.dll',lib+'WinForms.dll','runtimes/win-x64/native/WebView2Loader.dll','LICENSE.txt','NOTICE.txt'];
    run(join(system,'tar.exe'),['-xf',archive,...names]);
    const exe = 'TrioCompanion.exe';
    run(compiler,['/nologo','/target:winexe','/platform:x64','/codepage:65001','/optimize+',
      '/win32icon:'+resolve(import.meta.dirname,'../native/agent-trio.ico'),
      '/out:'+exe,...names.slice(0,2).map(p=>'/r:'+join(base,p)),resolve(import.meta.dirname,'../native/Companion.cs')]);
    return [...names,exe].map((p,i)=>({name:'native/'+nativeFiles[i],bytes:readFileSync(join(base,p))}));
  } finally {
    rmSync(base,{recursive:true,force:true,maxRetries:3});
  }
}
