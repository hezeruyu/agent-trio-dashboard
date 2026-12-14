// Windows double-click launcher. Never evaluate the path as a shell command.
import { realpathSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillEntry } from './health.mjs';
import { runWindow } from './window.mjs';
import { configureDesktop } from './desktop.mjs';
import { dashboardDirectory } from './profile.mjs';
import { startLive } from './live-server.mjs';

const project = resolve(import.meta.dirname, '..');
const paired = resolve(project, '../agent-trio/scripts/trio.mjs');

export function projectRoot(input) {
  const raw = input.trim().replace(/^"([^"]+)"$/, '$1');
  if (!raw || !isAbsolute(raw) || /[\r\n\0]/.test(raw)) throw Error('请使用已有项目文件夹的完整路径。');
  try {
    const path = realpathSync(raw);
    if (statSync(path).isDirectory()) return path;
  } catch {}
  throw Error('找不到可用的项目文件夹，请检查路径和权限。');
}

export async function chooseLaunch({ ask, print, entry, history }) {
  print('Agent Trio  ·  Windows\n');
  print('1   只读看板       查看本机历史和正在进行的任务');
  print('2   离线演练       临时环境，使用模拟客户端');
  print('3   本机派单       使用已登录的客户端，可能产生费用或修改文件');
  print('4   桌面宿主关联   查看、启用或关闭固定历史目录');
  print('5   自动唤起       派单时打开只读 Edge 看板，或关闭自动唤起');
  const choice = (await ask('\n选择 1 / 2 / 3 / 4 / 5，回车退出  ')).trim();
  if (!choice) return null;
  if (choice === '2') return { practice: true };
  if (choice === '5') return { windowSettings:true };
  if (choice === '4') return { settings: true };
  if (choice !== '1' && choice !== '3') throw Error('未选择有效模式。');
  print('日志目录  ' + history);
  if (choice === '1') return { allowCancel: false, port: 0 };
  if (!statSync(entry, { throwIfNoEntry: false })?.isFile())
    throw Error('未找到配套 Skill，请检查目录或 AGENT_TRIO_ENTRY。');
  print('派单脚本  ' + entry);
  const root = projectRoot(await ask('粘贴或拖入可信任的项目文件夹  '));
  print('起始工作目录  ' + root);
  print('项目路径仅设置初始位置。客户端可能访问其他路径，取消不会撤销已完成的操作。');
  if ((await ask('输入 YES 启用本机派单与取消，其他输入退出  ')).trim() !== 'YES') return null;
  return { root, allowCancel: true, port: 0 };
}
async function main() {
  const entry = process.env.AGENT_TRIO_ENTRY?.trim()
    ? resolve(process.env.AGENT_TRIO_ENTRY.trim())
    : statSync(paired, { throwIfNoEntry: false })?.isFile()
      ? paired
      : skillEntry({});
  const history = dashboardDirectory(join(project, 'work', 'live'));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let args;
  try {
    const io = { ask: (s) => rl.question(s), print: console.log };
    args = await chooseLaunch({ entry, history, ...io });
    if (args?.windowSettings) {
      runWindow('status');
      io.print('启用时安装或更新本机只读看板，并启用固定目录的元数据记录。关闭后保留记录与桌面关联。');
      const action = (await io.ask('输入 NATIVE 安装原生悬浮窗，ON 使用 Edge，OPEN 打开，OFF 关闭，回车退出  ')).trim();
      if (action === 'NATIVE' || action === 'OPEN') runWindow(action.toLowerCase());
      if (action === 'ON' || action === 'OFF') runWindow(action === 'ON' ? 'enable' : 'disable');
      return;
    }
    if (args?.settings) {
      await configureDesktop(io);
      return;
    }
  } finally {
    rl.close();
  }
  if (!args) return;
  console.log('在本机浏览器打开下方完整链接。请勿转发链接。按 Ctrl+C 结束。');
  if (args.practice) {
    if (!statSync(paired, { throwIfNoEntry: false })?.isFile())
      throw Error('演练需要联合包内的 agent-trio 目录。');
    await import('../tests/practice.mjs');
    return;
  }
  process.env.AGENT_TRIO_ENTRY = entry;
  process.env.AGENT_TRIO_DASHBOARD_DIR = history;
  startLive(args);
}
if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
