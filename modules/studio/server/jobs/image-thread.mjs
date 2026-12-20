import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as media from '@bridge/core/vertex-media.mjs';

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', png: 'image/png' };
const invalid = (message) => Object.assign(new Error(message), { status: 400 });

// thread 是作品分组，同一组可能有分支和一次生成的多个候选。先选中版本再截最近六轮，
// 避免后生成的兄弟版本、同批第一张替换用户正在看的图。
function branch(ctx, thread, parent) {
  const list = media.loadImageChat(thread, ctx.media)?.turns || [];
  const positions = new Map();
  list.forEach((turn, i) => {
    for (const o of turn.outputs) positions.set(o.id, i);
  });
  let id = parent || list.at(-1)?.imageId;
  const recent = [], visited = new Set();
  while (id && positions.has(id) && recent.length < 6) {
    const i = positions.get(id);
    if (visited.has(i)) break;
    visited.add(i);
    const turn = list[i];
    recent.unshift({ ...turn, imageId: id });
    const rec = media.get(id, ctx.media);
    if (!rec || id === thread) break;
    // 老作品没有血缘，沿用它之前的时间顺序；父图被删时不能串到别的分支。
    id = rec.parents?.length ? rec.parents.find((p) => positions.has(p)) : list[i - 1]?.imageId;
  }
  return recent;
}

export function loadThread(ctx, thread, turns, parent = null) {
  const recent = Array.isArray(turns) ? turns.slice(-6) : thread ? branch(ctx, thread, parent) : [];
  const out = [];
  for (const [i, turn] of recent.entries()) {
    let id = turn.imageId;
    let rec = media.get(id, ctx.media);
    // SVG 分层配套的 PNG 是同一画面。普通批次缺文件不能拿其他候选替代。
    if (rec?.ext === 'svg') {
      const png = turn.outputs?.find((o) => media.get(o.id, ctx.media)?.ext === 'png');
      if (png) { id = png.id; rec = media.get(id, ctx.media); }
    }
    const file = rec?.kind === 'image' && media.fileFor(id, ctx.media);
    const mime = file && MIME[path.extname(file).slice(1).toLowerCase()];
    if (!mime) {
      if (i === recent.length - 1) return null;
      continue;
    }
    out.push({ userText: String(turn.userText || ''), imageId: id, data: readFileSync(file), mime, signature: rec.signature || '' });
  }
  return out.length ? { turns: out } : null;
}

export function applyImageThread(req, ctx, job, turns) {
  if (!job.thread && !turns?.length) return;
  const explicit = req.inputs.find((x) => x.role === 'edit');
  const selected = explicit?.asset || job.parent;
  // 不能拿同组最新作品替代明确指定的旧版，哪怕它也被作为参考图传入。
  const history = loadThread(ctx, job.thread, turns, selected);
  if (!history) {
    if (explicit) return;
    throw invalid('无法读取续改源图，请重新选择原图或同批次的位图预览');
  }
  req.thread = history;
  if (explicit || (req.card.inputs?.multiTurn && !req.card.recipe)) return;
  // 单轮模型和自定义配方只看 inputs。即使另有参考图，源图也不能从请求中消失。
  const last = history.turns.at(-1);
  if (req.inputs.some((x) => x.asset === last.imageId)) return;
  const roles = req.card.inputs?.images?.roles || [];
  const role = ['edit', 'ref'].find((r) => roles.includes(r));
  if (!role) throw invalid('当前模型不支持图像续改，请切换模型');
  req.inputs.unshift({ role, asset: last.imageId, data: last.data, mime: last.mime, name: path.basename(media.fileFor(last.imageId, ctx.media)) });
}
