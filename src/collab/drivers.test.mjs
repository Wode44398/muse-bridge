// 驱动登记表 + Claude 驱动（给定假 gen，live 的字段齐全；等人的卡、后台悬停、来源、标题都带出来）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerCollabDriver, collabDrivers, allCollabDrivers, _resetCollabDrivers } from './drivers.mjs';
import { normRun } from './presence.mjs';
import { claudeDriver, _setTitleResolver } from './claude-driver.mjs';
import { tryStartGen, clearCurrentGenIfMatches } from '../runtime/gen.mjs';
import { sessionQuestions } from '../runtime/questions.mjs';
import { postNotice, noticeRunStart, _resetNotices } from '../runtime/notices.mjs';
import * as Peers from '../runtime/session-peers.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-drivers-'));
// 标题回退走的标题链换成假的（不读盘）；需要的测试自己再换
_setTitleResolver(async () => '');
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

test('登记表：形状不对的拒；按 ctx.agents 过滤；撤销只撤自己那份', () => {
  _resetCollabDrivers();
  assert.throws(() => registerCollabDriver({ agent: 'x' }));
  assert.throws(() => registerCollabDriver(null));
  const off = registerCollabDriver({ agent: 'claude', label: 'Claude', live: () => [] });
  registerCollabDriver({ agent: 'agy', label: 'Antigravity', live: () => [] });
  assert.deepEqual(allCollabDrivers().map((d) => d.agent), ['claude', 'agy']);
  assert.deepEqual(collabDrivers({ agents: ['agy', 'studio'] }).map((d) => d.agent), ['agy']);
  assert.deepEqual(collabDrivers({}).map((d) => d.agent), [], '没有 agents 的身份什么都看不到');
  const newer = { agent: 'claude', label: 'C2', live: () => [] };
  registerCollabDriver(newer);
  off();   // 已经被顶掉了：不误删后来的
  assert.equal(allCollabDrivers().find((d) => d.agent === 'claude'), newer);
  _resetCollabDrivers();
});

test('Claude 驱动：假 gen → 字段齐全；等人的卡（只看本人的）、后台悬停、子 agent / 后台数、来源、型号、最近一步', () => {
  _resetNotices();
  sessionQuestions.clear();
  const key = 'u:cl';
  const ctx = { kind: 'user', key, agents: ['claude'] };
  const bgTasks = [
    { task_id: 't1', task_type: 'local_bash' },
    { task_id: 't2', task_type: 'local_agent' },
    { task_id: 't3', task_type: 'local_bash', ambient: true },
    { task_id: 't4', task_type: 'local_bash' },
  ];
  const g = {
    sessionId: 'sess-1', userText: '整理一下记忆', startedAt: 100, done: false, source: null,
    family: { origin: { kind: 'routine' } },
    collabCwd: 'E:/w/proj', collabStep: { kind: 'tool', text: 'Read：a.md', at: 5 },
    collabProbe: () => ({ held: true, model: 'claude-x', bgTasks, cutShells: new Set(['t4']) }),
  };
  const g2 = { sessionId: null, userText: '新会话', startedAt: 200, done: false, source: 'capsule', collabProbe: () => { throw new Error('探针坏了'); } };
  assert.ok(tryStartGen(key, g).ok);
  assert.ok(tryStartGen(key, g2).ok);
  sessionQuestions.set('sess-1', { qid: 'q1', kind: 'permission', ownerKey: key, questions: [{ header: 'Bash', question: '运行 npm test？' }], ts: 1 });
  sessionQuestions.set('sess-1', { qid: 'q2', kind: 'question', ownerKey: 'u:other', questions: [{ question: '别人的卡' }], ts: 2 });
  noticeRunStart(ctx, g);   // 标题缓存：首轮先垫 userText
  try {
    const raw = claudeDriver.live(ctx);
    assert.equal(raw.length, 2);
    const [a, b] = raw.map((r) => normRun('claude', r));
    assert.equal(a.ref, 'claude:sess-1');
    assert.equal(a.title, '整理一下记忆');
    assert.equal(a.cwd, 'E:/w/proj');
    assert.equal(a.state, 'needs-you', '有本人的审批卡');
    assert.deepEqual(a.need, { kind: 'permission', text: '运行 npm test？', id: 'q1' });
    // 处理掉这张、轮到只能用户本人答的那张：行上带标记、不带卡号
    sessionQuestions.delete('sess-1', 'q1');
    sessionQuestions.set('sess-1', { qid: 'q3', kind: 'permission', ownerKey: key, userOnly: true, questions: [{ question: '删除目录？' }], ts: 3 });
    assert.deepEqual(normRun('claude', claudeDriver.live(ctx)[0]).need, { kind: 'permission', text: '删除目录？', userOnly: true });
    assert.deepEqual(a.step, { kind: 'tool', text: 'Read：a.md', at: 5 });
    assert.equal(a.subagents, 1);
    assert.equal(a.bg, 1, 'ambient 与被掐掉的后台 shell 不算');
    assert.equal(a.source, 'routine');
    assert.equal(a.model, 'claude-x');
    assert.equal(b.ref, 'claude:new:200');
    assert.equal(b.source, 'capsule');
    assert.equal(b.state, 'running', '探针坏了按在跑算');
    sessionQuestions.clear();
    assert.equal(normRun('claude', claudeDriver.live(ctx)[0]).state, 'background', '卡答完了：本体已说完、后台还在跑');
    assert.equal(claudeDriver.sessionCwd(ctx, 'sess-1'), 'E:/w/proj');
    assert.deepEqual(claudeDriver.live({ ...ctx, key: 'u:nobody' }), [], '别的账号看不到');
    assert.deepEqual(claudeDriver.projects({ ...ctx, claudeProjects: path.join(tmp, 'none.json') }), [], '还没有项目文件就不建');
  } finally {
    clearCurrentGenIfMatches(key, g); clearCurrentGenIfMatches(key, g2); sessionQuestions.clear();
  }
});

test('Claude 驱动：跨会话消息扣着等确认、CLI 停放着（不在跑）的会话也列成 needs-you / peer', () => {
  Peers._setPeerSourceFile(path.join(tmp, 'peer-sources.json'));
  Peers._resetPeers();
  const sid = 'aaaaaaaa-0000-4000-8000-0000000000ff';
  Peers.notePeerHold({ key: 'admin' }, sid, { state: 'held', message_uuid: 'm-1', from: 'uds:x', from_name: '终端里的会话' }, async () => {});
  try {
    const raw = claudeDriver.live({ kind: 'admin', key: 'admin', agents: ['claude'] });
    const r = normRun('claude', raw.find((x) => x.sessionId === sid));
    assert.equal(r.state, 'needs-you');
    assert.equal(r.need.kind, 'peer');
    assert.match(r.need.text, /终端里的会话/);
  } finally { Peers._resetPeers(); }
});

test('Claude 标题回退：通知里没有（本次开机没开跑过）→ 走标题链，按会话缓存、同时只解析一次、过期才重解析；通知那份优先', async () => {
  Peers._setPeerSourceFile(path.join(tmp, 'peer-sources-2.json'));
  Peers._resetPeers();
  _resetNotices();
  const sid = 'aaaaaaaa-0000-4000-8000-0000000000aa';
  const calls = [];
  let answer = '停放会话的标题';
  _setTitleResolver(async (ctx, s) => { calls.push([ctx.key, s]); return answer; });
  Peers.notePeerHold({ key: 'admin' }, sid, { state: 'held', message_uuid: 'm-2', from: 'uds:y', from_name: '别的会话' }, async () => {});
  const ctx = { kind: 'admin', key: 'admin', agents: ['claude'] };
  const titleNow = () => claudeDriver.live(ctx).find((x) => x.sessionId === sid).title;
  try {
    assert.equal(titleNow(), '', '第一次先回空（旁路解析，不在推送路径上读盘）');
    assert.equal(titleNow(), '', '解析中：不重复发起');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ['admin', sid]);
    assert.equal(titleNow(), '停放会话的标题');
    titleNow(); titleNow();
    assert.equal(calls.length, 1, '缓存期内不再解析');
    const realNow = Date.now;
    answer = '改过的名字';
    Date.now = () => realNow() + 61_000;
    try {
      assert.equal(titleNow(), '停放会话的标题', '过期：先回旧的、旁路重解析');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(calls.length, 2);
      assert.equal(titleNow(), '改过的名字');
    } finally { Date.now = realNow; }
    noticeRunStart(ctx, { sessionId: sid, userText: '开跑时的那句' });
    assert.equal(titleNow(), '开跑时的那句', '通知那份（开跑时解析好的）优先');
  } finally { Peers._resetPeers(); _setTitleResolver(async () => ''); _resetNotices(); }
});

// —— 第 3 期 S3：写侧判定、取单家、派活目标、显示名、agentOps 收进 collab.<id>.ops（集成修补 E4：垫片与顶层 agentOps 回落已删）——
import * as Drivers from './drivers.mjs';
const { writable, getDriver, spawnTargets, labelOf } = Drivers;
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const W = { state: () => 'idle', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }) };

test('writable：spawn + deliver + state 三样齐了才算', () => {
  assert.equal(writable(null), false);
  assert.equal(writable({ agent: 'x', live: () => [] }), false);
  assert.equal(writable({ ...W, spawn: undefined }), false);
  assert.equal(writable({ ...W, deliver: undefined }), false);
  assert.equal(writable({ ...W, state: undefined }), false);
  assert.equal(writable(W), true);
});

test('getDriver：核心登记的原样返回（后登记的顶掉先登记的）；没有 null', () => {
  _resetCollabDrivers();
  const own = { agent: 'agy', label: 'Antigravity', live: () => [], title: () => 'own' };
  const off = registerCollabDriver(own);
  assert.equal(getDriver('agy'), own);
  assert.equal(getDriver('nope'), null);
  assert.equal(getDriver(''), null);
  off();
  assert.equal(getDriver('agy'), null);
  _resetCollabDrivers();
});

test('spawnTargets：有写侧、这个身份能用（available 优先，否则看 ctx.agents）；labelOf 驱动的 label → 内置表 → id', () => {
  _resetCollabDrivers();
  registerCollabDriver({ agent: 'claude', label: 'Claude', live: () => [], ...W });
  registerCollabDriver({ agent: 'agy', label: 'Antigravity', live: () => [], ...W, available: (ctx) => ctx.kind === 'admin' });
  registerCollabDriver({ agent: 'codex', label: 'Codex', live: () => [] });   // 只有读侧
  registerCollabDriver({ agent: 'dimensio', label: 'dimensio', live: () => [], ...W, available: () => { throw new Error('坏了'); } });
  const ids = (ctx) => spawnTargets(ctx).map((d) => d.agent);
  assert.deepEqual(ids({ kind: 'admin', agents: ['claude', 'agy', 'codex', 'dimensio'] }), ['claude', 'agy']);
  assert.deepEqual(ids({ kind: 'user', agents: ['claude', 'agy'] }), ['claude'], 'agy 的 available 只认管理员');
  assert.deepEqual(ids({ kind: 'admin', agents: [] }), ['agy'], '没 available 的看 ctx.agents');
  assert.equal(labelOf('agy'), 'Antigravity');
  _resetCollabDrivers();
  assert.equal(labelOf('codex'), 'Codex', '没登记驱动用内置表');
  assert.equal(labelOf('zzz'), 'zzz');
  assert.equal(labelOf(''), '');
});

test('集成修补 E4：registerFamilyAgent 垫片与 legacyWrite 一套已删（审查 N 起只剩给老扩展加载用的空壳：不登记驱动）', async () => {
  const fam = await import('../runtime/session-family.mjs');
  assert.equal(typeof fam.registerFamilyAgent('oldagent', { state: () => 'idle', deliver: async () => ({ ok: true }) }), 'function');
  assert.equal(Drivers.getDriver('oldagent'), null);
  for (const k of ['registerLegacyWrite', 'legacyWriteOf', 'hasLegacyWrites', '_clearLegacyWrites']) assert.equal(Drivers[k], undefined, k);
});

// 扩展在子进程里装（发现在导入时就做完）：codex 同时导出 collab.codex.ops 与老的 agentOps.codex（只认新的），
// agy 只导出老的 agentOps.agy（老扩展：复核第 4 条起回落认它）
test('moduleAgentOps：collab.<agent>.ops 优先，老扩展的顶层 agentOps 回落；moduleAgentOpsAgents 去重', () => {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const REGISTRY = pathToFileURL(path.join(SRC, 'modules', 'registry.mjs')).href;
  const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-modroot-ops-'));
  const data = mkdtempSync(path.join(os.tmpdir(), 'bridge-data-ops-'));
  const mod = (id, code) => {
    const dir = path.join(root, id);
    mkdirSync(path.join(dir, 'server'), { recursive: true });
    writeFileSync(path.join(dir, 'bridge-module.json'), JSON.stringify({ id, version: '9.9', entry: 'server/index.mjs' }));
    writeFileSync(path.join(dir, 'server', 'index.mjs'), code);
  };
  try {
    mod('codex', [
      'export function runnable() { return true; }',
      "export const collab = { codex: { agent: 'codex', label: 'Codex', live: () => [], ops: { tag: 'new' } } };",
      "export const agentOps = { codex: { tag: 'old' } };",
    ].join('\n'));
    mod('agy', [
      'export function runnable() { return true; }',
      "export const agentOps = { agy: { tag: 'old-agy' } };",
    ].join('\n'));
    const script = `
      const r = await import(${JSON.stringify(REGISTRY)});
      await r.loadModules();
      console.log('@@' + JSON.stringify({
        codex: r.moduleAgentOps('codex')?.tag ?? null,
        agy: r.moduleAgentOps('agy')?.tag ?? null,
        none: r.moduleAgentOps('dimensio'),
        agents: r.moduleAgentOpsAgents(),
      }));`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, BRIDGE_DATA_ROOT: data, BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_MODULES_BUILTIN: '0', BRIDGE_MODULES_DIR: root },
      encoding: 'utf8',
    });
    const r = JSON.parse(out.split('@@').pop());
    assert.equal(r.codex, 'new', 'collab.codex.ops');
    assert.equal(r.agy, 'old-agy', '只导出老的顶层 agentOps（老扩展）：回落认它');
    assert.equal(r.none, null);
    assert.deepEqual([...r.agents].sort(), ['agy', 'codex']);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }
});
