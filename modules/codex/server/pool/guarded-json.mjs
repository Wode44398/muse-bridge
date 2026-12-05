// 号池注册表与会话归属台账的读写：读不出来时绝不当成空表。
// 当成空表的话，下一次写会把整张表覆盖成只剩一两条（号、成员的会话归属全丢），启动清理还会把「没登记」的 home 整个删掉。
// 做法：每次写之前把上一份留成 .bak；主文件读不出来先试 .bak；两份都读不出来就标「坏了」——
// 内存里照常用一张只有默认值的表，但不往盘上写（等人手修好文件再重启），清理类操作也一律跳过。

import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { writeJson } from '@bridge/core/jsonfile.mjs';

function parse(file) {
  const o = JSON.parse(readFileSync(file, 'utf8'));
  if (!o || typeof o !== 'object') throw new Error('不是 JSON 对象');
  return o;
}

/** @returns {{ data:object|null, broken:boolean, restored:boolean }} 文件不存在：data null、不算坏 */
export function readGuarded(file) {
  if (!existsSync(file)) return { data: null, broken: false, restored: false };
  try { return { data: parse(file), broken: false, restored: false }; } catch (e) {
    try {
      const data = parse(file + '.bak');
      console.warn(`[codex] ${file} 读不出来（${e?.message || e}），改用上一份备份`);
      return { data, broken: false, restored: true };
    } catch {
      console.error(`[codex] ${file} 和它的备份都读不出来：先按空表用，但不写盘、不做清理；修好文件后重启`);
      return { data: null, broken: true, restored: false };
    }
  }
}

/** 写之前把现在这份留成 .bak（只有现在这份读得出来才留，免得拿坏文件覆盖好备份）。 */
export function writeGuarded(file, obj, space = 0) {
  if (existsSync(file)) {
    try { parse(file); copyFileSync(file, file + '.bak'); } catch {}
  }
  writeJson(file, obj, space);
}
