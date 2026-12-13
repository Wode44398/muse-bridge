// 老扩展配新核心（整分支审查 N）：scripts/check-core-compat.mjs 的 import 解析，与 session-family 留给老扩展的 registerFamilyAgent 空壳。
// 真对照某个版本：node --import ./src/modules/register.mjs scripts/check-core-compat.mjs [ref=main]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT ||= mkdtempSync(path.join(tmpdir(), 'core-compat-test-'));
const { importsOf } = await import('../../scripts/check-core-compat.mjs');

test('importsOf：具名 / 改名 / 默认 / 命名空间用法 / export from / 动态 import 解构都认，注释与路径里的字样不算', () => {
  const src = `// 核心媒体库（src/vertex-media.mjs）
import { a, b as c } from '@bridge/core/x.mjs';
import D, { e } from "@bridge/core/y.mjs";
import * as media from '@bridge/core/vertex-media.mjs';
export { f } from '@bridge/core/z.mjs';
const { g, h: hh } = await import('@bridge/core/w.mjs');
media.list(); /* media.hidden() */ media.get(1);
`;
  const got = {};
  for (const { spec, names } of importsOf(src)) got[spec] = [...(got[spec] || []), ...names];
  assert.deepEqual(got['x.mjs'], ['a', 'b']);
  assert.deepEqual(got['y.mjs'].sort(), ['default', 'e']);
  assert.deepEqual(got['vertex-media.mjs'].sort(), ['get', 'list']);
  assert.deepEqual(got['z.mjs'], ['f']);
  assert.deepEqual(got['w.mjs'], ['g', 'h']);
});

test('registerFamilyAgent：老扩展在顶层调它不抛错、拿到注销函数，同一家只记一行日志', async () => {
  const F = await import('../runtime/session-family.mjs');
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    const off = F.registerFamilyAgent('agy', { state: () => 'idle', deliver: async () => ({ ok: true }) });
    assert.equal(typeof off, 'function');
    off();
    F.registerFamilyAgent('agy', {});
  } finally { console.log = orig; }
  assert.equal(logs.filter((l) => l.includes('registerFamilyAgent')).length, 1);
  assert.equal(F.agentOf({ key: 'compat', kind: 'admin', dataDir: process.env.BRIDGE_DATA_ROOT }, 'aaaaaaaa-0000-4000-8000-000000000001'), 'claude', '没登记成别家');
});

test('老扩展只导出顶层 agentOps（main 上的 agy、Codex）：registry 回落认它，同一家有 collab.<agent>.ops 时 moduleAgentOps 只认新的（见 drivers.test）', async () => {
  const { legacyAgentOpsOf } = await import('./registry.mjs');
  const ops = { list() {} };
  assert.equal(legacyAgentOpsOf({ agentOps: { agy: ops } }, 'agy'), ops);
  assert.equal(legacyAgentOpsOf({ agentOps: { agy: ops } }, 'codex'), null);
  assert.equal(legacyAgentOpsOf({}, 'agy'), null);
  assert.equal(legacyAgentOpsOf({ agentOps: { toString: 1 } }, 'toString'), null);
});
