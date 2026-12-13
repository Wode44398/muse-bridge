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
