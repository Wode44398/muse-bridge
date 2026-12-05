// POST /api/chat agent:'codex' 的一轮：编排。
//   选号（pool）→ 占 gen、开 SSE（codex/gen.mjs）→ 线程参数：工具与指令（tools）→ 服务端请求处理器：审批与工具调用
//   （approvals、tools）→ 跑一轮（runtime/turn.mjs）→ 收尾落 sidecar 与终态事件（codex/finish.mjs）。
// Codex 自己在 CODEX_HOME 里存真正的线程，续聊交回 thread id 由 thread/resume 接上；sidecar 只给会话列表、
// 历史渲染与「只续自己的线程」的校验用。

import path from 'node:path';
import { statSync } from 'node:fs';
import { mimeType } from '@bridge/core/runtime/http-file.mjs';
import * as codexHist from '../codex-history.mjs';
import * as pool from '../pool/index.mjs';
import * as tools from '../tools/index.mjs';
import * as approvals from '../approvals/index.mjs';
import { messageOf } from '../runtime/client.mjs';
import { openCodexGen, runLimits } from './codex/gen.mjs';
import { artifactCollector, kindOf } from './codex/artifacts.mjs';
import { streamCallbacks } from './codex/stream.mjs';
import { finishTurn, finishCrashed } from './codex/finish.mjs';
import { limitHit, switchAfterLimit, moveOffFrozen } from './codex/switch.mjs';
import { threadSetup } from './codex/thread-setup.mjs';
import { CODEX_MODEL_DEFAULT, CODEX_EFFORT_DEFAULT } from '@bridge/core/config/capabilities.mjs';
import { clampTurn, modelsFor, cachedModels } from '../models/catalog.mjs';
import { noteHealthy, markLimited, onLimitsChange, cachedLimits } from '../pool/limits.mjs';
import { touch } from '../pool/hosts.mjs';
import { installAdopter, rememberOwner } from './codex/adopt.mjs';
import { effectiveSettings, reasoningSummaryOf } from '../settings.mjs';
import { poolSettings } from '../pool/accounts.mjs';
import { HUB_ID, hubRoute, resolveHubModel } from '../hub/provider.mjs';
import { ownsThread, threadAccount, claimThread } from '../ownership.mjs';

export { codexGenKey } from './codex/gen.mjs';
export { pathsFromText, pathsFromTool } from './codex/artifacts.mjs';

// 图片走 App Server 原生的 localImage；其余文件以已过守卫的绝对路径写进提示，由 Codex 用自己的工具去看。
const IMAGE_ATTACHMENT = /\.(?:png|jpe?g|webp|gif)$/i;

function userAttachmentsOf(attachments, attachmentMeta) {
  const metaByPath = new Map((attachmentMeta || []).map((item) => [path.resolve(item.path), item]));
  return (attachments || []).map((file) => {
    const meta = metaByPath.get(path.resolve(file)) || {};
    let size = Number(meta.size) || 0;
    if (!size) { try { size = statSync(file).size; } catch {} }
    return {
      name: String(meta.name || path.basename(file)), path: file,
      kind: kindOf(meta.name || file), size, mime: String(meta.mime || mimeType(meta.name || file, { fallback: '' })), source: 'upload',
    };
  });
}

/**
 * @param {object} o  { message, sessionId, codexModel, codexEffort, codexServiceTier, codexProject, attachments, attachmentMeta, ctx,
 *                      codexAccount?, codexApproval?, codexSandbox?, codexMode? }
 */
export async function runCodexChat(req, res, o) {
  const { message, sessionId, codexProject, attachments, attachmentMeta, ctx } = o;
  const histDir = (ctx && ctx.codexHist) || undefined; // undefined -> 管理员的默认目录
  // 只续调用者自己的线程（sidecar 里有这个 id）；陌生 / 已删 / 别人的 id 一律另开新线程，不泄露访问
  // 归属以号池目录里的台账为准（ownership.mjs）：sidecar 在成员自己的工作空间里，他写得到
  const resumeId = (sessionId && ownsThread(ctx, sessionId)) ? sessionId : undefined;
  const threadMeta = (resumeId && codexHist.readThreadMeta(resumeId, histDir)) || {};
  // 已有会话钉在它的号上；台账里没记号的是翻修前的老会话，都在本机账号（不能按新会话选号——会被送到没有这个线程的号上）
  let threadAcct = resumeId ? (threadAccount(resumeId) || pool.LOCAL_ID) : null;
  // 没指定模型 / 强度的（无头转来的轮、前端没选）：续聊沿用这个会话上一轮实际用的
  const wantModel = o.codexModel || threadMeta.model || CODEX_MODEL_DEFAULT;
  const wantEffort = o.codexEffort || threadMeta.effort || CODEX_EFFORT_DEFAULT;
  const wantTier = o.codexServiceTier !== undefined ? o.codexServiceTier : (threadMeta.serviceTier || null);
  // 会话所在的号冻结了：先迁到能接手的号再跑（迁不动就由 serverForTurn 照实报「冻结了」）
  let frozenFrom = null;
  if (resumeId && pool.accountFrozen(threadAcct)) {
    const to = await moveOffFrozen(ctx, { threadId: resumeId, fromId: threadAcct, model: wantModel });
    if (to) { frozenFrom = threadAcct; threadAcct = to; }
  }
  // 走模型中心：老会话记着 hub，或新会话选的是「<服务>/<模型>」
  const viaHub = resumeId ? threadAcct === HUB_ID : !!resolveHubModel(wantModel, ctx);
  let route;
  try {
    route = viaHub
      ? hubRoute(ctx, { model: wantModel })
      : await pool.serverForTurn(ctx, { accountId: resumeId ? threadAcct : (o.codexAccount || null), sessionId: resumeId || null, model: wantModel });
  } catch (e) {
    // 选号失败（成员没有共享号、号已删 / 停用、进程起不来）：还没开 SSE，直接回 JSON 让前端给出原因；无头的一轮（会话协作转来的）抛给调用方
    if (!res) throw e;
    res.writeHead(e?.status || 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e?.message || e), code: e?.code || null }));
    return;
  }

  // 先占 gen：设备马上看得到这一轮开跑了，无头转来的轮也不会等拉目录那几秒才登记
  const run = openCodexGen(req, res, ctx, {
    sessionId: resumeId || null, projectId: codexProject?.id || null, userText: message,
    accountId: route.accountId, limits: runLimits(ctx, poolSettings()),
  });
  if (!run) return;
  const { gen, send } = run;
  if (frozenFrom) send({ type: 'account-switch', sessionId: resumeId, from: frozenFrom, to: route.accountId, reason: 'frozen' });

  // 按所选号的模型目录夹紧。各号目录不同（免费号不支持静态表里的默认模型），目录还没拉到就先把进程起来拉一次（限时），
  // 拉不到才退回静态表；这一轮反正要起进程。模型中心：模型已在 hubRoute 里夹好，强度照传，没有 Fast
  if (!viaHub && !cachedModels(route.accountId)) {
    try {
      await route.server.ensureStarted();
      await Promise.race([modelsFor(route.accountId), new Promise((r) => setTimeout(r, 8000).unref?.())]);
    } catch {}
  }
  const clampFor = (acct) => (viaHub
    ? { model: route.model, effort: wantEffort, serviceTier: null }
    : clampTurn(acct, { model: wantModel, effort: wantEffort, serviceTier: wantTier }));
  let { model: codexModel, effort: codexEffort, serviceTier: codexServiceTier } = clampFor(route.accountId);
  if (!viaHub) modelsFor(route.accountId).catch(() => {});

  const cwd = codexProject?.path || (ctx ? ctx.cwd : process.cwd());
  const userAttachments = userAttachmentsOf(attachments, attachmentMeta);
  const attNote = (attachments && attachments.length)
    ? '本轮附件（只处理这些已授权路径）：\n' + attachments.map((p) => '- ' + p).join('\n') + '\n\n' : '';
  const titleHint = message || userAttachments.map((a) => a.name).join('、');
  // 请求没指定就用设置里这个身份的默认档；都夹到身份允许的范围
  const eff = effectiveSettings(ctx);
  const policy = approvals.resolvePolicy(ctx, { approval: o.codexApproval || eff.approvalPolicy, sandbox: o.codexSandbox || eff.sandbox });
  // 这一轮的上下文挂在 gen 上：工具中枢与审批桥按 gen 取（池键、相对路径、放不放行都看它）
  Object.assign(gen, {
    cwd, home: route.home, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox,
    ctxKey: ctx?.key || 'admin', turnOrigin: o.turnOrigin || null, vizPlatform: o.vizPlatform || null,
    // 没有发起连接的轮（会话协作转来的、自动修复叫醒的）没人盯着：审批卡 30 分钟没人答就拒掉并停下
    unattended: !res,
  });
  tools.turnStarted(ctx, gen);
  // 这一轮所用号的额度推送转给前端（rate-limits 事件）：用量环实时走
  const offLimits = onLimitsChange((id) => { if (id === route.accountId) { const v = cachedLimits(id); if (v) send({ type: 'rate-limits', accountId: id, limits: v }); } });
  const artifacts = artifactCollector({ cwd, home: route.home, uploads: ctx?.uploads, threadId: resumeId || null });
  // Codex 自己续跑的轮（排队消息、目标）由认领者按线程主人接住，见 codex/adopt.mjs
  installAdopter(route.server);
  const ownerInfo = () => ({ ctx, histDir, project: codexProject, cwd, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox, accountId: route.accountId, home: route.home });
  let threadTools = null;
  const { callbacks, state } = streamCallbacks({
    send, gen, cwd, artifacts,
    meta: { model: codexModel, effort: codexEffort, serviceTier: codexServiceTier, accountId: route.accountId, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy },
    onThread: (tid) => {
      rememberOwner(tid, ownerInfo());
      // 新线程登记归属；老会话第一次续聊补登所属号
      claimThread(ctx, tid, route.accountId);
      if (resumeId) return;
      codexHist.ensureConversation(tid, histDir, {
        projectId: codexProject?.id, projectName: codexProject?.name, titleHint,
        accountId: route.accountId, tooling: threadTools?.tooling || null,
      });
    },
  });
  const meta = () => ({
    contextUsage: state.contextUsage, projectId: codexProject?.id, projectName: codexProject?.name, titleHint, userAttachments,
  });

  try {
    const planExtra = o.codexMode === 'plan' && codexModel ? { collaborationMode: { mode: 'plan', settings: { model: codexModel } } } : {};
    // 审批桥一轮一个：卡片挂在 gen 上，这一轮收尾时还挂着的一并收掉；它要先看到这一轮的原始通知（改文件的 diff、resolved 收卡）
    const approve = approvals.approvalHandler(ctx, { getGen: () => gen, send, signal: gen.abort.signal });
    const runOnce = async (threadId, tooling, text = attNote + message) => {
      threadTools = await threadSetup(ctx, { cwd, server: route.server, tooling, resume: !!threadId });
      // 逐轮上下文只给中枢的线程（要先知道这个线程的工具形态）
      const additionalContext = tools.turnContext(ctx, gen, threadTools.tooling);
      try {
        return await route.server.runTurn({
          message: text,
          threadId,
          model: codexModel,
          effort: codexEffort,
          serviceTier: codexServiceTier,
          images: (attachments || []).filter((p) => IMAGE_ATTACHMENT.test(p)),
          cwd,
          sandbox: policy.sandbox,
          approvalPolicy: policy.approvalPolicy,
          thread: threadTools,
          // 推理摘要按轮带：线程级 config 只在建 / 载线程时生效，按轮带上已开着的对话下一轮就跟着设置走
          turn: { summary: reasoningSummaryOf(), ...(additionalContext ? { additionalContext } : {}), ...planExtra },
          onServerRequest: [
            tools.toolCallHandler(ctx, () => gen),
            approve,
          ],
          signal: gen.abort.signal,
          ...callbacks,
          onNotification: (method, params) => { approve.onNotification(method, params); callbacks.onNotification(method, params); },
          onUsage: (contextUsage) => { state.contextUsage = contextUsage; callbacks.onUsage(contextUsage); },
        });
      } catch (error) {
        return { text: '', threadId: threadId || state.threadSeen || null, status: 'failed', isError: true, errorMsg: messageOf(error, 'Codex App Server 调用失败'), usage: null };
      }
    };

    let r = await runOnce(resumeId, threadMeta.tooling || null);
    // 撞线：原号冷却；开着无缝换号就迁到下一个号重跑一次（只换一次，换过去还撞就照实报错）
    if (limitHit(r) && !gen.abort.signal.aborted) {
      const tid = r.threadId || resumeId || state.threadSeen || null;
      const sw = await switchAfterLimit(ctx, { route, threadId: tid, histDir, model: codexModel });
      if (sw.route) {
        send({ type: 'account-switch', sessionId: tid, from: route.accountId, to: sw.route.accountId, reason: 'rate-limit' });
        route = sw.route;
        ({ model: codexModel, effort: codexEffort, serviceTier: codexServiceTier } = clampFor(route.accountId));
        installAdopter(route.server);
        Object.assign(gen, { accountId: route.accountId, home: route.home });
        artifacts.setHome(route.home);
        const tooling = tid ? (codexHist.readThreadMeta(tid, histDir)?.tooling || null) : null;
        // 撞线那一轮的用户消息已经在迁过去的历史里了：再发一遍原文就成了两条，这里只请它接着做
        r = await runOnce(tid, tooling, tid ? '（上一条消息因为额度用尽没有完成，已换到另一个账号。请接着完成上面那条消息。）' : attNote + message);
      } else {
        r = { ...r, limit: sw.limit };
      }
    }

    // Plan 模式只给出计划（没有正文）是正常完成，不是「Codex 无输出」
    if (r.status === 'completed' && !String(r.text || '').trim() && state.planText) r = { ...r, text: state.planText, isError: false, errorMsg: '' };
    // 一轮正常跑完：这个号没撞线（推送里没带撞线信息时冷却也该解开）；凭据失效的号冷却半小时，选号先绕开它
    if (r.status === 'completed' && !r.isError && route.accountId !== HUB_ID) noteHealthy(route.accountId);
    if (r.errorInfo === 'unauthorized' && route.accountId !== HUB_ID) markLimited(route.accountId, { until: Date.now() + 30 * 60_000, reason: 'auth' });
    const convId = r.threadId || resumeId || state.threadSeen || null;
    if (!state.sessionSent && convId) send({ type: 'session', sessionId: convId, model: codexModel, effort: codexEffort, serviceTier: codexServiceTier, accountId: route.accountId });
    const assistantAttachments = artifacts.collect(convId, r.text);
    if (r.contextUsage) state.contextUsage = r.contextUsage;
    finishTurn({ send, histDir, convId, message, result: r, attachments: assistantAttachments, meta: { ...meta(), assistantAttachments } });
    // 这一轮实际用的设置记进 sidecar：续聊、会话操作载线程、前端恢复选择器都看它
    if (convId) codexHist.updateThreadMeta(convId, histDir, { model: codexModel, effort: codexEffort || null, serviceTier: codexServiceTier || null, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy });
    tools.turnEnded(ctx, gen, { text: r.text || '', status: r.status });
  } catch (err) {
    finishCrashed({ send, histDir, convId: resumeId || state.threadSeen, message, partial: state.acc, meta: meta(), error: err });
  } finally {
    offLimits();
    // 最近使用记在收尾：长轮刚跑完别被空闲回收
    touch(route.accountId);
    run.close();
  }
}
