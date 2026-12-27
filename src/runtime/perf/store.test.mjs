import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { createPerfStore } from './store.mjs';
import { createSource, readZipEntry } from './source.mjs';
import { fit, pickDays, runReport } from './worker.mjs';
import { registerPerfRoutes } from '../../routes/perf.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-perf-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));
const NOW = Date.parse('2026-12-26T12:00:00Z');
const at = { owner: 'admin', device: 'dev12345', day: '2026-12-26' };
const text = (s) => readFileSync(s.filesOf('admin', 'dev12345', ['2026-12-26'])[0], 'utf8');

test('接着传、重传、对不上位置', () => {
  const s = createPerfStore({ dir: path.join(tmp, 'a'), now: () => NOW });
  assert.deepEqual(s.write({ ...at, at: 0, data: Buffer.from('{"a":1}\n') }), { size: 8 });
  assert.deepEqual(s.write({ ...at, at: 8, data: Buffer.from('{"b":2}\n') }), { size: 16 });
  // 传完没收到回应，又传一遍：还是同一份
  assert.deepEqual(s.write({ ...at, at: 0, data: Buffer.from('{"a":1}\n') }), { size: 16 });
  assert.equal(text(s), '{"a":1}\n{"b":2}\n');
  assert.deepEqual(s.write({ ...at, at: 99, data: Buffer.from('x\n') }), { error: 'gap', status: 409, size: 16 });
  assert.equal(text(s), '{"a":1}\n{"b":2}\n');
});

test('路径与日期都不许乱来', () => {
  const dir = path.join(tmp, 'b'), s = createPerfStore({ dir, now: () => NOW }), data = Buffer.from('{}\n');
  for (const bad of [{ device: '../../etc' }, { device: 'a/b/c/d/e' }, { day: '../2026-12-26' }, { at: -1 }, { at: 1.5 }, { at: NaN }]) assert.equal(s.write({ ...at, at: 0, data, ...bad }).status, 400, JSON.stringify(bad));
  assert.equal(s.write({ ...at, day: '2030-01-01', at: 0, data }).status, 422);
  assert.equal(existsSync(dir), false);
  // 谁的目录就是谁的：名字里带下划线的、长得像转码结果的、很长的，都不会撞到一起
  const owners = ['u:../../张三', 'u:li_ming', 'u:x6c695f6d696e67', 'u:admin', 'admin', 's:li_ming', 'u:' + 'a'.repeat(200), 'u:' + 'a'.repeat(201)];
  for (const owner of owners) s.write({ ...at, owner, at: 0, data });
  assert.equal(readdirSync(dir).length, owners.length);
  assert.ok(readdirSync(dir).every((n) => /^(admin|o-[0-9a-f]{40})$/.test(n)));
});

test('各人看各人的；一个月以前的清掉', () => {
  const dir = path.join(tmp, 'c'); let now = NOW - 40 * 86400_000;
  const s = createPerfStore({ dir, now: () => now }), data = Buffer.from('{}\n');
  s.write({ ...at, day: '2026-11-16', at: 0, data });
  s.write({ ...at, owner: 'u:bob', day: '2026-11-16', at: 0, data });
  now = NOW;
  s.write({ ...at, at: 0, data });
  assert.deepEqual(s.list('admin').map((d) => [d.device, d.days.map((x) => x.day)]), [['dev12345', ['2026-12-26']]]);
  assert.deepEqual(s.list('u:bob'), [], '不再上传的人，过期的也清');
  assert.deepEqual(s.list('u:eve'), []);
});

test('换下来的旧手机也按期清，不占名额', () => {
  const dir = path.join(tmp, 'e'); let now = NOW - 40 * 86400_000;
  const s = createPerfStore({ dir, now: () => now }), data = Buffer.from('{}\n');
  for (let i = 0; i < 20; i++) assert.equal(s.write({ ...at, device: 'old-phone-' + i, day: '2026-11-16', at: 0, data }).size, 3);
  assert.equal(s.write({ ...at, day: '2026-11-16', at: 0, data }).status, 429);
  now = NOW;
  assert.equal(s.write({ ...at, at: 0, data }).size, 3);
  assert.deepEqual(s.list('admin').map((d) => d.device), ['dev12345']);
});

test('报告在另一条线程上算；记录太多时只看最近几天', async () => {
  const f = path.join(tmp, 'r.jsonl');
  writeFileSync(f, JSON.stringify({ k: 'b', b: 'x', app: 1, sdk: 37 }) + '\n' + JSON.stringify({ k: 's', n: 1, t: NOW, ms: 10_000, fg: 1, on: 1, sc: 'home', bat: {} }) + '\n');
  const [a, b] = await Promise.all([runReport([f], {}), runReport([f], { scene: 'claude' })]);
  assert.equal(a.report.scenes[0].scene, 'home');
  assert.equal(b.report.empty, true);
  await assert.rejects(runReport([path.join(tmp, '没有这个文件')], {}));
  assert.equal((await runReport([f], {})).skipped, 0, '前一份失败不影响后一份');
  const size = { a: 30, b: 30, c: 30 };
  assert.equal(fit(['a', 'b', 'c'], 70, (x) => size[x]), 1);
  assert.equal(fit(['a', 'b', 'c'], 10, (x) => size[x]), 2, '最近一天总要看');
  assert.equal(fit([], 10), 0);
  const all = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-20', '2026-12-26'];
  assert.deepEqual(pickDays(all, { days: 2 }), ['2026-12-20', '2026-12-26']);
  assert.deepEqual(pickDays(all, { days: 1, from: Date.parse('2026-12-02T10:00Z'), to: Date.parse('2026-12-02T11:00Z') }), ['2026-12-01', '2026-12-02', '2026-12-03'], '查较早的日子不受 days 限制');
});

/** 最小的 zip：deflate 一个、原样存一个 */
function zip(files) {
  const body = [], dir = []; let off = 0;
  for (const [name, content, method] of files) {
    const raw = Buffer.from(content), data = method ? deflateRawSync(raw) : raw, n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(method, 10); cen.writeUInt32LE(crc32(raw), 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(n.length, 28); cen.writeUInt32LE(off, 42);
    body.push(local, n, data); dir.push(cen, n); off += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...body, d, end]);
}

test('从当时那一版安装包里取出代码片段', () => {
  const js = 'const a=1;\nfunction tick(){requestAnimationFrame(tick)}\n';
  writeFileSync(path.join(tmp, 'ClaudeBridge-offline-1041.apk'), zip([['assets/www/app/assets/app-main-Q.js', js, 8], ['assets/www/app/index.html', '<html>', 0]]));
  assert.equal(readZipEntry(path.join(tmp, 'ClaudeBridge-offline-1041.apk'), 'index.html').toString(), '<html>');
  const s = createSource({ dirs: [path.join(tmp, 'none'), tmp] });
  assert.match(s.codeAt(1041, 'app-main-Q.js:11'), /function tick/);
  assert.match(s.codeAt(1041, 'app-main-Q.js:2:17'), /requestAnimationFrame/);
  for (const [app, w] of [[1040, 'app-main-Q.js:1'], [1041, 'other.js:1'], [1041, 'app-main-Q.js:-1'], [1041, '?'], [1041, '../x.js:1'], [1041, 'app-main-Q.js:99:1']]) assert.equal(s.codeAt(app, w), '', w);
});

test('上传接口：身份、设备、坏内容', async () => {
  const s = createPerfStore({ dir: path.join(tmp, 'd'), now: () => NOW });
  let handler;
  const post = async (body, { id = { kind: 'admin', user: null }, device = 'dev12345', q = 'day=2026-12-26&at=0' } = {}) => {
    registerPerfRoutes({ on: (_m, _p, h) => { handler = h; } }, { identify: () => id, store: s });
    const req = Object.assign(Readable.from([body]), { url: '/api/perf/upload?' + q, headers: device ? { 'x-bridge-device': device } : {} });
    const res = { writeHead(c) { this.code = c; }, end(b) { this.body = b; } };
    await handler(req, res);
    return [res.code, res.body.startsWith('{') ? JSON.parse(res.body) : res.body];
  };
  const good = gzipSync('{"k":"s"}\n');
  assert.deepEqual(await post(good), [200, { size: 10 }]);
  assert.deepEqual(await post(good, { q: 'day=2026-12-26&at=50' }), [409, { error: 'gap', size: 10 }]);
  assert.equal((await post(good, { id: { kind: 'none' } }))[0], 401);
  assert.equal((await post(good, { id: { kind: 'share', token: 'x' } }))[0], 401, '分享链接的访客不许写');
  assert.equal((await post(good, { device: '' }))[0], 400);
  assert.equal((await post(good, { q: 'day=2026-12-26' }))[0], 400, '没写位置');
  assert.equal((await post(Buffer.from('not gzip')))[0], 400);
  assert.equal((await post(gzipSync('{"半行"')))[0], 400);
  assert.equal((await post(gzipSync(Buffer.alloc(3 << 20, 10))))[0], 413, '解开太大');
  assert.equal(text(s), '{"k":"s"}\n');
});
