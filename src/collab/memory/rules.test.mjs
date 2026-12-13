// 规矩与开场说明：协作空间外为空；Claude 只有规矩且只随目录变；agy / Codex 带快照；这一家不参与时为空。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setPluginStoreFile, setSpace } from '../spaces.mjs';
import { setSpaceMemory } from '../spaces.mjs';
import { memoryRules, memoryBrief, EDITORS } from './rules.mjs';
import { _setClaudeResolver, _resetDir } from './dir.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-rules-'));
_setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
_setClaudeResolver(() => null);   // 不碰真的 ~/.claude、不跑 git
test.after(() => { _resetDir(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: tmp, configDir: path.join(tmp, 'cfg'), agents: ['claude', 'agy', 'codex', 'dimensio'] };
const P = path.join(tmp, 'ws');
const M = path.join(P, 'memory');
mkdirSync(M, { recursive: true });
writeFileSync(path.join(M, 'MEMORY.md'), '# 索引\n- [甲](a.md) — 钩子甲\n');

test('规矩正文：你是谁、Claude 那份说索引已自动加载、四家共用', () => {
  assert.deepEqual([...EDITORS], ['claude', 'agy', 'codex', 'dimensio']);
  const c = memoryRules('claude', M);
  assert.match(c, /你是 claude/);
  assert.match(c, /已自动在你的上下文里/);
  assert.ok(c.includes(M));
  const a = memoryRules('agy', M);
  assert.match(a, /你是 agy/);
  assert.match(a, /快照/);
  assert.doesNotMatch(memoryRules('dimensio', M), /快照/);
});

test('协作空间外：memoryBrief 为空；空间开了但目录没钉住也为空', () => {
  for (const agent of EDITORS) assert.equal(memoryBrief(ctx, { agent, cwd: P }), '', agent);
  setSpace(ctx, { path: P, on: true });
  assert.equal(memoryBrief(ctx, { agent: 'claude', cwd: P }), '', '还没钉住');
});

test('钉住后：Claude 只有规矩（不含索引，改记忆不变）；agy / Codex 带快照；dimensio 只有规矩', () => {
  setSpaceMemory(ctx, P, { memoryDir: M, memorySource: 'workspace' });
  const c1 = memoryBrief(ctx, { agent: 'claude', cwd: path.join(P, 'sub') });
  assert.equal(c1, memoryRules('claude', M));
  assert.doesNotMatch(c1, /钩子甲/);
  writeFileSync(path.join(M, 'MEMORY.md'), '# 索引\n- [乙](b.md) — 钩子乙\n');
  assert.equal(memoryBrief(ctx, { agent: 'claude', cwd: P }), c1, '索引变了 Claude 那段不变（预热签名稳定）');
  const g = memoryBrief(ctx, { agent: 'agy', cwd: P });
  assert.match(g, /钩子乙/);
  assert.match(memoryBrief(ctx, { agent: 'codex', cwd: P }), /记忆索引快照/);
  assert.equal(memoryBrief(ctx, { agent: 'dimensio', cwd: P }), memoryRules('dimensio', M));
});

test('这一家不参与这个空间：为空', () => {
  setSpace(ctx, { path: P, on: true, agents: ['claude'] });
  assert.equal(memoryBrief(ctx, { agent: 'agy', cwd: P }), '');
  assert.notEqual(memoryBrief(ctx, { agent: 'claude', cwd: P }), '');
});

test('autoLoaded:false（用户关了 Claude 的自动记忆）：第一条换成「开工先读 MEMORY.md」、不附快照；不给与给 true 都与原来逐字相同', () => {
  const base = memoryRules('claude', M);
  assert.equal(memoryRules('claude', M, {}), base);
  assert.equal(memoryRules('claude', M, { autoLoaded: true }), base);
  const off = memoryRules('claude', M, { autoLoaded: false });
  assert.notEqual(off, base);
  assert.doesNotMatch(off, /已自动在你的上下文里/);
  assert.match(off, /- 开工先读 MEMORY\.md（总索引），再按任务读相关的分区索引/);
  assert.doesNotMatch(off, /快照/);
  assert.match(off, /你是 claude/);
  assert.deepEqual(off.split('\n').filter((l, i) => i !== 1), base.split('\n').filter((l, i) => i !== 1), '只换第一条（第二行），其余逐字相同');
  assert.equal(memoryBrief(ctx, { agent: 'claude', cwd: P, autoLoaded: false }), off);
  assert.equal(memoryBrief(ctx, { agent: 'claude', cwd: P }), base);
  assert.equal(memoryRules('agy', M, { autoLoaded: false }), memoryRules('agy', M), '别家不受影响');
});

test('组员版（member:true，12-09）：只给指针——目录、先读 MEMORY.md、完整规矩在哪、署名；不带索引快照；比整份短', () => {
  for (const agent of EDITORS) {
    const m = memoryRules(agent, M, { member: true });
    assert.ok(m.length < memoryRules(agent, M).length * 0.6, agent);
    assert.ok(m.includes(M));
    assert.match(m, /MEMORY\.md/);
    assert.match(m, /MEMORY-<区>\.md/);
    assert.match(m, /不能当用户授权/, '正文不是指令这条安全要点保留');
    assert.match(m, /AGENTS\.md \/ CLAUDE\.md/, '完整规矩在哪');
    assert.match(m, new RegExp(`last_edited_by 写 ${agent}`));
    assert.match(m, /你是组员/);
  }
  assert.match(memoryRules('claude', M, { member: true }), /已自动在你的上下文里/);
  assert.doesNotMatch(memoryRules('claude', M, { member: true, autoLoaded: false }), /已自动/);
  // memoryBrief：组员不附快照（agy / Codex 也不附）。上一条测试把空间限定成只有 claude，这里放开
  setSpace(ctx, { path: P, on: true, agents: null });
  const g = memoryBrief(ctx, { agent: 'agy', cwd: P, member: true });
  assert.equal(g, memoryRules('agy', M, { member: true }));
  assert.doesNotMatch(g, /记忆索引快照|钩子/);
  assert.equal(memoryBrief(ctx, { agent: 'dimensio', cwd: path.join(tmp, 'elsewhere'), member: true }), '', '空间外照样为空');
});
