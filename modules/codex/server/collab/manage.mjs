// Codex 的会话管理钩子：settings / configure / actions / pending / apiHint（约定见核心 src/collab/drivers.mjs「管会话」，
// 由内核 src/runtime/session-family/manage.mjs 调；collab.mjs 把它们挂到驱动上）。
//
// 设置都记在会话侧车（codex-history 的线程元数据 model / effort / serviceTier；权限档单独记 relayPermission，见下）：
// 每轮收尾写上这一轮实际用的；bridge 发起的轮（转来的消息、bridge 操作发的）开跑时沿用侧车，用户在 Codex 页发话带的是
// 界面上的选择（选择器打开线程时按侧车恢复模型 / 档位 / 速度，总线 codex.config 让开着它的设备当场换过去）。
// app-server 没有给正在跑的一轮换设置的口（turn/steer 只收 input），在跑时另记到 gen.nextConfig，这一轮收尾写完它自己
// 用的之后再盖上（agents/codex.mjs）→ 一律 applied:'next'。
// account 不一样：线程钉在号上，换号 = 把会话记录迁过去（threads/ops.mjs migrate → pool/migrate.mjs），只能空闲时做；
// 号池与模型中心之间也能迁（提供方改写见 pool/rollout-rewrite.mjs），模型跟着换成那一边认的。

import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { pendingQuestions, permAnswerFields } from '@bridge/core/runtime/questions.mjs';
import { CODEX_MODEL_DEFAULT, CAPABILITIES, codexServiceTierAllowed } from '@bridge/core/config/capabilities.mjs';
import * as codexHist from '../codex-history.mjs';
import { ownsThread, threadAccount } from '../ownership.mjs';
import { LOCAL_ID, listAccounts, accountIsFrozen } from '../pool/accounts.mjs';
import { reachable, loggedIn } from '../pool/router.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { seatOf } from '../member/seats.mjs';
import { seatChoices } from '../member/view.mjs';
import { cachedModels, clampTurn } from '../models/catalog.mjs';
import { normSpeed, cleanSpeeds } from '../models/speed.mjs';
import { HUB_ID, hubServices, hubCatalog, resolveHubModel } from '../hub/provider.mjs';
import { codexEfforts } from '../hub/catalog.mjs';
import { resolvePolicy } from '../approvals/index.mjs';
import { PERMS, PERM_ORDER, permOf } from '../approvals/perms.mjs';
import { effectiveSettings } from '../settings.mjs';
import { codexGenKey } from '../agents/codex/gen.mjs';
import { pendingOfGen, answerPlan, userOnlyWaiting } from '../pending-cards.mjs';
import * as ops from '../threads/ops.mjs';
import { deleteCodexThread } from '../threads/delete.mjs';

const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
const genOf = (ctx, sid) => { try { return sid ? findGenBySession(codexGenKey(ctx?.key || 'admin'), sid) : null; } catch { return null; } };
const isRunning = (ctx, sid) => { const g = genOf(ctx, sid); return !!(g && !g.done); };
const accountOf = (sid, meta) => threadAccount(sid) || meta?.accountId || LOCAL_ID;
const titleCase = (id) => String(id).replace(/(^|[_-])([a-z])/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
const effortLabel = (id) => (CAPABILITIES.codex.efforts || []).find((e) => e.id === id)?.name || titleCase(id);
const isHubModel = (ctx, m) => { try { return String(m).includes('/') && !!resolveHubModel(m, ctx); } catch { return false; } };

// —— 模型与档位 ——

// 模型目录、夹档都按进程记：进沙箱的成员在同一个号上各有自己的进程
const keyOf = (ctx, acct) => (boxed(ctx) && seatOf(ctx, acct)?.key) || acct;
function effortsOf(acct, model) {
  try {
    const hit = (cachedModels(acct) || []).find((x) => x.model === model || x.id === model);
    if (hit) return hit.supportedReasoningEfforts.map((e) => e.effort);
  } catch {}
  return (CAPABILITIES.codex.models || []).find((m) => m.id === model)?.efforts || [];
}
// 号池那边「回默认」的模型：同 runCodexChat——静态默认模型，再按这个号的目录夹紧
const poolDefaultModel = (acct) => clampTurn(acct, { model: CODEX_MODEL_DEFAULT, effort: undefined, serviceTier: null }).model;

/**
 * 算出要写进侧车的 { patch, notes } 或 { error }。opts 的 model / effort：undefined = 不改，null = 回默认。
 * opts.account：按这个号核（换号前先核一遍，免得迁完了才发现模型不认）；不给 = 线程现在的号。
 */
export function planConfigure(ctx, sid, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const wantM = hasKey(o, 'model');
  const wantE = hasKey(o, 'effort');
  if (!wantM && !wantE) return { error: '没有要改的：给 model 或 effort 至少一项。' };
  const reqModel = wantM ? (String(o.model ?? '').trim() || null) : undefined;
  const reqEffort = wantE ? (String(o.effort ?? '').trim() || null) : undefined;
  const cur = codexHist.readThreadMeta(sid, ctx?.codexHist) || {};
  const acct = keyOf(ctx, o.account || accountOf(sid, cur));
  const notes = [];
  let model, effort;
  if (acct === HUB_ID) {
    // 模型中心的线程：模型由 hubRoute 按 <服务>/<模型> 认，档位原样交过去（同 runCodexChat）
    if (reqModel === null) return { error: '这个 Codex 会话走模型中心，没有可回的默认模型：model 写具体的 <服务>/<模型>。什么都没改。' };
    if (reqModel && !isHubModel(ctx, reqModel)) return { error: `这个 Codex 会话走模型中心，只能换成模型中心里的模型（<服务>/<模型>），「${clip(reqModel, 80)}」不是；要用 Codex 号上的模型，把 account 一起改成那个号。什么都没改。` };
    model = reqModel || cur.model || null;
    effort = reqEffort !== undefined ? reqEffort : (cur.effort || null);
  } else {
    if (reqModel && isHubModel(ctx, reqModel)) return { error: `这个 Codex 会话在 Codex 号上，模型中心的「${clip(reqModel, 80)}」要连 account: "hub" 一起改（会话迁到模型中心）。什么都没改。` };
    // 同 runCodexChat：没记模型的按默认模型，再按这个号的目录夹紧（目录没拉到按静态表）
    const baseModel = reqModel !== undefined ? (reqModel || CODEX_MODEL_DEFAULT) : (cur.model || CODEX_MODEL_DEFAULT);
    const baseEffort = reqEffort !== undefined ? (reqEffort || undefined) : (cur.effort || undefined);
    const c = clampTurn(acct, { model: baseModel, effort: baseEffort, serviceTier: null });
    if (reqModel && c.model !== reqModel && !(cachedModels(acct) || []).some((x) => x.id === reqModel && x.model === c.model)) {
      return { error: `这个 Codex 会话所在的号没有模型「${clip(reqModel, 80)}」（collab.agents 列出能用的）。什么都没改。` };
    }
    if (reqEffort && c.effort !== reqEffort) {
      const list = effortsOf(acct, c.model);
      return { error: `模型 ${c.model} 没有「${clip(reqEffort, 40)}」这一档${list.length ? `（可选：${list.join(' / ')}）` : ''}。什么都没改。` };
    }
    if (reqEffort === undefined && cur.effort && c.effort !== cur.effort) notes.push(`原来的推理强度「${cur.effort}」${c.model} 不认，改回它的默认档 ${c.effort}。`);
    model = c.model;
    effort = c.effort || null;
  }
  const patch = {};
  if (wantM) patch.model = model;
  if (wantE || (effort || null) !== (cur.effort || null)) patch.effort = effort;
  return { patch, notes };
}

function modelChoices(ctx, acct) {
  if (acct === HUB_ID) {
    return hubCatalog(ctx).flatMap((s) => s.models.map((m) => ({ id: m.id, label: m.label, note: s.name })));
  }
  const list = cachedModels(acct);
  if (list && list.length) return list.filter((m) => !m.hidden).map((m) => ({ id: m.model, label: m.displayName || m.model, ...(m.isDefault ? { note: '默认' } : {}) }));
  return (CAPABILITIES.codex.models || []).map((m) => ({ id: m.id, label: m.name || m.id, ...(m.id === CODEX_MODEL_DEFAULT ? { note: '默认' } : {}) }));
}
function effortChoices(ctx, acct, model) {
  let ids = [];
  if (acct === HUB_ID) ids = codexEfforts(resolveHubModel(model, ctx)?.spec?.efforts);
  else ids = effortsOf(acct, model);
  if (!ids.length) ids = (CAPABILITIES.codex.efforts || []).map((e) => e.id);
  return ids.map((id) => ({ id, label: effortLabel(id) }));
}

// —— 权限档（同 Codex 页的三档，approvals/perms.mjs）——
// 存在侧车的 relayPermission，只管 bridge 发起的轮（转来的消息、bridge 操作发的）；界面发话带自己选的档，每轮收尾照旧把
// 实际用的写进 approvalPolicy / sandbox。不复用那两个键：界面上点一次「完全访问」就会被带到之后所有无人在场的轮，
// 这边收紧了也会被下一次界面发话盖掉。
export { PERMS };
const PERM_LABELS = { ask: '询问', auto: '自动', full: '完全访问' };
const PERM_NOTES = { ask: '只读，执行命令前询问', auto: '工作区内可写，越界时询问', full: '不询问、不进沙箱' };

/** 这个身份能用的档（夹到身份允许的审批策略与沙箱：成员没有「完全访问」）。 */
function allowedPerms(ctx) {
  return PERM_ORDER.filter((k) => {
    const r = resolvePolicy(ctx, { approval: PERMS[k].approvalPolicy, sandbox: PERMS[k].sandbox });
    return r.approvalPolicy === PERMS[k].approvalPolicy && r.sandbox === PERMS[k].sandbox;
  });
}
// —— 速度档 ——

const SPEED_LABELS = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast' };
// 这个模型能用的档：号池只有 Fast（目录里型号带 priority 服务档才有），模型中心按服务给的 speeds
function speedChoices(ctx, acct, model) {
  let tiers = [];
  if (acct === HUB_ID) tiers = cleanSpeeds(resolveHubModel(model, ctx)?.spec?.speeds);
  else {
    const hit = (cachedModels(acct) || []).find((x) => x.model === model || x.id === model);
    const fast = hit ? hit.serviceTiers.some((t) => t.id === 'priority') : codexServiceTierAllowed(model, 'priority');
    tiers = fast ? ['fast'] : [];
  }
  return ['standard', ...tiers].map((id) => ({ id, label: SPEED_LABELS[id] }));
}

// —— 号 ——

function accountChoices(ctx) {
  if (boxed(ctx)) return seatChoices(ctx).map((a) => ({ id: a.id, label: a.label, note: a.own ? '自己的账号' : '服务器账号' }));
  const out = reachable(ctx, listAccounts())
    .filter((a) => !accountIsFrozen(a) && loggedIn(a))
    .map((a) => ({ id: a.id, label: a.label || a.id, ...(a.plan ? { note: String(a.plan) } : {}) }));
  if (hubServices(ctx).length) out.push({ id: HUB_ID, label: '模型中心' });
  return out;
}
const accountLabel = (ctx, id) => (id === HUB_ID ? '模型中心' : (boxed(ctx) ? seatOf(ctx, id) : listAccounts().find((a) => a.id === id))?.label || id);

/** 这个会话能改的设置与现值（Setting 形状见 src/collab/drivers.mjs）。不是这个身份的会话回 []。 */
export function codexSettings(ctx, sid) {
  if (!ctx?.allowCodex || !sid || !ownsThread(ctx, sid)) return [];
  const meta = codexHist.readThreadMeta(sid, ctx.codexHist) || {};
  const id = accountOf(sid, meta), acct = keyOf(ctx, id);
  const hub = acct === HUB_ID;
  const defModel = hub ? null : poolDefaultModel(acct);
  const model = meta.model || defModel;
  // 回默认时的值（内核按它判 null 算不算放宽）：模型中心没有默认模型与档位，不给
  const defEffort = hub ? null : clampTurn(acct, { model, effort: undefined, serviceTier: null }).effort || null;
  const def = permOf(effectiveSettings(ctx));
  const rp = PERMS[meta.relayPermission] ? meta.relayPermission : null;
  return [
    { key: 'model', label: '模型', value: model, ...(defModel ? { default: defModel } : {}), choices: modelChoices(ctx, acct), when: 'next',
      note: hub ? '号池里的模型要连 account 一起改' : '模型中心的模型（<服务>/<模型>）要连 account: "hub" 一起改' },
    { key: 'effort', label: '推理强度', value: meta.effort || null, ...(defEffort ? { default: defEffort } : {}), choices: effortChoices(ctx, acct, model), when: 'next' },
    { key: 'permission_mode', label: '权限', value: rp, ...(def ? { default: def } : {}), choices: allowedPerms(ctx).map((id) => ({ id, label: PERM_LABELS[id], note: PERM_NOTES[id] })),
      when: 'next', loosens: [...PERM_ORDER],
      note: `只管 bridge 发起的轮（转来的消息、bridge 操作发的），用户在 Codex 页发消息时用界面上选的档${def ? `；没设时按身份默认（${PERM_LABELS[def]}）` : ''}` },
    { key: 'speed', label: '速度', value: normSpeed(meta.serviceTier) || 'standard', default: 'standard', choices: speedChoices(ctx, acct, model), when: 'next' },
    { key: 'account', label: '账号', value: id, choices: accountChoices(ctx), when: 'idle',
      note: '换号 = 把会话记录迁过去，之前轮次的推理过程不带过去；号池与模型中心之间互迁时模型跟着换成那一边的' },
  ];
}

// —— 改设置 ——

const KEYS = new Set(['model', 'effort', 'permission_mode', 'speed', 'account']);
const bad = (reason) => ({ ok: false, code: 'bad_args', reason });
const ME_RUNNING = '它正在跑：Codex 不能给跑到一半的一轮换模型 / 推理强度，这一轮按原设置跑完。';
const OTHER_RUNNING = '它正在跑：这一轮按原设置跑完，下一轮起按新的。';
const errCode = (e) => e?.code && /^[a-z_-]+$/.test(e.code) ? e.code : ({ 400: 'bad_args', 403: 'forbidden', 404: 'not_found', 409: 'busy', 429: 'quota' }[e?.status] || 'failed');

/**
 * 不发消息改这个线程往后的设置。patch 的键：model / effort / permission_mode / speed / account（null = 回默认，account 没有默认）。
 * 先核完全部键（含按目标号核模型），再迁号，再写侧车：核不过什么都不改。
 * @returns {Promise<{ ok:true, applied:'next', changed, model?, effort?, note? } | { ok:false, code?, reason }>}
 */
export async function configureCodex(ctx, sid, patch = {}) {
  try {
    if (!ctx?.allowCodex) return { ok: false, code: 'unavailable', reason: '这个身份不能用 Codex' };
    if (!sid || !ownsThread(ctx, sid)) return { ok: false, code: 'not_found', reason: '找不到这个 Codex 会话（可能已删除）' };
    const p = patch && typeof patch === 'object' ? patch : {};
    const keys = Object.keys(p).filter((k) => p[k] !== undefined);
    if (!keys.length) return bad('没有要改的：给 model、effort、permission_mode、speed、account 至少一项。');
    const unknown = keys.filter((k) => !KEYS.has(k));
    if (unknown.length) return bad(`Codex 会话没有这些设置：${unknown.join('、')}。能改的：${[...KEYS].join('、')}。什么都没改。`);

    const meta = codexHist.readThreadMeta(sid, ctx.codexHist) || {};
    const fromAcct = accountOf(sid, meta);
    let toAcct = fromAcct;
    if (hasKey(p, 'account')) {
      if (p.account === null || String(p.account).trim() === '') return bad('account 没有默认值：写号的 id，或 hub（模型中心）。什么都没改。');
      toAcct = String(p.account).trim();
    }
    const moving = toAcct !== fromAcct;
    const side = {};   // 要写进侧车的（每轮收尾会被这一轮实际用的覆盖，在跑时另挂 gen.nextConfig）
    let relayPatch = null;   // 权限档：收尾不覆盖，直接写
    const changed = {};
    const notes = [];

    if (hasKey(p, 'permission_mode')) {
      const k = p.permission_mode === null ? null : String(p.permission_mode);
      if (k !== null && !PERMS[k]) return bad(`permission_mode 没有「${clip(k, 40)}」这一档，可选：${PERM_ORDER.join(' / ')}。什么都没改。`);
      if (k !== null && !allowedPerms(ctx).includes(k)) return bad(`这个身份不能用「${PERM_LABELS[k]}」档（可选：${allowedPerms(ctx).join(' / ')}）。什么都没改。`);
      relayPatch = { relayPermission: k };
      changed.permission_mode = k;
    }
    if (hasKey(p, 'speed')) {
      const v = p.speed === null ? 'standard' : String(p.speed);
      if (!SPEED_LABELS[v]) return bad(`speed 没有「${clip(v, 40)}」这一档，可选：standard / fast / ultrafast。什么都没改。`);
      side.serviceTier = v === 'standard' ? null : v;
      changed.speed = v;
    }
    const me = {};
    if (hasKey(p, 'model')) me.model = p.model;
    if (hasKey(p, 'effort')) me.effort = p.effort;
    const wantME = Object.keys(me).length > 0;
    if (wantME) {
      // 换号的话先按目标号核：迁完了才发现模型不认就晚了
      const dry = planConfigure(ctx, sid, { ...me, account: toAcct });
      if (dry.error) return bad(dry.error);
    }

    if (moving) {
      if (isRunning(ctx, sid)) return { ok: false, code: 'busy', reason: '这个 Codex 会话正在跑，换号只能在空闲时做：先停下，或等这一轮结束。什么都没改。' };
      let r;
      try { r = await ops.migrate(ctx, { session: sid, toAccount: toAcct }); }
      catch (e) { return { ok: false, code: errCode(e), reason: `没能换到「${accountLabel(ctx, toAcct)}」：${e?.message || e}。什么都没改。` }; }
      changed.account = toAcct;
      notes.push(`已把会话迁到「${accountLabel(ctx, toAcct)}」，之前轮次的推理过程没有带过去。`);
      if (r && r.model !== undefined && !hasKey(me, 'model')) {
        changed.model = r.model;
        if (r.effort !== undefined) changed.effort = r.effort;
        if (r.note) notes.push(r.note + '。');
      }
    }

    if (wantME) {
      const plan = planConfigure(ctx, sid, me);
      if (plan.error) {
        // 只会在迁号之后才对不上（核过一遍）：号已经换了，照实说
        if (!moving) return bad(plan.error);
        notes.push(`模型 / 推理强度没改：${plan.error}`);
      } else {
        Object.assign(side, plan.patch);
        notes.push(...plan.notes);
        if (hasKey(plan.patch, 'model')) changed.model = plan.patch.model;
        if (hasKey(plan.patch, 'effort')) changed.effort = plan.patch.effort;
      }
    }

    if ((Object.keys(side).length || relayPatch) && !codexHist.updateThreadMeta(sid, ctx.codexHist, { ...side, ...(relayPatch || {}) })) {
      return { ok: false, code: 'failed', reason: moving ? `已换到「${accountLabel(ctx, toAcct)}」，但没能记下其余设置` : '没能记下这个 Codex 会话的设置' };
    }
    if (changed.permission_mode !== undefined) notes.push('权限档只管 bridge 发起的轮；用户在 Codex 页发消息时用界面上选的。');
    const g = genOf(ctx, sid);
    if (g && !g.done) {
      // 这一轮收尾时 runCodexChat 会把它实际用的写回侧车：记在 gen 上，写完再盖上
      if (Object.keys(side).length) g.nextConfig = { ...(g.nextConfig || {}), ...side };
      if (Object.keys(side).length || relayPatch) notes.push(wantME ? ME_RUNNING : OTHER_RUNNING);
    }
    // 开着这个线程的设备：只带改了的侧车键（前端按 model / effort 恢复选择器，别的键先收着）
    const ev = { ...side, ...(moving ? { accountId: toAcct, ...(changed.model !== undefined && !hasKey(side, 'model') ? { model: changed.model } : {}), ...(changed.effort !== undefined && !hasKey(side, 'effort') ? { effort: changed.effort } : {}) } : {}) };
    if (Object.keys(ev).length) { try { busPublish(ctx.key || 'admin', { type: 'codex.config', sessionId: sid, ...ev }); } catch {} }
    if (!Object.keys(changed).length) notes.push(`已经在「${accountLabel(ctx, toAcct)}」上，没有要改的。`);
    return {
      ok: true, applied: 'next', changed,
      ...(changed.model !== undefined ? { model: changed.model } : {}),
      ...(changed.effort !== undefined ? { effort: changed.effort } : {}),
      ...(notes.length ? { note: notes.join('') } : {}),
    };
  } catch (e) { return { ok: false, code: 'failed', reason: String((e && e.message) || e) }; }
}

// —— 生命周期操作 ——

const failOf = (e) => ({ ok: false, code: errCode(e), reason: String(e?.message || e) });
const guard = (ctx, sid) => (!ctx?.allowCodex ? { ok: false, code: 'unavailable', reason: '这个身份不能用 Codex' }
  : !sid || !ownsThread(ctx, sid) ? { ok: false, code: 'not_found', reason: '找不到这个 Codex 会话（可能已删除）' } : null);
const turnsArg = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : NaN; };

// 空标题 = 回到自动标题：侧车里第一条用户消息（同新会话起标题的口径）
function autoTitle(ctx, sid) {
  let msgs = [];
  try { msgs = codexHist.loadConversation(sid, ctx.codexHist, { home: null })?.messages || []; } catch { msgs = []; }
  const first = msgs.find((m) => m.role === 'user' && String(m.text || '').trim());
  return first ? String(first.text).replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

const DECISION_TXT = { once: '允许这一次', always: '本会话都允许', deny: '拒绝' };

export const codexActions = {
  rename: {
    async run(ctx, sid, { title } = {}) {
      const g = guard(ctx, sid); if (g) return g;
      let t = String(title ?? '').replace(/\s+/g, ' ').trim();
      if (!t) t = autoTitle(ctx, sid);
      if (!t) return bad('这个会话还没有用户消息，没有自动标题可回：title 写具体的标题。');
      try { const r = await ops.rename(ctx, { session: sid, name: t.slice(0, 60) }); return { ok: true, text: `已改名为「${r.title}」。` }; }
      catch (e) { return failOf(e); }
    },
  },
  archive: {
    idle: true,
    async run(ctx, sid) {
      const g = guard(ctx, sid); if (g) return g;
      try { await ops.archive(ctx, { session: sid, archived: true }); return { ok: true, text: '已归档，可以用 unarchive 恢复。' }; }
      catch (e) { return failOf(e); }
    },
  },
  unarchive: {
    async run(ctx, sid) {
      const g = guard(ctx, sid); if (g) return g;
      try { await ops.archive(ctx, { session: sid, archived: false }); return { ok: true, text: '已取消归档。' }; }
      catch (e) { return failOf(e); }
    },
  },
  delete: {
    irreversible: true, idle: true,
    async run(ctx, sid) {
      const g = guard(ctx, sid); if (g) return g;
      const r = await deleteCodexThread(ctx, sid);
      return r.ok ? { ok: true, text: '已删除这个 Codex 会话。' } : { ok: false, code: r.code, reason: r.error };
    },
  },
  compact: {
    idle: true,
    async run(ctx, sid) {
      const g = guard(ctx, sid); if (g) return g;
      try { await ops.compact(ctx, { session: sid }); return { ok: true, text: '已开始压缩上下文（压缩占一轮，结束前会话处于运行状态）。' }; }
      catch (e) { return failOf(e); }
    },
  },
  fork: {
    async run(ctx, sid, { turns } = {}) {
      const g = guard(ctx, sid); if (g) return g;
      const back = turns === undefined || turns === null || turns === '' ? 0 : turnsArg(turns);
      if (Number.isNaN(back)) return bad('turns 要写不小于 0 的整数（往回退几轮再分叉；不给 = 从最新处）。');
      try {
        let turnId = null;
        if (back > 0) {
          const hit = await ops.userTurnBack(ctx, { session: sid, back });
          if (!hit.id) return bad(`这个会话只有 ${hit.count} 轮，turns 最多 ${Math.max(0, hit.count - 1)}。`);
          turnId = hit.id;
        }
        const r = await ops.fork(ctx, { session: sid, turnId });
        const id = r.sessionId;
        return { ok: true, id, text: `已分叉出新会话 codex:${id}（${back ? `不带最近 ${back} 轮` : '带上全部对话'}）。之后用 codex:${id} 给它发消息或管理它。` };
      } catch (e) { return failOf(e); }
    },
  },
  rewind: {
    // 侧车与线程的轮次都截掉、找不回来：内核先问用户
    irreversible: true, idle: true,
    async run(ctx, sid, { turns } = {}) {
      const g = guard(ctx, sid); if (g) return g;
      const n = turnsArg(turns);
      if (!(n >= 1)) return bad('turns 要写不小于 1 的整数：往回退几轮。');
      try {
        const hit = await ops.userTurnBack(ctx, { session: sid, back: n - 1 });
        if (!hit.id) return bad(`这个会话只有 ${hit.count} 轮，退不了 ${n} 轮。`);
        const r = await ops.revert(ctx, { session: sid, beforeTurnId: hit.id });
        return { ok: true, text: `已往回退 ${n} 轮，留下 ${r.keptTurns} 轮（只退对话，文件改动不撤）。` };
      } catch (e) { return failOf(e); }
    },
  },
  answer: {
    async run(ctx, sid, args = {}) {
      const g = guard(ctx, sid); if (g) return g;
      const plan = answerPlan(ctx, args, { sessionId: sid });
      if (plan.code) return { ok: false, code: plan.code, reason: plan.message };
      const { body, ev } = plan;
      // 同 /api/answer（runtime/questions.mjs handleAnswer）：卡只认发起这一轮的身份
      const entry = pendingQuestions.get(String(body.qid));
      if (!entry) return { ok: false, code: 'not_found', reason: '这个提问已经答过、超时或不存在' };
      if (entry.ownerKey && entry.ownerKey !== ctx.key) return { ok: false, code: 'forbidden', reason: '这张卡不是这个身份的' };
      entry.settle(body.cancelled ? { cancelled: true } : {
        answers: Array.isArray(body.answers) ? body.answers : [],
        ...permAnswerFields({ decision: body.decision, ...(typeof args.feedback === 'string' ? { feedback: args.feedback } : {}) }),
      });
      if (body.cancelled) return { ok: true, text: '已撤下这张卡。' };
      if (ev.type === 'perm_request') return { ok: true, text: `已回答审批：${DECISION_TXT[body.decision] || body.decision}。${args.feedback ? 'Codex 的审批卡不带附言，feedback 没有转过去。' : ''}` };
      return { ok: true, text: '已回答提问。' };
    },
  },
};

// —— 在等人的卡 ——

/** 这个会话在跑的这一轮里在等人回答的卡（pendingOfGen 的卡面，换成内核的形状）。 */
export function codexPending(ctx, sid) {
  if (!ctx?.allowCodex || !sid) return [];
  const g = genOf(ctx, sid);
  if (!g || g.done) return [];
  return pendingOfGen(ctx, g).map((p) => {
    if (p.kind === 'approval') {
      return { id: p.id, kind: 'approval', title: p.title || p.tool || '审批', ...(p.command ? { detail: p.command } : {}), answerWith: p.answerWith };
    }
    const qs = Array.isArray(p.questions) ? p.questions : [];
    const detail = qs.map((q, i) => `${qs.length > 1 ? `${i + 1}. ` : ''}${q.question || q.header || ''}${q.options?.length ? `（选项：${q.options.join(' / ')}）` : ''}`).join('；');
    return { id: p.id, kind: 'question', title: clip(qs[0]?.question || qs[0]?.header || p.message || '提问', 200), ...(detail ? { detail: clip(detail, 1000) } : {}), answerWith: p.answerWith };
  });
}

/** 这个会话在跑的这一轮是不是停在只能用户本人答的卡上。 */
export const codexUserOnlyPending = (ctx, sid) => !!ctx?.allowCodex && !!sid && userOnlyWaiting(ctx, genOf(ctx, sid));

export const CODEX_API_HINT = 'review、goal、排队消息、shell、轮次列表等其余操作：POST /api/codex/thread/<op>（review / goal / goal/clear / queue/add / queue/update / queue/delete / queue/reorder / shell / steer，body 带 session: <会话 id>）、GET /api/codex/thread/turns?session=<会话 id>、GET /api/codex/subagents?session=<会话 id>（它派生的子智能体，转录用 /api/codex/subagents/turns 再带 agent），经 bridge 操作 api.call 调';
