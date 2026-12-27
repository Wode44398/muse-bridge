import test from 'node:test';
import assert from 'node:assert/strict';
import { draggedImage, imageFileDrag } from './imageFileDrag.js';

globalThis.location = new URL('https://studio.test/app/');
const asset = { id: 'x', mime: 'image/jpeg' };
const src = { name: '作品.jpg', url: '/api/vertex/media?id=x' };

function fixture(source, native) {
  const node = new EventTarget();
  node.closest = () => null;
  const data = new Map();
  const action = imageFileDrag(node, () => source, { dragOutReady: () => !!native, startDragOut: native });
  function start() {
    const e = new Event('dragstart', { cancelable: true });
    e.dataTransfer = { clearData: () => data.clear(), setData: (k, v) => data.set(k, v), items: { add: (f) => data.set('file', f) } };
    node.dispatchEvent(e);
    return e.defaultPrevented;
  }
  return { node, action, data, start };
}

test('普通网页未预取也能拖出同源原图，拖回创作页仍引用作品', () => {
  const { node, action, start, data } = fixture(src);
  assert.ok(action.arm(asset));
  assert.equal(start(), false);
  assert.equal(data.get('DownloadURL'), 'image/jpeg:作品.jpg:https://studio.test/api/vertex/media?id=x');
  action.release();
  assert.equal(draggedImage(), asset);
  node.dispatchEvent(new Event('dragend'));
  assert.equal(draggedImage(), undefined);
  assert.equal(node.draggable, false);
  action.destroy();
});

test('鉴权地址、跨源地址和衍生图不能作为下载链接离开页面', () => {
  for (const url of [src.url + '&token=private', 'https://other.test' + src.url, src.url + '&v=thumb']) {
    const { action, data } = fixture({ ...src, url });
    assert.equal(action.arm(asset), false);
    assert.equal(data.size, 0);
    action.destroy();
  }
});

test('桌面拖出只走原生通道，旧请求完成不影响新拖拽', async () => {
  const calls = [];
  const { node, action, data, start } = fixture(src, (s) => new Promise(resolve => calls.push({ s, resolve })));
  assert.ok(action.arm(asset));
  assert.equal(start(), true);
  assert.equal(calls[0].s, src);
  assert.equal(data.size, 0);
  const next = { ...asset };
  action.arm(next); start();
  calls[0].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(draggedImage(), next);
  calls[1].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(node.draggable, false);
  assert.equal(draggedImage(), undefined);
  action.destroy();
});

test('拖到一半所在页面被切走：落点仍认得这件作品，拖拽结束后清掉', () => {
  const win = globalThis.window = new EventTarget();
  const { node, action, start } = fixture(src);
  action.arm(asset); start();
  assert.equal(action.dragging, true, '正拎着：右键点到它自己时调用方据此不重新登记');
  action.destroy();
  assert.equal(draggedImage(), asset);
  node.dispatchEvent(new Event('dragend'));
  assert.equal(draggedImage(), undefined);
  // 摘下来的节点没收到 dragend：下一次真按下鼠标时补清，合成的（右键顶替左键）不算
  const b = fixture(src);
  b.action.arm(asset); b.start(); b.action.destroy();
  win.dispatchEvent(new Event('pointerdown'));
  assert.equal(draggedImage(), asset);
  delete globalThis.window;
});
