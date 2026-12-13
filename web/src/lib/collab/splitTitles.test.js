// node --test web/src/lib/collab/splitTitles.test.js
// 兄弟行的保尾截断（pagesCore.splitTitles）：共同开头够长才拆，拆分点不劈字素、不劈词，开括号跟着结尾走。
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitTitles } from './pagesCore.js';

const join = (r, t) => (r ? r.head + r.tail : t);

test('截图里的那一对：结尾整段是「（Codex 稿）」「（Antigravity 稿）」', () => {
  const t = ['dimensio personal agent 升级方案（Codex 稿）', 'dimensio personal agent 升级方案（Antigravity 稿）'];
  const r = splitTitles(t);
  assert.deepEqual(r, [
    { head: 'dimensio personal agent 升级方案', tail: '（Codex 稿）' },
    { head: 'dimensio personal agent 升级方案', tail: '（Antigravity 稿）' },
  ]);
  r.forEach((x, i) => assert.equal(join(x, t[i]), t[i]));
});

test('没有共同开头 / 太短 / 只有一条：全是 null，行为不变', () => {
  assert.deepEqual(splitTitles(['审查总览接口契约', '录制演示并撰写文案', '补全界面文案词条']), [null, null, null]);
  assert.deepEqual(splitTitles(['子任务 1', '子任务 2']), [null, null]);        // 共同开头 4 个字，不到 8
  assert.deepEqual(splitTitles(['dimensio personal agent 升级方案']), [null]);
  assert.deepEqual(splitTitles([]), []);
  assert.deepEqual(splitTitles(null), []);
});

test('一模一样的标题、一条是另一条的开头：短的那条不拆（拆了结尾是空的）', () => {
  assert.deepEqual(splitTitles(['把设置页迁到新外壳的方案', '把设置页迁到新外壳的方案']), [null, null]);
  const r = splitTitles(['把设置页迁到新外壳的方案', '把设置页迁到新外壳的方案（第二版）']);
  assert.equal(r[0], null);
  assert.deepEqual(r[1], { head: '把设置页迁到新外壳的方案', tail: '（第二版）' });
});

test('混着的组：只有共享开头的那几条拆，各自按与之最像的兄弟算', () => {
  const r = splitTitles(['补全界面文案词条', 'Refactor session runtime: claude', 'Refactor session runtime: codex', 'Refactor session runner']);
  assert.equal(r[0], null);
  assert.deepEqual(r[1], { head: 'Refactor session runtime: ', tail: 'claude' });
  assert.deepEqual(r[2], { head: 'Refactor session runtime: ', tail: 'codex' });
  // runner 与 runtime 共同开头到「run」：不从词中间断，退到「runner」整个词
  assert.deepEqual(r[3], { head: 'Refactor session ', tail: 'runner' });
});

test('不从拉丁词中间断；退了以后开头不够长就不退', () => {
  assert.deepEqual(splitTitles(['dimensio personal agent v1', 'dimensio personal agent v2']).map((x) => x.tail), ['v1', 'v2']);
  // 整条只有一个词：退到词头开头就空了，保留原拆分点
  assert.deepEqual(splitTitles(['abcdefghijX', 'abcdefghijY']).map((x) => x.tail), ['X', 'Y']);
});

test('emoji（含 ZWJ 组合）与全角字符不被劈开', () => {
  const t = ['周报整理与发布流程 👨‍👩‍👧 家庭版', '周报整理与发布流程 👨‍👩‍👦 公司版'];
  const r = splitTitles(t);
  // 两个家庭 emoji 是不同的字素：共同开头停在 emoji 之前，不会把半个 ZWJ 序列留在开头
  r.forEach((x, i) => { assert.ok(x); assert.equal(x.head + x.tail, t[i]); assert.ok(x.tail.startsWith('👨')); });
  assert.equal(r[0].head, '周报整理与发布流程 ');
  // 代理对：开头只差在一个 emoji 上
  const r2 = splitTitles(['发布前的检查清单😀甲', '发布前的检查清单😃乙']);
  assert.deepEqual(r2.map((x) => x.tail), ['😀甲', '😃乙']);
});

test('min 可调', () => {
  assert.deepEqual(splitTitles(['子任务 1', '子任务 2'], { min: 4 }), [{ head: '子任务 ', tail: '1' }, { head: '子任务 ', tail: '2' }]);
});
