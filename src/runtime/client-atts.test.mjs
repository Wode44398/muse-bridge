// 按文件名从会话记录里找回附件的原路径：跨 readJsonlLines 的读块、同名取后一次、坏行跳过、记录变长后重扫。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { attachedPathOf } from './client-atts.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'client-atts-'));
after(() => rmSync(root, { recursive: true, force: true }));
const at = (...p) => path.join(root, ...p);
const line = (file) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `看看\n\n[用户上传了以下附件，绝对路径如下]\n- ${file}` }] } });

test('按名字找回附件原路径', async () => {
  const file = at('s.jsonl');
  const filler = JSON.stringify({ type: 'assistant', message: { content: '字'.repeat(3 << 20) } });
  writeFileSync(file, [line(at('旧', '1-图.jpg')), filler, '{"坏行": [用户上传了以下附件', line(at('新', '1-图.jpg'))].join('\n') + '\n');
  assert.equal(await attachedPathOf(file, '1-图.jpg'), at('新', '1-图.jpg'));
  assert.equal(await attachedPathOf(file, '2-表.csv'), null);
  appendFileSync(file, line(at('2-表.csv')));   // 末行还没有换行
  assert.equal(await attachedPathOf(file, '2-表.csv'), at('2-表.csv'));
  assert.equal(await attachedPathOf(file, '../s.jsonl'), null);
  assert.equal(await attachedPathOf(at('没有.jsonl'), '1-图.jpg'), null);
});
