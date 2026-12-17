// 代码审查结论（ReportFindings）进工具行输入子集（tool-summary.mjs reportFindings）与文件回退跳过数（claude-rewind.mjs rewindSkips）。
// 字段形状照 SDK 0.3.348 的 sdk-tools.d.ts / sdk.d.ts；旧 CLI 没有 severity / skipped* 时什么都不多带。
import test from 'node:test';
import assert from 'node:assert/strict';
import { toolInputSubset } from './tool-summary.mjs';
import { rewindSkips } from '../agents/claude-rewind.mjs';

test('ReportFindings：逐条带位置、结论（优先 short_summary）、分级；没有 severity 就不带', () => {
  const sub = toolInputSubset('ReportFindings', {
    level: 'high',
    findings: [
      { file: 'src/a.mjs', line: 12, summary: 'Long statement of the defect', short_summary: 'Null deref on empty list', failure_scenario: '[] → crash', severity: 'important', verdict: 'CONFIRMED' },
      { file: 'src/b.mjs', summary: 'Old bug', failure_scenario: 'x', severity: 'pre_existing' },
      { file: 'src/c.mjs', line: 0, summary: 'Nit', failure_scenario: 'y' },
      { file: 'src/d.mjs', summary: 'bad sev', failure_scenario: 'z', severity: 'critical' },
      null,
    ],
  });
  assert.deepEqual(sub.findings, [
    { file: 'src/a.mjs', summary: 'Null deref on empty list', line: 12, severity: 'important', verdict: 'CONFIRMED' },
    { file: 'src/b.mjs', summary: 'Old bug', severity: 'pre_existing' },
    { file: 'src/c.mjs', summary: 'Nit' },
    { file: 'src/d.mjs', summary: 'bad sev' },
  ]);
  assert.equal(toolInputSubset('Read', { file_path: 'x', findings: [{ file: 'a' }] }).findings, undefined, '只认 ReportFindings');
  assert.equal(toolInputSubset('ReportFindings', { findings: new Array(40).fill({ file: 'f', summary: 's', failure_scenario: '' }) }).findings.length, 32);
});

test('回退跳过数：skippedLinks 是总数、skippedForFailedBackup 是其中备份失败的；旧 CLI 恒 0', () => {
  assert.deepEqual(rewindSkips({ canRewind: true, filesChanged: ['a'] }), { total: 0, backup: 0 });
  assert.deepEqual(rewindSkips({ canRewind: true, skippedLinks: 3, skippedForFailedBackup: 2 }), { total: 3, backup: 2 });
  assert.deepEqual(rewindSkips({ canRewind: true, skippedLinks: 1 }), { total: 1, backup: 0 });
  assert.deepEqual(rewindSkips({ canRewind: true, skippedForFailedBackup: 2 }), { total: 2, backup: 2 }, 'dryRun 只带备份失败数');
  assert.deepEqual(rewindSkips(null), { total: 0, backup: 0 });
});
