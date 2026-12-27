// node --test web/src/settings/ext/agy/rows.test.js —— 清单里的工具开关和工具中枢的各组对得上：少一组、插件条件写错，用户就关不掉它。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGY_HUB_TOOL_ROWS } from '../../../lib/agy/hub-tool-rows.js';
import pages from '../../manifest/agy.js';

const rows = pages.find((p) => p.id === 'agents/agy/tools').sections.flatMap((s) => s.rows).filter((r) => r.id.startsWith('agy.tool.'));
// 读源码、不引模块：服务端那份一引就会生成 config.json
const src = readFileSync(new URL('../../../../../modules/agy/server/settings.mjs', import.meta.url), 'utf8');
const KEYS = [.../DEFAULT_BRIDGE_TOOLS = Object\.freeze\(\{([\s\S]*?)\}\)/.exec(src)[1].matchAll(/^\s*(\w+): true/gm)].map((m) => m[1]);
const of = (key) => rows.find((r) => r.id === `agy.tool.${key}`);

test('中枢的每一组都有一行，对应的 Bridge 功能也对', () => {
  for (const x of AGY_HUB_TOOL_ROWS) {
    assert.ok(of(x.key), `少了 ${x.key}`);
    assert.deepEqual(of(x.key).when || [], x.plugin ? [{ plugin: x.plugin }] : [], x.key);
  }
});
test('服务器收的键都有行，除了存不下来的「统一搜索」', () => {
  assert.ok(KEYS.length > 10);
  assert.deepEqual(rows.map((r) => r.id.slice('agy.tool.'.length)).sort(), KEYS.filter((k) => k !== 'search').sort());
});
