// Codex 协作驱动：给定假 gen，live 的字段齐全（cwd、本人的审批卡、最近一步、型号、侧车标题、续跑来源）；工具条目的一句话。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tryStartGen, clearCurrentGenIfMatches } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { normRun } from '@bridge/core/collab/presence.mjs';
import { codexCollabDriver, _resetCodexCollabCache } from './collab.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';
import { codexStepText, streamCallbacks } from './agents/codex/stream.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'codex-collab-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const FIELDS = ['ref', 'agent', 'sessionId', 'title', 'userText', 'cwd', 'ws', 'startedAt', 'state', 'need', 'step', 'bg', 'subagents', 'source', 'model'];

test('live：假 gen → 字段齐全；只认本人的卡；Codex 自己续跑的轮标 wake', () => {
  _resetCodexCollabCache();
  sessionQuestions.clear();
  const key = 'admin';
  const hist = path.join(tmp, 'hist');
  mkdirSync(hist, { recursive: true });
  const tid = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001';
  writeFileSync(path.join(hist, tid + '.json'), JSON.stringify({ id: tid, title: '修构建', turns: [] }));
  const ctx = { kind: 'admin', key, allowCodex: true, agents: ['codex'], codexHist: hist, codexProjects: path.join(tmp, 'p.json') };
  const g = { agent: 'codex', sessionId: tid, projectId: 'p', userText: '跑一下测试', startedAt: 3, done: false, source: 'codex', cwd: 'E:/w/app', ctxKey: key };
  assert.ok(tryStartGen(codexGenKey(key), g).ok);
  // 流映射里记最近一步、型号（streamCallbacks 只挂回调，不发请求）
  const { callbacks } = streamCallbacks({ send: () => {}, gen: g, cwd: 'E:/w/app', artifacts: { noteTool() {} }, meta: { model: 'gpt-x' }, onThread: () => {} });
  callbacks.onTool({ kind: 'command', status: 'inProgress', command: 'npm   test' });
  sessionQuestions.set(tid, { qid: 'c1', kind: 'permission', ownerKey: key, agent: 'codex', questions: [{ header: '命令', question: '允许运行 npm test？' }], ts: 1 });
  sessionQuestions.set(tid, { qid: 'c2', kind: 'question', ownerKey: 'u:x', agent: 'codex', questions: [{ question: '别人的' }], ts: 2 });
  try {
    const [r] = codexCollabDriver.live(ctx).map((x) => normRun('codex', x));
    assert.deepEqual(Object.keys(r), FIELDS);
    assert.equal(r.ref, `codex:${tid}`);
    assert.equal(r.title, '修构建');
    assert.equal(r.cwd, 'E:/w/app');
    assert.equal(r.state, 'needs-you');
    assert.deepEqual(r.need, { kind: 'permission', text: '允许运行 npm test？', id: 'c1' });
    assert.deepEqual([r.step.kind, r.step.text], ['tool', '运行：npm test']);
    assert.equal(r.model, 'gpt-x');
    assert.equal(r.source, 'wake');
    assert.equal(codexCollabDriver.sessionCwd(ctx, tid), 'E:/w/app');
    assert.deepEqual(codexCollabDriver.live({ ...ctx, allowCodex: false }), []);
    callbacks.onText('好');
    assert.equal(g.collabStep.kind, 'write');
  } finally { clearCurrentGenIfMatches(codexGenKey(key), g); sessionQuestions.clear(); }
});

test('工具条目的一句话', () => {
  assert.equal(codexStepText({ kind: 'file_change', changes: [{ path: 'src/a.mjs' }, { path: 'b' }] }), '改文件：a.mjs 等 2 个');
  assert.equal(codexStepText({ kind: 'mcp', server: 'bridge', tool: 'call' }), 'bridge.call');
  assert.equal(codexStepText({ kind: 'web_search', query: 'node 24' }), '搜索：node 24');
  assert.equal(codexStepText(null), '');
});
