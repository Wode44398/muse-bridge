// 集成修补 E5–E7：发消息之后会收到什么（relation / receipt 与文案）、chat.send 直接点名时信封后面的提示、
// 新开别家会话的首条套上转来前缀（驱动的 relayText）、「先问我」判定用的目录统一（turnCwd）、开出别家会话时补告诉 dimensio「子会话开工了」。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-e5-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile, turnCwd } = await import('../collab/spaces.mjs');
const { resultText } = await import('../collab/instructions.mjs');
const { registerCollabDriver } = await import('../collab/drivers.mjs');
const { beginOpen, chatSendNeedsAsk } = await import('../agent-api/ops/chat-collab.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const Cc = 'cccccccc-0000-4000-8000-000000000003';
const E = 'eeeeeeee-0000-4000-8000-00000000000e';
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;

let dir, ctx, replays, n = 0;
beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-e5-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'e5-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'agy', 'dimensio'] };
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family?.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('E5：sendFor 回 relation（对方相对发起方）与 receipt；resultText 按它说「汇报 / 回执 / 另发消息」，不许诺对方一定回话', async () => {
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  F.addLink(ctx, Cc, { parent: A, title: 'c', name: 'sea' });
  const toKid = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: 'bee', text: 'x' });
  assert.deepEqual([toKid.relation, toKid.receipt], ['child', false]);
  const toSib = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: dir }, { to: 'sea', text: 'y', receipt: true });
  assert.deepEqual([toSib.relation, toSib.receipt], ['sibling', true]);
  const legacy = await F.sendToSession(ctx, A, 'bee', 'z');
  assert.deepEqual(Object.keys(legacy).sort(), ['how', 'ok', 'target'], '老口的返回形状不变');
  assert.match(resultText('send', { ...toKid, ok: true }, 'agy'), /它这一轮结束时你会收到它的汇报/);
  assert.match(resultText('send', { ...toSib, ok: true }, 'agy'), /你会收到一条回执；它要回话会另发一条消息过来/);
  const plain = resultText('send', { ok: true, how: 'woke' }, 'codex');
  assert.match(plain, /对方要回话会另发一条消息过来/);
  for (const t of [plain, resultText('send', { ...toKid, ok: true }, 'agy')]) assert.doesNotMatch(t, /它的回复会作为一条新消息回到这里/);
});

test('E5：chat.send 直接点名、对方解析不到发起方（空间外、不在一棵树里）——提示写清回执会自动来、真要回话用 chat.send；在一棵树里照旧叫它用 send_message', async () => {
  const steered = [];
  tryStartGen(ctx.key, { sessionId: B, done: false, events: [], subscribers: new Set(), steer: (m) => { steered.push(m.message); return true; } });
  await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: `claude:${B}`, text: '陌生人来信', direct: true, receipt: true });
  assert.match(steered[0], /<session-hint>这是另一个会话经 bridge 操作 chat\.send 发来的消息[^<]*对方会自动收到回执，不必特意回复；确实要回话，用 bridge 操作 chat\.send（agent 填 "claude"，sessionId 填 "aaaaaaaa-0000-4000-8000-000000000001"）。<\/session-hint>$/);
  assert.doesNotMatch(steered[0], /send_message/);
  // 空闲、走收件箱 + 唤醒的那条路：同样的提示
  // （点名的 Claude 会话要确实存在：内核认 gen 表 / 会话文件，审查 K1；这里放一条已收尾的轮）
  for (const id of [Cc, 'dddddddd-0000-4000-8000-000000000004']) tryStartGen(ctx.key, { sessionId: id, done: true, events: [], subscribers: new Set() });
  await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: `claude:${Cc}`, text: '再来一封', direct: true, receipt: true });
  assert.match(replays.at(-1).body.message, /用 bridge 操作 chat\.send（agent 填 "claude"/);
  // 一棵树里的直接点名：对方解析得到发起方，照旧
  F.addLink(ctx, 'dddddddd-0000-4000-8000-000000000004', { parent: A, title: 'd', name: 'dee' });
  await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: 'claude:dddddddd-0000-4000-8000-000000000004', text: '家里人', direct: true, receipt: true });
  // 发信方是它的父会话：提示写「正常结束这一轮即可」（12-09 协作反馈第 11 条），真要中途问才用 send_message
  assert.match(replays.at(-1).body.message, /正常结束这一轮即可，不用另发消息；只有中途要问它、或要找别的会话时才用 mcp__sessions__send_message/);
});

test('E5：从会话里用 chat.send 新开别家会话——首条消息套上那一家驱动的 relayText（转来前缀 + 措辞改写）', async () => {
  const off = registerCollabDriver({ agent: 'agy', label: 'Antigravity', live: () => [], relayText: (t) => '【转来】\n\n' + t, title: () => 'agy 发起方' });
  try {
    const open = await beginOpen(ctx, { agent: 'claude', sid: A, cwd: dir }, 'agy', { message: '开个会话做 X' });
    assert.match(open.message, /^【转来】\n\n<session-message from="aaaaaaaa[^"]*" name="" title="" relation="linked" agent="claude" call="call_[0-9a-f]{8}" nonce="[0-9a-f]{12}">\n开个会话做 X\n<\/session-message>$/);
    const toClaude = await beginOpen(ctx, { agent: 'claude', sid: A, cwd: dir }, 'claude', { message: 'y' });
    assert.match(toClaude.message, /^<session-message /, 'Claude 目标不套前缀');
  } finally { off(); }
});

test('E6：「先问我」判定用这一轮实际的工作目录（gen.collabCwd 优先，没有才 ctx.cwd）', () => {
  const space = path.join(dir, 'space');
  mkdirSync(space, { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: space, since: 1, askFirst: true, agents: null, limits: null }] }));
  _clearSpacesCache();
  assert.equal(turnCwd(ctx, { collabCwd: space }), space);
  assert.equal(turnCwd(ctx, null), dir);
  assert.equal(turnCwd(null, null), '');
  // ctx.cwd 在空间外、这一轮实际在空间里（worktree / 项目覆写）：按这一轮的算
  assert.equal(chatSendNeedsAsk(ctx, { sessionId: A, collabCwd: space }, { agent: 'agy', sessionId: 'agy-sess-0001', message: 'x' }), true);
  assert.equal(chatSendNeedsAsk({ ...ctx, cwd: space }, { sessionId: A, collabCwd: dir }, { agent: 'agy', sessionId: 'agy-sess-0001', message: 'x' }), false);
});

test('E7：开出别家会话、登记父子关系时，父会话那家收件箱在自己那边（dimensio）——补告诉它「子会话开工了」', async () => {
  const states = [];
  F._setDriverForTest('dimensio', {
    agent: 'dimensio', live: () => [], caps: { ownInbox: true, idRe: /^[A-Za-z0-9_-]{8,100}$/ }, available: () => true,
    state: () => 'idle', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true }), note: async () => ({ ok: true }),
    childState: async (c, parentSid, childSid, working) => { states.push([parentSid, childSid, working]); },
  });
  let k = 0;
  F._setDriverForTest('agy', {
    agent: 'agy', live: () => [], caps: { steer: true, idRe: SID_RE }, available: () => true, state: () => 'working', title: () => '',
    // 像 Codex 新线程：首轮开工时还没有会话 id，开工那一下没法通知父会话；id 晚一点经 onSession 交回
    spawn: async (c, req) => { const id = `agy-sess-${String(++k).padStart(4, '0')}`; setTimeout(() => req.onSession(id), 5); return { ok: true, id: null, pending: true }; },
    deliver: async () => ({ ok: true, how: 'woke' }),
  });
  const r = await F.openSessionFor(ctx, null, { agent: 'dimensio', sid: E, cwd: dir, title: 'dim 父' }, { agent: 'agy', title: '查', prompt: 'p' });
  assert.equal(r.pending, true);
  await new Promise((res) => setTimeout(res, 30));
  assert.deepEqual(states, [[E, 'agy-sess-0001', true]]);
});
