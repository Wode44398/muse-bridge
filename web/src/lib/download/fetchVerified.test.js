import test from 'node:test';
import assert from 'node:assert/strict';
import { DownloadError, fetchVerified } from './fetchVerified.js';

const DATA = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7 + (i >> 5)) & 255);
const OTHER = DATA.map((b) => b ^ 255);

/**
 * 假服务端：按 Range / If-Range 回应，每次请求可以单独改写行为。
 * plan[i]（或 plan(i, req)）：{ cut: 发够多少字节就断, how: 'end' 正常结束 | 'error' 报错 | 'hang' 挂住,
 *   status, headers, fail: fetch 直接抛错, data, etag, ignoreRange, start: 谎报起点 }
 */
function server({ data = DATA, etag = '"a-1"', plan = [], acceptRange = true, lengthHeader = true } = {}) {
  const reqs = [];
  const fetchImpl = async (url, init) => {
    const headers = new Headers(init.headers);
    const i = reqs.length;
    const p = (typeof plan === 'function' ? plan(i) : plan[i]) || {};
    reqs.push({ range: headers.get('range'), ifRange: headers.get('if-range'), signal: init.signal, init, headers });
    if (p.fail) throw new TypeError('Failed to fetch');
    if (p.noAnswer) return new Promise(() => {});
    const body = p.data || data, tag = p.etag === undefined ? etag : p.etag;
    if (p.status) return new Response('x', { status: p.status, headers: p.headers });
    const m = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range') || '');
    const out = new Headers(p.headers);
    if (tag) out.set('ETag', tag);
    const ir = headers.get('if-range');
    const ranged = acceptRange && !p.ignoreRange && m && (!ir || (ir === tag && !tag.startsWith('W/')));
    let from = 0, to = body.length, status = 200;
    if (ranged) {
      from = Number(m[1]); to = Math.min(body.length, Number(m[2]) + 1);
      if (from >= body.length) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${body.length}`, ...(tag ? { ETag: tag } : {}) } });
      out.set('Content-Range', `bytes ${p.start ?? from}-${to - 1}/${body.length}`);
      status = 206;
    }
    if (lengthHeader && !p.noLength) out.set('Content-Length', String(to - from));
    const send = body.subarray(from, to);
    let pos = 0;
    const stream = new ReadableStream({
      pull(c) {
        const stop = p.cut == null ? send.length : Math.min(p.cut, send.length);
        if (pos < stop) { const n = Math.min(64, stop - pos); c.enqueue(send.slice(pos, pos + n)); pos += n; return undefined; }
        if (pos >= send.length || p.how === 'end') { c.close(); return undefined; }
        if (p.how === 'hang') return new Promise(() => {});   // 连接还在，就是不再来字节
        c.error(new TypeError('network error'));
        return undefined;
      },
    });
    return new Response(stream, { status, headers: out });
  };
  return { fetchImpl, reqs };
}

const run = (s, opts = {}) => {
  const waits = [];
  return fetchVerified({ url: '/api/file?path=a.bin&dl=1', fetchImpl: s.fetchImpl, segment: 256, stallMs: 40, sleep: async (ms) => { waits.push(ms); }, ...opts })
    .then((r) => ({ ...r, waits }), (e) => { e.waits = waits; throw e; });
};
const bytes = async (r) => new Uint8Array(await r.blob.arrayBuffer());
const code = (c, extra = {}) => (e) => { assert.ok(e instanceof DownloadError, String(e?.stack || e)); assert.equal(e.code, c); for (const k in extra) assert.equal(e[k], extra[k], k); return true; };

test('逐段取完整个文件，第二段起带 If-Range', async () => {
  const s = server();
  const r = await run(s);
  assert.deepEqual(await bytes(r), DATA);
  assert.equal(r.total, 1000);
  assert.deepEqual(s.reqs.map((q) => q.range), ['bytes=0-255', 'bytes=256-511', 'bytes=512-767', 'bytes=768-1023']);
  assert.deepEqual(s.reqs.map((q) => q.ifRange), [null, '"a-1"', '"a-1"', '"a-1"']);
  assert.equal(s.reqs[0].init.cache, 'no-store');
});

test('流在半路正常结束，不当成下载完成，从断点续上', async () => {
  const s = server({ plan: [{ cut: 100, how: 'end' }] });
  const r = await run(s);
  assert.deepEqual(await bytes(r), DATA);
  assert.equal(s.reqs[1].range, 'bytes=100-355');
});

test('整份应答在半路正常结束，同样不算完成', async () => {
  const s = server({ acceptRange: false, plan: [{ cut: 300, how: 'end' }] });
  assert.deepEqual(await bytes(await run(s)), DATA);
});

test('反复断线但每次都有新字节，不因断线次数多而放弃', async () => {
  const s = server({ plan: (i) => (i < 14 ? { cut: 64, how: 'error' } : null) });
  const r = await run(s);
  assert.deepEqual(await bytes(r), DATA);
  assert.ok(r.waits.length >= 14);
  assert.ok(r.waits.every((ms) => ms === 1000), '有进展时等待时间不累加');
});

test('连续没有新字节：按 1、2、4、8、15、15 秒重试后放弃，报出已收与总长', async () => {
  const s = server({ plan: (i) => (i === 0 ? { cut: 128, how: 'error' } : { fail: true }) });
  await assert.rejects(run(s), (e) => { code('interrupted', { got: 128, total: 1000 })(e); assert.deepEqual(e.waits, [1000, 2000, 4000, 8000, 15000, 15000]); return true; });
  assert.equal(s.reqs.length, 7);
});

test('连接挂住、不断开：到时限就掐断那条连接，再从断点续', async () => {
  const s = server({ plan: [{ cut: 128, how: 'hang' }, { noAnswer: true }] });
  let retries = 0;
  const r = await run(s, { onRetry: () => { retries++; } });
  assert.deepEqual(await bytes(r), DATA);
  assert.equal(retries, 2);
  assert.ok(s.reqs[0].signal.aborted && s.reqs[1].signal.aborted, '挂住的连接要真的中止');
  assert.equal(s.reqs[2].range, 'bytes=128-383');
});

test('下载途中文件被替换：不拼接两份内容，清空后整份重来一次', async () => {
  const s = server({ plan: (i) => (i === 0 ? null : { data: OTHER, etag: '"a-2"' }) });
  const r = await run(s);
  assert.deepEqual(await bytes(r), OTHER);
});

test('文件一直在变：重来一次后仍变化就报 changed', async () => {
  const s = server({ plan: (i) => ({ etag: `"a-${i}"` }) });
  await assert.rejects(run(s), code('changed'));
});

test('旧服务端不给 ETag：靠总长判断文件变没变', async () => {
  const ok = server({ etag: '' });
  assert.deepEqual(await bytes(await run(ok)), DATA);
  assert.ok(ok.reqs.every((q) => q.ifRange === null));
  const s = server({ etag: '', plan: (i) => (i === 0 ? null : { data: OTHER.slice(0, 900) }) });
  assert.deepEqual(await bytes(await run(s)), OTHER.slice(0, 900));
});

test('中间层忽略 Range 但仍是同一份文件：整份接收，不报文件已变化', async () => {
  const s = server({ plan: (i) => (i === 0 ? { cut: 128, how: 'error' } : { ignoreRange: true }) });
  assert.deepEqual(await bytes(await run(s)), DATA);
  assert.equal(s.reqs.length, 2);
});

test('不支持 Range 又总在同一处断：不会无限重来', async () => {
  const s = server({ acceptRange: false, plan: () => ({ cut: 320, how: 'error' }) });
  await assert.rejects(run(s), code('interrupted'));
  assert.equal(s.reqs.length, 7);
});

test('弱 ETag 不能用来续传校验：不带 If-Range，比较时忽略 W/', async () => {
  const s = server({ plan: (i) => (i === 1 ? { etag: '"a-1"' } : { etag: 'W/"a-1"' }) });
  assert.deepEqual(await bytes(await run(s)), DATA);
  assert.deepEqual(s.reqs.map((q) => q.ifRange), [null, null, null, null]);
});

test('206 的起点与请求不符：不写入，重来后仍不符就报 changed', async () => {
  const s = server({ plan: (i) => (i % 2 ? { start: 0 } : null) });
  await assert.rejects(run(s), code('changed'));
});

test('0 字节文件（416 且总长为 0）得到空文件', async () => {
  const s = server({ data: new Uint8Array(0) });
  const r = await run(s);
  assert.equal(r.blob.size, 0);
  assert.equal(s.reqs.length, 1);
});

test('416 且总长与已收不等：按文件已变化处理', async () => {
  const s = server({ plan: (i) => (i === 0 ? null : { status: 416, headers: { 'Content-Range': 'bytes */200' } }) });
  await assert.rejects(run(s), code('changed'));
});

test('拿不到总长、或内容被压缩过：报 unknown-length，且中止那条连接', async () => {
  const a = server({ acceptRange: false, lengthHeader: false });
  await assert.rejects(run(a), code('unknown-length'));
  assert.ok(a.reqs[0].signal.aborted);
  const b = server({ acceptRange: false, plan: [{ headers: { 'Content-Encoding': 'gzip' } }] });
  await assert.rejects(run(b), code('unknown-length'));
  assert.equal(b.reqs.length, 1);
});

test('超过上限：看到总长就停，不把正文收进内存', async () => {
  const s = server();
  await assert.rejects(run(s, { maxBytes: 999 }), code('too-large', { total: 1000 }));
  assert.equal(s.reqs.length, 1);
  assert.ok(s.reqs[0].signal.aborted);
  assert.deepEqual(await bytes(await run(server(), { maxBytes: 1000 })), DATA);
});

test('4xx 只请求一次；5xx 与 429 重试', async () => {
  for (const [status, c] of [[401, 'auth'], [403, 'auth'], [404, 'missing'], [410, 'missing'], [400, 'http']]) {
    const s = server({ plan: () => ({ status }) });
    await assert.rejects(run(s), code(c, { status }));
    assert.equal(s.reqs.length, 1, String(status));
  }
  const s = server({ plan: [{ status: 503 }, { status: 429 }] });
  assert.deepEqual(await bytes(await run(s)), DATA);
});

test('取消：抛 AbortError，中止在途请求，不再重试', async () => {
  const s = server({ plan: [{ cut: 128, how: 'hang' }] });
  const ctrl = new AbortController();
  const p = run(s, { signal: ctrl.signal, stallMs: 5000 });
  setTimeout(() => ctrl.abort(), 10);
  await assert.rejects(p, (e) => e.name === 'AbortError');
  assert.equal(s.reqs.length, 1);
  assert.ok(s.reqs[0].signal.aborted);
  await assert.rejects(run(server(), { signal: AbortSignal.abort() }), (e) => e.name === 'AbortError');
});

test('断网时先等恢复，不消耗重试次数', async () => {
  let offline = 0;
  const s = server({ plan: (i) => (i >= 1 && i <= 9 ? { fail: true } : i === 0 ? { cut: 64, how: 'error' } : null) });
  const r = await run(s, { waitOnline: async () => { if (s.reqs.length >= 1 && s.reqs.length <= 9) { offline++; return true; } return false; } });
  assert.deepEqual(await bytes(r), DATA);
  assert.ok(offline >= 9);
});

test('进度只报真正收到的字节，续传不回退，结束时等于总长', async () => {
  const s = server({ plan: [{ cut: 128, how: 'error' }] });
  const seen = [];
  await run(s, { onProgress: ({ got, total }) => { seen.push(got); assert.equal(total, 1000); } });
  assert.ok(seen.every((n, i) => i === 0 || n >= seen[i - 1]));
  assert.equal(seen.at(-1), 1000);
});

test('断网一直不恢复：累计等够上限就放弃，报 interrupted；等待期间不发请求', async () => {
  const s = server({ plan: (i) => (i === 0 ? { cut: 64, how: 'error' } : { fail: true }) });
  const budgets = [];
  await assert.rejects(run(s, { offlineMs: 1000, waitOnline: async (_, left) => { budgets.push(left); return Math.min(400, left); } }), code('interrupted', { got: 64, total: 1000 }));
  assert.deepEqual(budgets, [1000, 600, 200]);
  assert.equal(s.reqs.length, 3);
});

test('断网等待的累计遇到新进展就清零', async () => {
  const s = server({ plan: (i) => (i < 10 ? { cut: 64, how: 'error' } : null) });
  assert.deepEqual(await bytes(await run(s, { offlineMs: 1000, waitOnline: async () => 600 })), DATA);
});

test('系统报告断网：到上限自己停下来；恢复联网立即继续；本机地址不等', async (t) => {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const net = { onLine: false };
  Object.defineProperty(globalThis, 'navigator', { value: net, configurable: true });
  globalThis.window = new EventTarget();
  globalThis.location = { href: 'https://bridge.test/' };
  t.after(() => { Object.defineProperty(globalThis, 'navigator', own); delete globalThis.window; delete globalThis.location; });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const turn = () => new Promise((r) => setImmediate(r));

  const dead = server({ plan: () => ({ fail: true }) });
  let ended = false;
  const p = run(dead, { offlineMs: 60_000 }); p.then(() => { ended = true; }, () => { ended = true; });
  for (let i = 0; i < 20; i++) await turn();
  for (let i = 0; i < 29; i++) { t.mock.timers.tick(2000); await turn(); }
  assert.equal(ended, false);
  t.mock.timers.tick(2000);
  await assert.rejects(p, code('interrupted'));
  assert.equal(dead.reqs.length, 1);

  const back = server({ plan: [{ fail: true }] });
  const q = run(back, { offlineMs: 60_000 });
  for (let i = 0; i < 20; i++) await turn();
  net.onLine = true; window.dispatchEvent(new Event('online'));
  assert.deepEqual(await bytes(await q), DATA);

  net.onLine = false;
  assert.deepEqual(await bytes(await run(server({ plan: [{ fail: true }] }), { url: 'http://127.0.0.1:9/a' })), DATA);
});
