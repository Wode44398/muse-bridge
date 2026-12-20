import test from 'node:test';
import assert from 'node:assert/strict';
import { http, download, isTransient, AdapterError } from './http.mjs';
import { openaiAdapter } from './openai.mjs';
import { arkAdapter } from './ark.mjs';
import { minimaxAdapter } from './minimax.mjs';

const url = 'https://test.invalid/result';
async function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { await run(); } finally { globalThis.fetch = original; }
}

test('收到响应头后，文件正文仍受超时与取消控制', { timeout: 3000 }, async () => {
  for (const code of ['timeout', 'aborted']) {
    const ac = new AbortController();
    let reading = false;
    await withFetch(async (_, { signal }) => ({
      ok: true,
      arrayBuffer() {
        reading = true;
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          if (code === 'aborted') ac.abort();
        });
      },
    }), async () => {
      await assert.rejects(download(url, { timeoutMs: 40, signal: ac.signal }),
        (e) => e instanceof AdapterError && e.code === code);
      assert.ok(reading);
    });
  }
});

test('断流可重查，不归入未连接上游的提交错误', async () => {
  const broken = async () => { throw new Error('ENOTFOUND'); };
  await withFetch(async () => ({ ok: true, text: broken, arrayBuffer: broken }), async () => {
    for (const raw of [true, false]) {
      await assert.rejects(http(url, { raw, method: 'POST' }), (e) =>
        e.code === 'body_read' && isTransient(e) && e.detail === 'ENOTFOUND');
    }
  });
});

test('文件响应保留状态、类型与字节，也能读文本和空响应', async () => {
  const data = Buffer.from([0, 255, 42]);
  await withFetch(async () => new Response(data, { status: 206, headers: { 'content-type': 'video/mp4' } }), async () => {
    const r = await http(url, { raw: true });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-type'), 'video/mp4');
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), data);
  });
  await withFetch(async () => new Response('文件'), async () => assert.equal(await (await http(url, { raw: true })).text(), '文件'));
  await withFetch(async () => new Response(null, { status: 204 }), async () => assert.equal((await http(url, { raw: true })).body, null));
});

test('生成成功后，取文件遇到 429 不能重新提交整轮生成', async () => {
  for (const [adapter, kind, model] of [
    [openaiAdapter, 'image', 'gpt-image-1'],
    [arkAdapter, 'image', 'doubao-seedream-5-0-pro-260628'],
    [minimaxAdapter, 'speech', 'speech-02-hd'],
  ]) {
    const events = [];
    const ctx = { secret: { key: 'test' }, signal: new AbortController().signal, submitted() { events.push('submitted'); } };
    const provider = { dialect: adapter.dialect, baseUrl: 'https://test.invalid', authStyle: 'bearer' };
    await withFetch(async (_, { method }) => {
      events.push(method);
      if (method === 'POST') return new Response(JSON.stringify({ data: kind === 'image' ? [{ url }] : { audio: url } }));
      return new Response('limited', { status: 429 });
    }, async () => {
      await assert.rejects(adapter.run({ kind, model, prompt: '测试', params: {}, inputs: [] }, provider, ctx), (e) => e.status === 429);
      assert.deepEqual(events, ['POST', 'submitted', 'GET'], model);
    });
  }
});
