// Only the reviewed public Skill release is eligible for unattended execution.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstatSync, mkdtempSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const revision = '55c6a1d471fa6af405f47263054234584c09b105';
const expected = '0d9cd99f7edfd9d4b19ebd1de247728c71939d325d711e28d4a82b9f214eab80';
const repo = 'hezeruyu/agent-trio';
const files = ['SKILL.md','tools/setup.mjs',...['backends','metrics','monitor','profile','run-zcode','trio']
  .map(name=>'scripts/'+name+'.mjs')];
const stat = path => lstatSync(path,{throwIfNoEntry:false});

export function fingerprint(dir) {
  if (![dir,join(dir,'scripts'),join(dir,'tools')].every(p=>stat(p)?.isDirectory())) return null;
  const hash=createHash('sha256');
  for(const file of files) {
    const path=join(dir,file);
    if(!stat(path)?.isFile()) return null;
    // Windows Git checkouts and the corresponding GitHub ZIP may use different EOLs.
    hash.update(file+'\0'+readFileSync(path,'utf8').replaceAll('\r\n','\n')+'\0');
  }
  return hash.digest('hex');
}

function download(temp) {
  const exec=(bin,args)=>execFileSync(bin,args,{cwd:temp,windowsHide:true,stdio:'ignore',
    env:{...process.env,GIT_TERMINAL_PROMPT:'0'},timeout:90000});
  const cloned=join(temp,'repo');
  try {
    exec('git.exe',['clone','--quiet','--no-checkout','https://github.com/'+repo+'.git',cloned]);
    exec('git.exe',['-C',cloned,'checkout','--quiet','-B','main',revision]);
    return cloned;
  } catch {
    console.log('未能克隆公开仓库，改用固定版本的 GitHub ZIP。');
  }
  const system=join(process.env.SystemRoot,'System32');
  const zip=join(temp,'source.zip');
  try {
    exec(join(system,'curl.exe'),['-q','-fsS','--proto','=https','--max-time','60','-o',zip,
      'https://codeload.github.com/'+repo+'/zip/'+revision]);
    exec(join(system,'tar.exe'),['-xf',zip]);
    return join(temp,'agent-trio-'+revision);
  } catch {
    throw Error('下载 Skill 失败。请将 https://github.com/'+repo+'/archive/'+revision+
      '.zip 解压为同级 agent-trio 目录，再次双击 Setup-All.cmd。');
  }
}

export function ensureSkill(parent,fetch=download) {
  const target=join(parent,'agent-trio');
  for(const name of ['agent-trio','agent-trio-main','agent-trio-'+revision]) {
    const existing=join(parent,name);
    if(!stat(existing)) continue;
    if(fingerprint(existing)!==expected) throw Error('同级 '+name+' 与配套 Skill '+revision.slice(0,7)+
      ' 不一致。已保留原目录。请核对两个仓库版本，开发中的版本可分别安装。');
    return existing;
  }
  const temp=mkdtempSync(join(parent,'.trio-download-'));
  try {
    const dir=fetch(temp);
    if(fingerprint(dir)!==expected) throw Error('Skill 安装器或运行文件 SHA-256 不匹配，已停止。');
    if(stat(target)) throw Error('同级目录已变化，请重新运行。');
    renameSync(dir,target);
    return target;
  } finally {
    // Only the unique scratch directory created above, never a sibling checkout.
    rmSync(temp,{recursive:true,force:true,maxRetries:3});
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const hash=fingerprint(resolve(process.argv[2] || '../agent-trio'));
  if(!hash) throw Error('无法计算 Skill 指纹');
  console.log(hash);
}
