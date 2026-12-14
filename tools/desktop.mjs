// Optional user setting. Only an exact, known marker can be removed.
// No registry changes, no persistent background service, no history deletion.
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { desktopProfile, markerText } from './profile.mjs';

export function setDesktop(enabled, home) {
  const info = desktopProfile(home);
  if (info.invalid || typeof enabled !== 'boolean') throw Error('本机关联配置无法确认，已保留原状。');
  if (info.enabled === enabled) return info;
  if (enabled) {
    mkdirSync(info.base, { recursive: true, mode: 0o700 });
    mkdirSync(info.history, { recursive: true, mode: 0o700 });
    writeFileSync(info.marker, markerText, { flag: 'wx', mode: 0o600, flush: true });
  } else unlinkSync(info.marker);
  return desktopProfile(home);
}

export async function configureDesktop({ ask, print, home, env = process.env }) {
  const info = desktopProfile(home);
  if (info.invalid) throw Error('无法读取本机关联配置，请检查 ' + info.base);
  print('桌面宿主关联  ' + (info.enabled ? '已启用' : '未启用'));
  print('固定日志目录  ' + info.history);
  print(
    '仅支持本版已安装的 Skill。记录后续调用的标题、路由、标识、状态、用量等，不保存直接派单的提示词和回复正文。'
  );
  print('旧日志不会移动。启用后请重新打开看板。关闭关联不会删除历史记录。');
  if (env.AGENT_TRIO_MONITOR !== undefined || env.AGENT_TRIO_DASHBOARD_DIR?.trim()) {
    print('当前终端存在手动环境变量，可能覆盖此设置。');
  }
  const answer = await ask('输入 YES ' + (info.enabled ? '关闭' : '启用') + '桌面宿主关联，其他输入退出  ');
  if (answer.trim() !== 'YES') return info;
  const result = setDesktop(!info.enabled, home);
  print(result.enabled ? '已启用。请使用本版脚本发起新派单。' : '已关闭。原日志保留在固定目录。');
  return result;
}
