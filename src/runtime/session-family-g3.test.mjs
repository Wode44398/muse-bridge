// 整分支审查第三批（内核）：K1（填错 agent 的 chat.send 不再把 Claude 会话记成别家）、K4（claude:<不存在的 id>）、回执块文案。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-g3-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const C = await import('../collab/calls.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');
const { claudeDriver } = await import('../collab/claude-driver.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const P = 'bbbbbbbb-0000-4000-8000-0000000000b9';
const K = 'cccccccc-0000-4000-8000-0000000000c9';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let dir, ctx, n = 0, replays;
const codexFake = (exists) => ({
  agent: 'codex', label: 'Codex', live: () => [], caps: { steer: true }, available: () => true,
  state: () => 'idle', title: () => '', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true, how: 'woke' }), exists,
});

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-g3-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'g3-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'codex'] };
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family?.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('K1：给一个 Claude 会话的 id 配 agent:codex 直接点名——找不到、台账里没有把它记成 codex 的记录、之后它的子会话汇报照常唤醒它', async () => {
  F._setDriverForTest('codex', codexFake(() => false));
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: `codex:${P}`, text: '填错了', direct: true, receipt: true });
  assert.equal(r.ok, false);
  assert.match(r.reason, /找不到会话/);
  assert.equal(C.callsOf(ctx, { sid: P }).length, 0, '不记调用');
  assert.equal(F.agentOf(ctx, P), 'claude');
  // 子会话汇报照常唤醒它
  F.addLink(ctx, K, { parent: P, title: 'k' });
  F.familyTurnEnded(ctx, { sessionId: K, events: [{ type: 'done', result: '子会话做完了' }], family: { origin: { kind: 'spawn', from: [P] } } });
  await wait(1700);
  assert.equal(replays.length, 1);
  assert.equal(replays[0].body.sessionId, P);
});

test('K1：台账被旧数据污染——失败的调用的 to 一端不定归属（读回时同样过滤）；成功的调用说是别家、但它其实是 Claude 会话的，认 Claude', async () => {
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: P }, state: 'running' });
  assert.equal(C.callAgentOf(ctx, P), 'codex');
  C.updateCall(ctx, c.id, { state: 'failed' });
  assert.equal(C.callAgentOf(ctx, P), '', '没送到的调用不定归属');
  assert.equal(C.callAgentOf(ctx, A), 'claude', 'from 一端照收');
  C.flushCallsNow();
  C._reloadCalls();
  assert.equal(C.callAgentOf(ctx, P), '', '读回旧数据同样过滤');
  // 一条「成功」的调用把 P 记成 codex，但 P 在 gen 表里（Claude 自己的会话）：认 Claude
  C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: P }, state: 'done' });
  assert.equal(C.callAgentOf(ctx, P), 'codex');
  tryStartGen(ctx.key, { sessionId: P, done: false, events: [], subscribers: new Set() });
  assert.equal(F.agentOf(ctx, P), 'claude');
  assert.equal(claudeDriver.exists(ctx, P), true);
  assert.equal(claudeDriver.exists(ctx, 'dddddddd-0000-4000-8000-0000000000dd'), false);
});

test('K1：sendFor(direct) 只认驱动明确回的 false；exists 抛错 / 没有 exists 照常往下走（操作层自己先问过）', async () => {
  const space = path.join(dir, 'x');
  F._setDriverForTest('codex', codexFake(() => { throw new Error('确认不了'); }));
  const X = 'eeeeeeee-0000-4000-8000-0000000000e1';
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${X}`, text: 'x', direct: true, receipt: true });
  assert.equal(r.ok, true);
  F._setDriverForTest('codex', codexFake(async () => true));
  assert.equal((await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${X}`, text: 'y', direct: true, receipt: true })).ok, true);
  // Claude 目标：内核自己认（没有这个会话 = 找不到）
  const nope = await F.sendFor(ctx, { agent: 'codex', sid: X, cwd: space }, { to: 'claude:dddddddd-0000-4000-8000-0000000000dd', text: 'z', direct: true, receipt: true });
  assert.equal(nope.ok, false);
});

test('K4：协作空间里 claude:<不存在的 id> 解析不成目标（不再落到默认项目上）', () => {
  const space = path.join(dir, 'space');
  mkdirSync(space, { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: space, since: 1, askFirst: false, agents: null, limits: null }] }));
  _clearSpacesCache();
  ctx.cwd = space;
  assert.equal(F.resolveTarget(ctx, A, 'claude:dddddddd-0000-4000-8000-0000000000dd'), null);
});

test('回执块：发起方解析不到对方（空间外 chat.send 直接点名）——不叫它用 read_session，改说 bridge 操作 sessions.read', async () => {
  const g = { sessionId: P, done: false, events: [], subscribers: new Set(), steer: () => true };
  tryStartGen(ctx.key, g);
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: `claude:${P}`, text: '帮个忙', direct: true, receipt: true });
  assert.equal(r.how, 'inserted');
  g.done = true;
  F.familyTurnEnded(ctx, { ...g, events: [{ type: 'done', result: '帮好了' }] });
  const extra = F.familyTurnStart(ctx, A, null, null);
  assert.match(extra, /需要全文就用 bridge 操作 sessions\.read（agent 填 note 上的 agent、没写就是 claude，sessionId 填 from）看/);
  assert.doesNotMatch(extra, /read_session/);
});

test('source 统一解析：四种 kind、userTouched、agent 缺省与非法、空值一律空串；不是信封回 null', async () => {
  const E = await import('./session-family/envelopes.mjs');
  const S = E.sourceOfEnvelope;
  const msg = E.messageBlock({ from: A, fromAgent: 'agy', toAgent: 'codex', fromName: 'ui-1', fromTitle: '画界面', relation: 'sibling', call: 'call_00ff00ff', brief: true, text: 'x' }, 'abcdef123456');
  assert.deepEqual(S(msg), { agent: 'agy', sessionId: A, title: '画界面', name: 'ui-1', relation: 'sibling', callId: 'call_00ff00ff', kind: 'brief' });
  assert.equal(S('<session-message from="x" nonce="n">hi</session-message>').kind, 'message');
  assert.equal(S('<session-message from="x" nonce="n">hi</session-message>').agent, 'claude', '没写 agent = claude');
  assert.equal(S('<session-message from="x" agent="Bad Agent!" nonce="n">').agent, '', '非法 = 空串');
  const rep = S('<side-sessions-event>\n<note from="x" title="t" status="done" driver="user" nonce="n">hi</note>');
  assert.equal(rep.kind, 'report');
  assert.equal(rep.relation, 'child');
  assert.equal(rep.userTouched, true);
  const rc = S('<side-sessions-event>\n<note from="x" agent="codex" call="call_00ff00ff" receipt="1" nonce="n">hi</note>');
  assert.equal(rc.kind, 'receipt');
  assert.equal(rc.relation, 'linked');
  assert.equal(rc.userTouched, undefined);
  const bare = S('<session-message nonce="n">');
  assert.equal(bare.sessionId, '');
  assert.equal(bare.callId, '');
  assert.equal(bare.relation, '');
  assert.equal(S('<ci-monitor-event>…'), null);
  assert.equal(S(''), null);
});
