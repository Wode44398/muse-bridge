// 把手拖动：丢了松手也要自己收尾，收尾恰好一次、监听不留。
// 跑法（web 目录）：node --test src/lib/gripDrag.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { dragGrip } from './gripDrag.js';

// 与浏览器一样：摘监听时捕获选项要与挂的时候一致，否则摘不掉
const L = new Map();
const cap = (k, o) => k + ((typeof o === 'object' ? o?.capture : o) ? '|capture' : '');
globalThis.window = {
  addEventListener: (k, f, o) => { const c = cap(k, o); if (!L.has(c)) L.set(c, new Set()); L.get(c).add(f); },
  removeEventListener: (k, f, o) => L.get(cap(k, o))?.delete(f),
};
globalThis.document = { body: { style: { userSelect: '' } } };
const listeners = () => [...L.values()].reduce((n, s) => n + s.size, 0);
const fire = (type, ev = {}) => { for (const f of [...(L.get(type + '|capture') || []), ...(L.get(type) || [])]) f({ pointerId: 1, buttons: 1, ...ev }); };

function grip() {
  const el = { isConnected: true, held: null, setPointerCapture(p) { this.held = p; }, releasePointerCapture() { this.held = null; } };
  const log = { moves: [], ends: 0, prevented: 0 };
  const down = (more = {}) => dragGrip({ button: 0, buttons: 1, isPrimary: true, pointerId: 1, currentTarget: el, preventDefault: () => { log.prevented++; }, ...more },
    { move: (ev) => log.moves.push(ev.clientX), end: () => { log.ends++; } });
  return { el, log, down };
}
const clean = (g) => { assert.equal(listeners(), 0, '监听没摘干净'); assert.equal(document.body.style.userSelect, ''); assert.equal(g.el.held, null); };

test('正常拖：跟着走，松手收尾一次，之后不再动', () => {
  const g = grip();
  assert.equal(g.down(), true);
  assert.equal(g.el.held, 1); assert.equal(document.body.style.userSelect, 'none');
  fire('pointermove', { clientX: 10 }); fire('pointermove', { clientX: 20 });
  fire('pointerup', { buttons: 0 }); fire('lostpointercapture', { target: g.el });
  fire('pointermove', { clientX: 30 });
  assert.deepEqual(g.log.moves, [10, 20]); assert.equal(g.log.ends, 1); clean(g);
});

test('松手没送到：下一次移动已经没有按键，当场收尾，那一下不算数', () => {
  const g = grip(); g.down();
  fire('pointermove', { clientX: 10 }); fire('pointermove', { clientX: 90, buttons: 0 }); fire('pointermove', { clientX: 95, buttons: 0 });
  assert.deepEqual(g.log.moves, [10]); assert.equal(g.log.ends, 1); clean(g);
});

test('松手没送到、鼠标没动又按下同一根：先收掉上一次，不会叠两套监听', () => {
  const g = grip(); g.down(); g.down();
  assert.equal(g.log.ends, 1);
  fire('pointermove', { clientX: 10 }); assert.deepEqual(g.log.moves, [10]);
  fire('pointerup', { buttons: 0 }); assert.equal(g.log.ends, 2); clean(g);
});

test('换到另一根把手：旧把手迟到的失去捕获不会打断新的一次', () => {
  const a = grip(), b = grip(); a.down(); b.down();
  assert.equal(a.log.ends, 1); assert.equal(a.el.held, null);
  fire('lostpointercapture', { target: a.el }); assert.equal(b.log.ends, 0);
  fire('pointermove', { clientX: 10 }); assert.deepEqual(b.log.moves, [10]); assert.deepEqual(a.log.moves, []);
  fire('pointerup', { buttons: 0 }); clean(b);
});

test('右键、中键、第二根手指不起拖', () => {
  const g = grip();
  assert.equal(g.down({ button: 2 }), false); assert.equal(g.down({ button: 1 }), false); assert.equal(g.down({ isPrimary: false }), false);
  assert.equal(g.log.prevented, 0); assert.equal(listeners(), 0);
});

test('别的指针不影响这一次；取消与把手被卸载都收尾', () => {
  const g = grip(); g.down();
  fire('pointermove', { pointerId: 2, clientX: 50, buttons: 0 }); fire('pointerup', { pointerId: 2 });
  assert.deepEqual(g.log.moves, []); assert.equal(g.log.ends, 0);
  fire('pointercancel', { buttons: 0 }); assert.equal(g.log.ends, 1); clean(g);
  g.down(); fire('lostpointercapture', { target: g.el }); assert.equal(g.log.ends, 2); clean(g);   // 把手还在、自己失去捕获
  g.down(); g.el.isConnected = false; fire('lostpointercapture', { target: document });
  assert.equal(g.log.ends, 3); assert.equal(listeners(), 0);
});

test('收尾里出错也不留监听，下一次照常能拖', () => {
  const g = grip();
  dragGrip({ button: 0, isPrimary: true, pointerId: 1, currentTarget: g.el, preventDefault() {} }, { move() {}, end() { throw new Error('存不进去'); } });
  assert.throws(() => fire('pointerup', { buttons: 0 }), /存不进去/); clean(g);
  assert.equal(g.down(), true); fire('pointerup', { buttons: 0 }); assert.equal(g.log.ends, 1);
});
