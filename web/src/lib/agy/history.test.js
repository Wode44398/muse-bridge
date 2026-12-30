// 分页历史的合并与往前翻页。history.svelte.js 用 svelte 编译器编成客户端模块真跑，接口与界面状态换成桩；
// 做法同 fleet/data/store.test.js。
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { normalizeHistoryMessages } from './logic.js';
import { mergeTail } from './history-logic.js';

const here = dirname(fileURLToPath(import.meta.url));
const svelte = dirname(createRequire(join(here, '../../../package.json')).resolve('svelte/package.json'));
const href = (...p) => pathToFileURL(join(...p)).href;
const { compileModule } = await import(href(svelte, 'src/compiler/index.js'));
const dir = mkdtempSync(join(tmpdir(), 'agy-history-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
writeFileSync(join(dir, 'i18n.js'), 'export const t = (s) => s; export const tr = (s) => s || "";');
writeFileSync(join(dir, 'api.js'), 'export const AGY_PAGE_SIZE = 80; export const agyApi = {};');
const stub = { './api.js': href(dir, 'api.js'), '../i18n.js': href(dir, 'i18n.js') };
writeFileSync(join(dir, 'history.js'), compileModule(readFileSync(join(here, 'history.svelte.js'), 'utf8'), { filename: 'history.svelte.js', generate: 'client' }).js.code
  .replace(/from\s+['"]svelte\/internal\/client['"]/g, `from '${href(svelte, 'src/internal/client/index.js')}'`)
  .replace(/from\s+['"](\.\.?\/[^'"]+)['"]/g, (_, p) => `from '${stub[p] || href(here, p)}'`)
  .replace(/import\s+['"]svelte\/internal\/[\w/-]+['"];?/g, ''));
const h = await import(href(dir, 'history.js'));
const { agyApi } = await import(href(dir, 'api.js'));

// —— 假服务端：一条 n 条消息的会话，一问一答 ——
const raw = (n, tag = '问') => Array.from({ length: n }, (_, i) => (i % 2 ? { role: 'assistant', text: `答${i}`, status: 'completed' } : { role: 'user', text: `${tag}${i}` }));
const keyOf = (m) => `${m.role}:${m.text}`;
const slice = (list, from, to = list.length) => ({ messages: list.slice(from, to), start: from, total: list.length, truncated: from > 0, headKey: keyOf(list[from]) });
const refuse = (status, code) => Object.assign(new Error('对话内容已更新'), { status, body: { error: '对话内容已更新', code } });
const his = () => agy.messages.map((m) => m.hi);

let agy;
let server;
let calls;
let refetched;
beforeEach(() => {
  agy = { sessionId: 's1', cwd: '', busy: false, messages: [] };
  server = raw(200);
  calls = [];
  refetched = 0;
  h.bindAgyHistory({ agy, refetchTail: async (sid) => { refetched++; h.landAgyHistory(sid, slice(server, server.length - 10), { alone: true }); } });
  h.resetAgyHistory();
  agyApi.sessionPage = async ({ before, limit, at }) => {
    calls.push(before);
    if (before < server.length && keyOf(server[before]) !== at) throw refuse(409, 'history_changed');
    return slice(server, Math.max(0, before - limit), before);
  };
});
const land = (from, opts) => h.landAgyHistory('s1', slice(server, from), opts);

test('历史消息的 id 按绝对下标起，翻页前后同一条的 id 不变', () => {
  const all = normalizeHistoryMessages(raw(6), 's');
  const tail = normalizeHistoryMessages(raw(6).slice(2), 's', 2);
  assert.deepEqual(tail.map((m) => [m.id, m.hi]), all.slice(2).map((m) => [m.id, m.hi]));
  const tool = normalizeHistoryMessages([{ role: 'assistant', blocks: [{ type: 'tool', tool: { name: 'x', status: 'completed', clipped: { output: 9 }, diffStat: { added: 1, removed: 0 } } }] }], 's', 7)[0].blocks[0];
  assert.equal(tool.toolCallId, 'hist-tool-7-0');
  assert.deepEqual([tool.tool.clipped, tool.tool.diffStat], [{ output: 9 }, { added: 1, removed: 0 }]);
});

test('合并尾页：接得上就留下更早的，断开、对不上、下标错位都只用新尾页', () => {
  const norm = (list, from, to) => normalizeHistoryMessages(list.slice(from, to), 's', from);
  const list = raw(20);
  const ids = (l) => l.map((m) => m.hi);
  assert.deepEqual(ids(mergeTail(norm(list, 4, 16), norm(list, 10, 20), 10)), ids(norm(list, 4, 20)));
  // 中间隔着没见过的
  assert.deepEqual(ids(mergeTail(norm(list, 0, 8), norm(list, 10, 20), 10)), ids(norm(list, 10, 20)));
  // 首尾相接、没有共同的一条可核对
  assert.equal(mergeTail(norm(list, 0, 10), norm(list, 10, 20), 10).length, 10);
  // 重叠那条内容不同
  assert.equal(mergeTail(norm(raw(20, '另一句'), 4, 16), norm(list, 10, 20), 10).length, 10);
  // 同一条会话在跑与空闲时下标差 1
  const shifted = [{ role: 'user', text: '' }, ...list];
  assert.equal(mergeTail(norm(shifted, 4, 16), norm(list, 10, 20), 10).length, 10);
  // 本机刚跑出来的那一轮没有下标，由新尾页取代
  const live = [...norm(list, 4, 18), { id: 'u-1', role: 'user', text: '问18' }, { id: 'a-1', role: 'assistant', md: '答19' }];
  assert.deepEqual(mergeTail(live, norm(list, 10, 20), 10).map((m) => m.id), norm(list, 4, 20).map((m) => m.id));
  // 会话变短
  assert.equal(mergeTail(norm(list, 4, 20), norm(list, 0, 6), 0).length, 6);
});

test('往前翻页：各页接起来无缺无重，到头为止', async () => {
  land(120);
  assert.deepEqual([h.agyHistory.start, h.agyHistory.total], [120, 200]);
  assert.equal(await h.loadOlderAgyMessages(), true);
  assert.equal(await h.loadOlderAgyMessages(), true);
  assert.deepEqual(his(), Array.from({ length: 200 }, (_, i) => i));
  assert.equal(await h.loadOlderAgyMessages(), false);
  assert.deepEqual(calls, [120, 40]);
});

test('同时点两次只发一个请求', async () => {
  land(120);
  await Promise.all([h.loadOlderAgyMessages(), h.loadOlderAgyMessages()]);
  assert.deepEqual(calls, [120]);
  assert.equal(agy.messages.length, 160);
});

test('翻过页之后指纹仍作数；屏幕内容变过的不会被重新登记成有效', async () => {
  land(120);
  h.noteViewFp('s1', 'fp1');
  await h.loadOlderAgyMessages();
  assert.equal(h.currentViewFp('s1'), 'fp1');
  agy.messages.push({ id: 'u-1', role: 'user', text: '新的一句' });
  await h.loadOlderAgyMessages();
  assert.equal(h.currentViewFp('s1'), '');
});

test('对账落地：内容没变就不换数组，也不丢已翻出来的更早的消息', async () => {
  land(120);
  await h.loadOlderAgyMessages();
  const before = agy.messages;
  land(120);
  assert.equal(agy.messages, before);
  assert.equal(h.agyHistory.start, 40);
  server = [...server, { role: 'user', text: '再问' }, { role: 'assistant', text: '再答' }];
  land(122);
  assert.deepEqual([agy.messages.length, h.agyHistory.start, h.agyHistory.total], [162, 40, 202]);
  // 起点还是翻出来的那一条，接着往前翻不会因为身份不符被拒
  assert.equal(await h.loadOlderAgyMessages(), true);
  assert.deepEqual([h.agyHistory.start, refetched], [0, 0]);
});

test('本机跑完的一轮与服务端内容相同时只补下标，不整列重排', () => {
  land(190);
  agy.messages.push({ id: 'u-1', role: 'user', text: '问200', atts: [] }, { id: 'a-1', role: 'assistant', status: 'done', md: '答201', thinking: '', blocks: [{}], attachments: [] });
  server = raw(202);
  const before = agy.messages;
  land(190);
  assert.equal(agy.messages, before);
  assert.deepEqual(agy.messages.slice(-2).map((m) => [m.id, m.hi]), [['u-1', 200], ['a-1', 201]]);
});

test('切走或重新载入后才到的那一页作废', async () => {
  land(120);
  let go;
  const real = agyApi.sessionPage;
  agyApi.sessionPage = async (q) => { await new Promise((r) => { go = r; }); return real(q); };
  const p = h.loadOlderAgyMessages();
  agy.sessionId = 's2';
  agy.messages = [];
  h.resetAgyHistory();
  h.landAgyHistory('s2', slice(raw(50, '别的会话'), 30));
  assert.equal(h.agyHistory.loading, false);
  go();
  assert.equal(await p, false);
  assert.deepEqual([agy.messages.length, h.agyHistory.start], [20, 30]);
});

test('旧服务端不带分页字段：当作整条会话，不出加载入口', async () => {
  h.landAgyHistory('s1', { messages: raw(100) });
  assert.deepEqual([h.agyHistory.start, h.agyHistory.total, agy.messages.length], [0, 100, 100]);
  assert.equal(await h.loadOlderAgyMessages(), false);
  assert.deepEqual(calls, []);
});

test('内容在服务端变过：空闲时换成新的尾页再翻一次；在跑时只报失败', async () => {
  land(120);
  server = raw(180, '改写过的问');
  assert.equal(await h.loadOlderAgyMessages(), true);
  assert.equal(refetched, 1);
  assert.deepEqual([h.agyHistory.start, h.agyHistory.error, agy.messages.length], [90, '', 90]);
  server = raw(180, '又改写');
  agy.busy = true;
  assert.equal(await h.loadOlderAgyMessages(), false);
  assert.deepEqual([refetched, h.agyHistory.error, agy.messages.length], [1, '对话内容已更新', 90]);
});

test('加载失败可以重试，返回的页与现有内容接不上时不硬接', async () => {
  land(120);
  const real = agyApi.sessionPage;
  agyApi.sessionPage = async () => { throw new Error('断网'); };
  assert.equal(await h.loadOlderAgyMessages(), false);
  assert.deepEqual([h.agyHistory.error, h.agyHistory.loading], ['断网', false]);
  agyApi.sessionPage = async () => slice(server, 20, 100);
  assert.equal(await h.loadOlderAgyMessages(), false);
  assert.equal(agy.messages.length, 80);
  agyApi.sessionPage = real;
  assert.equal(await h.loadOlderAgyMessages(), true);
  assert.equal(h.agyHistory.error, '');
});

test('一直加载到指定的那一条', async () => {
  server = raw(400);
  land(320);
  assert.equal(await h.loadAgyMessagesUntil(100), true);
  assert.equal(h.agyHistory.start, 80);
  assert.equal(await h.loadAgyMessagesUntil(100), true);
  assert.deepEqual(calls, [320, 240, 160]);
});

test('取回工具全文后就地替换并去掉截断标记', async () => {
  const tool = { toolCallId: 't1', args: { a: '短' }, output: '短', diffs: [], clipped: { output: 99 } };
  agyApi.sessionTool = async (q) => { calls.push(q); return { tool: { toolCallId: 't1', args: { a: '长长' }, output: '长长长', diffs: [{ path: 'x' }], command: '' }, partial: false }; };
  await h.loadAgyToolFull({ hi: 7 }, tool);
  assert.deepEqual(calls, [{ id: 's1', cwd: '', toolCallId: 't1', i: 7 }]);
  assert.deepEqual([tool.output, tool.args, tool.diffs.length, tool.clipped], ['长长长', { a: '长长' }, 1, undefined]);
});

test('取回全文后按全文显示；服务端也没给全的要标出来', async () => {
  const tool = { toolCallId: 't1', output: '短', diffs: [], clipped: { output: 99 } };
  agyApi.sessionTool = async () => ({ tool: { toolCallId: 't1', args: null, output: '很长', diffs: [], command: '' }, partial: true });
  await h.loadAgyToolFull({ hi: 7 }, tool);
  assert.deepEqual([tool.whole, tool.partial], [true, true]);
});

// —— 没载入的那一段的活动概要 ——
const step = (i) => ({ i, role: 'assistant', status: 'completed', blocks: [{ type: 'tool', tool: { toolCallId: `t${i}`, name: 'run_command', status: 'completed' } }] });
const outline = (fail) => {
  const asked = [];
  agyApi.sessionOutline = async (q) => {
    asked.push(q);
    if (fail?.()) throw fail();
    return { messages: Array.from({ length: q.before }, (_, i) => i).filter((i) => i % 2).map(step), start: 0, total: server.length };
  };
  return asked;
};
const olderHis = () => h.agyOlderSteps().map((m) => m.hi);

test('活动概要：只取没载入的那一段，往前翻页后自动让位，不重复取', async () => {
  const asked = outline();
  land(120);
  await Promise.all([h.ensureAgyOutline(), h.ensureAgyOutline()]);
  assert.deepEqual(asked, [{ id: 's1', cwd: '', before: 120 }]);
  assert.equal(olderHis().length, 60);
  assert.equal(h.agyOlderSteps()[0].toolsById.t1.name, 'run_command');
  await h.loadOlderAgyMessages();
  assert.deepEqual([olderHis().length, olderHis().at(-1)], [20, 39]);
  await h.ensureAgyOutline();
  assert.equal(asked.length, 1);
});

test('活动概要：全部已载入时不取；尾页往后挪了再取一次；换会话清空', async () => {
  const asked = outline();
  land(0);
  await h.ensureAgyOutline();
  assert.equal(asked.length, 0);
  h.resetAgyHistory();
  agy.messages = [];
  land(120);
  await h.ensureAgyOutline();
  server = raw(240);
  h.landAgyHistory('s1', slice(server, 160), { alone: true });
  await h.ensureAgyOutline();
  assert.deepEqual(asked.map((q) => q.before), [120, 160]);
  assert.equal(olderHis().length, 80);
  h.resetAgyHistory();
  assert.deepEqual(h.agyOlderSteps(), []);
});

test('活动概要：失败只记下来不反复请求，可以手动再取；旧服务端没有这个接口时不报错', async () => {
  let err = Object.assign(new Error('断网'), { status: 0 });
  const asked = outline(() => err);
  land(120);
  await h.ensureAgyOutline();
  await h.ensureAgyOutline();
  assert.deepEqual([asked.length, h.agyOutline.error, h.agyOutline.loading], [1, '断网', false]);
  err = null;
  await h.ensureAgyOutline(true);
  assert.deepEqual([asked.length, h.agyOutline.error, olderHis().length], [2, '', 60]);

  h.resetAgyHistory();
  agy.messages = [];
  land(120);
  err = Object.assign(new Error('not found'), { status: 404, body: { error: 'not found' } });
  await h.ensureAgyOutline();
  assert.equal(h.agyOutline.error, '');
});

test('活动概要：切走之后才到的作废', async () => {
  land(120);
  let go;
  agyApi.sessionOutline = async () => { await new Promise((r) => { go = r; }); return { messages: [step(1)], start: 0, total: 200 }; };
  const p = h.ensureAgyOutline();
  h.resetAgyHistory();
  agy.sessionId = 's2';
  agy.messages = [];
  h.landAgyHistory('s2', slice(raw(50, '别的会话'), 30));
  go();
  await p;
  assert.deepEqual(h.agyOlderSteps(), []);
});
