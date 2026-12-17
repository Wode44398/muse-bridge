// CLI 启动就失败的 result（startup_failure_reason）→ 错误卡与号池记账口径（startup-failure.mjs）。
// result 形状取自 2.1.348 真 CLI 探针（--resume 一个不存在的会话）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { startupFailureCard, startupLimitKind, startupReason, isResumeMissing, termsUrl } from './startup-failure.mjs';

const fail = (reason, errors = [], extra = {}) => ({
  type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, duration_api_ms: 0,
  errors, startup_failure_reason: reason, ...extra,
});

test('没有 startup_failure_reason（旧 CLI / 普通出错）：一律回空，调用方照旧分类', () => {
  const plain = { type: 'result', subtype: 'success', is_error: true, result: 'API Error: 500' };
  assert.equal(startupReason(plain), '');
  assert.equal(startupFailureCard(plain), null);
  assert.equal(startupLimitKind(plain), '');
  assert.equal(startupLimitKind(null), '');
});

test('会话找不到：明确的标题，不按号记账', () => {
  const m = fail('resume_target_not_found', ['No conversation found with session ID: 12f73173-99fa-4f9d-a474-b3ab031bf65e']);
  assert.ok(isResumeMissing(m));
  assert.equal(startupLimitKind(m), '');
  const c = startupFailureCard(m);
  assert.equal(c.kind, 'session');
  assert.equal(c.title, '未找到此会话的记录');
});

test('条款类：号池按 terms 记账；网页同意的带上 errors 里的 claude.ai 地址，号池里不止一个号时点名', () => {
  const web = fail('consumer_terms_accept_on_web', ['Review and accept the updated Consumer Terms at https://claude.ai/legal/consumer-terms?x=1. Then retry.']);
  assert.equal(startupLimitKind(web), 'terms');
  assert.equal(termsUrl(web), 'https://claude.ai/legal/consumer-terms?x=1');
  const c = startupFailureCard(web, { label: '备用号' });
  assert.equal(c.kind, 'terms');
  assert.equal(c.title, '账号「备用号」尚未同意更新后的消费者条款');
  assert.match(c.hint, /https:\/\/claude\.ai\/legal\/consumer-terms\?x=1 同意条款/);
  // 没给地址 / 地址不是官方域名：退回 claude.ai，不把别的链接塞进卡里
  assert.match(startupFailureCard(fail('consumer_terms_accept_on_web', ['see https://evil.example/x'])).hint, /登录 https:\/\/claude\.ai 同意条款/);
  const term = fail('consumer_terms_review_in_terminal', ['Run claude in a terminal']);
  assert.equal(startupLimitKind(term), 'terms');
  assert.equal(startupFailureCard(term).title, 'Claude 账号尚未同意更新后的消费者条款');
});

test('组织登录结束 / 组织拒绝：按 token 失效换号', () => {
  assert.equal(startupLimitKind(fail('org_signin_ended')), 'auth');
  assert.equal(startupLimitKind(fail('org_config_refused')), 'auth');
  assert.equal(startupLimitKind(fail('org_config_required_unavailable')), '', '加载不到策略是网络问题，不怪号');
  assert.equal(startupFailureCard(fail('org_config_refused')).title, '组织拒绝了此账号使用 Claude Code');
});

test('配置文件坏了：路径从 invalid_config_file 读，不从 errors 抠', () => {
  const c = startupFailureCard(fail('config_file_invalid', ['…long text…'], { invalid_config_file: { path: 'C:\\Users\\x\\.claude.json', is_global: true } }));
  assert.equal(c.hint, 'C:\\Users\\x\\.claude.json 不是有效的 JSON，修复前无法启动。');
});

test('不认识的原因：照录 CLI 原话（截断）', () => {
  const c = startupFailureCard(fail('some_future_reason', ['x'.repeat(600)]));
  assert.equal(c.title, 'Claude Code 启动失败');
  assert.equal(c.hint.length, 401);
  assert.equal(startupFailureCard(fail('gateway_access_denied', [])).hint, 'gateway_access_denied');
});
