import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {desktopWindow} from './profile.mjs';
import {reportShortcut} from './desktop-shortcut.mjs';
import {isCurrent, runWindow, setWindow} from './window.mjs';

// Only a local, user-launched checkout can supply updates. No remote code feed.
export async function prepare({info, current, ask, running, install}) {
  if (info.invalid) throw Error('看板关联配置异常，已保留当前设置。');
  if (current(info)) return 'open';
  const first = !info.enabled || !info.entry;
  if (first && (await ask()).trim().toUpperCase() !== 'Y') return 'cancel';
  if (running()) throw Error('请先从托盘退出旧版 Agent Trio，再重新双击。正在运行的任务不会被取消。');
  const installed = install();
  if (!current(installed)) throw Error('安装校验失败。');
  return first ? 'installed' : 'updated';
}

export function companionRunning() {
  return /TrioCompanion\.exe/i.test(execFileSync(join(process.env.SystemRoot,'System32','tasklist.exe'),
    ['/NH','/FO','CSV','/FI','IMAGENAME eq TrioCompanion.exe','/FI','USERNAME eq '+process.env.USERNAME],
    {encoding:'utf8',windowsHide:true}));
}

async function launch() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 24)
    throw Error('需要 Windows x64 和 Node.js 24 或以上的 x64 版本。');
  const action = await prepare({
    info:desktopWindow(), current:info=>isCurrent(info,{allowEdge:true}),
    async ask() {
      console.log('Agent Trio · 桌面看板\n安装后，配套 Skill 派单时自动打开只读窗口。');
      console.log('本机记录任务标题、客户端、模型及状态。直接通过 Skill 调用时不记录提示词和回复正文。');
      console.log('首次编译可能从 NuGet 下载已固定版本的 WebView2 SDK。以后双击会同步此目录里的看板更新。');
      console.log('安装成功后会在当前用户的桌面创建 Agent Trio Dashboard 快捷方式。');
      const input = createInterface({input:process.stdin,output:process.stdout});
      try { return await input.question('安装并启用本机监控？输入 Y 确认，直接回车退出  '); }
      finally { input.close(); }
    },
    running:companionRunning,
    install:() => setWindow(true,undefined,true),
  });
  if (action === 'cancel') return;
  if (action === 'installed') reportShortcut(console.log);
  if (action !== 'open') console.log('看板已就绪。右键角色选「叫上伙伴」，也可以点击头像摸摸头。');
  runWindow('open');
}
if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1])===import.meta.filename))
  launch().catch(error => { console.error(error.message); process.exitCode=1; });
