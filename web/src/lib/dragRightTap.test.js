// 左键拖着东西时右键顶替左键（lib/dragRightTap.js）：什么时候补点击、补哪几个事件、收尾时吞不吞右键菜单。
import test from 'node:test';
import assert from 'node:assert/strict';

class Ev extends Event {
  constructor(type, init = {}) {
    super(type, init);
    for (const k of ['clientX', 'clientY', 'button', 'buttons', 'detail', 'pointerId', 'pointerType', 'relatedTarget']) if (k in init) Object.defineProperty(this, k, { value: init[k] });
  }
}
const win = new EventTarget();
globalThis.window = win;
globalThis.MouseEvent = Ev;
globalThis.PointerEvent = Ev;

const TYPES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'];
function node({ control = null, disabled = false } = {}) {
  const n = new EventTarget();
  n.log = [];
  n.isConnected = true;
  n.closest = (sel) => (sel === ':disabled' ? (disabled ? n : null) : control);
  n.contains = (o) => o === n;
  for (const t of TYPES) n.addEventListener(t, (e) => n.log.push(t + ':' + e.button));
  return n;
}
let hit = null;
globalThis.document = { elementFromPoint: () => hit };
const { createRightTap, watchNativeDrag } = await import('./dragRightTap.js');

const FULL = ['pointerdown:0', 'mousedown:0', 'pointerup:0', 'mouseup:0', 'click:0'];
let spot = 0;                       // 每个用例换个地方点，免得和上一个用例凑成双击
const place = () => (spot += 100);

test('右键按下又松开：补一整套左键点击；再点一下补双击', () => {
  const x = place(), n = hit = node(), tap = createRightTap();
  tap.track(1, x, 0); tap.track(3, x, 0);
  assert.deepEqual(n.log, [], '按着的时候不点');
  tap.track(1, x + 5, 0);
  assert.deepEqual(n.log, FULL);
  n.log.length = 0;
  tap.track(3, x, 0); tap.track(1, x, 0);
  assert.deepEqual(n.log, [...FULL, 'dblclick:0']);
});

test('左键先松开、只有右键按着、控件是禁用的：都不点', () => {
  const x = place(), n = hit = node(), tap = createRightTap();
  tap.track(3, x, 0); tap.track(2, x, 0); tap.track(0, x, 0);
  tap.track(2, x, 0); tap.track(0, x, 0);
  assert.deepEqual(n.log, []);
  const d = hit = node({ disabled: true });
  tap.track(3, x, 0); tap.track(1, x, 0);
  assert.deepEqual(d.log, []);
});

test('按下后挪远：离开了原来的控件不点，还在同一个按钮里照点', () => {
  const x = place(), tap = createRightTap(), a = hit = node();
  tap.track(3, x, 0); hit = node(); tap.track(1, x + 60, 0);
  assert.deepEqual([...a.log, ...hit.log], []);
  const btn = node();
  const inner = node({ control: btn }); btn.contains = (o) => o === inner;
  hit = inner; tap.track(3, x, 0); tap.track(1, x + 60, 0);
  assert.deepEqual(inner.log, FULL);
});

test('原生拖拽：从 dragover 的 buttons 认右键；放下时右键还按着，吞掉随后那一发菜单', () => {
  watchNativeDrag();
  const x = place(), n = hit = node();
  const over = (buttons) => win.dispatchEvent(new Ev('dragover', { clientX: x, clientY: 0, buttons }));
  over(1); over(3); over(3); over(1);
  assert.deepEqual(n.log, FULL);
  over(3);
  win.dispatchEvent(new Ev('drop', {}));
  const menu = (button) => { const e = new Ev('contextmenu', { cancelable: true, button }); win.dispatchEvent(e); return e.defaultPrevented; };
  assert.equal(menu(0), false, '键盘菜单键不受影响');
  assert.equal(menu(2), true);
  assert.equal(menu(2), false);
});

test('原生拖拽：上一场在别的窗口收的尾，重新进来不补点', () => {
  const x = place(), n = hit = node();
  win.dispatchEvent(new Ev('dragover', { clientX: x, clientY: 0, buttons: 3 }));
  win.dispatchEvent(new Ev('dragenter', { relatedTarget: null }));
  win.dispatchEvent(new Ev('dragover', { clientX: x, clientY: 0, buttons: 1 }));
  assert.deepEqual(n.log, []);
});
