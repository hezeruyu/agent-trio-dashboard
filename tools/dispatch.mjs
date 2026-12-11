import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { redact } from './redact.mjs';

const supportedOptions = ['cwd', 'provider', 'model', 'reasoning', 'permission-mode', 'disallowed-tools', 'timeout'];
const usage = `node tools/dispatch.mjs --title "任务标题" --prompt-file task.txt [--cwd 路径]
node tools/dispatch.mjs --title "任务标题" --prompt-stdin

可选参数沿用 agent-trio：${supportedOptions.map((key) => `--${key}`).join(' ')}`;

const exitMessages = {
  1: 'ZCode 执行失败，或未返回可用回复。',
  2: 'ZCode 会话正在被占用。',
  3: 'ZCode 后端暂时不可用。',
  4: 'agent-trio 阻止了这次递归或环路调用。',
  5: '派单参数有误。',
};

function optionsForDispatch() {
  const stringOptions = ['title', 'prompt-file', ...supportedOptions];
  const { values } = parseArgs({ options: {
    ...Object.fromEntries(stringOptions.map((key) => [key, { type: 'string' }])),
    'prompt-stdin': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return values;
  if (!values.title?.trim() || values.title.trim().length > 120) {
    throw new Error('请提供 1 到 120 字的任务标题。');
  }
  if (Boolean(values['prompt-file']?.trim()) === Boolean(values['prompt-stdin'])) {
    throw new Error('请指定 --prompt-file 或 --prompt-stdin 其中之一。');
  }
  return values;
}

async function dispatch(options) {
  const id = randomUUID();
  const directory = resolve(process.env.AGENT_TRIO_DASHBOARD_DIR?.trim() || fileURLToPath(new URL('../work/live', import.meta.url)));
  const journal = join(directory, `${id}.jsonl`);
  const record = (kind, fields) => appendFileSync(journal, `${JSON.stringify({
    version: 1, id, at: new Date().toISOString(), kind, ...fields,
  })}\n`, { encoding: 'utf8', mode: 0o600 });

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  record('dispatch', {
    from: 'codex', to: 'zcode', title: redact(options.title.trim()), requestedModel: options.model ?? null,
    launcherPid: process.pid, launcherStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
  });
  console.error(`看板任务 ${id}`);

  const trio = process.env.AGENT_TRIO_ENTRY || join(homedir(), '.codex', 'skills', 'agent-trio', 'scripts', 'trio.mjs');
  const args = [trio, 'exec', '--from', 'codex', '--target', 'zcode', '--json', '--cwd', resolve(options.cwd ?? '.')];
  for (const key of supportedOptions.filter((key) => key !== 'cwd')) {
    if (options[key] !== undefined) args.push(`--${key}`, options[key]);
  }
  if (options['prompt-stdin']) args.push('--prompt-stdin');
  else args.push('--prompt-file', resolve(options['prompt-file']));

  const child = spawn(process.execPath, args, {
    stdio: [options['prompt-stdin'] ? 'inherit' : 'ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  let launchFailed = false;
  child.on('error', () => { launchFailed = true; });
  const exited = new Promise((resolveExit) => child.once('close', resolveExit));
  let recordFailed = false;
  if (child.pid) {
    try { record('process', { pid: child.pid }); }
    catch { recordFailed = true; }
  }

  const childCode = await exited;
  let reply;
  try { reply = JSON.parse(stdout); } catch { /* The process exited without a Trio result. */ }
  const exitCode = Number.isInteger(childCode) ? childCode : null;
  const ok = exitCode === 0 && reply?.ok === true && typeof reply.response === 'string' && Boolean(reply.response.trim());
  const response = ok ? redact(reply.response) : '';
  const error = ok ? '' : launchFailed ? '无法启动 agent-trio。' : (exitMessages[exitCode] ?? exitMessages[1]);
  try {
    record('result', {
      ok, exitCode, response, error,
      sessionId: typeof reply?.sessionId === 'string' ? reply.sessionId : null,
      modelId: typeof reply?.modelId === 'string' ? reply.modelId : null,
    });
  } catch { recordFailed = true; }

  if (ok) console.log(response);
  else console.error(error);
  if (recordFailed) console.error('看板任务日志写入失败。');
  return ok && !recordFailed ? 0 : (exitCode || 1);
}

let options;
try { options = optionsForDispatch(); }
catch (error) {
  console.error(error.message);
  console.error(usage);
  process.exitCode = 5;
}

if (options?.help) console.log(usage);
else if (options) {
  try { process.exitCode = await dispatch(options); }
  catch {
    console.error('无法创建看板任务。请检查本地数据目录。');
    process.exitCode = 1;
  }
}
