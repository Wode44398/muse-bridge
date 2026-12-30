// 新对话的预计上下文占用（开口仪表弹层在发第一条消息之前显示）。
// 同样条件（目录、型号、提示词预设）聊过的，用那次第一回调用报的占用减去用户那句话；没聊过的按全文与工具清单估。
import { draftBase, draftKey, noteDraftBase, presetRef } from '@bridge/core/runtime/draft-context.mjs';
import { roughTokens } from '@bridge/core/runtime/prompt-presets/context.mjs';
import { resolveNewTarget, wantsStandalone } from './agents/agy/work-dir.mjs';
import { baseModelKey, linesOpened, lookupModelContextLimit, servedLimits } from './context-limits.mjs';
import { buildAgySessionTooling, effectiveBridgeToolCategories } from './mcp/config.mjs';
import { listAgyBridgeCatalog } from './mcp/hub.mjs';
import { anyOfficial } from './prompt/official.mjs';
import { getPreset } from './prompt/store.mjs';
import { presetEligible, presetForNew, previewSegs } from './prompt/turn.mjs';
import { loadAgySettings } from './settings.mjs';
import { isStandaloneCwd, standaloneRoot } from './standalone.mjs';
import { isAgyTenant } from './tenants.mjs';

// 官方正文、自带工具还没截到过原文时（prompt/official.mjs）按常见大小算
const OFFICIAL_BODY = 4500, NATIVE_TOOLS = 9000, SIZE = 512_000;

// 不进项目的对话每条一只新目录：都算在它们共同的上一层名下
const place = (ctx, cwd) => (isStandaloneCwd(ctx, cwd) ? standaloneRoot(ctx) : cwd);
const presetOf = (ctx, o) => (presetEligible(ctx) ? presetForNew(ctx, o) : null);
const keyOf = (ctx, { cwd, model, preset }) => draftKey('agy', ctx?.key, { cwd, model: baseModelKey(model), preset: presetRef(preset) });

/** 新会话第一次报回占用时记一份（agents/agy.mjs）。用户那句话太长的不记，减掉它的误差比占用本身还大。 */
export function noteDraftContext(ctx, { cwd: dir, model, promptPreset, message, used }) {
  const n = Number(used) || 0, said = roughTokens(message);
  if (!n || said > n / 4) return;
  const cwd = place(ctx, dir);
  noteDraftBase(keyOf(ctx, { cwd, model, preset: presetOf(ctx, { requested: promptPreset, cwd }) }), { model, total: n - said });
}

async function estimate(ctx, { cwd, preset, settings }) {
  const { promptParts, additionalDirectories } = buildAgySessionTooling({ ctx, settings, cwd, additionalDirectories: settings.additionalDirectories || [] });
  const official = anyOfficial(ctx);
  const p = preset || getPreset(ctx, 'default');
  const r = await previewSegs(p, { parts: promptParts, cwd, additionalDirectories, exact: official, official });
  const body = p.body !== 'rewrite' && !official ? OFFICIAL_BODY : 0;
  const mine = await listAgyBridgeCatalog(ctx, settings, { categories: effectiveBridgeToolCategories(settings, { ctx }), cwd }).then((c) => c.total, () => 0);
  return body + roughTokens(r.fixed) + r.segs.reduce((n, s) => n + roughTokens(s.text), 0) + (official?.toolTokens || NATIVE_TOOLS) + mine;
}

/** 自动压缩点：存着的比例与能不能调（已有对话的滑块也用它） */
export const compactView = (ctx) => ({ compactFrac: loadAgySettings(ctx.agyDir).compactFrac, canTune: ctx.kind === 'admin' && !isAgyTenant(ctx) });

/** parsed 与发消息的请求体同口径（agyStandalone / agyProjectId / cwd / promptPreset）→ { context: { used, size, measured }, compactFrac, canTune } */
export async function agyDraftContext(ctx, parsed = {}, { model = '', thoughtLevel = '' } = {}) {
  const settings = loadAgySettings(ctx.agyDir);
  const target = wantsStandalone(parsed) ? { workDir: standaloneRoot(ctx) } : resolveNewTarget(ctx, { parsed, settings });
  if (target.error) throw Object.assign(new Error(target.error), { status: target.status || 400 });
  const cwd = target.workDir, m = model || settings.defaultModel;
  const upstreamScope = isAgyTenant(ctx) ? 'member' : 'host';
  const size = lookupModelContextLimit(m, { thoughtLevel, liveLimits: servedLimits(upstreamScope), opened: linesOpened({ upstreamScope }) }) || SIZE;
  const preset = presetOf(ctx, { requested: parsed.promptPreset, cwd });
  const base = draftBase(keyOf(ctx, { cwd, model: m, preset }));
  const used = base ? base.total : await estimate(ctx, { cwd, preset, settings });
  return { context: { used: Math.min(used, size), size, measured: !!base }, ...compactView(ctx) };
}
