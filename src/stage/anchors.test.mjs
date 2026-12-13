// 演出台锚点：注册表（anchors.json）里每个名字在前端源码里都还在，前端里出现的每个 data-stage 也都登记过。
// 改组件结构时把锚点弄丢了，录制器就找不到要点的按钮、要框的卡片——这里当场报出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..', '..', 'web', 'src');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); }
    else if (/\.(svelte|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('注册表与前端里的 data-stage 一一对得上', () => {
  const reg = JSON.parse(fs.readFileSync(path.join(HERE, 'anchors.json'), 'utf8')).anchors;
  const names = new Set(reg.map((a) => a.name));
  assert.equal(names.size, reg.length, '注册表里有重名');
  const found = new Map();
  for (const f of walk(WEB)) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(/data-stage="([a-z.]+)"/g)) {
      if (!found.has(m[1])) found.set(m[1], []);
      found.get(m[1]).push(path.relative(WEB, f));
    }
  }
  const missing = [...names].filter((n) => !found.has(n));
  assert.deepEqual(missing, [], `这些锚点在前端里找不到了（组件改了结构？把属性搬到新位置）：${missing.join('、')}`);
  const extra = [...found.keys()].filter((n) => !names.has(n));
  assert.deepEqual(extra, [], `前端里有没登记的锚点，补进 src/stage/anchors.json：${extra.join('、')}`);
});
