// POST /api/chat agent:'codex' 的一轮：编排。
//   选号（pool；进沙箱的成员见 member/place.mjs、lane.mjs）→ 占 gen、开 SSE（codex/gen.mjs）→ 线程参数：工具与指令（tools）→ 服务端请求处理器：审批与工具调用
//   （approvals、tools）→ 跑一轮（runtime/turn.mjs）→ 收尾落 sidecar 与终态事件（codex/finish.mjs）。
// Codex 自己在 CODEX_HOME 里存真正的线程，续聊交回 thread id 由 thread/resume 接上；sidecar 只给会话列表、
// 历史渲染与「只续自己的线程」的校验用。

import { switchesOf, turnRecord } from '../journal/record.mjs';
import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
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
import { codexGenKey, openCodexGen, runLimits, stopGen } from './codex/gen.mjs';
import { artifactCollector, kindOf } from './codex/artifacts.mjs';
import { streamCallbacks } from './codex/stream.mjs';
import { askWait } from './codex/ask-wait.mjs';
import { finishTurn, finishCrashed, recordFailed, recordQueued } from './codex/finish.mjs';
import { enter, moveTo, nextFor, pinnedLimit, relocation, stuck, surelyOut, switchAfterLimit, switchCause, takeQueued, withStuck } from './codex/switch.mjs';
import { continueText } from './codex/continue-text.mjs';
import { placeTurn, reachWhy, refuseSeat, routeOf, settleHub, takeMove, turnSeat } from '../member/place.mjs';
import { seatOf } from '../member/seats.mjs';
import { openLane, switchEvent, switchSeat } from '../member/lane.mjs';
import { withMemories, memoryGuard } from '../settings/host-memory.mjs';
import { threadSetup } from './codex/thread-setup.mjs';
import { chatLocation, PROJECTLESS } from '../projectless.mjs';
import { codexMemoryRoots } from '../collab-memory.mjs';
import { takeSpare } from './codex/spare.mjs';
import { CODEX_MODEL_DEFAULT, CODEX_EFFORT_DEFAULT, codexEffortAllowed } from '@bridge/core/config/capabilities.mjs';
import { ultraTurn } from '../models/ultra.mjs';
import { dispatchContext } from '../dispatch.mjs';
import { codexEfforts } from '../hub/catalog.mjs';
import { clampTurn, modelsFor, cachedModels } from '../models/catalog.mjs';
import { noteHealthy, onLimitsChange, cachedLimits } from '../pool/limits.mjs';
import { touch } from '../pool/hosts.mjs';
import { migrating, migrationSettled } from '../pool/migrate.mjs';
import { installAdopter, rememberOwner, showQueued } from './codex/adopt.mjs';
import { behaviorSettings, effectiveSettings, reasoningSummaryOf } from '../settings.mjs';
import { poolSettings } from '../pool/accounts.mjs';
import { HUB_ID, wrongSide, hubNamed, modelGone, hubRoute, resolveHubModel, hubTurnModel, hubEffort } from '../hub/provider.mjs';
import { normSpeed } from '../models/speed.mjs';
import { ownsThread, threadAccount, claimThread } from '../ownership.mjs';
import { noteDraftContext } from '../draft-context.mjs';

import { voicePaths, hearsAudio, voiceRefused } from './codex/voice.mjs';
import { quoteFieldsOf, attachmentNote } from './codex/chat-quote.mjs';

export { codexGenKey } from './codex/gen.mjs';
export { pathsFromText, pathsFromTool } from './codex/artifacts.mjs';

// 图片走 App Server 原生的 localImage，语音走 localAudio（codex/voice.mjs）；其余文件以已过守卫的绝对路径写进提示，由 Codex 用自己的工具去看。
import { IMAGE_ATTACHMENT } from './codex/followup.mjs';
const MAX_HOPS = 8;   // 一轮里最多换几次号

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
 *                      codexAccount?, codexApproval?, codexSandbox?, codexMode?, continues?,
 *                      family?, onSession?, onGen?, titleHint?, billed? }
 *   continues：接着跑没跑成的那一轮（它的编号）：不重发用户的话，message 不用；结果并进那一轮
 *   billed：调用方已经按服主给成员的额度过了闸、记了一轮（没给 = 没过；进沙箱的成员由 member/lane.mjs 补）；
 *   family：会话协作内核发起的轮（开会话 / 唤醒）原样挂到 gen.family 上（{ origin, calls }，见 src/collab/drivers.mjs）；
 *   onSession(id)：拿到线程 id 就调一次（协作驱动开新会话时据此尽早登记父子关系）；onGen(gen)：占到 gen 槽时调（没占到不调）；
 *   titleHint：新会话的标题（不给按消息正文）。
 */
export async function runCodexChat(req, res, o) {
  const { sessionId, codexProject, attachments, attachmentMeta, ctx } = o, message = o.continues ? '' : o.message;
  const histDir = (ctx && ctx.codexHist) || undefined; // undefined -> 管理员的默认目录
  // 只续调用者自己的线程（sidecar 里有这个 id）；陌生 / 已删 / 别人的 id 一律另开新线程，不泄露访问
  // 归属以号池目录里的台账为准（ownership.mjs）：sidecar 在成员自己的工作空间里，他写得到
  const resumeId = (sessionId && ownsThread(ctx, sessionId)) ? sessionId : undefined;
  const refuse = (code, body, e) => {
    // 无头的一轮（会话协作转来的）抛给调用方
    if (!res) throw e || Object.assign(new Error(body.error), { status: code, code: body.code });
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const before = o.continues && resumeId ? codexHist.lastTurn(resumeId, histDir) : null;
  if (o.continues && (!resumeId || (before?.turnId === o.continues && before.status === 'done'))) return refuse(409, { error: resumeId ? '此消息已完成，无需继续' : '会话不存在', code: 'nothing-to-continue' });
  const door = resumeId ? enter(resumeId) : null;   // 到占住 gen 之前按的停止记在这里
  // 正在换号的（别的设备点的、父会话调的）：等它迁完再看在哪个号上，否则这一轮写在旧号上，记录分成两份
  if (resumeId) await migrationSettled(resumeId);
  const threadMeta = (resumeId && codexHist.readThreadMeta(resumeId, histDir)) || {};
  // 已有会话钉在它的号上；台账里没记号的是翻修前的老会话，都在本机账号（不能按新会话选号——会被送到没有这个线程的号上）
  let threadAcct = resumeId ? (threadAccount(resumeId) || pool.LOCAL_ID) : null;
  // 没指定模型 / 强度的（无头转来的轮、前端没选）：续聊沿用这个会话上一轮实际用的
  const wantModel = o.codexModel || threadMeta.model || CODEX_MODEL_DEFAULT;
  const wantEffort = o.codexEffort || threadMeta.effort || CODEX_EFFORT_DEFAULT;
  // 速度档：前端发生效的档（'standard' / 'fast' / 'ultrafast'；老前端发 'default' / 'priority'），sidecar 里老会话记的是 'priority'。
  // 一律规整成 null / 'fast' / 'ultrafast'（models/speed.mjs），下面按号池 / 模型中心各自落地
  const wantTier = normSpeed(o.codexServiceTier !== undefined ? o.codexServiceTier : (threadMeta.serviceTier || null));
  // 会话所在的号此刻用不了，或者用户之后亲手切过当前账号：先迁过去再跑（迁不动就由 serverForTurn 或这一轮照实报原因）
  let left = o.left || null;   // o.left：下面整个重来时，前一遍已经迁过的那一次
  const member = boxed(ctx);   // 进沙箱的成员：用谁的账号按他的选择，会话不在那个号上就先迁过去
  // 会话在 ChatGPT 账号上，点名的却是模型中心的模型：往下会被夹成账号的默认模型。先拦下，换号、搬记录都别做
  const misplaced = resumeId && threadAcct !== HUB_ID && hubNamed(o.codexModel);
  // 这个会话已经有一轮在跑（可能刚占上 gen、Codex 那边还没起轮，迁移自己看不出来）：不动它，下面会照实拒掉
  const live = resumeId ? findGenBySession(codexGenKey(ctx?.key || 'admin'), resumeId) : null;
  const go = resumeId && !member && !misplaced && !(live && !live.done) ? relocation(ctx, { threadId: resumeId, fromId: threadAcct, model: wantModel, desktop: threadMeta.desktop }) : null;
  if (go && await moveTo(ctx, { threadId: resumeId, fromId: threadAcct, toId: go.to })) { left = { from: threadAcct, reason: go.reason }; threadAcct = go.to; }
  // 走模型中心：老会话记着 hub，或新会话选的是「<服务>/<模型>」
  const viaHub = resumeId ? threadAcct === HUB_ID : !!resolveHubModel(wantModel, ctx);
  let route, placed = null;
  try {
    if (!viaHub && hubNamed(o.codexModel) && !resolveHubModel(o.codexModel, ctx)) throw modelGone(o.codexModel);
    if (misplaced) throw wrongSide(threadAcct, '当前对话使用 ChatGPT 账号，无法使用模型中心的模型。请在模型列表中重新选择模型。');
    if (member && viaHub && resumeId) await settleHub(ctx, resumeId);
    if (member && !viaHub) placed = await placeTurn(ctx, { threadId: resumeId || null, fromId: threadAcct, model: wantModel, billed: o.billed === true });
    route = viaHub
      ? hubRoute(ctx, { model: o.codexModel || threadMeta.model || null })
      : placed ? placed.route : await pool.serverForTurn(ctx, { accountId: resumeId ? threadAcct : (o.codexAccount || null), sessionId: resumeId || null, model: wantModel });
    if (door?.stopped) throw Object.assign(new Error('任务已停止'), { status: 409, code: 'stopped' });
  } catch (e) {
    door?.leave();
    // 选号失败（成员没有共享号、号已删 / 停用、进程起不来）：还没开 SSE，直接回 JSON 让前端给出原因
    return refuse(e?.status || 503, { error: String(e?.message || e), code: e?.code || null, ...(e?.code === 'model-side' ? { accountId: e.accountId } : {}), ...(resumeId && !member ? pinnedLimit(threadAcct, e) : {}) }, e);
  }

  // 上面选号的工夫里别人开始迁它了（两边等的是同一次迁移，会一起醒）：什么都还没发出去，重来一遍。到占住 gen 为止不能再有 await
  if (resumeId && migrating(resumeId)) { door.leave(); return runCodexChat(req, res, { ...o, left }); }

  // 先占 gen：设备马上看得到这一轮开跑了，无头转来的轮也不会等拉目录那几秒才登记
  const run = openCodexGen(req, res, ctx, {
    sessionId: resumeId || null, projectId: codexProject?.id || null, userText: message,
    accountId: route.accountId, limits: runLimits(ctx, poolSettings()),
  });
  door?.leave();
  if (!run) return;
  const { gen, send } = run;
  gen.continues = o.continues || '';
  if (typeof o.onGen === 'function') { try { o.onGen(gen); } catch {} }
  if (left) send({ type: 'account-switch', sessionId: resumeId, from: left.from, to: route.accountId, reason: left.reason });
  const lane = member ? openLane(ctx, gen, { billed: o.billed === true }) : null, first = turnSeat(ctx, route.seat, route.model);
  const over = lane?.take(first);
  if (over) { send({ type: 'error', kind: 'quota', title: over.title, message: over.message, sessionId: resumeId || null }); lane.close(); run.close(); return; }
  const told = resumeId ? member && takeMove(resumeId) : placed?.from || placed?.crossed ? placed : null;
  if (told) send(switchEvent(resumeId || null, told));
  // 接着跑之前会话已经在别处换好了号（提醒卡上点的「切换账号继续」、别的设备点的）：在这一轮里说明
  else if (!left && before?.accountId && before.accountId !== route.accountId) send({ type: 'account-switch', sessionId: resumeId, from: before.accountId, to: route.accountId, reason: { limit: 'rate-limit', auth: 'auth' }[before.why] || 'picked' });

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
  let sessionNoted = false, drafted = false;
  let dispatchTold = threadMeta.dispatch === true;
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
          promptPreset: threadTools?.preset?.record, promptBody: threadTools?.preset?.body,
        });
      }
      // 归属、sidecar 都落好之后再告诉调用方（协作驱动据此登记父子关系；之后别人给它发消息要能认出是它的）
      if (!sessionNoted && typeof o.onSession === 'function') { sessionNoted = true; try { o.onSession(tid); } catch {} }
    },
  });
  const meta = () => ({
    record: turnRecord(gen, state, codexModel),
    contextUsage: state.contextUsage, projectId: codexProject?.id, projectName: codexProject?.name, ...chatLocation(codexProject), titleHint, userAttachments, continues: gen.continues,
  });

  let turnEndedOnce = false;
  let late = null;   // 跟着撞掉、又没换成号的排队消息 { list, threadId }：这一轮落了侧车之后再落，先后才对
  let asked = null;   // 最近一次交给 Codex 的话 { text, reply, begun }；begun = 它收下了（起过轮），没收下的重跑时要原样再给一遍
  // 接手的备用线程：开跑前占着进程，轮一开始就放掉（占位在别处的意思是「停在提问上」，会挡住插话与 shell）
  let spare = null;
  try {
    // 审批桥一轮一个：卡片挂在 gen 上，这一轮收尾时还挂着的一并收掉；它要先看到这一轮的原始通知（改文件的 diff、resolved 收卡）
    const approve = approvals.approvalHandler(ctx, { getGen: () => gen, send, signal: gen.abort.signal });
    // reply：text 是提问的答复，附件在这一轮开头已经给过，不再带
    const attempt = async (threadId, tooling, ask) => {
      const { text, reply } = ask;
      threadTools = await threadSetup(ctx, { projectId: codexProject?.id, threadId, memoryDraft: o.codexMemory, cwd, server: route.server, tooling, resume: !!threadId, viaHub, model: turnModel, promptPreset: o.codexPromptPreset, fresh: !resumeId });
      gen.promptOff = new Set(threadTools.preset?.off || []);   // 预设关掉的说明，逐轮附带的那部分也不给
      const base = withMemories(tools.turnContext(ctx, gen, threadTools.tooling), threadTools.memory, cwd, message);
      const dispatch = dispatchContext(ctx, { account: route.key, hub: viaHub, model: codexModel, told: dispatchTold, external: tools.hasExtAgents(threadTools.tooling), muted: gen.promptOff.has('dispatch') });
      const extra = { ...power.context, ...dispatch.context };
      const additionalContext = codexProject?.id === PROJECTLESS
        ? { ...base, ...extra, 'bridge.projectless': { kind: 'application', value:
          '本次对话不属于任何项目。当前目录为对话工作目录。中间文件放在 work/，交付文件放在 outputs/，按需创建子目录。' } }
        : Object.keys(extra).length ? { ...base, ...extra } : base;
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
          onTurnStarted: (turnId) => { ask.begun = true; dispatchTold = dispatch.on; spare?.release(); callbacks.onTurnStarted(turnId); asking.started(); },
          onNotification: (method, params) => { asking.note(route.server, method, params); approve.onNotification(method, params); callbacks.onNotification(method, params); },
          onUsage: (contextUsage) => {
            // 新对话第一次模型调用的输入量 = 系统提示词、工具、记忆 + 用户这句话：给下一条新对话当预计占用
            if (!resumeId && !drafted) { drafted = true; if (!o.family && !(attachments || []).length) try { noteDraftContext(ctx, { cwd: codexProject?.id === PROJECTLESS ? null : cwd, model: turnModel, promptPreset: o.codexPromptPreset, message, usage: contextUsage }); } catch {} }
            state.contextUsage = contextUsage; callbacks.onUsage(contextUsage);
          },
        });
      } catch (error) {
        return { text: '', threadId: threadId || state.threadSeen || null, status: 'failed', isError: true, errorMsg: messageOf(error, 'Codex App Server 调用失败'), usage: null };
      }
    };
    // 从拿到进程到真正起轮有好几步，这中间它可能被作废（重新登录、换 Key、停用又启用）：号多半还能用，按它此刻的情形重取一个再来一次
    const refetch = async () => {
      let next;
      if (viaHub) next = hubRoute(ctx, { model: route.model });
      else if (member) { const seat = seatOf(ctx, route.accountId), why = reachWhy(ctx, seat); if (why) throw refuseSeat(why); next = routeOf(seat, route.picked); }
      else next = await pool.serverForTurn(ctx, { accountId: route.accountId, sessionId: resumeId || null });
      route = { ...route, server: next.server };
      installAdopter(route.server);
    };
    const runOnce = async (threadId, tooling, text = attNote + message, { reply = false } = {}) => {
      const ask = asked = { text, reply, begun: false };
      const again = () => !ask.begun && route.server.retired && !gen.abort.signal.aborted;
      let r;
      try { r = await attempt(threadId, tooling, ask); if (!r.isError || !again()) return r; }
      catch (e) { if (!again()) throw e; r = { text: '', threadId: threadId || null, status: 'failed', isError: true, usage: null }; }
      try { await refetch(); }
      catch (e) { return { ...r, errorMsg: messageOf(e), said: true, ...(member ? {} : pinnedLimit(route.accountId, e)) }; }
      // 备用空线程只在作废的那个进程里有：另开新的
      if (spare && threadId === spare.threadId) { spare.release(); return attempt(undefined, null, ask); }
      return attempt(threadId, tooling, ask);
    };

    // 新对话：接手打字时备好的空线程（agents/codex/spare.mjs），Codex 那一串建线程的准备已经在后台做完了
    let firstThread = resumeId;
    let firstTooling = threadMeta.tooling || null;
    // 带语音、这个型号又不收音频：不开跑，照实报出来
    const deaf = voice.length > 0 && !hearsAudio(route.key, codexModel, { viaHub, spec: hubSpec });
    // 空线程已按主机默认值预热。首轮就选择了独立记忆策略的对话要带着自己的配置新建。
    if (!resumeId && !viaHub && !deaf && !o.codexMemory && codexProject?.id !== PROJECTLESS) {
      spare = await takeSpare(ctx, { accountId: route.key, server: route.server, cwd, model: turnModel, promptPreset: o.codexPromptPreset });
      if (spare) { firstThread = spare.threadId; firstTooling = spare.tooling; }
    }
    // 进沙箱的成员：没跑成的原因按他那一层说的算（断在门上的、服主的号撞线的，不听沙箱里的程序怎么讲）
    const judge = (x) => { if (!lane) return { r: x, hit: switchCause(x) }; lane.used(state.turnUsage?.totalTokens); return lane.settle(x); };
    const opening = gen.continues ? continueText({ why: before?.why, moved: !!before?.accountId && before.accountId !== route.accountId }) : undefined;
    let { r, hit } = deaf ? { r: voiceRefused(resumeId), hit: false } : judge(await runOnce(firstThread, firstTooling, opening).finally(() => spare?.release()));
    for (;;) {
      // 撞线、登录失效：原号冷却；开着无缝换号就迁到下一个号接着跑，一路换到能用的：用不了的当场记着冷却，不会来回换
      for (let n = 0; hit && !gen.abort.signal.aborted && n < MAX_HOPS && (lane || !n || surelyOut(r)); n++) {
        const tid = r.threadId || resumeId || state.threadSeen || null;
        asking.release();
        let queued = [];
        if (!lane && tid) {
          stuck(ctx, route.accountId, hit);   // 先记冷却，再看还有没有号可换
          if (nextFor(ctx, { accountId: route.accountId, threadId: tid, model: codexModel })) {
            const q = await takeQueued(route.server, tid, gen);
            queued = q.list;
            showQueued(queued, { send, threadId: tid });
            if (!q.go) {
              late = { list: queued, threadId: tid };
              if (gen.abort.signal.aborted) r = { ...r, status: 'interrupted' };   // 等的时候用户停了：不换号，按停下收尾
              break;
            }
          }
        }
        const sw = lane ? await switchSeat(ctx, { route, threadId: tid, model: codexModel, hit, billed: lane.counted }) : await switchAfterLimit(ctx, { route, threadId: tid, model: codexModel, cause: hit });
        if (sw.route) {
          const from = route.accountId, why = hit;
          // 跟着撞掉的几条在 Codex 历史里排在这一轮后面：先把这一轮和它们按先后落侧车，接着跑的结果并进最后一条
          if (queued.length) {
            recordFailed({ histDir, convId: tid, message, result: { ...r, limit: sw.limit }, meta: meta() });
            recordQueued(queued, { threadId: tid, histDir, result: { ...r, limit: sw.limit } });
            state.saved = { diff: state.lastDiff || '', switches: switchesOf(gen).length };
            state.acc = '';
            gen.continues = queued.at(-1).turnId;
          }
          route = sw.route;
          if (!lane) send({ type: 'account-switch', sessionId: tid, from, to: route.accountId, reason: why === 'auth' ? 'auth' : 'rate-limit' });
          else {
            const no = lane.take(route.seat);
            if (no) { r = { ...r, errorMsg: `${no.title}。${no.message}`, said: true }; break; }
            if (sw.told) send(switchEvent(tid, sw.told));
          }
          await knowModels();   // 这个号可能还没起过进程，没有目录会退回内置的默认型号
          ({ model: codexModel, turnModel, effort: codexEffort, serviceTier: codexServiceTier, speed } = clampFor(route.key));
          power = powerFor();
          Object.assign(sessionMeta, selection());
          installAdopter(route.server);
          Object.assign(gen, { accountId: route.accountId, home: route.home });
          artifacts.setHome(route.home);
          const tooling = tid ? (codexHist.readThreadMeta(tid, histDir)?.tooling || null) : null;
          // 起过轮的，用户消息已经在迁过去的历史里了：再发一遍原文就成了两条，这里只请它接着做。对外还是同一轮
          const last = asked, on = tid && last.begun;
          if (on) resume();
          ({ r, hit } = judge(await (on ? runOnce(tid, tooling, continueText({ why: lane ? '' : why, moved: true })) : runOnce(tid, tooling, last.text, { reply: last.reply }))));
        } else {
          r = withStuck(r, sw);
          late = { list: queued, threadId: tid };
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
    // 换过一次号、在新号上还是没跑成的：新号照样进冷却，界面照样能换下一个
    if (!lane && hit && !('limit' in r) && !gen.stopText) r = withStuck(r, stuck(ctx, route.accountId, hit));
    if (gen.stopText) r = { ...r, status: 'failed', isError: true, errorMsg: gen.stopText, said: true };

    // Plan 模式只给出计划（没有正文）是正常完成，不是「Codex 无输出」
    if (r.status === 'completed' && !String(r.text || '').trim() && state.planText) r = { ...r, text: state.planText, isError: false, errorMsg: '' };
    // 一轮正常跑完：这个号没撞线（推送里没带撞线信息时冷却也该解开）
    if (!lane && r.status === 'completed' && !r.isError && route.accountId !== HUB_ID) noteHealthy(route.accountId);
    const convId = r.threadId || resumeId || state.threadSeen || null;
    if (!state.sessionSent && convId) send({ type: 'session', sessionId: convId, ...sessionMeta });
    const assistantAttachments = artifacts.collect(convId, r.text);
    if (r.contextUsage) state.contextUsage = r.contextUsage;
    finishTurn({ send, histDir, convId, message: state.saved ? '' : message, result: r, attachments: assistantAttachments, meta: { ...meta(), assistantAttachments } });
    if (late) recordQueued(late.list, { threadId: late.threadId, histDir, result: r });
    // 这一轮实际用的设置记进 sidecar：续聊、会话操作载线程、前端恢复选择器都看它。
    // 这一轮跑着时父会话改过模型 / 档位（collab.mjs 的 configure，记在 gen.nextConfig）：盖在上面，下一轮按改过的跑
    if (convId) codexHist.updateThreadMeta(convId, histDir, { model: codexModel, effort: codexEffort || null, ultra: power.ultra, dispatch: dispatchTold || threadMeta.dispatch != null ? dispatchTold : null, serviceTier: speed || null, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, ...(gen.nextConfig || {}) });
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
