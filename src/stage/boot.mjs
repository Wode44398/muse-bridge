// 演出实例的启动入口：node src/stage/boot.mjs（由 scripts/stage/stage.mjs up 拉起）。
// 隔离校验必须在 server.mjs 被 import 之前做：config、数据布局迁移、各数据仓在 import 时就读写数据根，
// 等 server.mjs 里再查已经晚了。
//
// BRIDGE_STAGE_TTL_MS：演出实例最长活多久（默认 12 小时），到点自己退出。录制器或脚本中途挂掉、忘了 stage down 时，
// 不会留一个常驻的 node 一直占着端口。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkStageIsolation, formatIsolationProblems } from './isolation.mjs';

const programRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const r = checkStageIsolation(process.env, { programRoot });
if (!r.ok) {
  console.error(formatIsolationProblems(r));
  process.exit(1);
}

const ttl = Number(process.env.BRIDGE_STAGE_TTL_MS) || 12 * 3600_000;
setTimeout(() => {
  console.log(`[stage] 到了最长存活时间（${Math.round(ttl / 60000)} 分钟），退出`);
  process.exit(0);
}, ttl).unref();

console.log('[stage] 隔离校验通过，演出目录：' + r.root);
await import('../server.mjs');
