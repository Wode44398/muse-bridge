// 「Claude 发起新会话」三档（session-tools.mjs）：直接调 MCP 工具的处理函数，假的重放口代替真的 /api/chat。
//   ask：offer 卡阻塞等用户选（新会话 → 补任务说明再开 / 在这里做 / 不再询问 / 用户发了新消息）；own_initiative 落提议卡；
//   direct：不弹卡直接开，留「已开始」帧，每条用户消息之后的自动名额（默认不限，这里固定成 4）超了退回卡片；会话间消息 / 自动续跑的轮也直接开（12-13）；
//   onRequest：工具表里只有 user_asked；ask / onRequest 档会话间 / 跨会话消息开的轮不能直接开；dismiss_task 各种结局；子会话开自己的 worktree。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setBuiltinLimits } from '../collab/spaces.mjs';
// 12-13 起内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });

const ROOT = mkdtempSync(path.join(tmpdir(), 'stools-root-'));
process.env.BRIDGE_DATA_ROOT = ROOT;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const { makeSessionsMcp, sessionsNudge, childNudge } = await import('./session-tools.mjs');
const F = await import('../runtime/session-family.mjs');
const P = await import('../runtime/session-proposals.mjs');
// 12-13 起「直接开始」档的自动名额默认不限：这里验「到名额」那几条路，先固定成原来的 4 个（不能让 for (i < AUTO_MAX) 遇上 Infinity）
P._setAutoMax(4);
const { pendingQuestions } = await import('../runtime/questions.mjs');
const { setQueueReplayer } = await import('../runtime/claude-queue.mjs');
const { tryStartGen, findGenBySession, isBackgroundSession, markBackgroundSession, clearBackgroundSession } = await import('../runtime/gen.mjs');
const S = await import('../runtime/claude-settings.mjs');
const { listWorktrees } = await import('../claude-worktrees.mjs');

const PARENT = 'aaaaaaaa-0000-4000-8000-000000000001';
const BG = '整体目标是把会话协作对齐官方桌面端：已经定下三档设置（先问我、直接开始、只在我要求时），卡片落在会话目录旁边的台账里。这一块只负责补测试，别动别的文件，做完在汇报开头写清改了哪些文件、跑了哪些命令、还缺什么。';

// 假的重放口：登记一个「在跑」的 gen，startTurn 就认为开起来了；记下每次重放的请求（家族标记里有 cwd / worktree）
let replays = [];
let n = 0;
let failNext = false;   // 下一次重放回 500（模拟没开起来）
setQueueReplayer(async (rq) => {
  if (failNext) { failNext = false; return { status: 500, detail: JSON.stringify({ error: '模拟失败' }) }; }
  replays.push(rq);
  const sid = rq.body.sessionId || rq.family.newSessionId;
  tryStartGen('k' + n, { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family });
  return { status: 200, res: { writableEnded: false, chunks: [] } };
});

let ctx, gen, events;
function setup(policy = 'ask', extra = {}) {
  n++;
  P._resetProposals(); F._resetFamily(); S._resetClaudeSettingsCache();
  replays = [];
  const dir = mkdtempSync(path.join(tmpdir(), 'stools-'));
  ctx = { kind: 'admin', key: 'k' + n, shell: true, dataDir: dir, cwd: dir, claudeProjects: path.join(dir, 'claude-projects.json'), configDir: null, ...extra };
  if (policy !== 'ask') S.setClaudeSettings(ctx, { newSessionPolicy: policy });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
  events = [];
  gen = { sessionId: PARENT, userText: '顺便把登录页的错别字修一下', events, subscribers: new Set(), done: false, abort: new AbortController(), family: null };
  return makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null });
}
const call = (srv, name, args, toolUseId = 'toolu_' + Math.random().toString(16).slice(2, 10)) =>
  srv.instance._registeredTools[name].handler(args, { _meta: { 'claudecode/toolUseId': toolUseId }, signal: gen.abort.signal });
const text = (r) => r.content[0].text;
const ev = (type) => events.filter((e) => e.type === type);
// offer 卡出现后替用户答（等 offer 帧落进 gen.events）
async function answerOffer(choice) {
  for (let i = 0; i < 100 && !ev('offer').length; i++) await new Promise((r) => setTimeout(r, 5));
  const o = ev('offer').at(-1);
  pendingQuestions.get(o.qid).settle({ answers: [], choice });
  return o;
}
beforeEach(() => { replays = []; });

test('ask：offer 只带 title → 卡片阻塞等答；选「新会话」后带 proposal_id 补任务说明才开', async () => {
  const srv = setup('ask');
  const p = call(srv, 'start_session', { initiation: 'offer', title: '修登录页错别字' }, 'toolu_offer1');
  const o = await answerOffer('new_session');
  assert.equal(o.toolUseId, 'toolu_offer1');
  assert.equal(o.asked, '顺便把登录页的错别字修一下');
  const r = await p;
  assert.match(text(r), /用户选了「新会话」/);
  assert.equal(gen.pendingOffer, null);
  const card = P.getProposal(ctx, o.taskId);
  assert.equal(card.status, 'accepted');
  assert.equal(ev('offer_answer')[0].status, 'accepted');
  assert.equal(replays.length, 0);   // 还没开
  // 补任务说明：fresh 背景不够 80 字被拒
  assert.equal((await call(srv, 'start_session', { proposal_id: o.taskId, prompt: '修 `login.svelte` 里的错别字', background: '太短' })).isError, true);
  const r2 = await call(srv, 'start_session', { proposal_id: o.taskId, prompt: '修 `login.svelte` 里的错别字', background: BG });
  assert.match(text(r2), /已在自己的会话里开始/);
  assert.equal(replays.length, 1);
  assert.match(replays[0].body.message, /kind="brief"/);
  const done = P.getProposal(ctx, o.taskId);
  assert.equal(done.status, 'started');
  assert.ok(done.child);
  assert.equal(ev('family_link').at(-1).task, o.taskId);
  assert.equal(F.familyLink(ctx, done.child).task, o.taskId);
});

test('父会话在后台：用户在卡上点过「新会话」的按普通会话开；没人点、助手自己开的跟着在后台', async () => {
  const brief = { prompt: '修 `login.svelte` 里的错别字', background: BG };
  let srv = setup('ask');
  markBackgroundSession(PARENT);
  try {
    const p = call(srv, 'start_session', { initiation: 'offer', title: '修登录页错别字' });
    const o = await answerOffer('new_session');
    await p;
    await call(srv, 'start_session', { proposal_id: o.taskId, ...brief });
    assert.equal(isBackgroundSession(P.getProposal(ctx, o.taskId).child), false, '用户亲手点的');
    srv = setup('direct');
    markBackgroundSession(PARENT);
    const r = await call(srv, 'start_session', { initiation: 'own_initiative', title: '另一件', tldr: '顺手看到的', ...brief });
    const child = /id: ([0-9a-f-]{36})/.exec(text(r))?.[1];
    assert.ok(child, text(r));
    assert.equal(isBackgroundSession(child), true, '助手自己开的');
    clearBackgroundSession(child);
  } finally { clearBackgroundSession(PARENT); }
});

test('ask：在这里做 / 不再询问 / 用户发了新消息 / 超时之外的撤回', async () => {
  let srv = setup('ask');
  let p = call(srv, 'start_session', { initiation: 'offer', title: 'A' });
  await answerOffer('here');
  assert.match(text(await p), /用户选了「在这里做」/);
  // 不再询问：这一次在这里做，之后这个会话的 offer 不再出卡
  p = call(srv, 'start_session', { initiation: 'offer', title: 'B' });
  await answerOffer('mute');
  assert.match(text(await p), /不再询问/);
  const r = await call(srv, 'start_session', { initiation: 'offer', title: 'C' });
  assert.match(text(r), /没有弹卡：用户在这个会话里选过「不再询问」/);
  // 用户没点卡直接发了新消息（chat 路由调 supersedeOffer）
  srv = setup('ask');
  p = call(srv, 'start_session', { initiation: 'offer', title: 'D' });
  for (let i = 0; i < 100 && !gen.pendingOffer; i++) await new Promise((res) => setTimeout(res, 5));
  assert.equal(P.supersedeOffer(gen), true);
  assert.match(text(await p), /用户没点卡，而是发了一条新消息/);
  assert.equal(P.proposalsOf(ctx, PARENT)[0].status, 'superseded');
});

test('ask：卡片菜单「总是新建会话 / 总是在这里做」改 newSessionPolicy 设置', async () => {
  let srv = setup('ask');
  let p = call(srv, 'start_session', { initiation: 'offer', title: 'A' });
  await answerOffer('always_here');
  assert.match(text(await p), /用户选了「在这里做」/);
  assert.equal(S.claudeSetting(ctx, 'newSessionPolicy'), 'onRequest');
  srv = setup('ask');
  p = call(srv, 'start_session', { initiation: 'offer', title: 'B' });
  await answerOffer('always_new');
  assert.match(text(await p), /用户选了「新会话」/);
  assert.equal(S.claudeSetting(ctx, 'newSessionPolicy'), 'direct');
});

test('ask：own_initiative 落提议卡（每轮最多 3 张），用户口头说开 → proposal_id 原样开', async () => {
  const srv = setup('ask');
  assert.equal((await call(srv, 'start_session', { initiation: 'own_initiative', title: 'x' })).isError, true);   // 没有任务说明
  const r = await call(srv, 'start_session', { initiation: 'own_initiative', title: '补单测', prompt: '给 `foo.mjs` 补单测', background: BG, tldr: '刚才改了解析逻辑' });
  const id = text(r).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, id).status, 'pending');
  assert.equal(ev('proposal')[0].proposal.id, id);
  assert.equal(replays.length, 0);
  await call(srv, 'start_session', { initiation: 'own_initiative', title: '二', prompt: 'p', background: BG });
  await call(srv, 'start_session', { initiation: 'own_initiative', title: '三', prompt: 'p', background: BG });
  assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', title: '四', prompt: 'p', background: BG })), /到上限了/);
  const s = await call(srv, 'start_session', { proposal_id: id });
  assert.match(text(s), /已在自己的会话里开始/);
  assert.equal(P.getProposal(ctx, id).status, 'started');
  assert.match(text(await call(srv, 'start_session', { proposal_id: id })), /已经在自己的会话里开始了/);
});

test('dismiss_task：撤回 / 已开始 / 早就不在 / 找不到', async () => {
  const srv = setup('ask');
  const id = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 't', prompt: 'p', background: BG })).match(/task_[0-9a-f]{8}/)[0];
  assert.match(text(await call(srv, 'dismiss_task', { task_id: id, reason: 'fixed here' })), /已撤回/);
  assert.equal(P.getProposal(ctx, id).status, 'dismissed');
  assert.match(text(await call(srv, 'dismiss_task', { task_id: id })), /早就不在了/);
  const id2 = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 't2', prompt: 'p', background: BG })).match(/task_[0-9a-f]{8}/)[0];
  await call(srv, 'start_session', { proposal_id: id2 });
  assert.match(text(await call(srv, 'dismiss_task', { task_id: id2 })), /已经不在等待中/);
  assert.match(text(await call(srv, 'dismiss_task', { task_id: 'task_deadbeef' })), /没有 task_id 为/);
});

test('direct：offer / own_initiative 不弹卡直接开，留「已开始」帧；每条用户消息之后最多 4 个，超了退回卡片', async () => {
  const srv = setup('direct');
  const r = await call(srv, 'start_session', { initiation: 'offer', title: '修错别字', prompt: '修 `login.svelte`', background: BG }, 'toolu_d1');
  assert.match(text(r), /已开出子会话/);
  const link = ev('family_link')[0];
  assert.equal(link.auto, true);
  assert.equal(link.toolUseId, 'toolu_d1');
  const card = P.findByToolUse(ctx, 'toolu_d1');
  assert.equal(card.status, 'started');
  assert.equal(card.auto, true);
  for (let i = 0; i < 3; i++) await call(srv, 'start_session', { initiation: 'own_initiative', title: 'auto' + i, prompt: 'p', background: BG });
  assert.equal(replays.length, 4);
  const over = await call(srv, 'start_session', { initiation: 'own_initiative', title: '第五个', prompt: 'p', background: BG });
  assert.match(text(over), /改成卡片等用户开/);
  assert.equal(replays.length, 4);
  // 用户发话：计数清零
  F.familyTurnStart(ctx, PARENT, null, null);
  assert.equal(P.autoStartCount(ctx, PARENT), 0);
  // direct 档的 offer 没带任务说明：两步走，先记成已选新会话
  const two = await call(srv, 'start_session', { initiation: 'offer', title: '没说明' });
  assert.match(text(two), /直接开始/);
  const tid = text(two).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, tid).status, 'accepted');
});

test('onRequest：工具表只有 user_asked，提示词不提 offer / own_initiative；模型硬调也不开', async () => {
  const srv = setup('onRequest');
  const shape = srv.instance._registeredTools.start_session.inputSchema;
  const keys = Object.keys(shape.def?.shape || shape.shape || {});
  assert.ok(!keys.includes('proposal_id'));
  assert.ok(!keys.includes('tldr'));
  const nudge = sessionsNudge(ctx);
  assert.match(nudge, /只在我要求时/);
  assert.doesNotMatch(nudge, /own_initiative/);
  assert.match(text(await call(srv, 'start_session', { initiation: 'offer', title: 'x' })), /没有弹卡/);
  assert.equal((await call(srv, 'start_session', { initiation: 'own_initiative', title: 'x', prompt: 'p', background: BG })).isError, true);
  assert.match(text(await call(srv, 'start_session', { initiation: 'user_asked', title: '并行跑测试', prompt: 'p', background: BG })), /已开出子会话/);
});

test('会话间 / 跨会话消息开的轮（ask 档）：不能直接开、offer 不出卡、只能提议；子会话提示词说明共用目录的规矩', async () => {
  const srv = setup('ask');
  gen.family = { origin: { kind: 'peer', from: ['uds:x'] } };
  assert.equal((await call(srv, 'start_session', { initiation: 'user_asked', title: 't', prompt: 'p', background: BG })).isError, true);
  assert.match(text(await call(srv, 'start_session', { initiation: 'offer', title: 't', prompt: 'p', background: BG })), /没有弹卡：这一轮不是用户/);
  const r = await call(srv, 'start_session', { initiation: 'own_initiative', title: '提议', prompt: 'p', background: BG });
  assert.match(text(r), /已提议/);
  assert.equal(replays.length, 0);
  assert.match(childNudge({ parent: PARENT, name: 'n', shared: true }), /共用同一个目录/);
  assert.match(childNudge({ parent: PARENT, name: 'n', branch: 'claude/x-1a2b3c' }), /自己的 git worktree/);
});

test('12-13 direct 档：会话间消息 / 组员汇报叫醒的轮和用户在场一视同仁——user_asked / offer / own_initiative / 两步走都直接开', async () => {
  let srv;
  for (const origin of [{ kind: 'peer', from: ['uds:x'] }, { kind: 'inbox', from: ['x'] }]) {
    srv = setup('direct');   // 每种各起一份（同时在跑的上限在测试里是 6）
    gen.family = { origin };
    const before = replays.length;
    assert.match(text(await call(srv, 'start_session', { initiation: 'user_asked', title: 'u', prompt: 'p', background: BG })), /已开出子会话/);
    assert.match(text(await call(srv, 'start_session', { initiation: 'offer', title: 'o', prompt: 'p', background: BG })), /已开出子会话/);
    assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 'w', prompt: 'p', background: BG })), /已开出子会话/);
    const two = await call(srv, 'start_session', { initiation: 'offer', title: '两步走' });
    const id = text(two).match(/task_[0-9a-f]{8}/)[0];
    assert.match(text(await call(srv, 'start_session', { proposal_id: id, prompt: 'p', background: BG })), /已在自己的会话里开始/);
    assert.equal(replays.length - before, 4, origin.kind);
    assert.equal(gen.pendingOffer, undefined, '没弹要等人答的卡');
  }
  // 提议卡（ask 档留下的、用户没点过的）在 direct 档没人在场的轮里也能按 proposal_id 开
  const { proposal: card } = P.addProposal(ctx, { parent: PARENT, kind: 'own', title: '旧卡', prompt: 'p', background: BG });
  assert.match(text(await call(srv, 'start_session', { proposal_id: card.id })), /已在自己的会话里开始/);
});

test('12-13 自动名额默认不限：_setAutoMax(null) 后连开不退回卡片，工具说明不提名额', async () => {
  const { startDesc } = await import('./session-tools.mjs');
  P._setAutoMax(null);
  try {
    assert.equal(P.AUTO_MAX, Infinity);
    assert.doesNotMatch(startDesc('direct'), /At most/);
    assert.match(startDesc('direct'), /When too many sessions are running/);
    const srv = setup('direct');
    for (let i = 0; i < 6; i++) assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 'n' + i, prompt: 'p', background: BG })), /已开出子会话/);
    assert.equal(P.autoStartCount(ctx, PARENT), 6);
  } finally { P._setAutoMax(4); }
  assert.match(startDesc('direct'), /At most 4 sessions/);
});

// —— 审查后补：一次调用只一条卡片记录、没人在场的轮不能开卡、两步走也受自动名额约束 ——
const recordsOf = (toolUseId) => P.proposalsOf(ctx, PARENT).filter((p) => p.toolUseId === toolUseId);

test('direct：同时在跑的到上限 → 退回卡片，同一个 toolUseId 下只有一条 pending 记录', async () => {
  const srv = setup('direct');
  for (let i = 0; i < F._limits.MAX_LIVE; i++) await call(srv, 'start_session', { initiation: 'user_asked', title: 'u' + i, prompt: 'p', background: BG });
  assert.equal(replays.length, F._limits.MAX_LIVE);
  const r = await call(srv, 'start_session', { initiation: 'own_initiative', title: '后续', prompt: 'p', background: BG }, 'toolu_live');
  assert.match(text(r), /同时在跑的会话间任务已到上限.*改成卡片等用户开/);
  const recs = recordsOf('toolu_live');
  assert.equal(recs.length, 1);
  assert.equal(recs[0].status, 'pending');
  assert.equal(recs[0].auto, false);
  assert.equal(P.findByToolUse(ctx, 'toolu_live').id, recs[0].id);
  assert.equal(P.autoStartCount(ctx, PARENT), 0);   // 没开成的不占名额
});

test('direct：几次调用挤在一起撞上同时在跑的上限——每个 toolUseId 仍只有一条记录，没有卡停在「正在开始」', async () => {
  const srv = setup('direct');
  for (let i = 0; i < F._limits.MAX_LIVE - 1; i++) await call(srv, 'start_session', { initiation: 'user_asked', title: 'u' + i, prompt: 'p', background: BG });
  const ids = ['toolu_c1', 'toolu_c2', 'toolu_c3'];
  const rs = await Promise.all(ids.map((id, i) => call(srv, 'start_session', { initiation: 'own_initiative', title: '并发' + i, prompt: 'p', background: BG }, id)));
  for (const id of ids) {
    const recs = recordsOf(id);
    assert.equal(recs.length, 1, id);
    assert.ok(['started', 'pending'].includes(recs[0].status), recs[0].status);
  }
  assert.equal(rs.filter((r) => /已开出子会话/.test(text(r))).length, 1);   // 只剩一个并发位
  assert.equal(P.autoStartCount(ctx, PARENT), 1);
});

test('direct：子会话数到上限 → 不落卡、照实告诉模型（点卡也开不了）', async () => {
  const srv = setup('direct');
  for (let i = 0; i < F._limits.MAX_CHILDREN; i++) F.addLink(ctx, `cccccccc-0000-4000-8000-00000000000${i}`, { parent: PARENT, title: 'c' + i });
  const own = await call(srv, 'start_session', { initiation: 'own_initiative', title: '后续', prompt: 'p', background: BG }, 'toolu_kids1');
  assert.equal(own.isError, true);
  assert.match(text(own), /开不了新会话：此会话的子会话数已达上限（8 个）/);
  const offer = await call(srv, 'start_session', { initiation: 'offer', title: '新任务' }, 'toolu_kids2');
  assert.match(text(offer), /开不了新会话/);
  assert.equal(recordsOf('toolu_kids1').length + recordsOf('toolu_kids2').length, 0);
  assert.equal(gen.pendingOffer, undefined);   // 没弹卡
  assert.equal(replays.length, 0);
});

test('reopenProposal：正要自动开的那条原样退回成卡（offer 带上 qid），20 张上限照样挤最老的', async () => {
  setup('direct');
  for (let i = 0; i < P.MAX_PENDING; i++) P.addProposal(ctx, { parent: PARENT, kind: 'own', title: 'old' + i, prompt: 'p' });
  const { proposal: s } = P.addProposal(ctx, { parent: PARENT, kind: 'own', status: 'starting', auto: true, title: 'auto', prompt: 'p', toolUseId: 'toolu_re' });
  const { proposal: p, displaced } = P.reopenProposal(ctx, s.id);
  assert.equal(p.id, s.id);
  assert.equal(p.status, 'pending');
  assert.equal(p.auto, false);
  assert.ok(p.expiresAt > Date.now());
  assert.equal(displaced.length, 1);
  assert.equal(displaced[0].title, 'old0');
  assert.equal(P.pendingOf(ctx, PARENT).length, P.MAX_PENDING);
  const { proposal: o } = P.addProposal(ctx, { parent: PARENT, kind: 'offer', status: 'starting', auto: true, title: 'o', toolUseId: 'toolu_re2' });
  const r = P.reopenProposal(ctx, o.id, { qid: 'of-abc', asked: '原话' }).proposal;
  assert.equal(r.status, 'pending');
  assert.equal(r.qid, 'of-abc');
  assert.equal(r.expiresAt, 0);
});

test('没人在场的轮（会话间 / 跨会话消息、自动续跑）：带 proposal_id 也只开用户批准过的', async () => {
  const srv = setup('ask');
  const id = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: '补单测', prompt: 'p', background: BG })).match(/task_[0-9a-f]{8}/)[0];
  gen.family = { origin: { kind: 'peer', from: ['uds:x'] } };
  const r = await call(srv, 'start_session', { proposal_id: id });
  assert.equal(r.isError, true);
  assert.match(text(r), /这一轮不是用户在这里发起的/);
  assert.equal(P.getProposal(ctx, id).status, 'pending');
  assert.equal(replays.length, 0);
  // offer 卡上用户点过「新会话」（accepted）：补说明那次即使落在自动续的轮里也照开
  gen.family = null;
  const p = call(srv, 'start_session', { initiation: 'offer', title: '修错别字' });
  const o = await answerOffer('new_session');
  await p;
  gen.family = { origin: { kind: 'inbox', from: ['x'] } };
  assert.match(text(await call(srv, 'start_session', { proposal_id: o.taskId, prompt: '修 `a`', background: BG })), /已在自己的会话里开始/);
  // 没作答 / 没开成的卡同样要等用户
  P.updateProposal(ctx, id, { status: 'start_failed', reason: 'x' });
  assert.equal((await call(srv, 'start_session', { proposal_id: id })).isError, true);
});

test('direct：offer 不带说明的两步走也算进「每条用户消息之后最多自动开 4 个」，超了退回问用户', async () => {
  const srv = setup('direct');
  for (let i = 0; i < P.AUTO_MAX; i++) {
    const tid = text(await call(srv, 'start_session', { initiation: 'offer', title: '任务' + i })).match(/task_[0-9a-f]{8}/)[0];
    assert.match(text(await call(srv, 'start_session', { proposal_id: tid, prompt: 'p', background: BG })), /已在自己的会话里开始/);
  }
  assert.equal(replays.length, P.AUTO_MAX);
  assert.equal(P.autoStartCount(ctx, PARENT), P.AUTO_MAX);
  // 第五个：不再记成「已选新会话」，而是出卡问用户
  const p = call(srv, 'start_session', { initiation: 'offer', title: '第五个' }, 'toolu_5th');
  const o = await answerOffer('here');
  assert.equal(o.toolUseId, 'toolu_5th');
  assert.match(text(await p), /用户选了「在这里做」/);
  assert.equal(recordsOf('toolu_5th').length, 1);
  assert.equal(replays.length, P.AUTO_MAX);
});

test('onRequest：dismiss_task 的说明里也不出现 offer / own_initiative', async () => {
  const srv = setup('onRequest');
  const d = srv.instance._registeredTools.dismiss_task.description;
  assert.doesNotMatch(d, /own_initiative|offer/);
  const srv2 = setup('ask');
  assert.match(srv2.instance._registeredTools.dismiss_task.description, /own_initiative/);
});

test('use_worktree：子会话开自己的 worktree（分支前缀读设置、名字用 branch_name），fresh 背景里写清', async () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'stools-repo-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, windowsHide: true }).toString().trim();
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(repo, 'src'));
  writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-q', '-m', 'init');
  const srv = setup('ask', { cwd: repo });
  S.setClaudeSettings(ctx, { branchPrefix: 'bot' });
  assert.equal((await call(srv, 'start_session', { initiation: 'user_asked', title: 't', prompt: 'p', context: 'fork', use_worktree: true })).isError, true);   // fork 不收 use_worktree
  const r = await call(srv, 'start_session', { initiation: 'user_asked', title: '拆分解析器', prompt: '把 `parse` 拆出去', background: BG, use_worktree: true, branch_name: 'split-parser' });
  assert.match(text(r), /自己的 worktree 里干活（分支 bot\/split-parser-[0-9a-f]{6}，从 main 切出/);
  const fam = replays[0].family;
  assert.match(fam.worktree.branch, /^bot\/split-parser-[0-9a-f]{6}$/);
  assert.ok(existsSync(path.join(fam.cwd, 'src', 'a.txt')));
  assert.equal(path.basename(path.dirname(fam.cwd)), 'worktrees');
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main');   // 父会话的检出没动
  // 不开 worktree（默认：父会话不在 worktree 里）→ 共用目录，子会话的链接记 shared
  const r2 = await call(srv, 'start_session', { initiation: 'user_asked', title: '只读调查', prompt: 'p', background: BG });
  assert.match(text(r2), /同一个目录/);
  assert.equal(replays[1].family.cwd, repo);
  const kid = replays[1].family.newSessionId;
  assert.equal(F.familyLink(ctx, kid).shared, true);
  assert.ok(findGenBySession(ctx.key, kid));
  // 切好 worktree 后没开起来：worktree、分支、<claude-projects>-worktrees.json 里那条登记一并收掉
  const before = listWorktrees(ctx.claudeProjects).length;
  failNext = true;
  const bad = await call(srv, 'start_session', { initiation: 'user_asked', title: '开不起来', prompt: 'p', background: BG, use_worktree: true, branch_name: 'doomed' });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /模拟失败/);
  assert.equal(listWorktrees(ctx.claudeProjects).length, before);
  assert.doesNotMatch(git('branch', '--list', 'bot/doomed-*'), /doomed/);
});

// —— 审查修复（10-21）——
test('offer 选了新会话、这一轮没补说明就收工：收尾落成「未作答」（不再一直闪「正在写任务说明」），之后还能带 proposal_id 开', async () => {
  const srv = setup('ask');
  const p = call(srv, 'start_session', { initiation: 'offer', title: '修错别字' });
  const o = await answerOffer('new_session');
  await p;
  assert.equal(P.getProposal(ctx, o.taskId).status, 'accepted');
  assert.ok(gen.acceptedOffers.has(o.taskId));
  F.familyTurnEnded(ctx, gen);   // 这一轮收尾（用户点了停止 / 说明被打回后放弃 / 撞额度…）
  const n = P.getProposal(ctx, o.taskId);
  assert.equal(n.status, 'unanswered');
  assert.equal(n.reason, 'brief_never_came');
  // 下一轮用户说「开吧」：照样能补说明开起来
  gen = { ...gen, acceptedOffers: undefined, events };
  assert.match(text(await call(srv, 'start_session', { proposal_id: o.taskId, prompt: '修 `a`', background: BG })), /已在自己的会话里开始/);
  // 「直接开始」档两步走没补说明：先占的自动名额还回去
  const srv2 = setup('direct');
  const tid = text(await call(srv2, 'start_session', { initiation: 'offer', title: '没说明' })).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.autoStartCount(ctx, PARENT), 1);
  F.familyTurnEnded(ctx, gen);
  assert.equal(P.getProposal(ctx, tid).status, 'unanswered');
  assert.equal(P.autoStartCount(ctx, PARENT), 0);
});

test('额度重置后的自动续跑（gen.autoTurn）当没人在场：ask 档不能直接开、offer 不出卡；direct 档照开（12-13），也不清「每条用户消息之后」的计数', async () => {
  let srv = setup('ask');
  gen.autoTurn = true;
  assert.equal((await call(srv, 'start_session', { initiation: 'user_asked', title: 't', prompt: 'p', background: BG })).isError, true);
  assert.match(text(await call(srv, 'start_session', { initiation: 'offer', title: 't', prompt: 'p', background: BG })), /没有弹卡：这一轮不是用户/);
  assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', title: '提议', prompt: 'p', background: BG })), /已提议/);
  assert.equal(replays.length, 0);
  srv = setup('direct');
  await call(srv, 'start_session', { initiation: 'own_initiative', title: '一', prompt: 'p', background: BG });
  assert.equal(P.autoStartCount(ctx, PARENT), 1);
  gen.autoTurn = true;
  F.familyTurnStart(ctx, PARENT, null, null, { auto: true });
  assert.equal(P.autoStartCount(ctx, PARENT), 1);   // 自动续跑不算用户发话
  assert.match(text(await call(srv, 'start_session', { initiation: 'user_asked', title: 't', prompt: 'p', background: BG })), /已开出子会话/);
  assert.match(text(await call(srv, 'start_session', { initiation: 'offer', title: 't2', prompt: 'p', background: BG })), /已开出子会话/);
  assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 't3', prompt: 'p', background: BG })), /已开出子会话/);
  assert.equal(replays.length, 4);
  assert.equal(P.autoStartCount(ctx, PARENT), 3);   // user_asked 不占自动名额
  F.familyTurnStart(ctx, PARENT, null, null);   // 用户真的发话了
  assert.equal(P.autoStartCount(ctx, PARENT), 0);
});

test('子会话提示词随档位：「只在我要求时」不叫它用 own_initiative 提议', () => {
  const link = { parent: PARENT, name: 'n', shared: true };
  assert.match(childNudge(link, 'ask'), /own_initiative/);
  assert.match(childNudge(link, 'direct'), /own_initiative/);
  assert.doesNotMatch(childNudge(link, 'onRequest'), /own_initiative/);
  assert.match(childNudge(link, 'onRequest'), /不要主动另开会话/);
});

test('提议卡落卡时就定下 use_worktree：省略 = 这个会话在 worktree 里就开自己的；fork 留空', async () => {
  let srv = setup('ask', { worktree: { cwd: 'C:/x/.claude/worktrees/a-123456', branch: 'claude/a-123456' } });
  let id = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 'wt', prompt: 'p', background: BG })).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, id).useWorktree, true);
  id = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 'shared', prompt: 'p', background: BG, use_worktree: false })).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, id).useWorktree, false);
  id = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 'fork', prompt: 'p', context: 'fork' })).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, id).useWorktree, null);
  srv = setup('ask');
  id = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: 'plain', prompt: 'p', background: BG })).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, id).useWorktree, false);
});

test('start_session 的说明不超过常驻工具的 4096 个字符；各参数怎么填写在参数自己的 describe 里', async () => {
  // CLI 对常驻工具的说明只留前 4096 个字符、多出来的不报错直接丢。说明不随运行模式插件、dimensio 开关、名额变长
  const { startDesc, START_DESC_MAX } = await import('./session-tools.mjs');
  for (const policy of ['ask', 'direct', 'onRequest']) {
    for (const n of [4, 99]) assert.ok(startDesc(policy, n).length <= START_DESC_MAX, `${policy} 档 ${startDesc(policy, n).length} 个字符`);
  }
  for (const policy of ['ask', 'direct']) {
    const t = setup(policy).instance._registeredTools.start_session;
    assert.ok(t.description.length <= START_DESC_MAX, `${policy} 档 ${t.description.length} 个字符`);
    assert.doesNotMatch(t.description, /use_worktree|UTF-8 or GBK/);   // 参数清单不在正文里再列一遍
    const shape = t.inputSchema.def?.shape || t.inputSchema.shape || {};
    assert.match(shape.use_worktree.description, /branch tip \(commit first\)/);
    assert.match(shape.files.description, /UTF-8 or GBK/);
    assert.match(shape.project.description, /CLAUDE\.md and memory/);
    assert.match(shape.context.description, /copy of this conversation/);
  }
});

test('start_session 的 model 参数说明随「发起新会话」范围变：开着才写 auto:<档>，关着只说 id、不再写 cheaper；项目协调者省略 = auto:normal；说明正文不受影响', async () => {
  // 12-04：原先系统提示里另拼一句 SESSION_AUTO_LINE，参数说明却写「cheaper model id」，两处说法不一致；现在只写在参数说明里
  const D = await import('../runtime/dispatch-policy.mjs');
  const { START_DESC_MAX } = await import('./session-tools.mjs');
  const modelDesc = (srv) => { const sh = srv.instance._registeredTools.start_session.inputSchema; return (sh.def?.shape || sh.shape).model.description; };
  const AUTO = /auto:top \/ auto:hard \/ auto:normal \/ auto:light \(hardest \/ hard \/ routine \/ mechanical work; bridge turns it into a concrete model and reasoning effort/;
  for (const policy of ['ask', 'direct']) {
    const srv = setup(policy);
    D._resetPolicyForTests();
    const off = modelDesc(srv);                                             // 默认 session 范围关
    assert.doesNotMatch(off, /auto:|cheaper/i);
    assert.match(off, /full model id[^.]*\. Omit to inherit this session's model\.$/);
    // 显式传 autoTiers（Claude 分页由 plan.mjs 传，进 warmSig）压过现读的策略
    const forced = makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, autoTiers: true });
    assert.match(modelDesc(forced), AUTO);
    // 不传就按这一刻的策略现算，门槛同 autoTarget：总开关 + session 范围
    D.updatePolicy(ctx, { scope: { session: true } });
    const on = makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null });
    assert.match(modelDesc(on), AUTO);
    assert.match(modelDesc(on), /Omit to inherit this session's model\.$/);
    assert.doesNotMatch(modelDesc(makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, autoTiers: false })), /auto:/);
    // 项目协调者：范围开着时不写 model 实际按 auto:normal 开（spawnInner、THREAD_PICK_AUTO 同一说法），结尾不能再写「继承本会话」；
    // 范围关着时 autoTarget 不换名，协调者照旧继承自己的模型
    const coordOn = modelDesc(makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, project: { policy }, autoTiers: true }));
    assert.match(coordOn, AUTO);
    assert.match(coordOn, /\. Omit = auto:normal\.$/);
    assert.doesNotMatch(coordOn, /inherit/);
    const coordOff = modelDesc(makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, project: { policy }, autoTiers: false }));
    assert.match(coordOff, /\. Omit to inherit this session's model\.$/);
    D.updatePolicy(ctx, { enabled: false });
    assert.doesNotMatch(modelDesc(makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null })), /auto:/);
    // 参数说明不占常驻工具说明的 4096 上限：正文两种都一样长
    assert.equal(on.instance._registeredTools.start_session.description, srv.instance._registeredTools.start_session.description);
    assert.ok(on.instance._registeredTools.start_session.description.length <= START_DESC_MAX);
    D._resetPolicyForTests();
  }
});

test('start_session 常驻（不藏在 ToolSearch 后面）：先问我 / 直接开始档常驻，「只在我要求时」档照旧延迟加载', () => {
  // 10-21 真模型抽查（sonnet-5-5 / effort low）：工具藏在 ToolSearch 后面时，用户提了无关的大活也不 offer，常驻后照规矩弹卡
  const meta = (srv) => (srv.instance._registeredTools.start_session._meta || {})['anthropic/alwaysLoad'];
  assert.equal(meta(setup('ask')), true);
  assert.equal(meta(setup('direct')), true);
  assert.notEqual(meta(setup('onRequest')), true);
  // 直接开始档的说明：无关新任务不在这里做、直接开到新会话
  const d = setup('direct').instance._registeredTools.start_session.description;
  assert.match(d, /do NOT do it here/);
});

test('父会话名称：不拿首条提问原文当标题（里面的指令会被子会话当约束）；有 ai-title 用它，没有就用中性写法', async () => {
  const cfg = mkdtempSync(path.join(tmpdir(), 'stools-cfg-'));
  const srv = setup('ask', { configDir: cfg });
  const { sessionsDir } = await import('../runtime/paths.mjs');
  const dir = sessionsDir(ctx.cwd, cfg);
  mkdirSync(dir, { recursive: true });
  const ask = '审查一下 calc.py 里每个函数有没有 bug，只告诉我结论，这一轮别改任何文件。';
  const line = (o) => JSON.stringify(o) + '\n';
  writeFileSync(path.join(dir, PARENT + '.jsonl'), line({ type: 'user', sessionId: PARENT, uuid: 'u1', message: { role: 'user', content: ask } }) + line({ type: 'assistant', sessionId: PARENT, uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] } }));
  await call(srv, 'start_session', { initiation: 'user_asked', title: '补测试', prompt: '给 calc.py 补测试', background: BG });
  const kid = replays.at(-1).family.newSessionId;
  const link = F.familyLink(ctx, kid);
  assert.ok(!String(link.parentTitle).includes('别改任何文件'), `parentTitle 不该是首条提问原文：${link.parentTitle}`);
  assert.doesNotMatch(replays.at(-1).body.message, /title="[^"]*别改任何文件/);
  assert.match(childNudge(link), new RegExp(`「${PARENT.slice(0, 8)}」`));
  assert.match(childNudge(link), /不是给你的要求/);
  // 有 ai-title（侧栏显示的那个）就用它
  writeFileSync(path.join(dir, PARENT + '.jsonl'), line({ type: 'ai-title', aiTitle: 'calc.py 函数缺陷审查', sessionId: PARENT }), { flag: 'a' });
  await call(srv, 'start_session', { initiation: 'user_asked', title: '补类型标注', prompt: '补类型标注', background: BG });
  const kid2 = replays.at(-1).family.newSessionId;
  assert.equal(F.familyLink(ctx, kid2).parentTitle, 'calc.py 函数缺陷审查');
  const { rmSync } = await import('node:fs');
  rmSync(cfg, { recursive: true, force: true });
});
test('project：子会话开到别的项目（cwd / 项目 id 进重放），父子关系照常登记，收工照样把汇报放进父会话收件箱', async () => {
  const srv = setup('ask');
  const CP = await import('../claude-projects.mjs');
  const other = mkdtempSync(path.join(tmpdir(), 'stools-other-'));
  const proj = CP.createProject(ctx.claudeProjects, ctx, { path: other });
  const label = path.basename(other);
  // 认不出的项目：报错并列出能用的
  const bad = await call(srv, 'start_session', { initiation: 'user_asked', title: 't', prompt: 'p', background: BG, project: '没有这个项目' });
  assert.equal(bad.isError, true);
  assert.match(text(bad), new RegExp('能用的项目：.*' + label));
  // fork 不收 project
  assert.equal((await call(srv, 'start_session', { initiation: 'user_asked', title: 't', prompt: 'p', context: 'fork', project: proj.id })).isError, true);
  assert.equal(replays.length, 0);
  // 按名字（不分大小写）开
  const r = await call(srv, 'start_session', { initiation: 'user_asked', title: '去别的项目跑测试', prompt: '跑 `npm test`', background: BG, project: label.toUpperCase() });
  assert.match(text(r), new RegExp('项目「' + label + '」'));
  const fam = replays[0].family;
  assert.equal(fam.cwd, CP.authorizeProjectPath(ctx, other));
  assert.equal(fam.projectId, proj.id);
  assert.equal(fam.worktree, null);
  const kid = fam.newSessionId;
  const link = F.familyLink(ctx, kid);
  assert.equal(link.parent, PARENT);
  assert.equal(link.projectId, proj.id);
  assert.notEqual(link.shared, true);
  assert.match(childNudge(link), /父会话在别的项目里/);
  // list_sessions 列出子会话和能用的项目
  const ls = text(await call(srv, 'list_sessions', {}));
  assert.match(ls, /\[child\] 去别的项目跑测试/);
  assert.match(ls, new RegExp('- ' + label + ' — id: ' + proj.id));
  // 子会话这一轮收工 → 父会话收件箱里有汇报
  const kg = findGenBySession(ctx.key, kid);
  kg.events.push({ type: 'done', result: '测试全过了' });
  kg.done = true;
  F.familyTurnEnded(ctx, kg);
  const box = F._inbox(ctx.key, PARENT);
  assert.equal(box.length, 1);
  assert.equal(box[0].kind, 'note');
  assert.equal(box[0].from, kid);
  assert.equal(box[0].text, '测试全过了');
  // 提议卡记下项目，点卡开的时候照样开到那里
  const own = await call(srv, 'start_session', { initiation: 'own_initiative', title: '顺手修 lint', prompt: 'p', background: BG, project: proj.id });
  const tid = text(own).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, tid).project, proj.id);
  assert.match(text(await call(srv, 'start_session', { proposal_id: tid })), /已在自己的会话里开始/);
  assert.equal(replays.at(-1).family.projectId, proj.id);
});

test('项目对话：start_session 能给讨论串单独定档位（12-13 起普通会话也有这个参数）；停下 / 标已解决 / 查 PR 只认自己开的讨论串', async () => {
  setup('direct');
  const srv = makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, project: { policy: 'direct' } });
  const keysOf = (x) => { const sh = x.instance._registeredTools.start_session.inputSchema; return Object.keys(sh.def?.shape || sh.shape || {}); };
  assert.ok(keysOf(srv).includes('effort'));
  for (const n of ['stop_session', 'mark_resolved', 'pr_status']) assert.ok(srv.instance._registeredTools[n], n);
  const plain = setup('direct');
  // 12-13：停下子会话普通会话也有（用户叫停时主 agent 要能停自己开的子会话）；标已解决、查 PR 仍只在项目对话
  assert.ok(plain.instance._registeredTools.stop_session);
  assert.doesNotMatch(plain.instance._registeredTools.stop_session.description, /thread/i);
  for (const n of ['mark_resolved', 'pr_status']) assert.equal(plain.instance._registeredTools[n], undefined, n);
  assert.ok(keysOf(plain).includes('effort'));   // 12-13：普通会话开 Claude 子会话也能定档位
  // 定档位：直接开（offer 带完整说明）
  const srv2 = makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, project: { policy: 'direct' } });
  const r = await call(srv2, 'start_session', { initiation: 'offer', title: '改个错别字', prompt: '修 login.svelte 的错别字', background: BG, effort: 'low', use_worktree: false });
  assert.match(text(r), /已开出子会话/);
  assert.equal(replays.at(-1).body.effort, 'low');
  const kid = replays.at(-1).family.newSessionId;
  // 乱写的档位不收（按项目设置走）
  await call(srv2, 'start_session', { initiation: 'offer', title: '再改一个', prompt: 'p', background: BG, effort: 'high; rm -rf', use_worktree: false });
  assert.notEqual(replays.at(-1).body.effort, 'high; rm -rf');
  // 提议卡记下档位，点卡开时带上
  const own = await call(makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, project: { policy: 'ask' } }), 'start_session', { initiation: 'own_initiative', title: '顺手补测试', prompt: 'p', background: BG, effort: 'max', use_worktree: false });
  const tid = text(own).match(/task_[0-9a-f]{8}/)[0];
  assert.equal(P.getProposal(ctx, tid).effort, 'max');
  // 停下：在跑的停掉，没在跑的照实说，别人的不认
  const g = findGenBySession(ctx.key, kid);
  g.abort = new AbortController();
  assert.match(text(await call(srv2, 'stop_session', { to: kid })), /已停下/);
  assert.equal(g.abort.signal.aborted, true);
  g.done = true;
  assert.match(text(await call(srv2, 'stop_session', { to: kid })), /没在跑/);
  assert.equal((await call(srv2, 'stop_session', { to: 'bbbbbbbb-0000-4000-8000-00000000ffff' })).isError, true);
  // 标已解决 / 重新打开；list_sessions 里看得到
  assert.match(text(await call(srv2, 'mark_resolved', { to: kid })), /已解决/);
  const { projectState } = await import('../runtime/project-mode.mjs');
  assert.equal(projectState(ctx, PARENT).resolved[kid], true);
  assert.match(text(await call(srv2, 'list_sessions', {})), /已标为已解决/);
  await call(srv2, 'mark_resolved', { to: kid, resolved: false });
  assert.equal(projectState(ctx, PARENT).resolved[kid], false);
  // 查 PR：测试身份没有 gh，照实回「不可用 / 没绑定」，带上讨论串名
  const pr = JSON.parse(text(await call(srv2, 'pr_status', { to: kid })));
  assert.equal(pr.thread, '改个错别字');
  assert.equal(pr.bound, false);
});

test('auto:<档>（发起新会话范围）：落到的档位没写 → 子会话清掉从父会话抄来的推理强度（本项目 / 别的项目都一样）；项目讨论串同样清档、没写 model 按 auto:normal；只解析不记「最近一次实际落到」', async () => {
  const { recordChatPrefs } = await import('../runtime/chat-prefs.mjs');
  const D = await import('../runtime/dispatch-policy.mjs');
  const R = await import('../runtime/model-ratings.mjs');
  const { HOST_OWNER } = await import('../runtime/principal.mjs');
  const CP = await import('../claude-projects.mjs');
  const srv = setup('ask');
  D._resetPolicyForTests();
  recordChatPrefs(ctx, PARENT, { model: 'claude-opus-5-5', effort: 'max' });
  D.updatePolicy(ctx, { scope: { session: true } });
  D.notePolicyOwner(HOST_OWNER, ctx);
  // 先按默认阶梯记一次「最近一次实际落到」（上游代理真换名时就是这么记的）
  const first = R.resolveAuto('auto:light', HOST_OWNER, { official: true });
  assert.ok(first && first.kind === 'claude' && first.effort, '默认阶梯的机械档该落到带档位的 Claude 模型');
  const servedBefore = R.autoServed('auto:light', HOST_OWNER, { official: true });
  D.saveStrategy(ctx, { id: 's-00000000', overrides: { light: { model: 'haiku', effort: '' } } });
  const noEffort = (b) => { assert.match(b.model, /^claude-haiku-/); assert.equal(Object.hasOwn(b, 'effort'), false, `不该沿用父会话的 max：${b.effort}`); };
  // 本项目里开（spawnChildNow）
  await call(srv, 'start_session', { initiation: 'user_asked', title: '跑格式化', prompt: '把 a.js 格式化一下', background: BG, model: 'auto:light', use_worktree: false });
  noEffort(replays.at(-1).body);
  // 开到别的项目（spawnAway）
  const other = mkdtempSync(path.join(tmpdir(), 'stools-auto-'));
  const proj = CP.createProject(ctx.claudeProjects, ctx, { path: other });
  await call(srv, 'start_session', { initiation: 'user_asked', title: '去别处格式化', prompt: 'p', background: BG, model: 'auto:light', project: proj.id });
  assert.equal(replays.at(-1).family.projectId, proj.id);
  noEffort(replays.at(-1).body);
  // 开会话只解析、不覆盖子页上「最近一次实际落到」
  assert.deepEqual(R.autoServed('auto:light', HOST_OWNER, { official: true }), servedBefore);
  // 档位写了的照写；没用 auto 的照旧跟父会话
  D.saveStrategy(ctx, { id: 's-00000000', overrides: { light: { model: 'haiku', effort: 'low' } } });
  await call(srv, 'start_session', { initiation: 'user_asked', title: '再格式化', prompt: 'p', background: BG, model: 'auto:light', use_worktree: false });
  assert.equal(replays.at(-1).body.effort, 'low');
  await call(srv, 'start_session', { initiation: 'user_asked', title: '照常开', prompt: 'p', background: BG, use_worktree: false });
  assert.equal(replays.at(-1).body.effort, 'max');
  // 项目讨论串（12-04 起没有定死的讨论串档位）：auto:<档> 没定档位同样清档，不沿用协调者的 low
  D.saveStrategy(ctx, { id: 's-00000000', overrides: { light: { model: 'haiku', effort: '' } } });
  const SID = 'aaaaaaaa-0000-4000-8000-0000000000aa';
  recordChatPrefs(ctx, SID, { model: 'claude-opus-5-5', effort: 'low', shape: 'project' });
  gen.sessionId = SID;
  const coord = makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, project: { policy: 'direct' } });
  await call(coord, 'start_session', { initiation: 'user_asked', title: '讨论串', prompt: 'p', background: BG, model: 'auto:light', use_worktree: false });
  noEffort(replays.at(-1).body);
  // 前面开的都算还在跑：收掉，别撞同时在跑的上限
  const settle = () => { for (const r of replays) { const g = r.family && findGenBySession(ctx.key, r.family.newSessionId); if (g) g.done = true; } };
  settle();
  // 协调者没写 model：发起新会话范围开着 → 按 auto:normal 落；协调者给的 effort 压过档位
  D.saveStrategy(ctx, { id: 's-00000000', overrides: { normal: { model: 'sonnet', effort: 'medium' } } });
  await call(coord, 'start_session', { initiation: 'user_asked', title: '讨论串二', prompt: 'p', background: BG, use_worktree: false });
  assert.match(replays.at(-1).body.model, /^claude-sonnet-/);
  assert.equal(replays.at(-1).body.effort, 'medium');
  settle();
  await call(coord, 'start_session', { initiation: 'user_asked', title: '讨论串三', prompt: 'p', background: BG, effort: 'xhigh', use_worktree: false });
  assert.match(replays.at(-1).body.model, /^claude-sonnet-/);
  assert.equal(replays.at(-1).body.effort, 'xhigh');
  // 范围关了：没写就跟协调者
  settle();
  D.updatePolicy(ctx, { scope: { session: false } });
  await call(coord, 'start_session', { initiation: 'user_asked', title: '讨论串四', prompt: 'p', background: BG, use_worktree: false });
  assert.equal(replays.at(-1).body.model, 'claude-opus-5-5');
  assert.equal(replays.at(-1).body.effort, 'low');
});

test('父会话开着 Ultracode：start_session 开出的子会话（本项目 / 别的项目）照抄模型与档位，但不带 Ultracode', async () => {
  const { recordChatPrefs } = await import('../runtime/chat-prefs.mjs');
  const D = await import('../runtime/dispatch-policy.mjs');
  const CP = await import('../claude-projects.mjs');
  const srv = setup('ask');
  D._resetPolicyForTests();
  D.updatePolicy(ctx, { scope: { session: false } });
  recordChatPrefs(ctx, PARENT, { model: 'claude-opus-5-5', effort: 'high', ultracode: true });
  const check = (b) => {
    assert.equal(b.model, 'claude-opus-5-5');
    assert.equal(b.effort, 'high');
    assert.equal(Object.hasOwn(b, 'ultracode'), false, '子会话不该沿用父会话的 Ultracode');
  };
  await call(srv, 'start_session', { initiation: 'user_asked', title: '组员甲', prompt: 'p', background: BG, use_worktree: false });
  check(replays.at(-1).body);
  const other = mkdtempSync(path.join(tmpdir(), 'stools-uc-'));
  const proj = CP.createProject(ctx.claudeProjects, ctx, { path: other });
  await call(srv, 'start_session', { initiation: 'user_asked', title: '组员乙', prompt: 'p', background: BG, project: proj.id });
  assert.equal(replays.at(-1).family.projectId, proj.id);
  check(replays.at(-1).body);
});

// —— 全 agent 协作第 3 期 S5d：Claude 的会话工具接入协作内核 ——
const { registerCollabDriver } = await import('../collab/drivers.mjs');
const SP = await import('../collab/spaces.mjs');
const CALLS = await import('../collab/calls.mjs');
const TA = await import('../runtime/tool-approvals.mjs');
const { collabAskHit } = await import('./session-tools.mjs');
SP._setPluginStoreFile(path.join(ROOT, 'no-plugin-store.json'));   // 别把本机旧协作插件的文件夹导进来

const uid = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
let fakeSeq = 0;
// 内存里的假驱动（有写侧 = 能当派活目标）；calls 记下 spawn / deliver / stop
function fakeDriver(agent, label, { hint = '', stop = true, cwdOf = () => '', runs = () => [] } = {}) {
  const d = {
    agent, label, hint, calls: [],
    live: () => runs(), projects: () => [], sessionCwd: (c, sid) => cwdOf(sid),
    caps: { steer: true, stop, ownInbox: false },
    available: () => true,
    state: () => 'idle', title: () => '',
    report: async (c, sid) => `${label} 的回复：${sid}`,
    spawn: async (c, req) => { d.calls.push(['spawn', req]); return { ok: true, id: uid(900 + ++fakeSeq), title: req.title }; },
    deliver: async (c, sid, text, opts) => { d.calls.push(['deliver', sid, text, opts]); return { ok: true, how: 'woke' }; },
    ...(stop ? { stop: async (c, sid) => { d.calls.push(['stop', sid]); return { ok: true, wasRunning: true }; } } : {}),
  };
  return d;
}
function withDrivers(list) {
  const offs = list.map((d) => registerCollabDriver(d));
  return () => { for (const off of offs) off(); };
}
const shapeOf = (srv) => { const sh = srv.instance._registeredTools.start_session.inputSchema; return sh.def?.shape || sh.shape || {}; };
const space = (on, extra = {}) => SP.setSpace(ctx, { path: ctx.cwd, on, ...extra });

test('跨 agent：agent 枚举来自登记表，参数说明按登记表现拼每家的名字与特长；start_session 说明正文不变、不超 4096', async (t) => {
  const plain = setup('ask');
  assert.equal(shapeOf(plain).agent, undefined, '没有别家能派时不多这个参数');
  const desc0 = plain.instance._registeredTools.start_session.description;
  const off = withDrivers([fakeDriver('agy', 'Antigravity', { hint: '擅长读网页、操作浏览器' }), fakeDriver('codex', 'Codex')]);
  t.after(off);
  for (const policy of ['ask', 'direct']) {
    const srv = setup(policy);
    const a = shapeOf(srv).agent;
    assert.deepEqual(a.unwrap().options, ['claude', 'agy', 'codex']);
    assert.match(a.description, /"agy" = Antigravity \(擅长读网页、操作浏览器\)/);
    assert.match(a.description, /"codex" = Codex/);
    assert.match(a.description, policy === 'direct' ? /any initiation/ : /initiation "user_asked"/);
    assert.match(a.description, /no mode \/ files \/ use_worktree/);
    const d = srv.instance._registeredTools.start_session.description;
    assert.ok(d.length <= 4096);
    if (policy === 'ask') assert.equal(d, desc0, '登记表只进参数说明，不改说明正文');
  }
});

test('跨 agent 开会话：user_asked 开到别家（链接 / family_link 带 agent、model 原样交给那一家）；不收 mode / files / use_worktree / fork；proposal_id 不收别家', async (t) => {
  const agy = fakeDriver('agy', 'Antigravity');
  t.after(withDrivers([agy]));
  const srv = setup('ask');
  const base = { initiation: 'user_asked', agent: 'agy', title: '查网页', prompt: '看看 example.com 首页写了什么', background: BG };
  assert.match(text(await call(srv, 'start_session', { ...base, use_worktree: true })), /agent "agy" 不收 use_worktree/);
  assert.match(text(await call(srv, 'start_session', { ...base, context: 'fork' })), /只能 context:"fresh"：Antigravity 会话/);
  assert.match(text(await call(srv, 'start_session', { ...base, files: ['a.txt'] })), /不收 mode \/ files/);
  assert.equal(agy.calls.length, 0);
  const r = await call(srv, 'start_session', { ...base, model: 'gemini-9-pro' }, 'toolu_x1');
  assert.equal(r.isError, undefined, text(r));
  assert.match(text(r), /它是 Antigravity 会话（bridge 里的另一个 agent），在 Antigravity 页的侧栏里/);
  assert.match(text(r), /调用号是 call_[0-9a-f]{8}/);
  const [, req] = agy.calls[0];
  assert.equal(req.model, 'gemini-9-pro', '别家的型号名原样交过去（不按 Claude 白名单滤掉）');
  assert.equal(req.prompt, base.prompt);
  const link = ev('family_link').at(-1);
  assert.equal(link.agent, 'agy');
  assert.equal(link.toolUseId, 'toolu_x1');
  assert.equal(F.familyLink(ctx, link.child).agent, 'agy');
  assert.equal(replays.length, 0, '没开 Claude 会话');
  const own = text(await call(srv, 'start_session', { initiation: 'own_initiative', title: '后续', prompt: 'p', background: BG })).match(/task_[0-9a-f]{8}/)[0];
  assert.match(text(await call(srv, 'start_session', { proposal_id: own, agent: 'agy' })), /proposal_id 开的是卡上记的 Claude 会话/);
});

test('发起档位：要出卡的档对别家回一句话、不出卡；直接开始档 offer / own_initiative 直接开（同一套名额、超了不退回卡片）；没人在场的轮也照开（12-13）', async (t) => {
  const agy = fakeDriver('agy', 'Antigravity');
  t.after(withDrivers([agy]));
  const full = { agent: 'agy', title: '查网页', prompt: 'p', background: BG };
  let srv = setup('ask');
  for (const initiation of ['offer', 'own_initiative']) {
    const r = await call(srv, 'start_session', { initiation, ...full });
    assert.equal(r.isError, true);
    assert.match(text(r), /先出卡问他，而 Antigravity 会话还不能落成卡片/);
  }
  assert.equal(P.proposalsOf(ctx, PARENT).length, 0);
  assert.equal(gen.pendingOffer, undefined);
  srv = setup('direct');
  const r1 = await call(srv, 'start_session', { initiation: 'own_initiative', ...full }, 'toolu_d1');
  assert.match(text(r1), /它是 Antigravity 会话/);
  assert.equal(P.proposalsOf(ctx, PARENT).length, 0, '别家的会话不落卡片记录');
  assert.equal(P.autoStartCount(ctx, PARENT), 1);
  assert.equal(ev('family_link').at(-1).auto, true);
  assert.match(text(await call(srv, 'start_session', { initiation: 'offer', agent: 'agy', title: '没说明' })), /一次带齐/);
  for (let i = 1; i < P.AUTO_MAX; i++) await call(srv, 'start_session', { initiation: 'offer', ...full, title: 'o' + i });
  assert.equal(agy.calls.filter((c) => c[0] === 'spawn').length, P.AUTO_MAX);
  const over = await call(srv, 'start_session', { initiation: 'own_initiative', ...full, title: '第五个' });
  assert.match(text(over), /到上限了。别家 agent 的会话不出卡片/);
  assert.equal(P.proposalsOf(ctx, PARENT).length, 0);
  gen.family = { origin: { kind: 'inbox', from: ['x'] } };
  assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', ...full })), /到上限了。别家 agent 的会话不出卡片/, '名额照算');
  assert.equal(agy.calls.filter((c) => c[0] === 'spawn').length, P.AUTO_MAX);
  P.resetAutoStarts(ctx, PARENT);
  assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', ...full, title: '汇报叫醒后派的' })), /它是 Antigravity 会话/);
  assert.equal(agy.calls.filter((c) => c[0] === 'spawn').length, P.AUTO_MAX + 1);
  // ask 档没人在场：照旧回一句话、不开
  srv = setup('ask');
  gen.family = { origin: { kind: 'inbox', from: ['x'] } };
  assert.equal((await call(srv, 'start_session', { initiation: 'own_initiative', ...full })).isError, true);
  assert.equal(agy.calls.filter((c) => c[0] === 'spawn').length, P.AUTO_MAX + 1);
});

test('depth 码（审查 B11）：层数到上限照实说一句「交回上一层」，不当成同时在跑到上限、不退回卡片；空间外的 Claude ⇄ Claude 不受层数限制', async (t) => {
  const agy = fakeDriver('agy', 'Antigravity');
  t.after(withDrivers([agy]));
  const chain = () => { F.addLink(ctx, PARENT, { parent: uid(2), title: '二' }); F.addLink(ctx, uid(2), { parent: uid(1), title: '一' }); };   // PARENT 在第 3 层
  let srv = setup('direct');
  chain();
  const full = { agent: 'agy', title: '查网页', prompt: 'p', background: BG };
  for (const initiation of ['user_asked', 'own_initiative', 'offer']) {
    const r = await call(srv, 'start_session', { initiation, ...full });
    assert.equal(r.isError, true);
    assert.match(text(r), /没有开：派活最多 3 层，你已经在第 3 层了.*交回上一层/);
  }
  assert.equal(agy.calls.length, 0);
  // 协作空间里的 Claude ⇄ Claude 同样有层数这道：「直接开始」档不退回卡片、offer 也不弹卡
  space(true);
  for (const [initiation, id] of [['own_initiative', 'toolu_dp1'], ['offer', 'toolu_dp2']]) {
    const r = await call(srv, 'start_session', { initiation, title: '再派一层', ...(initiation === 'own_initiative' ? { prompt: 'p', background: BG } : {}) }, id);
    assert.match(text(r), /没有开：派活最多 3 层/);
    assert.equal(recordsOf(id).length, 0, '不落卡');
  }
  srv = setup('ask');
  chain();
  space(true);
  const ask = await call(srv, 'start_session', { initiation: 'offer', title: '先问我档的 offer' }, 'toolu_dp3');
  assert.match(text(ask), /派活最多 3 层/);
  assert.equal(gen.pendingOffer, undefined, '开不了就不弹卡');
  assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', title: '提议', prompt: 'p', background: BG })), /派活最多 3 层/);
  space(false);
  // 空间外：Claude ⇄ Claude 没有层数这道，照旧开
  srv = setup('direct');
  chain();
  assert.match(text(await call(srv, 'start_session', { initiation: 'own_initiative', title: '照开', prompt: 'p', background: BG })), /已开出子会话/);
});

test('list_sessions 多两段（有往来的会话、协作空间里这个工作空间在跑的）；read_session 认 call_xxx 与 agent:id；send_message 的调用号只在跨 agent / 协作空间里给', async (t) => {
  const RUN = uid(77), PEER = uid(78);
  let runCwd = '';
  const agy = fakeDriver('agy', 'Antigravity', {
    cwdOf: (sid) => (sid === RUN ? runCwd : ''),
    runs: () => [{ sessionId: RUN, title: '读网页', userText: '去看看文档', cwd: runCwd, startedAt: 1, state: 'running', step: { kind: 'tool', text: '打开 example.com', at: 1 } }],
  });
  t.after(withDrivers([agy]));
  const srv = setup('ask', { agents: ['claude', 'agy'] });
  runCwd = path.join(ctx.cwd, 'sub');
  mkdirSync(runCwd, { recursive: true });
  // 发给自己开的子会话：四家同一份文案，说清之后收到的是它的汇报（不许诺对方会回消息）
  await call(srv, 'start_session', { initiation: 'user_asked', title: '子会话', name: 'kid', prompt: 'p', background: BG });
  const plainSend = text(await call(srv, 'send_message', { to: 'kid', message: '补一句' }));
  assert.match(plainSend, /^还没送到：对方这一轮正在收尾（通常几秒），消息排在它的收件箱里，收完就送。（调用号 call_[0-9a-f]{8}，to 也可以写它）它这一轮结束时你会收到它的汇报，不用轮询。$/);
  let ls = text(await call(srv, 'list_sessions', {}));
  assert.doesNotMatch(ls, /有过往来的会话|这个工作空间里在跑的/);
  // 和一个 Antigravity 会话有过往来（跨 agent 的调用台账）
  const c = CALLS.newCall(ctx, { kind: 'message', from: { agent: 'agy', sid: PEER, title: 'agy 那边' }, to: { agent: 'claude', sid: PARENT }, brief: { title: '', text: 'x' }, receipt: true, state: 'running' });
  ls = text(await call(srv, 'list_sessions', {}));
  assert.match(ls, new RegExp(`有过往来的会话[^]*\\[linked，Antigravity\\] agy 那边 — id: ${PEER}，调用: ${c.id}`));
  assert.match(text(await call(srv, 'read_session', { to: c.id })), new RegExp(`Antigravity 的回复：${PEER}`));
  assert.doesNotMatch(ls, /这个工作空间里在跑的/, '不在协作空间：没有在跑那一段');
  // 协作空间里：列出同一工作空间在跑的（写成 agent:id，带它在干什么）；agent:id 能读、能发
  space(true);
  ls = text(await call(srv, 'list_sessions', {}));
  assert.match(ls, new RegExp(`这个工作空间里在跑的（to 写成 agent:id）：\\n- Antigravity「读网页」— agy:${RUN}，运行中，在做：打开 example\\.com`));
  assert.match(text(await call(srv, 'read_session', { to: `agy:${RUN}` })), new RegExp(`Antigravity 的回复：${RUN}`));
  const sent = text(await call(srv, 'send_message', { to: `agy:${RUN}`, message: '你那边读到第几节了？' }));
  assert.match(sent, /^对方原本空闲，已唤醒它开一轮来处理。（调用号 call_[0-9a-f]{8}，to 也可以写它）对方这一轮处理完你会收到一条回执/);
  const [, to, msg] = agy.calls.find((x) => x[0] === 'deliver');
  assert.equal(to, RUN);
  assert.match(msg, /你那边读到第几节了/);
  // 协作空间里的 Claude ⇄ Claude 同样给调用号
  assert.match(text(await call(srv, 'send_message', { to: 'kid', message: '再补一句' })), /调用号 call_/);
  space(false);
});

test('list_sessions：停在等用户的卡片上的会话写明在等什么、怎么处理，不写成只是在干活——相关会话与这个工作空间在跑的两段都是', async (t) => {
  const RUN = uid(79);
  let need = { kind: 'permission', text: '允许运行命令？', tool: 'Shell', obj: 'npm test' }, step = null;
  const agy = fakeDriver('agy', 'Antigravity', { cwdOf: () => ctx.cwd, runs: () => [{ sessionId: RUN, title: '跑测试', cwd: ctx.cwd, startedAt: 1, state: 'running', need, step }] });
  agy.state = () => 'working';
  t.after(withDrivers([agy]));
  const srv = setup('ask', { agents: ['claude', 'agy'] });
  space(true);
  const inSpace = () => call(srv, 'list_sessions', {}).then(text);
  let ls = await inSpace();
  assert.match(ls, new RegExp(`agy:${RUN}[^\\n]*等待批准：允许运行命令？ — Shell：npm test`));
  F.addLink(ctx, RUN, { parent: PARENT, title: '跑测试', name: 'run-tests', agent: 'agy' });
  ls = await inSpace();
  assert.match(ls, new RegExp(`id: ${RUN}[^\\n]*等待批准：允许运行命令？[^\\n]*manage_session`));
  need = { ...need, userOnly: true };
  step = { kind: 'tool', text: 'Shell：npm test', at: 1 };
  assert.doesNotMatch(text(await call(srv, 'read_session', { to: 'agy:' + RUN })), /npm test/, '最近一步就是等批的那次调用，一样不写');
  ls = await inSpace();
  assert.match(ls, new RegExp(`id: ${RUN}[^\\n]*等待用户本人处理[^\\n]*请提醒用户打开该会话处理`));
  assert.doesNotMatch(ls, /允许运行命令|npm test/, '只能用户本人答的卡不写内容');
  need = null;
  assert.doesNotMatch(await inSpace(), /等待批准|等待用户本人/);
  space(false);
});

test('stop_session：能停相关会话；没在跑的照实说；认不出的会话照实说找不到', async () => {
  const srv = setup('direct');
  const r = await call(srv, 'start_session', { initiation: 'user_asked', title: '跑渲染', prompt: 'p', background: BG, use_worktree: false });
  assert.match(text(r), /已开出子会话/);
  const kid = replays.at(-1).family.newSessionId;
  const g = findGenBySession(ctx.key, kid);
  g.abort = new AbortController();
  const stopped = text(await call(srv, 'stop_session', { to: kid }));
  assert.match(stopped, /已停下子会话/);
  assert.doesNotMatch(stopped, /讨论串|工作树/);
  assert.equal(g.abort.signal.aborted, true);
  g.done = true;
  assert.match(text(await call(srv, 'stop_session', { to: kid })), /子会话「.*」现在没在跑/);
  const other = await call(srv, 'stop_session', { to: 'bbbbbbbb-0000-4000-8000-00000000ffff' });
  assert.equal(other.isError, true);
  assert.match(text(other), /找不到会话/);
});

test('stop_session（项目对话）：别家的讨论串交给驱动的 stop；驱动不会停的照实说', async (t) => {
  const agy = fakeDriver('agy', 'Antigravity');
  const codex = fakeDriver('codex', 'Codex', { stop: false });
  t.after(withDrivers([agy, codex]));
  setup('direct');
  const srv = makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null, project: { policy: 'direct' } });
  await call(srv, 'start_session', { initiation: 'user_asked', agent: 'agy', title: 'agy 讨论串', prompt: 'p', background: BG });
  await call(srv, 'start_session', { initiation: 'user_asked', agent: 'codex', title: 'codex 讨论串', prompt: 'p', background: BG });
  const kids = F.childrenOf(ctx, PARENT);
  const a = kids.find((k) => F.familyLink(ctx, k.id).agent === 'agy').id;
  const x = kids.find((k) => F.familyLink(ctx, k.id).agent === 'codex').id;
  assert.match(text(await call(srv, 'stop_session', { to: a })), /已停下 Antigravity 讨论串「agy 讨论串」这一轮/);
  assert.deepEqual(agy.calls.at(-1), ['stop', a]);
  const no = await call(srv, 'stop_session', { to: x });
  assert.equal(no.isError, true);
  assert.match(text(no), /是 Codex 的会话，这里停不了：告诉用户去 Codex 页里停/);
});

test('「先问我」兜底：审批卡没批过时工具自己弹问答卡，同意才开 / 发，不同意不做（名额还回去）；批过的不再问；空间外不问', async (t) => {
  t.after(() => space(false));
  const answerQ = async (label) => {
    for (let i = 0; i < 100 && !ev('question').length; i++) await new Promise((r) => setTimeout(r, 5));
    const q = ev('question').at(-1);
    pendingQuestions.get(q.qid).settle({ answers: [{ selected: [label] }] });
    events.length = 0;
    return q;
  };
  let srv = setup('ask');
  space(true, { askFirst: true });
  // 同意 → 开
  let p = call(srv, 'start_session', { initiation: 'user_asked', title: '跑测试', prompt: 'p', background: BG }, 'toolu_q1');
  const q = await answerQ('允许');
  assert.equal(q.questions[0].question, 'Claude 请求新建会话「跑测试」，是否允许？', '同家：不带家名；措辞中性');
  assert.equal(q.questions[0].options[0].description, '任务说明：p', '「允许」那一项：固定前缀 + 正文开头（四家一个样）');
  assert.deepEqual(q.questions[0].options.map((o) => [o.label, o.description]), [['允许', '任务说明：p'], ['不允许', '跳过此步骤']], '选项名不变（判定按它）');
  assert.match(text(await p), /已开出子会话/);
  assert.equal(replays.length, 1);
  // 不同意 → 不开
  p = call(srv, 'start_session', { initiation: 'user_asked', title: '不开', prompt: 'p', background: BG }, 'toolu_q2');
  await answerQ('不允许');
  const no = await p;
  assert.equal(no.isError, true);
  assert.match(text(no), /协作空间开着「先问我」，用户没有同意/);
  assert.equal(replays.length, 1);
  // 审批卡上已经批过这一次（tool_use_id 对得上）：不再问
  TA.noteToolApproval('toolu_q3', 'mcp__sessions__start_session', ctx.key);
  assert.match(text(await call(srv, 'start_session', { initiation: 'user_asked', title: '批过', name: 'kid', prompt: 'p', background: BG }, 'toolu_q3')), /已开出子会话/);
  assert.equal(ev('question').length, 0);
  // 发消息：同样先问（认不出的对方不白问）
  assert.match(text(await call(srv, 'send_message', { to: 'nobody-here', message: 'x' })), /没送到/);
  assert.equal(ev('question').length, 0);
  p = call(srv, 'send_message', { to: 'kid', message: '补一句' });
  const qs = await answerQ('不允许');
  assert.equal(qs.questions[0].options[0].description, '发送内容：补一句');
  assert.equal(qs.questions[0].question, 'Claude 请求向会话「kid」发送一条消息，是否允许？');
  assert.match(text(await p), /没发：.*用户没有同意这条消息/);
  // 「直接开始」档：名额先占着再问，不同意就还回去
  srv = setup('direct');
  space(true, { askFirst: true });
  p = call(srv, 'start_session', { initiation: 'own_initiative', title: '后续', prompt: 'p', background: BG }, 'toolu_q4');
  await answerQ('不允许');
  assert.equal((await p).isError, true);
  assert.equal(P.autoStartCount(ctx, PARENT), 0);
  // 空间外：一张卡都不问
  space(false);
  srv = setup('ask');
  assert.match(text(await call(srv, 'start_session', { initiation: 'user_asked', title: '空间外', prompt: 'p', background: BG })), /已开出子会话/);
  assert.equal(ev('question').length, 0);
});

test('派发确认卡（别家）：问句带那一家的名字、措辞中性；选项名不变', async (t) => {
  const agy = fakeDriver('agy', 'Antigravity');
  const off = withDrivers([agy]);
  t.after(() => { off(); space(false); });
  const srv = setup('ask', { agents: ['claude', 'agy'] });
  space(true, { askFirst: true });
  const p = call(srv, 'start_session', { initiation: 'user_asked', agent: 'agy', title: '核对更新日志', prompt: '看下 CHANGELOG', background: BG }, 'toolu_fq1');
  for (let i = 0; i < 100 && !ev('question').length; i++) await new Promise((r) => setTimeout(r, 5));
  const q = ev('question').at(-1);
  assert.equal(q.questions[0].header, '派发确认');
  assert.equal(q.questions[0].question, 'Claude 请求新建 Antigravity 会话「核对更新日志」，是否允许？');
  assert.deepEqual(q.questions[0].options.map((o) => [o.label, o.description]), [['允许', '任务说明：看下 CHANGELOG'], ['不允许', '跳过此步骤']]);
  pendingQuestions.get(q.qid).settle({ answers: [{ selected: ['不允许'] }] });
  const no = await p;
  assert.equal(no.isError, true);
  assert.match(text(no), /用户没有同意/, '给模型的拒绝提示不变');
  events.length = 0;
});

test('collabAskHit（权限闸用）：只认开会话 / 发消息 / chat.send 三种，别的工具常数级放过；按协作空间与档位判「真开」', async () => {
  setup('ask');
  // 别的工具：连 ctx 都不碰
  const trap = new Proxy({}, { get() { throw new Error('不该读 ctx'); } });
  assert.equal(collabAskHit(trap, 'Bash', { command: 'ls' }), false);
  assert.equal(collabAskHit(trap, 'mcp__sessions__list_sessions', {}), false);
  const S0 = 'mcp__sessions__start_session';
  const go = { initiation: 'user_asked', title: 't', prompt: 'p' };
  assert.equal(collabAskHit(ctx, S0, go), false, '空间外不拦');
  space(true);
  assert.equal(collabAskHit(ctx, S0, go), false, '「先问我」关着不拦');
  space(true, { askFirst: true });
  assert.equal(collabAskHit(ctx, S0, go), true);
  assert.equal(collabAskHit(ctx, S0, { ...go, prompt: '' }), false, '没有任务说明开不了');
  assert.equal(collabAskHit(ctx, S0, { ...go, initiation: 'offer' }), false, '先问我档的 offer 只出卡');
  assert.equal(collabAskHit(ctx, S0, { ...go, initiation: 'own_initiative' }), false, '先问我档的提议只落卡');
  assert.equal(collabAskHit(ctx, S0, { ...go, initiation: 'own_initiative' }, { policy: 'direct' }), true, '直接开始档会真开');
  assert.equal(collabAskHit(ctx, S0, go, { unattended: true }), false, '没人在场的轮本来就开不了');
  assert.equal(collabAskHit(ctx, S0, { ...go, initiation: 'offer' }, { unattended: true, project: true, policy: 'direct' }), true, '项目协调者被汇报唤醒的轮能派活');
  const { proposal: own } = P.addProposal(ctx, { parent: PARENT, kind: 'own', title: 'x', prompt: 'p' });
  const { proposal: acc } = P.addProposal(ctx, { parent: PARENT, kind: 'offer', status: 'accepted', title: 'y' });
  const { proposal: auto } = P.addProposal(ctx, { parent: PARENT, kind: 'offer', status: 'accepted', auto: true, title: 'z' });
  const { proposal: wait } = P.addProposal(ctx, { parent: PARENT, kind: 'offer', title: 'w' });
  assert.equal(collabAskHit(ctx, S0, { proposal_id: own.id }), true, '提议卡口头说开：问');
  assert.equal(collabAskHit(ctx, S0, { proposal_id: acc.id }), false, '用户在 offer 卡上点过「新会话」：算同意过');
  assert.equal(collabAskHit(ctx, S0, { proposal_id: auto.id }), true, '「直接开始」档替他记的：问');
  assert.equal(collabAskHit(ctx, S0, { proposal_id: wait.id }), false, '还在等用户点的 offer 开不了');
  assert.equal(collabAskHit(ctx, 'mcp__sessions__send_message', { to: 'x', message: 'y' }), true);
  assert.equal(collabAskHit(ctx, 'mcp__bridge__call', { op: 'chat.send', args: {} }), true);
  assert.equal(collabAskHit(ctx, 'mcp__bridge__call', { op: 'sessions.list', args: {} }), false);
  // 工作目录不在空间里：不拦
  assert.equal(collabAskHit(ctx, 'mcp__sessions__send_message', {}, { cwd: path.join(tmpdir(), 'elsewhere-' + n) }), false);
  space(false);
});

test('send_message 发给自己派出去的子会话（别家或 Claude）：说「它这一轮结束时你会收到它的汇报」，不许诺 <session-message>', async (t) => {
  const agy = fakeDriver('agy', 'Antigravity');
  t.after(withDrivers([agy]));
  const srv = setup('ask', { agents: ['claude', 'agy'] });
  const started = text(await call(srv, 'start_session', { initiation: 'user_asked', agent: 'agy', title: 'agy 子会话', name: 'agy-kid', prompt: 'p', background: BG }));
  assert.match(started, /agy-kid|已开出/);
  const sent = text(await call(srv, 'send_message', { to: 'agy-kid', message: '补一句' }));
  assert.match(sent, /（调用号 call_[0-9a-f]{8}，to 也可以写它）它这一轮结束时你会收到它的汇报，不用轮询。$/);
  assert.doesNotMatch(sent, /session-message|回执/);
  await call(srv, 'start_session', { initiation: 'user_asked', title: '子会话', name: 'kid', prompt: 'p', background: BG });
  const plain = text(await call(srv, 'send_message', { to: 'kid', message: 'x' }));
  assert.match(plain, /它这一轮结束时你会收到它的汇报，不用轮询。$/);
  assert.doesNotMatch(plain, /session-message/);
});

test('send_message 超过会话间上限：老路径照旧截掉尾部，结果里加一句「后面的没有送过去」（数字取常量）；没超长时一字不变', async () => {
  const { FAMILY_MAX_MSG } = await import('../runtime/session-family.mjs');
  const srv = setup('ask');
  await call(srv, 'start_session', { initiation: 'user_asked', title: '子会话', name: 'kid', prompt: 'p', background: BG });
  const ok = text(await call(srv, 'send_message', { to: 'kid', message: 'x'.repeat(FAMILY_MAX_MSG) }));
  assert.doesNotMatch(ok, /后面的没有送过去/, '正好在上限：结果不变');
  const long = text(await call(srv, 'send_message', { to: 'kid', message: 'x'.repeat(FAMILY_MAX_MSG + 1) }));
  assert.ok(long.endsWith(`（消息超过 ${FAMILY_MAX_MSG} 字，后面的没有送过去。）`), long);
});

test('configure_session：改相关会话的模型 / 档位——没在跑记进选择器、下一轮生效；在跑当场换；别家交给驱动；只给 to 列出能改的；认不出的会话不认', async () => {
  const srv = setup('direct');
  const { chatPrefsFor } = await import('../runtime/chat-prefs.mjs');
  const { bindModelControl } = await import('../runtime/session-config.mjs');
  assert.ok(srv.instance._registeredTools.configure_session);
  // 普通会话开子会话时直接定档位
  assert.match(text(await call(srv, 'start_session', { initiation: 'user_asked', title: '相机线', prompt: '做相机', background: BG, model: 'claude-opus-5-5', effort: 'xhigh', use_worktree: false })), /已开出子会话/);
  assert.equal(replays.at(-1).body.effort, 'xhigh');
  const kid = replays.at(-1).family.newSessionId;
  const name = F.familyLink(ctx, kid).name;
  // 没登记换模型口（模拟它没在跑 / 进程还没起来）：记进选择器，下一轮生效
  let r = await call(srv, 'configure_session', { to: name, model: 'claude-fable-5-2', effort: 'max' });
  assert.equal(r.isError, undefined, text(r));
  assert.match(text(r), /Fable 5\.2/);
  assert.match(text(r), /下一轮开跑时生效/);
  assert.equal(chatPrefsFor(ctx, kid).model, 'claude-fable-5-2');
  assert.equal(chatPrefsFor(ctx, kid).effort, 'max');
  // list_sessions 看得到它眼下的模型 / 档位
  assert.match(text(await call(srv, 'list_sessions', {})), /Fable 5\.2 · max/);
  // 停在一张卡上的子会话：普通卡说能替它答，只剩「仅限本人」的卡就说清替不了、要提醒用户
  {
    const { sessionQuestions } = await import('../runtime/questions.mjs');
    const { setCurrentGen, clearCurrentGenIfMatches } = await import('../runtime/gen.mjs');
    const kg = { sessionId: kid, events: [], subscribers: new Set(), done: false, startedAt: 1, abort: new AbortController() };
    setCurrentGen(ctx.key, kg);
    ctx.agents = ['claude'];   // 卡片从 Claude 驱动的在跑表里读，要这个身份用得了 Claude
    try {
      sessionQuestions.set(kid, { qid: 'own', kind: 'permission', ownerKey: ctx.key, questions: [{ question: '跑 deploy 吗' }], userOnly: true });
      let l = text(await call(srv, 'list_sessions', {}));
      assert.match(l, /等待用户本人处理（助手无法代答）（处理之前它不会继续，也不会汇报；请提醒用户打开该会话处理）/);
      assert.doesNotMatch(l, /替它作答|deploy/);
      sessionQuestions.delete(kid, 'own');
      sessionQuestions.set(kid, { qid: 'any', kind: 'permission', ownerKey: ctx.key, questions: [{ question: '跑 test 吗' }] });
      l = text(await call(srv, 'list_sessions', {}));
      assert.match(l, /等待批准：跑 test 吗（处理之前它不会继续，也不会汇报；看完整的卡片或替它作答用 manage_session）/);
    } finally { sessionQuestions.delete(kid); clearCurrentGenIfMatches(ctx.key, kg); }
  }
  // 在跑：当场换（同一进程 setModel + applyFlagSettings）
  const calls = [];
  const off = bindModelControl(ctx.key, kid, { busy: () => true, canRetune: () => true, retune: async (m, eo) => { calls.push([m, eo]); return { ok: true }; }, prefs: () => {} });
  r = await call(srv, 'configure_session', { to: kid, effort: 'low' });
  assert.match(text(r), /正在跑/);
  assert.deepEqual(calls.at(-1), ['', { effort: 'low' }]);
  r = await call(srv, 'configure_session', { to: kid, model: 'claude-opus-5-5' });
  assert.equal(calls.at(-1)[0], 'claude-opus-5-5');
  assert.equal(chatPrefsFor(ctx, kid).effort, 'low');   // 只换模型：官方档位新模型也认，原样保住
  // default = 回到默认
  r = await call(srv, 'configure_session', { to: kid, model: 'default', effort: 'default' });
  assert.equal(chatPrefsFor(ctx, kid).model, null);
  assert.equal(chatPrefsFor(ctx, kid).effort, null);
  off();
  // 认不出的模型 / 档位：报错、什么都不改
  r = await call(srv, 'configure_session', { to: kid, model: 'gpt-9' });
  assert.equal(r.isError, true);
  r = await call(srv, 'configure_session', { to: kid, effort: 'high; rm -rf' });
  assert.equal(r.isError, true);
  assert.equal(chatPrefsFor(ctx, kid).effort, null);
  // 只给 to：列出它能改什么、现在是什么、能做哪些操作
  const desc = await call(srv, 'configure_session', { to: kid });
  assert.equal(desc.isError, undefined, text(desc));
  assert.match(text(desc), /能改的设置[^]*- model（模型）[^]*- permission_mode（权限模式）[^]*能做的操作（manage_session 的 action）：rename/);
  // 认不出的会话：不认
  assert.equal((await call(srv, 'configure_session', { to: 'bbbbbbbb-0000-4000-8000-00000000ffff', effort: 'low' })).isError, true);
  // 别家的子会话：model / effort 按那一家的 normalize 认，交给它的 configure；ultracode / speed 忽略并说明
  const got = [];
  F._setDriverForTest('fakeag', {
    agent: 'fakeag', label: 'Fake', live: () => [], available: () => true,
    normalize: (c, { model, effort }) => ({ model: model === 'fm-1' ? 'fm-1' : undefined, effort: effort === 'deep' ? 'deep' : undefined }),
    configure: async (c, sid, o) => { got.push([sid, o]); return { ok: true, applied: 'next', model: o.model, effort: o.effort }; },
  });
  try {
    const fid = 'fake-session-0001';
    F.addLink(ctx, fid, { parent: PARENT, title: '外家线', name: 'fake-line', agent: 'fakeag' });
    r = await call(srv, 'configure_session', { to: 'fake-line', model: 'fm-1', effort: 'deep', settings: { ultracode: true } });
    assert.equal(r.isError, undefined, text(r));
    assert.deepEqual(got.at(-1), [fid, { model: 'fm-1', effort: 'deep' }]);
    assert.match(text(r), /只能改模型和推理强度，ultracode 没有改/);
    r = await call(srv, 'configure_session', { to: 'fake-line', model: 'nope' });
    assert.equal(r.isError, true);
    assert.equal(got.length, 1);
  } finally { F._setDriverForTest('fakeag', null); }
});

test('configure_session：权限模式（更严直接切；放宽先弹卡问用户，同意才切；它在等用户时不动）与输出风格（下一轮生效）', async () => {
  const srv = setup('direct');
  const { INTERNAL_IDENTITY } = await import('../runtime/identity.mjs');
  const { createRouter } = await import('../runtime/router.mjs');
  const { registerPermissionRoutes } = await import('../runtime/permissions.mjs');
  const { setInternalRouter } = await import('../agent-api/internal.mjs');
  const { chatPrefsFor } = await import('../runtime/chat-prefs.mjs');
  const { sessionQuestions } = await import('../runtime/questions.mjs');
  const router = createRouter();
  registerPermissionRoutes(router, { identify: (req) => req[INTERNAL_IDENTITY] || { kind: 'none' } });
  setInternalRouter(router);
  await call(srv, 'start_session', { initiation: 'user_asked', title: '结构线', prompt: '做结构', background: BG, use_worktree: false });
  const kid = replays.at(-1).family.newSessionId;
  const modeOf = async () => (await (await import('../agent-api/internal.mjs')).internalRequest({ kind: 'admin', user: null }, 'GET', `/api/claude/permission-mode?session=${kid}`)).json.mode;
  // 更严：直接切，不弹卡
  let r = await call(srv, 'configure_session', { to: kid, settings: { permission_mode: 'plan' } });
  assert.equal(r.isError, undefined, text(r));
  assert.match(text(r), /权限模式 计划（plan）/);
  assert.equal(ev('question').length, 0);
  assert.equal(await modeOf(), 'plan');
  // 放宽：弹卡；不同意 → 不切
  const answer = async (label) => {
    for (let i = 0; i < 100 && !ev('question').length; i++) await new Promise((res) => setTimeout(res, 5));
    const q = ev('question').at(-1);
    pendingQuestions.get(q.qid).settle({ answers: [{ selected: [label] }] });
    return q;
  };
  let p = call(srv, 'configure_session', { to: kid, settings: { permission_mode: 'acceptEdits' } });
  let q = await answer('不允许');
  assert.match(q.questions[0].question, /权限模式从「计划（plan）」放宽到「接受编辑（acceptEdits）」，是否允许？/);
  r = await p;
  assert.equal(r.isError, true);
  assert.equal(await modeOf(), 'plan');
  events.length = 0;
  p = call(srv, 'configure_session', { to: kid, settings: { permission_mode: 'acceptEdits' } });
  await answer('允许');
  r = await p;
  assert.equal(r.isError, undefined, text(r));
  assert.equal(await modeOf(), 'acceptEdits');
  // 它在等用户答卡：不动
  sessionQuestions.set(kid, { qid: 'q-test', kind: 'question', ownerKey: ctx.key, questions: [], ts: Date.now() });
  r = await call(srv, 'configure_session', { to: kid, settings: { permission_mode: 'default' } });
  assert.equal(r.isError, true);
  assert.match(text(r), /正在等用户/);
  sessionQuestions.delete(kid, 'q-test');
  // 输出风格：default = 跟随默认；认不出的名字报错
  r = await call(srv, 'configure_session', { to: kid, settings: { output_style: 'default' } });
  assert.match(text(r), /输出风格 默认/);
  assert.equal(chatPrefsFor(ctx, kid).outputStyle, undefined);
  r = await call(srv, 'configure_session', { to: kid, settings: { output_style: 'No Such Style' } });
  assert.equal(r.isError, true);
  // 一次改几样：有一样写法不对就整个不改，并列出可选值
  r = await call(srv, 'configure_session', { to: kid, effort: 'high', settings: { output_style: 'No Such Style' } });
  assert.equal(r.isError, true);
  assert.match(text(r), /output_style 没有「No Such Style」这一项，可选：/);
  assert.notEqual(chatPrefsFor(ctx, kid).effort, 'high');
});

test('manage_session / configure_session（Claude 宿主，经内核）：只给 to 列信息；删除与放宽权限先弹问答卡，不同意不做、同意才做；账号下任意会话按 <agent>:<id> 点名能管、能发消息', async (t) => {
  const agy = fakeDriver('agy', 'Antigravity');
  const deleted = [];
  agy.exists = (c, sid) => sid.startsWith('dddddddd');
  agy.settings = () => [{ key: 'permission_mode', label: '权限模式', value: 'default', choices: [{ id: 'plan' }, { id: 'default' }, { id: 'bypass' }], loosens: ['plan', 'default', 'bypass'] }];
  agy.configure = async (c, sid, patch) => ({ ok: true, applied: 'live', changed: patch });
  agy.actions = { delete: { irreversible: true, run: async (c, sid) => { deleted.push(sid); return { ok: true }; } } };
  t.after(withDrivers([agy]));
  const srv = setup('direct', { agents: ['claude', 'agy'] });
  await call(srv, 'start_session', { initiation: 'user_asked', agent: 'agy', title: 'agy 子活', name: 'agy-kid', prompt: 'p', background: BG });
  const kid = F.childrenOf(ctx, PARENT).find((k) => F.familyLink(ctx, k.id).agent === 'agy').id;
  const info = text(await call(srv, 'manage_session', { to: 'agy-kid' }));
  assert.match(info, /^Antigravity 会话「agy 子活」（id: [^，]+，你开的子会话）/);
  assert.match(info, /能做的操作（manage_session 的 action）：delete（删除，撤不回，要用户同意）/);
  const answer = async (label) => {
    for (let i = 0; i < 200 && !ev('question').length; i++) await new Promise((res) => setTimeout(res, 5));
    const q = ev('question').at(-1);
    pendingQuestions.get(q.qid).settle({ answers: [{ selected: [label] }] });
    return q;
  };
  // 删除：不同意 → 不删
  let p = call(srv, 'manage_session', { to: 'agy-kid', action: 'delete' });
  let q = await answer('不允许');
  assert.equal(q.questions[0].question, 'Claude 请求删除 Antigravity 会话「agy 子活」，是否允许？');
  let r = await p;
  assert.equal(r.isError, true);
  assert.equal(deleted.length, 0);
  // 同意 → 删了，父子表里它也没了
  events.length = 0;
  p = call(srv, 'manage_session', { to: 'agy-kid', action: 'delete' });
  await answer('允许');
  r = await p;
  assert.equal(r.isError, undefined, text(r));
  assert.deepEqual(deleted, [kid]);
  assert.equal(F.familyLink(ctx, kid), null);
  // 账号下任意会话（和这里没往来、不在协作空间）：放宽权限同样先问
  events.length = 0;
  const other = uid(4242);
  p = call(srv, 'configure_session', { to: `agy:${other}`, settings: { permission_mode: 'bypass' } });
  q = await answer('允许');
  assert.match(q.questions[0].question, /权限模式从「default」放宽到「bypass」，是否允许？$/);
  r = await p;
  assert.equal(r.isError, undefined, text(r));
  // 收紧不问
  events.length = 0;
  r = await call(srv, 'configure_session', { to: `agy:${other}`, settings: { permission_mode: 'plan' } });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(ev('question').length, 0);
  // send_message 也能按 <agent>:<id> 点名发（那一家确认有这个会话才发）；没有的照实说
  const sent = await call(srv, 'send_message', { to: `agy:${other}`, message: '你好' });
  assert.equal(sent.isError, undefined, text(sent));
  assert.match(text(sent), /调用号 call_[0-9a-f]{8}/);
  const none = await call(srv, 'send_message', { to: 'agy:eeeeeeee-0000-4000-8000-000000000000', message: 'x' });
  assert.equal(none.isError, true);
});
