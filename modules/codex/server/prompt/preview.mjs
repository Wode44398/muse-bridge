// 设置页的全文预览：按一套预设（可带还没保存的改动）算出新对话实际会发给 Codex 的系统提示词。
// Bridge 说明借 threadSetup 取，正文与追加内容走 turn.mjs 同一份拼装；Codex 自己加的几段现截（capture.mjs）。
import os from 'node:os';
import path from 'node:path';
import { bodySegs, extraSegs, lengthOf, withTokens } from '@bridge/core/runtime/prompt-presets/compose.mjs';
import { roughTokens } from '@bridge/core/runtime/prompt-presets/context.mjs';
import * as pool from '../pool/index.mjs';
import * as approvals from '../approvals/index.mjs';
import { effectiveSettings } from '../settings.mjs';
import { threadSetup } from '../agents/codex/thread-setup.mjs';
import { clampTurn } from '../models/catalog.mjs';
import { hubRoute, resolveHubModel } from '../hub/provider.mjs';
import { dispatchContext } from '../dispatch.mjs';
import { hasExtAgents } from '../tools/index.mjs';
import { CODEX_EFFORT_DEFAULT, CODEX_MODEL_DEFAULT } from '@bridge/core/config/capabilities.mjs';
import { officialParts } from './capture.mjs';
import { officialFor } from './official.mjs';
import { OFFICIAL_SWITCH, SECTIONS, filterParts, renderBlocks } from './sections.mjs';

// 随文件夹变的：给出的是哪个文件夹的就是哪个，不拿默认目录的冒充共有内容
const OF_FOLDER = ['collab', 'memory', 'project'];
const VARIES = [...OF_FOLDER, 'cxEnvironment'];

/** 看哪个进程、哪个型号：模型中心的走它自己那个进程，其余按选号策略 */
export async function routeFor(ctx, model, { account = null } = {}) {
  if (resolveHubModel(model, ctx)) { const r = hubRoute(ctx, { model }); return { ...r, viaHub: true }; }
  const r = await pool.serverForTurn(ctx, { accountId: account, model, peek: true });
  return { ...r, model: clampTurn(r.key, { model, effort: CODEX_EFFORT_DEFAULT, serviceTier: null }).model, viaHub: false };
}

/** 说明块里去掉随文件夹变的段；空了的块不留 */
const shared = (blocks) => blocks.map((b) => b.filter(([name]) => !OF_FOLDER.includes(name))).filter((b) => b.length);

/**
 * preset 里可以是没保存的草稿（字段须先校验过）。不给 cwd = 只算所有项目共有的部分。
 * capture: false = 不开临时线程去截官方附加的那几段（只要个大概时）。
 * 回包同 runtime/claude-prompt/preview.mjs；partsMissing = 官方附加的那几段没截到。
 */
export async function previewPrompt(ctx, { preset, cwd = null, model: want, retry = false, capture = true } = {}) {
  const model0 = String(want || '').trim() || CODEX_MODEL_DEFAULT;
  let route = null;
  try { route = await routeFor(ctx, model0); } catch (e) { console.warn('[codex-prompt] 预览没有可用的账号：', e?.message || e); }
  const model = route?.model || model0, home = route?.home || null;
  const setup = await threadSetup(ctx, { cwd: cwd || ctx.cwd || os.homedir(), server: route?.server || null, viaHub: !!route?.viaHub, model, promptPreset: 'default' });
  setup.onFailed?.();   // 只借参数，不真开线程：老形态的工具令牌当场作废
  const blocks = cwd ? setup.blocks : shared(setup.blocks);

  const eff = effectiveSettings(ctx);
  const policy = approvals.resolvePolicy(ctx, { approval: eff.approvalPolicy, sandbox: eff.sandbox });
  const sent = route && capture ? await officialParts(route.server, { key: `${ctx.key || 'admin'}/${route.key}`, cwd: cwd && path.resolve(cwd), model, thread: setup.params, ...policy, retry }) : null;
  const given = sent?.parts || null;

  const official = officialFor(model, { home });
  const { body, conflicts } = bodySegs(preset, official);
  const bodyList = withTokens(body.map((s) => ({ ...s, kind: 'body' })));
  const notes = blocks.flatMap((b) => filterParts(b, preset)).map(([id, text]) => ({ src: 'bridge', kind: 'section', id, text }));
  const extra = await extraSegs(preset, { cwd: cwd || undefined, used: lengthOf(body) + renderBlocks(blocks, preset).length });
  const mine = withTokens([...notes, ...extra]);

  // 子智能体调用策略是逐轮的应用上下文：Codex 给它套上来源的标签，排在官方说明之后、项目与环境之前
  const said = route ? dispatchContext(ctx, { account: route.key, hub: route.viaHub, model, external: hasExtAgents(setup.tooling) }).context : null;
  const dispatch = Object.entries(said || {}).map(([id, c]) => `<${id}>${c.value}</${id}>`).join('');

  // 先后照截到的来；没截到就只有我们自己知道的这两块
  const order = given || [{ id: 'body' }, { id: 'notes' }];
  const segs = order.flatMap((p) => {
    if (p.id === 'body') return bodyList;
    if (p.id === 'notes') return mine;
    if (preset.off.includes(p.id)) return [];
    return withTokens([{ src: 'official', kind: 'section', id: p.id, text: p.text }]);
  });
  if (!order.some((p) => p.id === 'notes')) segs.push(...mine);
  if (dispatch && !preset.off.includes('dispatch')) {
    const at = segs.findIndex((s) => s.id === 'cxProject' || s.id === 'cxEnvironment');
    segs.splice(at < 0 ? segs.length : at, 0, ...withTokens([{ src: 'bridge', kind: 'section', id: 'dispatch', text: dispatch }]));
  }

  const textOf = (id) => (id === 'dispatch' ? dispatch : OFFICIAL_SWITCH[id]
    ? (given || []).filter((p) => p.id === id).map((p) => p.text).join('\n\n')
    : blocks.flat().filter(([name]) => name === id).map(([, t]) => t).join('\n')).trim();
  return {
    model, cwd: cwd || null,
    varies: [],
    official: official ? { version: official.version, model: official.model } : null,
    missing: preset.body !== 'rewrite' && !official,
    partsMissing: !given,
    fixed: { text: '', tokens: 0 }, git: null,
    conflicts, segs,
    sections: SECTIONS.map(({ id, group }) => {
      const text = textOf(id);
      return { id, group, usable: true, on: !preset.off.includes(id), text, tokens: roughTokens(text), ...(!cwd && VARIES.includes(id) ? { varies: true } : {}) };
    }),
    total: segs.reduce((n, s) => n + s.tokens, 0),
    toolTokens: sent?.toolTokens || 0,
  };
}
