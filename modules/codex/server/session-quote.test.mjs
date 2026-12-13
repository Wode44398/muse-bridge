import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as codexHist from './codex-history.mjs';
import { extractCodexTurns, quoteCodexThread } from './session-quote.mjs';

test('只取双方正文，附件只列名字，空消息跳过', () => {
  const turns = extractCodexTurns([
    { role: 'user', text: '看这张图', attachments: [{ name: 'a.png', path: '/x/a.png' }] },
    { role: 'assistant', text: '  ' },
    { role: 'assistant', text: '好的' },
    { role: 'tool', text: 'ls' },
  ]);
  assert.deepEqual(turns, [
    { role: 'user', text: '看这张图\n\n（附件：a.png）' },
    { role: 'assistant', text: '好的' },
  ]);
});

test('引用线程：落进 uploads，存盘名同 Claude / agy 的 chatref 格式', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cx-quote-'));
  try {
    const ctx = { codexHist: path.join(root, 'hist'), uploads: path.join(root, 'up') };
    const id = '01a21814-794f-7b73-9462-633676532f8f';
    codexHist.ensureConversation(id, ctx.codexHist, {});
    codexHist.appendTurn(id, '你好', '你好，我是 Codex', ctx.codexHist, {});
    const r = await quoteCodexThread(ctx, { id, title: 'A/B 方案' });
    assert.equal(r.count, 2);
    assert.match(r.file, new RegExp(`^\\d+-chatref-codex~${id}--A B 方案\\.md$`));
    assert.equal(r.agent, 'codex');
    const md = readFileSync(r.path, 'utf8');
    assert.match(md, /## 我\n\n你好\n/);
    assert.match(md, /## Codex\n\n你好，我是 Codex\n/);
    await assert.rejects(quoteCodexThread(ctx, { id: '01a21814-794f-7b73-9462-000000000000' }), /找不到/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
