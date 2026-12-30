// 旧会话从会话记录末尾还原占用。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contextFromTranscript, fillOf } from './ctx-transcript.mjs';

const say = (n, o = {}) => JSON.stringify({ type: 'assistant', timestamp: '2026-12-27T00:00:00Z', message: { model: 'claude-opus-5-6', usage: { input_tokens: 10, cache_read_input_tokens: n, output_tokens: 5 } }, ...o });

test('取最后一次主对话调用：子 agent、合成的报错、截断的半行都跳过', () => {
  const lines = ['ge":{"usage":{}}', say(1000), say(2000), say(9999, { isSidechain: true }), JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', usage: { input_tokens: 0 } } }), '{"type":"user"}', ''];
  assert.equal(fillOf(lines).used, 2015);
  assert.equal(fillOf(['{"type":"user"}']), null);
});

test('最后做的是压缩：按压缩后剩下的算', () => {
  const cut = JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 17_000 } });
  assert.equal(fillOf([say(500_000), cut]).used, 17_000);
  assert.equal(fillOf([say(500_000), cut, say(20_000)]).used, 20_015);
});

test('文件：官方型号按原生窗口算比例；没登记过的第三方型号窗口说不准，不给', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ctx-tr-'));
  try {
    const f = path.join(dir, 'a.jsonl'), g = path.join(dir, 'b.jsonl');
    writeFileSync(f, say(99_985) + '\n');
    writeFileSync(g, say(100, { message: { model: 'some-model', usage: { input_tokens: 100 } } }) + '\n');
    const r = contextFromTranscript(f, 's');
    assert.deepEqual([r.used, r.total, r.pct, r.sessionId], [100_000, 1_000_000, 10, 's']);
    assert.equal(contextFromTranscript(g, 's'), null);
    assert.equal(contextFromTranscript(path.join(dir, 'none.jsonl'), 's'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
