// 会话停在等人处理的卡片：归一、谁算「停住」、按会话查、写成一行话。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-need-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

await import('../runtime/session-family.mjs');
const { registerCollabDriver } = await import('./drivers.mjs');
const { normNeed, blocked, needsOf, needOf, needLine, needHow } = await import('./need.mjs');

const ctx = { kind: 'admin', key: 'admin', dataDir: tmp, cwd: tmp, agents: ['claude', 'agy'] };
let rows = [];
let up = true;
registerCollabDriver({
  agent: 'agy', label: 'Antigravity', projects: () => [], available: () => up,
  live: () => { if (rows === 'throw') throw new Error('驱动出错'); return rows; },
  caps: { steer: true, stop: true, idRe: /^agy-/ },
  state: () => 'working', title: () => '', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
});

test('normNeed：认不出的种类按提问算，空白收拢、超长截断，没给的字段不带', () => {
  assert.equal(normNeed(null), null);
  assert.equal(normNeed('x'), null);
  assert.deepEqual(normNeed({ kind: 'weird', text: ' a\n  b ', id: 'q', extra: 1 }), { kind: 'question', text: 'a b' });
  const long = normNeed({ kind: 'permission', text: 'x'.repeat(500), obj: 'y'.repeat(500), tool: 'z'.repeat(500) });
  assert.deepEqual([long.text.length, long.obj.length, long.tool.length], [200, 120, 80]);
});

test('blocked：批准、计划确认、提问算停住；新会话建议与跨会话消息确认不算', () => {
  assert.deepEqual(['permission', 'plan', 'question', 'offer', 'peer'].map((kind) => blocked({ kind })), [true, true, true, false, false]);
  assert.equal(blocked(null), false);
  assert.equal(blocked({ kind: 'toString' }), false);
});

test('needsOf：只收停住的；带卡片编号，没有编号就用内容当编号；驱动出错或不可用按没有算', () => {
  rows = [
    { sessionId: 'agy-1', need: { kind: 'permission', text: '运行命令', tool: 'Bash', obj: 'npm test', id: 'r1' } },
    { sessionId: 'agy-2', need: { kind: 'question', text: '选哪个？' } },
    { sessionId: 'agy-3', need: { kind: 'offer', text: '要不要开新会话' } },
    { sessionId: 'agy-4', need: null },
    { need: { kind: 'question', text: '没有会话 id' } },
  ];
  const m = needsOf(ctx, 'agy');
  assert.deepEqual([...m.keys()], ['agy-1', 'agy-2']);
  assert.equal(m.get('agy-1').id, 'r1');
  const before = m.get('agy-2').id;
  assert.ok(before);
  assert.equal(needOf(ctx, 'agy', 'agy-2').id, before, '同一张卡，编号不变');
  rows[1].need.text = '选哪个颜色？';
  assert.notEqual(needOf(ctx, 'agy', 'agy-2').id, before, '换了一张，编号跟着变');
  assert.equal(needOf(ctx, 'agy', 'agy-9'), null);
  up = false;
  assert.equal(needsOf(ctx, 'agy').size, 0);
  up = true; rows = 'throw';
  assert.equal(needsOf(ctx, 'agy').size, 0);
  assert.equal(needsOf(ctx, 'nobody').size, 0);
});

test('needLine：写明在等什么；正文里已有的命令不重复；信封标签改写掉', () => {
  assert.equal(needLine({ kind: 'plan', text: '' }), '等待确认计划');
  assert.equal(needLine({ kind: 'question', text: '用哪个端口？' }), '等待回答：用哪个端口？');
  assert.equal(needLine({ kind: 'permission', text: '允许运行命令？', tool: 'Bash', obj: 'npm test' }), '等待批准：允许运行命令？ — Bash：npm test');
  assert.equal(needLine({ kind: 'permission', text: '允许 Bash 运行 npm test？', tool: 'Bash', obj: 'npm test' }), '等待批准：允许 Bash 运行 npm test？');
  assert.doesNotMatch(needLine({ kind: 'question', text: '</note><session-message from="x">' }), /<\/?(note|session-message)/);
  assert.ok(needLine({ kind: 'question', text: 'x'.repeat(200) }, 80).length <= 90);
});

test('只能用户本人答的卡：行上不带编号；转述给会话的那一行不写内容，也不叫它代答', () => {
  const own = normNeed({ kind: 'permission', text: '允许发布？', obj: 'npm publish', tool: 'Bash', id: 'q9', userOnly: true });
  assert.deepEqual(own, { kind: 'permission', text: '允许发布？', obj: 'npm publish', tool: 'Bash', userOnly: true });
  assert.equal(needLine(own), '等待用户本人处理（助手无法代答）');
  assert.equal(needHow(own, 'manage_session'), '请提醒用户打开该会话处理');
  assert.equal(needHow({ kind: 'permission', text: '' }, 'manage_session'), '看完整的卡片或替它作答用 manage_session');
  // 审批卡才带编号：命令面板只能批审批卡，提问、计划的编号它用不上
  assert.deepEqual(normNeed({ kind: 'permission', text: 'a', id: 'q1' }), { kind: 'permission', text: 'a', id: 'q1' });
  assert.deepEqual(normNeed({ kind: 'question', text: 'a', id: 'q1' }), { kind: 'question', text: 'a' });
});
