// 会话说完话、还挂着后台任务时，会话间的消息照样送得进、答复照样送得出；停下之后不再被积压的消息叫醒。
// 读循环的 controls / bg-hold / frames 用真的，只有 CLI（输入流）是假的。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const root = mkdtempSync(path.join(tmpdir(), 'hold-delivery-'));
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_MODULES_SKIP: 'all', BRIDGE_CLAUDE_IN_CHROME: '0', VAULT_PATH: root, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: root });
const F = await import('../../runtime/session-family.mjs');
const { push, wake, haltInbox } = await import('../../runtime/session-family/wake.mjs');
const { composeInbox } = await import('../../runtime/session-family/envelopes.mjs');
const { tryStartGen } = await import('../../runtime/gen.mjs');
const { newCall, callById, callsOf } = await import('../../collab/calls.mjs');
const { setSpace, _setPluginStoreFile } = await import('../../collab/spaces.mjs');
const { invalidateGroups } = await import('../../collab/groups.mjs');
const { _setTitleResolver } = await import('../../collab/claude-driver.mjs');
const { armGen } = await import('./controls.mjs');
const { deferResult, noteHoldStir } = await import('./bg-hold.mjs');
const { onFrame } = await import('./frames.mjs');
_setPluginStoreFile(path.join(root, 'no-plugins'));
_setTitleResolver(async () => '');
after(() => { F._resetFamily(); rmSync(root, { recursive: true, force: true }); });

const JOB = [{ task_id: 'job1', task_type: 'local_bash', description: '跑测试' }];
function world() {
  const key = randomUUID(), dir = path.join(root, key);
  mkdirSync(dir);
  const ctx = { key, kind: 'admin', dataDir: dir, cwd: dir, configDir: dir, claudeProjects: path.join(dir, 'projects.json'), agents: ['claude'] };
  setSpace(ctx, { path: dir, on: true });
  // 一个正在跑的 Claude 会话：gen + run，输入流记到 pushed
  const session = (family = null, tasks = JOB) => {
    const sid = randomUUID(), pushed = [];
    const gen = { sessionId: sid, startedAt: Date.now(), events: [], subscribers: new Set(), collabCwd: dir, done: false, family };
    const run = {
      gen, plan: { ctx, turnInput: { push: (t, b, uuid, prio, who) => { pushed.push({ text: t, uuid, prio, who }); return true; } } },
      abort: new AbortController(), send: (e) => gen.events.push(e), awaitingUser: new Set(), steerUuids: new Set(), steerItems: new Map(), peerSeen: new Set(),
      bgTasks: tasks, bgEver: new Set(), taskTypes: new Map(), stoppedByUser: new Set(), bgInfo: new Map(), cutShells: new Set(), heldBusy: false,
    };
    gen.collabProbe = () => ({ held: !!run.heldResult && !run.heldBusy, bgTasks: run.bgTasks, cutShells: run.cutShells });
    armGen(run, gen);
    assert.ok(tryStartGen(ctx.key, gen).ok);
    return {
      sid, gen, run, pushed,
      hold: (text = '先交一版') => assert.equal(deferResult(run, { session_id: sid, result: text }), true),
      stir: () => noteHoldStir(run, { type: 'system', subtype: 'init' }),
      read: (uuid) => onFrame(run, { type: 'command_lifecycle', command_uuid: uuid, state: 'started' }),
      end: (type = 'done', result = '全部做完') => { gen.done = true; gen.events.push(type === 'done' ? { type, result } : { type }); F.familyTurnEnded(ctx, gen); },
    };
  };
  const link = (child, parent) => {
    const c = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'claude', sid: child.sid }, brief: { title: '活', text: '干活' }, ws: dir, state: 'running' });
    F.addLink(ctx, child.sid, { parent, title: '组员', name: 'kid', kind: 'fresh', call: c.id });
    child.gen.family = { origin: { kind: 'spawn', from: [parent] }, calls: [c.id] };
    invalidateGroups(ctx);
    return c.id;
  };
  const say = (from, to, text) => F.sendFor(ctx, { agent: 'claude', sid: from, cwd: dir }, { to: 'claude:' + to, text });
  return { ctx, session, link, say, inbox: (sid) => F._inbox(ctx.key, sid) };
}

test('挂着后台任务时消息当场送进去：闲着的、已经接着干的都行；真人的消息仍交给接力', async () => {
  const { session, say } = world();
  const a = session(), b = session();
  b.hold();
  const r = await say(a.sid, b.sid, '第一条');
  assert.equal(r.how, 'inserted');
  assert.equal(r.idle, true);
  assert.match(b.pushed[0].text, /第一条/);
  assert.equal(b.pushed[0].who, 'synthetic');
  b.read(b.pushed[0].uuid);
  b.stir();
  const r2 = await say(a.sid, b.sid, '第二条');
  assert.equal(r2.how, 'inserted');
  assert.equal(r2.idle, undefined);
  assert.equal(b.pushed.length, 2);
  assert.equal(b.gen.steer({ message: '用户的话', attachments: [], origin: { kind: 'web' } }), null);
});

test('答完一段就结案、发回执；同一段答复几条只发一份；最后断网不会把答过的改成失败', async () => {
  const { ctx, session, say } = world();
  const a = session(), b = session();
  const ids = [];
  for (const t of ['一', '二', '三']) ids.push((await say(a.sid, b.sid, t)).callId);
  a.gen.familySent = null; b.gen.familySent = null;
  b.pushed.forEach((p) => b.read(p.uuid));
  b.hold('三条都处理了');
  assert.deepEqual(ids.map((id) => callById(ctx, id).state), ['done', 'done', 'done']);
  assert.equal(a.pushed.length, 1);
  assert.match(a.pushed[0].text, /receipt="1" covers="3"/);
  assert.equal(a.pushed[0].text.match(/三条都处理了/g).length, 1);
  b.gen.events.push({ type: 'error', message: '断网' });
  b.gen.done = true;
  F.familyTurnEnded(ctx, b.gen);
  assert.deepEqual(ids.map((id) => callById(ctx, id).state), ['done', 'done', 'done']);
  assert.equal(a.pushed.length, 1);
});

test('组员每一段的答复都交给组长；没读到的旧答复留着；收轮时没有新内容就不再贴一遍', async () => {
  const { session, link, inbox } = world();
  const lead = session(null, []), kid = session();
  link(kid, lead.sid);
  const long = '第一版可以合了。' + '细节'.repeat(150);
  kid.hold(long);
  assert.match(lead.pushed[0].text, /status="background"[\s\S]*第一版可以合了/);
  kid.stir();
  kid.hold('第二版可以合了。');
  assert.match(lead.pushed[1].text, /第二版可以合了/);
  kid.stir();
  kid.hold(long);
  kid.end('done', long);
  assert.equal(lead.pushed.length, 4);
  assert.match(lead.pushed[3].text, /status="done"[\s\S]*正文同上一份阶段答复/);
  assert.equal(inbox(lead.sid).length, 0);

  const w = world();
  const boss = w.session(null, []), k = w.session();
  w.link(k, boss.sid);
  boss.run.doneEmitted = true;   // 组长正在收尾，送不进去
  k.hold('旧的'); k.stir(); k.hold('新的');
  assert.equal(w.inbox(boss.sid).length, 2);
  k.stir(); k.hold('【进展】还在跑');
  assert.equal(w.inbox(boss.sid).at(-1).quiet, true);
  assert.equal((await wake(w.ctx, boss.sid)).ok, false);
});

test('停下：积压的扣住、插进去没读到的还回来，不再自己开轮；有新消息时一起送', async () => {
  const { ctx, session, say, inbox } = world();
  const a = session(), b = session();
  b.hold();
  const { callId } = await say(a.sid, b.sid, '还没来得及读');
  b.end('interrupted');
  assert.equal(inbox(b.sid).length, 1);
  assert.equal(inbox(b.sid)[0].halted, true);
  assert.equal(callById(ctx, callId).state, 'held');
  assert.equal((await wake(ctx, b.sid)).reason, 'halted');
  push(ctx, b.sid, { kind: 'message', from: a.sid, fromName: '', text: '继续吧', at: Date.now() });
  assert.notEqual((await wake(ctx, b.sid)).reason, 'halted');
  const text = composeInbox(inbox(b.sid));
  assert.match(text, /heldByStop="1"[^>]*>\n还没来得及读/);
  assert.match(text, /继续吧/);
});

test('正常读过的消息，停下时不会再送第二遍；空闲会话也能扣住积压', async () => {
  const { ctx, session, say, inbox } = world();
  const a = session(), b = session();
  b.hold();
  await say(a.sid, b.sid, '读过了');
  b.read(b.pushed[0].uuid);
  b.end('interrupted');
  assert.equal(inbox(b.sid).length, 0);
  push(ctx, b.sid, { kind: 'message', from: a.sid, text: '排着', at: Date.now() });
  assert.equal(haltInbox(ctx, b.sid), 1);
  assert.equal((await wake(ctx, b.sid)).reason, 'halted');
});

test('攒在一起的汇报：晚到的写时刻，同一个会话的旧汇报只留开头；阶段与最终分开放', () => {
  const from = randomUUID(), old = Date.now() - 3_600_000;
  const text = composeInbox([
    { kind: 'note', from, status: 'done', text: '旧版'.repeat(200), at: old },
    { kind: 'note', from, status: 'done', text: '新版'.repeat(200), at: old + 60_000 },
    { kind: 'note', from: randomUUID(), status: 'background', waitId: 'w1', group: 'grp_00000001', text: '阶段', at: Date.now() },
  ]);
  assert.match(text, /superseded="1" at="\d\d-\d\d \d\d:\d\d"/);
  assert.equal(text.match(/旧版/g).length, 100);
  assert.equal(text.match(/新版/g).length, 200);
  assert.equal(text.match(/<side-sessions-event>/g).length, 2);
  assert.doesNotMatch(text.split('</side-sessions-event>')[0], /status="background"/);
});
