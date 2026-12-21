import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitItems, mergeNotes, mergeTitle, mergeTickets, titleHead, TITLE_MAX } from './merge.mjs';

test('单条请求的标题和说明原样用', () => {
  const m = mergeTickets([{ title: 'Codex 下一句输入建议', notes: '输入框里按 Tab 接受建议。', titleEn: 'Next-reply hints', notesEn: 'Press Tab.' }]);
  assert.equal(m.title, 'Codex 下一句输入建议');
  assert.equal(m.notes, '输入框里按 Tab 接受建议。');
  assert.equal(m.titleEn, 'Next-reply hints');
  assert.equal(m.notesEn, 'Press Tab.');
});

test('多条说明拆开已有的 ①② 统一重新编号', () => {
  const n = mergeNotes(['① 侧栏三层结构；② 字号抬升半档。', '修复账号重复显示']);
  assert.equal(n, '① 侧栏三层结构；② 字号抬升半档；③ 修复账号重复显示。');
});

test('编号前的引子并进第一点，不悬空', () => {
  assert.deepEqual(splitItems('重做通知弹窗：① 暗色墨玻璃；② 状态环'), ['重做通知弹窗：暗色墨玻璃', '状态环']);
});

test('英文的 (2) 不从 (1) 起就不当分点', () => {
  assert.deepEqual(splitItems('Supports (2) modes now.'), ['Supports (2) modes now']);
  assert.deepEqual(splitItems('(1) A; (2) B.'), ['A', 'B']);
});

test('超过 20 点改用括号编号', () => {
  const n = mergeNotes(Array.from({ length: 21 }, (_, i) => `第${i + 1}点`));
  assert.ok(n.startsWith('① 第1点；'));
  assert.ok(n.includes('⑳ 第20点；(21) 第21点。'));
});

test('多条标题：放得下就并列', () => {
  assert.deepEqual(mergeTitle(['Codex 下一句输入建议', '修复账号重复显示']), { title: 'Codex 下一句输入建议、修复账号重复显示', how: 'joined' });
});

test('多条标题：放不下先取主干，再不行就「第一条等 N 项更新」，始终不超长', () => {
  const t1 = mergeTitle(['优化手机端主页，切页及对话动画负载', 'Codex 侧栏按工作空间分批显示会话']);
  assert.equal(t1.how, 'heads');
  assert.ok(t1.title.length <= TITLE_MAX);
  const t2 = mergeTitle(['Antigravity 侧栏层级与全端比例优化', 'Media Studio 续改与生成任务可靠性修复', '切换 Codex 会话时保持各自的推理强度']);
  assert.equal(t2.how, 'summary');
  assert.equal(t2.title, 'Antigravity 侧栏层级与全端比例优化等 3 项更新');
  const t3 = mergeTitle(['这是一个非常非常非常非常非常非常非常非常长而且没有逗号的标题文字', '第二条']);
  assert.ok(t3.title.length <= TITLE_MAX, t3.title);
  assert.ok(t3.title.endsWith('等 2 项更新'));
});

test('标题主干在逗号、冒号、括号处截', () => {
  assert.equal(titleHead('媒体工作台原图预览，复制与文件拖出'), '媒体工作台原图预览');
  assert.equal(titleHead('修复：账号'), '修复：账号');
});

test('英文只有每条都带才合，缺一条整版不写译文并给出提醒', () => {
  const m = mergeTickets([
    { title: 'A 功能', notes: '甲', titleEn: 'A', notesEn: 'a' },
    { title: 'B 功能', notes: '乙' },
  ]);
  assert.equal(m.titleEn, null);
  assert.equal(m.notesEn, null);
  assert.equal(m.warnings.length, 2);
  const all = mergeTickets([
    { title: 'A 功能', notes: '甲', titleEn: 'A', notesEn: 'a.' },
    { title: 'B 功能', notes: '乙', titleEn: 'B', notesEn: 'b' },
  ]);
  assert.equal(all.titleEn, 'A; B');
  assert.equal(all.notesEn, '① a; ② b.');
});

test('合并后的说明没有换行（bump-version.mjs 不收换行）', () => {
  const m = mergeTickets([{ title: 'A', notes: '第一段 \n 续' }, { title: 'B', notes: '乙' }]);
  assert.ok(!/[\r\n]/.test(m.notes));
});
