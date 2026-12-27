// 代发：没发到的字不能丢，发到了的不能再塞回输入框
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'proxy-chat-test-')); after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, src) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), src); };
const copy = (f, from) => { mkdirSync(join(dir, f, '..'), { recursive: true }); cpSync(fileURLToPath(new URL(from, import.meta.url)), join(dir, f)); };
put('package.json', '{"type":"module"}');
globalThis.$state = (v) => v;
put('lib/api.js', 'export const api = {}; export const authHeaders = (h) => h;');
put('lib/server.js', 'export const apiUrl = (p) => p;');
put('lib/state.svelte.js', "export const me = { kind: 'admin' };");
put('lib/i18n.js', "export const t = (s, v = {}) => s.replace(/\\{(\\w+)\\}/g, (_, k) => v[k]); export const tr = (s) => s;");
put('lib/serverAdmin.svelte.js', "export const genRunning = () => false; export const pumpSSE = async (r, on) => { for (const e of r.events || []) on(e); if (r.cut) throw new TypeError('断开'); };");
put('settings/state/reason.js', 'export const reasonOf = (e) => e.message;');
put('settings/state/server.svelte.js', 'export const active = { value: null, read: async () => true };');
copy('lib/adminUserChange.js', '../../lib/adminUserChange.js');
copy('settings/who.js', '../who.js');
for (const f of ['proxyDrafts.js', 'proxy-chat.svelte.js']) copy('settings/state/' + f, './' + f);
const { createChat } = await import(pathToFileURL(join(dir, 'settings/state/proxy-chat.svelte.js')).href);
/** 发一句，等的时候再写 meanwhile @param {() => any} answer 服务器怎么答 */
async function send(answer, meanwhile = '') {
  const c = createChat('u1', '');
  c.text = '第一句';
  globalThis.fetch = async () => answer();
  const p = c.send();
  assert.equal(c.text, ''); c.text = meanwhile;
  await p;
  return { text: c.text, msgs: c.msgs.map((m) => m.text), fail: c.fail };
}
const ok = (x) => ({ ok: true, ...x });

test('没连上：字还回输入框，正文里不留，说明可能已经发出', async () => {
  const r = await send(() => { throw new TypeError('断开'); });
  assert.deepEqual([r.text, r.msgs], ['第一句', []]); assert.match(r.fail, /可能已经发出/);
});
test('等的时候又写了一句：两句都在，先发的在前', async () => {
  assert.equal((await send(() => { throw new TypeError('断开'); }, '第二句')).text, '第一句\n第二句');
});
test('以 200 回来、一条消息都没有（代理的登录页）：算没发到', async () => {
  const r = await send(() => ok({ events: [] }));
  assert.deepEqual([r.text, r.msgs], ['第一句', []]); assert.match(r.fail, /可能已经发出/);
});
test('服务器收下以后才断的：留在正文里，不塞回输入框', async () => {
  const r = await send(() => ok({ events: [{ type: 'session', sessionId: 's1' }, { type: 'text', text: '好' }], cut: true }));
  assert.deepEqual([r.text, r.msgs], ['', ['第一句', '好']]);
});
test('第一条就是报错（额度用完、会话正在后台工作）：没收下，字还回来，写服务器给的原因', async () => {
  for (const events of [[{ type: 'error', message: '额度已用完' }], [{ type: 'error', message: '额度已用完' }, { type: 'done' }]]) {
    assert.deepEqual(await send(() => ok({ events })), { text: '第一句', msgs: [], fail: '额度已用完' });
  }
});
test('跑到一半才报错：正文留着', async () => {
  const r = await send(() => ok({ events: [{ type: 'session', sessionId: 's1' }, { type: 'error', message: '坏了' }] }));
  assert.deepEqual([r.text, r.msgs, r.fail], ['', ['第一句'], '坏了']);
});
