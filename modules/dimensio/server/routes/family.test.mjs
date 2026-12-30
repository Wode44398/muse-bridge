// 会话协作的同机接口（family.mjs）与反代的那道闸：浏览器经反代进来带不出 x-dimensio-family-call（harness 的 /api/family/*
// 认它判「是不是 bridge 服务端自己发的」），/agent/family/* 不带同机实例凭据一律不认。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// harness.mjs 经 config/index.mjs 首次加载会在数据根生成 config.json、主机密钥：数据根指到临时目录。
// 必须在任何 bridge 模块加载之前设：静态 import 会提前执行，数据根就定死在仓库根——12-13 在这之前静态 import 了 spaces.mjs，
// 在主仓库里跑这个文件会把测试父子关系写进正在跑的 bridge 的 claude-session-family.json（第二次跑起同名冲突、整文件挂一条）
process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-route-root-'));
const { _setBuiltinLimits } = await import('@bridge/core/collab/spaces.mjs');
// 12-13 起内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });
const { upstreamRequest } = await import('./harness.mjs');
const { handleFamily } = await import('./family.mjs');

test('反代剥掉 x-dimensio-family-call：浏览器冒充不了 bridge 发给 dimensio 的会话消息', () => {
  const url = new URL('http://127.0.0.1:8787/api/harness/api/family/deliver');
  const { path, headers } = upstreamRequest({ 'x-dimensio-family-call': '1', 'content-type': 'application/json' }, url);
  assert.equal(path, '/api/family/deliver');
  assert.equal(headers['x-dimensio-family-call'], undefined);
});

function fakeReq(headers, body = '{}') {
  const req = Readable.from([Buffer.from(body)]);
  req.headers = headers;
  req.method = 'POST';
  req.url = '/agent/family/send';
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}
function fakeRes() {
  const res = { code: 0, body: '' };
  res.writeHead = (c) => { res.code = c; return res; };
  res.end = (b) => { res.body = String(b || ''); };
  return res;
}

test('familyCall：定时任务的 routine / routine-status 在操作白名单里；没开 dimensio 的身份照样拦', async () => {
  const { familyCall } = await import('./harness.mjs');
  await assert.rejects(familyCall({ allowDimensio: true }, 'nope', {}), /unknown family op/);
  for (const op of ['routine', 'routine-status']) await assert.rejects(familyCall({ allowDimensio: false }, op, {}), /dimensio 没开/);
});

test('/agent/family/*：没带凭据 401，带了不认识的凭据也不放行', async () => {
  const r1 = fakeRes();
  await handleFamily('send', fakeReq({}), r1);
  assert.equal(r1.code, 401);
  const r2 = fakeRes();
  await handleFamily('send', fakeReq({ authorization: 'Bearer FAKE-not-a-host-secret' }), r2);
  assert.equal(r2.code, 401);
  assert.equal(JSON.parse(r2.body).ok, false);
});

test('/agent/family/spawn：透传 model（Claude 认得的才收，认不出的丢掉按默认开）', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const { setQueueReplayer } = await import('@bridge/core/runtime/claude-queue.mjs');
  const { _resetFamily } = await import('@bridge/core/runtime/session-family.mjs');
  const { CLAUDE_MODELS } = await import('@bridge/core/config/capabilities.mjs');
  const model = [...CLAUDE_MODELS][0];
  const seen = [];
  // 重放口打桩：记下发起的 /api/chat 请求体，回失败（测试里不真开轮）
  setQueueReplayer(async (rq) => { seen.push(rq.body); return { status: 503, detail: '{"error":"测试不开轮"}' }; });
  try {
    const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
    const spawn = async (extra) => {
      _resetFamily();
      const res = fakeRes();
      const parent = 'dddddddd-0000-4000-8000-00000000000d';
      await handleFamily('spawn', fakeReq(headers, JSON.stringify({ parent, title: '模型透传', prompt: '做事', ...extra })), res);
      return res;
    };
    const r1 = await spawn({ model });
    assert.equal(r1.code, 200);
    assert.equal(JSON.parse(r1.body).ok, false, '重放口打桩成失败');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].model, model, 'model 透传到发起的那一轮');
    const r2 = await spawn({ model: 'not-a-claude-model' });
    assert.equal(r2.code, 200);
    assert.equal(seen.length, 2);
    assert.equal(seen[1].model, undefined, '认不出的模型丢掉');
  } finally {
    setQueueReplayer(null);
  }
});

test('S5c /agent/family/config：harness 来拉协作配置，回 { ok, v:2, agents, spaces }', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const res = fakeRes();
  await handleFamily('config', fakeReq({ authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' }), res);
  assert.equal(res.code, 200);
  const j = JSON.parse(res.body);
  assert.equal(j.ok, true);
  assert.equal(j.v, 2);
  assert.equal(j.settle, true, '这个 bridge 认「只结案」（harness 看到才发）');
  assert.ok(Array.isArray(j.agents) && Array.isArray(j.spaces));
  assert.equal(j.agents.some((a) => a.id === 'dimensio'), false, '不含 dimensio 自己');
});

test('S5c /agent/family/spawn 开别家：agent / model（原样，交给那一家的 normalize）/ effort / cwd 透传；内核回 pending 时等到拿到会话 id 再回', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const G = 'aaaa0000-0000-4000-8000-00000000a9a9';
  const seen = [];
  const fake = {
    agent: 'agy', label: 'Antigravity', live: () => [], caps: { steer: true, stop: true },
    available: () => true, state: () => 'idle', title: () => '', report: () => '', deliver: async () => ({ ok: true, how: 'woke' }),
    normalize: (_c, { model, effort }) => ({ model, effort, note: model === 'weird' ? '没认出模型「weird」，按默认开' : undefined }),
    spawn: async (_c, req) => { seen.push(req); setTimeout(() => req.onSession(G), 30); return { ok: true, id: null, pending: true }; },
  };
  F._resetFamily();
  F._setDriverForTest('agy', fake);
  F._setOpenForeignTimes({ waitFinal: 5000 });   // 等最终结果由内核的 waitFinal 一个计时方管（审查 S5）
  try {
    const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
    const res = fakeRes();
    const parent = 'dddddddd-0000-4000-8000-0000000000d1';
    await handleFamily('spawn', fakeReq(headers, JSON.stringify({ parent, title: '给 agy', prompt: '做事', agent: 'agy', model: 'weird', effort: 'high', cwd: 'E:/w' })), res);
    const j = JSON.parse(res.body);
    assert.equal(j.ok, true, res.body);
    assert.equal(j.id, G, '等到了会话 id');
    assert.equal(j.pending, undefined);
    assert.match(j.callId, /^call_[0-9a-f]{8}$/);
    assert.match(j.note || '', /weird/, 'normalize 的说明带回去');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].model, 'weird');
    assert.equal(seen[0].effort, 'high');
    assert.equal(seen[0].cwd, 'E:/w');
    assert.equal(seen[0].parent.agent, 'dimensio');
    assert.equal(seen[0].depth, 2, '没报层数：发起会话按顶层算，新会话第 2 层');
  } finally { F._setOpenForeignTimes({}); F._resetFamily(); }
});

test('审查 S5：内核已经回了「没开成」之后才晚到的会话——停掉它、不登记、调用保持失败；层数协议：b.depth 和这边算的取大', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const { callById } = await import('@bridge/core/collab/calls.mjs');
  const G = 'aaaa0000-0000-4000-8000-00000000b1b1';
  const reqs = [];
  const stopped = [];
  const fake = {
    agent: 'agy', label: 'Antigravity', live: () => [], caps: { steer: true, stop: true },
    available: () => true, state: () => 'idle', title: () => '', report: () => '', deliver: async () => ({ ok: true, how: 'woke' }),
    stop: async (_c, sid) => { stopped.push(sid); return { ok: true, wasRunning: true }; },
    spawn: async (_c, req) => { reqs.push(req); return { ok: true, id: null, pending: true }; },
  };
  const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
  const { dimensioCollabDriver } = await import('../collab.mjs');
  const admin = contextFor({ kind: 'admin' });
  F._resetFamily();
  F._setDriverForTest('agy', fake);
  F._setDriverForTest('dimensio', dimensioCollabDriver);   // 发起方那家（收件箱在自己那边）
  F._setOpenForeignTimes({ waitFinal: 50 });
  const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
  const parent = 'dddddddd-0000-4000-8000-0000000000d2';
  try {
    const res = fakeRes();
    await handleFamily('spawn', fakeReq(headers, JSON.stringify({ parent, title: '慢的', prompt: '做事', agent: 'agy' })), res);
    const j = JSON.parse(res.body);
    assert.equal(j.ok, false, '等超时：回没开成');
    assert.equal(callById(admin, reqs[0].callId).state, 'failed');
    reqs[0].onSession(G);   // 晚到
    assert.deepEqual(stopped, [G], '晚到的会话被停掉');
    assert.equal(F.familyMaps(admin).parentOf.has(G), false, '不登记');
    assert.equal(callById(admin, reqs[0].callId).state, 'failed', '调用保持失败');
    // 层数：harness 报发起会话在第 3 层（缺省 maxDepth 3）→ 不能再往下开
    const r2 = fakeRes();
    await handleFamily('spawn', fakeReq(headers, JSON.stringify({ parent, title: '再开一层', prompt: '做事', agent: 'agy', depth: 3 })), r2);
    const j2 = JSON.parse(r2.body);
    assert.equal(j2.ok, false);
    assert.equal(j2.code, 'depth');
    // 不合法的 depth 当没给
    F._setOpenForeignTimes({ waitFinal: 5000 });
    fake.spawn = async (_c, req) => { reqs.push(req); return { ok: true, id: 'aaaa0000-0000-4000-8000-00000000b2b2' }; };
    const r3 = fakeRes();
    await handleFamily('spawn', fakeReq(headers, JSON.stringify({ parent, title: '坏层数', prompt: '做事', agent: 'agy', depth: 99 })), r3);
    assert.equal(JSON.parse(r3.body).ok, true);
    assert.equal(reqs.at(-1).depth, 2);
  } finally { F._setOpenForeignTimes({}); F._resetFamily(); }
});

test('12-06 /agent/family/send 只结案：settle 透传给内核——那条调用记成结了、不进对方收件箱；消息请求带了 settle 也不当结案', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const { callById, allCalls } = await import('@bridge/core/collab/calls.mjs');
  const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
  const admin = contextFor({ kind: 'admin' });
  const A = 'aaaaaaaa-0000-4000-8000-0000000000a7';   // Claude 会话（父）
  const P = 'dddddddd-0000-4000-8000-0000000000d7';   // dimensio 会话（子）
  const fakeDim = {
    agent: 'dimensio', label: 'dimensio', live: () => [], caps: { ownInbox: true, steer: true, stop: true, idRe: /^[A-Za-z0-9_-]{8,100}$/ },
    available: () => true, state: () => 'idle', title: () => '', report: () => '',
    deliver: async () => ({ ok: true, how: 'woke' }), note: async () => ({ ok: true }), noteState() {}, async childState() {},
  };
  F._resetFamily();
  F._setDriverForTest('dimensio', fakeDim);
  const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
  const post = async (body) => { const res = fakeRes(); await handleFamily('send', fakeReq(headers, JSON.stringify(body)), res); return JSON.parse(res.body); };
  try {
    F.addLink(admin, P, { parent: A, title: 'dim', name: 'dimmy', agent: 'dimensio' });
    const sent = await F.sendToSession(admin, A, 'dimmy', 'one more thing');
    assert.equal(sent.ok, true);
    const msg = allCalls(admin).find((c) => c.kind === 'message' && c.from.sid === A && c.to.sid === P);
    assert.ok(msg && msg.state === 'running');
    const r = await post({ from: P, to: A, kind: 'note', settle: true, call: msg.id, text: 'handled', status: 'done', receipt: true });
    assert.deepEqual([r.ok, r.how], [true, 'settled']);
    const c = callById(admin, msg.id);
    assert.deepEqual([c.state, c.turns, c.result], ['done', 1, 'handled']);
    assert.equal(F._inbox(admin.key, A).length, 0, '只记台账：父会话的收件箱里没有多出一条汇报');
    // kind 不是 note 的请求带了 settle：路由不透传，照普通消息走——台账里多一条 P → A 的消息调用（测试里 A 没有真会话，送不送得到不管）
    const before = allCalls(admin).filter((x) => x.kind === 'message' && x.from.sid === P && x.to.sid === A).length;
    const m = await post({ from: P, to: A, kind: 'message', settle: true, text: 'hello' });
    assert.notEqual(m.how, 'settled');
    assert.equal(allCalls(admin).filter((x) => x.kind === 'message' && x.from.sid === P && x.to.sid === A).length, before + 1, '按消息记了一条调用');
    assert.deepEqual([callById(admin, msg.id).state, callById(admin, msg.id).turns], ['done', 1], '先前结掉的那条没被再动');
    // cover 透传：P 接任改挂到 S 之后，原父会话 A 发的消息被「只结案」并注明是被汇报覆盖的——内核改成回执送回 A（how 不再是 settled）
    const S = 'aaaaaaaa-0000-4000-8000-0000000000a8';
    assert.equal(F.reparentChildren(admin, A, { agent: 'claude', sid: S, title: 's' }).ok, true);
    const { newCall } = await import('@bridge/core/collab/calls.mjs');
    const asked = newCall(admin, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'dimensio', sid: P }, brief: { title: '', text: '接任之后问的' }, receipt: true, state: 'running' });
    const rc = await post({ from: P, to: A, kind: 'note', settle: true, cover: 'report', call: asked.id, text: '给 A 的答复', status: 'done', receipt: true });
    assert.deepEqual([rc.ok, rc.how], [true, 'queued'], 'cover 到了内核：照回执送');
    assert.ok(F._inbox(admin.key, A).some((i) => i.kind === 'receipt' && i.call === asked.id));
  } finally { F._setDriverForTest('dimensio', null); F._resetFamily(); }
});
// 测试里的 agy 驱动：管会话的几样都有（设置带 loosens、删除撤不回、一张在等的卡、读消息）
function fakeAgy(seen) {
  return {
    agent: 'agy', label: 'Antigravity', live: () => [], caps: { steer: true, stop: true },
    available: () => true, state: () => 'idle', title: () => '', report: () => '', deliver: async () => ({ ok: true, how: 'woke' }),
    exists: async () => true,
    normalize: (_c, { model, effort }) => ({ ...(model ? { model } : {}), ...(effort && effort !== 'bogus' ? { effort } : {}) }),
    settings: () => [
      { key: 'model', label: '模型', value: 'gemini-x' },
      { key: 'effort', label: '推理强度', value: 'high' },
      { key: 'permission_mode', label: '权限模式', value: 'default', choices: [{ id: 'default' }, { id: 'auto' }, { id: 'bypass' }], loosens: ['default', 'auto', 'bypass'], when: 'live' },
    ],
    configure: async (_c, sid, patch) => { seen.push(['configure', sid, patch]); return { ok: true, applied: 'live', changed: patch, note: 'N' }; },
    stop: async (_c, sid) => { seen.push(['stop', sid]); return { ok: true, wasRunning: true }; },
    actions: {
      rename: { run: async (_c, sid, a) => { seen.push(['rename', sid, a]); return { ok: true }; } },
      delete: { irreversible: true, run: async (_c, sid) => { seen.push(['delete', sid]); return { ok: true }; } },
      answer: { run: async (_c, sid, a) => { seen.push(['answer', sid, a]); return { ok: true, text: '已替它批准这一次。' }; } },
    },
    pending: async () => [{ id: 'c1', kind: 'approval', title: 'Bash：ls', answerWith: 'decision' }],
    read: async (_c, _sid, { limit }) => ({ title: 'agy 子', running: false, messages: [{ role: 'user', text: '问' }, { role: 'assistant', text: '答' }, { role: 'assistant', text: '再答' }].slice(-limit) }),
  };
}

test('/agent/family/configure | stop（老 harness 用）：目标按内核 targetOf 认——自己开的子会话、<agent>:<id> 点名的任意会话；认不出的不交给驱动', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
  const admin = contextFor({ kind: 'admin' });
  const G = 'aaaa0000-0000-4000-8000-00000000c1c1';      // agy 子会话（dimensio 会话开的）
  const H = 'aaaa0000-0000-4000-8000-00000000c2c2';      // agy 子会话（Claude 会话开的）
  const P = 'dddddddd-0000-4000-8000-0000000000e1';      // dimensio 父会话
  const C = 'cccccccc-0000-4000-8000-0000000000e1';      // Claude 父会话
  const seen = [];
  F._resetFamily();
  F._setDriverForTest('agy', fakeAgy(seen));
  const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
  const post = async (op, body) => { const res = fakeRes(); await handleFamily(op, fakeReq(headers, JSON.stringify(body)), res); assert.equal(res.code, 200, res.body); return JSON.parse(res.body); };
  try {
    F.addLink(admin, G, { parent: P, title: 'agy 子', name: 'agy-kid', agent: 'agy', parentAgent: 'dimensio' });
    F.addLink(admin, H, { parent: C, title: 'Claude 开的', name: 'agy-other', agent: 'agy' });
    // 改设置：null 原样到内核（= 回到默认），没给的键不带
    const r = await post('configure', { from: P, to: G, model: null, effort: 'high', cwd: 'E:/w' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual([r.target, r.agent, r.applied, r.effort, r.title], [G, 'agy', 'live', 'high', 'agy 子']);
    assert.match(r.note, /N/);
    assert.deepEqual(seen.at(-1), ['configure', G, { model: null, effort: 'high' }]);
    await post('configure', { from: P, to: G, effort: 'low' });
    assert.deepEqual(seen.at(-1), ['configure', G, { effort: 'low' }], '没带 model：不动模型');
    // 那一家不认的写法：内核照实报错，什么都没改
    const bad = await post('configure', { from: P, to: G, effort: 'bogus' });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /不认 effort「bogus」/);
    const st = await post('stop', { from: P, to: G });
    assert.deepEqual([st.ok, st.target, st.wasRunning], [true, G, true]);
    assert.deepEqual(seen.at(-1), ['stop', G]);
    // 不相干的 dimensio 会话写裸 id：认不出，不交给驱动；写成 <agent>:<id> 点名就能管（同一身份本来就能经 bridge 操作管它）
    const n = seen.length;
    const no1 = await post('stop', { from: 'dddddddd-0000-4000-8000-0000000000e2', to: G });
    assert.equal(no1.ok, false);
    assert.match(no1.error, /找不到会话/);
    assert.equal((await post('configure', { from: P, to: '', effort: 'high' })).ok, false);
    assert.equal(seen.length, n);
    const direct = await post('stop', { from: 'dddddddd-0000-4000-8000-0000000000e2', to: 'agy:' + H });
    assert.deepEqual([direct.ok, direct.target, direct.relation], [true, H, 'other']);
    assert.deepEqual(seen.at(-1), ['stop', H]);
  } finally { F._setDriverForTest('agy', null); F._resetFamily(); }
});

test('/agent/family/manage：info / configure / stop / read / 操作都交给内核，回结构化结果 + 按 dimensio 工具名渲染的 text；放宽与删除先回 confirm，带 confirmed:true 才做', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
  const admin = contextFor({ kind: 'admin' });
  const G = 'aaaa0000-0000-4000-8000-00000000c3c3';
  const P = 'dddddddd-0000-4000-8000-0000000000e3';
  const seen = [];
  F._resetFamily();
  F._setDriverForTest('agy', fakeAgy(seen));
  const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
  const post = async (body) => { const res = fakeRes(); await handleFamily('manage', fakeReq(headers, JSON.stringify({ from: P, to: G, ...body })), res); assert.equal(res.code, 200, res.body); return JSON.parse(res.body); };
  try {
    F.addLink(admin, G, { parent: P, title: 'agy 子', name: 'agy-kid3', agent: 'agy', parentAgent: 'dimensio' });
    const info = await post({ action: 'info' });
    assert.equal(info.ok, true, JSON.stringify(info));
    assert.deepEqual(info.settings.map((s) => s.key), ['model', 'effort', 'permission_mode']);
    assert.deepEqual(info.actions.map((a) => a.name), ['rename', 'delete', 'answer']);
    assert.match(info.text, /能改的设置（ConfigureSession/);
    assert.match(info.text, /ManageSession 的 action/);
    assert.match(info.text, /StopSession/);
    assert.match(info.text, /c1：approval/);
    // 缺省 action = info
    assert.equal((await post({})).settings.length, 3);

    // 放宽：没带 confirmed 回 confirm（问句由内核拼），驱动没被调
    const n = seen.length;
    const ask = await post({ action: 'configure', settings: { permission_mode: 'bypass' } });
    assert.deepEqual([ask.ok, ask.code], [false, 'declined']);
    assert.match(ask.confirm.question, /^dimensio 请求把 Antigravity 会话「agy 子」的权限模式从「default」放宽到「bypass」，是否允许？$/);
    assert.equal(seen.length, n);
    const yes = await post({ action: 'configure', settings: { permission_mode: 'bypass' }, confirmed: true });
    assert.equal(yes.ok, true, JSON.stringify(yes));
    assert.deepEqual(seen.at(-1), ['configure', G, { permission_mode: 'bypass' }]);
    assert.match(yes.text, /^已把Antigravity 会话「agy 子」改成：权限模式 bypass。它正在跑/);
    // 不放宽的改动不问；不认识的键照实拒
    assert.equal((await post({ action: 'configure', model: 'gemini-y' })).ok, true);
    const unk = await post({ action: 'configure', settings: { speed: 'fast' } });
    assert.equal(unk.ok, false);
    assert.match(unk.text, /没有这些设置：speed/);

    // 停、读
    const st = await post({ action: 'stop' });
    assert.match(st.text, /已停下Antigravity 会话「agy 子」这一轮/);
    const rd = await post({ action: 'read', args: { limit: 2 } });
    assert.equal(rd.ok, true);
    assert.deepEqual(rd.messages, [{ role: 'assistant', text: '答' }, { role: 'assistant', text: '再答' }]);
    assert.match(rd.text, /最近 2 条消息[\s\S]*\[assistant\]\n再答/);

    // 操作：answer 点名一张卡；不支持的照实说
    const an = await post({ action: 'answer', args: { id: 'c1', decision: 'once' } });
    assert.equal(an.text, '已替它批准这一次。');
    assert.deepEqual(seen.at(-1), ['answer', G, { decision: 'once', id: 'c1' }]);
    const rn = await post({ action: 'rename', args: { title: '新名字', to: 'evil' } });
    assert.equal(rn.ok, true);
    assert.deepEqual(seen.at(-1), ['rename', G, { title: '新名字' }], 'args 里的 to / action 不会顶掉目标');
    const fk = await post({ action: 'fork' });
    assert.equal(fk.ok, false);
    assert.match(fk.text, /不支持「fork」/);

    // 删除：撤不回，先回 confirm；同意后才做，做完内核清掉父子台账
    const d1 = await post({ action: 'delete' });
    assert.deepEqual([d1.ok, d1.code], [false, 'declined']);
    assert.match(d1.confirm.question, /^dimensio 请求删除 ?Antigravity 会话「agy 子」，是否允许？$/);
    assert.ok(!seen.some((x) => x[0] === 'delete'));
    const d2 = await post({ action: 'delete', confirmed: true });
    assert.equal(d2.ok, true);
    assert.match(d2.text, /已删除/);
    assert.equal(F.familyLink(admin, G), null);

    // 认不出的目标：不交给驱动
    const m = seen.length;
    const none = await post({ from: 'dddddddd-0000-4000-8000-0000000000e4', to: 'nope-nope', action: 'rename', args: { title: 'x' } });
    assert.equal(none.ok, false);
    assert.equal(seen.length, m);
    assert.equal((await post({ to: '' })).ok, false);
  } finally { F._setDriverForTest('agy', null); F._resetFamily(); }
});

test('/agent/family/gone：只清挂在 dimensio 名下的那个会话；别家的 id 不动、重复来的不报错；清完「在干活」的记号也没了', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
  const { busTap } = await import('@bridge/core/runtime/bus.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const { dimensioCollabDriver } = await import('../collab.mjs');
  F._resetFamily();
  const ctx = contextFor({ kind: 'admin', user: null });
  const P = 'aaaaaaaa-0000-4000-8000-0000000000e1', C = 'cccccccc-0000-4000-8000-0000000000e2', D = 'dddddddd-0000-4000-8000-0000000000e3';
  const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
  const goneOf = async (id) => { const res = fakeRes(); await handleFamily('gone', fakeReq(headers, JSON.stringify({ id })), res); return { code: res.code, ...JSON.parse(res.body) }; };
  F.addLink(ctx, D, { parent: P, title: 'dim', agent: 'dimensio' });
  F.addLink(ctx, C, { parent: P, title: 'claude' });
  dimensioCollabDriver.noteState(ctx, D, true);
  const seen = [];
  const off = busTap((k, ev) => { if (k === ctx.key && ev.type === 'family') seen.push(ev); });
  try {
    for (const id of [C, P, '', 'constructor']) {
      const r = await goneOf(id);
      assert.equal(r.code, 200);
      assert.equal(r.ok, false, id);
    }
    assert.ok(F.familyLink(ctx, C) && F.familyLink(ctx, D), '别家的都还在');
    assert.deepEqual(await goneOf(D), { code: 200, ok: true });
    assert.equal(F.familyLink(ctx, D), null);
    assert.ok(F.familyLink(ctx, C));
    assert.equal(dimensioCollabDriver.state(ctx, D), 'idle');
    assert.deepEqual(seen.map((e) => [e.sessionId, e.child, e.agent, e.gone]), [[P, D, 'dimensio', true]]);
    assert.equal((await goneOf(D)).code, 200, '重复来的照样 200');
    assert.equal(seen.length, 1);
  } finally { off(); F._resetFamily(); }
});

test('/agent/family/gone：只剩 dimensio 的成员也能清（不因为没有 Claude 就 403），清的只是他自己那份', async () => {
  const users = await import('@bridge/core/users.mjs');
  const { mintAgentDeviceToken, agentDeviceTokenCtx } = await import('@bridge/core/runtime/agent-device-token.mjs');
  const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  F._resetFamily();
  await users.createUser('dimonly', 'pw-dimonly-123', 'pro');
  users.setAgents('dimonly', ['dimensio']);
  const uid = users.getUser('dimonly').id || 'dimonly';
  const { ctx } = agentDeviceTokenCtx(mintAgentDeviceToken(uid, 'dimensio'));
  const admin = contextFor({ kind: 'admin', user: null });
  assert.equal(!!ctx.allowClaude, false, '前提：没有 Claude');
  const P = 'aaaaaaaa-0000-4000-8000-0000000000f1', D = 'dddddddd-0000-4000-8000-0000000000f3';
  F.addLink(ctx, D, { parent: P, title: 'dim', agent: 'dimensio' });
  F.addLink(admin, D, { parent: P, title: 'dim', agent: 'dimensio' });
  try {
    const headers = { authorization: 'Bearer ' + mintAgentDeviceToken(uid, 'dimensio') };
    const st = fakeRes();
    await handleFamily('state', fakeReq(headers, JSON.stringify({ sid: D, working: true })), st);
    assert.equal(st.code, 403, '前提：别的操作照旧要有 Claude 或别家');
    const res = fakeRes();
    await handleFamily('gone', fakeReq(headers, JSON.stringify({ id: D })), res);
    assert.equal(res.code, 200, res.body);
    assert.equal(JSON.parse(res.body).ok, true);
    assert.equal(F.familyLink(ctx, D), null);
    assert.ok(F.familyLink(admin, D), '管理员那份不动');
  } finally { F._resetFamily(); }
});

test('familyCall：gone 在操作白名单里', async () => {
  const { familyCall } = await import('./harness.mjs');
  await assert.rejects(familyCall({ allowDimensio: false }, 'gone', {}), /dimensio 没开/);
});

test('/agent/family/gone：规划者先删、链接已经没了的 dimensio 组员，删掉后也从工作组里清掉；台账误记成 dimensio 的 Claude 会话不动', async () => {
  const { ensureHostSecret } = await import('@bridge/core/runtime/host-secret.mjs');
  const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
  const { busTap } = await import('@bridge/core/runtime/bus.mjs');
  const { tryStartGen, clearCurrentGenIfMatches } = await import('@bridge/core/runtime/gen.mjs');
  const { newCall, callById } = await import('@bridge/core/collab/calls.mjs');
  const { setSpace } = await import('@bridge/core/collab/spaces.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const G = await import('@bridge/core/collab/groups.mjs');
  F._resetFamily();
  G.registerGroupHooks();
  const ctx = contextFor({ kind: 'admin', user: null });
  const ws = mkdtempSync(path.join(tmpdir(), 'family-gone-space-'));
  setSpace(ctx, { path: ws, on: true });
  const P = 'aaaaaaaa-0000-4000-8000-0000000000a7', C = 'cccccccc-0000-4000-8000-0000000000a8', D = 'dddddddd-0000-4000-8000-0000000000a9', X = 'eeeeeeee-0000-4000-8000-0000000000aa';
  const spawned = (agent, sid) => {
    const c = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: P }, to: { agent, sid }, brief: { title: 't', text: 'x' }, ws, state: 'done' });
    F.addLink(ctx, sid, { parent: P, title: 't', call: c.id, ...(agent === 'claude' ? {} : { agent }) });
    G.invalidateGroups(ctx);
    return c.id;
  };
  const call = spawned('dimensio', D);
  spawned('claude', C);
  const gid = G.groupOfSession(ctx, 'claude', P, { sync: true }).id;
  const refs = () => G.groupById(ctx, gid).members.map((m) => m.ref);
  const headers = { authorization: 'Bearer ' + ensureHostSecret(), 'x-bridge-agent': 'dimensio' };
  const goneOf = async (id) => { const res = fakeRes(); await handleFamily('gone', fakeReq(headers, JSON.stringify({ id })), res); return JSON.parse(res.body); };
  F.sessionGone(ctx, P, { agent: 'claude' });
  assert.equal(F.familyLink(ctx, D), null, '前提：链接随规划者删掉了');
  assert.ok(refs().includes('dimensio:' + D), '前提：还留在组里');
  const wrong = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: C }, to: { agent: 'dimensio', sid: X }, brief: { title: '', text: 'x' }, state: 'done' });
  const g = { sessionId: X, userText: 'x', startedAt: 1, done: false, events: [], subscribers: new Set(), abort: new AbortController() };
  assert.ok(tryStartGen(ctx.key, g).ok);
  const seen = [];
  const off = busTap((k, ev) => { if (k === ctx.key && ev.type === 'family') seen.push(ev); });
  try {
    assert.equal((await goneOf(X)).ok, false);
    assert.notEqual(callById(ctx, wrong.id).to.gone, true);
    assert.equal((await goneOf('dddddddd-0000-4000-8000-0000000000ff')).ok, false, '从没往来过的');
    assert.deepEqual(await goneOf(D), { ok: true });
    assert.deepEqual(refs(), ['claude:' + C]);
    assert.equal(callById(ctx, call).to.gone, true, '调用台账里不再可寻址');
    assert.deepEqual(seen, [], '没清到链接：不发事件');
  } finally { off(); clearCurrentGenIfMatches(ctx.key, g); setSpace(ctx, { path: ws, on: false }); F._resetFamily(); }
});
