// POST /api/chat agent:'codex' 的一轮：编排。
//   选号（pool；进沙箱的成员见 member/place.mjs、lane.mjs）→ 占 gen、开 SSE（codex/gen.mjs）→ 线程参数：工具与指令（tools）→ 服务端请求处理器：审批与工具调用
//   （approvals、tools）→ 跑一轮（runtime/turn.mjs）→ 收尾落 sidecar 与终态事件（codex/finish.mjs）。
// Codex 自己在 CODEX_HOME 里存真正的线程，续聊交回 thread id 由 thread/resume 接上；sidecar 只给会话列表、
// 历史渲染与「只续自己的线程」的校验用。

import { turnRecord } from '../journal/record.mjs';
import path from 'node:path';
import { statSync } from 'node:fs';
import { mimeType } from '@bridge/core/runtime/http-file.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import * as codexHist from '../codex-history.mjs';
import * as pool from '../pool/index.mjs';
import * as tools from '../tools/index.mjs';
import * as approvals from '../approvals/index.mjs';
import { PERMS } from '../approvals/perms.mjs';
import { messageOf } from '../runtime/client.mjs';
import { openCodexGen, runLimits, stopGen } from './codex/gen.mjs';
import { artifactCollector, kindOf } from './codex/artifacts.mjs';
import { streamCallbacks } from './codex/stream.mjs';
import { askWait } from './codex/ask-wait.mjs';
import { finishTurn, finishCrashed } from './codex/finish.mjs';
import { limitHit, switchAfterLimit, moveOffFrozen } from './codex/switch.mjs';
import { placeTurn, settleHub, takeMove, turnSeat } from '../member/place.mjs';
import { openLane, switchEvent, switchSeat } from '../member/lane.mjs';
import { withMemories, memoryGuard } from '../settings/host-memory.mjs';
import { threadSetup } from './codex/thread-setup.mjs';
import { chatLocation, PROJECTLESS } from '../projectless.mjs';
import { codexMemoryRoots } from '../collab-memory.mjs';
import { takeSpare } from './codex/spare.mjs';
import { CODEX_MODEL_DEFAULT, CODEX_EFFORT_DEFAULT, codexEffortAllowed } from '@bridge/core/config/capabilities.mjs';
import { ultraTurn } from '../models/ultra.mjs';
import { codexEfforts } from '../hub/catalog.mjs';
import { clampTurn, modelsFor, cachedModels } from '../models/catalog.mjs';
import { noteHealthy, markLimited, onLimitsChange, cachedLimits } from '../pool/limits.mjs';
import { touch } from '../pool/hosts.mjs';
import { installAdopter, rememberOwner } from './codex/adopt.mjs';
import { behaviorSettings, effectiveSettings, reasoningSummaryOf } from '../settings.mjs';
import { poolSettings } from '../pool/accounts.mjs';
import { HUB_ID, hubRoute, resolveHubModel, hubTurnModel, hubEffort } from '../hub/provider.mjs';
import { normSpeed } from '../models/speed.mjs';
import { ownsThread, threadAccount, claimThread } from '../ownership.mjs';

import { voicePaths, hearsAudio, voiceRefused } from './codex/voice.mjs';
import { quoteFieldsOf, attachmentNote } from './codex/chat-quote.mjs';

export { codexGenKey } from './codex/gen.mjs';
export { pathsFromText, pathsFromTool } from './codex/artifacts.mjs';

// 图片走 App Server 原生的 localImage，语音走 localAudio（codex/voice.mjs）；其余文件以已过守卫的绝对路径写进提示，由 Codex 用自己的工具去看。
import { IMAGE_ATTACHMENT } from './codex/followup.mjs';
const MEMBER_HOPS = 8;   // 进沙箱的成员一轮里最多换几次号

function userAttachmentsOf(attachments, attachmentMeta) {
  const metaByPath = new Map((attachmentMeta || []).map((item) => [path.resolve(item.path), item]));
  return (attachments || []).map((file) => {
    const meta = metaByPath.get(path.resolve(file)) || {};
    let size = Number(meta.size) || 0;
    if (!size) { try { size = statSync(file).size; } catch {} }
    // 引用的对话：入口校验过的字段（meta.quote）优先；没带元数据的（无头转来的轮）按存盘名认
    const q = meta.voice ? {} : meta.quote ? meta : quoteFieldsOf({ path: file });
    return {
      name: String(meta.name || path.basename(file)), path: file,
      kind: meta.voice ? 'voice' : q.quote ? 'chat' : kindOf(meta.name || file), size, mime: String(meta.mime || mimeType(meta.name || file, { fallback: '' })), source: 'upload',
      // 语音：时长和波形柱一起记进侧车，重开线程时气泡照原样画
      ...(meta.voice ? { ms: meta.ms, peaks: meta.peaks } : {}),
      // 引用的对话：重开线程时画成对话卡，点了去被引的那一家打开
      ...(q.quote ? { quoteId: q.quoteId, quoteAgent: q.quoteAgent } : {}),
    };
  });
}

/**
 * @param {object} o  { message, sessionId, codexModel, codexEffort, codexServiceTier, codexProject, attachments, attachmentMeta, ctx,
 *                      codexAccount?, codexApproval?, codexSandbox?, codexMode?,
 *                      family?, onSession?, onGen?, titleHint?, billed? }
 *   billed：调用方已经按服主给成员的额度过了闸、记了一轮（没给 = 没过；进沙箱的成员由 member/lane.mjs 补）；
 *   family：会话协作内核发起的轮（开会话 / 唤醒）原样挂到 gen.family 上（{ origin, calls }，见 src/collab/drivers.mjs）；
 *   onSession(id)：拿到线程 id 就调一次（协作驱动开新会话时据此尽早登记父子关系）；onGen(gen)：占到 gen 槽时调（没占到不调）；
 *   titleHint：新会话的标题（不给按消息正文）。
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
  // 速度档：前端发生效的档（'standard' / 'fast' / 'ultrafast'；老前端发 'default' / 'priority'），sidecar 里老会话记的是 'priority'。
  // 一律规整成 null / 'fast' / 'ultrafast'（models/speed.mjs），下面按号池 / 模型中心各自落地
  const wantTier = normSpeed(o.codexServiceTier !== undefined ? o.codexServiceTier : (threadMeta.serviceTier || null));
  // 会话所在的号冻结了：先迁到能接手的号再跑（迁不动就由 serverForTurn 照实报「冻结了」）
  let frozenFrom = null;
  const member = boxed(ctx);   // 进沙箱的成员：用谁的账号按他的选择，会话不在那个号上就先迁过去
  if (resumeId && !member && pool.accountFrozen(threadAcct)) {
    const to = await moveOffFrozen(ctx, { threadId: resumeId, fromId: threadAcct, model: wantModel });
    if (to) { frozenFrom = threadAcct; threadAcct = to; }
  }
  // 走模型中心：老会话记着 hub，或新会话选的是「<服务>/<模型>」
  const viaHub = resumeId ? threadAcct === HUB_ID : !!resolveHubModel(wantModel, ctx);
  let route, placed = null;
  try {
    if (member && viaHub && resumeId) await settleHub(ctx, resumeId);
    if (member && !viaHub) placed = await placeTurn(ctx, { threadId: resumeId || null, fromId: threadAcct, model: wantModel, billed: o.billed === true });
    route = viaHub
      ? hubRoute(ctx, { model: wantModel })
      : placed ? placed.route : await pool.serverForTurn(ctx, { accountId: resumeId ? threadAcct : (o.codexAccount || null), sessionId: resumeId || null, model: wantModel });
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
  if (typeof o.onGen === 'function') { try { o.onGen(gen); } catch {} }
  if (frozenFrom) send({ type: 'account-switch', sessionId: resumeId, from: frozenFrom, to: route.accountId, reason: 'frozen' });
  const lane = member ? openLane(ctx, gen, { billed: o.billed === true }) : null, first = turnSeat(ctx, route.seat, route.model);
  const over = lane?.take(first);
  if (over) { send({ type: 'error', kind: 'quota', title: over.title, message: over.message, sessionId: resumeId || null }); lane.close(); run.close(); return; }
  const told = resumeId ? member && takeMove(resumeId) : placed?.from || placed?.crossed ? placed : null;
  if (told) send(switchEvent(resumeId || null, told));

  // 按所选号的模型目录夹紧。各号目录不同（免费号不支持静态表里的默认模型），目录还没拉到就先把进程起来拉一次（限时），
  // 拉不到才退回静态表；这一轮反正要起进程。模型中心：模型已在 hubRoute 里夹好，强度照传
  const knowModels = async () => {
    if (viaHub || cachedModels(route.key)) return;
    try {
      await route.server.ensureStarted();
      await Promise.race([modelsFor(route.key), new Promise((r) => setTimeout(r, 8000).unref?.())]);
    } catch {}
  };
  await knowModels();
  // 夹紧结果：model = 本体（记进 sidecar、session 事件）；turnModel = 交给 App Server 的名字；
  // serviceTier = 交给 App Server 的 serviceTier（只有号池的 'priority'）；speed = 生效的速度档（null / 'fast' / 'ultrafast'，记进 sidecar）。
  //   号池：订阅只有 Fast，想要 fast / ultrafast 都按 priority 试，目录里这个型号没有 priority 就是 Standard；
  //   模型中心：App Server 不认 ultrafast，走型号名后缀「<标签>/<型号>@<档>」（hubTurnModel，见 models/speed.mjs 文件头）
  const hubSpec = viaHub ? resolveHubModel(route.model, ctx)?.spec : null;
  const clampFor = (acct) => {
    if (viaHub) {
      const effort = hubEffort(hubSpec, o.codexEffort || threadMeta.effort, CODEX_EFFORT_DEFAULT);
      const { turnModel, tier } = hubTurnModel(ctx, route.model, wantTier, effort);
      return { model: route.model, turnModel, effort, serviceTier: null, speed: tier };
    }
    const c = clampTurn(acct, { model: wantModel, effort: wantEffort, serviceTier: wantTier ? 'priority' : null });
    return { model: c.model, turnModel: c.model, effort: c.effort, serviceTier: c.serviceTier, speed: c.serviceTier === 'priority' ? 'fast' : null };
  };
  let { model: codexModel, turnModel, effort: codexEffort, serviceTier: codexServiceTier, speed } = clampFor(route.key);
  const powerFor = () => ultraTurn({
    requested: o.codexUltra, previous: threadMeta.ultra, effort: codexEffort,
    poolModel: !viaHub ? cachedModels(route.key)?.find(m => m.model === codexModel) : null,
    hubEfforts: viaHub ? codexEfforts(hubSpec?.efforts) : undefined,
    fallback: !viaHub && codexEffortAllowed(codexModel, 'ultra'),
  });
  let power = powerFor();
  if (!viaHub) modelsFor(route.key).catch(() => {});

  const cwd = codexProject?.path || (ctx ? ctx.cwd : process.cwd());
  const memRoots = codexProject?.id === PROJECTLESS ? [] : codexMemoryRoots(ctx, cwd);
  const userAttachments = userAttachmentsOf(attachments, attachmentMeta);
  // 语音不列进附件说明：模型直接听，不用它拿工具去打开那个文件
  const voice = voicePaths(userAttachments);
  const listed = (attachments || []).filter((p) => !voice.includes(p));
  // 引用的对话（chatref 存盘名）行尾标注「引用的对话」并补一句先读再答（codex/chat-quote.mjs）
  const attNote = attachmentNote(listed);
  const titleHint = (typeof o.titleHint === 'string' && o.titleHint.trim()) || message || userAttachments.map((a) => (a.kind === 'voice' ? '语音消息' : a.name)).join('、');
  // 请求没指定（bridge 发起的轮：转来的消息、bridge 操作发的、CI 叫醒的）：会话管理给这个会话设过档（侧车 relayPermission）就用它，
  // 否则用设置里这个身份的默认档；都夹到身份允许的范围。界面发话一律带自己选的档，不看 relayPermission——
  // 侧车的 approvalPolicy / sandbox 每轮被界面的选择覆盖，拿它给无人在场的轮用会把用户一次「完全访问」带到之后所有转来的轮
  const eff = effectiveSettings(ctx);
  const relay = PERMS[threadMeta.relayPermission] || null;
  const policy = approvals.resolvePolicy(ctx, { approval: o.codexApproval || relay?.approvalPolicy || eff.approvalPolicy, sandbox: o.codexSandbox || relay?.sandbox || eff.sandbox });
  // 这一轮的上下文挂在 gen 上：工具中枢与审批桥按 gen 取（池键、相对路径、放不放行都看它）
  Object.assign(gen, {
    cwd, home: route.home, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox,
    ctxKey: ctx?.key || 'admin', turnOrigin: o.turnOrigin || null, vizPlatform: o.vizPlatform || null,
    // 没有发起连接的轮（会话协作转来的、自动修复叫醒的）没人盯着：审批卡 30 分钟没人答就拒掉并停下
    unattended: !res,
    planMode: o.codexMode === 'plan',
    // 会话协作内核发起的轮才有（用户自己发的轮一律没有：内核靠它判「这一轮是不是用户在聊」）
    ...(o.family && typeof o.family === 'object' ? { family: o.family } : {}),
  });
  tools.turnStarted(ctx, gen);
  // 这一轮所用号的额度推送转给前端（rate-limits 事件）：用量环实时走
  const offLimits = onLimitsChange((id) => { if (id === route.accountId) { const v = cachedLimits(id); if (v) send({ type: 'rate-limits', accountId: id, limits: v }); } });
  const artifacts = artifactCollector({ cwd, home: route.home, uploads: ctx?.uploads, threadId: resumeId || null });
  // Codex 自己续跑的轮（排队消息、目标）由认领者按线程主人接住，见 codex/adopt.mjs
  installAdopter(route.server);
  const ownerInfo = () => ({ ctx, histDir, project: codexProject, cwd, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox, accountId: route.accountId, home: route.home, seat: route.seat });
  let threadTools = null;
  let sessionNoted = false;
  const selection = () => ({ model: codexModel, effort: codexEffort, ultra: power.ultra, serviceTier: speed, accountId: route.accountId, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy });
  const sessionMeta = { ...selection(), ...chatLocation(codexProject) };
  const asking = askWait(ctx, { gen, send, enabled: () => behaviorSettings().askWait });
  const { callbacks, state, resume } = streamCallbacks({
    send, gen, cwd, artifacts, ctx, quiet: asking.holds,
    meta: sessionMeta,
    onThread: (tid) => {
      // 新线程登记归属；老会话第一次续聊补登所属号。台账里是别人的（只可能是成员沙箱里的进程乱报）：不认，这一轮也不跑
      if (!claimThread(ctx, tid, route.accountId) && route.seat) { stopGen(gen, 'Codex 返回的会话编号无效，本轮已停止。'); return; }
      rememberOwner(tid, ownerInfo());
      lane?.started(tid);
      if (!resumeId) {
        codexHist.ensureConversation(tid, histDir, {
          projectId: codexProject?.id, projectName: codexProject?.name, ...chatLocation(codexProject), titleHint,
          accountId: route.accountId, tooling: threadTools?.tooling || null,
        });
      }
      // 归属、sidecar 都落好之后再告诉调用方（协作驱动据此登记父子关系；之后别人给它发消息要能认出是它的）
      if (!sessionNoted && typeof o.onSession === 'function') { sessionNoted = true; try { o.onSession(tid); } catch {} }
    },
  });
  const meta = () => ({
    record: turnRecord(gen, state, codexModel),
    contextUsage: state.contextUsage, projectId: codexProject?.id, projectName: codexProject?.name, ...chatLocation(codexProject), titleHint, userAttachments,
  });

  let turnEndedOnce = false;
  // 接手的备用线程：开跑前占着进程，轮一开始就放掉（占位在别处的意思是「停在提问上」，会挡住插话与 shell）
  let spare = null;
  try {
    // 审批桥一轮一个：卡片挂在 gen 上，这一轮收尾时还挂着的一并收掉；它要先看到这一轮的原始通知（改文件的 diff、resolved 收卡）
    const approve = approvals.approvalHandler(ctx, { getGen: () => gen, send, signal: gen.abort.signal });
    // reply：text 是提问的答复，附件在这一轮开头已经给过，不再带
    const runOnce = async (threadId, tooling, text = attNote + message, { reply = false } = {}) => {
      threadTools = await threadSetup(ctx, { projectId: codexProject?.id, threadId, memoryDraft: o.codexMemory, cwd, server: route.server, tooling, resume: !!threadId, viaHub });
      const base = withMemories(tools.turnContext(ctx, gen, threadTools.tooling), threadTools.memory, cwd, message);
      const additionalContext = codexProject?.id === PROJECTLESS
        ? { ...base, ...power.context, 'bridge.projectless': { kind: 'application', value:
          '本次对话不属于任何项目。当前目录为对话工作目录。中间文件放在 work/，交付文件放在 outputs/，按需创建子目录。' } }
        : power.context ? { ...base, ...power.context } : base;
      // 计划模式的 settings 优先于 turn/start 顶层字段，换号重试时也要带当前模型与档位。
      const planExtra = o.codexMode === 'plan' && turnModel
        ? { collaborationMode: { mode: 'plan', settings: { model: turnModel, reasoning_effort: power.effort } } } : {};
      try {
        return await route.server.runTurn({
          message: text,
          threadId,
          model: turnModel,
          effort: power.effort,
          serviceTier: codexServiceTier,
          images: reply ? [] : (attachments || []).filter((p) => IMAGE_ATTACHMENT.test(p)),
          audios: reply ? [] : voice,
          cwd,
          sandbox: policy.sandbox,
          approvalPolicy: policy.approvalPolicy,
          thread: threadTools,
          // 协作空间的共用记忆目录在工作目录之外时并进 workspaceWrite 的可写根（空间外是空的，原样不动）
          ...(memRoots.length ? { writableRoots: memRoots } : {}),
          // 推理摘要按轮带：线程级 config 只在建 / 载线程时生效，按轮带上已开着的对话下一轮就跟着设置走
          turn: { summary: reasoningSummaryOf(), ...(additionalContext ? { additionalContext } : {}), ...planExtra },
          onServerRequest: [
            tools.toolCallHandler(ctx, () => gen),
            approve,
          ],
          signal: gen.abort.signal,
          ...memoryGuard(route.server, threadTools.memory, callbacks),
          onTurnStarted: (turnId) => { spare?.release(); callbacks.onTurnStarted(turnId); asking.started(); },
          onNotification: (method, params) => { asking.note(route.server, method, params); approve.onNotification(method, params); callbacks.onNotification(method, params); },
          onUsage: (contextUsage) => { state.contextUsage = contextUsage; callbacks.onUsage(contextUsage); },
        });
      } catch (error) {
        return { text: '', threadId: threadId || state.threadSeen || null, status: 'failed', isError: true, errorMsg: messageOf(error, 'Codex App Server 调用失败'), usage: null };
      }
    };

    // 新对话：接手打字时备好的空线程（agents/codex/spare.mjs），Codex 那一串建线程的准备已经在后台做完了
    let firstThread = resumeId;
    let firstTooling = threadMeta.tooling || null;
    // 带语音、这个型号又不收音频：不开跑，照实报出来
    const deaf = voice.length > 0 && !hearsAudio(route.key, codexModel, { viaHub, spec: hubSpec });
    // 空线程已按主机默认值预热。首轮就选择了独立记忆策略的对话要带着自己的配置新建。
    if (!resumeId && !viaHub && !deaf && !o.codexMemory && codexProject?.id !== PROJECTLESS) {
      spare = await takeSpare(ctx, { accountId: route.key, server: route.server, cwd });
      if (spare) { firstThread = spare.threadId; firstTooling = spare.tooling; }
    }
    // 进沙箱的成员：没跑成的原因按他那一层说的算（断在门上的、服主的号撞线的，不听沙箱里的程序怎么讲）
    const judge = (x) => { if (!lane) return { r: x, hit: limitHit(x) }; lane.used(state.turnUsage?.totalTokens); return lane.settle(x); };
    let { r, hit } = deaf ? { r: voiceRefused(resumeId), hit: false } : judge(await runOnce(firstThread, firstTooling).finally(() => spare?.release()));
    for (;;) {
      // 撞线：原号冷却；开着无缝换号就迁到下一个号重跑一次（只换一次，换过去还撞就照实报错）。
      // 进沙箱的成员一路换到能用的：用不了的当场记着冷却，不会来回换
      for (let n = 0; hit && !gen.abort.signal.aborted && n < (lane ? MEMBER_HOPS : 1); n++) {
        const tid = r.threadId || resumeId || state.threadSeen || null;
        asking.release();
        const sw = lane ? await switchSeat(ctx, { route, threadId: tid, model: codexModel, hit, billed: lane.counted }) : await switchAfterLimit(ctx, { route, threadId: tid, histDir, model: codexModel });
        if (sw.route) {
          const from = route.accountId;
          route = sw.route;
          if (!lane) send({ type: 'account-switch', sessionId: tid, from, to: route.accountId, reason: 'rate-limit' });
          else {
            const no = lane.take(route.seat);
            if (no) { r = { ...r, errorMsg: `${no.title}。${no.message}`, said: true }; break; }
            if (sw.told) send(switchEvent(tid, sw.told));
            await knowModels();   // 他的这个号可能还没起过进程，没有目录会退回内置的默认型号
          }
          ({ model: codexModel, turnModel, effort: codexEffort, serviceTier: codexServiceTier, speed } = clampFor(route.key));
          power = powerFor();
          Object.assign(sessionMeta, selection());
          installAdopter(route.server);
          Object.assign(gen, { accountId: route.accountId, home: route.home });
          artifacts.setHome(route.home);
          const tooling = tid ? (codexHist.readThreadMeta(tid, histDir)?.tooling || null) : null;
          // 撞线那一轮的用户消息已经在迁过去的历史里了：再发一遍原文就成了两条，这里只请它接着做
          ({ r, hit } = judge(await runOnce(tid, tooling, tid ? `（上一条消息${lane ? '' : '因为额度用尽'}没有完成，已换到另一个账号。请接着完成上面那条消息。）` : attNote + message)));
        } else {
          r = { ...r, limit: sw.limit };
          break;
        }
      }
      // 提问停下来等的：有了答复就在同一条线程上续一轮
      const reply = await asking.next(r);
      if (reply?.stopped) r = { ...r, status: 'interrupted' };
      if (!reply?.text) break;
      resume();
      const tid = r.threadId || resumeId || state.threadSeen;
      ({ r, hit } = judge(await runOnce(tid, codexHist.readThreadMeta(tid, histDir)?.tooling || null, reply.text, { reply: true })));
    }
    if (gen.stopText) r = { ...r, status: 'failed', isError: true, errorMsg: gen.stopText, said: true };

    // Plan 模式只给出计划（没有正文）是正常完成，不是「Codex 无输出」
    if (r.status === 'completed' && !String(r.text || '').trim() && state.planText) r = { ...r, text: state.planText, isError: false, errorMsg: '' };
    // 一轮正常跑完：这个号没撞线（推送里没带撞线信息时冷却也该解开）；凭据失效的号冷却半小时，选号先绕开它
    if (!lane && r.status === 'completed' && !r.isError && route.accountId !== HUB_ID) noteHealthy(route.accountId);
    if (!lane && r.errorInfo === 'unauthorized' && route.accountId !== HUB_ID) markLimited(route.accountId, { until: Date.now() + 30 * 60_000, reason: 'auth' });
    const convId = r.threadId || resumeId || state.threadSeen || null;
    if (!state.sessionSent && convId) send({ type: 'session', sessionId: convId, ...sessionMeta });
    const assistantAttachments = artifacts.collect(convId, r.text);
    if (r.contextUsage) state.contextUsage = r.contextUsage;
    finishTurn({ send, histDir, convId, message, result: r, attachments: assistantAttachments, meta: { ...meta(), assistantAttachments } });
    // 这一轮实际用的设置记进 sidecar：续聊、会话操作载线程、前端恢复选择器都看它。
    // 这一轮跑着时父会话改过模型 / 档位（collab.mjs 的 configure，记在 gen.nextConfig）：盖在上面，下一轮按改过的跑
    if (convId) codexHist.updateThreadMeta(convId, histDir, { model: codexModel, effort: codexEffort || null, ultra: power.ultra, serviceTier: speed || null, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, ...(gen.nextConfig || {}) });
    turnEndedOnce = true;
    tools.turnEnded(ctx, gen, { text: r.text || '', status: r.status });
  } catch (err) {
    finishCrashed({ send, histDir, convId: resumeId || state.threadSeen, message, partial: state.acc, meta: meta(), error: err });
    // 崩溃的轮也要收工：会话协作补送攒着的汇报、父会话等子会话收工都靠它（只调一次）
    if (!turnEndedOnce) { turnEndedOnce = true; try { tools.turnEnded(ctx, gen, { text: '', status: 'failed' }); } catch {} }
  } finally {
    offLimits();
    // 最近使用记在收尾：长轮刚跑完别被空闲回收
    touch(route.key);
    lane?.close();
    run.close();
  }
}
