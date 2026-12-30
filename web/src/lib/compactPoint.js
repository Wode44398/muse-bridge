// 自动压缩点滑块的换算与文字，三家分页（Claude / Codex / Antigravity）共用。滑块画在上下文占用条上（components/CompactKnob.svelte），
// 位置 = 压缩点占整个窗口的比例；拖到默认点及以右 = 用默认（存 null）。服务端按同一个比例换算成各家自己的参数。
import { t } from './i18n.js';
import { fmtCompact } from './ctxUsage.js';

const MIN_AT = 100_000;   // 再低，系统提示词加工具定义就占满了，会反复压缩
/** 小窗口型号最低压到窗口的六成。服务端按同一个公式夹（src/runtime/ctx-usage.mjs lowestCompactAt） */
export const lowestAt = (max) => Math.min(MIN_AT, Math.round(max * 0.6));

/**
 * basis = { max: 窗口, at: 默认压缩点, on: 开没开自动压缩 } | null；saved = 存着的比例（null = 默认）；drag = 正拖到的比例。
 * → { on: 能不能调, min, def, cur, at: 现在的压缩点, isDefault }
 */
export function knobView(basis, saved, drag = null, minAt = MIN_AT) {
  const max = basis?.max || 0, defAt = basis?.at || 0;
  const def = defAt ? defAt / max : 1;
  const min = max ? Math.ceil(minAt / max * 100) / 100 : 1;
  const isDef = (f) => f >= def - 0.005;
  const cur = drag ?? (saved && !isDef(saved) ? Math.max(min, saved) : def);
  return { on: !!defAt && basis.on !== false && min < def, min, def, cur, at: isDef(cur) ? defAt : Math.round(cur * max), isDefault: isDef(cur) };
}

/** 占用条下面那一句。used = 已经占了多少；fresh = 还没发消息（说压缩点在哪，不说还剩多少）。 */
export function compactHint(basis, view, { used = 0, dragging = false, fresh = false } = {}) {
  if (!basis?.at || basis.on === false) return '';
  const at = view.on ? view.at : basis.at;
  if (dragging || fresh) return view.isDefault || !view.on ? t('默认在 {tokens} 时自动压缩', { tokens: fmtCompact(at) }) : t('达到 {tokens} 时自动压缩', { tokens: fmtCompact(at) });
  const left = at - (Number(used) || 0);
  if (left <= 0) return t('下一条消息前自动压缩');
  if (left < 30_000) return t('即将自动压缩');
  const n = Math.floor(left), step = 10 ** Math.max(0, String(n).length - 2);
  return t('距自动压缩还有 {tokens}', { tokens: fmtCompact(Math.floor(n / step) * step) });
}
