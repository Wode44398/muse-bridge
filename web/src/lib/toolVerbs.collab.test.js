// 会话协作工具行（toolVerbs）跨 agent 的两处（12-06）：start_session 开给别家时 sessionRef 带 agent；
// send_message 发给某次调用（call_…）时 meta 按代码显示。其余（Claude ⇄ Claude）照旧。
import test from 'node:test';
import assert from 'node:assert/strict';
import { toolVerb, START_SESSION_TOOL } from './toolVerbs.js';

test('start_session：开给别家时 sessionRef 带 agent，开给 Claude 的和原来一样', () => {
  const v = toolVerb({ name: START_SESSION_TOOL, input: { initiation: 'user_asked', title: '录演示', agent: 'agy' }, status: 'done' });
  assert.equal(v.verb, 'Started session');
  assert.deepEqual(v.sessionRef, { title: '录演示', agent: 'agy' });
  const c = toolVerb({ name: START_SESSION_TOOL, input: { initiation: 'user_asked', title: '拆接口' }, status: 'done' });
  assert.deepEqual(c.sessionRef, { title: '拆接口' });
});

test('send_message：to 原样进 sessionRef；调用号按代码显示，别的不变', () => {
  const call = toolVerb({ name: 'mcp__sessions__send_message', input: { to: 'call_0a1b2c3d' }, status: 'done' });
  assert.deepEqual(call.sessionRef, { to: 'call_0a1b2c3d' });
  assert.equal(call.metaIsCode, true);
  for (const to of ['agy:abc', 'grp_0a1b2c3d', 'tests', 'parent']) {
    const v = toolVerb({ name: 'mcp__sessions__send_message', input: { to }, status: 'done' });
    assert.equal(v.verb, 'Messaged');
    assert.equal(v.meta, to);
    assert.equal(v.metaIsCode, false);
    assert.deepEqual(v.sessionRef, { to });
  }
});

test('configure_session：只改一样照官方 set_session_* 的说法（settings 里的键也算），几样一起改统称 settings，只给 to = 查看；sessionRef 指向那个会话', () => {
  const one = toolVerb({ name: 'mcp__sessions__configure_session', input: { to: 'camera-2', model: 'claude-fable-5-2' }, status: 'done' });
  assert.equal(one.verb, 'Changed session model');
  assert.deepEqual(one.sessionRef, { to: 'camera-2' });
  assert.equal(toolVerb({ name: 'mcp__sessions__configure_session', input: { to: 'x', settings: { permission_mode: 'plan' } }, status: 'done' }).verb, 'Changed session permission mode');
  assert.equal(toolVerb({ name: 'mcp__sessions__configure_session', input: { to: 'x', settings: { account: 'hub' } }, status: 'done' }).verb, 'Changed session account');
  assert.equal(toolVerb({ name: 'mcp__sessions__configure_session', input: { to: 'x', model: 'a', effort: 'max' }, status: 'running' }).runningVerb, 'Changing session settings');
  assert.equal(toolVerb({ name: 'mcp__sessions__configure_session', input: { to: 'x' }, status: 'done' }).verb, 'Looked up session');
});

test('manage_session：按 action 选词，缺省是查看；sessionRef 指向那个会话', () => {
  const v = (input, status = 'done') => toolVerb({ name: 'mcp__sessions__manage_session', input, status });
  assert.equal(v({ to: 'kid' }).verb, 'Looked up session');
  assert.equal(v({ to: 'kid', action: 'rename', title: 'x' }).verb, 'Renamed session');
  assert.equal(v({ to: 'kid', action: 'delete' }, 'running').runningVerb, 'Deleting session');
  assert.equal(v({ to: 'kid', action: 'answer', decision: 'once' }).verb, 'Answered for session');
  assert.equal(v({ to: 'kid', action: 'review' }).verb, 'Managed session');
  assert.deepEqual(v({ to: 'codex:019a' }).sessionRef, { to: 'codex:019a' });
});
