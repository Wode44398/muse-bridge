import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createProject } from '../codex-projects.mjs';
import { readRollout } from './rollout.mjs';
import { collectRows, joinTurns } from './query.mjs';
import { projectGit } from './git.mjs';
import { turnRecord } from './record.mjs';

function temp(ctx) {
  const root = mkdtempSync(path.join(os.tmpdir(),'cx-journal-test-'));
  ctx.after(() => rmSync(root,{recursive:true,force:true}));
  return root;
}

test('只投影界面可见记录，附件前缀以答复二次核对，按轮检索与展示差异', async tc => {
  const f = path.join(temp(tc),'events.jsonl');
  const evt = item => ({type:'event_msg',payload:{type:'item_completed',turn_id:'ok',item}});
  const log = [{type:'turn_context',payload:{turn_id:'ok',model:'model1'}},
    evt({type:'UserMessage',content:[{text:'附件：图片 测试'}]}),
    evt({type:'Reasoning',text:'private'}),
    evt({type:'CommandExecution',id:'cmd',command:['node','--test','math.js'],exit_code:1,aggregated_output:'assert failed'}),
    evt({type:'FileChange',id:'edit',status:'completed',changes:{'math.js':{type:'update',unified_diff:'-1\n+2'}}}),
    evt({type:'AgentMessage',content:[{text:'已处理'}]}),
    {type:'response_item',payload:{type:'message',role:'developer',content:'private'}}];
  writeFileSync(f, log.map(x => JSON.stringify(x)).join('\n')+'\n');
  const events = await readRollout(f,'sid');
  const messages = [{role:'user',text:'测试'}, {role:'assistant',text:'已处理',attachments:[{path:'/result.png',name:'result.png'}]}];
  const pairs = joinTurns(messages, events);
  const find = filter => {
    const result = { rows:[],models:new Set() };
    collectRows({ id:'sid',mtime:1 },pairs,filter,result);
    return result.rows;
  };
  assert.equal(find({q:'private'}).length,0);
  assert.equal(find({q:'assert',kind:'tool'})[0].id,'cmd');
  assert.equal(find({q:'result',kind:'file'})[0].turnId,'ok');
  assert.equal(find({q:'math',model:'other'}).length,0);
  assert.equal(find({q:'math',since:2}).length,0);
  const row = find({mode:'timeline',detail:0})[0];
  assert.equal(row.changes[0].diff,'-1\n+2');
  assert.equal(row.tests[0].exit,1);
  messages[1].record = {turnId:'other'};
  assert.equal(joinTurns(messages,events)[0].ev,undefined);
});

test('协作中途回报与整轮差异进入摘要，避免把大差异写入会话列表', () => {
  const rec = turnRecord({ turnId:'aaa',events:[{type:'relay',source:{kind:'report'},text:'<note>交付</note>'}] },{lastDiff:'a'.repeat(300000)},'model');
  assert.equal(rec.report.text,'交付');
  assert.equal(rec.diff,undefined);
  assert.ok(rec.incomplete);
});

test('按文件预览、过期保护、单独提交、历史恢复和撤销均只作用于项目内选定文件', async tc => {
  const root = temp(tc), repo = path.join(root,'repo'), dir = path.join(repo,'sub');
  mkdirSync(dir,{recursive:true});
  const ctx = {kind:'admin',key:'admin',codexProjects:path.join(root,'projects.json'),cwd:root};
  const git = (...args) => execFileSync('git',args,{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  const write = (file,text) => writeFileSync(path.join(dir,file),text+'\n');
  const file = 'a [1].txt';
  git('init','-q'); git('config','user.name','Test'); git('config','user.email','test@example.invalid');
  git('config','core.autocrlf','false');
  write(file,'before'); write('other','initial'); write('../outside','out'); git('add','.');git('commit','-qm','first');
  const first = git('rev-parse','HEAD');
  write(file,'preview'); write('other','staged'); git('add','sub/other'); write('../outside','changed');
  const project = createProject(ctx.codexProjects,ctx,{path:dir}).id;
  const call = (op, extra={}) => projectGit(ctx,{op,file,project,...extra});
  const overview = await call('overview');
  assert.equal(overview.files.length,2);
  assert.ok(overview.files.some(f => f.file === file));
  await assert.rejects(call('preview',{file:'../outside'}));
  await assert.rejects(call('preview',{project:'other'}));
  const preview = await call('preview');
  assert.match(preview.diff,/\+preview/);
  write(file,'concurrent');
  await assert.rejects(call('restore',{token:preview.token}),{status:409});
  const clean = await call('preview');
  await call('commit',{message:'selected',token:clean.token});
  assert.equal(git('diff','--cached','--name-only'),'sub/other');
  assert.equal(git('show','HEAD:sub/'+file),'concurrent');
  assert.ok((await call('files',{rev:first})).files.includes(file));
  const history = await call('preview',{rev:first});
  assert.ok(history.canRestore);
  await call('restore',{rev:first,token:history.token});
  assert.equal(readFileSync(path.join(dir,file),'utf8').trim(),'before');
  await call('restore',{token:(await call('preview')).token});
  assert.equal(readFileSync(path.join(dir,file),'utf8').trim(),'concurrent');
  git('config','core.autocrlf','true');
  writeFileSync(path.join(dir,file),'concurrent\r\n');
  assert.ok(!(await call('overview')).files.some(change => change.file === file));
  write('added.txt','added');
  const newInfo = await call('preview',{file:'added.txt'});
  await call('commit',{file:'added.txt',token:newInfo.token,message:'new file'});
  assert.equal(git('diff','--cached','--name-only'),'sub/other');
  assert.equal(git('show','HEAD:sub/added.txt'),'added');
});
