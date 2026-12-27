// 成员的用量按来源分：几份相加等于总数，按 agent、按模型、按范围都跟着分；管理员的账本没有这一层，和以前一样。
// 做法同 devices.state.test.js：把真的 store.svelte.js 编成客户端模块，依赖换成桩。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const svelte = dirname(createRequire(join(here, '..', '..', '..', 'package.json')).resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(join(svelte, 'src', ...p)).href;
const { compileModule } = await import(url('compiler', 'index.js'));
const dir = mkdtempSync(join(tmpdir(), 'usage-store-'));
for (const [f, s] of Object.entries({ 'package.json': '{"type":"module"}', 'api.js': 'export const api = {};', 'state.js': 'export const me = { kind: "user", uid: "a" };', 'models.js': 'export const modelName = (m) => m;' })) writeFileSync(join(dir, f), s);
const code = compileModule(readFileSync(join(here, 'store.svelte.js'), 'utf8'), { filename: 'store.svelte.js', generate: 'client' }).js.code
  .replace(/from\s+['"]svelte\/internal\/client['"]/g, `from '${url('internal', 'client', 'index.js')}'`).replace(/import\s+['"]svelte\/internal\/([\w/-]+)['"];?/g, '')
  .replace("'../api.js'", "'./api.js'").replace("'../state.svelte.js'", "'./state.js'");
writeFileSync(join(dir, 'store.js'), code);
const { build, onlySide, sumHours } = await import(pathToFileURL(join(dir, 'store.js')).href);
const { query } = await import('./query.js');

const NOW = Date.parse('2026-12-20T12:00:00Z'), H = Math.floor(NOW / 3600_000);
const RAW = {
  lanes: [{ agent: 'claude', model: 'Opus', side: 's' }, { agent: 'claude', model: 'Opus', side: 'o' }, { agent: 'claude', model: 'Haiku', side: 'o' }, { agent: 'codex', model: 'GPT', side: 's' }, { agent: 'claude', model: 'Old', side: '' }],
  rows: [[H - 1, 0, 10, 0, 0, 5, 1, 1], [H - 1, 1, 100, 0, 0, 50, 1, 1], [H - 30, 2, 7, 0, 0, 0, 1, 0], [H - 30, 3, 40, 0, 0, 0, 1, 1], [H - 24 * 40, 4, 1000, 0, 0, 0, 1, 1]],
  media: [[H - 1, 2, 0, 0, 0, 's'], [H - 1, 3, 0, 0, 0, 'o']],
};

test('每一段范围里，几种来源相加等于总数；按 agent、按模型、生成量也一样', () => {
  const all = build(RAW, NOW), T = all.today;
  assert.deepEqual(all.sides, ['s', 'o', '']);
  for (const [a, b] of [[T, T], [T - 6, T], [T - 60, T]]) {
    const whole = query(all, a, b), parts = all.sides.map((s) => query(onlySide(all, s), a, b));
    assert.equal(parts.reduce((n, q) => n + q.tot.all, 0), whole.tot.all);
    assert.equal(all.sides.reduce((n, s) => n + (whole.s[s] || 0), 0), whole.tot.all);
    for (const k of ['a', 'm']) for (const id of Object.keys(whole[k])) assert.equal(parts.reduce((n, q) => n + (q[k][id]?.all || 0), 0), whole[k][id].all, id);
    assert.equal(parts.reduce((n, q) => n + q.media.img, 0), whole.media.img);
  }
});

test('只看一种来源：数对得上，同一个模型不换颜色，没用过的不列', () => {
  const all = build(RAW, NOW), own = onlySide(all, 'o'), T = all.today;
  assert.equal(query(own, T - 60, T).tot.all, 157);
  assert.deepEqual(own.agents.map((a) => a.id), ['claude']);
  assert.deepEqual(own.models.map((m) => m.id).sort(), ['Haiku', 'Opus']);
  for (const m of own.models) assert.equal(m.slot, all.models.find((x) => x.id === m.id).slot);
});

test('管理员的账本没有来源这一层', () => {
  const ds = build({ lanes: RAW.lanes.map(({ side, ...l }) => l), rows: RAW.rows, media: RAW.media.map((r) => r.slice(0, 5)) }, NOW);
  assert.deepEqual(ds.sides, []);
  assert.equal(ds.lanes.length, 4, '同一个模型并成一条');
  assert.deepEqual(query(ds, ds.today - 60, ds.today).s, {});
});

test('成员逐小时的用量按本地日期取范围', () => {
  const ds = build(RAW, NOW);
  assert.equal(sumHours([[H - 1, 5], [H - 24 * 3, 7], [H - 24 * 300, 9]], ds, ds.today - 6, ds.today), 12);
  assert.equal(sumHours(undefined, ds, 0, ds.today), 0);
});
