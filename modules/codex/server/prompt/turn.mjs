// 预设怎么落到一条 Codex 线程上：用哪套（会话记着的 → 请求点名的 → 文件夹指派 → 默认）、正文与说明拼成什么。
//
// 两条限制决定了这里的写法：
//  · 正文（baseInstructions）只在线程载进进程时收；已经载着的要先卸下再载（runtime/turn.mjs 的 unloadIfStale）。
//  · 恢复线程时不带正文，Codex 就用开对话时那份。所以线程只要带过自定义正文就记一笔（promptBody），
//    以后改回默认预设也要把官方正文明着带上，不带反而换不回来。
// 说明与追加内容（developerInstructions）写在线程历史的开头，恢复时再给也不生效：只对新对话起作用。
import { folderKeyFor } from '@bridge/core/runtime/permissions.mjs';
import { bodySegs, extraSegs, lengthOf } from '@bridge/core/runtime/prompt-presets/compose.mjs';
import { readThreadMeta } from '../codex-history.mjs';
import { anyOfficial, officialFor } from './official.mjs';
import { OFFICIAL_SWITCH, renderBlocks } from './sections.mjs';
import { assignedPreset, getPreset } from './store.mjs';

/** 只对主机账号自己的对话生效：成员的说明不能被预设换掉。 */
export const presetEligible = (ctx) => !!ctx && ctx.kind === 'admin' && !ctx.sandbox && !ctx.snap && !!ctx.dataDir;

/** 新对话的预设：请求点名的 → 文件夹指派 → 默认 */
export function presetForNew(ctx, { requested, cwd } = {}) {
  return getPreset(ctx, requested) || getPreset(ctx, assignedPreset(ctx, folderKeyFor(ctx, cwd || ctx.cwd))) || getPreset(ctx, 'default');
}
/** 会话记录 → 预设的最新内容；被删了退回默认 */
export const presetOfMeta = (ctx, meta) => getPreset(ctx, meta?.promptPreset) || getPreset(ctx, 'default');
/** 写进会话记录的值：默认的不记 */
export const recordOf = (p) => (p && p.id !== 'default' ? p.id : null);

/**
 * 一条线程该用哪套 → null（不归预设管）| { preset, sticky }。sticky = 它带过自定义正文。
 * threadId 已有的会话；forkOf 从哪个会话分出来；都没有就是新对话（fresh）。
 */
export function threadPreset(ctx, { threadId = null, forkOf = null, fresh = !threadId && !forkOf, requested, cwd } = {}) {
  if (!presetEligible(ctx)) return null;
  const from = threadId || forkOf;
  const meta = from ? readThreadMeta(from, ctx.codexHist) : null;
  if (meta) return { preset: presetOfMeta(ctx, meta), sticky: meta.promptBody === 'custom' };
  return { preset: fresh ? presetForNew(ctx, { requested, cwd }) : getPreset(ctx, 'default'), sticky: false };
}

/**
 * 正文 → { text, custom, segs, conflicts, official }。text 为 undefined = 不带，由 Codex 用它自己的；空串 = 没有正文。
 * official = 这个型号的官方正文；它的资料表里没有就是 null（微调按改的时候那份算）。
 */
export function presetBody({ preset, sticky = false }, { model, home = null } = {}) {
  if (preset.body === 'official' && !sticky) return { text: undefined, custom: false };
  const exact = preset.body === 'rewrite' ? null : officialFor(model, { home });
  const official = exact || (preset.body === 'official' ? anyOfficial(model, { home }) : null);
  const { body, conflicts } = bodySegs(preset, exact, official);
  const text = preset.body === 'official' && !official ? undefined : body.map((s) => s.text).join('');
  return { text, custom: preset.body !== 'official', segs: body, conflicts, official };
}

/** 说明各块 + 追加内容 + 指定文件 → developerInstructions 的全文（可能是空串） */
export async function presetInstructions(preset, blocks, { cwd, used = 0 } = {}) {
  const notes = renderBlocks(blocks, preset);
  const extra = await extraSegs(preset, { cwd, used: used + notes.length });
  return [notes, ...extra.map((s) => s.text)].filter(Boolean).join('\n\n');
}

/** 关掉的官方附加段 → 线程级 config */
export const officialOff = (preset) => Object.fromEntries(preset.off.filter((id) => OFFICIAL_SWITCH[id]).map((id) => [OFFICIAL_SWITCH[id], false]));

/** 整条线程的参数 → { developerInstructions, baseInstructions, config, custom } */
export async function applyPreset(use, blocks, { model, home, cwd }) {
  const body = presetBody(use, { model, home });
  return {
    developerInstructions: await presetInstructions(use.preset, blocks, { cwd, used: lengthOf(body.segs || []) }),
    baseInstructions: body.text, config: officialOff(use.preset), custom: body.custom,
  };
}
