// start_session 的 mode 参数：插件登记的运行模式（runtime/claude-modes.mjs），加上用户的系统提示词预设（runtime/claude-prompt.mjs，只有主机有）。
// 在卡片与请求之间传的是一个字符串：运行模式用它的形态「mode:<插件>/<模式>」，预设写成「preset:<id>」。
import { LEGACY_BLANK, isLegacyBlank, modeFor, runModesFor } from '../../runtime/claude-modes.mjs';
import { getPreset, listPresets, presetEligible } from '../../runtime/claude-prompt.mjs';

const PRESET = /^preset:([a-z][a-z0-9-]{0,47})$/;
export const presetIdOf = (v) => PRESET.exec(String(v || ''))?.[1] || '';
const TOOLS_NOTE = { write: 'only file read/write tools', read: 'only file reading tools', none: 'no tools' };

/** 这个身份开子会话时能选的：[{ shape, key, label, description, narrow }]。narrow = 没有这边的工具与说明。 */
export function startModesFor(ctx) {
  const modes = runModesFor(ctx).map((m) => ({ shape: m.shape, key: m.shape.split('/').pop(), label: m.label, description: m.description || '', narrow: true }));
  if (!presetEligible(ctx)) return modes;
  // 旧空白插件的模式就是现在的「空白」预设，不重复列
  const all = [...modes.filter((m) => m.shape !== LEGACY_BLANK), ...listPresets(ctx).presets.filter((p) => p.id !== 'default').map((p) => ({
    shape: 'preset:' + p.id, key: p.builtin ? p.id : p.name, label: p.name, description: TOOLS_NOTE[p.tools] || 'a different system prompt, same tools', narrow: p.tools !== 'all',
  }))];
  // 重名的只给完整写法，免得照着清单填了又被退回来
  return all.map((m) => (all.some((o) => o !== m && o.key === m.key) ? { ...m, key: m.shape } : m));
}

/** mode 参数 → { shape, label, narrow } | { err }。认 id、完整形态、菜单名；空 → { shape: '' }。 */
export function resolveStartMode(ctx, v) {
  const raw = String(v || '').trim();
  const s = isLegacyBlank(ctx, raw) ? 'preset:blank' : raw;
  if (!s) return { shape: '' };
  const live = startModesFor(ctx);
  const exact = live.filter((m) => m.shape === s);
  const hits = exact.length ? exact : live.filter((m) => m.key === s || m.label === s || m.shape === 'preset:' + s || m.shape.endsWith('/' + s));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return { err: `mode「${s}」对应不止一项：写完整的 ${hits.map((m) => m.shape).join(' 或 ')}。` };
  return { err: live.length ? `没有叫「${s}」的运行模式或提示词预设，可选：${live.map((m) => m.key).join('、')}。` : '没有可用的运行模式：不带 mode 开普通会话，或者告诉用户。' };
}

/** 点开始的那一刻再认一遍（卡片可能隔了几天）：还能用吗 */
export const startModeOk = (ctx, shape) => {
  const id = presetIdOf(shape);
  if (isLegacyBlank(ctx, shape)) return true;   // 搬家前留下的卡片：开出来按「空白」预设算
  return id ? presetEligible(ctx) && !!getPreset(ctx, id) : !!modeFor(ctx, shape);
};

export const modeParamDesc = (modes) => `"fresh" only, Claude sessions only: start it in a run mode a plugin added, or with one of the user's system-prompt presets, instead of a normal Claude session — ${modes.map((m) => `"${m.key}" (${m.label === m.key ? '' : m.label + (m.description ? '：' : '')}${m.description})`).join(', ')}. `
  + `A session with no tools or only file tools has none of your other tools or instructions: only what that mode or preset puts in (e.g. its project's CLAUDE.md and memory) plus your prompt, background and files. It cannot start sessions itself, so put everything it needs into background / files; its replies still come back to you as usual, and send_message reaches it. Omit for a normal Claude session.`;
