// 线路清单落进 config.json：现读整份 → 改线路那几个键 → 临时文件改名替换，其余字段原样保留；读不出来就拒绝写
//（绝不拿空对象盖掉令牌等其它配置）。写成了才换运行态，两边不会各说各的。
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { CONFIG_PATH, setRuntimeLineConfig } from '../../config/index.mjs';
import { parseLineConfig, writeLineConfig } from '../../config/line-config.mjs';

/** change(cfg) 就地改清单，返回 { error, … } 则不写。成功回 { ok:true }。 */
export function editLines(change) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('config.json 不是一个 JSON 对象');
  } catch (e) { return { status: 500, code: 'config-read', error: '无法读取 config.json，未作任何更改：' + (e?.message || e) }; }
  const cfg = parseLineConfig(raw, process.env);
  const bad = change(cfg);
  if (bad && bad.error) return bad;
  writeLineConfig(raw, cfg);
  const tmp = `${CONFIG_PATH}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600 });
    renameSync(tmp, CONFIG_PATH);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    return { status: 500, code: 'config-write', error: '写入 config.json 失败：' + (e?.message || e) };
  }
  setRuntimeLineConfig(parseLineConfig(raw, process.env));
  return { ok: true };
}
