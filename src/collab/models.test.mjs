// 各家可选的模型与档位、跨家的 auto:<档>（collab/models.mjs，12-09）：
//   · 解析：有阶梯 → 换成具体型号与档位；那一家自己解析（native）→ 原样交过去；没有阶梯 → 默认模型 + 按难度取的档位（夹到这一家有的档位），
//     note 写明；驱动的钩子抛错也照开；调用方自己写的 effort 压过档位算出来的；
//   · 内核 openForeign：driver.spawn 收到的是解析后的 model / effort，开会话的结果 note 里有说明；
//   · Claude 驱动的 normalize（别家给 Claude 开会话）：范围没开 → 默认模型 + 按难度取的档位；
//   · collab.agents：每家多 models / efforts / auto。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'collab-models-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const M = await import('./models.mjs');
const F = await import('../runtime/session-family.mjs');
const { setQueueReplayer } = await import('../runtime/claude-queue.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('./spaces.mjs');
const { registerCollabDriver } = await import('./drivers.mjs');
const { collabAgents } = await import('./service.mjs');
const { claudeDriver } = await import('./claude-driver.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;

test('tierOf / fitEffort：只认四档；档位夹到这一家有的里（往弱的夹，再没有取最弱）；档位表拿不到就原样', () => {
  assert.equal(M.tierOf('auto:top'), 'top');
  assert.equal(M.tierOf(' AUTO:Light '), 'light');
  assert.equal(M.tierOf('auto:max'), '');
  assert.equal(M.tierOf('gpt-6.1-sol'), '');
  assert.equal(M.tierOf(undefined), '');
  assert.equal(M.fitEffort('xhigh', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']), 'xhigh');
  assert.equal(M.fitEffort('xhigh', ['low', 'medium', 'high']), 'high');
  assert.equal(M.fitEffort('low', ['medium', 'high']), 'medium');
  assert.equal(M.fitEffort('xhigh', []), 'xhigh');
  assert.equal(M.fitEffort('xhigh', ['fast', 'slow']), '');
});

// —— resolveAutoFor：三种落法 ——
const ladderDriver = {
  agent: 'codex', label: 'Codex', live: () => [],
  models: () => ({ efforts: [{ id: 'low', label: 'Light' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: 'Extra High' }] }),
  autoTier: (ctx, tier) => ({ top: { model: 'gpt-6-astra', effort: 'max', label: '6 Astra' }, hard: { model: 'gpt-6.1-sol', effort: 'high' }, normal: { model: 'gpt-5.6-terra', effort: '' }, light: null }[tier]),
};
const plainDriver = {
  agent: 'agy', label: 'Antigravity', live: () => [],
  models: () => ({ models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }], efforts: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] }),
};

test('resolveAutoFor 有阶梯：换成那一档的型号与档位，note 写落到哪；调用方写的 effort 压过档位；不是 auto 写法原样回', () => {
  const ctx = { key: 'r1' };
  const top = M.resolveAutoFor(ctx, 'codex', { model: 'auto:top' }, ladderDriver);
  assert.equal(top.model, 'gpt-6-astra');
  assert.equal(top.effort, 'max');
  assert.deepEqual(top.auto, { tier: 'top', mode: 'ladder' });
  assert.match(top.note, /auto:top 按调用策略落到 Codex 的 6 Astra · max/);
  const own = M.resolveAutoFor(ctx, 'codex', { model: 'auto:hard', effort: 'low' }, ladderDriver);
  assert.deepEqual([own.model, own.effort], ['gpt-6.1-sol', 'low']);
  const noEff = M.resolveAutoFor(ctx, 'codex', { model: 'auto:normal' }, ladderDriver);
  assert.deepEqual([noEff.model, noEff.effort], ['gpt-5.6-terra', undefined], '阶梯没定档位 = 按模型自己的默认');
  // 这一档阶梯里没有：按默认模型开、档位按难度
  const light = M.resolveAutoFor(ctx, 'codex', { model: 'auto:light' }, ladderDriver);
  assert.deepEqual([light.model, light.effort, light.auto.mode], [undefined, 'low', 'default']);
  // 不是 auto 写法：原样
  assert.deepEqual(M.resolveAutoFor(ctx, 'codex', { model: 'gpt-6.1-sol', effort: 'high' }, ladderDriver), { model: 'gpt-6.1-sol', effort: 'high' });
});

test('resolveAutoFor 没有阶梯：不给型号（= 默认模型），思考档按难度取并夹到这一家有的档位，note 写明；绝不报错', () => {
  const ctx = { key: 'r2' };
  const top = M.resolveAutoFor(ctx, 'agy', { model: 'auto:top' }, plainDriver);
  assert.equal(top.model, undefined);
  assert.equal(top.effort, 'high', 'xhigh 夹到 agy 有的最强档');
  assert.deepEqual(top.auto, { tier: 'top', mode: 'default' });
  assert.match(top.note, /Antigravity 没有生效的档位阶梯，auto:top 按它的默认模型开的（思考档 high）/);
  assert.equal(M.resolveAutoFor(ctx, 'agy', { model: 'auto:normal' }, plainDriver).effort, 'medium');
  assert.equal(M.resolveAutoFor(ctx, 'agy', { model: 'auto:light', effort: 'high' }, plainDriver).effort, 'high', '调用方写的压过');
  // 没有 models 钩子、没有驱动、钩子抛错：一样按默认模型开
  const bare = M.resolveAutoFor(ctx, 'zz-none', { model: 'auto:hard' }, null);
  assert.deepEqual([bare.model, bare.effort, bare.auto.mode], [undefined, 'high', 'default']);
  const boom = { agent: 'zz-boom', live: () => [], models() { throw new Error('x'); }, autoTier() { throw new Error('y'); } };
  const b = M.resolveAutoFor(ctx, 'zz-boom', { model: 'auto:top' }, boom);
  assert.deepEqual([b.model, b.effort, b.auto.mode], [undefined, 'xhigh', 'default']);
});

test('resolveAutoFor native：那一家自己解析 auto:<档>（dimensio）→ 原样交过去，不加 note', () => {
  const d = { agent: 'dimensio', live: () => [], autoTier: () => ({ native: true }) };
  const r = M.resolveAutoFor({ key: 'r3' }, 'dimensio', { model: 'AUTO:Hard' }, d);
  assert.deepEqual(r, { model: 'auto:hard', effort: undefined, auto: { tier: 'hard', mode: 'native' } });
});

test('agentModels：ladder 给四档落点、native 只给说明、default 给四档档位；models / efforts 规整（去重、空的省略）', () => {
  const ctx = { key: 'r4' };
  const lad = M.agentModels(ctx, ladderDriver);
  assert.equal(lad.auto.mode, 'ladder');
  assert.deepEqual(lad.auto.tiers.top, { model: 'gpt-6-astra', label: '6 Astra', effort: 'max' });
  assert.deepEqual(lad.auto.tiers.normal, { model: 'gpt-5.6-terra', label: 'gpt-5.6-terra' });
  assert.deepEqual(lad.auto.tiers.light, { effort: 'low' }, '阶梯里缺的那一档按默认');
  assert.equal(lad.models, undefined, '驱动没给 models 就省略');
  assert.deepEqual(lad.efforts.map((e) => e.label), ['Light', 'Medium', 'High', 'Extra High']);
  const pl = M.agentModels(ctx, plainDriver);
  assert.equal(pl.auto.mode, 'default');
  assert.deepEqual(pl.auto.tiers, { top: { effort: 'high' }, hard: { effort: 'high' }, normal: { effort: 'medium' }, light: { effort: 'low' } });
  assert.deepEqual(pl.models, [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }]);
  const nat = M.agentModels(ctx, { agent: 'dimensio', live: () => [], models: () => ({ efforts: ['low', 'high'], models: [{ id: 'a' }, { id: 'a' }, { id: '' }] }), autoTier: () => ({ native: true }) });
  assert.equal(nat.auto.mode, 'native');
  assert.equal(nat.auto.tiers, undefined);
  assert.deepEqual(nat.models, [{ id: 'a', label: 'a' }]);
  assert.deepEqual(nat.efforts, [{ id: 'low', label: 'low' }, { id: 'high', label: 'high' }]);
});

// —— 内核 openForeign：开别家会话时 auto:<档> 生效 ——
function fakeDriver(agent, label, extra = {}) {
  const log = [];
  let n = 0;
  const d = {
    agent, label, live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: SID_RE },
    available: () => true, log,
    state: () => 'idle', title: () => '', report: () => '',
    async spawn(ctx, req) {
      log.push(req);
      const id = `${agent}-sess-${String(++n).padStart(4, '0')}`;
      req.onSession(id);
      return { ok: true, id };
    },
    async deliver() { return { ok: true, how: 'woke' }; },
    ...extra,
  };
  return d;
}

let dir, ctx, keyN = 0;
beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'collab-models-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'cm' + (++keyN), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, agents: ['claude', 'agy', 'codex'] };
  setQueueReplayer(async () => ({ status: 200, res: { writableEnded: false, chunks: [] } }));
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('openForeign：auto:<档> 按那一家的阶梯落到具体型号与档位再交给 normalize；结果 note 写落到哪', async () => {
  const seen = [];
  const codex = fakeDriver('codex', 'Codex', {
    autoTier: ladderDriver.autoTier,
    normalize(c, { model, effort }) { seen.push({ model, effort }); return { model, effort }; },
  });
  F._setDriverForTest('codex', codex);
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'codex', title: '审接口', prompt: '审一下', background: 'b', model: 'auto:top' });
  assert.equal(r.ok, true);
  assert.deepEqual(seen, [{ model: 'gpt-6-astra', effort: 'max' }], 'normalize 收到的已经是具体型号');
  assert.deepEqual([codex.log[0].model, codex.log[0].effort], ['gpt-6-astra', 'max']);
  assert.match(r.note, /auto:top 按调用策略落到 Codex 的 6 Astra · max/);
});

test('openForeign：没有阶梯的一家写 auto:<档> 照开——不给型号、档位按难度取，normalize 的说明接在后面；不写 auto 的不受影响', async () => {
  const agy = fakeDriver('agy', 'Antigravity', {
    models: plainDriver.models,
    normalize(c, { model, effort }) { return { model, effort, ...(effort === 'medium' ? { note: '（normalize 的说明）' } : {}) }; },
  });
  F._setDriverForTest('agy', agy);
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '看图', prompt: 'p', model: 'auto:normal' });
  assert.equal(r.ok, true);
  assert.deepEqual([agy.log[0].model, agy.log[0].effort], [undefined, 'medium']);
  assert.match(r.note, /^Antigravity 没有生效的档位阶梯，auto:normal 按它的默认模型开的（思考档 medium）。 （normalize 的说明）$/);
  const r2 = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '看图2', prompt: 'p', model: 'gemini-4-neon', effort: 'low' });
  assert.equal(r2.ok, true);
  assert.deepEqual([agy.log[1].model, agy.log[1].effort], ['gemini-4-neon', 'low']);
  assert.equal(r2.note, undefined);
});

test('Claude 驱动的 normalize（别家给 Claude 开会话）：调用策略「发起新会话」范围没开 → 默认模型 + 按难度取的档位，note 写明', () => {
  const n = claudeDriver.normalize(ctx, { model: 'auto:hard' });
  assert.equal(n.model, undefined);
  assert.equal(n.effort, 'high');
  assert.match(n.note, /Claude 没有生效的档位阶梯，auto:hard 按它的默认模型开的（思考档 high）/);
  assert.doesNotMatch(n.note, /不认 model/);
  // 照旧：认得的原样、认不出的丢掉
  assert.deepEqual(claudeDriver.normalize(ctx, { model: 'claude-opus-5-5', effort: 'xhigh' }), { model: 'claude-opus-5-5', effort: 'xhigh' });
  assert.match(claudeDriver.normalize(ctx, { model: 'gpt-6' }).note, /Claude 不认 model「gpt-6」/);
});

test('collab.agents：每家多 models / efforts / auto（Claude 的清单与厂商档位名、扩展驱动给的、没有 models 钩子的只有 auto）', () => {
  const undo = [
    registerCollabDriver({ agent: 'zz-lad', label: 'ZZ 阶梯', live: () => [], ...ladderDriver, agent: 'zz-lad' }),
    registerCollabDriver({ agent: 'zz-bare', label: 'ZZ 裸', live: () => [] }),
  ];
  try {
    const c = { ...ctx, agents: ['claude', 'zz-lad', 'zz-bare'] };
    const { agents } = collabAgents(c);
    const by = Object.fromEntries(agents.map((a) => [a.id, a]));
    // 原来的字段照旧
    assert.equal(typeof by.claude.hint, 'string');
    assert.equal(by.claude.hintBy, 'default');
    // Claude：官方清单（默认模型带 default）、档位、范围没开 → default
    assert.ok(by.claude.models.some((m) => m.id === 'claude-opus-5-6' && m.default === true));
    assert.deepEqual(by.claude.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(by.claude.auto.mode, 'default');
    assert.deepEqual(by.claude.auto.tiers.top, { effort: 'xhigh' });
    // 扩展驱动给了阶梯
    assert.equal(by['zz-lad'].auto.mode, 'ladder');
    assert.equal(by['zz-lad'].auto.tiers.hard.model, 'gpt-6.1-sol');
    assert.deepEqual(by['zz-lad'].efforts.map((e) => e.label), ['Light', 'Medium', 'High', 'Extra High']);
    // 什么钩子都没有：没有 models / efforts，auto 照样能写（default，档位原样按难度）
    assert.equal(by['zz-bare'].models, undefined);
    assert.equal(by['zz-bare'].efforts, undefined);
    assert.equal(by['zz-bare'].auto.mode, 'default');
    assert.deepEqual(by['zz-bare'].auto.tiers.light, { effort: 'low' });
  } finally { for (const u of undo) u(); }
});

test('Claude 有阶梯（调用策略「发起新会话」范围开着）：别家给 Claude 开会话写 auto:<档> 落到策略指定的型号与档位；collab.agents 的 Claude 一栏是 ladder', async () => {
  const D = await import('../runtime/dispatch-policy.mjs');
  const { HOST_OWNER } = await import('../runtime/principal.mjs');
  D._resetPolicyForTests();
  D.updatePolicy(ctx, { scope: { session: true } });
  D.notePolicyOwner(HOST_OWNER, ctx);
  D.saveStrategy(ctx, { id: 's-00000000', overrides: { light: { model: 'haiku', effort: 'low' }, hard: { model: 'sonnet', effort: '' } } });
  try {
    const n = claudeDriver.normalize(ctx, { model: 'auto:light' });
    assert.match(n.model, /^claude-haiku-/);
    assert.equal(n.effort, 'low');
    assert.match(n.note, /auto:light 按调用策略落到 Claude 的 Haiku .* · low/);
    const h = claudeDriver.normalize(ctx, { model: 'auto:hard', effort: 'max' });
    assert.match(h.model, /^claude-sonnet-/);
    assert.equal(h.effort, 'max', '调用方写的档位压过');
    const by = Object.fromEntries(collabAgents(ctx).agents.map((a) => [a.id, a]));
    assert.equal(by.claude.auto.mode, 'ladder');
    assert.match(by.claude.auto.tiers.light.model, /^claude-haiku-/);
    assert.equal(by.claude.auto.tiers.light.effort, 'low');
    assert.equal(by.claude.auto.tiers.hard.effort, undefined, '没定档位 = 按模型默认，不写 effort');
  } finally { D._resetPolicyForTests(); }
});
