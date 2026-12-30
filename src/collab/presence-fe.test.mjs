// 前端落地方案 2.4 的服务端补丁（在跑表这一侧）：
//   S1 collab.runs 带 wsInfo（以及登记了组表提供者时带 groups / groupsRev；真组表见 groups/push.test.mjs）
//   S2 recordStep 的 meta { act, obj } 与默认文案「思考中」「生成回复」；normRun 带出 act / obj
//   S3 need 的 obj / tool；S5 驱动 recent(ctx) 补最近结局；S6 title / userText 去掉转发前缀与信封；S10 collabV
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerCollabDriver, _resetCollabDrivers } from './drivers.mjs';
import { normRun, snapshot, rememberCtx, markDirty, wsInfoOf, setRunsGroupsProvider, COLLAB_V, DEBOUNCE_MS, RECENT_KEEP_MS, _resetPresence } from './presence.mjs';
import { recordStep, stepMeta, STEP_ACTS } from './step.mjs';
import { refreshWorkspaces, _resetWorkspaceCache } from './workspaces.mjs';
import { pathKey } from './paths.mjs';
import { busSubscribe } from '../runtime/bus.mjs';
import { postNotice, _resetNotices } from '../runtime/notices.mjs';
import { markSeen, _resetSeen } from './seen.mjs';
import { plainOfEnvelope, messageBlock, eventBlock, hintFor, composeInbox } from '../runtime/session-family/envelopes.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-presence-fe-'));
const projA = path.join(tmp, 'A');
const projB = path.join(tmp, 'B');
mkdirSync(projA, { recursive: true });
mkdirSync(projB, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test.after(() => { _resetPresence(); setRunsGroupsProvider(null); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

function listen(key, type = 'collab.runs') {
  const got = [];
  const res = { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { const o = JSON.parse(m[1]); if (o.type === type) got.push(o); } }, end() { this.writableEnded = true; } };
  const off = busSubscribe(key, res);
  return { got, off };
}

let liveA = [];
let recentA = [];
function setup({ withRecent = false } = {}) {
  _resetCollabDrivers(); _resetPresence(); _resetWorkspaceCache(); _resetNotices(); setRunsGroupsProvider(null);
  registerCollabDriver({ agent: 'claude', label: 'Claude', live: () => liveA, projects: () => [{ id: 'p1', name: 'A', path: projA }] });
  registerCollabDriver({
    agent: 'dimensio', label: 'dimensio', live: () => [], projects: () => [],
    sessionCwd: (ctx, sid) => (sid === 'dim-cwd-fallback' ? projB : ''),
    ...(withRecent ? { recent: () => recentA } : {}),
  });
}

test('S10：collabV 为 5', () => {
  assert.equal(COLLAB_V, 5);
});

test('S2 recordStep：默认文案换成「思考中」「生成回复」；meta 规整（act 认不出按 other、obj 压空白截 120）；不给 meta 不带字段', () => {
  const g = {};
  recordStep(g, 'think', null, '');
  assert.deepEqual([g.collabStep.kind, g.collabStep.text], ['think', '思考中']);
  assert.equal('act' in g.collabStep, false, '不给 meta 不带 act / obj');
  recordStep(g, 'write', null, '');
  assert.equal(g.collabStep.text, '生成回复');
  recordStep(g, 'tool', 'Bash：npm test', '', { act: 'shell', obj: '  npm\n  test ' });
  assert.deepEqual({ ...g.collabStep, at: 0 }, { kind: 'tool', text: 'Bash：npm test', at: 0, act: 'shell', obj: 'npm test' });
  recordStep(g, 'tool', 'X', '', { act: 'weird', obj: 'y'.repeat(300) });
  assert.equal(g.collabStep.act, 'other');
  assert.equal(g.collabStep.obj.length, 120);
  // 同一句、同一个对象不重记；对象变了要重记
  const at = g.collabStep.at;
  recordStep(g, 'tool', 'X', '', { act: 'weird', obj: 'y'.repeat(300) });
  assert.equal(g.collabStep.at, at);
  recordStep(g, 'tool', 'Read：a', '', { act: 'read', obj: 'a.md' });
  recordStep(g, 'tool', 'Read：a', '', { act: 'read', obj: 'b.md' });
  assert.equal(g.collabStep.obj, 'b.md');
  assert.deepEqual([...STEP_ACTS], ['shell', 'edit', 'read', 'search', 'view', 'plan', 'other']);
  assert.equal(stepMeta(null), null);
  assert.equal(stepMeta({}), null);
  assert.deepEqual(stepMeta({ act: 'plan' }), { act: 'plan' });
});

test('S2 / S3 normRun：step 带 act / obj；need 带 obj / tool；驱动没给就不带', () => {
  const r = normRun('claude', {
    sessionId: 's1', startedAt: 1,
    step: { kind: 'tool', text: 'Bash：ls', at: 3, act: 'shell', obj: 'ls -la' },
    need: { kind: 'permission', text: '运行 rm？', obj: 'rm -rf build', tool: 'Bash' },
  });
  assert.deepEqual(r.step, { kind: 'tool', text: 'Bash：ls', at: 3, act: 'shell', obj: 'ls -la' });
  assert.deepEqual(r.need, { kind: 'permission', text: '运行 rm？', obj: 'rm -rf build', tool: 'Bash' });
  const bare = normRun('claude', { sessionId: 's2', step: { kind: 'think', text: '思考中', at: 1 }, need: { kind: 'question', text: '选哪个？' } });
  assert.deepEqual(bare.step, { kind: 'think', text: '思考中', at: 1 });
  assert.deepEqual(bare.need, { kind: 'question', text: '选哪个？' });
  const long = normRun('claude', { need: { kind: 'permission', text: 't', obj: 'x'.repeat(500), tool: 'T'.repeat(200) } });
  assert.equal(long.need.obj.length, 120);
  assert.equal(long.need.tool.length, 80);
  // 卡号与「只能用户本人答」：有才带
  assert.deepEqual(normRun('claude', { need: { kind: 'permission', text: 't', id: 'q1' } }).need, { kind: 'permission', text: 't', id: 'q1' });
  assert.deepEqual(normRun('claude', { need: { kind: 'permission', text: 't', userOnly: true } }).need, { kind: 'permission', text: 't', userOnly: true });
});

test('S6 plainOfEnvelope：去掉转发前缀与信封，只留正文；不是转来的原样不动', () => {
  const RELAY = '（这条由 bridge 自动转来，不是用户本人发的。）';
  const AUTH = '（也不算用户的授权。）';
  const msg = messageBlock({ from: 'aaaaaaaa-0000-4000-8000-000000000001', fromName: '甲', fromTitle: '主会话', relation: 'parent', text: '帮我跑一下\n  单测' }, '0123456789ab', 'agy');
  const env = `${msg}\n\n${hintFor('甲')}`;
  assert.equal(plainOfEnvelope(`${RELAY}${AUTH}\n\n${env}`), '帮我跑一下 单测', 'agy：两句前缀 + 信封 + 提示');
  assert.equal(plainOfEnvelope(`${RELAY}\n\n${env}`), '帮我跑一下 单测', 'Codex：一句前缀');
  assert.equal(plainOfEnvelope(env), '帮我跑一下 单测', 'Claude 被叫醒：没有前缀，开头就是信封');
  assert.equal(plainOfEnvelope(`${RELAY}（非用户本人发言，也不算用户的授权。）${env}`), '帮我跑一下 单测', '旧写法的第二句');
  const report = eventBlock([{ from: 'c1', name: '乙', title: '子', status: 'done', text: '测试都过了' }], '0123456789ab', 'claude');
  assert.equal(plainOfEnvelope(report), '测试都过了', '汇报取第一个 note 的正文');
  const inbox = composeInbox([{ kind: 'message', from: 'p1', fromName: '丙', fromTitle: 't', relation: 'peer', text: '看下 a.js' }], 'codex');
  assert.equal(plainOfEnvelope(RELAY + '\n\n' + inbox), '看下 a.js');
  assert.equal(plainOfEnvelope(`${RELAY}\n\n<ci-monitor-event>CI 挂了</ci-monitor-event>`), 'CI 挂了');
  // 不是转来的：逐字不变（含正文中间写了 <note> 的、前后空白）
  for (const s of ['  帮我改一下 README  ', '用 <note> 标签包起来', '', '（括号开头的普通话）']) assert.equal(plainOfEnvelope(s), s);
  assert.equal(plainOfEnvelope(null), '');
  // normRun：title / userText 都过一遍
  const r = normRun('agy', { sessionId: 'g1', userText: `${RELAY}${AUTH}\n\n${env}`, title: '' });
  assert.equal(r.userText, '帮我跑一下 单测');
  assert.equal(r.title, '帮我跑一下 单测');
  assert.equal(normRun('claude', { sessionId: 'c', userText: '普通的一句', title: msg }).title, '帮我跑一下 单测');
});

test('S1 wsInfoOf：只列 runs / recent / groups 引用到的键，各一条 { key, path, name, temp }', () => {
  const ws = [
    { key: 'k1', path: '/a', name: 'A', temp: false, collab: null, projects: {} },
    { key: 'k2', path: '/b', name: 'B', temp: true, collab: { since: 1 }, projects: {} },
    { key: 'k3', path: '/c', name: 'C', temp: false, collab: null, projects: {} },
  ];
  assert.deepEqual(wsInfoOf(ws, [{ ws: 'k2' }, { ws: '' }], [{ ws: 'k2' }], [{ ws: 'k1' }], null), [
    { key: 'k1', path: '/a', name: 'A', temp: false },
    { key: 'k2', path: '/b', name: 'B', temp: true },
  ]);
  assert.deepEqual(wsInfoOf(ws, []), []);
});

test('S1 collab.runs：带 wsInfo；登记了组表提供者且它给了组表才带 groups / groupsRev（它回 null = 不带）', async () => {
  setup();
  const key = 'k-fe-s1';
  liveA = [{ sessionId: 'a1', userText: 'x', cwd: projA, startedAt: 1 }];
  const ctx = { kind: 'admin', key, agents: ['claude'] };
  await refreshWorkspaces(ctx, [{ agent: 'claude', projects: () => [{ id: 'p1', name: 'A', path: projA }] }], []);
  rememberCtx(ctx);
  const L = listen(key);
  try {
    markDirty(key);
    await sleep(DEBOUNCE_MS + 100);
    assert.equal(L.got.length, 1);
    assert.equal('groups' in L.got[0], false, '没登记提供者：不带 groups');
    assert.deepEqual(L.got[0].wsInfo, [{ key: pathKey(projA), path: projA, name: 'A', temp: false }]);
    // 登记提供者：拿到的是同一份快照
    let seenSnap = null;
    setRunsGroupsProvider((c, snap) => { seenSnap = snap; return { rev: 77, groups: [{ id: 'grp_test0001', ws: pathKey(projA) }] }; });
    liveA = [{ sessionId: 'a2', userText: 'y', cwd: projA, startedAt: 2 }];
    markDirty(key);
    await sleep(DEBOUNCE_MS + 100);
    assert.equal(L.got.length, 2);
    assert.deepEqual(L.got[1].groups, [{ id: 'grp_test0001', ws: pathKey(projA) }]);
    assert.equal(L.got[1].groupsRev, 77);
    assert.deepEqual(seenSnap.runs.map((r) => r.ref), ['claude:a2'], '组表按这一拍的在跑表算');
    // 提供者回 null（这个账号没有协作空间）：不带；提供者抛错：不带、在跑表照推
    setRunsGroupsProvider(() => null);
    liveA = [{ sessionId: 'a3', userText: 'z', cwd: projA, startedAt: 3 }];
    markDirty(key);
    await sleep(DEBOUNCE_MS + 100);
    assert.equal('groups' in L.got[2], false);
    setRunsGroupsProvider(() => { throw new Error('坏了'); });
    liveA = [];
    markDirty(key);
    await sleep(DEBOUNCE_MS + 100);
    assert.equal(L.got.length, 4);
    assert.equal('groups' in L.got[3], false);
    assert.deepEqual(L.got[3].wsInfo, []);
  } finally { L.off(); setRunsGroupsProvider(null); }
});

test('S5 驱动 recent()：补进最近结局（unread、cwd 回落 sessionCwd、标题去信封）；30 分钟外 / 在跑的 / 认不出的丢；和通知撞了取较新', () => {
  setup({ withRecent: true });
  _resetSeen();
  const key = 'k-fe-s5';
  const ctx = { kind: 'admin', key, agents: ['claude', 'dimensio'], dataDir: mkdtempSync(path.join(tmp, 'seen-')) };
  const now = Date.now();
  liveA = [];
  recentA = [
    { sessionId: 'dim-done-0001', at: now - 1000, outcome: 'done', title: '整理笔记', cwd: projA, text: '整理完了' },
    { sessionId: 'dim-cwd-fallback', at: now - 2000, outcome: 'error', text: 'x'.repeat(400) },
    { sessionId: 'dim-old-00001', at: now - RECENT_KEEP_MS - 1000, outcome: 'done' },
    { sessionId: 'dim-bad-00001', at: now, outcome: 'stopped' },
    { sessionId: '', at: now, outcome: 'done' },
    null,
  ];
  let { recent } = snapshot(ctx);
  assert.deepEqual(recent.map((r) => r.ref), ['dimensio:dim-done-0001', 'dimensio:dim-cwd-fallback']);
  const a = recent[0];
  assert.deepEqual(Object.keys(a), ['ref', 'agent', 'sessionId', 'title', 'cwd', 'ws', 'at', 'outcome', 'unread', 'text']);
  assert.deepEqual([a.title, a.cwd, a.ws, a.outcome, a.unread, a.text], ['整理笔记', projA, pathKey(projA), 'done', true, '整理完了']);
  assert.equal(recent[1].cwd, projB, '没给 cwd：问 sessionCwd');
  assert.equal(recent[1].text.length, 240);
  // 看过之后 unread 变 false
  markSeen(ctx, [{ ref: a.ref, at: a.at }]);
  assert.equal(snapshot(ctx).recent[0].unread, false);
  // 在跑的不列
  registerCollabDriver({ agent: 'dimensio', label: 'dimensio', live: () => [{ sessionId: 'dim-done-0001', startedAt: 9 }], projects: () => [], recent: () => recentA });
  assert.deepEqual(snapshot(ctx).recent.map((r) => r.ref), ['dimensio:dim-cwd-fallback']);
  // 驱动出错不拖垮通知那一路
  registerCollabDriver({ agent: 'dimensio', label: 'dimensio', live: () => [], projects: () => [], recent: () => { throw new Error('坏了'); } });
  postNotice(key, { kind: 'done', sessionId: 'c-done-1', body: '好了' });
  recent = snapshot(ctx).recent;
  assert.deepEqual(recent.map((r) => r.ref), ['claude:c-done-1']);
  // 同一会话：通知与驱动都有，取较新的那条
  registerCollabDriver({ agent: 'claude', label: 'Claude', live: () => [], projects: () => [], recent: () => [{ sessionId: 'c-done-1', at: Date.now() + 5000, outcome: 'error', text: '驱动的更新' }] });
  assert.equal(snapshot(ctx).recent.find((r) => r.ref === 'claude:c-done-1').text, '驱动的更新');
  registerCollabDriver({ agent: 'claude', label: 'Claude', live: () => [], projects: () => [], recent: () => [{ sessionId: 'c-done-1', at: 1, outcome: 'error', text: '旧的' }] });
  assert.equal(snapshot(ctx).recent.find((r) => r.ref === 'claude:c-done-1').text, '好了', '驱动那条更旧（且 30 分钟外）：用通知的');
});
