// 作品记录里的素材 [{ role, asset | upload | path }] → 查看器描述符。纯函数，有单测。
const KIND = { video: 'video', audio: 'audio', song: 'audio' };

/** 回 [{ role, kind, origin, raw }]；origin = 续改时的那段源视频（不是参考视频）。认不出来源的项跳过。 */
export function sourceItems(a) {
  const out = [];
  for (const x of Array.isArray(a?.inputs) ? a.inputs : []) {
    const kind = KIND[x?.role] || 'image';
    const raw = x?.asset ? { origin: 'vertex', id: x.asset, kind }
      : x?.upload ? { origin: 'upload', file: x.upload, kind }
        : x?.path ? { origin: 'cloud', rel: x.path, kind } : null;
    if (raw) out.push({ role: x.role, kind, origin: x.role === 'video' && !!a.thread && x.asset === a.parents?.[0], raw });
  }
  return out;
}
