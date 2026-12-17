// 系统提示行与半截回答的判定（info-line.mjs）：直播帧与 transcript 记录同一份规则。
// 记录形状取自本机 transcript 里实有的 system/informational 与 2.1.348 真 CLI 打断探针。
import test from 'node:test';
import assert from 'node:assert/strict';
import { infoLine, cutReply, USER_INTERRUPT_RE } from './info-line.mjs';

const info = (level, content, extra = {}) => ({ type: 'system', subtype: 'informational', level, content, uuid: 'u', ...extra });

test('informational：notice 及以上显示，info 与空行不显示', () => {
  assert.equal(infoLine(info('info', 'transcript only')), null);
  assert.equal(infoLine(info('notice', '   ')), null);
  assert.equal(infoLine(info('debug', 'x')), null, '不认识的级别不显示');
  assert.equal(infoLine({ type: 'system', subtype: 'status', level: 'notice', content: 'x' }), null);
  assert.deepEqual(infoLine(info('notice', 'Compacted using a summary written while you were away')), { level: 'notice', tag: '', text: 'Compacted using a summary written while you were away', toolUseId: '' });
  const w = infoLine(info('warning', 'Settings not in effect\r\nYour settings.json failed validation.', { tag: 'settings_not_in_effect', tool_use_id: 'toolu_1' }));
  assert.equal(w.level, 'warning');
  assert.equal(w.tag, 'settings_not_in_effect');
  assert.equal(w.text, 'Settings not in effect\nYour settings.json failed validation.');
  assert.equal(w.toolUseId, 'toolu_1');
  assert.equal(infoLine(info('suggestion', 'y'.repeat(3000))).text.length, 2001);
});

test('半截回答：直播 aborted / transcript isAbortedMidStream，且已经流出了正文才算', () => {
  const text = [{ type: 'text', text: '**The Last Watch**\n\nFor thirty-one years' }];
  assert.ok(cutReply({ type: 'assistant', aborted: true, message: { content: text } }));
  assert.ok(cutReply({ type: 'assistant', isAbortedMidStream: true, message: { content: text } }));
  assert.ok(!cutReply({ type: 'assistant', message: { content: text } }), '正常收尾的不标');
  assert.ok(!cutReply({ type: 'assistant', aborted: true, message: { content: [{ type: 'thinking', thinking: '' }] } }), '只有思考的不标');
  assert.ok(!cutReply({ type: 'user', aborted: true, message: { content: text } }));
  assert.ok(USER_INTERRUPT_RE.test('[Request interrupted by user]'));
  assert.ok(USER_INTERRUPT_RE.test('[Request interrupted by user for tool use]'));
});
