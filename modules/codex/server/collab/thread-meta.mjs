// 会话侧车里的标题与所属项目（侧车连对话正文在一个文件里，可能不小：按会话缓存几分钟）。
// 单独成文件：协作驱动（collab.mjs）和会话工具组（tools/groups/sessions.mjs）都要标题，工具组若直接 import collab.mjs，
// 会经 collab/manage.mjs → threads/ops.mjs → 工具中枢绕回工具组，成环。

import path from 'node:path';
import { readFileSync } from 'node:fs';

const ID_RE = /^[0-9a-fA-F-]{8,}$/;
const META_TTL_MS = 5 * 60_000;
const EMPTY_TTL_MS = 15_000;   // 还没有标题的（新会话首轮跑完才落标题）别缓存太久
const metaCache = new Map();   // `${dir}\0${id}` → { at, title, projectId }

/** 侧车的 { title, projectId }（缓存）；id 不对返回 null。 */
export function threadMeta(dir, id) {
  if (!dir || !id || !ID_RE.test(id)) return null;
  const k = `${dir}\0${id}`;
  const hit = metaCache.get(k);
  if (hit && Date.now() - hit.at < (hit.title ? META_TTL_MS : EMPTY_TTL_MS)) return hit;
  let v = { at: Date.now(), title: '', projectId: null };
  try {
    const j = JSON.parse(readFileSync(path.join(dir, id + '.json'), 'utf8'));
    v = { at: Date.now(), title: typeof j.title === 'string' ? j.title : '', projectId: j.projectId || null, workspacePath: j.workspacePath };
  } catch {}
  metaCache.set(k, v);
  while (metaCache.size > 300) metaCache.delete(metaCache.keys().next().value);
  return v;
}

/** 会话标题（侧车里的，缓存）；拿不到 ''。 */
export function codexTitleOf(ctx, sid) {
  try { return String(threadMeta(ctx?.codexHist, sid)?.title || '').slice(0, 120); } catch { return ''; }
}

export function _resetThreadMetaCache() { metaCache.clear(); }
