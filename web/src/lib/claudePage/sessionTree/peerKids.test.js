// Claude 侧栏会话树里别家子会话的归属（lib/claudePage/sessionTree/peerKids.js）：
//   挂在哪个父会话下、挂在那一家子的末尾、折起时不出、父会话不在这一段时不出、计数进父行、「谁开的」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { peerKidsByParent, openersOf, peerCounts, placePeerKids } from './peerKids.js';

// 统一形状的链接（lib/sessionFamily/targets.js 的 linkOfFamily）
const L = (child, parent, agent, parentAgent = 'claude', at = 0, title = child) => ({ child, parent, agent, parentAgent, title, name: '', at });
const links = [
  L('a1', 'P', 'agy', 'claude', 10),
  L('x1', 'P', 'codex', 'claude', 20),
  L('d1', 'C2', 'dimensio', 'claude', 5),     // 父会话是 P 的 Claude 子会话
  L('C2', 'P', 'claude'),                      // Claude ⇄ Claude：不进别家叶子
  L('C9', 'a1', 'claude', 'agy'),              // agy 开的 Claude 会话
  L('a9', 'a1', 'agy', 'agy'),                 // agy ⇄ agy：和 Claude 侧栏无关
];

test('别家的子会话按 Claude 父会话归组，新的在前；Claude ⇄ Claude、别家 ⇄ 别家的不算', () => {
  const kids = peerKidsByParent(links);
  assert.deepEqual([...kids.keys()].sort(), ['C2', 'P']);
  assert.deepEqual(kids.get('P').map((k) => k.id), ['x1', 'a1']);
  assert.deepEqual(kids.get('P')[0], { id: 'x1', agent: 'codex', title: 'x1', name: '', at: 20 });
  assert.deepEqual(kids.get('C2').map((k) => k.agent), ['dimensio']);
  // 同一条重复给两次只算一次
  assert.equal(peerKidsByParent([...links, L('a1', 'P', 'agy', 'claude', 10)]).get('P').length, 2);
});

test('「谁开的」：只记别家开的 Claude 会话', () => {
  const op = openersOf(links);
  assert.deepEqual([...op.entries()], [['C9', 'agy']]);
});

const rows = [
  { id: 'P' }, { id: 'C2', parentId: 'P' }, { id: 'C3', parentId: 'P' },   // 一家子：根 P，下面两条 Claude 子会话
  { id: 'Q' },
];

test('摆放：挂在父会话那一家子的末尾（父会话是子行时也一样），每家子只挂一处', () => {
  const kids = peerKidsByParent(links);
  const at = placePeerKids(rows, kids);
  assert.deepEqual([...at.keys()], ['C3']);
  assert.deepEqual(at.get('C3').map((k) => k.id), ['x1', 'a1', 'd1']);
});

test('摆放：根被折起时不出；父会话不在这一段里时不出；根不在这一段时父会话自成一家', () => {
  const kids = peerKidsByParent(links);
  assert.equal(placePeerKids(rows, kids, { P: true }).size, 0);
  assert.equal(placePeerKids([{ id: 'Q' }], kids).size, 0);
  // C2 的根 P 不在这一段（比如在收藏区）：C2 平铺，它名下的 dimensio 挂在它后面
  const flat = placePeerKids([{ id: 'C2', parentId: 'P' }, { id: 'Q' }], kids);
  assert.deepEqual([...flat.keys()], ['C2']);
  assert.deepEqual(flat.get('C2').map((k) => k.id), ['d1']);
  assert.equal(placePeerKids([], kids).size, 0);
  assert.equal(placePeerKids(rows, new Map()).size, 0);
});

test('计数：别家的子会话算进根那一行（父行的折叠钮跟着出现）', () => {
  const kids = peerKidsByParent(links);
  assert.deepEqual([...peerCounts(rows, kids).entries()], [['P', 3]]);
  assert.deepEqual([...peerCounts([{ id: 'C2', parentId: 'P' }], kids).entries()], [['C2', 1]]);
  assert.equal(peerCounts(rows, new Map()).size, 0);
});
