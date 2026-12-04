// 动态壁纸参数清单（schema.js）：默认值和壁纸页自己的一样、范围合理、钳值 / 读数格式。
// schema.js 只依赖 i18n 的 t()：拷到临时目录、把那一行换成原样返回的桩再 import。
// 跑法（web 目录）：node --test src/lib/wallpaperTune/schema.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, 'schema.js'), 'utf8')
  .replace(/^import \{ t \} from '\.\.\/i18n\.js';$/m, "const t = (s, o) => (o ? s.replace(/\\{(\\w+)\\}/g, (m, k) => (k in o ? String(o[k]) : m)) : s);");
assert.ok(!src.includes("from '../i18n.js'"), '桩没换上');
const dir = mkdtempSync(join(tmpdir(), 'wptune-'));
writeFileSync(join(dir, 'schema.mjs'), src);
const S = await import(pathToFileURL(join(dir, 'schema.mjs')).href);

// 壁纸页里的默认值：public/wallpaper/<id>.js 的 const TUNE_DEF = { … };
function pageDefaults(id) {
  const js = readFileSync(join(here, '..', '..', '..', 'public', 'wallpaper', id + '.js'), 'utf8');
  const m = /const TUNE_DEF = (\{[\s\S]*?\n\});/.exec(js);
  assert.ok(m, `${id}.js 里找不到 TUNE_DEF`);
  return new Function('return ' + m[1])();
}

test('每张有参数的壁纸：清单里的键壁纸页都认，默认值两边一样', () => {
  for (const id of Object.keys(S.WP_TUNE)) {
    const page = pageDefaults(id);
    for (const it of S.tuneItems(id)) {
      assert.ok(it.key in page, `${id}.${it.key} 壁纸页不认`);
      assert.equal(it.def, page[it.key], `${id}.${it.key} 默认值：清单 ${it.def}，壁纸页 ${page[it.key]}`);
    }
  }
});

test('月尘夜里光的总量默认 0.40×（维护者 12-04 定的）', () => {
  assert.equal(S.tuneDefaults('moondust').tyn, 0.4);
});

test('范围、步长合理，键不重复，默认值落在范围里、正好在步长上', () => {
  for (const id of Object.keys(S.WP_TUNE)) {
    const seen = new Set();
    for (const g of S.WP_TUNE[id]) {
      assert.ok(g.id && g.label && g.items.length, `${id} 有空组`);
      for (const it of g.items) {
        assert.ok(!seen.has(it.key), `${id}.${it.key} 重复`); seen.add(it.key);
        assert.ok(it.min < it.max && it.step > 0, `${id}.${it.key} 范围 / 步长`);
        assert.ok(it.def >= it.min && it.def <= it.max, `${id}.${it.key} 默认值出界`);
        assert.equal(S.clampTune(it, it.def), it.def, `${id}.${it.key} 默认值不在步长上`);
        assert.ok(['x', 'm', 'mps', 'pct', ''].includes(it.unit), `${id}.${it.key} 单位`);
      }
    }
  }
});

test('clampTune：钳进范围、落到步长上、坏值给 null', () => {
  const it = { min: 0, max: 3, step: 0.05 };
  assert.equal(S.clampTune(it, 9), 3);
  assert.equal(S.clampTune(it, -1), 0);
  assert.equal(S.clampTune(it, 1.234), 1.25);
  assert.equal(S.clampTune(it, '0.4'), 0.4);
  for (const bad of [null, '', 'abc', NaN, Infinity, undefined]) assert.equal(S.clampTune(it, bad), null);
  assert.equal(S.clampTune({ min: 0, max: 0.012, step: 0.0002 }, 0.00413), 0.0042);
});

test('normalizeTune：只收认识的键，坏值、出界值不会把壁纸弄坏', () => {
  const o = S.normalizeTune('moondust', { tyn: 99, halo: 'x', bogus: 5, beamLen: 7.04 });
  assert.equal(o.tyn, 3);
  assert.equal(o.halo, 1);
  assert.equal(o.beamLen, 7);
  assert.ok(!('bogus' in o));
  assert.deepEqual(S.normalizeTune('moondust', null), S.tuneDefaults('moondust'));
  assert.deepEqual(S.normalizeTune('moondust', 'junk'), S.tuneDefaults('moondust'));
});

test('fmtTune：各单位的读数', () => {
  assert.equal(S.fmtTune({ unit: 'x', step: 0.02 }, 0.4), '0.40×');
  assert.equal(S.fmtTune({ unit: 'pct', step: 0.01 }, 0.95), '95%');
  assert.equal(S.fmtTune({ unit: 'm', step: 0.1 }, 6), '6.0 米');
  assert.equal(S.fmtTune({ unit: 'mps', step: 0.05 }, 0.9), '0.90 米/秒');
  assert.equal(S.fmtTune({ unit: '', step: 0.0002 }, 0.004), '0.0040');
  assert.equal(S.fmtTune({ unit: '', step: 0.005 }, 0.32), '0.320');
});

test('没有参数的壁纸：什么都没有', () => {
  assert.equal(S.wpTunable('xiandu'), false);
  assert.equal(S.wpTunable('flux'), false);
  assert.deepEqual(S.tuneItems('xiandu'), []);
  assert.deepEqual(S.tuneDefaults('nope'), {});
});
