import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dashboardDirectory } from './profile.mjs';
import { skillEntry } from './health.mjs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { redact, resultMetrics, clipReply } from './redact.mjs';

const agents = ['codex', 'gemini', 'zcode'];
const supportedOptions = ['cwd', 'provider', 'model', 'reasoning', 'permission-mode', 'disallowed-tools', 'timeout', 'idle-timeout', 'service-tier'];
const usage = `node tools/dispatch.mjs --title "任务标题" --prompt-file task.txt [--cwd 路径]
node tools/dispatch.mjs --title "任务标题" --prompt-stdin

--from codex|zcode|gemini --target codex|zcode|gemini  默认 codex → zcode
--session-id ID  恢复会话。Codex 使用 full-access，ZCode 新任务默认 yolo。
--metadata-only  只保存派单元数据，终端仍会打印回复。
可选参数沿用 agent-trio：${supportedOptions.map((key) => `--${key}`).join(' ')}`;

const exitMessages = {
  1: '目标执行失败，或未返回可用回复。',
  2: '目标会话正在被占用。',
  3: '目标后端暂时不可用。',
  4: 'agent-trio 阻止了这次递归或环路调用。',
  5: '派单参数有误。',
  6: '已取消本地派单。',
};

function optionsForDispatch() {
  const stringOptions = ['title', 'prompt-file', 'from', 'target', 'session-id', ...supportedOptions];
  const { values } = parseArgs({ options: {
    ...Object.fromEntries(stringOptions.map((key) => [key, { type: 'string' }])),
    'prompt-stdin': { type: 'boolean' },
    'metadata-only': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return values;
  if (!values.title?.trim() || values.title.trim().length > 120) {
    throw new Error('请提供 1 到 120 字的任务标题。');
  }
  if (Boolean(values['prompt-file']?.trim()) === Boolean(values['prompt-stdin'])) {
    throw new Error('请指定 --prompt-file 或 --prompt-stdin 其中之一。');
  }
  values.from ??= process.env.AGENT_TRIO_CHAIN?.split('->').at(-1) || 'codex';
  values.target ??= 'zcode';
  if (!agents.includes(values.from) || !agents.includes(values.target) || values.from === values.target) {
    throw new Error('请选择两个不同的有效 Agent。');
  }
  for (const key of ['session-id', 'cwd']) {
    if (values[key] !== undefined && !values[key].trim()) throw new Error('--' + key + ' 不能为空。');
  }
  return values;
}

export async function dispatch(options, queued) {
  const id = queued?.id ?? randomUUID();
  const env = queued?.env ?? process.env;
  const directory = resolve(queued?.dir ?? dashboardDirectory(fileURLToPath(new URL('../work/live', import.meta.url)),env));
  const metadataOnly = env.AGENT_TRIO_METADATA_ONLY==='1' || options['metadata-only']===true;
  const journal = join(directory, `${id}.jsonl`);
  const record = (kind, fields) => appendFileSync(journal, `${JSON.stringify({
    version: 1, id, at: new Date().toISOString(), kind, ...fields,
  })}\n`, { encoding: 'utf8', mode: 0o600 });

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const command = options['session-id'] ? 'resume' : 'exec';
  if (!queued) record('dispatch', {
    command, metadataOnly, timeoutSeconds:Number(options.timeout ?? 0),
    idleTimeoutSeconds:Number(options['idle-timeout'] ?? 0), parentId: process.env.AGENT_TRIO_PARENT_ID ?? null,
    from: options.from, to: options.target, title: redact(options.title.trim()), requestedModel: options.model ? redact(options.model) : null,
    launcherPid: process.pid, launcherStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
  });
  console.error(`看板任务 ${id}`);

  const trio = skillEntry(env);
  const args = [trio, command, '--from', options.from, '--target', options.target, '--json'];
  if (options.timeout === undefined) args.push('--timeout', '0');
  if (command === 'resume') args.push('--session-id', options['session-id']);
  if (options.cwd || command === 'exec') args.push('--cwd', resolve(options.cwd ?? '.'));
  for (const key of supportedOptions.filter((key) => key !== 'cwd')) {
    if (options[key] !== undefined) args.push(`--${key}`, options[key]);
  }
  if (options['prompt-stdin']) args.push('--prompt-stdin');
  else args.push('--prompt-file', resolve(options['prompt-file']));

  const child = spawn(process.execPath, args, {
    stdio: [queued ? 'pipe' : options['prompt-stdin'] ? 'inherit' : 'ignore', 'pipe', 'ignore'],
    windowsHide: true,
    env: {
      ...env, AGENT_TRIO_MONITOR: '1', AGENT_TRIO_DASHBOARD_DIR: directory,
      AGENT_TRIO_JOURNAL_OWNER: process.pid + ':' + id,
    },
  });
  if (queued) {
    child.stdin.on('error', () => {});
    child.stdin.end(queued.prompt, 'utf8');
  }
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  let launchFailed = false;
  child.on('error', () => { launchFailed = true; });
  const exited = new Promise((resolveExit) => { child.once('close', resolveExit); });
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
  const saved = metadataOnly ? '' : clipReply(response);
  const error = ok ? '' : launchFailed ? '无法启动 agent-trio。' : (exitMessages[exitCode] ?? exitMessages[1]);
  try {
    record('result', {
      ok, exitCode, response:saved, truncated:!metadataOnly && saved.length!==response.length, error, cancelled: exitCode === 6 && reply?.cancelled === true, ...resultMetrics(reply ?? {}),
      sessionId: typeof reply?.sessionId === 'string' ? redact(reply.sessionId).slice(0,200) : null,
      modelId: typeof reply?.modelId === 'string' ? redact(reply.modelId).slice(0,200) : null,
    });
  } catch { recordFailed = true; }

  if (!queued) {
    if (ok) console.log(response);
    else console.error(error);
  }
  if (recordFailed) console.error('看板任务日志写入失败。');
  return ok && !recordFailed ? 0 : (exitCode || 1);
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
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
}
