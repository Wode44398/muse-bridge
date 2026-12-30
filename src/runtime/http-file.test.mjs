import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { isPathInside, mimeType, parseByteRange, safeJoin, streamFile, wavPlayableView } from './http-file.mjs';

test('safeJoin keeps rebuilt paths inside the root on both separator styles', () => {
  const root = path.resolve('C:\\workspace');
  assert.equal(safeJoin(root, 'docs/readme.md'), path.join(root, 'docs', 'readme.md'));
  assert.equal(safeJoin(root, '../../Windows/system.ini'), path.join(root, 'Windows', 'system.ini'));
  assert.equal(safeJoin(root, 'D:\\outside\\file.txt'), path.join(root, 'outside', 'file.txt'));
});

test('isPathInside resolves symlinks before authorizing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-http-file-'));
  const root = path.join(dir, 'root');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, 'inside.txt'), 'ok');
  fs.writeFileSync(path.join(outside, 'outside.txt'), 'no');
  try {
    assert.equal(isPathInside(path.join(root, 'inside.txt'), root), true);
    assert.equal(isPathInside(path.join(outside, 'outside.txt'), root), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mimeType shares real metadata types but neutralizes active inline content', () => {
  assert.equal(mimeType('clip.mp4'), 'video/mp4');
  assert.equal(mimeType('note.md'), 'text/markdown; charset=utf-8');
  assert.equal(mimeType('page.html', { safe: true }), 'text/plain; charset=utf-8');
  assert.equal(mimeType('shape.svg', { safe: true }), 'text/plain; charset=utf-8');
});

test('parseByteRange handles bounded, open and suffix ranges consistently', () => {
  assert.deepEqual(parseByteRange(undefined, 100), null);
  assert.deepEqual(parseByteRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(parseByteRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange('bytes=-500', 100), { start: 0, end: 99 });
});

test('parseByteRange rejects malformed, multi and unsatisfiable ranges', () => {
  for (const value of ['bytes=-', 'bytes=100-', 'bytes=20-10', 'bytes=0-1,4-5', 'items=0-1']) {
    assert.deepEqual(parseByteRange(value, 100), { unsatisfiable: true });
  }
  assert.deepEqual(parseByteRange('bytes=0-0', 0), { unsatisfiable: true });
});

test('0 字节文件（刚新建的空 md）整份回 200 + 空正文，不抛错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-empty-'));
  const file = path.join(dir, '1.md');
  fs.writeFileSync(file, '');
  const srv = http.createServer((req, res) => streamFile(req, res, file, { contentType: 'text/markdown', wavPlayable: true }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch('http://127.0.0.1:' + srv.address().port + '/');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-length'), '0');
    assert.equal((await r.arrayBuffer()).byteLength, 0);
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validators：同名覆盖后旧 ETag 不再命中 304，If-Range 对不上就整份重发', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-val-'));
  const file = path.join(dir, 'desk.mp4');
  fs.writeFileSync(file, Buffer.alloc(20, 1));
  const srv = http.createServer((req, res) => streamFile(req, res, file, { cacheControl: 'private, no-cache', validators: true }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port + '/';
  try {
    const a = await fetch(base, { headers: { Range: 'bytes=0-9' } });
    assert.equal(a.status, 206);
    const etag1 = a.headers.get('etag');
    assert.ok(etag1 && a.headers.get('last-modified'));
    await a.arrayBuffer();
    const same = await fetch(base, { headers: { 'If-None-Match': etag1 } });
    assert.equal(same.status, 304);

    fs.writeFileSync(file, Buffer.alloc(35, 2));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const fresh = await fetch(base, { headers: { 'If-None-Match': etag1 } });
    assert.equal(fresh.status, 200);
    assert.notEqual(fresh.headers.get('etag'), etag1);
    assert.equal((await fresh.arrayBuffer()).byteLength, 35);

    const stale = await fetch(base, { headers: { Range: 'bytes=10-19', 'If-Range': etag1 } });
    assert.equal(stale.status, 200);
    assert.equal((await stale.arrayBuffer()).byteLength, 35);
    const ok = await fetch(base, { headers: { Range: 'bytes=10-19', 'If-Range': fresh.headers.get('etag') } });
    assert.equal(ok.status, 206);
    assert.equal(ok.headers.get('content-range'), 'bytes 10-19/35');
    await ok.arrayBuffer();
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// wav 拼一个：fmt + data(len) + 可选尾块
function wav({ dataLen = 16, tail = 0, claimed } = {}) {
  const fmt = Buffer.alloc(24); fmt.write('fmt ', 0, 'ascii'); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(2, 10); fmt.writeUInt32LE(48000, 12); fmt.writeUInt32LE(192000, 16); fmt.writeUInt16LE(4, 20); fmt.writeUInt16LE(16, 22);
  const dh = Buffer.alloc(8); dh.write('data', 0, 'ascii'); dh.writeUInt32LE(claimed ?? dataLen, 4);
  const data = Buffer.alloc(dataLen, 7);
  const t = tail ? Buffer.concat([Buffer.from('C2PA', 'ascii'), Buffer.from([tail - 8, 0, 0, 0]), Buffer.alloc(tail - 8, 9)]) : Buffer.alloc(0);
  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), fmt, dh, data, t]);
  const riff = Buffer.alloc(8); riff.write('RIFF', 0, 'ascii'); riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test('wav 播放视图：data 块后的尾块（C2PA）不发、RIFF 总长跟着改；没有尾块 / data 长度是占位值的原样', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-wav-'));
  const file = path.join(dir, 'm.wav');
  const raw = wav({ dataLen: 16, tail: 20 });
  fs.writeFileSync(file, raw);
  const srv = http.createServer((req, res) => streamFile(req, res, file, { contentType: 'audio/wav', wavPlayable: !req.url.includes('dl') }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port + '/';
  try {
    const v = wavPlayableView(file, fs.statSync(file));
    assert.equal(v.size, 60);
    const all = Buffer.from(await (await fetch(base)).arrayBuffer());
    assert.equal(all.length, 60);
    assert.equal(all.readUInt32LE(4), 52, 'RIFF 总长 = 视图长度 - 8');
    assert.deepEqual(all.subarray(8), raw.subarray(8, 60));
    // 分段跨过改写过的头、从头中间开始、超出视图
    const a = await fetch(base, { headers: { Range: 'bytes=2-11' } });
    assert.equal(a.status, 206);
    assert.equal(a.headers.get('content-range'), 'bytes 2-11/60');
    assert.deepEqual(Buffer.from(await a.arrayBuffer()), all.subarray(2, 12));
    const b = await fetch(base, { headers: { Range: 'bytes=50-' } });
    assert.equal(b.headers.get('content-range'), 'bytes 50-59/60');
    assert.deepEqual(Buffer.from(await b.arrayBuffer()), raw.subarray(50, 60));
    assert.equal((await fetch(base, { headers: { Range: 'bytes=60-' } })).status, 416);
    // 下载：原文件
    const d = Buffer.from(await (await fetch(base + 'dl')).arrayBuffer());
    assert.deepEqual(d, raw);

    fs.writeFileSync(path.join(dir, 'plain.wav'), wav({ dataLen: 16 }));
    assert.equal(wavPlayableView(path.join(dir, 'plain.wav'), fs.statSync(path.join(dir, 'plain.wav'))), null);
    fs.writeFileSync(path.join(dir, 'stream.wav'), wav({ dataLen: 16, claimed: 0xffffffff }));
    assert.equal(wavPlayableView(path.join(dir, 'stream.wav'), fs.statSync(path.join(dir, 'stream.wav'))), null);
    fs.writeFileSync(path.join(dir, 'x.mp3'), raw);
    assert.equal(wavPlayableView(path.join(dir, 'x.mp3'), fs.statSync(path.join(dir, 'x.mp3'))), null);
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validators + wavPlayable：播放视图自己的 ETag 能续段、能 304；与原文件的 ETag 互不相认', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-wav-val-'));
  const file = path.join(dir, 'm.wav');
  const raw = wav({ dataLen: 16, tail: 20 });
  fs.writeFileSync(file, raw);
  const srv = http.createServer((req, res) => streamFile(req, res, file, {
    contentType: 'audio/wav', cacheControl: 'private, max-age=30', validators: true, wavPlayable: !req.url.includes('dl'),
  }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port + '/';
  const get = async (url, headers = {}) => {
    const r = await fetch(url, { headers });
    return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) };
  };
  try {
    const play = await get(base);
    const orig = await get(base + 'dl');
    assert.equal(play.body.length, 60);
    assert.deepEqual(orig.body, raw);
    const playTag = play.headers.get('etag');
    const origTag = orig.headers.get('etag');
    assert.notEqual(playTag, origTag, '两种内容不同，ETag 也要不同');

    // 播放器每次拖动都会把收到的 ETag 原样带回来：认不出自己的 ETag 就每次都是整份
    const seek = await get(base, { Range: 'bytes=50-', 'If-Range': playTag });
    assert.equal(seek.status, 206);
    assert.equal(seek.headers.get('content-range'), 'bytes 50-59/60');
    assert.equal(seek.headers.get('etag'), playTag);
    assert.deepEqual(seek.body, raw.subarray(50, 60));
    const same = await get(base, { 'If-None-Match': playTag });
    assert.equal(same.status, 304);
    assert.equal(same.headers.get('etag'), playTag);
    assert.equal(same.body.length, 0);

    // 拿原文件的 ETag 来续播放视图（或反过来）：是另一份内容，必须整份重发
    const cross = await get(base, { Range: 'bytes=50-', 'If-Range': origTag });
    assert.equal(cross.status, 200);
    assert.deepEqual(cross.body, play.body);
    assert.equal((await get(base, { 'If-None-Match': origTag })).status, 200);
    const back = await get(base + 'dl', { Range: 'bytes=50-', 'If-Range': playTag });
    assert.equal(back.status, 200);
    assert.deepEqual(back.body, raw);
    const resume = await get(base + 'dl', { Range: 'bytes=50-', 'If-Range': origTag });
    assert.equal(resume.status, 206);
    assert.deepEqual(resume.body, raw.subarray(50));
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
