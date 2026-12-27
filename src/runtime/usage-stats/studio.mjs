// Media Studio：每件作品一个侧车 <媒体目录>/<id>.json（src/vertex-media.mjs save，modules/studio/server/jobs.mjs 写元数据），
// created = 生成时刻（毫秒），kind = image / video / audio（语音）/ music。一张图一个文件，所以图按文件数计。
// 视频的秒数在 duration（ffprobe 事后补，补上前看请求参数 durationSeconds / seconds）；视频任务顺带出的尾帧图 kind 也是 video、
// 扩展名是图片，不算视频也不算图。语音按 duration 计秒，音乐按首数计。
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { hourOf, nonNeg } from './cells.mjs';

const SIDECAR_RE = /^[A-Za-z0-9_-]{6,80}\.json$/;
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv']);
const MAX_SIDECAR_BYTES = 4 * 1024 * 1024;

export const studioSource = {
  id: 'studio',
  version: 1,
  async list(desc) {
    const dir = desc.mediaDir;
    if (!dir) return [];
    let names;
    try { names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && SIDECAR_RE.test(e.name)).map((e) => e.name); } catch { return []; }
    return names.map((n) => ({ file: path.join(dir, n) }));
  },
  async summarize(file, cand) {
    if (cand.st && cand.st.size > MAX_SIDECAR_BYTES) return null;
    let rec;
    try { rec = JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
    return summarizeSidecar(rec, cand.st?.mtimeMs);
  },
};

const seconds = (...vals) => {
  for (const v of vals) { const n = typeof v === 'string' ? parseFloat(v) : v; if (typeof n === 'number' && Number.isFinite(n) && n > 0) return n; }
  return 0;
};

// 成员的作品记着花的是谁的（jobs.mjs 的 paidBy）；以前的没有这一项
const PAID = Object.freeze({ own: 'o', shared: 's' });
export function summarizeSidecar(rec, mtimeMs) {
  if (!rec || typeof rec !== 'object') return null;
  const hour = hourOf(rec.created) ?? (mtimeMs ? hourOf(mtimeMs) : null);
  if (hour == null) return null;
  const ext = String(rec.ext || '').toLowerCase();
  const row = [hour, 0, 0, 0, 0, ...(PAID[rec.paidBy] ? [PAID[rec.paidBy]] : [])];
  switch (rec.kind) {
    case 'image': row[1] = 1; break;
    case 'video':
      if (!VIDEO_EXT.has(ext)) return null;
      row[2] = nonNeg(seconds(rec.duration, rec.params?.durationSeconds, rec.durationSeconds, rec.params?.seconds, rec.seconds));
      break;
    case 'audio': row[3] = nonNeg(seconds(rec.duration)); break;
    case 'music': row[4] = 1; break;
    default: return null;
  }
  return { s: null, c: [], m: [row] };
}
