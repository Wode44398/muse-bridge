// 会话协作工具的输入子集：工具行 / 「已开始」卡要用的字段都留着（跨 agent 协作加了 agent）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { toolInputSubset } from './tool-summary.mjs';

test('start_session：留下 agent（开给哪一家）；没给就没有这个字段', () => {
  const a = toolInputSubset('mcp__sessions__start_session', { title: '审查契约', agent: 'codex', prompt: 'x', initiation: 'user_asked', secret: 'no' });
  assert.equal(a.agent, 'codex');
  assert.equal(a.title, '审查契约');
  assert.equal('secret' in a, false);
  const b = toolInputSubset('mcp__sessions__start_session', { title: '审查契约', initiation: 'user_asked' });
  assert.equal('agent' in b, false);
});

test('别的工具不受影响：agent 字段只对会话协作工具留', () => {
  const a = toolInputSubset('Bash', { command: 'ls', agent: 'codex' });
  assert.equal('agent' in a, false);
});
