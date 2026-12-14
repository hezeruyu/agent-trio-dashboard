// Return only stable status codes. Doctor details may include local paths and model IDs.
import { redact } from './redact.mjs';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const allowed = {
  codex: ['ready', 'missing', 'check-login'],
  zcode: ['ready', 'missing', 'check-catalog'],
  gemini: ['cli-ready', 'agy-missing', 'check-cli-version'],
};
export function skillEntry(env) {
  return env.AGENT_TRIO_ENTRY || join(homedir(), '.codex', 'skills', 'agent-trio', 'scripts', 'trio.mjs');
}
function probe(env) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [skillEntry(env), 'doctor', '--json'],
      {
        windowsHide: true,
        timeout: 20000,
        maxBuffer: 128 * 1024,
        env,
        encoding: 'utf8',
      },
      (err, output) => {
        if (err && err.code !== 3) return reject(new Error('doctor unavailable'));
        try {
          resolve(JSON.parse(output).backends);
        } catch {
          reject(new Error('invalid response'));
        }
      }
    );
  });
}
export function createHealth({ env = process.env, check = probe } = {}) {
  let running;
  return () =>
    (running ??= Promise.resolve()
      .then(() => check(env))
      .then((rows) => {
        if (!rows || typeof rows !== 'object') throw Error('invalid response');
        const backends = {};
        for (const [name, codes] of Object.entries(allowed)) {
          const status = rows[name]?.status;
          backends[name] = codes.includes(status) ? status : 'probe-failed';
        }
        return { checkedAt: new Date().toISOString(), backends };
      })
      .finally(() => {
        running = undefined;
      }));
}

// Only query structured offline catalogs. agy currently emits a free-form
// table, so its model ID stays a manual field.
export function createCatalog({ env = process.env, read = loadModels } = {}) {
  const active = new Map();
  return async (target) => {
    if (target !== 'codex' && target !== 'zcode') throw Error('unsupported catalog');
    if (!active.has(target)) {
      const request = Promise.resolve()
        .then(() => read(env, target))
        .then((rows) => {
          if (!Array.isArray(rows)) throw Error('invalid catalog');
          const models = new Set();
          for (const row of rows) {
            if (typeof row?.modelId !== 'string') continue;
            if (
              target === 'zcode' &&
              (row.enabled !== true ||
                typeof row.providerId !== 'string' ||
                !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(row.providerId))
            )
              continue;
            const model = target === 'zcode' ? row.providerId + '/' + row.modelId : row.modelId;
            if (/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model) && redact(model) === model)
              models.add(model);
          }
          return { target, models: [...models].slice(0, 500), truncated: models.size > 500 };
        })
        .finally(() => active.delete(target));
      active.set(target, request);
    }
    return active.get(target);
  };
}
function loadModels(env, target) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [skillEntry(env), 'list-models', '--target', target, '--json'],
      {
        env,
        windowsHide: true,
        timeout: 20000,
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024,
      },
      (err, output) => {
        if (err) return reject(Error('catalog unavailable'));
        try {
          resolve(JSON.parse(output).models);
        } catch {
          reject(Error('invalid catalog'));
        }
      }
    );
  });
}
