// Antigravity 协作驱动的「管会话」钩子：settings / configure / actions / pending / apiHint（约定见核心 src/collab/drivers.mjs 文件头，
// 调用方是内核 runtime/session-family/manage.mjs——键与取值的校验、放宽权限与撤不回操作先问用户、在跑时拒 idle 操作都在内核）。
// 这里只管「在 agy 这边怎么做」，做法与分页上点一样（session-actions.mjs 与路由共用）：
//   设置：model / effort（session/set_config_option 的 model / thought_level）、permission_mode（模式：default / accept-edits / auto / plan / bypass）。
//   操作：rename、archive / unarchive（隐藏 / 恢复）、delete（彻底删除，撤不回）、answer（替它答审批或表单提问）。
//   agy 没有压缩上下文、分叉、回退，不声明。

import { genEmit } from '@bridge/core/runtime/gen.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { CAPABILITIES } from '@bridge/core/config/capabilities.mjs';
import { USER_ONLY_CODE, USER_ONLY_REASON } from '@bridge/core/runtime/user-only.mjs';
import { agyGenKey } from '../presence.mjs';
import { getSessionMeta, rememberSessionConfig } from '../sessions.mjs';
import { loadAgySettings } from '../settings.mjs';
import { extractConfigSummary } from '../events.mjs';
import { retuneQueued } from '../queue.mjs';
import { AGY_SESSION_ID_RE } from '../purge-files.mjs';
import { acpFor } from '../acp/index.mjs';
import { BYPASS_MODE } from '../acp/bypass.mjs';
import { userOnlyCard } from '../mcp/approval.mjs';
import { available, liveGen, configValues, catalogOptions, agyModelChoices } from './common.mjs';
import {
  hideAgySession, restoreAgySession, renameAgySession, purgeAgySession, applyAgyConfig,
  answerAgyPermission, answerAgyQuestion, permissionChoice, questionContent,
} from '../session-actions.mjs';

const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const errText = (e, n = 200) => clip(String(e?.message || e), n);

// 模式：从严到宽（plan 只规划不动手，最严；bypass 所有审批自动允许，最宽）。界面文字同分页的模式选择器（web/src/lib/agy/catalog.js modeMetaOf）
const MODES = Object.freeze([
  { id: 'plan', label: '计划', note: '先规划，不直接动手' },
  { id: 'default', label: '默认', note: '编辑与命令按权限设置先问' },
  { id: 'accept-edits', label: '接受编辑', note: '工作区内的编辑不再询问' },
  { id: 'auto', label: '自动', note: '编辑与安全命令不再询问，撤不回的仍先问（按账号开放，没开放的号会设不上）' },
  { id: BYPASS_MODE, label: '完全放行', note: '所有审批由 bridge 自动允许' },
]);
const MODE_IDS = new Set(MODES.map((m) => m.id));
const MODE_LABEL = Object.fromEntries(MODES.map((m) => [m.id, m.label]));

// 会话的入口检查：没开 / 不是 agy 的 id / 已删除 / 找不到 → { reason }；否则 { meta, g, client, mounted }
function sessionOf(ctx, sid) {
  if (!available(ctx)) return { reason: 'Antigravity 没开（或你的账号没有 Antigravity），管不了那个会话', code: 'unavailable' };
  const id = String(sid || '');
  if (!AGY_SESSION_ID_RE.test(id)) return { reason: '不是 Antigravity 的会话 id', code: 'bad_args' };
  const meta = getSessionMeta(ctx.agyDir, id);
  if (meta?.deleted) return { reason: '这个 Antigravity 会话已经删除', code: 'not_found' };
  const g = liveGen(ctx, id);
  let client = null;
  try { client = acpFor(ctx, id); } catch { client = null; }
  const mounted = client?.getMountedSnapshot?.(id) || null;
  if (!meta && !g && !mounted) return { reason: '找不到这个 Antigravity 会话（可能已删除）', code: 'not_found' };
  return { id, meta, g, client, mounted };
}

// ── settings ────────────────────────────────────────────────────────────────

// 这个会话眼下能选的思考档：挂着就按它自己的配置项（随模型变）；没挂着而目录里的模型正好是它的，用目录的；再不然按静态表里这个模型的档位
function effortChoices(ctx, model, mounted) {
  if (mounted) return configValues(mounted.configOptions || [], 'thought_level').map((x) => ({ id: x.value, label: x.name || x.value }));
  const cat = catalogOptions(ctx);
  if (model && extractConfigSummary(cat).model === model) {
    const lv = configValues(cat, 'thought_level');
    if (lv.length) return lv.map((x) => ({ id: x.value, label: x.name || x.value }));
  }
  const cap = (CAPABILITIES.agy?.models || []).find((m) => m.id === model);
  if (cap && Array.isArray(cap.efforts)) {
    const names = new Map((CAPABILITIES.agy?.efforts || []).map((e) => [e.id, e.name || e.id]));
    return cap.efforts.map((id) => ({ id, label: names.get(id) || id }));
  }
  return agyModelChoices(ctx).efforts;
}

/** 这个会话能改的设置与现值（读不到会话回 []）。三项都经 session/set_config_option 对会话当场设，没挂着的下一轮开跑时补发。 */
export function agySettings(ctx, sid) {
  const s = sessionOf(ctx, sid);
  if (s.reason) return [];
  const conf = loadAgySettings(ctx.agyDir);
  const cfg = s.meta?.config || {};
  const live = s.mounted ? extractConfigSummary(s.mounted.configOptions || [], s.mounted.modes, s.mounted.models) : {};
  const model = live.model || cfg.model || conf.defaultModel || null;
  const efforts = effortChoices(ctx, model, s.mounted);
  const effort = s.mounted ? (live.thoughtLevel || null) : (cfg.thought_level || conf.defaultThoughtLevel || null);
  let bypass = false;
  try { bypass = !!s.client?.isBypass?.(s.id); } catch { bypass = false; }
  const mode = bypass ? BYPASS_MODE : (MODE_IDS.has(live.mode) ? live.mode : (cfg.mode || conf.defaultMode || null));
  const running = s.g ? '在跑时交给 Antigravity，这一轮余下的步骤换不换由它决定，下一轮一定按新的' : '';
  return [
    { key: 'model', label: '模型', value: model, default: conf.defaultModel || null, choices: agyModelChoices(ctx).models.map((m) => ({ id: m.id, label: m.label })), when: 'next', ...(running ? { note: running } : {}) },
    {
      key: 'effort', label: '推理强度', value: effort, default: conf.defaultThoughtLevel || null, choices: efforts, when: 'next',
      ...(s.mounted && !efforts.length ? { note: '当前模型没有思考档' } : running ? { note: running } : {}),
    },
    {
      // default：null（回到账号默认）落到的值——内核拿它判「回默认」算不算放宽；'default' 是真有的一档模式，照字面选它
      key: 'permission_mode', label: '权限模式', value: mode, default: conf.defaultMode || null,
      choices: MODES.map((m) => ({ id: m.id, label: m.label, note: m.note })),
      when: 'live', loosens: MODES.map((m) => m.id),
      note: '作用于之后的审批；用户在 Antigravity 页发消息时带的是页面上选的模式',
    },
  ];
}

// ── configure ───────────────────────────────────────────────────────────────

/**
 * 改运行设置：不发消息、不停这一轮。patch 的 model / effort 已按驱动的 normalize 认过，permission_mode 已按 settings 校验过；
 * null = 回到 Antigravity 设置里的默认；没给的键不改。
 *   · 会话挂在 agy 进程里（空闲挂着、或正在跑）：经 ACP session/set_config_option 当场对这个会话设——和用户在 agy 页的选择器里换
 *     走同一个口（acp/client.mjs setConfigOption，/api/agy/config）。模式放行（bypass）由 ACP 客户端接管审批，当场生效；
 *     模型 / 思考档 ACP 没规定在跑的那一轮剩下的步骤换不换（agy 也不回报），所以只有模式算 'live'，其余照实回 'next'、note 里说清；
 *   · 没挂着：不为改设置去挂载（session/resume 要现起 worker，好几秒），只记下来，下一轮开跑时 runAgyChat 按它补发（applyDesiredConfig）；
 *   · 两种都写进会话侧车表 meta.config（下一轮的 desiredConfig 从这里来），排着的消息一并改（queue.mjs retuneQueued）。
 * 只换模型时：原来的思考档新模型还提供就设回去（agy 换模型会把思考档重置成那一组的默认档；同前端 setAgySpeed）。
 * 开着这个会话的设备：在跑 → 往这一轮的流里补一帧 config（前端 syncConfigFromSnapshot，选择器跟上）；
 * 空闲 → 总线 agy.bg_update（why:'config'），开着它的那一页静默对账（会话详情的指纹含侧车表，取回来的就是新设置）。
 * agy 没有专门的「会话设置变了」总线事件（用户在选择器里换也不广播），这里借后台收尾的那个对账口。
 */
export async function configureAgySession(ctx, sid, patch = {}) {
  const unknown = Object.keys(patch || {}).filter((k) => !['model', 'effort', 'permission_mode'].includes(k));
  if (unknown.length) return { ok: false, code: 'bad_args', reason: `Antigravity 会话没有这些设置：${unknown.join('、')}。能改的：model、effort、permission_mode。` };
  if (!available(ctx)) return { ok: false, reason: 'Antigravity 没开（或你的账号没有 Antigravity），改不了那个会话' };
  const wantModel = patch.model !== undefined;
  const wantEffort = patch.effort !== undefined;
  const wantMode = patch.permission_mode !== undefined;
  const conf = loadAgySettings(ctx.agyDir);
  const model = wantModel ? String(patch.model || conf.defaultModel || '').trim().slice(0, 120) : '';
  const thought = wantEffort ? String(patch.effort || conf.defaultThoughtLevel || '').trim().slice(0, 40) : '';
  const mode = wantMode ? String(patch.permission_mode || conf.defaultMode || '').trim() : '';
  if (!model && !thought && !mode) return { ok: false, reason: '没有要改的：给 model、effort 或 permission_mode 至少一项。' };
  if (mode && !MODE_IDS.has(mode)) return { ok: false, code: 'bad_args', reason: `permission_mode 没有「${clip(mode, 40)}」这一项，可选：${MODES.map((m) => m.id).join(' / ')}。` };
  const s = sessionOf(ctx, sid);
  if (s.reason) return { ok: false, code: s.code, reason: s.reason };
  const { id, g, client, mounted } = s;

  const notes = [];
  if (wantModel && !patch.model) notes.push(`model 回到默认：Antigravity 设置里的默认模型 ${model}。`);
  if (wantEffort && !patch.effort) notes.push(`effort 回到默认：Antigravity 设置里的默认思考档 ${thought}。`);
  if (wantMode && !patch.permission_mode) notes.push(`permission_mode 回到默认：Antigravity 设置里的默认模式 ${mode}。`);
  let final = { model: model || null, thoughtLevel: thought || null, mode: mode || null };
  let liveOpts = null;

  // 模式先设：它设不上（比如这个号没开放 auto）就什么都没改
  if (mode) {
    if (mounted) {
      try {
        const out = await applyAgyConfig(ctx, id, { configId: 'mode', value: mode });
        liveOpts = out.configOptions || null;
        final.mode = out.mode || mode;
      } catch (e) {
        return { ok: false, reason: `Antigravity 没接受权限模式「${mode}」：${errText(e)}。什么都没改。` };
      }
    } else if (client?.knownSessions?.has?.(id)) {
      // 这个进程认得它（挂过、被收起了）：下次挂载时补发的那份换成新的；放行（bypass）也以这份为准，后台唤醒的审批跟着放
      try { client.rememberSession(id, { desiredConfig: { mode } }); } catch {}
    }
  }

  if (model || thought) {
    if (mounted) {
      try {
        const before = extractConfigSummary(mounted.configOptions || [], mounted.modes, mounted.models);
        let res = null;
        if (model && model !== before.model) res = await client.setConfigOption(id, 'model', model);
        const cur = () => res?.configOptions || client.getMountedSnapshot?.(id)?.configOptions || mounted.configOptions || [];
        // 要设的思考档：给了就用给的；只换了模型就设回原来的
        const keep = thought || (model ? before.thoughtLevel || '' : '');
        if (keep) {
          const offered = configValues(cur(), 'thought_level').map((x) => x.value);
          const now = extractConfigSummary(cur()).thoughtLevel || '';
          const which = model || before.model || '';
          if (!offered.length) {
            if (thought) notes.push(`模型 ${which} 没有思考档，effort 没有设。`);
          } else if (!offered.includes(keep)) {
            notes.push(thought ? `模型 ${which} 不提供思考档「${keep}」，按它眼下的「${now}」。` : `新模型不提供原来的思考档「${keep}」，按它的「${now}」。`);
          } else if (now !== keep) {
            // 模型已经换上了：思考档设不上只照实说，不把整次说成没改
            try { res = await client.setConfigOption(id, 'thought_level', keep); }
            catch (e) { if (!res) throw e; notes.push(`思考档「${keep}」没设上（${errText(e, 120)}），按它眼下的「${now}」。`); }
          }
        }
        liveOpts = cur();
        const sum = extractConfigSummary(liveOpts);
        final = { ...final, model: sum.model || final.model, thoughtLevel: sum.thoughtLevel || null };
      } catch (e) {
        const done = mode ? `权限模式已经换成「${MODE_LABEL[final.mode] || final.mode}」，` : '';
        return { ok: false, reason: `${done}Antigravity 没接受这次的模型 / 思考档：${errText(e)}` };
      }
    } else if (client?.knownSessions?.has?.(id)) {
      try { client.rememberSession(id, { desiredConfig: { ...(model ? { model } : {}), ...(thought ? { thought_level: thought } : {}) } }); } catch {}
    }
  }

  // 下一轮的 desiredConfig 从侧车表来：写进去（没设上的思考档不写；挂着时模式已由 applyAgyConfig 记过，再写一遍无妨）
  try {
    rememberSessionConfig(ctx.agyDir, id, {
      ...(final.model ? { model: final.model } : {}),
      ...(final.thoughtLevel ? { thought_level: final.thoughtLevel } : {}),
      ...(final.mode && mode ? { mode: final.mode } : {}),
    });
  } catch (e) { return { ok: false, reason: `记不下这个会话的设置：${errText(e)}` }; }
  try {
    retuneQueued(agyGenKey(ctx.key || 'admin'), id, {
      ...(model && final.model ? { model: final.model } : {}),
      ...(thought && final.thoughtLevel ? { thoughtLevel: final.thoughtLevel } : {}),
      ...(mode && final.mode ? { mode: final.mode } : {}),
    });
  } catch {}

  // 开着这个会话的设备跟上
  if (g) {
    if (final.model && model) g.collabModel = final.model;
    if (liveOpts) {
      try { genEmit(g, { type: 'config', sessionId: id, configOptions: liveOpts, model: final.model, thoughtLevel: final.thoughtLevel, ...(mode ? { mode: final.mode } : {}) }); } catch {}
      if (model || thought) notes.push('它正在跑：新的模型 / 思考档已经交给 Antigravity，这一轮余下的步骤换不换由 Antigravity 决定，下一轮一定按新的跑。');
    } else {
      notes.push('它这一轮正在开跑（会话还在挂载）：这一轮按开跑时的设置，下一轮按新的跑。');
    }
  } else {
    try { busPublish(ctx.key, { type: 'agy.bg_update', sessionId: id, why: 'config' }); } catch {}
  }
  const changed = {
    ...(wantModel ? { model: final.model } : {}),
    // 只换了模型、会话挂着：新模型落到的思考档也报回去（agy 换模型会动它）
    ...(wantEffort || (wantModel && mounted && final.thoughtLevel) ? { effort: final.thoughtLevel } : {}),
    ...(wantMode ? { permission_mode: final.mode } : {}),
  };
  return {
    ok: true,
    // 在跑、挂着、只改了模式：放行 / 审批口径当场就换了；其余下一轮一定生效
    applied: g && mounted && mode && !model && !thought ? 'live' : 'next',
    changed,
    ...(wantModel ? { model: changed.model } : {}),
    ...(changed.effort !== undefined ? { effort: changed.effort } : {}),
    ...(notes.length ? { note: notes.join('') } : {}),
  };
}

// ── pending ─────────────────────────────────────────────────────────────────

const PERM_ANSWER = 'decision: once（允许这一次）/ always（始终允许）/ deny（拒绝）/ cancel（取消）';
const QUESTION_ANSWER = 'answers: 每个问题一项——选项文字或 {selected:[…], custom:"…"}；或 decision:"cancel"';

// 这一轮挂着的审批卡（可能好几张）与表单提问
function cardsOf(g) {
  const perms = Array.isArray(g?.pendingPermissions) && g.pendingPermissions.length ? g.pendingPermissions : (g?.pendingPermission ? [g.pendingPermission] : []);
  return { perms: perms.filter((p) => p && p.requestId !== undefined && p.requestId !== null), question: g?.pendingQuestion || null };
}

/** 在等人回答的卡：[{ id, kind, title, detail?, answerWith }]。只认这个会话在跑的那一轮里的。 */
export function agyPending(ctx, sid) {
  if (!available(ctx)) return [];
  const g = liveGen(ctx, sid);
  if (!g) return [];
  const { perms, question } = cardsOf(g);
  const out = perms.filter((p) => !userOnlyCard(p)).map((p) => {
    const tc = p.toolCall || {};
    const opts = (p.options || []).map((o) => o.name || o.optionId).filter(Boolean);
    return {
      id: String(p.requestId), kind: 'approval', title: clip(tc.title || tc.name || tc.kind || '审批', 300),
      ...(opts.length ? { detail: `选项：${opts.join(' / ')}` } : {}), answerWith: PERM_ANSWER,
    };
  });
  if (question && question.requestId !== undefined && question.requestId !== null) {
    const fields = Array.isArray(question.fields) ? question.fields : [];
    const detail = fields.map((f, i) => {
      const opts = (f.options || []).map((o) => o.label).filter(Boolean);
      return `${i + 1}. ${f.description || f.title || f.key || ''}${f.kind === 'multi' ? '（可多选）' : ''}${opts.length ? `：${opts.join(' / ')}` : ''}`;
    }).join('；');
    out.push({ id: String(question.requestId), kind: 'question', title: clip(question.message || fields[0]?.title || '提问', 300), ...(detail ? { detail: clip(detail, 1200) } : {}), answerWith: QUESTION_ANSWER });
  }
  return out;
}

// ── actions ─────────────────────────────────────────────────────────────────

const fail = (code, reason) => ({ ok: false, code, reason });

async function renameAction(ctx, sid, args = {}) {
  const s = sessionOf(ctx, sid);
  if (s.reason) return fail(s.code, s.reason);
  const title = String(args.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const meta = renameAgySession(ctx, s.id, title);
  if (!meta) return fail('not_found', '这个 Antigravity 会话已经删除');
  return { ok: true, ...(title ? {} : { text: '已去掉自定义标题，回到自动标题。' }) };
}

async function archiveAction(ctx, sid) {
  const s = sessionOf(ctx, sid);
  if (s.reason) return fail(s.code, s.reason);
  await hideAgySession(ctx, s.id);
  return { ok: true };
}

async function unarchiveAction(ctx, sid) {
  const s = sessionOf(ctx, sid);
  if (s.reason) return fail(s.code, s.reason);
  restoreAgySession(ctx, s.id);
  return { ok: true };
}

async function deleteAction(ctx, sid) {
  const s = sessionOf(ctx, sid);
  if (s.reason) return fail(s.code, s.reason);
  try { await purgeAgySession(ctx, s.id); } catch (e) { return fail('failed', `删除失败：${errText(e)}`); }
  return { ok: true };
}

async function answerAction(ctx, sid, args = {}) {
  const s = sessionOf(ctx, sid);
  if (s.reason) return fail(s.code, s.reason);
  // 侧栏通知里的 id 是「会话:请求」，两种都认
  const rid = String(args.id ?? '').split(':').pop().trim();
  if (!rid) return fail('bad_args', 'id 要给：在等的那张卡的 id（info 里有）。');
  const { perms, question } = cardsOf(s.g);
  const perm = perms.find((p) => String(p.requestId) === rid) || null;
  const q = !perm && question && String(question.requestId) === rid ? question : null;
  if (!perm && !q) return fail('not_found', `这个会话没有在等的卡「${clip(rid, 40)}」（已经答过、超时，或不是这个会话的）。`);
  if (perm && userOnlyCard(perm)) return fail(USER_ONLY_CODE, USER_ONLY_REASON);
  const decision = String(args.decision ?? '').trim().toLowerCase();
  let r;
  if (perm) {
    const choice = permissionChoice(perm.options, decision);
    if (!choice) return fail('bad_args', `审批要给 ${PERM_ANSWER}。`);
    if (choice.error) return fail('failed', choice.error);
    r = answerAgyPermission(ctx, rid, { ...choice, assistant: true, sessionId: s.id });
    if (r?.code === USER_ONLY_CODE) return fail(USER_ONLY_CODE, USER_ONLY_REASON);
  } else if (decision === 'cancel') {
    r = answerAgyQuestion(ctx, rid, { action: 'cancel', sessionId: s.id });
  } else {
    let answers = Array.isArray(args.answers) ? args.answers : null;
    // 只有一个问题、只写了 feedback：当成对它的文字回答
    if (!answers && typeof args.feedback === 'string' && args.feedback.trim()) answers = [args.feedback.trim()];
    if (!answers) return fail('bad_args', `提问要给 ${QUESTION_ANSWER}。`);
    r = answerAgyQuestion(ctx, rid, { action: 'accept', sessionId: s.id, content: questionContent(q.fields, answers) });
  }
  if (!r?.ok) return fail('not_found', r?.error ? `没答上：${r.error}` : '这张卡已经答过或超时。');
  return { ok: true };
}

export const agyActions = Object.freeze({
  rename: { run: renameAction },
  // 隐藏会关掉 ACP 挂载，在跑时做会把这一轮打断：只在空闲时
  archive: { run: archiveAction, idle: true, desc: '归档（从侧栏隐藏，能恢复；只在空闲时）' },
  unarchive: { run: unarchiveAction },
  delete: { run: deleteAction, irreversible: true, desc: '彻底删除（会话记录与 agy 的文件一并删掉，在跑会先停下）' },
  answer: { run: answerAction },
});

export const AGY_API_HINT = '收藏、引用、排队消息等其余操作：/api/agy/*（body 带 id 或 sessionId），经 bridge 操作 api.call 调';

/** 并进协作驱动的管会话钩子。 */
export function agyManageHooks() {
  return {
    settings: (ctx, sid) => agySettings(ctx, sid),
    configure: (ctx, sid, patch) => configureAgySession(ctx, sid, patch),
    actions: agyActions,
    pending: (ctx, sid) => agyPending(ctx, sid),
    userOnlyPending: (ctx, sid) => available(ctx) && cardsOf(liveGen(ctx, sid)).perms.some(userOnlyCard),
    apiHint: AGY_API_HINT,
  };
}
