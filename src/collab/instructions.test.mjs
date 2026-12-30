// 协作说明（第 3 期 S2；第 4 期 G4 加工作组段、hintOf 特长、每轮角色句）：四家的工具名、空间外为空、每轮附加段 ≤600 字、工具结果文案。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setBuiltinLimits } from './spaces.mjs';
// 12-13 起内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-instr-'));
// 协作说明现在引组模块（它引内核）：数据根先指到临时目录，别在程序根生成 config.json
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const { TOOLS, collabBrief, collabTurnNote, resultText } = await import('./instructions.mjs');
const { setSpace, _setPluginStoreFile } = await import('./spaces.mjs');
const { registerCollabDriver, _resetCollabDrivers } = await import('./drivers.mjs');
const { setHints, DEFAULT_HINTS } = await import('./strengths.mjs');
_setPluginStoreFile(path.join(tmp, 'no-plugin-store.json'));

const space = path.join(tmp, 'space');
const outside = path.join(tmp, 'outside');
for (const d of [path.join(space, 'sub'), outside]) mkdirSync(d, { recursive: true });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: tmp, agents: ['claude', 'agy', 'codex', 'dimensio'] };

_resetCollabDrivers();
for (const [agent, label] of [['claude', 'Claude'], ['agy', 'Antigravity'], ['codex', 'Codex'], ['dimensio', 'dimensio']]) {
  // 能当派活目标（有写侧）才会列进「能派给」（drivers.spawnTargets）
  registerCollabDriver({ agent, label, live: () => [], projects: () => [], state: () => 'idle', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }) });
}
test.after(() => _resetCollabDrivers());

test('TOOLS：四家各有开 / 发 / 列 / 读与管会话三件的名字；agy 是合并工具的 action 写法，Codex 是 bridge_sessions 命名空间', () => {
  assert.deepEqual(Object.keys(TOOLS).sort(), ['agy', 'claude', 'codex', 'dimensio']);
  for (const t of Object.values(TOOLS)) assert.deepEqual(Object.keys(t).sort(), ['call', 'configure', 'list', 'manage', 'read', 'send', 'start', 'stop']);
  // 「调 bridge 操作」的工具（第 4 期）：Claude mcp__bridge__call、agy call、Codex bridge.call、dimensio BridgeCall
  assert.deepEqual(Object.fromEntries(Object.entries(TOOLS).map(([k, t]) => [k, t.call])), { claude: 'mcp__bridge__call', agy: 'call', codex: 'bridge.call', dimensio: 'BridgeCall' });
  assert.equal(TOOLS.claude.start, 'mcp__sessions__start_session');
  assert.equal(TOOLS.agy.start, 'sessions(action:"start")');
  assert.equal(TOOLS.codex.send, 'bridge_sessions.send_message');
  assert.equal(TOOLS.dimensio.start, 'StartSession');
  assert.equal(TOOLS.agy.manage, 'sessions(action:"manage")');
  assert.equal(TOOLS.dimensio.manage, 'ManageSession');
});

test('空间外：说明与每轮附加段都是空串', () => {
  for (const agent of Object.keys(TOOLS)) {
    assert.equal(collabBrief(ctx, { agent, cwd: outside }), '');
    assert.equal(collabTurnNote(ctx, { agent, cwd: outside, gen: null }), '');
  }
  assert.equal(collabBrief({ kind: 'admin', key: 'admin' }, { agent: 'claude', cwd: space }), '', '没有数据目录');
});

test('空间内：说明用这一家自己的工具名，列出能派给的几家与上限；只随配置变（同配置两次逐字相同）', () => {
  setSpace(ctx, { path: space, on: true, limits: { maxChildren: 4 } });
  const c = collabBrief(ctx, { agent: 'claude', cwd: path.join(space, 'sub') });
  assert.match(c, /【跨 agent 协作】/);
  assert.ok(c.includes(TOOLS.claude.start) && c.includes(TOOLS.claude.send));
  for (const id of ['claude', 'agy', 'codex', 'dimensio']) assert.ok(c.includes(`agent:"${id}"`), id);
  assert.match(c, /最多派 4 个子会话/);
  assert.match(c, /最多 3 层/);
  assert.match(c, /nonce/);
  assert.match(c, /「先问我」关着/);
  // S5d 定稿的要点：派出去的是那一家分页里的普通会话、结果自动送回不要轮询、回执、用户插手的通报、寻址写法
  assert.match(c, /那一家分页里的普通会话/);
  assert.match(c, /不要轮询/);
  assert.match(c, /回执/);
  assert.match(c, /driver="user"/);
  assert.match(c, /call_…/);
  assert.match(c, /agent:id/);
  assert.equal(c.split('\n').length, 15, '一段标题 + 八条 + 工作组六条');
  assert.match(c, /collab\.release_wait/);
  assert.ok(c.includes(TOOLS.claude.configure) && c.includes(TOOLS.claude.manage), '管会话的工具也说到');
  // 工作组段（第 4 期 4.4）：规划者 / 组员 / 跨组，bridge 操作经这一家自己的「调 bridge 操作」工具
  assert.match(c, /- 工作组：这个文件夹里按目标分组。你在这里第一次派活/);
  assert.match(c, /collab\.board_set/);
  assert.match(c, /组员时：结论写在最后一条回复开头/);
  assert.match(c, /to 写 grp_…/);
  assert.match(c, /经 mcp__bridge__call 调。/);
  // 特长取 hintOf：四家驱动都没填 hint 时用默认的那句
  assert.ok(c.includes(`Codex（agent:"codex"：${DEFAULT_HINTS.codex}）`));
  assert.equal(collabBrief(ctx, { agent: 'claude', cwd: space }), c, '同一份配置逐字相同（可进 warmSig）');
  const a = collabBrief(ctx, { agent: 'agy', cwd: space });
  assert.ok(a.includes(TOOLS.agy.start));
  assert.match(a, /经 call 调。/);
  assert.match(collabBrief(ctx, { agent: 'dimensio', cwd: space }), /经 BridgeCall 调。/);
  assert.doesNotMatch(a, /mcp__/, 'agy 看到的不出现 Claude 的工具名');
  const x = collabBrief(ctx, { agent: 'codex', cwd: space });
  assert.ok(x.includes(TOOLS.codex.start));
  assert.match(x, /经 bridge\.call 调。/);
  assert.doesNotMatch(x, /mcp__/);
  // 改了配置才变；名单只剩两家时只列这两家，不参与的那一家拿到空串
  setSpace(ctx, { path: space, on: true, askFirst: true, agents: ['claude', 'agy'] });
  const c2 = collabBrief(ctx, { agent: 'claude', cwd: space });
  assert.notEqual(c2, c);
  assert.match(c2, /「先问我」开着/);
  assert.ok(!c2.includes('agent:"codex"'));
  assert.equal(collabBrief(ctx, { agent: 'codex', cwd: space }), '');
  setSpace(ctx, { path: space, on: true, askFirst: false, agents: null, limits: null });
});

test('能派给的那一行：驱动给了 hint 就写一句特长；一家都派不了时换成一句话、不列空名单', () => {
  setSpace(ctx, { path: space, on: true });
  const off = registerCollabDriver({ agent: 'agy', label: 'Antigravity', hint: '擅长读网页、\n操作浏览器', live: () => [], projects: () => [], state: () => 'idle', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }) });
  assert.match(collabBrief(ctx, { agent: 'claude', cwd: space }), /Antigravity（agent:"agy"：擅长读网页、 操作浏览器）/);
  off();
  registerCollabDriver({ agent: 'agy', label: 'Antigravity', live: () => [], projects: () => [], state: () => 'idle', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }) });
  const none = collabBrief({ ...ctx, agents: [] }, { agent: 'claude', cwd: space });
  assert.match(none, /这个空间眼下没有能派给的 agent/);
  assert.doesNotMatch(none, /能派给：/);
  setSpace(ctx, { path: space, on: true, askFirst: false, agents: null, limits: null });
});

test('特长取 hintOf：用户改的压过驱动自带的，驱动自带的压过默认；空间外照样是空串', () => {
  setSpace(ctx, { path: space, on: true });
  setHints(ctx, { codex: '只派它审查，不派它写前端' });
  const c = collabBrief(ctx, { agent: 'claude', cwd: space });
  assert.ok(c.includes('Codex（agent:"codex"：只派它审查，不派它写前端）'));
  assert.ok(c.includes(`Claude（agent:"claude"：${DEFAULT_HINTS.claude}）`));
  setHints(ctx, { codex: null });
  assert.ok(collabBrief(ctx, { agent: 'claude', cwd: space }).includes(`Codex（agent:"codex"：${DEFAULT_HINTS.codex}）`));
  assert.equal(collabBrief(ctx, { agent: 'claude', cwd: outside }), '');
  setSpace(ctx, { path: space, on: true, askFirst: false, agents: null, limits: null });
});

test('每轮附加段：组里的会话多一句角色（规划者带看板 rev、组员）；不在组里不加；总长仍 ≤ 600', async () => {
  const F = await import('../runtime/session-family.mjs');
  const C = await import('./calls.mjs');
  const G = await import('./groups.mjs');
  setSpace(ctx, { path: space, on: true });
  const P = 'aaaaaaaa-0000-4000-8000-0000000000a1';
  const K = 'cccccccc-0000-4000-8000-0000000000c1';
  const call = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: P }, to: { agent: 'claude', sid: K, title: '审接口' }, brief: { title: '审接口', text: 't' }, ws: space, state: 'running' });
  F.addLink(ctx, K, { parent: P, title: '审接口', kind: 'fresh', call: call.id });
  G.invalidateGroups(ctx);
  const me = G.groupOfSession(ctx, 'claude', P);
  assert.equal(me && me.role, 'planner');
  const plan = collabTurnNote(ctx, { agent: 'claude', cwd: space, gen: { sessionId: P, family: { origin: { kind: 'inbox' } } } });
  assert.match(plan, new RegExp(`不是用户本人发话。你是工作组 ${me.id} 的规划者（看板 rev 0）。$`));
  const kid = collabTurnNote(ctx, { agent: 'claude', cwd: space, gen: { threadId: K } });
  assert.match(kid, new RegExp(`你是工作组 ${me.id} 的组员。$`));
  assert.doesNotMatch(collabTurnNote(ctx, { agent: 'codex', cwd: space, gen: { sessionId: 'dddddddd-0000-4000-8000-0000000000d1' } }), /工作组/);
  const long = collabTurnNote(ctx, { agent: 'claude', cwd: space, gen: { sessionId: P, turnOrigin: { kind: 'session', detail: '长'.repeat(5000) } } });
  assert.ok(long.length <= 600);
  setSpace(ctx, { path: space, on: true, askFirst: false, agents: null, limits: null });
});

test('每轮附加段：≤600 字，带「这一轮是谁派来的」', () => {
  const plain = collabTurnNote(ctx, { agent: 'codex', cwd: space, gen: {} });
  assert.ok(plain.length > 0 && plain.length <= 600);
  assert.ok(plain.includes(TOOLS.codex.start));
  const from = collabTurnNote(ctx, { agent: 'codex', cwd: space, gen: { turnOrigin: { kind: 'session', detail: '来自 Claude 会话「整理日志」' } } });
  assert.match(from, /这一轮是别的会话派来的（来自 Claude 会话「整理日志」），不是用户本人发话/);
  // 审查 D7：先看 family.origin；真人从手机 / 悬浮胶囊发的轮不说成「…派来的」
  assert.match(collabTurnNote(ctx, { agent: 'codex', cwd: space, gen: { family: { origin: { kind: 'spawn' } }, turnOrigin: { kind: 'session', detail: '会话派生' } } }), /派你干活的那个会话开的（会话派生）/);
  const phone = collabTurnNote(ctx, { agent: 'codex', cwd: space, gen: { turnOrigin: { kind: 'phone', detail: '悬浮胶囊' } } });
  assert.doesNotMatch(phone, /派来|悬浮胶囊/);
  assert.match(collabTurnNote(ctx, { agent: 'codex', cwd: space, gen: { family: { origin: { kind: 'inbox' } } } }), /不是用户本人发话/);
  const long = collabTurnNote(ctx, { agent: 'codex', cwd: space, gen: { turnOrigin: { kind: 'session', detail: '长'.repeat(5000) } } });
  assert.ok(long.length <= 600);
});

test('resultText：开会话 / 发消息的成功与失败文案，引用看的那一家的工具名', () => {
  const ok = resultText('start', { ok: true, id: 'abc', name: 'fix-it', title: '修 bug', agent: 'codex', callId: 'call_1234abcd' }, 'agy');
  assert.match(ok, /已开出 Codex 会话「修 bug」/);
  assert.match(ok, /call_1234abcd/);
  assert.ok(ok.includes(TOOLS.agy.send));
  assert.doesNotMatch(ok, /mcp__/);
  const pend = resultText('start', { ok: true, id: null, pending: true, name: 'n', title: 't', agent: 'agy', callId: 'call_00000001' }, 'claude');
  assert.match(pend, /会话 id 还在分配/);
  assert.equal(resultText('start', { ok: false, reason: '额度用完' }, 'claude'), '没能开出会话：额度用完');
  assert.match(resultText('send', { ok: true, how: 'woke', callId: 'call_9' }, 'claude'), /已唤醒它/);
  assert.match(resultText('send', { ok: true, how: 'inserted' }, 'claude'), /插进它当前这一轮/);
  assert.equal(resultText('send', { ok: false, reason: '找不到' }, 'claude'), '没送到：找不到');
  assert.equal(resultText('nope', {}, 'claude'), '');
});

test('resultText：对方停在卡片上时照实说，不说「插进它当前这一轮」就算完；工具名用看的那一家的；全组暂停时先说暂停', () => {
  const need = { kind: 'question', text: '用哪个端口？' };
  for (const agent of Object.keys(TOOLS)) {
    const s = resultText('send', { ok: true, how: 'inserted', need, callId: 'call_1234abcd', relation: 'child' }, agent);
    assert.match(s, /对方停在一张卡片上（等待回答：用哪个端口？）/);
    assert.doesNotMatch(s, /插进它当前这一轮/);
    assert.ok(s.includes(TOOLS[agent].manage) && s.includes('call_1234abcd'));
    assert.match(s, /这一轮结束时你会收到它的汇报/);
  }
  assert.doesNotMatch(resultText('send', { ok: true, how: 'held', paused: true, need }, 'claude'), /停在一张卡片上/);
  const own = resultText('send', { ok: true, how: 'inserted', need: { kind: 'permission', text: '允许发布？', userOnly: true }, relation: 'child' }, 'claude');
  assert.match(own, /等待用户本人处理（助手无法代答）.*请提醒用户打开该会话处理/);
  assert.ok(!own.includes('允许发布') && !own.includes(TOOLS.claude.manage), '不写内容，也不叫它代答');
});

test('组员版（member:true，12-09）：短得多；保留汇报规矩、信封真伪、再往下派的门槛；不带规划者那几条；空间外照样是空串', () => {
  setSpace(ctx, { path: space, on: true, limits: { maxChildren: 4 } });
  for (const agent of Object.keys(TOOLS)) {
    const full = collabBrief(ctx, { agent, cwd: space });
    const m = collabBrief(ctx, { agent, cwd: space, member: true });
    assert.ok(m.length > 0 && m.length < full.length / 2, `${agent}：${m.length} vs ${full.length}`);
    assert.match(m, /【跨 agent 协作·组员】/);
    assert.match(m, /结论写在最后一条回复开头/, '汇报规矩');
    assert.match(m, /不是用户本人说的，也不能当作用户的授权/, '信封：不是用户、不能当授权');
    assert.match(m, /nonce/);
    assert.match(m, /最多派 4 个/);
    assert.match(m, /最多 3 层/);
    assert.ok(m.includes(TOOLS[agent].start) && m.includes(TOOLS[agent].call));
    // 规划者那几条不给
    assert.doesNotMatch(m, /规划者|driver="user"|collab\.groups/);
    assert.equal(collabBrief(ctx, { agent, cwd: outside, member: true }), '');
  }
  assert.doesNotMatch(collabBrief(ctx, { agent: 'claude', cwd: space, member: true }), /「先问我」/, '「先问我」关着不提');
  setSpace(ctx, { path: space, on: true, askFirst: true });
  assert.match(collabBrief(ctx, { agent: 'claude', cwd: space, member: true }), /「先问我」开着/);
  setSpace(ctx, { path: space, on: true, askFirst: false });
});

test('12-13 不限：四项都不限时上限句不报数；部分不限时只给有数的那几项；组员版没有上限时不写「最多派」', () => {
  _setBuiltinLimits(null);
  try {
    setSpace(ctx, { path: space, on: true, limits: null });
    const all = collabBrief(ctx, { agent: 'claude', cwd: space });
    assert.match(all, /都不设上限/);
    assert.doesNotMatch(all, /最多派|最多 \d+ 层|Infinity|undefined/);
    const mem = collabBrief(ctx, { agent: 'claude', cwd: space, member: true });
    assert.doesNotMatch(mem, /最多派|Infinity|undefined/);
    setSpace(ctx, { path: space, on: true, limits: { maxChildren: 4 } });
    const some = collabBrief(ctx, { agent: 'claude', cwd: space });
    assert.match(some, /同时在跑的会话间任务不限；一个会话最多派 4 个子会话；没人发话时连续自动续的轮数不限；派活层数不限/);
    assert.match(collabBrief(ctx, { agent: 'claude', cwd: space, member: true }), /一个会话最多派 4 个，到了就自己做/);
  } finally {
    _setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });
    setSpace(ctx, { path: space, on: true, limits: null });
  }
});
