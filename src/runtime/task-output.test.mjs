// 后台 shell / Monitor 输出末尾：控制通道回包的取舍、输出文件的定位与末尾读取、终端控制序列清理。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cleanTaskOutput, fromControlReply, findTaskOutputFile, readTaskOutputTail, TAIL_BYTES } from './task-output.mjs';

test('剥掉颜色与光标控制序列，\r 原地刷新只留最后一段', () => {
  assert.equal(cleanTaskOutput('\x1b[32mok\x1b[0m done'), 'ok done');
  assert.equal(cleanTaskOutput('\x1b]0;title\x07line'), 'line');
  assert.equal(cleanTaskOutput('10%\r50%\r100%\nnext'), '100%\nnext');
  assert.equal(cleanTaskOutput('crlf line\r\nnext'), 'crlf line\nnext');
  assert.equal(cleanTaskOutput(null), '');
});

test('控制通道回包：task_id 对不上（另一个客户端的回包）丢掉；旧 CLI 不带 task_id 照收', () => {
  const r = { output: 'tick 1\n', total_bytes: 7, truncated: false, task_id: 'bf8c7aow6' };
  assert.deepEqual(fromControlReply(r, 'bf8c7aow6'), { output: 'tick 1\n', totalBytes: 7, truncated: false, live: true });
  assert.equal(fromControlReply(r, 'other'), null);
  assert.deepEqual(fromControlReply({ output: 'x', total_bytes: 1, truncated: true }, 'b1'), { output: 'x', totalBytes: 1, truncated: true, live: true });
  assert.equal(fromControlReply(null, 'b1'), null);
  assert.equal(fromControlReply({ total_bytes: 1 }, 'b1'), null);
});

test('按会话与任务 id 在任务根下找输出文件；id 不合规直接不找', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'task-out-'));
  try {
    const sid = '4ea0e412-1dff-441f-9145-1a24b0572da5';
    mkdirSync(path.join(root, 'aaaa', 'other-sid', 'tasks'), { recursive: true });
    mkdirSync(path.join(root, '6d250ad9de413801', sid, 'tasks'), { recursive: true });
    const f = path.join(root, '6d250ad9de413801', sid, 'tasks', 'bf8c7aow6.output');
    writeFileSync(f, 'tick 1\n');
    assert.equal(findTaskOutputFile(sid, 'bf8c7aow6', [root]), f);
    assert.equal(findTaskOutputFile(sid, 'missing1', [root]), null);
    assert.equal(findTaskOutputFile(sid, '../x', [root]), null);
    assert.equal(findTaskOutputFile('not-a-sid!', 'bf8c7aow6', [root]), null);
    assert.equal(findTaskOutputFile(sid, 'bf8c7aow6', [path.join(root, 'nope')]), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('只读末尾 8 KiB；从多字节字符中间切开时跳过残字节', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'task-tail-'));
  try {
    const small = path.join(dir, 's.output');
    writeFileSync(small, 'hello\n');
    assert.deepEqual(readTaskOutputTail(small), { output: 'hello\n', totalBytes: 6, truncated: false, live: false });
    const big = path.join(dir, 'b.output');
    // 「中」是 3 字节：让 8 KiB 的边界落在某个字符中间
    const body = 'x'.repeat(10) + '中'.repeat(4000) + '\nEND\n';
    writeFileSync(big, body);
    const r = readTaskOutputTail(big);
    assert.equal(r.truncated, true);
    assert.equal(r.totalBytes, Buffer.byteLength(body));
    assert.ok(r.output.endsWith('\nEND\n'));
    assert.ok(!r.output.includes('�'), '开头没有半个字符');
    assert.ok(Buffer.byteLength(r.output) <= TAIL_BYTES);
    assert.equal(readTaskOutputTail(path.join(dir, 'missing.output')), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
