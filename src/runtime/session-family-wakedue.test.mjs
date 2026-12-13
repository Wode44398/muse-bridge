// 「马上要被唤醒」的只读判断（wake.mjs wakeDue）与唤醒判定收场的钩子（group-hooks.mjs settled）：
// 协作总览据此把「回报已到、规划者这一轮还没开出来」的那一两秒画成在处理，而不是闪一下它上一轮的结局；
// 判定收场却没开出一轮（扣着 / 安静 / 转成低频复查）时内核要告诉组模块重算，不然那个标记会一直挂着。
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-wakedue-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const Cc = 'cccccccc-0000-4000-8000-000000000003';
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;
const DAY = 24 * 60 * 60_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeDriver(agent) {
  const sessions = new Map();
  const log = [];
  let n = 0;
  return {
    agent, label: agent, live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: SID_RE },
    available: () => true, sessions, log,
    newSession(cwd) { const id = `${agent}-sess-${String(++n).padStart(4, '0')}`; sessions.set(id, { st: 'idle', cwd }); return id; },
    state: (ctx, sid) => sessions.get(sid)?.st || 'idle',
    title: () => '', report: () => '', sessionCwd: (ctx, sid) => sessions.get(sid)?.cwd || '',
    spawn: async () => ({ ok: false }),
    exists(ctx, sid) { return sessions.has(sid); },
    async deliver(ctx, sid, text, opts = {}) {
      log.push({ sid, text, opts });
      const s = sessions.get(sid);
      if (s.st === 'working') return opts.ifBusy === 'steer' ? { ok: true, how: 'inserted' } : { ok: false, busy: true };
      s.st = 'working';
      return { ok: true, how: 'woke' };
    },
  };
}

let dir, ctx, codex, settled, n = 0;
function seedInbox(map) {
  writeFileSync(path.join(dir, 'collab-inbox.json'), JSON.stringify({ v: 1, inbox: map, streak: {} }));
  F._reloadFamily();
  F.ensureFamilyLoaded(ctx);
}
function openSpace() {
  mkdirSync(path.join(dir, 'space'), { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: path.join(dir, 'space'), since: 1, askFirst: false, agents: null, limits: null }] }));
  _clearSpacesCache();
  return path.join(dir, 'space');
}
beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-wakedue-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'wd-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'codex'] };
  codex = fakeDriver('codex');
  F._setDriverForTest('codex', codex);
  settled = [];
  F.setGroupHooks({ settled: (c, sid) => settled.push([c.key, sid]) });
});
after(() => { F.setGroupHooks(null); });

const report = (o = {}) => ({ kind: 'note', from: Cc, name: '', title: 'c', status: 'done', text: '汇报', at: Date.now() - 2 * DAY, ...o });

test('收件箱里有汇报、挂着快判 → wakeDue 为真；轮开出来之后为假，不调 settled', async () => {
  const G = codex.newSession(dir);
  assert.equal(F.wakeDue(ctx, G), false, '什么都没有');
  seedInbox({ [G]: [report()] });
  // 让内核认得它是 Codex 的会话（没有链接的会话按 Claude 的算，会去走开轮重放）
  F.addLink(ctx, G, { parent: A, title: 't', kind: 'fresh', agent: 'codex', parentAgent: 'claude' });
  assert.equal(F.wakeDue(ctx, G), false, '收件箱有东西但没挂判定：不算（没人要唤醒它）');
  F.wakeSoon(ctx, G);
  assert.equal(F._wakeTimerOf(ctx.key, G), 'fast');
  assert.equal(F.wakeDue(ctx, G), true);
  assert.equal(F.wakeDue(ctx, A), false, '别的会话不受影响');
  assert.equal(F.wakeDue({ ...ctx, key: 'someone-else' }, G), false, '别的身份不受影响');
  await wait(1700);
  assert.equal(codex.log.length, 1, '送出去了');
  assert.equal(F.wakeDue(ctx, G), false, '轮已经开出来');
  await wait(20);
  assert.deepEqual(settled, [], '开出了一轮：不用告诉组模块（在跑表自己会变）');
});

test('判定收场却没开出一轮（只剩安静条目）→ wakeDue 变假，并调一次 settled', async () => {
  const G = codex.newSession(dir);
  seedInbox({ [G]: [report({ status: 'stopped', quiet: true, text: '安静通报' })] });
  F.wakeSoon(ctx, G);
  assert.equal(F.wakeDue(ctx, G), true, '判定之前内核也不知道它会以安静收场：先算');
  await wait(1700);
  assert.equal(codex.log.length, 0);
  assert.equal(F._wakeTimerOf(ctx.key, G), null);
  assert.equal(F.wakeDue(ctx, G), false);
  await wait(20);
  assert.deepEqual(settled, [[ctx.key, G]]);
});

test('低频复查不算「马上」：排在这一轮之后的消息等对方收尾，wakeDue 为假', async () => {
  const space = openSpace();
  const G = codex.newSession(space);
  codex.sessions.get(G).st = 'working';
  seedInbox({ [G]: [report({ status: 'stopped', quiet: true, text: '安静通报' })] });
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: '排后面的', ifBusy: 'queue' });
  assert.equal(r.how, 'queued');
  assert.equal(F._wakeTimerOf(ctx.key, G), 'slow');
  assert.equal(F.wakeDue(ctx, G), false);
});

test('没登记 settled 钩子、钩子抛错：都不影响唤醒判定', async () => {
  F.setGroupHooks({ settled: () => { throw new Error('boom'); } });
  const G = codex.newSession(dir);
  seedInbox({ [G]: [report({ status: 'stopped', quiet: true })] });
  F.wakeSoon(ctx, G);
  await wait(1700);
  assert.equal(F._wakeTimerOf(ctx.key, G), null);
  F.setGroupHooks(null);
  const H = codex.newSession(dir);
  seedInbox({ [H]: [report({ status: 'stopped', quiet: true })] });
  F.wakeSoon(ctx, H);
  await wait(1700);
  assert.equal(F._wakeTimerOf(ctx.key, H), null);
  assert.equal(F.wakeDue(ctx, H), false);
});

test('补判不算「马上」：因子会话还在干活排的 5 秒补判期间 wakeDue 为假；这时又来了新情况（另一个子会话收尾）才算', async () => {
  F._setWakeTiming({ retryMs: 400, retryMax: 3, slowMs: 60_000 });
  try {
    const P = codex.newSession(dir);
    const K1 = codex.newSession(dir);
    codex.sessions.get(K1).st = 'working';          // 还有一个子会话在干活
    seedInbox({ [P]: [report({ from: Cc })] });
    F.addLink(ctx, P, { parent: A, title: 'p', kind: 'fresh', agent: 'codex', parentAgent: 'claude' });
    F.addLink(ctx, K1, { parent: P, title: 'k1', kind: 'fresh', agent: 'codex', parentAgent: 'codex' });
    F.wakeSoon(ctx, P);
    assert.equal(F.wakeDue(ctx, P), true, '头一次快判');
    await wait(1700);
    assert.equal(codex.log.length, 0, '子会话还在干活：没送');
    assert.equal(F._wakeTimerOf(ctx.key, P), 'fast', '挂着补判');
    assert.equal(F.wakeDue(ctx, P), false, '补判期间不算马上');
    await wait(20);
    assert.ok(settled.some(([, sid]) => sid === P), '转成补判时通知过组模块');
    // 另一个子会话收尾 → 新情况：定时器不换（去重照旧），但算马上
    codex.sessions.get(K1).st = 'idle';
    F.wakeSoon(ctx, P);
    assert.equal(F.wakeDue(ctx, P), true, '来了新情况');
    await wait(600);
    assert.equal(codex.log.length, 1, '补判到点开出一轮');
    assert.equal(F.wakeDue(ctx, P), false);
  } finally { F._setWakeTiming(); }
});

test('重启读回排的那次补唤醒（延迟远大于头一次快判）不算「马上」；这时来了新情况也不提前、不改口', async () => {
  const W = await import('./session-family/wake.mjs');
  const G = codex.newSession(dir);
  seedInbox({ [G]: [report()] });
  W.scheduleWake(ctx, G, 0, 60_000);
  assert.equal(F._wakeTimerOf(ctx.key, G), 'fast');
  assert.equal(F.wakeDue(ctx, G), false);
  F.wakeSoon(ctx, G);
  assert.equal(F._wakeTimerOf(ctx.key, G), 'fast', '去重：挂着的照旧先到先占');
  assert.equal(F.wakeDue(ctx, G), false);
});
