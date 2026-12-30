// 预设正文怎么变成一段一段的（各产品共用），以及 Codex、Antigravity 那种「正文 + 说明 + 追加 + 文件」的拼装。
// 每段都带来源，设置页的全文预览与真正发出去的用同一份，不会两边对不上。
import { contextBlocks, roughTokens } from './context.mjs';
import { mergeTweak } from './tweak.mjs';

/** 最多等 ms，等不到给 null */
export const within = (ms, p) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(() => r(null), ms); t.unref?.(); })]).finally(() => clearTimeout(t)); };

/**
 * 正文按来源切段。exact = 当前这一版的官方正文（微调往它上面合），official = 手上能用的那份（可能是旧版）。
 * → { body: [{ src, text, was?, i? }], conflicts: [{ n, at, base, mine, theirs }] }；要用官方正文又没有时 body 为空。
 */
export function bodySegs(preset, exact, official = exact) {
  if (preset.body === 'rewrite') return { body: preset.text.trim() ? [{ src: 'custom', text: preset.text.trim() }] : [], conflicts: [] };
  if (preset.body === 'tweak') {
    const m = mergeTweak(preset.tweak, exact);
    return { body: m.segs.map((s, i) => ({ ...s, i })), conflicts: m.conflicts.map((c, n) => ({ ...c, n })) };
  }
  return { body: official ? [{ src: 'official', text: official.text }] : [], conflicts: [] };
}

/** 追加内容与指定文件两块。cwd 为空时相对路径的文件只列名字。 */
export async function extraSegs(preset, { cwd, used = 0 } = {}) {
  const append = preset.append.trim() ? [{ src: 'custom', kind: 'append', text: preset.append.trim() }] : [];
  const files = await contextBlocks({ cwd, files: preset.files, used: used + (append[0]?.text.length || 0) });
  return [...append, ...files.map((b) => ({ src: 'custom', ...b }))];
}

export const lengthOf = (segs) => segs.reduce((n, s) => n + s.text.length, 0);
export const withTokens = (segs) => segs.map(({ i: _i, ...s }) => ({ ...s, tokens: roughTokens(s.text) }));
