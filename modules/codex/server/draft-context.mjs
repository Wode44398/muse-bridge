// 新对话的预计上下文占用（用量卡在发第一条消息之前显示）。
// 同样条件（文件夹、型号、提示词预设）聊过的，用那次第一回调用报的输入量减去用户那句话；没聊过的按全文预览加工具清单估。
import path from 'node:path';
import os from 'node:os';
import { draftBase, draftKey, latestDraftBase, noteDraftBase, presetRef } from '@bridge/core/runtime/draft-context.mjs';
import { roughTokens } from '@bridge/core/runtime/prompt-presets/context.mjs';
import { CODEX_MODEL_DEFAULT } from '@bridge/core/config/capabilities.mjs';
import { windowOf } from './compact.mjs';
import { hubRoute, resolveHubModel } from './hub/provider.mjs';
import { splitSpeedSlug } from './models/speed.mjs';
import { previewPrompt, routeFor } from './prompt/preview.mjs';
import { getPreset } from './prompt/store.mjs';
import { threadPreset } from './prompt/turn.mjs';
import { behaviorSettings } from './settings.mjs';

const FIRST_WAIT_MS = 1200;   // 弹层先等这么久；还没估完就先回手上有的，前端隔几秒再来取
const GUESS = 20_000;
const REST = 27_000;   // 官方附加的几段与工具清单，没去截的时候按常见大小算
const TTL_MS = 10 * 60_000;

// 模型中心的型号名后面可能挂着速度档、强度档，占用不随它们变
const plainModel = (m) => splitSpeedSlug(String(m || '')).model.replace(/@[\w-]+$/, '');
const keyOf = (ctx, { cwd, model, use }) => draftKey('codex', ctx?.key, { cwd, model: plainModel(model), preset: presetRef(use?.preset) });

/** 新对话第一次模型调用报回用量时记一份（agents/codex.mjs）。cwd 不给 = 不进项目的对话；用户那句话太长的不记，减掉它的误差比占用本身还大。 */
export function noteDraftContext(ctx, { cwd: dir = null, model, promptPreset, message, usage }) {
  const input = Number(usage?.inputTokens) || 0, said = roughTokens(message), cwd = dir || os.homedir();
  if (!input || said > input / 4) return;
  const use = threadPreset(ctx, { requested: promptPreset, cwd });
  noteDraftBase(keyOf(ctx, { cwd, model, use }), { model, total: input - said });
}

const jobs = new Map();   // 键 → { at, total, job }
function estimate(ctx, key, { cwd, model, use }) {
  const old = jobs.get(key);
  if (old && Date.now() - old.at < TTL_MS) return old;
  const e = { at: Date.now(), total: 0, job: null };
  e.job = previewPrompt(ctx, { preset: use?.preset || getPreset(ctx, 'default'), cwd, model })
    .then((v) => { e.total = v.total + (v.toolTokens || 0); if (v.partsMissing && jobs.get(key) === e) jobs.delete(key); }, (err) => { jobs.delete(key); console.log('[codex] 新对话的预计占用没算出来：', err?.message || err); });
  jobs.set(key, e);
  if (jobs.size > 50) jobs.delete(jobs.keys().next().value);
  return e;
}

/**
 * → { context: { used, total, compactAt, measured }, compactFrac, canTune, pending }
 * pending = 更准的一份还在算。cwd 不给 = 不进项目的对话。peek = 用量卡没打开、只画托盘上那个环：不开临时线程去截全文，给个大概。
 */
export async function codexDraftContext(ctx, { cwd = null, model: want = null, promptPreset = null, account = null, peek = false } = {}) {
  const asked = String(want || '').trim() || CODEX_MODEL_DEFAULT;
  let model = asked, home = null;
  try {
    if (resolveHubModel(asked, ctx)) home = hubRoute(ctx, { model: asked }).home;
    else ({ model, home } = await routeFor(ctx, asked, { account }));
  } catch {}   // 没有可用的账号：窗口按资料表算，占用照估
  const { window, compactAt } = windowOf(model, { home });
  const dir = cwd ? path.resolve(cwd) : os.homedir();
  const use = threadPreset(ctx, { requested: promptPreset, cwd: dir });
  const key = keyOf(ctx, { cwd: dir, model, use });
  const reply = (used, measured, pending = false) => ({
    context: { used: Math.min(used, window), total: window, compactAt, measured },
    compactFrac: behaviorSettings().compactFrac, canTune: ctx.kind === 'admin', pending,
  });
  const base = draftBase(key);
  if (base) return reply(base.total, true);
  // 全文预览只有主机账号能看，成员拿不到分段：借他最近一次的
  if (ctx.kind !== 'admin') return reply(latestDraftBase('codex', ctx.key)?.total || GUESS, false);
  const rough = () => previewPrompt(ctx, { preset: use?.preset || getPreset(ctx, 'default'), cwd: cwd ? dir : null, model, capture: false }).then((v) => v.total + REST, () => GUESS);
  if (peek) return reply(jobs.get(key)?.total || await rough(), false);
  const e = estimate(ctx, key, { cwd: cwd ? dir : null, model, use });
  if (!e.total) { let timer; await Promise.race([e.job, new Promise((r) => { timer = setTimeout(r, FIRST_WAIT_MS); })]); clearTimeout(timer); }
  if (e.total) return reply(e.total, false);
  return reply(await rough(), false, jobs.get(key) === e);   // 和没打开时同一个数，打开的那几秒不来回跳
}

/** 已有对话的滑块要的那几样 */
export const compactView = (ctx) => ({ compactFrac: behaviorSettings().compactFrac, canTune: ctx.kind === 'admin' });
export function _resetDraftJobsForTest() { jobs.clear(); }
