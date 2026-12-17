// 「回滚到此」结果行（rewindNote.js）：有文件原样留下时写明几个、为什么；旧服务端没有 skipped 字段时与原来一字不差。
import test from 'node:test';
import assert from 'node:assert/strict';
import { rewindNote } from './rewindNote.js';

// 中文界面的 t：只填占位符
const t = (s, p = {}) => s.replace(/\{(\w+)\}/g, (_, k) => String(p[k]));
const tr = (s) => s;

test('旧服务端 / 没跳过：照旧', () => {
  assert.deepEqual(rewindNote({ ok: true, conv: true, files: { ok: true, changed: 3 }, note: '' }, t, tr), { text: '已回滚 3 个文件', partial: false });
  assert.deepEqual(rewindNote({ ok: true, files: { ok: true, changed: 2, skipped: 0, skippedBackup: 0 } }, t, tr), { text: '已回滚 2 个文件', partial: false });
  assert.deepEqual(rewindNote({ ok: true, conv: true, files: false, note: '已回滚对话，文件未改动。' }, t, tr), { text: '已回滚对话，文件未改动。', partial: false });
  assert.equal(rewindNote(null, t, tr).text, '已回滚');
});

test('有跳过：两句各带句号；全是备份失败 / 全是链接 / 混合各一种说法', () => {
  assert.deepEqual(rewindNote({ files: { ok: true, changed: 3, skipped: 2, skippedBackup: 2 } }, t, tr), { text: '已回滚 3 个文件。2 个文件未回滚：备份失败。', partial: true });
  assert.equal(rewindNote({ files: { ok: true, changed: 1, skipped: 1, skippedBackup: 0 } }, t, tr).text, '已回滚 1 个文件。1 个文件未回滚：为链接文件或路径已变更。');
  assert.equal(rewindNote({ files: { ok: true, changed: 4, skipped: 3, skippedBackup: 1 } }, t, tr).text, '已回滚 4 个文件。3 个文件未回滚：1 个备份失败，2 个为链接文件或路径已变更。');
  // 一个都没回成、全被跳过：不写「已回滚 0 个文件」
  assert.equal(rewindNote({ files: { ok: true, changed: 0, skipped: 2, skippedBackup: 2 } }, t, tr).text, '2 个文件未回滚：备份失败');
});

test('英文：句子之间空一格', () => {
  const en = { '已回滚 {n} 个文件': 'Rewound {n} files', '{n} 个文件未回滚：备份失败': '{n} files weren’t rewound: their backups failed.' };
  const te = (s, p = {}) => (en[s] || s).replace(/\{(\w+)\}/g, (_, k) => String(p[k]));
  assert.equal(rewindNote({ files: { ok: true, changed: 3, skipped: 2, skippedBackup: 2 } }, te, tr).text, 'Rewound 3 files. 2 files weren’t rewound: their backups failed.');
});
