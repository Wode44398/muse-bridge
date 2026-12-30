// 单文件公网直链 /s/（routes/share.mjs + share/）：铸链与取件的字节、类型、Range、HEAD；有效期、取件次数与续段窗口、
// 撤销（/s/ 与 /w/）、越界与经链接逃出、数据根与 .bridge、密码（密码页 / k 凭证 / HTTP Basic）；
// agent 操作 files.share_*；插件 ctx.share.file / revoke。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-sharelink-')));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_SHARE_ORIGIN = 'https://share.example';
const VAULT = process.env.VAULT_PATH;
const OUTSIDE = path.join(tmp, 'outside');
mkdirSync(VAULT, { recursive: true });
mkdirSync(OUTSIDE, { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 8787, token: 'x'.repeat(32) }));
const BYTES = Buffer.from('0123456789abcdefghij');
writeFileSync(path.join(VAULT, 'ref.png'), BYTES);
writeFileSync(path.join(VAULT, 'page.html'), '<script>alert(1)</script>');
writeFileSync(path.join(OUTSIDE, 'secret.txt'), 'top secret');

const { createRouter } = await import('../runtime/router.mjs');
const { INTERNAL_IDENTITY } = await import('../runtime/identity.mjs');
const { registerShareRoutes, revokeSharesOf } = await import('./share.mjs');
const { registerShareSpaceRoutes } = await import('./share-space.mjs');
const links = await import('./share/link-store.mjs');
const { resolveShareFile } = await import('./share/link-guard.mjs');
const { internalRequest, setInternalRouter } = await import('../agent-api/internal.mjs');
await import('../agent-api/ops/share.mjs');
const { getOp } = await import('../agent-api/registry.mjs');
const { kernel } = await import('../plugins/state.mjs');
const { makeShareFileMethods } = await import('../plugins/share-file.mjs');
const { resolveAs } = await import('../plugins/chat.mjs');

const identify = (req) => req[INTERNAL_IDENTITY] || null;
const router = createRouter();
registerShareRoutes(router, { identify });
registerShareSpaceRoutes(router, { identify });
setInternalRouter(router);
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
after(() => { server.close(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const HOST = { kind: 'admin', user: null };
const ALICE = { kind: 'user', user: 'alice01', tier: 'user' };
const BOB = { kind: 'user', user: 'bob01', tier: 'user' };
const mint = (who, body) => internalRequest(who, 'POST', '/api/share', body);
const get = (p, headers = {}, method = 'GET') => fetch(base + p, { method, headers });

test('铸链：返回 url / size / mime；取件回原字节、类型、长度、文件名；HEAD 只回头；Range 回 206', async () => {
  const r = await mint(HOST, { path: 'ref.png', ttlSeconds: 300 });
  assert.equal(r.status, 200);
  const j = r.json;
  assert.equal(j.size, BYTES.length);
  assert.equal(j.mime, 'image/png');
  assert.equal(j.url, 'https://share.example/s/' + j.token);
  assert.ok(Math.abs(j.expiresAt - (Date.now() + 300e3)) < 5000, '有效期按秒');
  const g = await get(j.path);
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('content-type'), 'image/png');
  assert.equal(g.headers.get('content-length'), String(BYTES.length));
  assert.match(g.headers.get('content-disposition'), /^inline; filename\*=UTF-8''ref\.png$/);
  assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await g.arrayBuffer()), BYTES);
  const h = await get(j.path, {}, 'HEAD');
  assert.equal(h.status, 200);
  assert.equal(h.headers.get('content-length'), String(BYTES.length));
  const part = await get(j.path, { range: 'bytes=5-9' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 5-9/${BYTES.length}`);
  assert.equal(await part.text(), '56789');
  const dl = await get(j.path + '?dl=1');
  assert.match(dl.headers.get('content-disposition'), /^attachment;/);
  await dl.arrayBuffer();
});

test('inline：false 一律附件；会执行的类型（html）按纯文本发', async () => {
  const a = (await mint(HOST, { path: 'ref.png', inline: false })).json;
  const ga = await get(a.path);
  assert.match(ga.headers.get('content-disposition'), /^attachment;/);
  await ga.arrayBuffer();
  const b = (await mint(HOST, { path: 'page.html', inline: true })).json;
  const gb = await get(b.path);
  assert.match(gb.headers.get('content-type'), /^text\/plain/);
  assert.match(gb.headers.get('content-disposition'), /^inline;/);
  await gb.text();
});

test('有效期：缺省 7 天、ttlSeconds 夹在 60 秒 ~ 30 天、不是数 400；过期后 410，之后 404', async () => {
  assert.equal((await mint(HOST, { path: 'ref.png', ttlSeconds: '1h' })).status, 400);
  assert.equal((await mint(HOST, { path: 'ref.png', ttlSeconds: { a: 1 } })).status, 400);
  const d = (await mint(HOST, { path: 'ref.png' })).json;
  assert.ok(Math.abs(d.expiresAt - (Date.now() + 7 * 86400e3)) < 5000);
  const s = (await mint(HOST, { path: 'ref.png', ttlSeconds: 1 })).json;
  assert.ok(s.expiresAt - Date.now() > 55e3, '最短 60 秒');
  const l = (await mint(HOST, { path: 'ref.png', ttlSeconds: 1e9 })).json;
  assert.ok(l.expiresAt - Date.now() <= 30 * 86400e3 + 1000, '最长 30 天');
  links.get(s.token).expiresAt = Date.now() - 1;
  assert.equal((await get(s.path)).status, 410);
  assert.equal((await get(s.path)).status, 404, '过期的当场删掉');
});

test('取件次数：从头取算一次，同一取件方的续段在窗口内放行，别的取件方的续段照常计次，用完 410；窗口过后整条删掉', async () => {
  assert.equal((await mint(HOST, { path: 'ref.png', maxDownloads: 0 })).status, 400);
  assert.equal((await mint(HOST, { path: 'ref.png', maxDownloads: 1.5 })).status, 400);
  const j = (await mint(HOST, { path: 'ref.png', maxDownloads: 2 })).json;
  assert.equal(j.maxDownloads, 2);
  assert.equal((await get(j.path, {}, 'HEAD')).status, 200, 'HEAD 不计次');
  const a = await get(j.path); await a.arrayBuffer();
  assert.equal(a.status, 200);
  const c = await get(j.path, { range: 'bytes=10-' }); await c.arrayBuffer();
  assert.equal(c.status, 206, '续段不计次');
  const b = await get(j.path, { range: 'bytes=0-3' }); await b.arrayBuffer();
  assert.equal(b.status, 206, '从 0 起的 Range 算第二次');
  assert.equal(links.get(j.token).downloads, 2);
  const over = await get(j.path); await over.text();
  assert.equal(over.status, 410, '次数用完');
  const tail = await get(j.path, { range: 'bytes=12-' }); await tail.arrayBuffer();
  assert.equal(tail.status, 206, '用完后同一取件方在窗口内还能续传');
  for (const range of ['bytes=1-', 'bytes=-19']) {
    const other = await get(j.path, { range, 'cf-connecting-ip': '203.0.113.9' }); await other.text();
    assert.equal(other.status, 410, '别的取件方不能靠续段绕过次数：' + range);
  }
  const ua = await get(j.path, { range: 'bytes=1-', 'user-agent': 'other-client' }); await ua.text();
  assert.equal(ua.status, 410, 'UA 不同也算别的取件方');
  assert.equal((await get(j.path, {}, 'HEAD')).status, 410, '用完后 HEAD 也回 410');
  const t = links.get(j.token).tails;
  for (const k of Object.keys(t)) t[k] -= links.TAIL_MS + 1;
  assert.equal((await get(j.path, { range: 'bytes=12-' })).status, 410);
  assert.equal(links.get(j.token), null, '窗口过了记录删掉');
});

test('取件次数：别的取件方从中间起的 Range 在还有次数时算一次', async () => {
  const j = (await mint(HOST, { path: 'ref.png', maxDownloads: 2 })).json;
  const a = await get(j.path); await a.arrayBuffer();
  const b = await get(j.path, { range: 'bytes=5-', 'cf-connecting-ip': '203.0.113.7' }); await b.arrayBuffer();
  assert.equal(b.status, 206);
  assert.equal(links.get(j.token).downloads, 2);
  const c = await get(j.path, { range: 'bytes=8-', 'cf-connecting-ip': '203.0.113.7' }); await c.arrayBuffer();
  assert.equal(c.status, 206, '计过次的这一方续段不再计次');
  const d = await get(j.path, { range: 'bytes=5-', 'cf-connecting-ip': '203.0.113.8' }); await d.text();
  assert.equal(d.status, 410);
});

test('次数在服务端原子维护：并发从头取，放行的恰好是 maxDownloads 次', async () => {
  const j = (await mint(HOST, { path: 'ref.png', maxDownloads: 3 })).json;
  const rs = await Promise.all(Array.from({ length: 8 }, async () => { const r = await get(j.path); await r.arrayBuffer(); return r.status; }));
  assert.equal(rs.filter((s) => s === 200).length, 3);
  assert.equal(rs.filter((s) => s === 410).length, 5);
});

// 发出去的文件会被改写，下面几条各用自己的文件，免得影响别的用例
const sizeOf = async (r) => (await r.arrayBuffer()).byteLength;

test('校验头：GET / HEAD / 206 / 416 带同一个强 ETag；416 不计次', async () => {
  writeFileSync(path.join(VAULT, 'tag.bin'), BYTES);
  const j = (await mint(HOST, { path: 'tag.bin', maxDownloads: 5 })).json;
  const h = await get(j.path, {}, 'HEAD');
  const etag = h.headers.get('etag');
  assert.match(String(etag), /^"[0-9a-f]+-[0-9a-f]+"$/);
  assert.ok(h.headers.get('last-modified'));
  const g = await get(j.path); await g.arrayBuffer();
  const part = await get(j.path, { range: 'bytes=5-9' }); await part.arrayBuffer();
  const over = await get(j.path, { range: 'bytes=20-', 'if-range': etag }); await over.arrayBuffer();
  assert.deepEqual([g.status, part.status, over.status], [200, 206, 416]);
  for (const r of [g, part, over]) {
    assert.equal(r.headers.get('etag'), etag);
    assert.equal(r.headers.get('last-modified'), h.headers.get('last-modified'));
  }
  assert.equal(links.get(j.token).downloads, 1);
});

test('只许取 1 次的直链：中途断开后带 If-Range 续完不另计次，收齐后再问得 416 而不是 410', async () => {
  const big = Buffer.alloc(8 << 20, 0);
  for (let i = 0; i < big.length; i += 4096) big.writeUInt32LE(i, i);
  writeFileSync(path.join(VAULT, 'big.bin'), big);
  const j = (await mint(HOST, { path: 'big.bin', maxDownloads: 1 })).json;
  const ac = new AbortController();
  const first = await fetch(base + j.path, { signal: ac.signal });
  const etag = first.headers.get('etag');
  assert.ok(etag, '没有校验头就没法安全续传');
  const { value } = await first.body.getReader().read();
  ac.abort();
  const rest = await get(j.path, { range: `bytes=${value.length}-`, 'if-range': etag });
  assert.equal(rest.status, 206);
  assert.ok(Buffer.concat([value, Buffer.from(await rest.arrayBuffer())]).equals(big), '拼起来与原文件一致');
  const done = await get(j.path, { range: `bytes=${big.length}-`, 'if-range': etag }); await done.arrayBuffer();
  assert.equal(done.status, 416);
  assert.equal(links.get(j.token).downloads, 1);
  const again = await get(j.path); await again.text();
  assert.equal(again.status, 410, '从头再取仍算新的一次');
});

test('If-Range 对不上会发整份，按从头下载计次：不能拿它绕过次数，文件换过也不拼接新旧字节', async () => {
  writeFileSync(path.join(VAULT, 'swap.bin'), BYTES);
  const j = (await mint(HOST, { path: 'swap.bin', maxDownloads: 2 })).json;
  const a = await get(j.path); await a.arrayBuffer();
  const stale = a.headers.get('etag');
  writeFileSync(path.join(VAULT, 'swap.bin'), Buffer.concat([BYTES, BYTES]));
  const b = await get(j.path, { range: 'bytes=5-', 'if-range': stale });
  assert.equal(b.status, 200);
  assert.equal(await sizeOf(b), BYTES.length * 2);
  assert.equal(links.get(j.token).downloads, 2);
  for (const v of [stale, '"nope"', 'W/' + b.headers.get('etag'), 'Thu, 01 Jan 1970 00:00:00 GMT']) {
    const r = await get(j.path, { range: 'bytes=1-', 'if-range': v }); await r.text();
    assert.equal(r.status, 410, 'If-Range: ' + v);
  }
  const past = await get(j.path, { range: 'bytes=999-', 'if-range': '"nope"' }); await past.text();
  assert.equal(past.status, 410, '起点越界也不例外：对不上时 Range 整个不算数');
});

test('没变过的回 304，不计次；带着对不上的 If-None-Match 照常计次', async () => {
  writeFileSync(path.join(VAULT, 'cached.bin'), BYTES);
  const j = (await mint(HOST, { path: 'cached.bin', maxDownloads: 2 })).json;
  const a = await get(j.path); await a.arrayBuffer();
  const etag = a.headers.get('etag');
  for (const h of [{ 'if-none-match': etag }, { 'if-none-match': 'W/' + etag }, { 'if-none-match': etag, range: 'bytes=0-3' }]) {
    const r = await get(j.path, h);
    assert.equal(r.status, 304);
    assert.equal(await sizeOf(r), 0);
  }
  assert.equal(links.get(j.token).downloads, 1);
  const b = await get(j.path, { 'if-none-match': '"nope"' });
  assert.equal(b.status, 200);
  assert.equal(await sizeOf(b), BYTES.length);
  assert.equal(links.get(j.token).downloads, 2);
  const seek = await get(j.path, { 'if-none-match': etag, range: 'bytes=5-9' });
  assert.equal(seek.status, 304, '次数用完后，同一方回看缓存里已有的分段');
  const c = await get(j.path, { 'if-none-match': '"nope"' }); await c.text();
  assert.equal(c.status, 410);
});

test('带密码的直链：没过密码时不出校验头，也不回 304', async () => {
  writeFileSync(path.join(VAULT, 'locked.bin'), BYTES);
  const j = (await mint(HOST, { path: 'locked.bin', password: 'pw-123' })).json;
  const ok = await get(j.path, { authorization: 'Basic ' + Buffer.from('x:pw-123').toString('base64') }); await ok.arrayBuffer();
  const etag = ok.headers.get('etag');
  assert.ok(etag);
  const gate = await get(j.path, { 'if-none-match': etag });
  assert.equal(gate.status, 200);
  assert.match(gate.headers.get('content-type'), /text\/html/);
  assert.equal(gate.headers.get('etag'), null);
  await gate.text();
});

test('越界：.. 被剥掉、文件夹不给、根里指向外面的链接（铸链时 / 铸链后换掉）都不出', async () => {
  assert.equal((await mint(HOST, { path: '../outside/secret.txt' })).status, 404, '.. 剥掉后在根里找不到');
  mkdirSync(path.join(VAULT, 'dir'), { recursive: true });
  assert.equal((await mint(HOST, { path: 'dir' })).status, 400, '文件夹不给');
  symlinkSync(OUTSIDE, path.join(VAULT, 'escape'), 'junction');
  const r = await mint(HOST, { path: 'escape/secret.txt' });
  assert.equal(r.status, 403, '经目录联接逃出');
  mkdirSync(path.join(VAULT, 'swap'));
  writeFileSync(path.join(VAULT, 'swap', 'secret.txt'), 'ok');
  const j = (await mint(HOST, { path: 'swap/secret.txt' })).json;
  rmSync(path.join(VAULT, 'swap'), { recursive: true, force: true });
  symlinkSync(OUTSIDE, path.join(VAULT, 'swap'), 'junction');
  const g = await get(j.path);
  assert.equal(g.status, 404, '铸链后把目录换成链接，取件时复核');
  assert.doesNotMatch(await g.text(), /top secret/);
});

test('数据根顶层文件与 secrets、沙箱身份的 .bridge 不许公开', async () => {
  assert.equal(resolveShareFile(tmp, 'config.json').status, 403);
  mkdirSync(path.join(tmp, 'secrets'), { recursive: true });
  writeFileSync(path.join(tmp, 'secrets', 'k.txt'), 'k');
  assert.equal(resolveShareFile(tmp, 'secrets/k.txt').status, 403);
  const own = path.join(tmp, 'users', 'alice01');
  mkdirSync(path.join(own, '.bridge', 'claude'), { recursive: true });
  writeFileSync(path.join(own, '.bridge', 'claude', '.credentials.json'), '{}');
  writeFileSync(path.join(own, 'mine.txt'), 'mine');
  assert.equal((await mint(ALICE, { path: '.bridge/claude/.credentials.json' })).status, 403);
  assert.equal((await mint(ALICE, { path: '.BRIDGE/claude/.credentials.json' })).status, 403, '大小写不同也挡');
  const ok = await mint(ALICE, { path: 'mine.txt' });
  assert.equal(ok.status, 200, '成员自己的文件照常');
  assert.equal(await (await get(ok.json.path)).text(), 'mine');
  assert.equal((await mint(ALICE, { path: 'ref.png' })).status, 404, '成员够不着主机工作区');
  writeFileSync(path.join(own, '.bridge', 'routines.json'), '[]');
  assert.equal((await mint(ALICE, { path: '.bridge/routines.json' })).status, 403, '.bridge 顶层的登记簿');
  for (const dir of ['quickchat/q1', 'workspaces/w1', 'uploads', 'media']) {
    mkdirSync(path.join(own, '.bridge', dir), { recursive: true });
    writeFileSync(path.join(own, '.bridge', dir, 'gen.png'), 'img');
    const r = await mint(ALICE, { path: `.bridge/${dir}/gen.png` });
    assert.equal(r.status, 200, '.bridge 内容区放行：' + dir);
    assert.equal(await (await get(r.json.path)).text(), 'img');
  }
  mkdirSync(path.join(own, '.bridge', 'quickchat', 'q1', '.bridge'), { recursive: true });
  writeFileSync(path.join(own, '.bridge', 'quickchat', 'q1', '.bridge', 'x.json'), '{}');
  assert.equal((await mint(ALICE, { path: '.bridge/quickchat/q1/.bridge/x.json' })).status, 403, '内容区里再套的 .bridge');
});

test('有命令行的成员用 ws 指进 .bridge 也发不出凭据', async () => {
  const CAROL = { kind: 'user', user: 'carol01', tier: 'pro' };
  const own = path.join(tmp, 'users', 'carol01');
  mkdirSync(path.join(own, '.bridge', 'claude'), { recursive: true });
  writeFileSync(path.join(own, '.bridge', 'claude', '.credentials.json'), '{"secret":1}');
  mkdirSync(path.join(own, '.bridge', 'media'), { recursive: true });
  writeFileSync(path.join(own, '.bridge', 'media', 'a.png'), 'img');
  assert.equal((await mint(CAROL, { ws: path.join(own, '.bridge'), path: 'claude/.credentials.json' })).status, 403);
  assert.equal((await mint(CAROL, { ws: path.join(own, '.bridge', 'claude'), path: '.credentials.json' })).status, 403);
  const ok = await mint(CAROL, { ws: path.join(own, '.bridge', 'media'), path: 'a.png' });
  assert.equal(ok.status, 200, 'ws 指进内容区照常');
  const rec = links.get(ok.json.token);
  rmSync(path.join(own, '.bridge', 'media'), { recursive: true, force: true });
  symlinkSync(path.join(own, '.bridge', 'claude'), path.join(own, '.bridge', 'media'), 'junction');
  writeFileSync(path.join(own, '.bridge', 'claude', 'a.png'), 'cred-dir');
  assert.ok(rec.sysDir, '记录里存了身份的系统目录');
  assert.equal((await get(ok.json.path)).status, 404, '铸链后把内容区换成指向 claude/ 的联接，取件复核挡住');
});

test('密码：浏览器出密码页；k 凭证放行；程序用 HTTP Basic，错了 401', async () => {
  const j = (await mint(HOST, { path: 'ref.png', password: 'pw-123' })).json;
  assert.equal(j.locked, true);
  const gate = await get(j.path);
  assert.equal(gate.status, 200);
  assert.match(gate.headers.get('content-type'), /text\/html/);
  await gate.text();
  const bad = await get(j.path, { authorization: 'Basic ' + Buffer.from('x:nope').toString('base64') });
  assert.equal(bad.status, 401);
  await bad.text();
  const good = await get(j.path, { authorization: 'Basic ' + Buffer.from('any:pw-123').toString('base64') });
  assert.equal(good.status, 200);
  assert.deepEqual(Buffer.from(await good.arrayBuffer()), BYTES);
  const un = await fetch(base + '/api/share-unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: j.token, password: 'pw-123' }) });
  const { k } = await un.json();
  const viaK = await get(j.path + '?k=' + encodeURIComponent(k));
  assert.equal(viaK.status, 200);
  await viaK.arrayBuffer();
});

test('密码：Basic 试错太多回 429（带 Retry-After），不和口令错混成 401', async () => {
  const j = (await mint(HOST, { path: 'ref.png', password: 'pw-xyz' })).json;
  const wrong = { authorization: 'Basic ' + Buffer.from('x:nope').toString('base64') };
  let last;
  for (let i = 0; i < 40; i++) { last = await get(j.path, wrong); await last.text(); if (last.status === 429) break; }
  assert.equal(last.status, 429);
  assert.ok(last.headers.get('retry-after'));
});

test('列表与撤销：只看、只撤自己的；撤销后立即 404；/w/ 分享空间同样能撤', async () => {
  const own = path.join(tmp, 'users', 'bob01');
  mkdirSync(own, { recursive: true });
  writeFileSync(path.join(own, 'b.txt'), 'bob');
  const a = (await mint(ALICE, { path: 'mine.txt' })).json;
  const b = (await mint(BOB, { path: 'b.txt' })).json;
  const sp = (await internalRequest(BOB, 'POST', '/api/share-space', { paths: ['b.txt'] })).json;
  assert.ok(sp.ok);
  const bl = (await internalRequest(BOB, 'GET', '/api/share/list')).json.links;
  assert.ok(bl.some((x) => x.kind === 'file' && x.token === b.token && x.name === 'b.txt' && x.mime));
  assert.ok(bl.some((x) => x.kind === 'space' && x.token === sp.token && x.name === 'b.txt' && x.count === 1));
  assert.ok(!bl.some((x) => x.token === a.token), '看不到别人的');
  assert.ok(!bl.some((x) => 'root' in x || 'pwHash' in x), '不漏内部字段');
  assert.equal((await internalRequest(ALICE, 'POST', '/api/share/revoke', { token: b.token })).status, 404, '撤不了别人的');
  assert.equal((await internalRequest(ALICE, 'POST', '/api/share/revoke', { token: sp.token })).status, 404);
  assert.equal((await internalRequest(BOB, 'POST', '/api/share/revoke', { token: b.token })).json.kind, 'file');
  assert.equal((await get(b.path)).status, 404);
  assert.equal((await internalRequest(BOB, 'POST', '/api/share/revoke', { token: sp.token })).json.kind, 'space');
  const w = await get('/w/' + sp.token); await w.text();
  assert.equal(w.status, 404);
  assert.equal(existsSync(path.join(tmp, 'share-spaces', sp.token)), false, '桶目录删掉');
  assert.equal((await internalRequest(BOB, 'POST', '/api/share/revoke', { token: 'constructor' })).status, 404);
  const all = (await internalRequest(HOST, 'GET', '/api/share/list?all=1')).json.links;
  assert.ok(all.some((x) => x.token === a.token), '主机 all=1 看全部');
  assert.equal(revokeSharesOf(links.get(a.token).owner) >= 1, true, '删号收走他的直链');
  assert.equal((await get(a.path)).status, 404);
});

test('agent 操作：files.share_link 发链、files.share_list 列出、files.share_revoke 撤销', async () => {
  const env = { identity: HOST };
  const link = getOp('files.share_link');
  assert.equal(link.access, 'danger');
  assert.ok(link.need.includes('plugin:share'));
  const r = await link.handler({ kind: 'admin' }, { path: 'ref.png', ttl: 600, maxDownloads: 1 }, env);
  assert.equal(r.size, BYTES.length);
  assert.equal(r.maxDownloads, 1);
  assert.match(r.url, /^https:\/\/share\.example\/s\//);
  const list = await getOp('files.share_list').handler({ kind: 'admin' }, {}, env);
  assert.ok(list.links.some((x) => x.token === r.token && x.downloads === 0));
  await assert.rejects(link.handler({ kind: 'admin' }, { path: 'nope.bin', ttl: 600 }, env), (e) => e.code === 'not_found');
  const rv = await getOp('files.share_revoke').handler({ kind: 'admin' }, { token: r.token }, env);
  assert.equal(rv.revoked, true);
  await assert.rejects(getOp('files.share_revoke').handler({ kind: 'admin' }, { token: r.token }, env), (e) => e.code === 'not_found');
});

test('插件 ctx.share.file：沙箱身份发自己工作区的文件、缺省 1 小时；revoke 只认自己铸的', async () => {
  const isActive = kernel.isActive.bind(kernel);
  kernel.isActive = (id) => id === 'share' || isActive(id);
  try {
    const ctx = { id: 'p1', dataDir: path.join(tmp, 'plugin-data', 'p1') };
    const share = makeShareFileMethods(ctx, { resolveAs });
    const ws = resolveAs(ctx, { sandbox: 's1' });
    writeFileSync(path.join(ws.uctx.cwd, 'out.txt'), 'from sandbox');
    const r = await share.file({ sandbox: 's1' }, 'out.txt', { maxDownloads: 1 });
    assert.ok(Math.abs(r.expiresAt - (Date.now() + 3600e3)) < 5000, '缺省 1 小时');
    assert.equal(r.mime, 'text/plain; charset=utf-8');
    assert.equal(await (await get(r.path)).text(), 'from sandbox');
    await assert.rejects(share.file({ sandbox: 's1' }, path.join(VAULT, 'ref.png')), /工作区/, '工作区外的绝对路径');
    mkdirSync(path.join(ws.uctx.cwd, '.bridge'), { recursive: true });
    writeFileSync(path.join(ws.uctx.cwd, '.bridge', 'x.json'), '{}');
    await assert.rejects(share.file({ sandbox: 's1' }, '.bridge/x.json'), /系统目录/);
    for (const ttl of ['1h', null, {}, '']) await assert.rejects(share.file({ sandbox: 's1' }, 'out.txt', { ttl }), /ttl 要是秒数/);
    const r2 = await share.file({ sandbox: 's1' }, 'out.txt', { ttl: 300 });
    assert.deepEqual(share.files().map((x) => x.token).sort(), [r.token, r2.token].sort());
    assert.equal(await share.revoke(r2.token), true);
    assert.equal((await get(r2.path)).status, 404);
    await assert.rejects(share.revoke(r2.token), /不是这个插件铸的/);
    await assert.rejects(share.revoke('constructor'), /不是这个插件铸的/);
  } finally { kernel.isActive = isActive; }
});
