// 四家的对照表（lib/collab/agents.js）：和服务端共用的 src/config/agents.mjs 对得上；标志地址；引用的拆与拼。
import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_ORDER, isAgent, normAgent, screenOf, agentOfScreen, agentName, markSrc, CLAWD, refOf, parseRef } from './agents.js';
import { AGENT_BY_ID } from '../../../../src/config/agents.mjs';

test('页面键与 src/config/agents.mjs 一致，来回换算不丢', () => {
  assert.deepEqual(AGENT_ORDER, ['claude', 'codex', 'agy', 'dimensio']);
  for (const a of AGENT_ORDER) {
    assert.equal(screenOf(a), AGENT_BY_ID[a].screen, a);
    assert.equal(agentOfScreen(screenOf(a)), a);
    assert.equal(isAgent(a), true);
  }
  assert.equal(agentOfScreen('antigravity'), 'dimensio', '旧页面键');
  assert.equal(agentOfScreen('studio'), '');
  assert.equal(screenOf('studio'), '', 'Media Studio 不是协作里的一家');
  assert.equal(screenOf(''), '');
  assert.equal(isAgent('constructor'), false);
  assert.equal(normAgent('gemini'), '');
  assert.equal(normAgent('agy'), 'agy');
});

test('名称是专名；不认识的原样返回', () => {
  assert.deepEqual(AGENT_ORDER.map(agentName), ['Claude', 'Codex', 'Antigravity', 'dimensio']);
  assert.equal(agentName('other'), 'other');
  assert.equal(agentName(''), '');
});

test('标志：Claude 用 Clawd（不走图片）；深色底用浅色那一枚', () => {
  assert.equal(markSrc('claude', true), '');
  assert.equal(CLAWD.viewBox, '0 0 129 86');
  assert.match(markSrc('agy', false), /assets\/icons\/antigravity\.svg$/);
  assert.equal(markSrc('agy', true), markSrc('agy', false));
  assert.match(markSrc('codex', true), /codex-light\.svg$/);
  assert.match(markSrc('codex', false), /codex-dark\.svg$/);
  assert.match(markSrc('dimensio', true), /dimensio-light\.svg$/);
  assert.match(markSrc('dimensio', false), /dimensio-dark\.svg$/);
});

test('引用：<agent>:<会话 id>；还没拿到 id 的那种认得出', () => {
  assert.equal(refOf('codex', 'abc'), 'codex:abc');
  assert.deepEqual(parseRef('agy:0a1b2c3d-0000'), { agent: 'agy', sessionId: '0a1b2c3d-0000', fresh: false });
  assert.deepEqual(parseRef('claude:new:1780000000000'), { agent: 'claude', sessionId: '', fresh: true });
  assert.equal(parseRef('nope'), null);
  assert.equal(parseRef(''), null);
});
