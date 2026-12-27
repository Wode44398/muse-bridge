// 重启对话框：过期的轮数不能拿来劝人点「立即」；发出去以后收起对话框照样等。服务器是假的，画面在外壳演练里看。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'settings-restart-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, src) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), src); };
put('package.json', '{"type":"module"}');
globalThis.$state = (v) => v;
const S = globalThis.__r = { svc: { supervisor: 'task', liveTurns: 0, pid: 7, uptimeSec: 500, restart: {} }, posts: [], toasts: [], dead: false };
put('lib/api.js', `const S = globalThis.__r;
export const api = { get: async (p) => { if (S.dead) throw Object.assign(new Error('HTTP 502'), { status: 502 }); await S.slow; return p.endsWith('/service') ? { ...S.svc } : {}; },
  post: async (p, b) => { S.posts.push(b.mode); return { ok: true, restart: b.mode === 'idle' ? { pending: true } : {} }; } };`);
put('lib/state.svelte.js', 'export const me = { kind: "admin" };');
put('lib/i18n.js', 'export const t = (s) => s; export const tr = (s) => s;');
put('lib/toast.svelte.js', 'export const showToast = (s) => globalThis.__r.toasts.push(s);');
put('lib/nativeDesktop.js', 'export const serverOnThisMachine = () => false;');
put('lib/pluginPanels.svelte.js', 'export const plText = () => "";');
put('settings/state/server.svelte.js', 'export const vault = { read: async () => true, value: {} }, access = { read: async () => true, value: {} };');
put('settings/state/modules.svelte.js', 'export const mods = { list: [] }; export const loadModules = async () => true;');
cpSync(fileURLToPath(new URL('restart.svelte.js', import.meta.url)), join(dir, 'settings/restart.svelte.js'));
const { askRestart, closeDialog, dialog: d, doRestart, loadPending, pendingItems } = await import(pathToFileURL(join(dir, 'settings/restart.svelte.js')).href);
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

test('成员沙箱改了没重启：列进待生效，和多用户各算一项', async () => {
  const { access } = await import(pathToFileURL(join(dir, 'settings/state/server.svelte.js')).href);
  const list = async (v) => { access.value = v; await loadPending(); return pendingItems(); };
  assert.deepEqual(await list({ pendingRestart: false, box: { pendingRestart: true } }), ['成员沙箱']);
  assert.deepEqual(await list({ pendingRestart: true, box: { pendingRestart: true } }), ['多用户', '成员沙箱']);
  assert.deepEqual(await list({ pendingRestart: false }), [], '老服务器没有这一项');
});

test('外壳没了就收起；上一次还在路上的读取不改这一次的', async () => {
  let go; S.slow = new Promise((r) => { go = r; });
  const p = askRestart();
  closeDialog();
  S.slow = null; go(); await p;
  assert.deepEqual([d.open, d.load], [false, 'loading'], '收起以后不留下读好的旧轮数');
});

test('点「立即」之前重数一遍：多了就改文案、不发，再点一次才发；数不到也不发', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await askRestart();
  assert.deepEqual([d.load, d.live], ['ready', 0]);
  S.svc.liveTurns = 3;
  await doRestart('now');
  assert.deepEqual([S.posts.length, d.open, d.live, d.more, d.going], [0, true, 3, true, '']);
  S.dead = true; await doRestart('now'); S.dead = false;
  assert.deepEqual([S.posts.length, d.error], [0, 'HTTP 502']);
  S.svc.liveTurns = 2;
  const p = doRestart('now'); await flush();
  assert.deepEqual([S.posts, d.going, d.more], [['now'], 'now', false], '少了不必再问');

  closeDialog(); assert.equal(d.open, false, '发出去以后可以收起');
  assert.equal(await doRestart('now'), undefined); assert.equal(S.posts.length, 1, '等的时候不会再发一次');
  askRestart(); assert.deepEqual([d.open, d.going], [true, 'now'], '再打开看到的是正在重启');
  closeDialog();
  t.mock.timers.tick(2500); await flush(); assert.deepEqual(S.toasts, []);
  S.svc.pid = 8; t.mock.timers.tick(2000); await flush(); await p;
  assert.deepEqual([S.toasts, d.going, d.open], [['已重启服务器'], '', false]);
});

test('收起以后没等到：用提示条说', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  S.toasts.length = 0; S.svc.liveTurns = 0;
  await askRestart();
  const p = doRestart('now'); await flush(); closeDialog();
  t.mock.timers.tick(2500); await flush(); t.mock.timers.tick(121_000); await flush(); t.mock.timers.tick(2000); await flush();
  await p;
  assert.deepEqual([S.toasts, d.going], [['服务器未恢复，请检查日志'], '']);
});

test('重数轮数时关掉就是取消：不发、不提示；马上再打开也不会接着发', async () => {
  S.toasts.length = 0; S.posts.length = 0;
  await askRestart();
  let go; S.slow = new Promise((r) => { go = r; });
  const p = doRestart('now'); await flush();
  assert.equal(d.going, 'count', '还没发出去，和正在重启是两回事');
  closeDialog();
  assert.equal(d.going, '');
  const again = askRestart();
  S.svc.liveTurns = 4; S.slow = null; go(); await Promise.all([p, again]); await flush();
  assert.deepEqual([S.posts, S.toasts, d.open, d.load, d.live, d.more, d.going], [[], [], true, 'ready', 4, false, '']);
  S.svc.liveTurns = 0; closeDialog();
});

test('重数时关掉、那次又没读到：不冒出报错', async () => {
  S.toasts.length = 0; await askRestart();
  let go; S.slow = new Promise((_, no) => { go = () => no(Object.assign(new Error('HTTP 502'), { status: 502 })); });
  const p = doRestart('now'); await flush(); closeDialog(); go(); await p; S.slow = null;
  assert.deepEqual([S.toasts, d.error, d.going], [[], '', '']);
});

for (const [how, up] of [['已经跑了很久的', 500], ['刚起来不久的', 1]]) {
  test(`容器里重启前后进程号一样：看运行时长认出服务器回来了（${how}）`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    S.toasts.length = 0; S.svc.uptimeSec = up;
    await askRestart();
    const p = doRestart('now'); await flush();
    S.svc.uptimeSec = up + 3; t.mock.timers.tick(2500); await flush();
    assert.deepEqual([S.toasts, d.going], [[], 'now'], '答话的还是旧进程');
    S.svc.uptimeSec = 1; t.mock.timers.tick(2000); await flush();
    S.svc.uptimeSec = 500;
    assert.deepEqual([S.toasts, d.going], [['已重启服务器'], '']);
    await p;
  });
}
