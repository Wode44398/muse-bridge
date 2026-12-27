// 写入口：先问、占位、连点、写没写成。请求与核对那一半在 lib/adminUserChange.test.js，这里只查接起来以后的行为。
// 真的 write.svelte.js 配假的适配层登记表和对话框：拷到临时目录里换掉引用，做法同 lib/devices.state.test.js。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(new URL('./', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'settings-write-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, src) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), src); };
put('package.json', '{"type":"module"}');
put('node_modules/svelte/package.json', '{"name":"svelte","type":"module","exports":{"./reactivity":"./reactivity.js"}}');
put('node_modules/svelte/reactivity.js', 'export const SvelteMap = Map; export const SvelteSet = Set;');
globalThis.$state = Object.assign((v) => v, { raw: (v) => v });   // 普通变量就行：这里不测重画
for (const f of ['ask.svelte.js', 'write.svelte.js', 'draft.svelte.js', 'guard.js', 'who.js']) cpSync(join(HERE, f), join(dir, 'settings', f));
cpSync(join(HERE, '../lib/adminUserChange.js'), join(dir, 'lib/adminUserChange.js'));
const W = globalThis.__w = { asked: [], answer: true, toasts: [], ui: { offline: false }, me: { kind: 'admin' }, reg: new Map(), restarts: 0, bad: [] };
put('lib/dialogs.js', 'export const uiConfirm = async (title, o) => { const w = globalThis.__w; w.asked.push({ title, ...o }); return typeof w.answer === "function" ? w.answer() : w.answer; };');
put('lib/toast.svelte.js', 'export const showToast = (text, kind = "ok") => globalThis.__w.toasts.push([text, kind]);');
put('lib/state.svelte.js', 'export const { ui, me } = globalThis.__w;');
put('lib/i18n.js', 'export const t = (s) => s; export const tr = (s) => s;');
put('settings/restart.svelte.js', 'export const loadPending = async () => { globalThis.__w.restarts++; }; export const pendingItems = () => globalThis.__w.pending || [];');
put('settings/adapters/index.js', `const { reg, bad } = globalThis.__w;
export const splitRef = (r) => { const i = r.indexOf('.'); return [r.slice(0, i), r.slice(i + 1)]; };
export const adapterOf = (r) => reg.get(splitRef(r)[0]);
export const cellOf = (r, at) => adapterOf(r)?.cell(splitRef(r)[1], at);
export const isLocal = (a, k) => (typeof a.local === 'function' ? a.local(k) : !!a.local);
export const viaServer = (a, k) => !isLocal(a, k) && !a.direct;
export const complain = (m) => bad.push(m);`);
const m = await import(pathToFileURL(join(dir, 'settings/write.svelte.js')).href);
const d = await import(pathToFileURL(join(dir, 'settings/draft.svelte.js')).href);
const A = await import(pathToFileURL(join(dir, 'settings/ask.svelte.js')).href);
const { setAsker, hold, leave } = await import(pathToFileURL(join(dir, 'settings/guard.js')).href);

/** 一个假的服务器端：server 是服务器上的值，seen 是界面上的；gate 让请求停住等放行 */
function remote(id, server, more = {}) {
  const seen = { ...server }, sent = [], waits = [];
  const a = { id, server, seen, sent, waits, hold: false, fail: null, load: async () => { Object.assign(seen, server); return true; },
    cell: (k, at) => { const key = at?.item ? `${k}:${at.item}` : k; return key in seen ? { value: seen[key], state: 'ok', load: a.state || 'ready' } : undefined; },
    async send(k, v, at) {
      const key = at?.item ? `${k}:${at.item}` : k;
      sent.push([key, v]);
      if (a.hold) await new Promise((r) => waits.push(r));
      if (a.fail) { const f = a.fail; a.fail = null; throw f; }
      server[key] = v; return { ok: true };
    },
    apply: (k, v, _r, at) => { seen[at?.item ? `${k}:${at.item}` : k] = v; }, ...more };
  W.reg.set(id, a);
  return a;
}
const http = (status, error) => Object.assign(new Error('HTTP ' + status), { status, body: { error } });
const tick = () => new Promise((r) => setImmediate(r));

test('保存中先画新值，旧值仍算数；成了才变', async () => {
  const a = remote('a', { x: false }); a.hold = true;
  const p = m.write('a.x', true);
  await tick();
  assert.deepEqual({ ...m.viewCell('a.x') }, { value: false, state: 'saving', load: 'ready', next: true });
  a.waits.shift()();
  assert.equal(await p, true);
  assert.deepEqual({ ...m.viewCell('a.x') }, { value: true, state: 'ok', load: 'ready' });
});

test('保存中又改：只认最后一次，前一次有了结果再发；兜回原值就不发', async () => {
  const a = remote('b', { x: 1 }); a.hold = true;
  const p = m.write('b.x', 2);
  await tick();
  assert.equal(await m.write('b.x', 3), undefined);
  assert.equal(await m.write('b.x', 4), undefined);
  assert.equal(m.viewCell('b.x').next, 4);
  a.waits.shift()(); await tick(); await tick();
  assert.deepEqual(a.sent, [['x', 2], ['x', 4]]);
  a.waits.shift()();
  assert.equal(await p, true);
  assert.equal(a.server.x, 4);

  const q = m.write('b.x', 5);
  await tick();
  await m.write('b.x', 9); await m.write('b.x', 5);
  a.waits.shift()();
  await q;
  assert.deepEqual(a.sent.slice(2), [['x', 5]]);
  assert.equal(m.viewCell('b.x').state, 'ok');
});

test('同一张列表里两项各占各的；整份名单一起交的互相挡住', async () => {
  const a = remote('c', { 'on:p': false, 'on:q': false }); a.hold = true;
  const all = [m.write('c.on', true, { item: 'p' }), m.write('c.on', true, { item: 'q' })];
  await tick();
  assert.equal(a.sent.length, 2);
  assert.equal(m.viewCell('c.on', { item: 'p' }).state, 'saving');
  a.waits.splice(0).forEach((f) => f());
  assert.deepEqual(await Promise.all(all), [true, true]);
  const one = m.write('c.on', false, { item: 'p' }, { whole: true });
  await tick();
  assert.equal(await m.write('c.on', false, { item: 'q' }, { whole: true }), false);
  assert.deepEqual([m.viewCell('c.on', { item: 'p' }).state, m.viewCell('c.on', { item: 'q' }).state], ['saving', 'ok'], '空心只画在正在写的那一项上');
  assert.equal(m.wholeBusy('c.on', { item: 'q' }), true, '别的项点不动');
  a.waits.shift()();
  await one;
  assert.equal(m.wholeBusy('c.on', { item: 'q' }), false);
  assert.equal(a.sent.length, 3);
});

test('整份名单里一项没写成：只有那一项说失败，重试改的还是它；别的项照常能写，失败的不会被冲掉', async () => {
  const a = remote('cw', { 'on:claude': true, 'on:codex': true, 'on:agy': false }), W1 = { whole: true };
  a.fail = http(403, '没有权限');
  assert.equal(await m.write('cw.on', false, { item: 'codex' }, W1), false);
  assert.deepEqual(['claude', 'codex', 'agy'].map((item) => m.viewCell('cw.on', { item }).state), ['ok', 'failed', 'ok']);
  m.retry('cw.on', { item: 'claude' }); await tick(); await tick();
  assert.equal(a.sent.length, 1, '没失败的那一项没有可重试的');
  assert.equal(await m.write('cw.on', true, { item: 'agy' }, W1), true);
  assert.equal(m.viewCell('cw.on', { item: 'codex' }).state, 'failed');
  m.retry('cw.on', { item: 'codex' }); await tick(); await tick(); await tick();
  assert.deepEqual(a.sent.at(-1), ['on:codex', false]);
  assert.deepEqual(a.server, { 'on:claude': true, 'on:codex': false, 'on:agy': true });
});

test('整份名单里有一项尚未核实：再写别的项之前先重读，读不到就不发，免得拿旧名单盖掉它', async () => {
  const a = remote('cu', { 'on:p': false, 'on:q': false }), load = a.load;
  a.fail = new TypeError('Failed to fetch'); a.load = async () => false;
  await m.write('cu.on', true, { item: 'p' }, { whole: true });
  assert.equal(m.viewCell('cu.on', { item: 'p' }).state, 'unverified');
  assert.equal(await m.write('cu.on', true, { item: 'q' }, { whole: true }), false);
  assert.equal(a.sent.length, 1); assert.equal(m.viewCell('cu.on', { item: 'q' }).state, 'failed');
  a.load = load; a.server['on:p'] = true;
  assert.equal(await m.write('cu.on', true, { item: 'q' }, { whole: true }), true);
  assert.deepEqual([a.seen['on:p'], m.viewCell('cu.on', { item: 'p' }).state], [true, 'ok']);
});

test('尚未核实的那一项自己再点、重读又没成：仍是尚未核实；重读成功之前别的项都不发，不会拿旧名单盖掉它', async () => {
  const a = remote('cv', { 'on:p': false, 'on:q': false }), load = a.load, st = (item) => m.viewCell('cv.on', { item }).state, whole = { whole: true };
  a.fail = new TypeError('Failed to fetch'); a.load = async () => false;
  await m.write('cv.on', true, { item: 'p' }, whole);
  a.server['on:p'] = true;   // 其实写成了，只是回应丢了
  assert.equal(await m.write('cv.on', true, { item: 'p' }, whole), false);
  assert.equal(await m.write('cv.on', true, { item: 'q' }, whole), false);
  assert.deepEqual([st('p'), st('q'), a.sent.length], ['unverified', 'failed', 1]);
  let reads = 0; a.load = () => { reads++; return load(); };
  a.send = async (k, v, at) => { a.sent.push([k, v, reads]); a.server[`${k}:${at.item}`] = v; return {}; };
  assert.equal(await m.write('cv.on', true, { item: 'q' }, whole), true);
  assert.equal(a.sent[1][2], 1, '先重读再发');
  assert.deepEqual([a.server['on:p'], st('p'), st('q')], [true, 'ok', 'ok']);
});

test('服务器拒绝：值不变，行上有原因，重试不再问一遍', async () => {
  const a = remote('d', { x: false }); W.asked.length = 0;
  const how = { confirm: { title: '开启？', yes: '开启' } };
  a.fail = http(403, '没有权限');
  assert.equal(await m.write('d.x', true, undefined, how), false);
  assert.deepEqual({ ...m.viewCell('d.x') }, { value: false, state: 'failed', load: 'ready', next: true, error: '没有权限' });
  m.retry('d.x'); await tick(); await tick();
  assert.equal(m.viewCell('d.x').value, true);
  assert.equal(m.viewCell('d.x').state, 'ok');
  assert.equal(W.asked.length, 1);
});

test('没拿到回应、重读也失败：尚未核实；重新读取以后以读到的为准', async (t) => {
  const a = remote('e', { x: false });
  const load = a.load;
  a.fail = new TypeError('Failed to fetch'); a.load = async () => false;
  assert.equal(await m.write('e.x', true), false);
  assert.equal(m.viewCell('e.x').state, 'unverified');
  a.load = load;
  await m.recheck('e.x');
  assert.equal(m.viewCell('e.x').state, 'ok');
  assert.equal(m.viewCell('e.x').value, false);
});

test('写没写成还不知道时又改回原值：照样再发，不能当成没事', async () => {
  const a = remote('er', { x: false }), load = a.load; a.hold = true;
  // 写进去了，回应丢了，重读也失败
  a.send = async (k, v) => { a.sent.push([k, v]); if (a.sent.length > 1) { a.server[k] = v; return {}; } await new Promise((r) => a.waits.push(r)); a.server[k] = v; a.load = async () => false; throw new TypeError('Failed to fetch'); };
  const p = m.write('er.x', true);
  await tick();
  assert.equal(await m.write('er.x', false), undefined);
  a.waits.shift()();
  assert.equal(await p, true);
  assert.deepEqual(a.sent, [['x', true], ['x', false]]);
  assert.equal(a.server.x, false);
  assert.equal(m.viewCell('er.x').state, 'ok');
  a.load = load;
});

test('服务器写成了、适配层没看懂回答：重读为准，不会一直停在正在保存', async () => {
  const a = remote('ap', { x: false }, { apply: () => { throw new Error('字段少了'); } });
  assert.equal(await m.write('ap.x', true), true);
  assert.deepEqual([m.viewCell('ap.x').value, m.viewCell('ap.x').state], [true, 'ok']);
  assert.match(W.bad.at(-1), /apply/);
  a.load = async () => false;
  assert.equal(await m.write('ap.x', false), false);
  assert.equal(m.viewCell('ap.x').state, 'unverified');
});

test('30 秒没有结果：仍在处理，占着不放；有了结果再更新', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = remote('f', { x: false }); a.hold = true;
  const p = m.write('f.x', true);
  await tick();
  t.mock.timers.tick(30_001);
  await tick(); await tick();
  assert.equal(m.viewCell('f.x').state, 'waiting');
  assert.equal(await m.write('f.x', false), undefined);
  a.waits.shift()(); await tick(); await tick();
  assert.deepEqual(a.sent, [['x', true], ['x', false]]);
  a.waits.shift()();
  await p;
  assert.equal(a.server.x, false);
  assert.equal(m.viewCell('f.x').state, 'ok');
});

test('要确认的：不答应不发；只在改成那几个值时问；问的时候再点没有第二个框', async () => {
  const a = remote('g', { x: false }); W.asked.length = 0;
  const how = { confirm: { title: '开启？', yes: '开启', on: [true] }, danger: true };
  W.answer = false;
  assert.equal(await m.write('g.x', true, undefined, how), false);
  assert.equal(a.sent.length, 0);
  assert.equal(W.asked[0].danger, false, '改一项随时能改回去，不用红底');
  let ok; W.answer = () => new Promise((r) => { ok = r; });
  const p = m.write('g.x', true, undefined, how);
  assert.equal(await m.write('g.x', true, undefined, how), false);
  assert.equal(W.asked.length, 2);
  ok(true); await p; W.answer = true;
  await m.write('g.x', false, undefined, how);
  assert.equal(W.asked.length, 2);
  assert.deepEqual(a.sent, [['x', true], ['x', false]]);
});

test('文案现算的问 ask()；标了要确认又没人给文案，宁可不改', async () => {
  const a = remote('h', { x: false }, { ask: (k, v) => (v ? { title: `要改 ${k}`, yes: '改', danger: true } : null) }); W.asked.length = 0;
  await m.write('h.x', true, undefined, { confirm: 'ask' });
  assert.equal(W.asked[0].title, '要改 x');
  await m.write('h.x', false, undefined, { confirm: 'ask' });
  assert.equal(W.asked.length, 1);
  delete a.ask;
  assert.equal(await m.write('h.x', true, undefined, { confirm: 'ask' }), false);
  assert.equal(a.sent.length, 2);
  assert.match(W.bad.at(-1), /没有 ask/);
});

test('断线、旧数据、被接管、没读到、不出现的都不许改；只存本机的断线照改', async () => {
  const a = remote('i', { x: false }), l = remote('j', { x: false }, { local: true });
  W.ui.offline = true;
  assert.equal(m.blocked('i.x'), 'stale');
  assert.equal(await m.write('i.x', true), false);
  l.send = async (k, v) => { l.seen[k] = v; return {}; };
  assert.equal(await m.write('j.x', true), true);
  assert.equal(l.seen.x, true);
  const c = remote('ij', { x: false }, { direct: true });
  assert.equal(m.blocked('ij.x'), '', '问的是桌面客户端，服务器断线不相干');
  assert.equal(await m.write('ij.x', true), true); assert.equal(c.server.x, true);
  c.state = 'failed'; assert.equal(m.blocked('ij.x'), 'stale', '客户端自己没答上来的照样停住');
  W.ui.offline = false;
  a.state = 'stale'; assert.equal(m.blocked('i.x'), 'stale'); a.state = 'ready';
  const cell = a.cell;
  a.cell = (...x) => ({ ...cell(...x), lock: { by: '平台' } }); assert.equal(m.blocked('i.x'), 'lock');
  a.cell = () => ({ value: undefined, state: 'ok', load: 'loading' }); assert.equal(m.blocked('i.x'), 'empty');
  a.cell = cell; a.visible = () => false; assert.equal(m.blocked('i.x'), 'none');
  assert.equal(a.sent.length, 0);
});

test('只存本机的没有中间态；没写成说原因，值停在原处', async () => {
  const l = remote('k', { x: false }, { local: true, send: async () => { throw new Error('存不进去'); } });
  assert.equal(await m.write('k.x', true), false);
  assert.deepEqual([m.viewCell('k.x').value, m.viewCell('k.x').state, m.viewCell('k.x').error], [false, 'failed', '存不进去']);
  m.forgetFailures();
  assert.equal(m.viewCell('k.x').state, 'ok');
  assert.ok(l);
});

test('会整页重载的先问未保存的改动', async () => {
  const l = remote('l', { lang: 'zh' }, { local: true, leaves: ['lang'], send: async (k, v) => { l.seen[k] = v; return {}; } });
  let answer = 'stay';
  const un = setAsker(async () => answer), off = hold({ dirty: () => true, save: () => true, discard() {}, until: 'close' });
  assert.equal(await m.write('l.lang', 'en'), false);
  assert.equal(l.seen.lang, 'zh');
  answer = 'discard';
  assert.equal(await m.write('l.lang', 'en'), true);
  off(); un();
});

test('恢复默认；要重启的写成了重取待生效清单', async () => {
  const a = remote('n', { x: 5 }, { describe: () => ({ type: 'number', def: 1 }), reset: async () => { a.server.x = 1; return {}; } });
  const before = W.restarts;
  assert.equal(await m.reset('n.x', undefined, { restart: true }), true);
  assert.equal(a.seen.x, 1);
  assert.equal(W.restarts, before + 1);
});

test('恢复默认没写成，重试发的还是恢复默认，不是写死的默认值', async () => {
  let n = 0;
  const a = remote('nr', { x: 5 }, { describe: () => ({ type: 'number', def: 1 }), reset: async () => { if (!n++) throw http(403, '不行'); a.server.x = 1; return {}; } });
  assert.equal(await m.reset('nr.x'), false);
  m.retry('nr.x'); await tick(); await tick(); await tick();
  assert.deepEqual([n, a.sent.length, a.seen.x], [2, 0, 1]);
});

test('动作：做着时再点不算，失败用提示条说', async () => {
  let go, n = 0;
  const a = remote('o', {}, { act: async (k) => { n++; if (k === 'bad') throw http(400, '做不了'); await new Promise((r) => { go = r; }); return { toast: '已发送' }; } });
  const p = m.act('o.run');
  await tick();
  assert.equal(m.acting('o.run'), true);
  assert.equal(await m.act('o.run'), null);
  go();
  assert.deepEqual(await p, { toast: '已发送' });
  assert.equal(n, 1);
  assert.equal(await m.act('o.bad'), null);
  assert.deepEqual(W.toasts, [['已发送', 'ok'], ['做不了', 'err']]);
  assert.ok(a);
});

/* —— 整表保存 —— */

const P = 'x/form', flush = async () => { for (let i = 0; i < 6; i++) await tick(); };
test('整表保存：保存期间接着填的留着，回来后不丢；改回原值也算没提交的改动', async () => {
  const a = remote('q', { day: 5, week: 9 }); a.hold = true;
  d.setDraft(P, 'q.day', undefined, 11); d.setDraft(P, 'q.week', undefined, 20);
  const p = d.saveDraft(P);
  await flush();
  d.setDraft(P, 'q.day', undefined, 22); d.setDraft(P, 'q.week', undefined, 9);
  a.waits.shift()(); await flush(); a.waits.shift()();
  assert.equal(await p, true);
  assert.deepEqual([a.server.day, d.draftOf(P, 'q.day')?.value, d.draftOf(P, 'q.week')?.value], [11, 22, 9]);
  assert.equal(d.draftCount(P), 2);
  a.hold = false;
  assert.equal(await d.saveDraft(P), true);
  assert.deepEqual([a.server.day, a.server.week, d.draftCount(P)], [22, 9, 0]);
});

test('整表保存的行写了确认：保存前逐项问，不答应一个都不发；没存成再点保存不重问；要重启的重取待生效清单', async () => {
  const a = remote('qc', { reg: false, n: 1 }); W.asked.length = 0;
  const how = { confirm: { title: '开放注册？', yes: '开放', on: [true] }, danger: true, restart: true };
  d.setDraft(P, 'qc.n', undefined, 2); d.setDraft(P, 'qc.reg', undefined, true, how);
  assert.equal(W.asked.length, 0, '填的时候不问');
  W.answer = false;
  assert.equal(await d.saveDraft(P), false);
  assert.deepEqual([a.sent.length, W.asked.length, d.draftCount(P), d.draftError(P)], [0, 1, 2, '']);
  W.answer = true; a.fail = http(403, '不行');
  assert.equal(await d.saveDraft(P), false);
  assert.deepEqual([W.asked.length, d.draftError(P)], [2, '不行']);
  const before = W.restarts;
  assert.equal(await d.saveDraft(P), true);
  assert.deepEqual([W.asked.length, a.server.reg, W.restarts], [2, true, before + 1]);
});

test('整表保存：适配层没看懂回答时重读为准', async () => {
  const a = remote('qa', { n: 1 }, { apply: () => { throw new Error('x'); } });
  d.setDraft(P, 'qa.n', undefined, 3);
  assert.equal(await d.saveDraft(P), true);
  assert.deepEqual([a.seen.n, d.draftCount(P)], [3, 0]);
});

test('换了账号：上一个人的草稿看不到、不问、不会以新身份提交', async () => {
  const a = remote('qw', { n: 1 });
  W.me.uid = 'u1'; d.setDraft(P, 'qw.n', undefined, 5);
  let asked = 0;
  const un = setAsker(async () => { asked++; return 'save'; }), off = d.guardDrafts();
  W.me.uid = 'u2';
  assert.deepEqual([d.draftCount(P), d.draftOf(P, 'qw.n')], [0, undefined]);
  assert.equal(await leave('close'), true);
  assert.deepEqual([asked, a.sent.length], [0, 0]);
  d.dropForeign(); W.me.uid = 'u1';
  assert.equal(d.draftCount(P), 0);
  delete W.me.uid; off(); un();
});

test('整表保存结果不明时改回原值：草稿和说明都留着，能再发一次', async () => {
  const a = remote('qu', { n: 5 }), load = a.load;
  a.send = async (k, v) => { a.sent.push([k, v]); a.server[k] = v; if (a.sent.length === 1) throw new TypeError('Failed to fetch'); return {}; };
  a.load = async () => false;
  d.setDraft(P, 'qu.n', undefined, 11);
  assert.equal(await d.saveDraft(P), false);
  d.setDraft(P, 'qu.n', undefined, 5);
  assert.deepEqual([d.draftCount(P), d.draftOf(P, 'qu.n')?.value, d.draftError(P)], [1, 5, '尚未核实是否已保存，请重试']);
  a.load = load;
  assert.equal(await d.saveDraft(P), true);
  assert.deepEqual([a.sent, a.server.n, d.draftCount(P)], [[['n', 11], ['n', 5]], 5, 0]);
  d.setDraft(P, 'qu.n', undefined, 6); d.setDraft(P, 'qu.n', undefined, 5);
  assert.equal(d.draftCount(P), 0, '核实以后改回原值又不算改动了');
});

test('整表保存结果不明时放弃：重读一遍，不留着可能已经过时的旧值', async () => {
  const a = remote('qd', { n: 5 }), load = a.load;
  a.send = async (k, v) => { a.server[k] = v; throw new TypeError('Failed to fetch'); }; a.load = async () => false;
  d.setDraft(P, 'qd.n', undefined, 11); await d.saveDraft(P);
  a.load = load; d.discardDraft(P); await flush();
  assert.deepEqual([a.seen.n, d.draftCount(P), d.draftError(P)], [11, 0, '']);
});

test('整表保存 30 秒没有结果：不放开，写仍在处理，期间改的留在草稿里；有了结果再放开', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = remote('qs', { n: 5 }), b = remote('qs2', { n: 1 }); a.hold = true;
  d.setDraft(P, 'qs.n', undefined, 11);
  const p = d.saveDraft(P);
  await flush(); t.mock.timers.tick(30_001); await flush();
  assert.equal(d.draftBusy(P), true);
  assert.equal(d.draftWaiting(P), true);
  d.setDraft(P, 'qs.n', undefined, 7);
  assert.equal(await d.saveDraft(P), false);
  assert.equal(a.sent.length, 1, '前一次随时可能生效，不能再发');
  d.setDraft('x/other', 'qs2.n', undefined, 2);
  assert.equal(await d.saveDraft('x/other'), true, '别的页不受它拖累');
  assert.equal(b.server.n, 2);
  a.waits.shift()();
  assert.equal(await p, true);
  assert.deepEqual([d.draftBusy(P), d.draftWaiting(P), a.seen.n, d.draftOf(P, 'qs.n')?.value], [false, false, 11, 7]);
  a.hold = false;
  assert.equal(await d.saveDraft(P), true);
  assert.deepEqual([a.server.n, a.seen.n, d.draftCount(P)], [7, 7, 0]);
});

test('整表保存到一半换了账号：剩下的不发，也不把上一个人的结果说给下一个人', async () => {
  const a = remote('qx', { n: 1, w: 1 }), b = remote('qy', { n: 1 }); a.hold = true;
  W.me.uid = 'u1';
  d.setDraft(P, 'qx.n', undefined, 2); d.setDraft(P, 'qx.w', undefined, 2); d.setDraft(P, 'qy.n', undefined, 2);
  const p = d.saveDraft(P);
  await flush();
  W.me.uid = 'u2'; d.dropForeign();
  a.hold = false; a.waits.shift()();
  assert.equal(await p, false);
  assert.deepEqual([a.sent, b.sent, d.draftError(P), d.draftBusy(P)], [[['n', 2]], [], '', false]);
  delete W.me.uid;
});

test('逐项发时前面的成了、后面的被拒：成了的从草稿里去掉，要重启的重取待生效清单', async () => {
  const a = remote('qp', { x: 1, y: 1 }), send = a.send, before = W.restarts;
  a.send = async (k, v) => { if (k === 'y') throw http(400, '不行'); return send(k, v); };
  d.setDraft(P, 'qp.x', undefined, 2, { restart: true }); d.setDraft(P, 'qp.y', undefined, 2);
  assert.equal(await d.saveDraft(P), false);
  assert.deepEqual([d.draftCount(P), d.draftOf(P, 'qp.x'), d.draftOf(P, 'qp.y')?.value, d.draftError(P), W.restarts], [1, undefined, 2, '不行', before + 1]);
  d.discardDraft(P);
});

test('适配层没写 apply：保存期间改回原值不当成没改，等重读回来再比', async () => {
  const a = remote('qn', { n: 5 }, { apply: undefined }), load = a.load; a.hold = true;
  a.load = async () => { await tick(); return load(); };
  d.setDraft(P, 'qn.n', undefined, 11);
  const p = d.saveDraft(P);
  await flush();
  d.setDraft(P, 'qn.n', undefined, 5);
  a.waits.shift()();
  assert.equal(await p, true);
  assert.deepEqual([a.server.n, d.draftOf(P, 'qn.n')?.value], [11, 5]);
  d.discardDraft(P);
});

test('外壳开着时在那一行下面问：答应、取消、那一行没了、看不见的那一行不算', async () => {
  const a = remote('q', { x: false }); const how = { confirm: { title: '开启？', yes: '开启', on: [true] } }; W.asked.length = 0;
  const off = A.openAsks(), k = m.keyOf('q.x'), row = { live: () => true }, hidden = { live: () => false };
  const drop = A.hostAsk(k, row), dropHidden = A.hostAsk(k, hidden);
  // 确认的内容先叫 onclose 再叫 fn（look/AskBody）
  const yes = () => { const ask = A.askOf(row); A.closeAsk(); ask.fn(0); };
  let p = m.write('q.x', true, undefined, how); await tick();
  assert.equal(A.askOf(row)?.q, '开启？'); assert.equal(A.askOf(hidden), null); assert.equal(A.looseAsk(), null);
  A.closeAsk(); assert.equal(await p, false); assert.equal(a.sent.length, 0, '取消就不发');
  p = m.write('q.x', true, undefined, how); await tick(); yes(); assert.equal(await p, true); assert.deepEqual(a.sent, [['x', true]]);
  await m.write('q.x', false, undefined, how);
  p = m.write('q.x', true, undefined, how); await tick(); drop(); assert.equal(await p, false, '那一行没了，当作没答应');
  p = m.write('q.x', true, undefined, how); await tick(); assert.equal(A.looseAsk()?.q, '开启？', '没有行认领，外壳来画'); off(); assert.equal(await p, false, '外壳没了');
  dropHidden(); assert.equal(W.asked.length, 0, '没有用全局的确认框');
  assert.equal(await m.write('q.x', true, undefined, how), true); assert.equal(W.asked.length, 1, '没有外壳时用全局的');
});

test('动作没做成：在行上点的写在行上，别处点的用提示条；再点一次就清掉', async () => {
  let bad = true; W.toasts.length = 0; W.reg.set('act', { id: 'act', cell: () => undefined, load: async () => true, async act() { if (bad) throw new Error('做不了'); } });
  await m.act('act.go', undefined, { inline: true }); assert.equal(m.broke('act.go'), '做不了'); assert.equal(W.toasts.length, 0);
  await m.act('act.go'); assert.deepEqual(W.toasts, [['做不了', 'err']]);
  bad = false; await m.act('act.go', undefined, { inline: true }); assert.equal(m.broke('act.go'), '');
});

test('改好了要重启才生效的，标到没有待生效的为止', async () => {
  remote('rs', { x: 1 }); W.pending = ['端口'];
  await m.write('rs.x', 2, undefined, { restart: true }); await tick(); assert.equal(m.waitsRestart('rs.x'), true);
  W.pending = []; assert.equal(m.waitsRestart('rs.x'), false);
});
