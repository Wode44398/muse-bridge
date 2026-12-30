// 管会话内核（runtime/session-family/manage.mjs）：认目标、看会话、改设置（校验、放宽要点头）、停下、生命周期操作（空闲 / 撤不回的闸、
// 答卡要点名、放宽类的答法先问、删了清父子表）与三段结果文案。用内存假驱动，不碰真会话。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-manage-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');

const ME = 'aaaaaaaa-0000-4000-8000-0000000000a1';   // 发起方（Claude）
const KID = 'fake-sess-0001';
const OTHER = 'fake-sess-0099';                        // 和发起方没关系的会话（按 fakeag:<id> 点名）

function fakeDriver() {
  const st = { working: new Set(), pending: [], calls: [], mode: 'ask', exists: new Set([KID, OTHER]) };
  const d = {
    agent: 'fakeag', label: 'Fake', live: () => [], projects: () => [], available: () => true,
    caps: { steer: true, stop: true, ownInbox: false, idRe: /^fake-sess-\d{4}$/ },
    st,
    exists: (ctx, sid) => st.exists.has(sid),
    state: (ctx, sid) => (st.working.has(sid) ? 'working' : 'idle'),
    title: (ctx, sid) => (sid === KID ? '外家线' : '别人的线'),
    report: () => '',
    normalize: (ctx, { model, effort }) => ({ model: model === 'fm-1' ? 'fm-1' : undefined, effort: effort === 'deep' ? 'deep' : undefined }),
    settings: () => [
      { key: 'model', label: '模型', value: null, choices: [{ id: 'fm-1' }] },
      { key: 'effort', label: '推理强度', value: null, choices: [{ id: 'deep' }] },
      { key: 'permission_mode', label: '权限模式', value: st.mode, default: 'full', choices: [{ id: 'ask', label: '询问' }, { id: 'auto', label: '自动' }, { id: 'full', label: '完全访问' }], loosens: ['ask', 'auto', 'full'], when: 'next' },
      { key: 'mode', label: '模式', value: 'plan', choices: [{ id: 'plan' }, { id: 'default' }, { id: 'bypass' }], loosens: ['plan', 'default', 'bypass'] },
      { key: 'away', label: '离开模式', type: 'bool', value: false },
    ],
    async configure(ctx, sid, patch) { st.calls.push(['configure', sid, patch]); if (patch.permission_mode) st.mode = patch.permission_mode; return { ok: true, applied: 'next', changed: patch }; },
    async stop(ctx, sid) { st.calls.push(['stop', sid]); const was = st.working.delete(sid); return { ok: true, wasRunning: was }; },
    pending: async (ctx, sid) => st.pending.filter((p) => p.sid === sid),
    actions: {
      rename: async (ctx, sid, { title }) => { st.calls.push(['rename', sid, title]); return { ok: true, text: `改名为「${title}」` }; },
      compact: { idle: true, run: async (ctx, sid) => { st.calls.push(['compact', sid]); return { ok: true }; } },
      delete: { irreversible: true, idle: true, desc: '删除（撤不回）', run: async (ctx, sid) => { st.calls.push(['delete', sid]); return { ok: true }; } },
      answer: async (ctx, sid, args) => { st.calls.push(['answer', sid, args]); return { ok: true }; },
      review: { desc: '代码评审（专有）', run: async () => ({ ok: true, text: '评审已开始' }) },
    },
    apiHint: '其余：/api/fake/*',
  };
  return d;
}

let ctx, d;
const caller = () => ({ agent: 'claude', sid: ME, cwd: ctx.cwd });
beforeEach(() => {
  F._resetFamily();
  const dir = mkdtempSync(path.join(tmpdir(), 'family-manage-'));
  ctx = { kind: 'admin', key: 'km' + Math.random().toString(16).slice(2, 8), dataDir: dir, cwd: dir, agents: ['claude', 'fakeag'], claudeProjects: path.join(dir, 'claude-projects.json') };
  d = fakeDriver();
  F._setDriverForTest('fakeag', d);
  F.addLink(ctx, KID, { parent: ME, title: '外家线', name: 'fake-line', agent: 'fakeag' });
});

test('认目标：name / id / <agent>:<id>（那一家核过有这个会话）；组播与认不出的照实说', async () => {
  let t = await F.targetOf(ctx, caller(), 'fake-line');
  assert.deepEqual([t.id, t.agent, t.relation, t.name], [KID, 'fakeag', 'child', 'fake-line']);
  t = await F.targetOf(ctx, caller(), `fakeag:${OTHER}`);
  assert.deepEqual([t.id, t.agent, t.relation], [OTHER, 'fakeag', 'other']);
  t = await F.targetOf(ctx, caller(), 'fakeag:fake-sess-0404');
  assert.match(t.err, /那边没有会话/);
  t = await F.targetOf(ctx, caller(), 'members');
  assert.match(t.err, /只用于发消息/);
  t = await F.targetOf(ctx, caller(), 'nobody-here');
  assert.match(t.err, /找不到会话/);
  t = await F.targetOf(ctx, caller(), 'parent');
  assert.match(t.err, /不是子会话/);
});

test('看会话：设置、操作（标准名在前、专有在后）、在等的卡、其余去哪；文案列出来', async () => {
  d.st.pending.push({ sid: KID, id: 'q1', kind: 'approval', title: '运行 rm', answerWith: 'decision: once | deny' });
  const info = await F.describeFor(ctx, caller(), { to: 'fake-line' });
  assert.equal(info.ok, true);
  assert.deepEqual(info.actions.map((a) => a.name), ['rename', 'delete', 'compact', 'answer', 'review']);
  assert.equal(info.actions.find((a) => a.name === 'delete').irreversible, true);
  const txt = F.describeText(info, { configure: 'configure_session', manage: 'manage_session', stop: 'stop_session' });
  assert.match(txt, /Fake 会话「外家线」（id: fake-sess-0001，你开的子会话），空闲/);
  assert.match(txt, /- permission_mode（权限模式）现在：询问（ask）；可选 ask（询问） \/ auto（自动） \/ full（完全访问）；下一轮生效，往宽里改要用户同意/);
  assert.match(txt, /review（代码评审（专有））/);
  assert.match(txt, /q1：approval，运行 rm（decision: once \| deny）/);
  assert.match(txt, /别的操作：其余：\/api\/fake\/\*/);
});

test('改设置：键与取值按设置表校验（整个不改）；收紧直接改；放宽先问，不同意不改', async () => {
  let r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { colour: 'red' } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /没有这些设置：colour。能改的：model、effort、permission_mode、mode、away/);
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: 'root' } });
  assert.match(r.reason, /permission_mode 没有「root」这一项，可选：ask \/ auto \/ full/);
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { away: 'yes' } });
  assert.match(r.reason, /away 要写 true 或 false/);
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', model: 'nope' });
  assert.match(r.reason, /不认 model「nope」/);
  assert.equal(d.st.calls.length, 0, '写法不对时什么都没交给驱动');
  // 放宽：问用户（问句带从哪到哪）；不同意不改
  const asked = [];
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: 'full' } }, { who: 'Claude', confirm: async (q) => { asked.push(q); return false; } });
  assert.equal(r.code, 'declined');
  assert.match(asked[0], /^Claude 请求把 Fake 会话「外家线」的权限模式从「询问（ask）」放宽到「完全访问（full）」，是否允许？$/);
  assert.equal(d.st.mode, 'ask');
  // 同意才改；收紧不问；"default" = 回默认
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: 'auto' }, model: 'fm-1' }, { confirm: async () => true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(d.st.calls.at(-1), ['configure', KID, { permission_mode: 'auto', model: 'fm-1' }]);
  let askedAgain = false;
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: 'ask', away: true }, effort: 'default' }, { confirm: async () => { askedAgain = true; return true; } });
  assert.equal(r.ok, true);
  assert.equal(askedAgain, false);
  assert.deepEqual(d.st.calls.at(-1)[2], { permission_mode: 'ask', away: true, effort: null });
  assert.match(F.configureText(r, 'Fake 子会话「外家线」', { send: 'send_message' }), /^已把Fake 子会话「外家线」改成：权限模式 询问（ask）、离开模式 开启、推理强度 默认。它下一轮开跑时生效（被你的 send_message 唤醒、或用户在那里发话时）。$/);
  // 没给 confirm（例如调用方没法问人）：放宽一律不做
  r = await F.configureSession(ctx, 'fakeag', KID, { settings: { permission_mode: 'full' } });
  assert.equal(r.code, 'declined');
});

test('生命周期操作：不支持的列出能做的；在跑时空闲操作被拒；撤不回的先问；答卡必须点名、放宽类的答法先问；删了清父子表', async () => {
  let r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'fork' });
  assert.equal(r.code, 'unsupported');
  assert.match(r.reason, /它能做的：info \/ rename \/ delete \/ compact \/ answer \/ review；别的操作：其余：\/api\/fake\/\*/);
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'rename', title: '新名字' });
  assert.equal(r.ok, true);
  assert.equal(F.manageText(r, 'x'), '改名为「新名字」');
  d.st.working.add(KID);
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'compact' });
  assert.equal(r.code, 'busy');
  assert.match(r.reason, /正在跑，「compact」只能在空闲时做/);
  r = await F.stopFor(ctx, caller(), { to: 'fake-line' });
  assert.deepEqual([r.ok, r.wasRunning], [true, true]);
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'compact' });
  assert.equal(r.ok, true);
  // 答卡：没有卡；有卡也必须点名（等到真答时在等的可能已经换了一张）
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', decision: 'once' });
  assert.match(r.reason, /没有在等人回答的卡/);
  d.st.pending.push({ sid: KID, id: 'q1', kind: 'approval', title: 'a' });
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', decision: 'once' });
  assert.equal(r.code, 'bad_args');
  assert.match(r.reason, /要给 id：.*q1（a）/);
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', id: 'q1', decision: 'once' });
  assert.equal(r.ok, true);
  assert.deepEqual(d.st.calls.at(-1), ['answer', KID, { id: 'q1', decision: 'once' }]);
  // always / auto 等于放宽它以后的权限：先问用户，不同意不答
  const n0 = d.st.calls.length;
  const asked = [];
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', id: 'q1', decision: 'always' }, { who: 'Claude', confirm: async (q) => { asked.push(q); return false; } });
  assert.equal(r.code, 'declined');
  assert.match(asked[0], /在审批卡上选「以后都允许」，是否允许？$/);
  assert.equal(d.st.calls.length, n0);
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', id: 'q1', decision: 'auto' }, { confirm: async () => true });
  assert.equal(r.ok, true);
  // 等用户点头那几分钟里它又跑起来了：空闲才能做的照样不做
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'delete' }, { confirm: async () => { d.st.working.add(KID); return true; } });
  assert.equal(r.code, 'busy');
  assert.equal(d.st.calls.filter((c) => c[0] === 'delete').length, 0);
  d.st.working.delete(KID);
  // 撤不回：不同意不做；同意了做，父子表里它没了
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'delete' }, { confirm: async () => false });
  assert.equal(r.code, 'declined');
  assert.ok(F.familyLink(ctx, KID));
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'delete' }, { confirm: async () => true });
  assert.equal(r.ok, true);
  assert.equal(F.familyLink(ctx, KID), null);
  // 账号下任意会话（按 <agent>:<id> 点名）也能管
  r = await F.manageFor(ctx, caller(), { to: `fakeag:${OTHER}`, action: 'review' });
  assert.equal(r.ok, true);
  assert.equal(r.text, '评审已开始');
});

test('没有设置表的驱动：只认模型与档位，别的键丢掉并说一声', async () => {
  const bare = { agent: 'bare', label: 'Bare', live: () => [], available: () => true, normalize: (c, { model }) => ({ model }), configure: async (c, sid, p) => ({ ok: true, applied: 'next', changed: p }) };
  F._setDriverForTest('bare', bare);
  try {
    const r = await F.configureSession(ctx, 'bare', 'bare-sess-1', { model: 'm', settings: { ultracode: true } });
    assert.equal(r.ok, true);
    assert.deepEqual(r.changed, { model: 'm' });
    assert.match(r.note, /只能改模型和推理强度，ultracode 没有改/);
  } finally { F._setDriverForTest('bare', null); }
});

test('回默认也可能是放宽：null / "default" 按驱动报的默认值比；默认值说不清按放宽算；真有一档叫 default 时按那一档；读不到现值就不改', async () => {
  // 权限模式现在是 ask，默认值是 full：写 "default"（这一家没有叫 default 的档）= 回默认 = 放宽，要问
  let asked = 0;
  let r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: 'default' } }, { confirm: async () => { asked++; return false; } });
  assert.equal(r.code, 'declined');
  assert.equal(asked, 1);
  assert.match(r.reason, /权限模式从「询问（ask）」放宽到「完全访问（full）（默认）」/);
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: null } }, { confirm: async () => false });
  assert.equal(r.code, 'declined');
  // 有一档真叫 default：按那一档（plan → default 是放宽，要问；同意后驱动收到的是 'default' 本身）
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { mode: 'default' } }, { confirm: async () => true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(d.st.calls.at(-1), ['configure', KID, { mode: 'default' }]);
  // 默认值说不清（驱动没报）：回默认按放宽算
  const orig = d.settings;
  d.settings = () => orig().map((x) => (x.key === 'permission_mode' ? { ...x, default: undefined } : x));
  asked = 0;
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: null } }, { confirm: async () => { asked++; return false; } });
  assert.equal(asked, 1);
  // 读不到现在的设置：不改（不知道是不是在放宽）
  d.settings = () => { throw new Error('harness 没答'); };
  const before = d.st.calls.length;
  r = await F.configureFor(ctx, caller(), { to: 'fake-line', settings: { permission_mode: 'full' } }, { confirm: async () => true });
  assert.equal(r.ok, false);
  assert.match(r.reason, /读不到 Fake 会话现在的设置（harness 没答），什么都没改/);
  assert.equal(d.st.calls.length, before);
  d.settings = orig;
});

test('树里的会话在那一家已经查不到：按 <agent>:<id> 也认得出（不必在协作空间里）；看信息照实说；delete 把它移出会话树、不另问', async () => {
  const kid = 'fake-sess-0002';
  F.addLink(ctx, 'fake-sess-0003', { parent: KID, title: '孙', agent: 'fakeag', parentAgent: 'fakeag' });
  d.st.exists.delete(KID);
  const t = await F.targetOf(ctx, caller(), `fakeag:${KID}`);
  assert.deepEqual([t.err, t.id, t.agent], [undefined, KID, 'fakeag']);
  let r = await F.describeFor(ctx, caller(), { to: `fakeag:${KID}` });
  assert.deepEqual([r.ok, r.code, r.reason], [false, 'not_found', 'Fake 中查不到此会话，它仍在会话树中；可用 delete 移出。']);
  let asked = 0;
  r = await F.manageFor(ctx, caller(), { to: `fakeag:${KID}`, action: 'delete' }, { confirm: async () => { asked++; return true; } });
  assert.deepEqual([r.ok, r.action, r.text, asked], [true, 'delete', 'Fake 中查不到此会话，已从会话树中移除。', 0]);
  assert.equal(d.st.calls.length, 0, '没有惊动驱动');
  assert.deepEqual(F.familySnapshot(ctx).links, [], '它自己那条与它名下的都清掉');
  // 清完就不在表里了：和从来不认识的一样
  assert.match((await F.targetOf(ctx, caller(), `fakeag:${KID}`)).err, /那边没有会话/);
  assert.match((await F.targetOf(ctx, caller(), `fakeag:${kid}`)).err, /那边没有会话/);
});

test('按名字点到的、只作为父会话留在树里的：delete 一样能收尾；不在链接表里的、别的操作不走这条', async () => {
  d.st.exists.delete(KID);
  let r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'delete' }, { confirm: async () => false });
  assert.equal(r.ok, true, r.reason);
  assert.equal(F.familyLink(ctx, KID), null);
  F.addLink(ctx, ME, { parent: KID, title: '我', parentAgent: 'fakeag' });
  r = await F.manageFor(ctx, caller(), { to: 'parent', action: 'delete' }, { confirm: async () => false });
  assert.equal(r.ok, true, r.reason);
  assert.equal(F.familyLink(ctx, ME), null);
  // 不在表里：照旧先问、再交给驱动
  d.st.exists.delete(OTHER);
  r = await F.manageSession(ctx, 'fakeag', OTHER, 'delete', {}, { confirm: async () => false });
  assert.equal(r.code, 'declined');
  // 别的操作照旧交给驱动
  F.addLink(ctx, KID, { parent: ME, title: '外家线', name: 'fake-line', agent: 'fakeag' });
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'rename', title: '新' });
  assert.equal(r.ok, true);
  assert.deepEqual(d.st.calls.at(-1), ['rename', KID, '新']);
});

test('在不在没有结论（没答上来、抛错）时不收尾：delete 仍要用户点头，不同意就什么都不动', async () => {
  for (const exists of [() => undefined, () => { throw new Error('没连上'); }, async () => { throw new Error('没连上'); }, () => null]) {
    d.exists = exists;
    let asked = 0;
    const r = await F.manageFor(ctx, caller(), { to: `fakeag:${KID}`, action: 'delete' }, { confirm: async () => { asked++; return false; } });
    assert.deepEqual([r.code, asked], ['declined', 1]);
    assert.ok(F.familyLink(ctx, KID), '还在树里');
    assert.equal((await F.describeFor(ctx, caller(), { to: 'fake-line' })).ok, true);
  }
  assert.equal(d.st.calls.length, 0);
});

test('只剩用户本人才能答的卡：不点名答卡说清要提醒用户；会话信息带标记与一行说明；没有这类卡时照旧', async () => {
  let r = await F.describeSession(ctx, 'fakeag', KID);
  assert.equal('userOnlyPending' in r, false, '驱动没有这个钩子：形状不变');
  let own = true;
  d.userOnlyPending = async (c, sid) => own && sid === KID;
  r = await F.describeSession(ctx, 'fakeag', KID);
  assert.equal(r.userOnlyPending, true);
  assert.match(F.describeText(r), /有一张卡只能用户本人在界面上答，请提醒用户打开该会话处理/);
  assert.doesNotMatch(F.describeText(r), /替它答）：/);
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', decision: 'once' });
  assert.deepEqual([r.ok, r.code], [false, 'user_only']);
  assert.match(r.reason, /请提醒用户打开该会话处理/);
  d.st.pending.push({ sid: KID, id: 'q1', kind: 'approval', title: 'a' });
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', decision: 'once' });
  assert.equal(r.code, 'bad_args');
  assert.match(r.reason, /q1（a）/);
  own = false; d.st.pending.length = 0;
  r = await F.manageFor(ctx, caller(), { to: 'fake-line', action: 'answer', decision: 'once' });
  assert.equal(r.code, 'not_found');
  assert.match(r.reason, /没有在等人回答的卡/);
  assert.equal('userOnlyPending' in await F.describeSession(ctx, 'fakeag', KID), false);
});

test('那一家说没有、但还留着它的痕迹（登记读不出来、记录还在）：不当成删了，delete 仍要用户点头；痕迹没问出来的也一样', async () => {
  d.st.exists.delete(KID);
  for (const traces of [() => true, async () => true, () => { throw new Error('读不了'); }, () => undefined]) {
    d.traces = traces;
    let asked = 0;
    const r = await F.manageFor(ctx, caller(), { to: `fakeag:${KID}`, action: 'delete' }, { confirm: async () => { asked++; return false; } });
    assert.deepEqual([r.code, asked], ['declined', 1]);
    assert.ok(F.familyLink(ctx, KID), '还在树里');
  }
  assert.equal(d.st.calls.length, 0);
  d.traces = () => false;
  assert.equal((await F.manageFor(ctx, caller(), { to: `fakeag:${KID}`, action: 'delete' })).ok, true);
  assert.equal(F.familyLink(ctx, KID), null);
});
