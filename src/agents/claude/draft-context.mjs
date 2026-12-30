// 新对话的预计占用（用量弹层里的计量条与压缩点滑块，还没发第一条消息时用）。
//
// 同样条件（文件夹、型号、提示词预设）实测过就用实测：预热好的进程起来后量一次，新会话第一份明细到了再记一次（context-usage.mjs）。
// 没有实测就估：系统提示词与记忆按预设拼出来的全文算，工具、技能这些估不出来的借这个身份最近一次实测。
import { bareModel, anyOfficial, cachedOfficial } from '../../runtime/claude-prompt/official.mjs';
import { TOOLSETS } from '../../runtime/claude-prompt/store.mjs';
import { composePrompt, getPreset, officialFile, presetEligible, presetForNew, roughTokens } from '../../runtime/claude-prompt.mjs';
import { COMPACT_GAP, latestContextUsage, nativeWindow } from '../../runtime/ctx-usage.mjs';
import { draftBase, draftKey, latestDraftBase, presetRef } from '../../runtime/draft-context.mjs';
import { baseOf } from './context-usage.mjs';
import { isModeShape } from '../../runtime/claude-modes.mjs';
import { planTurn } from './plan.mjs';

// 从没跑过 Claude 的机器上连借的都没有：按 CLI 自带工具与官方正文的常见大小算
const BUILTIN_TOOLS = 18_000, OFFICIAL_BODY = 5_000, ONE_TOOL = 650;
const PLAIN = Object.freeze({ body: 'official', tools: 'all', skills: true });

const used = (name, tokens) => ({ name, tokens, kind: 'used' });

/** 分项 → 前端用量面板认的那种结构（和会话的明细同形，多一个 draft 标记） */
function view({ parts, model, max, on = true, measured, at = 0 }) {
  const total = parts.reduce((n, c) => n + (c.kind === 'used' ? c.tokens : 0), 0);
  const threshold = max > COMPACT_GAP ? max - COMPACT_GAP : 0;
  return {
    model, total, max, pct: Math.min(100, Math.round(total / max * 100)),
    categories: [...parts, ...(on && threshold ? [{ name: 'Autocompact buffer', tokens: COMPACT_GAP, kind: 'buffer' }] : []), { name: 'Free space', tokens: Math.max(0, max - total - (on && threshold ? COMPACT_GAP : 0)), kind: 'free' }],
    mcpTools: [], memoryFiles: [], agents: [], skills: [],
    autocompact: { enabled: on && !!threshold, threshold, source: 'default' },
    draft: true, measured, at,
  };
}

/** 提示词那几项：正文 + Bridge 说明 + 追加内容算「System prompt」，由 CLI 自己载入的 CLAUDE.md 与记忆算「Memory files」。 */
async function promptParts(ctx, { preset, plan, model }) {
  const m = bareModel(model), file = officialFile(ctx);
  const text = preset.body === 'rewrite' ? preset.text : preset.body === 'tweak' ? preset.tweak?.text : null;
  const official = text == null && (cachedOfficial(file, m) || anyOfficial(file, m));
  const body = text != null ? roughTokens(text) : official ? roughTokens(official.text) : OFFICIAL_BODY;
  // 正文上面单算：交给 composePrompt 会去现截官方原文，开个弹层等不起
  const { segs } = await composePrompt(ctx, { preset: { ...preset, body: 'rewrite', text: '' }, parts: plan.appendParts, cwd: ctx.cwd, model: m, memoryOff: plan.memoryOff });
  const sum = (native) => segs.reduce((n, s) => n + (!!s.native === native ? roughTokens(s.text) : 0), 0);
  return [used('System prompt', body + sum(false)), used('Memory files', sum(true))];
}

/**
 * 在这个文件夹（ctx.cwd）里用这个型号、这套预设开新对话，会先占掉多少。
 * → 用量结构 | null（型号没了）。插件自己的运行模式要到发消息时才知道带什么：只给窗口大小，标 unknown。
 */
export async function claudeDraftContext(ctx, { model, promptPreset, shape } = {}) {
  const preset = presetEligible(ctx) && shape !== 'project' ? getPreset(ctx, promptPreset) || presetForNew(ctx, { cwd: ctx.cwd }) : null;
  const plan = await planTurn(null, null, { message: '', attachments: [], ctx, prewarm: true, partsOnly: preset && preset.tools !== 'all' ? 'narrow' : 'all', ...(model ? { model } : {}), ...(shape ? { shape } : {}) });
  if (!plan) return isModeShape(shape) ? { ...view({ parts: [], model: model || '', max: nativeWindow(model), measured: false }), unknown: true } : null;
  const { effModel, custom } = plan;
  const max = Number(custom?.model.contextWindow) || nativeWindow(effModel);
  const key = shape === 'project' ? '' : draftKey('claude', ctx.key, { cwd: ctx.cwd, model: effModel, preset: presetRef(preset) });
  const base = key ? draftBase(key) : null;
  if (base?.parts.length) return view({ parts: base.parts, model: effModel, max, on: base.on, measured: true, at: base.at });

  const last = latestDraftBase('claude', ctx.key, (b) => b.parts.length > 0) || (latestContextUsage(ctx.key) ? baseOf(latestContextUsage(ctx.key)) : null);
  const p = preset || PLAIN;
  const prompt = preset
    ? await promptParts(ctx, { preset, plan, model: effModel })
    : [used('System prompt', OFFICIAL_BODY + plan.appendParts.reduce((n, [, t]) => n + roughTokens(t), 0)), ...(last?.parts.filter((c) => c.name === 'Memory files') || [])];
  const tools = p.tools !== 'all' ? [used('System tools', TOOLSETS[p.tools].length * ONE_TOOL)]
    : last ? last.parts.filter((c) => !['System prompt', 'Memory files', ...(p.skills ? [] : ['Skills'])].includes(c.name)) : [used('System tools', BUILTIN_TOOLS)];
  return view({ parts: [...prompt, ...tools].filter((c) => c.tokens > 0), model: effModel, max, on: last ? last.on !== false : true, measured: false });
}
