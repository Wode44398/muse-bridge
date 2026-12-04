import test from 'node:test';
import assert from 'node:assert/strict';
import { estMenuH, freeName, reverseMove } from './panelUndo.js';

test('撤销移动：同一个根里搬回原来的文件夹', () => {
  const snap = { rel: 'docs/a.md', name: 'a.md', root: '', movedTo: { dir: 'archive/2026', name: 'a.md', ws: '' } };
  assert.deepEqual(reverseMove(snap), { kind: 'cloud', path: 'archive/2026/a.md', dest: 'docs', ws: '' });
});

test('撤销移动：从根目录搬走的搬回根目录；落地时被改过名的按改过的名字搬', () => {
  const snap = { rel: 'a.md', name: 'a.md', root: 'D:/data', movedTo: { dir: 'x', name: 'a (1).md', ws: 'D:/data' } };
  assert.deepEqual(reverseMove(snap), { kind: 'cloud', path: 'x/a (1).md', dest: '', ws: 'D:/data' });
});

test('撤销移动：跨根（工作空间 → 另一个盘）带上源根', () => {
  const snap = { rel: 'p/q.png', name: 'q.png', root: '', movedTo: { dir: '', name: 'q.png', ws: 'E:/' } };
  assert.deepEqual(reverseMove(snap), { kind: 'cloud', path: 'q.png', dest: 'p', ws: '', fromWs: 'E:/' });
});

test('撤销移动：手机本地与桌面原生位置各走各的通道', () => {
  assert.deepEqual(reverseMove({ rel: 'r1/a/b.txt', name: 'b.txt', local: true, movedTo: { dir: 'r1/c', name: 'b.txt' } }), { kind: 'local', path: 'r1/c/b.txt', dest: 'r1/a' });
  assert.deepEqual(reverseMove({ rel: 'a/b.txt', name: 'b.txt', nativeLoc: 'loc2', movedTo: { dir: '', name: 'b.txt' } }), { kind: 'native', path: 'b.txt', dest: 'a', locationId: 'loc2' });
});

test('撤销移动：没搬成过的不出动作', () => {
  assert.equal(reverseMove({ rel: 'a.md', name: 'a.md' }), null);
  assert.equal(reverseMove(null), null);
});

test('不重名的默认名：不分大小写，带扩展名的在扩展名前加号', () => {
  assert.equal(freeName('未命名文件夹', []), '未命名文件夹');
  assert.equal(freeName('未命名文件夹', ['未命名文件夹', '别的']), '未命名文件夹 2');
  assert.equal(freeName('未命名文件夹', ['未命名文件夹', '未命名文件夹 2']), '未命名文件夹 3');
  assert.equal(freeName('Notes.md', ['notes.MD']), 'Notes 2.md');
});

test('菜单高度估算：快捷格、色带、分隔、小标题都算进去', () => {
  assert.equal(estMenuH(null), 0);
  // 四个快捷格 + 色带 + 3 行 + 分隔 + 1 行
  assert.equal(estMenuH({ quick: [1, 2, 3, 4], items: [{}, {}, {}, { sep: true }, {}] }), 76 + 7 + 6 + 44 * 4 + 7);
  // 只有列表：上下各 6
  assert.equal(estMenuH({ items: [{ head: 'x' }, {}, { detail: 'y' }] }), 12 + 30 + 44 + 52);
  // 带标题的多选菜单
  assert.equal(estMenuH({ cap: '已选 3 项', quick: [1, 2], items: [{ sep: true }, {}] }), 30 + 76 + 7 + 6 + 7 + 44);
});
