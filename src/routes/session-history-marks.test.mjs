// 历史重建里的系统提示行与半截回答（history-parse.mjs + runtime/info-line.mjs），与直播 sys_line / reply_cut 同形：
//   · 落了盘的 system/informational（notice 及以上）→ sys 段；info 级不出；
//   · isAbortedMidStream 的回答末尾挂 cut 段；紧跟着「[Request interrupted by user]」的（用户自己停的）不挂。
// 记录形状取自 2.1.348 真 CLI 打断探针与本机 transcript 里实有的 informational。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-hist-marks-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const { readSessionMessages } = await import('./sessions.mjs');

let clock = 0;
const ts = () => new Date(Date.UTC(2026, 11, 15, 10, 0, 0, ++clock)).toISOString();
const line = (o) => JSON.stringify({ isSidechain: false, timestamp: ts(), ...o });
const user = (uuid, parentUuid, text, extra = {}) => line({ type: 'user', uuid, parentUuid, ...extra, message: { role: 'user', content: [{ type: 'text', text }] } });
const asst = (uuid, parentUuid, text, mid, extra = {}) => line({ type: 'assistant', uuid, parentUuid, ...extra, message: { id: mid, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } });
const info = (uuid, parentUuid, level, content, extra = {}) => line({ type: 'system', subtype: 'informational', uuid, parentUuid, level, content, isMeta: false, ...extra });
const write = (name, lines) => { const f = path.join(tmp, name + '.jsonl'); writeFileSync(f, lines.join('\n') + '\n'); return f; };
const kinds = (m) => m.segments.map((s) => s.kind);

test('系统提示行：notice / warning 落成 sys 段（原位），info 不出', async () => {
  const msgs = await readSessionMessages(write('info', [
    user('u1', null, '继续'),
    info('i0', 'u1', 'info', 'only in transcript mode'),
    info('i1', 'u1', 'notice', 'Compacted using a summary written while you were away · turn off with "idleCompaction": false in settings.json'),
    asst('a1', 'i1', '好的。', 'msg_1'),
    info('i2', 'a1', 'warning', 'Claude can\'t use thinking from another organization\nClaude\'s earlier thinking was written while you were signed in to another organization.', { tag: 'x_tag' }),
  ]));
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant']);
  const a = msgs[1];
  assert.deepEqual(kinds(a), ['sys', 'text', 'sys']);
  assert.equal(a.segments[0].level, 'notice');
  assert.equal(a.segments[2].level, 'warning');
  assert.equal(a.segments[2].tag, 'x_tag');
  assert.match(a.segments[2].text, /^Claude can't use thinking from another organization\n/);
});

test('半截回答：连接中断留下的 isAbortedMidStream 挂 cut；用户停止的不挂', async () => {
  const broken = await readSessionMessages(write('cut', [
    user('u1', null, '写个故事'),
    asst('a1', 'u1', '**The Last Watch**\n\nFor thirty-one years', 'msg_1', { isAbortedMidStream: true }),
  ]));
  assert.deepEqual(kinds(broken[1]), ['text', 'cut']);

  const stopped = await readSessionMessages(write('stopped', [
    user('u1', null, '写个故事'),
    asst('a1', 'u1', '**The Last Watch**\n\nFor thirty-one years', 'msg_1', { isAbortedMidStream: true }),
    user('u2', 'a1', '[Request interrupted by user]', { interruptedByCancel: true }),
  ]));
  assert.deepEqual(stopped.map((m) => m.role), ['user', 'assistant'], '停止标记不渲染成用户气泡');
  assert.deepEqual(kinds(stopped[1]), ['text']);

  const normal = await readSessionMessages(write('normal', [user('u1', null, 'hi'), asst('a1', 'u1', '你好', 'msg_1')]));
  assert.deepEqual(kinds(normal[1]), ['text']);
});
