// 闪动检测的自测：标定样稿每个版本带一种已知毛病，核对检测既抓得到、又不冤枉干净的那一版。
// 改了 analyze.mjs 的判据或阈值之后跑：node web/demokit/check/selftest.mjs（约一分半，开一个无头 Edge）
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { KIT } from '../cli/paths.mjs';
import { check } from './run.mjs';

const EXPECT = {
  干净: [],
  两只表: ['tear'],
  换材质闪一帧: ['blip'],
  新旧同时占位: ['bounce'],
  抢属性: ['conflict'],
};

const r = await check(join(KIT, 'check/fixtures/flicker-demo'), { out: join(tmpdir(), 'demokit-selftest') });
let bad = 0;
for (const [variant, kinds] of Object.entries(EXPECT)) {
  const got = new Set(r.issues.filter((i) => i.variant === variant).map((i) => i.kind));
  const missing = kinds.filter((k) => !got.has(k));
  const extra = kinds.length ? [] : [...got];
  const ok = !missing.length && !extra.length;
  if (!ok) bad++;
  console.log(`${ok ? '对' : '错'}  ${variant}：应报 ${kinds.join('、') || '无'}，实报 ${[...got].join('、') || '无'}`);
}
console.log(bad ? `自测不通过（${bad} 项）` : '自测通过');
process.exitCode = bad ? 1 : 0;
