import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { view, configure, sync } from './sync.mjs';
import { _setRegistryFileForTest } from '../pool/accounts.mjs';
import { claimThread, ownsThread, threadAccount } from '../ownership.mjs';
import { loadConversation, setTitle, listConversations } from '../codex-history.mjs';
import { listProjects, deleteProject } from '../codex-projects.mjs';
import { deleteCodexThread } from '../threads/delete.mjs';
import { projectOf } from '../agents/codex/chat-entry.mjs';
import { addLink, familyLink } from '@bridge/core/runtime/session-family.mjs';

function fixture(t) {
  const home = mkdtempSync(path.join(os.tmpdir(),'cx-desktop-'));
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  _setRegistryFileForTest(path.join(home,'pool','accounts.json'));
  const ctx = { kind:'admin', key:'admin', cwd:home, codexHist:path.join(home,'history'), codexProjects:path.join(home,'projects.json') };
  const state = new DatabaseSync(path.join(home,'state_5.sqlite'));
  const hist = new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
  t.after(() => {
    state.close(); hist.close();
    if (old) process.env.CODEX_HOME = old; else delete process.env.CODEX_HOME;
    rmSync(home,{recursive:true,force:true});
  });
  state.exec('CREATE TABLE projects(id,name,position); CREATE TABLE project_roots(project_id,path,position); CREATE TABLE threads(id,cwd,originator,name,title,archived,is_pinned,model,created_at,updated_at,updated_at_ms,source,attached_thread_parent_id)');
  hist.exec('CREATE TABLE thread_items(thread_id,turn_id,rollout_ordinal,item_type,item_json,created_at_ms); CREATE TABLE thread_turns(thread_id,turn_id,status)');
  const dir = path.join(home,'sessions');
  mkdirSync(dir);
  function addProject(name) {
    const cwd = path.join(home,name);
    mkdirSync(cwd);
    state.prepare('INSERT INTO projects VALUES(?,?,0)').run(name,'Label '+name);
    state.prepare('INSERT INTO project_roots VALUES(?,?,0)').run(name,cwd);
    return cwd;
  }
  function append(id,n) {
    hist.prepare('INSERT INTO thread_turns VALUES(?,?,?)').run(id,String(n),'completed');
    for (const it of [{type:'userMessage',content:[{text:'question '+n}]},{type:'agentMessage',text:'answer '+n}]) {
      hist.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?)').run(id,String(n),n*2+Number(it.type==='agentMessage'),it.type,JSON.stringify(it),n*1000);
    }
    state.prepare('UPDATE threads SET updated_at_ms=? WHERE id=?').run(n*1000,id);
  }
  function add(cwd,origin='Codex Desktop',legacy=false) {
    const id = randomUUID();
    state.prepare("INSERT INTO threads VALUES(?,?,?,null,'Sample',0,1,null,1,1,1000,'vscode',null)").run(id,cwd,legacy?null:origin);
    const file = path.join(dir,'rollout-2026-12-01T00-00-00-'+id+'.jsonl.zst');
    writeFileSync(file,zstdCompressSync(JSON.stringify({type:'session_meta',payload:{id,originator:origin}})+'\n'));
    append(id,1);
    return {id,file};
  }
  return { ctx, addProject, add, append, state };
}

test('只接桌面主对话，按选择导入和去重，保留原目录、账号、时间、置顶和真实轮次',async t => {
  const {ctx,addProject,add}=fixture(t);
  const a=addProject('a'), b=addProject('b');
  const {id}=add(a,'Codex Desktop',true);
  add(a,'claude_bridge',true);
  add(a,'Other');
  const foreign=add(a).id;
  claimThread({key:'member'},foreign,'local');
  const other=add(b).id;
  const v=await view(ctx,true);
  assert.deepEqual(v.groups.flatMap(g=>g.threads.map(x=>x.id)).sort(),[id,other].sort());
  assert.equal((await sync(ctx,[id,foreign,'../bad'])).imported,1);
  assert.equal((await sync(ctx,[id])).imported,0);
  assert.ok(ownsThread(ctx,id));
  assert.equal(threadAccount(id),'local');
  assert.equal(projectOf(ctx,id).project.path,a);
  assert.equal(listProjects(ctx.codexProjects)[0].name,'Label a');
  assert.equal(loadConversation(id,ctx.codexHist).messages[1].text,'answer 1');
  assert.equal(listConversations(ctx.codexHist)[0].mtime,1000);
  assert.equal(listConversations(ctx.codexHist)[0].pinned,true);
  assert.equal(ownsThread(ctx,other),false);
});

test('自动同步保留初始未选项、手动标题、移除状态和原件，关闭后停止',async t => {
  const {ctx,addProject,add,append,state}=fixture(t);
  const a=addProject('a');
  const {id,file}=add(a);
  const skipped=add(a).id;
  await sync(ctx,[id]);
  setTitle(id,ctx.codexHist,'local label');
  await configure(ctx,true);
  append(id,2);
  const b=addProject('b');
  const fresh=add(b).id;
  const result=await sync(ctx);
  assert.equal(result.imported,1);
  assert.equal(result.updated,1);
  assert.equal(loadConversation(id,ctx.codexHist).messages.length,4);
  assert.equal(loadConversation(id,ctx.codexHist).title,'local label');
  assert.ok(!ownsThread(ctx,skipped) && ownsThread(ctx,fresh));
  assert.equal((await deleteCodexThread(ctx,id)).codexDeleted,false);
  assert.ok(existsSync(file));
  assert.ok(state.prepare('select id from threads where id=?').get(id));
  deleteProject(ctx.codexProjects,projectOf(ctx,fresh).project.id);
  await sync(ctx);
  assert.equal(listProjects(ctx.codexProjects).length,1);
  assert.ok(!ownsThread(ctx,id));
  await configure(ctx,false);
  const after=add(a).id;
  await sync(ctx);
  assert.ok(!ownsThread(ctx,after));
});

test('删除会话后移出会话树；没删成的留着', async t => {
  const {ctx,addProject,add}=fixture(t);
  ctx.dataDir=ctx.cwd;
  const {id}=add(addProject('a'));
  await sync(ctx,[id]);
  const parent=randomUUID(), other=randomUUID();
  addLink(ctx,id,{parent,title:'子',agent:'codex'});
  addLink(ctx,other,{parent,title:'不属于这个账号的',agent:'codex'});
  assert.equal((await deleteCodexThread(ctx,other)).ok,false);
  assert.ok(familyLink(ctx,other));
  assert.equal((await deleteCodexThread(ctx,id)).ok,true);
  assert.equal(familyLink(ctx,id),null);
  assert.ok(familyLink(ctx,other));
});

test('目录缺失保留可读历史，不允许自动绑定默认目录',async t => {
  const {ctx,add}=fixture(t);
  const {id}=add(path.join(ctx.cwd,'missing'));
  await sync(ctx,[id]);
  assert.equal(loadConversation(id,ctx.codexHist).messages.length,2);
  assert.ok(projectOf(ctx,id).error);
  assert.equal(listProjects(ctx.codexProjects).length,0);
});

test('桌面端无项目按原目录导入，同目录的普通项目和失效路径互不影响', async t => {
  const {ctx, addProject, add}=fixture(t);
  const cwd = addProject('normal');
  const normal = add(cwd).id;
  const chat = add(cwd).id;
  const missing = add(path.join(ctx.cwd,'gone')).id;
  writeFileSync(path.join(ctx.cwd,'.codex-global-state.json'), JSON.stringify({
    'projectless-thread-ids':[chat,missing,normal],
    'thread-project-assignments':{ [normal]:{ projectId:'p' } },
  }));
  const groups = (await view(ctx,true)).groups;
  assert.equal(groups.find(g => g.projectless).threads.length,2);
  const result = await sync(ctx,[normal,chat,missing]);
  assert.equal(result.imported,3);
  assert.equal(listProjects(ctx.codexProjects).length,1);
  assert.equal(projectOf(ctx,chat).project.path,cwd);
  assert.equal(projectOf(ctx,chat).project.id,'projectless');
  assert.equal(projectOf(ctx,missing).status,409);
  assert.notEqual(projectOf(ctx,normal).project.id,'projectless');
  assert.equal((await sync(ctx,[chat,missing])).updated,0);
});
