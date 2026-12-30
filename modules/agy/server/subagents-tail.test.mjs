// 大转录的增量读取：上次读到哪一步，之后的步骤就要一步不少，不能只看固定长度的文件末尾
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFullTranscriptAsUpdates, readLatestTranscriptStepIndex, readTranscriptStepsAfter } from './subagents.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-tail-'));
after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const step = (i, content) => JSON.stringify({ step_index: i, type: 'PLANNER_RESPONSE', status: 'DONE', content });
function transcript(sid, lines) {
  const dir = path.join(tmp, 'brain', sid, '.system_generated', 'logs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'transcript_full.jsonl'), lines.join('\n') + '\n');
}

test('超过 32MB 的转录：两次轮询之间新增几百 KB，新步骤一步不少', () => {
  const sid = '11111111-0000-4000-8000-000000000001';
  const old = Array.from({ length: 34 }, (_, i) => step(i, 'x'.repeat(1024 * 1024)));
  transcript(sid, [...old, step(34, '甲' + 'a'.repeat(200_000)), step(35, '乙' + 'b'.repeat(900_000)), step(36, '丙')]);

  const got = readTranscriptStepsAfter(tmp, sid, 33);
  assert.deepEqual(got.map((s) => [s.step_index, s.content[0], s.content.length]), [[34, '甲', 200_001], [35, '乙', 900_001], [36, '丙', 1]]);
  assert.deepEqual(readTranscriptStepsAfter(tmp, sid, 36), []);
  assert.equal(readLatestTranscriptStepIndex(tmp, sid).stepIndex, 36);

  const first = readFullTranscriptAsUpdates(tmp, sid).updates[0];
  assert.equal(first.params.update.content.text.length, 1024 * 1024, '重建历史从第一步开始');
  assert.equal(readTranscriptStepsAfter(tmp, sid, -1).length, 37);
});

test('最后一步自己就超过一次读取的长度：仍认得出最新步号', () => {
  const sid = '11111111-0000-4000-8000-000000000002';
  transcript(sid, [step(0, 'a'), step(1, '长'.repeat(400_000))]);
  assert.equal(readLatestTranscriptStepIndex(tmp, sid).stepIndex, 1);
  assert.deepEqual(readTranscriptStepsAfter(tmp, sid, 0).map((s) => s.step_index), [1]);
});

test('没有步号的记录按行号算，两处口径一致', () => {
  const sid = '11111111-0000-4000-8000-000000000003';
  transcript(sid, Array.from({ length: 400 }, (_, i) => JSON.stringify({ type: 'GENERIC', content: `${i}`.padEnd(1000, '.') })));
  assert.equal(readLatestTranscriptStepIndex(tmp, sid).stepIndex, 399);
  assert.deepEqual(readTranscriptStepsAfter(tmp, sid, 397).map((s) => s.step_index), [398, 399]);
});
