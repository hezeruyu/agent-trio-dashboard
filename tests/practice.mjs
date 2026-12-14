import { createHealth,createCatalog } from '../tools/health.mjs';
// Local browser exercise. Uses only the paired Skill, synthetic replies and a fresh user directory.
import { readdirSync,renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createQueue } from '../tools/queue.mjs';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { createLiveStore } from '../tools/live-store.mjs';
import { buildServer } from '../tools/live-server.mjs';
import { mockHome } from './mock-home.mjs';

const entry = resolve(import.meta.dirname, '../../agent-trio/scripts/trio.mjs');
const {dir,home,env,dispose}=mockHome(entry);
const checking=process.env.TRIO_PRACTICE_TEST==='1';
const store=createLiveStore({dir,historyLimit:checking?2:60,allowCancel:true,dbPath:join(home,'empty.db')});
const control={key:randomUUID(),practice:true,health:createHealth({env}),catalog:createCatalog({env}),queue:createQueue({dir,root:home,env:{...env,HOLD_MS:checking?'2500':'6000'}})};
const server=buildServer(store,true,control);
process.on('exit',dispose);
server.listen(0,'127.0.0.1');
await once(server,'listening');
console.log('http://127.0.0.1:'+server.address().port+'/#dispatch='+control.key);
console.log('本地模拟。可取消任务 A，观察任务 B 独立完成。按 Ctrl+C 结束演练。');
function launch(title, delay, wrapped) {
  const args=wrapped?[resolve(import.meta.dirname,'../tools/dispatch.mjs')]:[entry,'exec','--json'];
  args.push('--from',wrapped?'codex':'zcode','--target','gemini','--title',title,'--prompt-stdin','--timeout','150');
  const child=spawn(process.execPath,args,{cwd:home,env:{...env,HOLD_MS:String(delay)},stdio:['pipe','ignore','inherit']});
  child.stdin.end('offline');
  child.once('close', code => console.log(title, 'exit', code));
  return child;
}
launch('模拟 A · 取消演练',120000,true);
launch('模拟 B · 并发回报',checking?100000:45000,false);
let stopping=false;
function shutdown(){
  if(stopping) return;
  stopping=true;
  if(process.connected) process.disconnect();
  control.queue.close();
  server.close();
  store.close();
  const stopPending = () => {
    try {
      for (const name of readdirSync(dir)) if (name.endsWith('.ready')) {
        renameSync(join(dir,name), join(dir,name.slice(0,-6)+'.cancel'));
      }
    } catch { /* a mock task may already have completed */ }
  };
  stopPending();
  setInterval(stopPending,200).unref();
}
if (checking && process.send) {
  process.on('message',message=>{if(message==='stop')shutdown();});
  process.on('disconnect',shutdown);
}
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);
