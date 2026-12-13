// 引用对话存盘名（runtime/chat-ref.mjs）：四家同一种新格式带来源，旧的两种照认；落盘与提示词标注、历史附件认回。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chatRefFileName, chatRefMarkdown, cleanRefTurns, parseChatRef, parseChatRefPath, writeChatRef } from './chat-ref.mjs';
import { splitAttachments, liveUserAtts } from './client-atts.mjs';
import { composeTurnPrompt } from '../agents/claude/turn-input.mjs';

test('存盘名：新格式带来源，id 里的连续连字符压成一个、斜杠换空格', () => {
  const { file, name } = chatRefFileName({ agent: 'agy', id: 'abc--def.1', title: 'A/B 方案', at: 1 });
  assert.equal(file, '1-chatref-agy~abc-def_1--A B 方案.md');
  assert.equal(name, 'A B 方案');
  assert.deepEqual(parseChatRef(file), { agent: 'agy', id: 'abc-def_1', title: 'A B 方案' });
  assert.throws(() => chatRefFileName({ agent: 'gpt', id: 'x' }));
});

test('旧格式：Claude 的 UUID 格式算 Claude，「--」格式按调用方那一家', () => {
  const uuid = '0e6d1b52-1111-2222-3333-444455556666';
  assert.deepEqual(parseChatRef(`9-chatref-${uuid}-标题.md`, 'codex'), { agent: 'claude', id: uuid, title: '标题' });
  assert.deepEqual(parseChatRef('9-chatref-thr_1--t.md', 'codex'), { agent: 'codex', id: 'thr_1', title: 't' });
  assert.deepEqual(parseChatRef('9-chatref-thr_1--t.md'), { agent: '', id: 'thr_1', title: 't' });
  assert.equal(parseChatRef('9-notes.md'), null);
  assert.deepEqual(parseChatRefPath('C:\\up\\9-chatref-dimensio~s1--x.md'), { agent: 'dimensio', id: 's1', title: 'x' });
});

test('正文规整与 Markdown', () => {
  const turns = cleanRefTurns([{ role: 'user', text: ' 你好 ' }, { role: 'tool', text: 'x' }, { role: 'assistant', text: '  ' }, { role: 'assistant', text: '在' }]);
  assert.deepEqual(turns, [{ role: 'user', text: '你好' }, { role: 'assistant', text: '在' }]);
  const md = chatRefMarkdown(turns, { agent: 'dimensio', id: 's1', title: '标题', at: new Date(2026, 11, 13, 9, 5) });
  assert.match(md, /agent: dimensio/);
  assert.match(md, /## dimensio\n\n在\n/);
});

test('落盘后：Claude 提示词标注「引用的对话」，历史与直播附件都认回对话卡并带来源', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'chatref-'));
  try {
    const ctx = { uploads: path.join(dir, 'up'), cwd: path.join(dir, 'ws') };
    const r = await writeChatRef(ctx, { agent: 'codex', id: 'thr-9', title: '方案', body: '# x', count: 3 });
    assert.equal(readFileSync(r.path, 'utf8'), '# x');
    assert.equal(r.agent, 'codex');
    const { prompt } = composeTurnPrompt('看看', [r.path]);
    assert.match(prompt, /←\s*引用的对话/);
    const { attachments } = splitAttachments(prompt);
    assert.equal(attachments[0].kind, 'chat');
    assert.equal(attachments[0].quoteAgent, 'codex');
    assert.equal(attachments[0].quoteId, 'thr-9');
    const live = liveUserAtts([r.path], ctx);
    assert.deepEqual(live[0], { file: r.file, name: '方案', kind: 'chat', quoteId: 'thr-9', quoteAgent: 'codex' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
