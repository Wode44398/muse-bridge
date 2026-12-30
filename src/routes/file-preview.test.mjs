// /api/file 的断点与校验头：真起一个 HTTP 服务，按下载器和播放器的用法发请求。

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-file-preview-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'data');   // 缩略图 / 转换缓存在加载模块时就建目录，先指到临时处
const { handleFile } = await import('./file-preview.mjs');

const root = path.join(tmp, 'ws');
fs.mkdirSync(root);
const bytes = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + seed) & 255));

let srv;
before(async () => {
  srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    Promise.resolve(handleFile(req, res, url, () => ({ kind: 'admin' }))).catch((e) => { res.destroy(e); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
});
after(async () => {
  srv.closeAllConnections();
  await new Promise((r) => srv.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function get(name, headers = {}, extra = '') {
  const u = `http://127.0.0.1:${srv.address().port}/api/file?ws=${encodeURIComponent(root)}&path=${encodeURIComponent(name)}${extra}`;
  const r = await fetch(u, { headers });
  return { status: r.status, h: (k) => r.headers.get(k), body: Buffer.from(await r.arrayBuffer()) };
}

// fmt + data(16 字节) + 20 字节尾块：播放视图 60 字节，原文件 80 字节
function wavWithTail() {
  const b = Buffer.alloc(80, 7);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(72, 4); b.write('WAVEfmt ', 8, 'ascii'); b.writeUInt32LE(16, 16);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(16, 40);
  b.write('C2PA', 60, 'ascii'); b.writeUInt32LE(12, 64);
  return b;
}

test('下载：200 带强 ETag 与 Last-Modified，凭它续段得 206、原样回来得 304、越界得 416', async () => {
  const name = '成片+终版.mov';
  const data = bytes(5000, 1);
  fs.writeFileSync(path.join(root, name), data);

  const full = await get(name, {}, '&dl=1');
  assert.equal(full.status, 200);
  assert.equal(full.h('content-length'), '5000');
  assert.equal(full.h('accept-ranges'), 'bytes');
  assert.match(full.h('content-disposition'), /^attachment;/);
  assert.deepEqual(full.body, data);
  const etag = full.h('etag');
  assert.match(etag || '', /^"[^"]+"$/, '下载器只拿强 ETag 续传');
  assert.ok(Date.parse(full.h('last-modified')) > 0);

  const part = await get(name, { Range: 'bytes=3000-', 'If-Range': etag }, '&dl=1');
  assert.equal(part.status, 206);
  assert.equal(part.h('content-range'), 'bytes 3000-4999/5000');
  assert.equal(part.h('content-length'), '2000');
  assert.equal(part.h('etag'), etag);
  assert.deepEqual(Buffer.concat([full.body.subarray(0, 3000), part.body]), data);

  const same = await get(name, { 'If-None-Match': etag }, '&dl=1');
  assert.equal(same.status, 304);
  assert.equal(same.body.length, 0);

  const over = await get(name, { Range: 'bytes=5000-', 'If-Range': etag }, '&dl=1');
  assert.equal(over.status, 416);
  assert.equal(over.h('content-range'), 'bytes */5000');
});

test('下到一半文件被同名替换：旧 ETag 续段得到新文件整份，不拼出新旧混合的内容', async () => {
  const file = path.join(root, 'render.mov');
  fs.writeFileSync(file, bytes(4000, 1));
  const etag = (await get('render.mov', { Range: 'bytes=0-999' }, '&dl=1')).h('etag');
  const next = bytes(4000, 99);   // 大小相同，只有修改时间不同
  fs.writeFileSync(file, next);
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  const r = await get('render.mov', { Range: 'bytes=1000-', ...(etag ? { 'If-Range': etag } : {}) }, '&dl=1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, next);
});

test('视频拖动播放：不带校验头的 Range 与带 If-Range 的都给所要的那一段', async () => {
  const data = bytes(3000, 5);
  fs.writeFileSync(path.join(root, 'clip.mp4'), data);
  const head = await get('clip.mp4', { Range: 'bytes=0-' });
  assert.equal(head.status, 206);
  assert.equal(head.h('content-type'), 'video/mp4');
  assert.equal(head.h('content-disposition'), null);
  assert.deepEqual(head.body, data);
  const tail = await get('clip.mp4', { Range: 'bytes=-100', 'If-Range': head.h('etag') || '' });
  assert.equal(tail.status, 206);
  assert.deepEqual(tail.body, data.subarray(2900));
  const mid = await get('clip.mp4', { Range: 'bytes=1200-1299', 'If-Range': head.h('last-modified') || '' });
  assert.equal(mid.status, 206);
  assert.deepEqual(mid.body, data.subarray(1200, 1300));
});

test('wav 拖动播放：带尾块的文件凭播放视图的 ETag 得 206 / 304，下载仍是原文件', async () => {
  const raw = wavWithTail();
  fs.writeFileSync(path.join(root, 'song.wav'), raw);
  const play = await get('song.wav');
  assert.equal(play.status, 200);
  assert.equal(play.body.length, 60);
  const etag = play.h('etag');
  assert.ok(etag);
  const seek = await get('song.wav', { Range: 'bytes=44-', 'If-Range': etag });
  assert.equal(seek.status, 206);
  assert.equal(seek.h('content-range'), 'bytes 44-59/60');
  assert.deepEqual(seek.body, raw.subarray(44, 60));
  assert.equal((await get('song.wav', { 'If-None-Match': etag })).status, 304);
  assert.equal((await get('song.wav', { Range: 'bytes=60-', 'If-Range': etag })).status, 416);

  const dl = await get('song.wav', {}, '&dl=1');
  assert.deepEqual(dl.body, raw);
  assert.notEqual(dl.h('etag'), etag);
});

test('空文件：200 空正文，照样带校验头', async () => {
  fs.writeFileSync(path.join(root, 'empty.txt'), '');
  const r = await get('empty.txt', {}, '&dl=1');
  assert.equal(r.status, 200);
  assert.equal(r.h('content-length'), '0');
  assert.ok(r.h('etag'));
});
