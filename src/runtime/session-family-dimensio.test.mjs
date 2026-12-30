// 会话协作的跨 agent 部分（Claude ⇄ dimensio，11-03）：往 dimensio 会话开会话、发消息、汇报、报状态，
// 以及 dimensio 那边经 /agent/family/* 进来的四个入口。
// 协作第 3 期 S4 起 dimensio 的特例搬进了它的协作驱动（modules/dimensio/server/collab.mjs，caps.ownInbox）：这里用
// _setDriverForTest('dimensio', fake) 顶替整个驱动，假驱动把每次调用记成原来 familyCall 的 { op, body } 形状，断言的语义不变。
// 真驱动拼 familyCall 请求体的细节在 modules/dimensio/server/collab-write.test.mjs 里测。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-dim-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const {
  addLink, familyLink, familyTurnEnded, familyTurnStart, sendToSession, spawnChild, linkedSessions, reportOf,
  deliverFromForeign, foreignState, foreignInfo, spawnFromForeign, dimensioAvailable, familyMaps, _setDriverForTest, _resetFamily, _inbox, removeFromTree,
} = await import('./session-family.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { callById, allCalls, newCall, setCollecting, markSessionGone } = await import('../collab/calls.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';   // Claude 会话
const B = 'bbbbbbbb-0000-4000-8000-000000000002';   // Claude 会话
const D = 'dddddddd-0000-4000-8000-00000000000d';   // dimensio 会话
const E = 'eeeeeeee-0000-4000-8000-00000000000e';   // dimensio 会话

// 假 dimensio 驱动：语义同原来的 familyCall 顶替件（spawn 回 D、info 回 D 的情况、deliver 回 woke），调用记成 { key, op, body }
function fakeDimensio(calls) {
  const working = new Set();
  return {
    agent: 'dimensio', label: 'dimensio', live: () => [],
    caps: { ownInbox: true, steer: true, stop: true, idRe: /^[A-Za-z0-9_-]{8,100}$/ },
    available: (c) => !!(c && c.allowDimensio !== false),
    state: (c, sid) => (working.has(sid) ? 'working' : 'idle'),
    title: () => '',
    async info(c, ids) { calls.push({ key: c.key, op: 'info', body: { ids } }); return { [D]: { title: 'Dim kid (live)', state: 'working', report: 'DIM REPORT' } }; },
    async report(c, sid, max = 6000) { const s = await this.info(c, [sid]); return String(s[sid]?.report || '').slice(0, max); },
    async spawn(c, req) {
      calls.push({ key: c.key, op: 'spawn', body: { parent: req.parent.sid, parentTitle: req.parent.title, parentName: req.parent.name, title: req.title, prompt: req.prompt, background: req.background, ...(req.project ? { project: req.project } : {}) }, req });
      working.add(D);
      return { ok: true, id: D, name: 'dim-kid', title: req.title };
    },
    async deliver(c, sid, text, opts) {
      calls.push({ key: c.key, op: 'deliver', body: { from: opts.from[0], fromName: opts.fromName, fromTitle: opts.fromTitle, to: sid, kind: 'message', text } });
      return { ok: true, how: 'woke' };
    },
    async note(c, sid, item) {
      calls.push({ key: c.key, op: 'deliver', body: { from: item.from, fromName: item.name, fromTitle: item.title, to: sid, kind: 'note', status: item.status, text: item.text } });
      return { ok: true };
    },
    async childState(c, parentSid, sid, w) { calls.push({ key: c.key, op: 'state', body: { sid, working: w } }); },
    noteState(c, sid, w) { if (w) working.add(sid); else working.delete(sid); },
  };
}

let dir, ctx, calls;
beforeEach(() => {
  _resetFamily();
  setQueueReplayer(null);
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-dim-'));
  ctx = { key: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, allowDimensio: true };
  calls = [];
  _setDriverForTest('dimensio', fakeDimensio(calls));
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Claude 开 dimensio 子会话：经驱动 spawn，父子表记 agent:dimensio；相关会话里标出来、标题 / 状态 / 回答问 dimensio', async () => {
  const r = await spawnChild(ctx, A, { title: 'Ask dimensio', prompt: 'do it', background: 'bg', agent: 'dimensio', project: 'Dim Proj' });
  assert.equal(r.ok, true);
  assert.equal(r.id, D);
  assert.equal(r.agent, 'dimensio');
  const { req, ...first } = calls[0];
  assert.deepEqual(first, { key: 'admin', op: 'spawn', body: { parent: A, parentTitle: '', parentName: '', title: 'Ask dimensio', prompt: 'do it', background: 'bg', project: 'Dim Proj' } });
  assert.match(req.text, /^<session-message from="aaaaaaaa[^"]*" name="" title="" relation="parent" agent="claude" call="call_[0-9a-f]{8}" kind="brief" nonce="[0-9a-f]{12}">/, '首条信封跨 agent：带 agent 与 call');
  assert.equal(familyLink(ctx, D).agent, 'dimensio');
  const f = await linkedSessions(ctx, A, { reports: true });
  assert.equal(f.children.length, 1);
  assert.deepEqual([f.children[0].agent, f.children[0].title, f.children[0].state, f.children[0].report], ['dimensio', 'Dim kid (live)', 'working', 'DIM REPORT']);
  assert.equal(await reportOf(ctx, D), 'DIM REPORT');
});

test('Claude 给 dimensio 会话发消息：交给 dimensio（它判插话 / 唤醒）；没开 dimensio 的身份送不到', async () => {
  addLink(ctx, D, { parent: A, title: 'dim', name: 'dimmy', agent: 'dimensio' });
  const r = await sendToSession(ctx, A, 'dimmy', 'one more thing');
  assert.deepEqual(r, { ok: true, target: D, how: 'woke' });
  const sent = calls.find((c) => c.op === 'deliver');
  assert.deepEqual([sent.body.from, sent.body.to, sent.body.kind, sent.body.text], [A, D, 'message', 'one more thing']);
  const no = await sendToSession({ ...ctx, allowDimensio: false }, A, 'dimmy', 'x');
  assert.equal(no.ok, false);
  assert.equal(dimensioAvailable({ ...ctx, allowDimensio: false }), false);
});

test('父会话是 dimensio 的 Claude 子会话：开工 / 收工报状态，父会话派的那轮收工把汇报送回 dimensio（不进本地收件箱）', async () => {
  addLink(ctx, B, { parent: E, title: 'claude kid', name: 'ck', parentAgent: 'dimensio' });
  familyTurnStart(ctx, B, { origin: { kind: 'spawn', from: [E] } }, null);
  familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: 'CLAUDE DONE' }], family: { origin: { kind: 'spawn', from: [E] } } });
  await wait(20);
  const states = calls.filter((c) => c.op === 'state').map((c) => c.body);
  assert.deepEqual(states, [{ sid: B, working: true }, { sid: B, working: false }]);
  const note = calls.find((c) => c.op === 'deliver');
  assert.deepEqual([note.body.from, note.body.to, note.body.kind, note.body.status, note.body.text], [B, E, 'note', 'done', 'CLAUDE DONE']);
  assert.equal(_inbox('admin', E).length, 0);
});

test('dimensio 发进来：子会话的汇报进 Claude 父会话收件箱（信封标 agent），状态跟着走；树外的会话一律不认', async () => {
  addLink(ctx, D, { parent: A, title: 'dim', name: 'dimmy', agent: 'dimensio' });
  assert.equal(foreignState(ctx, { sid: D, working: true }), true);
  assert.equal(foreignState(ctx, { sid: E, working: true }), false, '没登记的不认');
  const r = await deliverFromForeign(ctx, { kind: 'admin', user: null }, { from: D, to: A, kind: 'note', text: 'dim done', status: 'done', fromTitle: 'dim' });
  assert.equal(r.ok, true);
  const box = _inbox('admin', A);
  assert.deepEqual([box[0].kind, box[0].fromAgent, box[0].text], ['note', 'dimensio', 'dim done']);
  const extra = familyTurnStart(ctx, A, null, null);   // 用户在父会话发话：汇报附上
  assert.match(extra, new RegExp(`<note from="${D}" name="dimmy" title="dim" status="done" agent="dimensio" nonce="[0-9a-f]{12}">`));
  const stranger = await deliverFromForeign(ctx, { kind: 'admin', user: null }, { from: E, to: A, kind: 'message', text: 'hi' });
  assert.equal(stranger.ok, false);
  // 问 Claude 会话的情况：只答跟 dimensio 会话有关系的
  const info = await foreignInfo(ctx, [A, B]);
  assert.deepEqual(Object.keys(info), [A]);
});

// —— 12-06 正式服验收查出的缺口：dimensio 的轮收尾不经 closeCalls，调用要在它的汇报 / 「只结案」到达时结；汇报要插进父会话正在跑的那一轮 ——
const who = { kind: 'admin', user: null };

test('dimensio 子会话的汇报给开它的那次调用结案：头一条汇报记结局与轮数，之后的汇报不再动它；用户插手的通报不结案', async () => {
  const r = await spawnChild(ctx, A, { title: 'Ask dimensio', prompt: 'do it', background: 'bg', agent: 'dimensio' });
  assert.equal(r.ok, true);
  const id = familyLink(ctx, D).call;
  assert.match(id, /^call_[0-9a-f]{8}$/);
  assert.ok(['starting', 'running'].includes(callById(ctx, id).state), '开出来之后调用还开着');
  // 用户自己在子会话里聊的一轮（通报）：不是「父会话派的那一轮」的结局
  await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', text: 'user chat', status: 'done', notice: true, driver: 'user' });
  assert.ok(['starting', 'running'].includes(callById(ctx, id).state), '通报不结案');
  const ok = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', text: 'dim done', status: 'done', driver: 'user' });
  assert.equal(ok.ok, true);
  let c = callById(ctx, id);
  assert.deepEqual([c.state, c.turns, c.result, c.userTouched], ['done', 1, 'dim done', true]);
  assert.ok(c.endedAt > 0);
  await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', text: 'later', status: 'failed' });
  c = callById(ctx, id);
  assert.deepEqual([c.state, c.turns, c.result], ['done', 1, 'dim done'], '已经结了的不再动');
  assert.equal(_inbox('admin', A).filter((i) => i.kind === 'note' && !i.notice).length, 2, '汇报照常进收件箱');
});

test('只结案（settle）：dimensio 这一轮处理掉、不另发回执的那条消息——调用记成结了，不进收件箱、不唤醒；结过的、不是这两个会话之间的不认', async () => {
  addLink(ctx, D, { parent: A, title: 'dim', name: 'dimmy', agent: 'dimensio' });
  const s = await sendToSession(ctx, A, 'dimmy', 'one more thing');
  assert.equal(s.ok, true);
  const msg = allCalls(ctx).find((c) => c.kind === 'message' && c.from.sid === A && c.to.sid === D);
  assert.ok(msg, '发消息记了一条调用');
  assert.deepEqual([msg.receipt, msg.state], [true, 'running']);
  // 走得到「只结案」那一支的三种错配（两个会话有关系，调用对不上），都回「没有这条待结案的调用」、台账不动：
  const NO = '没有这条待结案的调用';
  // ① 兄弟拿别人的调用号（E 也是 A 的子会话，msg 是发给 D 的）
  addLink(ctx, E, { parent: A, title: 'dim2', name: 'dimmy2', agent: 'dimensio' });
  const sib = await deliverFromForeign(ctx, who, { from: E, to: A, kind: 'note', settle: true, call: msg.id, text: 'x', status: 'done' });
  assert.deepEqual([sib.ok, sib.reason], [false, NO]);
  // ② 方向反了的调用（D 发给 A 的那条，D 自己来结）
  const back = newCall(ctx, { kind: 'message', from: { agent: 'dimensio', sid: D }, to: { agent: 'claude', sid: A }, brief: { title: '', text: 'hi' }, receipt: true, state: 'running' });
  const rev = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', settle: true, call: back.id, text: 'x', status: 'done' });
  assert.deepEqual([rev.ok, rev.reason], [false, NO]);
  // ③ 不要回执的调用（开会话那一类）
  const spawn = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: A }, to: { agent: 'dimensio', sid: D }, brief: { title: 't', text: 'p' }, receipt: false, state: 'running' });
  const nor = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', settle: true, call: spawn.id, text: 'x', status: 'done' });
  assert.deepEqual([nor.ok, nor.reason], [false, NO]);
  // ④ 调用确是发给它的，却不是 to 发的（B 发给 D 的那条，D 朝 A 来结）
  const other = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: B }, to: { agent: 'dimensio', sid: D }, brief: { title: '', text: 'from B' }, receipt: true, state: 'running' });
  const cross = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', settle: true, call: other.id, text: 'x', status: 'done' });
  assert.deepEqual([cross.ok, cross.reason], [false, NO]);
  assert.deepEqual([msg.id, back.id, spawn.id, other.id].map((id) => callById(ctx, id).state), ['running', 'running', 'running', 'running']);
  assert.equal(_inbox('admin', A).length, 0);
  const r = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', settle: true, call: msg.id, text: 'handled', status: 'done' });
  assert.deepEqual(r, { ok: true, target: A, how: 'settled' });
  const c = callById(ctx, msg.id);
  assert.deepEqual([c.state, c.turns, c.result], ['done', 1, 'handled']);
  assert.ok(c.endedAt > 0);
  assert.equal(_inbox('admin', A).length, 0, '只记台账，不进收件箱');
  const again = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', settle: true, call: msg.id, text: 'twice', status: 'failed' });
  assert.equal(again.ok, false, '已经结了的不认');
  assert.equal(callById(ctx, msg.id).result, 'handled');
  const none = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', settle: true, call: 'call_0000beef', text: 'x', status: 'done' });
  assert.equal(none.ok, false, '台账里没有的不认');
  const noCall = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', settle: true, text: 'x', status: 'done' });
  assert.equal(noCall.ok, false, '没给调用号的不当成汇报');
  assert.equal(_inbox('admin', A).length, 0);
});

test('汇报另带一个调用号（父会话的追问上一轮没送进模型、这一轮才答）：照汇报送给父会话，那条追问的调用一并结案；开它的那次调用不再动', async () => {
  const r = await spawnChild(ctx, A, { title: 'Ask dimensio', prompt: 'do it', background: 'bg', agent: 'dimensio' });
  assert.equal(r.ok, true);
  const sp = familyLink(ctx, D).call;
  await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', text: 'first turn', status: 'done', call: sp });
  assert.deepEqual([callById(ctx, sp).state, callById(ctx, sp).turns], ['done', 1]);
  const ask = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'dimensio', sid: D }, brief: { title: '', text: '追问' }, receipt: true, state: 'running' });
  // harness 这一轮没有汇报可覆盖它（这一轮不算父会话派的），发来的是带着那条追问调用号的普通回执
  const got = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', text: 'late answer', status: 'done', call: ask.id });
  assert.equal(got.ok, true);
  const notes = _inbox('admin', A).filter((i) => i.kind === 'note');
  assert.deepEqual(notes.map((i) => i.text), ['first turn', 'late answer'], '照汇报进父会话收件箱（不是回执条目）');
  assert.deepEqual([callById(ctx, ask.id).state, callById(ctx, ask.id).turns, callById(ctx, ask.id).result], ['done', 1, 'late answer']);
  assert.deepEqual([callById(ctx, sp).state, callById(ctx, sp).turns, callById(ctx, sp).result], ['done', 1, 'first turn'], '开它的那次调用早结了，不再动');
  // 带的调用号对不上（别人的、结过的）：汇报照送，不结任何调用
  const again = await deliverFromForeign(ctx, who, { from: D, to: A, kind: 'note', text: 'third', status: 'done', call: ask.id });
  assert.equal(again.ok, true);
  assert.deepEqual([callById(ctx, ask.id).turns, callById(ctx, ask.id).result], [1, 'late answer']);
});

test('回执（不是子会话的 dimensio 会话回来的）：有人正等着这条调用的结果就只结案、不再投一条回执；没人等照常投', async () => {
  // E 不在 A 的会话树里：A 用 chat.send 直接点名发过消息，台账里有往来
  const waited = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'dimensio', sid: E }, brief: { title: '', text: 'q1' }, receipt: true, state: 'running' });
  setCollecting(ctx, waited.id, true);
  try {
    const r1 = await deliverFromForeign(ctx, who, { from: E, to: A, kind: 'note', text: 'a1', status: 'done', call: waited.id });
    assert.deepEqual(r1, { ok: true, target: A, how: 'settled' });
    assert.deepEqual([callById(ctx, waited.id).state, callById(ctx, waited.id).result], ['done', 'a1'], '等的人能从台账拿到结果');
    assert.equal(_inbox('admin', A).length, 0, '不再投回执');
  } finally { setCollecting(ctx, waited.id, false); }
  const plain = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'dimensio', sid: E }, brief: { title: '', text: 'q2' }, receipt: true, state: 'running' });
  const r2 = await deliverFromForeign(ctx, who, { from: E, to: A, kind: 'note', text: 'a2', status: 'done', call: plain.id });
  assert.equal(r2.ok, true);
  assert.deepEqual(_inbox('admin', A).map((i) => [i.kind, i.call, i.text]), [['receipt', plain.id, 'a2']]);
  // 发消息的那一方已经被删了（台账里标着 gone）：只结案，不往不在了的会话里投回执
  const orphan = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: B }, to: { agent: 'dimensio', sid: E }, brief: { title: '', text: 'q3' }, receipt: true, state: 'running' });
  markSessionGone(ctx, B);
  const r3 = await deliverFromForeign(ctx, who, { from: E, to: B, kind: 'note', text: 'a3', status: 'done', call: orphan.id });
  assert.deepEqual(r3, { ok: true, target: B, how: 'settled' });
  assert.deepEqual([callById(ctx, orphan.id).state, callById(ctx, orphan.id).result], ['done', 'a3']);
  assert.equal(_inbox('admin', B).length, 0);
});

test('父会话正在跑：dimensio 子会话的汇报插进它当前这一轮；被停下的那轮（安静条目）不插', async () => {
  const c2 = { ...ctx, key: 'admin-live' };
  addLink(c2, D, { parent: A, title: 'dim', name: 'dimmy', agent: 'dimensio' });
  const steered = [];
  const g = { sessionId: A, done: false, events: [], subscribers: new Set(), steer: (m) => { steered.push(m.message); return true; } };
  tryStartGen(c2.key, g);
  try {
    const quiet = await deliverFromForeign(c2, who, { from: D, to: A, kind: 'note', text: 'stopped by user', status: 'stopped', fromTitle: 'dim' });
    assert.equal(quiet.ok, true);
    assert.equal(steered.length, 0, '安静条目不插');
    assert.equal(_inbox(c2.key, A).length, 1);
    const r = await deliverFromForeign(c2, who, { from: D, to: A, kind: 'note', text: 'dim done', status: 'done', fromTitle: 'dim' });
    assert.equal(r.ok, true);
    assert.equal(steered.length, 1, '插进正在跑的这一轮');
    assert.match(steered[0], new RegExp(`<note from="${D}" name="dimmy" title="dim" status="done" agent="dimensio" nonce="[0-9a-f]{12}">`));
    assert.equal(_inbox(c2.key, A).length, 0, '插进去之后收件箱清空（攒着的安静条目一起带走）');
  } finally { g.done = true; }
});

test('dimensio 开 Claude 子会话：父子表记 parentAgent；起不来（重放口没就绪）就把登记撤掉', async () => {
  const r = await spawnFromForeign(ctx, { kind: 'admin', user: null }, { parent: E, parentTitle: 'dim parent', title: 'Claude please', prompt: 'review' });
  assert.equal(r.ok, false, '重放口没就绪，开不起来');
  assert.deepEqual([...familyMaps(ctx).parentOf.values()].filter((p) => p === E), [], '没开成的子会话不留登记');
  const bad = await spawnFromForeign(ctx, null, { parent: 'nope', title: 'x', prompt: 'y' });
  assert.equal(bad.ok, false);
});

test('跑着的 dimensio 子会话被移出会话树：收尾的汇报照旧拒收，但开它的那次调用要结案；用户自己聊的通报、别的会话开的调用不结', async () => {
  const r = await spawnChild(ctx, A, { title: 'Ask dimensio', prompt: 'do it', background: 'bg', agent: 'dimensio' });
  const sp = familyLink(ctx, D).call;
  assert.equal(r.ok, true);
  assert.equal(removeFromTree(ctx, D).ok, true);
  const note = { from: D, to: A, kind: 'note', text: 'dim done', status: 'done', call: sp };
  const other = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: B }, to: { agent: 'dimensio', sid: D }, brief: { title: 't', text: 'p' }, receipt: false, state: 'running' });
  assert.equal((await deliverFromForeign(ctx, who, { ...note, notice: true, driver: 'user' })).ok, false);
  assert.equal((await deliverFromForeign(ctx, who, { ...note, call: other.id })).ok, false);
  assert.deepEqual([sp, other.id].map((id) => callById(ctx, id).state), ['running', 'running']);
  assert.equal((await deliverFromForeign(ctx, who, note)).ok, false);
  const c = callById(ctx, sp);
  assert.deepEqual([c.state, c.turns, c.result], ['done', 1, 'dim done']);
  assert.equal(callById(ctx, other.id).state, 'running');
  assert.equal(_inbox('admin', A).length, 0, '不进原父会话的收件箱');
  assert.equal((await deliverFromForeign(ctx, who, { ...note, text: 'again', status: 'failed' })).ok, false);
  assert.equal(callById(ctx, sp).result, 'dim done', '结过的不再动');
});
