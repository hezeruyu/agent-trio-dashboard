import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {desktopWindow} from './profile.mjs';
import {edgePath,isCurrent,runWindow,setWindow} from './window.mjs';
import {companionRunning} from './open-dashboard.mjs';
import {reportShortcut} from './desktop-shortcut.mjs';
import {ensureSkill,revision} from './paired-skill.mjs';

function sync(dir) {
  try {
    execFileSync(process.execPath,[join(dir,'tools','setup.mjs'),'quick'],
      {cwd:dir,stdio:['ignore','inherit','inherit'],windowsHide:true});
  } catch {
    throw Error('三端同步未完成。请查看上方提示，已有个人改动可用 Skill 目录的 Setup-Windows.cmd 检查后归档。');
  }
}

export function install({save=setWindow,verify=isCurrent,edge=edgePath}={}) {
  try {
    const info=save(true,undefined,true);
    if (!verify(info)) throw Error('安装后校验失败。');
    return 'native';
  } catch(error) {
    // Dependency failures may fall back. Never bypass a checksum or profile error.
    const missingTool=error.code==='ENOENT' && ['curl.exe','tar.exe','csc.exe'].some(n=>error.path?.toLowerCase().endsWith(n));
    if ((!missingTool && error.code!=='SDK_DOWNLOAD_FAILED') || !edge()) throw error;
    console.log('原生窗口构建依赖暂不可用，先用 Edge 打开只读看板。稍后可重试 Setup-All.cmd。');
    const info=save(true);
    if (!verify(info,{allowEdge:true})) throw Error('Edge 看板安装失败。');
    return 'edge';
  }
}

export async function setupAll({ask,info,current=isCurrent,running=companionRunning,source=ensureSkill,
  syncHosts=sync,installWindow=install,open=()=>runWindow('open'),shortcut,print=console.log}) {
  if (info.invalid) throw Error('看板关联配置异常，已保留现有设置。');
  const same=current(info);
  if (!same && running()) throw Error('请先从托盘退出旧版 Agent Trio，再重新安装，不需要停止客户端。');
  if ((await ask()).trim().toUpperCase()!=='Y') return 'cancel';
  print('1/3  准备并校验配套 Skill '+revision.slice(0,7));
  const dir=source(resolve(import.meta.dirname,'../..'));
  print('2/3  同步三端 Skill 并检测本机客户端');
  syncHosts(dir);
  print('3/3  '+(same?'已核对本机看板版本':'安装桌面看板，首次获取 WebView2 SDK 可能需要一分钟'));
  const mode=same?'current':installWindow();
  reportShortcut(print,shortcut);
  open();
  print('安装完成。请重启已打开的宿主，在新会话里使用 agent-trio。');
  print('可在看板右键角色试用互动。');
  return mode;
}

async function ask() {
  console.log('Agent Trio  ·  Windows 联合安装\n');
  console.log('优先使用同级 agent-trio 源码。缺少时会从 GitHub 获取固定版本并校验。');
  console.log('同步 Codex、ZCode、Antigravity 三端 Skill，保留登录、模型路由和任务历史。');
  console.log('安装成功后会在当前用户的桌面创建 Agent Trio Dashboard 快捷方式。');
  console.log('启用派单自动唤起和本机元数据记录，包含任务标题、模型、进度和用量。');
  console.log('直接通过 Skill 派单不记录提示词和回复正文。安装期间不会派发模型任务。');
  console.log('原生悬浮窗需要从 NuGet 获取固定版本 SDK。下载失败时可先使用 Edge 看板。\n');
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try { return await rl.question('输入 Y 安装并打开，直接回车退出  '); }
  finally {rl.close();}
}

async function main() {
  if (process.platform!=='win32' || process.arch!=='x64' || Number(process.versions.node.split('.')[0])<24)
    throw Error('需要 Windows 和 Node.js 24 或以上的 x64 版本。');
  await setupAll({ask,info:desktopWindow()});
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
