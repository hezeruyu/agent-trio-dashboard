const send = value => console.log(JSON.stringify(value));
const args = process.argv.slice(2);
const session = 'c0de1234-5555-6666-7777-888888888888';
const answer = process.env.LONG_REPLY ? 'x'.repeat(499999)+'🚀done' : 'MOCK-ANSWER';
if(process.env.TRIO_TEST_HEARTBEAT && args[0]==='agy'){
  // Test-only descendant. It exits independently if the exercise is abandoned.
  const child=require('node:child_process').spawn(process.execPath,['-e',`
    const fs=require('node:fs');
    const start=Date.now();
    const timer=setInterval(()=>{
      const file=process.env.TRIO_TEST_HEARTBEAT;
      if (Date.now()-start>15000 || !fs.existsSync(file)) return clearInterval(timer);
      fs.appendFileSync(file,'.');
    },100);
  `],{windowsHide:true,stdio:'ignore'});
  child.unref();
}
function nested() {
  if (process.env.NEST !== 'yes') return;
  const { spawnSync } = require('node:child_process');
  const call = spawnSync(process.execPath, ['--import', process.env.MOCK_IMPORT, process.env.AGENT_TRIO_ENTRY,
    'exec','--target',process.env.NEST_TO || 'codex','--title','nested','--prompt','PRIVATE','--json'],
    {env: {...process.env, NEST:'no'}, encoding:'utf8'});
  const expected=Number(process.env.EXPECT_NEST_CODE ?? 0);
  if (call.status !== expected) process.exit(1);
  const child=JSON.parse(call.stdout);
  if (!expected && (child.depth!==2 || child.chain!==process.env.AGENT_TRIO_CHAIN+'->'+(process.env.NEST_TO || 'codex'))) process.exit(1);
  if (expected===4 && child.ok!==false) process.exit(1);
}
if (args[0]==='codex' && args[1]==='debug' && args[2]==='models' && args[3]==='--bundled') {
  send({models:[{slug:'offline-codex',display_name:'TEST MODEL'}]});
} else if (args[0]==='codex' && args[1]==='--version') console.log('codex-cli mock');
else if (args[0]==='codex' && args[1]==='login') console.log('simulated');
else if (args[0]==='agy' && args[1]==='--help') console.log('--input-format --output-format');
else if (args[0] === 'app-server') {
  const sessionId = 'sess_test';
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const { id,method } = JSON.parse(line);
    let result = {};
    if (method === 'session/create' || method === 'session/resume') result = {session:{id:sessionId}, messages:[]};
    if (method === 'session/send') {
      nested();
      send({method:'state.updated',params:{sessionId,reason:'prompt_completed'}});
    }
    if (method === 'session/read') result = {messages:[{info:{role:'assistant'}, parts:[{type:'text',text:answer}]}]};
    send({id,result});
  });
} else {
  process.stdin.resume();
  process.stdin.on('end', () => setTimeout(reply, Number(process.env.HOLD_MS || 0)));
  function reply() {
    if (args[0] === 'agy' && process.env.EXPECT_UNLIMITED && args[args.indexOf('--print-timeout')+1] !== '0s') process.exit(1);
    if (process.env.FAIL_TEST) {
      console.error(process.env.FAIL_TEST);
      process.exit(1);
    }
    if (process.env.EXPECT_SANDBOX) {
      const i=args.indexOf('--sandbox');
      if (i<0 || args[i+1]!==process.env.EXPECT_SANDBOX || args.includes('--dangerously-bypass-approvals-and-sandbox')) process.exit(1);
    }
    if (process.env.BUSY_STREAM) {
      console.log('not json');
      send(null);
      const data='tool details '.repeat(700);
      for(let i=0;i<1024;i++) send({type:'item.completed',item:{type:'tool',data}});
      send({type:'item.completed',item:{type:'agent_message',text:'old intermediate'}});
      send({event:'result',result:{status:'SUCCESS',response:'old intermediate'}});
    }
    if(process.env.TRIO_TEST_INHERITED_PIPE) {
      const child=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},5500)'],{
        cwd:require('node:path').dirname(process.execPath),stdio:['ignore','ignore',2],windowsHide:true,
        env:{...process.env,NODE_OPTIONS:''},
      });
      child.unref();
    }
    nested();
    if (args[0] === 'codex') {
      send({type:'thread.started',thread_id:session});
      send({type:'item.completed',item:{type:'agent_message',text:answer}});
      send({type:'turn.completed',usage:{input_tokens:25,output_tokens:3}});
    } else {
      send({event:'init',init:{model:'offline',permission_mode:'plan'}});
      send({event:'result',result:{conversation_id:session,status:'SUCCESS',response:answer,usage:{promptTokenCount:13,candidatesTokenCount:6}}});
    }
  }
}
