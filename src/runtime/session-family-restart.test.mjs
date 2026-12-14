// 服务意外重启后自动续跑接上「这一轮是谁派的」（12-13，相机线那次）：
// 子会话干着父会话交代的活被重启打断，restart-resume 补发的「继续」原先不带 family，续跑那一轮收尾被当成
// 「用户在子会话里自己聊的一轮」——父会话只收到一条不唤醒的安静通报（卡上写「用户发起」），等用户下次发话才附上。
// 另一处：用户发话时附上的攒着的汇报，引言不再说「你开的子会话现在都停下了」。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'family-restart-root-'));
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');
const { initInflight, beginInflight, endInflight } = await import('./inflight.mjs');
const RR = await import('./restart-resume.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const kid = (i) => `aaaaaaaa-0000-4000-8000-${String(100 + i).padStart(12, '0')}`;
const CALL = 'call_0123abcd';

let dir, ctx, replays, keyN = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function liveClaude(sid) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family: null, steered: [] };
  g.steer = (m) => { g.steered.push(m.message); return true; };
  tryStartGen(ctx.key, g);
  return g;
}
const wakes = () => replays.filter((rq) => rq.body.sessionId === A).map((rq) => rq.body.message);

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  RR._resetForTest();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-restart-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'rs' + (++keyN), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, agents: ['claude'] };
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    const sid = rq.body.sessionId || rq.family?.newSessionId;
    tryStartGen(ctx.key, { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: true, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('turnFamilyOf：派活的会话 ∪ 在跑时插过话的，开轮的调用 ∪ 插进来的；用户的轮（没有 family）是 null', () => {
  assert.equal(F.turnFamilyOf({ family: null }), null);
  assert.equal(F.turnFamilyOf({ family: { origin: { kind: 'routine' } } }), null, '定时任务这类没有来源会话的不记');
  const s = F.turnFamilyOf({
    family: { origin: { kind: 'spawn', from: [A] }, calls: [CALL, 'nope'] },
    familyTouched: new Set([A, kid(9)]), familyCalls: new Set(['call_ffffffff']), userTouched: true,
  });
  assert.deepEqual(s, { from: [A, kid(9)], calls: [CALL, 'call_ffffffff'], user: true });
  // 用户自己发起、中途被父会话插过话的轮也记
  assert.deepEqual(F.turnFamilyOf({ family: null, familyTouched: new Set([A]) }), { from: [A], calls: [] });
});

test('台账落盘时现取 family；下一条命的待续条目带着它，到点重放挂成 origin restart', async () => {
  const sid = kid(1);
  const cwd = path.join(dir, 'ws');
  const configDir = path.join(dir, 'cfg');
  mkdirSync(cwd, { recursive: true });
  const proj = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(proj, { recursive: true });
  writeFileSync(path.join(proj, sid + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u-1', sessionId: sid, cwd, message: { role: 'user', content: '干活' } }) + '\n');
  const gen = { family: { origin: { kind: 'spawn', from: [A] }, calls: [CALL] } };
  initInflight(root);
  beginInflight({
    key: ctx.key, sessionId: sid, userText: '干活', startedAt: Date.now(), cwd, configDir,
    replay: { headers: { authorization: 'Bearer x' }, url: '/api/chat', body: { message: '原话' } },
    familyProbe: () => F.turnFamilyOf(gen),
  });
  const [r] = JSON.parse(readFileSync(path.join(root, 'inflight-runs.json'), 'utf8'));
  assert.deepEqual(r.family, { from: [A], calls: [CALL] });
  assert.equal(typeof r.familyProbe, 'undefined', '探针本身不落盘');
  // 正常收尾的轮销账，探针跟着走
  endInflight(ctx.key, sid);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'inflight-runs.json'), 'utf8')), []);

  // 再开一轮，跑到一半父会话插了一句（真人也插过话），然后进程死掉
  beginInflight({
    key: ctx.key, sessionId: sid, userText: '干活', startedAt: Date.now(), cwd, configDir,
    replay: { headers: { authorization: 'Bearer x' }, url: '/api/chat', body: { message: '原话' } },
    familyProbe: () => F.turnFamilyOf(gen),
  });
  gen.familyCalls = new Set(['call_ffffffff']);
  gen.userTouched = true;
  const orphans = initInflight(root);
  assert.deepEqual(orphans[0].family, { from: [A], calls: [CALL] }, '插话要等下一次落盘（心跳）才进台账——这里没等到');
  orphans[0].family = F.turnFamilyOf(gen);   // 模拟心跳落过一次
  assert.equal(RR.initRestartResume(orphans, { enabledFor: () => true, delayMs: 1e9 }), 1);
  await RR._fireForTest(ctx.key, sid);
  const rq = replays.find((x) => x.body.sessionId === sid);
  assert.ok(rq);
  assert.deepEqual(rq.family, { origin: { kind: 'restart', from: [A] }, calls: [CALL, 'call_ffffffff'], userTouched: true });
});

test('用户自己的轮被打断：续跑照旧不挂 family', async () => {
  const sid = kid(2);
  const cwd = path.join(dir, 'ws2');
  const configDir = path.join(dir, 'cfg2');
  mkdirSync(cwd, { recursive: true });
  const proj = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(proj, { recursive: true });
  writeFileSync(path.join(proj, sid + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u-1', sessionId: sid, cwd, message: { role: 'user', content: '干活' } }) + '\n');
  initInflight(root);
  beginInflight({ key: ctx.key, sessionId: sid, startedAt: Date.now(), cwd, configDir, replay: { headers: { authorization: 'Bearer x' }, url: '/api/chat', body: {} }, familyProbe: () => F.turnFamilyOf({ family: null }) });
  const orphans = initInflight(root);
  assert.equal(orphans[0].family, undefined);
  RR.initRestartResume(orphans, { enabledFor: () => true, delayMs: 1e9 });
  await RR._fireForTest(ctx.key, sid);
  assert.equal(replays.find((x) => x.body.sessionId === sid).family, undefined);
});

test('续跑那一轮（origin restart、from 含父会话）收尾：照「父会话派的」汇报并唤醒父会话，不标 driver="user"', async () => {
  F.addLink(ctx, kid(1), { parent: A, title: '相机线', report: 'each' });
  const g = liveClaude(kid(1));
  g.done = true;
  F.familyTurnEnded(ctx, { ...g, events: [{ type: 'done', result: '四样都有了' }], family: { origin: { kind: 'restart', from: [A] }, calls: [] } });
  await wait(1700);
  const w = wakes();
  assert.equal(w.length, 1, '父会话被唤醒');
  assert.match(w[0], /四样都有了/);
  assert.doesNotMatch(w[0], /driver="user"/);
});

test('用户发话时附上攒着的汇报：引言照实说，不说「都停下了」', async () => {
  F.addLink(ctx, kid(1), { parent: A, title: 'one' });
  F.addLink(ctx, kid(2), { parent: A, title: 'two' });
  const g1 = liveClaude(kid(1));
  liveClaude(kid(2));
  g1.done = true;
  F.familyTurnEnded(ctx, { ...g1, events: [{ type: 'done', result: '一号好了' }], family: { origin: { kind: 'spawn', from: [A] } } });
  await wait(1700);
  assert.equal(wakes().length, 0, '二号还在跑：不唤醒，留在收件箱');
  const held = F.familyTurnStart(ctx, A, null, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
  assert.match(held, /一号好了/);
  assert.match(held, /随用户这条消息一起附上/);
  assert.doesNotMatch(held, /现在都停下了/);
});
