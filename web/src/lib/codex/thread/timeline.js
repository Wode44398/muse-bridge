// 一轮的时间线切分（纯函数，不碰 DOM / Svelte）：
// 把工作记录行（已经过 logRows 去掉前沿正在写的那条思考）按「对话主干节点」切成有序段落：
//   - work 段：连续的步骤行（explore / cmd / edit / tool / say / think / note …），以及这一段产出的图表 / 媒体 / 生图（outs）
//   - row  段：永远留在主时间线里、绝不随工作记录折叠隐藏的对话节点：
//       · steer（用户中途插话 / 会话协作中途转来的往来卡）
//       · mid  （中途助手消息：delivery:'async' 异步提问、phase:'partial_answer' 阶段答复、或后面又继续干活/插话的中间回答）
//
// 这样实时运行中每一步、每一条插话、每一次媒体产出、每一次中途提问都严格按真实发生顺序排布，
// 新步骤永远长在旧媒体与旧提问下方、紧挨最底下的前沿（Front）；跑完后每个工作段各自收成一行，
// 它的媒体留在自己这一段下面，用户插话与中途助手消息永远留在主时间线上清晰可见。

import { isWidgetRow, mediaKindOf, mediaFromText, mediaPaths } from './words.js';

/** 单条工作记录行产出的内联可视化 / 媒体 / 生图列表（形状同 Turn 原来的 outs）。 */
export function outsOfRow(r) {
  if (!r) return [];
  if (isWidgetRow(r)) {
    const failed = r.status === 'fail';
    return [{
      type: 'widget',
      key: 'w:' + r.id,
      seg: {
        kind: 'widget',
        id: r.id,
        title: String(r.args.title || ''),
        loading: Array.isArray(r.args.loading_messages) ? r.args.loading_messages.map(String).slice(0, 4) : [],
        code: r.args.widget_code,
        status: failed ? 'error' : r.status === 'run' ? 'streaming' : 'ready',
        error: failed ? String(r.text || '').slice(0, 300) : '',
      },
    }];
  }
  const mk = mediaKindOf(r);
  if (mk) {
    const out = [];
    const segs = mediaFromText(mk, r.text, r.args?.prompt || r.args?.text || '');
    for (const seg of segs) out.push({ type: 'media', key: 'm:' + seg.id, seg });
    // 认不出作品 id（写到了 outputPath 之类）：按回执里的文件路径从产物接口取
    if (!segs.length && r.status === 'ok') {
      for (const p of mediaPaths(r.text)) out.push({ type: 'file', key: 'f:' + r.id + p, path: p });
    }
    return out;
  }
  // Codex 自带生图：开始画就占位，画完原地显影（见 GenImage）
  if (r.kind === 'image' && r.gen) return [{ type: 'gen', key: 'g:' + r.id, row: r }];
  return [];
}

/** 这一行是不是属于主时间线的对话节点（不收进折叠工作记录，并自然切分前后的工作段）。 */
export const isBreakRow = (r) => r?.kind === 'steer' || r?.kind === 'mid';

/**
 * 将一轮的可见记录行切分为有序段落。
 * @param {Array<object>} rows  经过 logRows(turn) 过滤后的行
 * @param {{ hide?: Set<string>|null, keepEmptyWork?: boolean }} opts
 *   hide：不画的行 id 集合（已收进派出卡的 start_session）
 *   keepEmptyWork：即使没有可见行，也保留一个空工作段（用于仅含 turn.thinking / stopped / error 的历史轮）
 */
export function turnSegments(rows = [], { hide = null, keepEmptyWork = false } = {}) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && !(hide && hide.size && hide.has(r.id)));
  const segs = [];
  let cur = null;

  const flushWork = () => {
    if (!cur) return;
    const seen = new Set();
    const outs = [];
    for (const r of cur.rows) {
      for (const o of outsOfRow(r)) {
        if (seen.has(o.key)) continue;
        seen.add(o.key);
        outs.push(o);
      }
    }
    segs.push({ kind: 'work', key: cur.key, rows: cur.rows, outs });
    cur = null;
  };

  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (isBreakRow(r)) {
      flushWork();
      let answered = false;
      if (r.kind === 'mid' && Array.isArray(r.questions) && r.questions.length) {
        for (let j = i + 1; j < list.length; j++) {
          if (list[j].kind === 'steer' && !list[j].relay) { answered = true; break; }
        }
      }
      segs.push({ kind: 'row', key: 'br:' + (r.id || i), row: r, answered });
      continue;
    }
    if (!cur) cur = { key: 'wk:' + (r.id || i), rows: [] };
    cur.rows.push(r);
  }
  flushWork();

  if (!segs.length && keepEmptyWork) {
    segs.push({ kind: 'work', key: 'wk:empty', rows: [], outs: [] });
  }
  return segs;
}
