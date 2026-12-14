// Preloaded only in the test child. No installed CLI or real account is used.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

const spawn = cp.spawn;
cp.spawn = (file, args, options) => {
  if (file === process.execPath) return spawn(file, args, options);
  const tool = basename(file).replace(/\.exe$/, '');
  if (!['codex', 'agy'].includes(tool)) throw Error('Unexpected test executable');
  return spawn(process.execPath, [process.env.FAKE_CLI, tool, ...args], options);
};
syncBuiltinESMExports();
