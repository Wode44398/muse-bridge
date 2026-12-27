// 全域拖拽（lib/dragdrop.svelte.js）的「先不露面」（lazy，维护者 12-08）：带 onStay 的拖源长按到点只是按着——
// 幽灵不画、拖源不变淡（dragShown() 为假）、落点不认；原地松手当场收场并出菜单；挪过 DROP_TOL 才真拿起，之后松手不出菜单。
// 做法同 collabFamily.state.test.js：svelte 编译器把真模块编成客户端代码，window / document 用 Node 的 EventTarget 打桩。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const SV = {
  'svelte': pathToFileURL(join(svelteRoot, 'src', 'index-client.js')).href,
  'svelte/internal/client': pathToFileURL(join(svelteRoot, 'src', 'internal', 'client', 'index.js')).href,
  'svelte/internal/disclose-version': pathToFileURL(join(svelteRoot, 'src', 'internal', 'disclose-version.js')).href,
  'svelte/internal/flags/legacy': pathToFileURL(join(svelteRoot, 'src', 'internal', 'flags', 'legacy.js')).href,
};
const fixImports = (code) => code.replace(/from\s+['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, s) => (SV[s] ? `from '${SV[s]}'` : m));

function stubDom() {
  const win = new EventTarget();
  const doc = new EventTarget();
  const cls = new Set();
  Object.assign(doc, {
    hidden: false,
    documentElement: { classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) } },
    elementFromPoint: () => null,
    body: {},
  });
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.getComputedStyle = () => ({});
  return { win, cls };
}

async function load() {
  const dom = stubDom();
  const compiler = await import(pathToFileURL(join(svelteRoot, 'src', 'compiler', 'index.js')).href);
  const dir = mkdtempSync(join(tmpdir(), 'dnd-lazy-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const src = readFileSync(join(here, 'dragdrop.svelte.js'), 'utf8');
  writeFileSync(join(dir, 'dragdrop.svelte.js'), fixImports(compiler.compileModule(src, { filename: 'dragdrop.svelte.js', generate: 'client' }).js.code));
  writeFileSync(join(dir, 'dragRightTap.js'), readFileSync(join(here, 'dragRightTap.js'), 'utf8'));
  const m = await import(pathToFileURL(join(dir, 'dragdrop.svelte.js')).href);
  return { m, ...dom, dispose() { try { rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

const ptr = (type, x, y, pointerId = 7) => Object.assign(new Event(type, { cancelable: true }), { clientX: x, clientY: y, pointerId });

test('带 onStay：长按到点不露面，原地松手当场收场并出菜单', async (t) => {
  const h = await load();
  t.after(h.dispose);
  const { m, win } = h;
  const stays = [];
  assert.equal(m.beginDrag({ type: 'x' }, { x: 100, y: 100, pointerId: 7, pointerType: 'touch', onStay: (pt) => stays.push(pt) }), true);
  assert.equal(m.drag.on, true);
  assert.equal(m.dragShown(), false, '刚长按到点：幽灵不该画');
  win.dispatchEvent(ptr('pointermove', 104, 103));          // 手指的细微抖动（< DROP_TOL）
  assert.equal(m.dragShown(), false, '抖动不算拿起');
  win.dispatchEvent(ptr('pointerup', 104, 103));
  assert.equal(stays.length, 1, '原地松手出菜单');
  assert.equal(m.drag.on, false, '没画过就不播飞回，当场收场');
  assert.equal(m.isDragging(), false);
});

test('带 onStay：长按后挪开才拿起，松手不出菜单', async (t) => {
  const h = await load();
  t.after(h.dispose);
  const { m, win, cls } = h;
  const stays = [];
  m.beginDrag({ type: 'x' }, { x: 100, y: 100, pointerId: 7, pointerType: 'touch', onStay: () => stays.push(1) });
  win.dispatchEvent(ptr('pointermove', 100, 130));
  assert.equal(m.drag.moved, true);
  assert.equal(m.dragShown(), true, '挪过门槛：幽灵出来');
  assert.ok(cls.has('dnd-live'));
  win.dispatchEvent(ptr('pointerup', 100, 130));
  assert.equal(stays.length, 0, '拖过就不出菜单');
  assert.equal(m.isDragging(), false);
  assert.equal(m.drag.phase, 'cancel', '没落点：飞回原位（交给 DragLayer 播）');
});

test('不带 onStay 的老调用方：起拖即露面', async (t) => {
  const h = await load();
  t.after(h.dispose);
  const { m, win } = h;
  m.beginDrag({ type: 'x' }, { x: 10, y: 10, pointerId: 7, pointerType: 'touch' });
  assert.equal(m.dragShown(), true);
  win.dispatchEvent(ptr('pointercancel', 10, 10));
  assert.equal(m.isDragging(), false);
});

test('moved:true 的调用方（工作空间自己管浮起）：带 onStay 也照旧立即露面', async (t) => {
  const h = await load();
  t.after(h.dispose);
  const { m, win } = h;
  m.beginDrag({ type: 'x' }, { x: 10, y: 10, pointerId: 7, pointerType: 'touch', moved: true, onStay: () => {} });
  assert.equal(m.dragShown(), true);
  win.dispatchEvent(ptr('pointercancel', 10, 10));
});

// 鼠标左键拎着、右键顶替左键：几个键一起按着时，中间的按下 / 松开只有 pointermove（button 是变了的那个键）
test('鼠标：左键拎着时右键点一下不放手，右键还按着时松左键就放手', async (t) => {
  const h = await load();
  t.after(h.dispose);
  const { m, win } = h;
  const chord = (x, y, button, buttons) => Object.assign(ptr('pointermove', x, y), { button, buttons });
  m.beginDrag({ type: 'x' }, { x: 10, y: 10, pointerId: 7, pointerType: 'mouse' });
  win.dispatchEvent(chord(60, 60, -1, 1));
  win.dispatchEvent(chord(60, 60, 2, 3));
  win.dispatchEvent(chord(60, 60, 2, 1));
  assert.equal(m.isDragging(), true, '右键按下又松开：还拎着');
  const menu = () => Object.assign(new Event('contextmenu', { cancelable: true }), { button: 2 });
  let e = menu(); win.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true, '右键点出来的菜单要吞掉');
  win.dispatchEvent(chord(60, 60, 2, 3));
  win.dispatchEvent(chord(60, 60, 0, 2));
  assert.equal(m.isDragging(), false, '左键松开＝放下，不等右键');
  e = menu(); win.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true, '随后右键松开补来的菜单也吞掉');
  e = menu(); win.dispatchEvent(e);
  assert.equal(e.defaultPrevented, false, '只吞一发');
});
