// 运行组件版本（runtime/harness-version/）几家实现共用的小工具。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../paths.mjs';

// 运行组件接口（src/routes/harness-version.mjs）挂在 /api/harness/<agent> 下，而 /api/harness/* 整段又是 dimensio 扩展的反代
//（modules/dimensio/server/routes/harness.mjs，router.use 先于普通路由）。反代据此放过这几条，否则会被转给 dimensio 进程、
// 回 Express 的「Cannot POST /claude/check」（12-15 四个分页的检查更新全坏）。
export const HARNESS_VERSION_PATH_RE = /^\/api\/harness\/(?:claude|codex|agy|dimensio)(?:\/(?:check|update|cancel))?$/;

export const isVersion = (v) => /^\d+\.\d+\.\d+$/.test(String(v || ''));

/** x.y.z 比大小：a 新为正、旧为负；认不出的当最旧。 */
export function cmpVersion(a, b) {
  const p = (v) => (isVersion(v) ? String(v).split('.').map(Number) : null);
  const pa = p(a), pb = p(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** 从一段输出里取第一个 x.y.z。 */
export const versionIn = (s) => /(\d+\.\d+\.\d+)/.exec(String(s || ''))?.[1] || null;

/** 命令输出的最后几行（报错时给人看）。 */
export function tail(s, lines = 4, max = 600) {
  const t = String(s || '').trim().split(/\r?\n/).filter(Boolean).slice(-lines).join(' | ');
  return t.length > max ? t.slice(-max) : t;
}

// 读结果文件：空闲安装脚本是 PowerShell 写的，可能带 BOM。
export function readResult(file) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

// 全服在跑的轮数（含 dimensio）：live-runs.json 是服务端每 5 秒写的那份（runtime/live-runs-file.mjs），等空闲的脚本也看它。
export function liveTotal() {
  const j = readResult(path.join(DATA_ROOT, 'live-runs.json'));
  return j && Number.isFinite(j.total) && Date.now() - (Number(j.at) || 0) < 90_000 ? j.total : null;
}
