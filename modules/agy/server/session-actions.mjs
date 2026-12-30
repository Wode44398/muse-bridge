// Antigravity 会话的几样操作：分页路由（routes/agy.mjs、agy-session-manage.mjs）与协作驱动的管会话钩子（collab/manage.mjs）共用一份，
// 界面上点和 agent 经内核做，效果一模一样（侧车表、ACP 挂载、子代理监视、各设备侧栏的推送都在这里）。
//   隐藏 / 恢复：可撤回；彻底删除：撤不回（session-purge.mjs）；改名：'' = 回到自动标题；
//   切配置：同模型 / 思考档 / 模式选择器（会挂载会话，见 applyAgyConfig）；
//   答卡：审批（session/request_permission）与表单提问（含 bridge 自己弹的确认卡，mcp/ask.mjs），多个进程挨个问。

import { acpFor, acpClientsOf, acpHolding } from './acp/index.mjs';
import { pickAllowOption } from './acp/bypass.mjs';
import { isAlwaysAllowOption } from './mcp/approval.mjs';
import {
  hideSession, restoreSession, renameSession, getSessionMeta, rememberSessionConfig, resolveVerifiedSessionCwd,
} from './sessions.mjs';
import { loadAgySettings } from './settings.mjs';
import { authorizeProjectPath } from './projects.mjs';
import { buildAgySessionTooling } from './mcp/config.mjs';
import { resolveAgyPrompt } from './prompt/turn.mjs';
import { answerBridgeQuestion } from './mcp/ask.mjs';
import { officialScratchDir } from './standalone.mjs';
import { publishAgySessions } from './presence.mjs';
import { stopSubagentMonitor, noteSessionOwner } from './subagent-monitor.mjs';
import { deleteAgySession } from './session-purge.mjs';
import { sessionGone } from '@bridge/core/runtime/session-family.mjs';

// ── 隐藏 / 恢复 / 改名 / 彻底删除 ───────────────────────────────────────────

/** 隐藏（可恢复）：记进侧车表、停掉子代理监视、关掉并忘掉 ACP 挂载，侧栏跟上。 */
export async function hideAgySession(ctx, id) {
  hideSession(ctx.agyDir, id);
  stopSubagentMonitor(ctx.key, id);
  for (const owner of acpHolding(ctx, id)) {
    await owner.closeSession(id).catch(() => {});
    owner.forgetSession(id);
  }
  publishAgySessions(ctx, { sessionId: id, why: 'hide' });
}

/** 取消隐藏。 */
export function restoreAgySession(ctx, id) {
  restoreSession(ctx.agyDir, id);
  publishAgySessions(ctx, { sessionId: id, why: 'restore' });
}

/** 改名：title 为空串 = 去掉自定义标题、回到自动标题。返回改完的侧车记录（会话已彻底删除时 null）。 */
export function renameAgySession(ctx, id, title) {
  const meta = renameSession(ctx.agyDir, id, title ?? '');
  publishAgySessions(ctx, { sessionId: id, why: 'rename' });
  return meta;
}

/** 彻底删除（撤不回）：先停子代理监视，再走 session-purge.mjs；返回 deleteAgySession 的结果。id 格式不对抛 status 400。 */
export async function purgeAgySession(ctx, id) {
  stopSubagentMonitor(ctx.key, id);
  const r = await deleteAgySession(ctx, id);
  publishAgySessions(ctx, { sessionId: r.sessionId, why: 'delete' });
  try { sessionGone(ctx, r.sessionId, { agent: 'agy' }); } catch {}   // 会话树跟着清；隐藏能恢复，不走这里
  return r;
}

// ── 切配置（模型 / 思考档 / 模式选择器）──────────────────────────────────────

/**
 * 对一个会话设一项配置，同分页的选择器：没挂着就先挂上（带这个会话的工作目录与 bridge 工具），设完记进侧车表（下一轮的 desiredConfig）。
 * set = { configId, value } | { modeId } | { modelId }；cwd = 侧车表里没有工作目录时调用方给的（要过项目授权）。
 * 模式 bypass 由 ACP 客户端处理（acp/bypass.mjs：垫底模式尽力设、审批由 bridge 自动放）。返回 ACP 客户端的结果（configOptions 与摘要）。
 */
export async function applyAgyConfig(ctx, sessionId, set = {}, { cwd = '' } = {}) {
  const settings = loadAgySettings(ctx.agyDir);
  const meta = getSessionMeta(ctx.agyDir, sessionId);
  const verifiedCwd = meta?.cwd || await resolveVerifiedSessionCwd(ctx, sessionId) || officialScratchDir(ctx, sessionId);
  let sessionCwd = verifiedCwd;
  if (!sessionCwd && cwd) {
    try { sessionCwd = authorizeProjectPath(ctx, cwd); } catch {}
  }
  if (!sessionCwd) sessionCwd = settings.defaultCwd || ctx.cwd;

  const resolvedMountCwd = verifiedCwd || sessionCwd;
  const extraDirs = Array.isArray(meta?.additionalDirectories) ? meta.additionalDirectories : [];
  const prompt = await resolveAgyPrompt(ctx, { record: meta?.promptPreset, cwd: resolvedMountCwd, additionalDirectories: extraDirs });
  const tooling = buildAgySessionTooling({ ctx, settings, cwd: resolvedMountCwd, additionalDirectories: extraDirs, prompt });
  const sessionMeta = {
    cwd: resolvedMountCwd,
    forceCwd: !!verifiedCwd,
    mcpServers: tooling.mcpServers,
    // 协作空间的记忆目录在工作目录外时多一个（config.mjs buildAgySessionTooling）；空间外就是 extraDirs
    additionalDirectories: tooling.additionalDirectories || extraDirs,
    systemPromptAppend: tooling.systemPromptAppend,
  };

  const client = acpFor(ctx, sessionId);
  noteSessionOwner(ctx, client, sessionId);
  client.noteTooling?.(tooling.toolingSig);   // 改配置也会挂载会话：工具清单变了同样先换进程
  let out;
  if (set.configId) out = await client.setConfigOption(sessionId, set.configId, set.value, sessionMeta);
  else if (set.modeId) out = await client.setMode(sessionId, set.modeId, sessionMeta);
  else if (set.modelId) out = await client.setModel(sessionId, set.modelId, sessionMeta);
  else throw Object.assign(new Error('请提供 configId、modeId 或 modelId'), { status: 400 });

  rememberSessionConfig(ctx.agyDir, sessionId, {
    ...(out.model ? { model: out.model } : {}),
    ...(out.thoughtLevel ? { thought_level: out.thoughtLevel } : {}),
    ...(out.mode ? { mode: out.mode } : {}),
  }, verifiedCwd ? { cwd: verifiedCwd } : {});
  return out;
}

// ── 答卡 ────────────────────────────────────────────────────────────────────

// 请求可能来自主进程，也可能来自桌面版存储进程：挨个问，第一个认得这张卡的算数。
// 只在这个身份自己名下的进程里找——requestId 是每个进程各自从 1 数起的小整数，跨身份去试就能替别人点允许。
// 同一身份的两个进程也可能各挂一张同号的卡：给了 sessionId 就只找这个会话的那张，找不到就是没有，不去答别的会话的。
// 没给的是老前端和旧 apk，照旧按编号试。
function answerAcross(ctx, requestId, sessionId, fn) {
  let last = null;
  for (const c of acpClientsOf(ctx)) {
    if (sessionId && !c.holdsRequest(requestId, sessionId)) continue;
    const r = fn(c);
    if (r?.ok) return r;
    // 带 code 的是「认得这张卡、但不许这么答」，比后面进程回的「不存在」说得准
    if (!last?.code) last = r;
  }
  return last || { ok: false, error: '该请求已结束或不存在' };
}

/**
 * 答一张审批卡：{ optionId, outcome:'selected'|'cancelled', assistant, sessionId }。返回 { ok, code?, error? }。
 * sessionId：卡所在的会话，知道就要带（见 answerAcross）。
 * assistant：来答的是助手（不是用户本人）——只能本人答的卡回 code 'user_only'，其余卡不受影响。
 */
export function answerAgyPermission(ctx, requestId, { optionId = '', outcome = 'selected', assistant = false, sessionId = '' } = {}) {
  return answerAcross(ctx, requestId, sessionId, (c) => c.answerPermission(String(requestId), { optionId, outcome, assistant }));
}

/** 答一张表单提问：{ action:'accept'|'cancel', content, sessionId }。bridge 自己弹的确认卡（bq-…）不在 ACP 那边，先认它。 */
export function answerAgyQuestion(ctx, requestId, { action = 'accept', content = {}, sessionId = '' } = {}) {
  const own = answerBridgeQuestion(ctx, String(requestId), { action, content });
  if (own) return own;
  return answerAcross(ctx, requestId, sessionId, (c) => c.answerQuestion(String(requestId), { action, content }));
}

/**
 * 审批的决定 → 卡上要点的选项：once / allow / always / auto / accept = 允许（always 有「始终允许」那一项就点它），
 * deny / reject = 拒绝（没有拒绝项就当取消），cancel = 取消。认不出回 null。
 */
export function permissionChoice(options, decision) {
  const opts = Array.isArray(options) ? options : [];
  const d = String(decision || '').trim().toLowerCase();
  if (d === 'cancel') return { outcome: 'cancelled' };
  if (['once', 'allow', 'always', 'auto', 'accept'].includes(d)) {
    const always = d === 'always' ? opts.find((o) => o && o.optionId && isAlwaysAllowOption(o)) : null;
    const allow = always || pickAllowOption(opts);
    return allow ? { optionId: String(allow.optionId), outcome: 'selected' } : { error: '此审批卡没有「允许」选项' };
  }
  if (['deny', 'reject'].includes(d)) {
    const no = opts.find((o) => String(o?.kind).startsWith('reject')) || opts.find((o) => /^(deny|reject)/i.test(String(o?.optionId)));
    return no ? { optionId: String(no.optionId), outcome: 'selected' } : { outcome: 'cancelled' };
  }
  return null;
}

// 字符串答案：是某个选项（文字或取值）就当选中，否则当自定义回答
function fieldValue(f, a) {
  const opts = Array.isArray(f.options) ? f.options : [];
  const pick = (s) => { const o = opts.find((x) => x.label === s || x.value === s); return o ? o.value : null; };
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    const sel = (Array.isArray(a.selected) ? a.selected : []).map(String);
    if (f.kind === 'multi') return [...sel.map((s) => pick(s) ?? s), ...(a.custom ? [String(a.custom)] : [])];
    const first = sel.length ? (pick(sel[0]) ?? sel[0]) : (a.custom != null ? String(a.custom) : '');
    return fieldValue(f, first);
  }
  if (f.kind === 'multi') return (Array.isArray(a) ? a : [a]).map((s) => pick(String(s)) ?? String(s));
  if (f.kind === 'boolean') return a === true || /^(true|yes|y|1|是|好|对|允许)$/i.test(String(a).trim());
  if (f.kind === 'number') { const n = Number(a); return Number.isFinite(n) ? n : String(a); }
  const s = String(a ?? '');
  return f.kind === 'single' ? (pick(s) ?? s) : s;
}

/** 表单提问的答案（每个问题一项，按顺序）→ 提交给 agy 的 content（键 = 字段 key）。 */
export function questionContent(fields, answers) {
  const content = {};
  (Array.isArray(fields) ? fields : []).forEach((f, i) => {
    if (answers[i] !== undefined && answers[i] !== null) content[f.key] = fieldValue(f, answers[i]);
  });
  return content;
}
