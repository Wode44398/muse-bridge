// 手机本地大文件分块读写（lib/localfs.js localReadBlob / localWriteBlob）：用模拟的原生桥（window.AndroidStore）跑真代码。
// 新 apk 走 localReadB64At / localWriteB64Chunk 一块块过 JS 桥；旧 apk 没有这两个接口时退回整份读写（读限 8MB）。
import test from 'node:test';
import assert from 'node:assert/strict';

// Node 没有 FileReader：只补 readAsDataURL 这一个用到的方法
globalThis.FileReader = class {
  readAsDataURL(blob) {
    blob.arrayBuffer().then(
      (ab) => { this.result = 'data:application/octet-stream;base64,' + Buffer.from(ab).toString('base64'); this.onload?.(); },
      (e) => { this.error = e; this.onerror?.(); },
    );
  }
};

const files = new Map();
const calls = { read: [], write: [], deleted: [] };
let failWriteAt = -1;   // 第几次追加写返回失败（-1 = 不失败）
const chunkApi = {
  localReadB64At(rel, off, len) {
    calls.read.push([off, len]);
    const buf = files.get(rel);
    if (!buf) return null;
    return buf.subarray(off, off + Math.min(len, 4 * 1024 * 1024)).toString('base64');
  },
  localWriteB64Chunk(rel, b64, append) {
    calls.write.push(append);
    if (append && calls.write.length - 1 === failWriteAt) return JSON.stringify({ ok: false, error: 'disk full' });
    const data = Buffer.from(b64, 'base64');
    if (!append) files.set(rel, data);
    else if (!files.has(rel)) return JSON.stringify({ ok: false, error: 'missing' });
    else files.set(rel, Buffer.concat([files.get(rel), data]));
    return JSON.stringify({ ok: true, name: rel.split('/').pop() });
  },
};
const base = {
  localList: () => '{"items":[]}',
  localReadB64: (rel) => (files.has(rel) ? files.get(rel).subarray(0, 8 * 1024 * 1024).toString('base64') : null),
  localStat: (rel) => (files.has(rel) ? JSON.stringify({ ok: true, size: files.get(rel).length }) : '{}'),
  localWrite(rel, content, b64) { files.set(rel, Buffer.from(content, b64 ? 'base64' : 'utf8')); return JSON.stringify({ ok: true, name: rel.split('/').pop() }); },
  localDelete(rel) { calls.deleted.push(rel); files.delete(rel); return '{"ok":true}'; },
};
globalThis.window = { addEventListener() {}, removeEventListener() {}, AndroidStore: { ...base, ...chunkApi } };

const { localReadBlob, localWriteBlob, hasLocalChunkIO } = await import('./localfs.js');

const bytes = (n, seed = 7) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };
const reset = () => { calls.read = []; calls.write = []; calls.deleted = []; failWriteAt = -1; };
const blobBuf = async (blob) => Buffer.from(await blob.arrayBuffer());

test('新 apk：大文件按 2MB 分块读回完整内容（超过旧接口的 8MB）', async () => {
  reset();
  const src = bytes(9 * 1024 * 1024 + 3);
  files.set('r/big.mp4', src);
  assert.equal(hasLocalChunkIO(), true);
  const blob = await localReadBlob('r/big.mp4', 'video/mp4');
  assert.equal(blob.type, 'video/mp4');
  assert.ok((await blobBuf(blob)).equals(src));
  assert.equal(calls.read.length, 5);                       // 4 块满的 + 1 块尾巴
  assert.deepEqual(calls.read.map((c) => c[0]), [0, 2, 4, 6, 8].map((m) => m * 1024 * 1024));
});

test('新 apk：正好是整块倍数时读到空串收尾；空文件回空 Blob；不存在回 null', async () => {
  reset();
  const src = bytes(4 * 1024 * 1024);
  files.set('r/even.bin', src);
  assert.ok((await blobBuf(await localReadBlob('r/even.bin'))).equals(src));
  assert.equal(calls.read.length, 3);
  files.set('r/empty.txt', Buffer.alloc(0));
  assert.equal((await localReadBlob('r/empty.txt')).size, 0);
  assert.equal(await localReadBlob('r/nope'), null);
});

test('新 apk：大文件分块写，第一块覆盖写、后面追加，内容一致', async () => {
  reset();
  const src = bytes(5 * 1024 * 1024 + 11, 3);
  const r = await localWriteBlob('r/attachments/clip.mov', new Blob([src]));
  assert.deepEqual(r, { ok: true, name: 'clip.mov' });
  assert.deepEqual(calls.write, [false, true, true]);
  assert.ok(files.get('r/attachments/clip.mov').equals(src));
});

test('新 apk：空文件也写一次；中途写失败报错并删掉写了一半的残件', async () => {
  reset();
  assert.deepEqual(await localWriteBlob('r/zero.txt', new Blob([])), { ok: true, name: 'zero.txt' });
  assert.deepEqual(calls.write, [false]);
  reset();
  failWriteAt = 2;
  const r = await localWriteBlob('r/half.bin', new Blob([bytes(5 * 1024 * 1024)]));
  assert.equal(r.error, 'disk full');
  assert.deepEqual(calls.deleted, ['r/half.bin']);
  assert.equal(files.has('r/half.bin'), false);
});

test('旧 apk（没有分块接口）：读超过 8MB 回 null 不传截断件，小文件整份读；写退回整份 localWrite', async () => {
  globalThis.window.AndroidStore = { ...base };
  try {
    assert.equal(hasLocalChunkIO(), false);
    files.set('r/old-big.bin', bytes(8 * 1024 * 1024 + 1));
    assert.equal(await localReadBlob('r/old-big.bin'), null);
    const small = bytes(1000);
    files.set('r/old-small.bin', small);
    assert.ok((await blobBuf(await localReadBlob('r/old-small.bin'))).equals(small));
    const r = await localWriteBlob('r/old-out.bin', new Blob([small]));
    assert.equal(r.ok, true);
    assert.ok(files.get('r/old-out.bin').equals(small));
  } finally {
    globalThis.window.AndroidStore = { ...base, ...chunkApi };
  }
});
