// 两段式列表补位：拍旧位 → 量新位 → 谁滑过去、谁进场、谁走了。用假元素（只带位置和 animate）跑，不需要浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createListFlip, hitR } from './fdMotion.js';

const CLIP = { left: 0, right: 400, top: 0, bottom: 300 };
function mkEl(key, top) {
  const el = {
    dataset: { rel: key }, isConnected: true, top, plays: [],
    getBoundingClientRect() { return { left: 0, right: 400, top: this.top, bottom: this.top + 30, width: 400, height: 30 }; },
    animate(frames) { this.plays.push(frames); return { finished: Promise.resolve(), cancel() {} }; },
    getAnimations() { return []; },
  };
  return el;
}
function setup(keys) {
  const st = { list: keys.map((k, i) => mkEl(k, i * 30)), entered: [], left: [] };
  const lay = () => st.list.forEach((el, i) => { el.top = i * 30; });
  const flip = createListFlip({
    els: () => st.list, keyOf: (el) => el.dataset.rel, order: () => st.list.map((el) => el.dataset.rel), clip: () => CLIP,
    find: (k) => st.list.find((el) => el.dataset.rel === k) || null,
    onEnter: (el) => st.entered.push(el.dataset.rel), onExit: (el) => st.left.push(el.dataset.rel),
  });
  return { st, lay, flip };
}
const keysOf = (els) => els.map((el) => el.dataset.rel);

test('hitR：矩形相交才算看得见', () => {
  assert.equal(hitR({ left: 0, right: 10, top: 0, bottom: 10 }, CLIP), true);
  assert.equal(hitR({ left: 0, right: 10, top: 300, bottom: 330 }, CLIP), false);
  assert.equal(hitR({ left: 0, right: 10, top: -30, bottom: 0 }, CLIP), false);
});

test('排序：换了位置的滑过去，没动的不动，没有谁进场或退场', () => {
  const { st, lay, flip } = setup(['a', 'b', 'c', 'd']);
  flip.snapshot();
  st.list = [st.list[3], st.list[0], st.list[1], st.list[2]]; lay();   // d 到最前
  const res = flip.play();
  assert.deepEqual(keysOf(res.moved).sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(st.entered, []); assert.deepEqual(st.left, []);
  // d 从原来的第 4 行（top 90）滑到第 1 行：起点是往下偏 90
  const d = st.list[0];
  assert.match(d.plays[0][0].transform, /translate\(0px,90px\)/);
});

test('新建一项：新的那行进场，被挤下去的补位', () => {
  const { st, lay, flip } = setup(['a', 'c']);
  flip.snapshot();
  st.list = [st.list[0], mkEl('b', 0), st.list[1]]; lay();
  const res = flip.play();
  assert.deepEqual(st.entered, ['b']);
  assert.deepEqual(keysOf(res.moved), ['c']);
  assert.equal(st.list[0].plays.length, 0, '上面那行没动');
});

test('删除一项：走掉的交给退场，下面的补上来', () => {
  const { st, lay, flip } = setup(['a', 'b', 'c']);
  flip.snapshot();
  const gone = st.list[1]; gone.isConnected = false;
  st.list = [st.list[0], st.list[2]]; lay();
  const res = flip.play();
  assert.deepEqual(st.left, ['b']);
  assert.deepEqual(keysOf(res.moved), ['c']);
});

test('改名换了键：告诉它「还是那一行」，就按同一行滑过去，不当成一走一来', () => {
  const { st, lay, flip } = setup(['a', 'm', 'z']);
  flip.snapshot();
  const old = st.list[1]; old.isConnected = false;
  st.list = [st.list[0], st.list[2], mkEl('zz', 0)]; lay();            // m 改名成 zz，排到最后
  flip.alias('zz', 'm');
  const res = flip.play();
  assert.deepEqual(st.entered, [], '不算新来的');
  assert.deepEqual(st.left, [], '也不算走掉的');
  assert.deepEqual(keysOf(res.moved).sort(), ['z', 'zz']);
  assert.match(st.list[2].plays[0][0].transform, /translate\(0px,-30px\)/, '从原来第 2 行的位置滑到第 3 行');
});

test('原来在屏幕外的项排进视野：从它原来那一侧滑进来，不当成新来的', () => {
  const keys = Array.from({ length: 20 }, (_, i) => 'k' + String(i).padStart(2, '0'));
  const { st, lay, flip } = setup(keys);
  flip.snapshot();                                                      // 看得见的是前 10 行
  st.list = [st.list[19], ...st.list.slice(0, 19)]; lay();              // 最后一项排到最前
  const res = flip.play();
  assert.deepEqual(st.entered, []);
  assert.ok(keysOf(res.moved).includes('k19'));
  assert.match(st.list[0].plays[0][0].transform, /translate\(0px,308px\)/, '从视野下沿外面滑上来');
});

test('整屏换内容时按住：不拍、不播；放开后的下一次改动才重新参与', () => {
  const { st, lay, flip } = setup(['a', 'b']);
  flip.hold();
  flip.snapshot();
  st.list = [st.list[1], st.list[0]]; lay();
  assert.equal(flip.play(), null);
  flip.release();
  flip.snapshot();
  st.list = [st.list[1], st.list[0]]; lay();
  assert.equal(flip.play().moved.length, 2);
});
