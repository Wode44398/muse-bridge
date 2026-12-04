// 拖卡片的意图判定：四条边 / 卡边 / 排序 / 互换、起手的边带不算、放不下时说原因、地图不随预览变。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from './tiles.js';
import { createIntent, bands, blockKey } from './intent.js';

const L = T.leaf;
// 卡片区 700×836，左上角 (900, 84)
const BOX = { x: 900, y: 84, w: 700, h: 836 };
const rectsOf = (tree, box = BOX) => T.layout(tree, box.x, box.y, box.w, box.h).rects;
const wide = (t) => T.spanX(t) <= 3 && T.minH(t) <= BOX.h;
const narrow = (t) => T.spanX(t) <= 1 && T.minH(t) <= BOX.h;
const mk = (tree, id, p0, fits = wide, box = BOX) => createIntent({ tree, id, rects: rectsOf(tree, box), box, p0, fits, lack: (t) => ({ n: T.spanX(t) }) });
const stack = () => T.col(L('review'), L('browser'), L('term'));
const headOf = (tree, id, fx = 0.34) => { const r = rectsOf(tree)[id]; return { x: r.x + r.w * fx, y: r.y + 19 }; };

test('往左拖出工作区（拖到对话上面也算）：占左边一整列', () => {
  const it = mk(stack(), 'review', headOf(stack(), 'review'));
  const far = it.at({ x: 500, y: 300 }).cand;
  assert.equal(far.kind, 'root');
  assert.equal(far.edge, 'left');
  assert.equal(far.key, 'R(review,C(browser,term))');
  assert.equal(it.at({ x: BOX.x + 20, y: 600 }).cand.key, 'R(review,C(browser,term))');
  assert.deepEqual(it.edges, { left: true, right: true, top: false, bottom: true });
});

test('右缘要停一下才算；顶上 / 底下 = 通栏', () => {
  const it = mk(stack(), 'browser', headOf(stack(), 'browser'));
  const right = it.at({ x: BOX.x + BOX.w - 10, y: 400 }).cand;
  assert.equal(right.key, 'R(C(review,term),browser)');
  assert.equal(right.dwell, true);
  assert.equal(it.at({ x: 500, y: 300 }).cand.dwell, false);
  const two = T.row(L('review'), T.col(L('browser'), L('term')));
  const it2 = mk(two, 'browser', headOf(two, 'browser'));
  assert.equal(it2.at({ x: BOX.x + 350, y: BOX.y + BOX.h - 6 }).cand.key, 'C(R(review,term),browser)');
  assert.equal(it2.at({ x: BOX.x + 350, y: 60 }).cand.key, 'C(browser,R(review,term))');
});

test('同一叠里是排序：过半才换位；抓着标题最左端往下拖不会被当成并排', () => {
  const s = stack(), r = rectsOf(s);
  const it = mk(s, 'review', headOf(s, 'review', 0.06));
  assert.equal(it.at({ x: r.browser.x + 40, y: r.browser.y + r.browser.h * 0.3 }).cand.kind, 'stay');
  assert.equal(it.at({ x: r.browser.x + 40, y: r.browser.y + r.browser.h * 0.75 }).cand.key, 'C(browser,review,term)');
  assert.equal(it.at({ x: r.term.x + 40, y: r.term.y + r.term.h * 0.8 }).cand.key, 'C(browser,term,review)');
  // 自己原来的格子 = 放回原位
  assert.equal(it.at({ x: r.review.x + 300, y: r.review.y + 100 }).cand.kind, 'stay');
});

test('起手就压着的边带：朝那条边再走 28px 才算', () => {
  const s = stack(), r = rectsOf(s);
  // 抓在工作区左边带里（标题最左端），原地往下：不是「整列」
  const p0 = { x: BOX.x + 20, y: r.review.y + 19 };
  const it = mk(s, 'review', p0);
  assert.equal(it.arm.left, false);
  assert.equal(it.at({ x: p0.x, y: r.browser.y + r.browser.h * 0.8 }).cand.key, 'C(browser,review,term)');
  assert.equal(it.at({ x: p0.x - 10, y: p0.y + 200 }).cand.kind === 'root', false);
  assert.equal(it.at({ x: p0.x - 30, y: p0.y + 200 }).cand.key, 'R(review,C(browser,term))');
  // 甩出来的落点不用再走这一段
  const it2 = mk(s, 'review', p0);
  assert.equal(it2.at({ x: p0.x - 4, y: p0.y }, { flick: true }).cand.key, 'R(review,C(browser,term))');
});

test('别的列里的卡：边带 = 并排 / 叠放，正中 = 互换', () => {
  const two = T.row(L('review'), T.col(L('browser'), L('term')));
  const r = rectsOf(two);
  const it = mk(two, 'term', headOf(two, 'term'));
  const c = it.at({ x: r.review.x + r.review.w / 2, y: r.review.y + r.review.h / 2 }).cand;
  assert.equal(c.kind, 'swap');
  assert.equal(c.key, 'R(term,C(browser,review))');
  assert.equal(it.at({ x: r.review.x + r.review.w - 30, y: r.review.y + r.review.h / 2 }).cand.key, 'R(review,term,browser)');
  assert.equal(it.at({ x: r.review.x + r.review.w / 2, y: r.review.y + r.review.h * 0.9 }).cand.key, 'R(C(review,term),browser)');
});

test('横着拖到旁边那张卡的上沿：先是互换；离开那条带再回来才是「叠在它上面」', () => {
  const two = T.row(L('review'), T.col(L('browser'), L('term')));
  const r = rectsOf(two);
  const p0 = headOf(two, 'browser');
  const it = mk(two, 'browser', p0);
  // 标题行的高度正落在左列那张卡的上沿带里：横着拖过去不算「叠」
  const top = { x: r.review.x + r.review.w / 2, y: p0.y };
  assert.equal(it.at(top).cand.kind, 'swap');
  // 往下走出那条带、再回到上沿
  assert.equal(it.at({ x: top.x, y: r.review.y + r.review.h * 0.5 }).cand.kind, 'swap');
  const back = it.at({ x: top.x, y: r.review.y + 60 }).cand;
  assert.equal(back.kind, 'beside');
  assert.equal(back.key, 'R(C(browser,review),term)');
  // 另一把：从别的高度的卡过来，上沿带一开始就算
  const it2 = mk(two, 'term', headOf(two, 'term'));
  assert.equal(it2.at({ x: top.x, y: r.review.y + 60 }).cand.key, 'R(C(term,review),browser)');
});

test('地图不随预览变：同一个点问多少次都是同一个意思', () => {
  const t = T.col(T.row(L('term'), L('review')), L('browser'));
  const r = rectsOf(t);
  const it = mk(t, 'browser', headOf(t, 'browser'));
  const p = { x: r.review.x + r.review.w / 2, y: r.review.y + r.review.h * 0.85 };
  const first = it.at(p).cand.key;
  it.at({ x: r.term.x + 20, y: r.term.y + 200 });
  it.at({ x: 400, y: 300 });
  assert.equal(it.at(p).cand.key, first);
  assert.equal(first, 'R(term,C(review,browser))');
});

test('放不下的摆法不给，但说得出是哪一种放不下', () => {
  const s = stack(), r = rectsOf(s);
  const it = mk(s, 'review', headOf(s, 'review'), narrow);
  assert.deepEqual(it.edges, { left: false, right: false, top: false, bottom: true });
  assert.deepEqual(it.tight.left, { n: 2 });
  const left = it.at({ x: 500, y: 300 });
  assert.equal(left.cand.kind, 'stay');
  assert.equal(blockKey(left.block), 'root:left:');
  assert.deepEqual(left.block.lack, { n: 2 });
  // 贴着边往下拖照常能排序，同时说明这条边为什么没反应
  const down = it.at({ x: BOX.x + 10, y: r.term.y + r.term.h * 0.8 });
  assert.equal(down.cand.key, 'C(browser,term,review)');
  assert.equal(blockKey(down.block), 'root:left:');
  // 卡的侧边带同理
  const side = it.at({ x: r.browser.x + r.browser.w - 100, y: r.browser.y + r.browser.h * 0.75 });
  assert.equal(side.cand.key, 'C(browser,review,term)');
  assert.equal(blockKey(side.block), 'beside:right:browser');
  assert.equal(blockKey(null), '');
});

test('只开着一张：没什么可排的', () => {
  const it = mk(L('review'), 'review', { x: 1000, y: 100 });
  assert.equal(it.R, null);
  assert.equal(it.at({ x: 300, y: 300 }).cand.kind, 'stay');
  assert.deepEqual(it.edges, { left: false, right: false, top: false, bottom: false });
  assert.deepEqual(bands(BOX), { ex: 64, ey: 36 });
});
