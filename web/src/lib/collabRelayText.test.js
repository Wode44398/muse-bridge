// 转来消息那一行的文字（lib/collabRelayText.js）：抬头、回报 / 回执的淡字、认不出来源时退回各页原来那句、列表标题去掉前缀。
import test from 'node:test';
import assert from 'node:assert/strict';
import { relayHeadText, relayHeadParts, relayTagText, relayNoteHead, originText, relayTitle } from './collabRelayText.js';

const NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）';

test('抬头：来自哪一家、哪条会话；没有标题只写哪一家；认不出回各页原来那句；CI 照旧', () => {
  assert.equal(relayHeadText({ kind: 'message', from: { agent: 'claude', title: '修登录页' } }, '原来那句'), '来自 Claude ·「修登录页」');
  assert.equal(relayHeadText({ kind: 'report', from: { agent: 'agy', title: '' } }, '原来那句'), '来自 Antigravity');
  assert.equal(relayHeadText({ kind: 'message', from: null }, '原来那句'), '原来那句');
  assert.equal(relayHeadText(null, '原来那句'), '原来那句');
  assert.equal(relayHeadText({ kind: 'ci', from: null }, '原来那句'), 'bridge 转来：拉取请求的检查结果');
  assert.equal(relayTagText({ kind: 'receipt' }), '对方已处理');
  assert.equal(relayTagText({ kind: 'report' }), '已回报');
  assert.equal(relayTagText({ kind: 'message' }), '');
  assert.equal(relayNoteHead({ agent: 'codex', title: '跑测试' }), '来自 Codex ·「跑测试」');
  assert.equal(originText({ agent: 'dimensio', sessionId: 'd' }), '来自 dimensio');
  assert.equal(originText(null), '');
});

test('列表标题：转来的消息开的会话只显示正文，取不到用中性占位；别的原样', () => {
  const env = '<session-message from="c-1" name="a" title="修登录页" relation="parent" agent="claude" nonce="x">\n把按钮改成蓝色\n</session-message>';
  assert.equal(relayTitle(`${NOTE}\n\n${env}`), '把按钮改成蓝色');
  assert.equal(relayTitle(`${NOTE}\n\n<session-mess`), '来自其他会话的消息');
  assert.equal(relayTitle('普通标题'), '普通标题');
  assert.equal(relayTitle(''), '');
});

test('抬头拆成「来自 {agent}」与「·「{title}」」两段（窄屏分开收缩），整句给读屏；认不出来源时只有一段', () => {
  assert.deepEqual(relayHeadParts({ kind: 'message', from: { agent: 'claude', title: '界面联调工作目标' } }, '原来那句'),
    { lead: '来自 Claude', title: '·「界面联调工作目标」', full: '来自 Claude ·「界面联调工作目标」' });
  assert.deepEqual(relayHeadParts({ kind: 'report', from: { agent: 'codex', title: '' } }, '原来那句'), { lead: '来自 Codex', title: '', full: '来自 Codex' });
  assert.deepEqual(relayHeadParts({ kind: 'message', from: null }, '原来那句'), { lead: '原来那句', title: '', full: '原来那句' });
  assert.equal(relayHeadParts({ kind: 'ci', from: null }, 'x').lead, 'bridge 转来：拉取请求的检查结果');
  // 行首「谁开的」：父会话标题（链接里的 parentTitle）有就写全
  assert.equal(originText({ agent: 'claude', sessionId: 'c', title: '界面联调' }, '界面联调'), '来自 Claude ·「界面联调」');
});
