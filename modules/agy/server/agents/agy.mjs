// Antigravity 聊天入参校验与主分支：驱动常驻 ACP 进程并将事件流桥接到共享 gen / SSE 重放缓冲。

import path from 'node:path';
import { writeSseHeaders, startMultiHeartbeat } from '@bridge/core/runtime/sse.mjs';
import {
  findGenBySession, setCurrentGen, genEmit, genSubscribe, genFinish, retireGen,
} from '@bridge/core/runtime/gen.mjs';
import { questionTimeoutMs } from '@bridge/core/runtime/questions.mjs';
import { userOnlyOn } from '@bridge/core/runtime/user-only.mjs';
import { devicesEnabled, ownDevices } from '@bridge/core/runtime/devices.mjs';
import { agentDeviceLink, setAgentDeviceLink } from '@bridge/core/runtime/agent-device-links.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { acpFor } from '../acp/index.mjs';
import { extractConfigSummary } from '../events.mjs';
import { collectDeliverableAttachments, extractDeliverablePaths } from '../deliverables.mjs';
import {
  getSessionMeta, noteSessionMeta, rememberSessionConfig,
} from '../sessions.mjs';
import { loadAgySettings } from '../settings.mjs';
import { noteDraftContext } from '../draft-context.mjs';
import { listProjects } from '../projects.mjs';
import { buildAgySessionTooling } from '../mcp/config.mjs';
import { presetEligible, resolveAgyPrompt } from '../prompt/turn.mjs';
import {
  agyGenKey, publishAgyRun, publishAgySessions, noticeAgyPending, noticeAgyEnd,
} from '../presence.mjs';
import { enqueue, listQueue, takeNext, drainQueue, queueView } from '../queue.mjs';
import { agyUpstreamEvents, noteSessionLabel } from '../pool/index.mjs';
import { vizPlatform } from '@bridge/core/mcp/visualize.mjs';
import { steerAgyTurn } from '../steer.mjs';
import { makeBackgroundWaiter, sessionBrainDir } from '../background.mjs';
import { readDbActivity, hasProtectedSubagents } from '../subagents.mjs';
import {
  armSubagentMonitor,
  finishPassiveGenForSession,
  markSessionTranscriptSynced,
  noteSessionOwner,
  noteMainTurnStarted,
} from '../subagent-monitor.mjs';
import { runAgyUserTurnHooks, runAgyTurnEndHooks, runAgyTurnStartHooks } from '../turn-hooks.mjs';
import { collabPolicy } from '@bridge/core/collab/spaces.mjs';   // 「先问我」：协作空间外恒为 true（老口径：派活 / 发消息弹卡）
import { agyTurnEvents } from '../turn-events.mjs';
import {
  isAgyTenant, guardLivenessOn, tripTenantGuard, refusalOf, seatFor, seatClient, seatsHolding, claimSession,
} from '../tenants.mjs';
import { openLane, settleSeat } from '../member/lane.mjs';
import { canUse } from '../member/pick.mjs';
import { settleData } from '../member/records.mjs';
import { runningLane } from '../member/running.mjs';
import { makeGuardWatch, GUARD_BROKEN_MESSAGE } from '../guard/liveness.mjs';
import { agySearchPolicy } from '@bridge/core/runtime/model-hub/search/index.mjs';
import { extractUserImageAtts } from '../user-media.mjs';
import { recordStep } from '@bridge/core/collab/step.mjs';   // 协作在跑表的「最近一步」（O(1)，推送由协作内核限频）
import { agyStepMeta } from '../collab-step.mjs';            // 最近一步的结构化活动 { act, obj }（前端落地方案 S2）
import { buildPromptBlocks, buildPromptPlan } from './agy/prompt-blocks.mjs';
import { uploadDirsForAttachments } from './agy/attachment-dirs.mjs';
import { makeAgyPermissionPolicy } from '../plugin-permission.mjs';
import { noteAttended, originPatch } from '../plugin-origin.mjs';
import { stripPluginNote, withPluginNote } from '../plugin-note.mjs';
import { leaveBackground } from '../background-session.mjs';
import { userSpoke } from '@bridge/core/runtime/background-session.mjs';
import { agyMemoryTurnStart, noteAgyToolWrite } from '../collab-memory.mjs';
import { resolveContinueTarget, resolveNewTarget, collectExtraDirs, wantsStandalone, turnWorkDir } from './agy/work-dir.mjs';
import { takeSpareStandaloneDir, awaitPendingSpare } from '../spare.mjs';
import { phoneSayTap } from '@bridge/core/runtime/phone-say.mjs';

export { extractDeliverablePaths, agyGenKey, buildPromptBlocks };

const replyJson = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};

// 统一搜索强接管（hook 模式）靠守卫拒掉原生 search_web 生效；成员的 search_web 执行了守卫却没被问到时这条强接管就落空了，
// 探活又不再为它熔断，只能告警让管理员知道。每个成员只报一次，免得刷屏。
const searchBypassWarned = new Set();
function warnSearchHookBypassed(ctx, name) {
  if (name !== 'search_web' || searchBypassWarned.has(ctx?.key)) return;
  const sp = agySearchPolicy({ isCustom: true, callerKind: ctx?.kind });
  if (!sp.active || sp.mode !== 'hook') return;
  searchBypassWarned.add(ctx?.key);
  console.warn(`[agy-guard] 成员 ${ctx?.user || ctx?.key} 的 search_web 执行时守卫未被询问：统一搜索强接管（hook 模式）对他的原生搜索无效`);
}

// 界面附件（用户气泡里那几张图 / 文件卡）：只留显示要用的字段，截长防滥用
function cleanUserAtts(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const a of raw.slice(0, 20)) {
    if (!a || typeof a !== 'object' || typeof a.path !== 'string' || !a.path) continue;
    out.push({
      path: a.path.slice(0, 1000),
      name: String(a.name || '').slice(0, 200),
      ...(a.kind ? { kind: String(a.kind).slice(0, 20) } : {}),
      ...(a.quoteId ? { quoteId: String(a.quoteId).slice(0, 80) } : {}),
      // 被引会话是哪一家的（别家的会话也能拖进来引用；点对话卡按它去那一家打开）
      ...(a.quoteAgent && /^(claude|codex|agy|dimensio)$/.test(String(a.quoteAgent)) ? { quoteAgent: String(a.quoteAgent) } : {}),
      ...(Number.isFinite(Number(a.count)) ? { count: Number(a.count) } : {}),
      ...(a.isImage ? { isImage: true } : {}),
      ...(a.isDir ? { isDir: true } : {}),
      ...(Number.isFinite(Number(a.size)) ? { size: Number(a.size) } : {}),
    });
  }
  return out;
}

export async function handleAgyChat(req, res, { parsed, message, sessionId, ctx, attachments, client = null }) {
  const settings = loadAgySettings(ctx.agyDir);
  const savedMeta = sessionId ? getSessionMeta(ctx.agyDir, sessionId) : null;

  // 工作目录与附加目录的口径与预挂载、预建新会话共用（agents/agy/work-dir.mjs）
  // 新建页打字时预建的会话还没建好：等它（它做的正是这一句要做的事），免得另起一个
  if (!sessionId) await awaitPendingSpare(ctx, parsed);
  else await settleData(ctx);
  const target = sessionId
    ? await resolveContinueTarget(ctx, sessionId, { parsed, settings, savedMeta })
    // 「新建对话」：预建新会话时已经铸好的那只目录先拿来用（spare.mjs），这样第一句才能接上预建的会话
    : resolveNewTarget(ctx, { parsed, settings, standaloneDir: wantsStandalone(parsed) ? takeSpareStandaloneDir(ctx) : '' });
  if (target.error) return replyJson(res, target.status, { error: target.error });
  const projectId = target.projectId;
  const workDir = target.workDir;

  const extra = collectExtraDirs(ctx, { parsed, settings, savedMeta, isNew: !sessionId });
  if (extra.error) return replyJson(res, extra.status, { error: extra.error });
  const extraDirs = extra.dirs;

  // 成员重新生成带历史图片的消息时，放行本会话 .user_uploaded 目录内的原图
  let userUploadDir = '';
  if (sessionId) {
    try {
      const bdir = sessionBrainDir(acpFor(ctx, sessionId)?.dataDir, sessionId);
      if (bdir) userUploadDir = path.join(bdir, '.user_uploaded');
    } catch {}
  }
  const projRoots = listProjects(ctx.agyProjects).map((p) => p?.path).filter(Boolean);
  const exactRoots = [workDir, ...extraDirs, ...projRoots];
  const files = attachments([...exactRoots, ...(userUploadDir ? [userUploadDir] : [])], exactRoots);
  if (!message && !files.length) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('empty message');
    return;
  }
  // 附件所在的上传目录一并挂成附加工作区：送不进 prompt 的附件要靠模型自己 read_file（agents/agy/attachment-dirs.mjs）
  extraDirs.push(...uploadDirsForAttachments(ctx, files, [workDir, ...extraDirs]));

  // 真人发的这一条（排队的也算）：会话协作清零连续自动续、拉取请求清零连续唤醒（turn-hooks.mjs）
  runAgyUserTurnHooks(ctx, sessionId);

  const model = typeof parsed.agyModel === 'string' && parsed.agyModel.trim()
    ? parsed.agyModel.trim().slice(0, 120)
    : undefined;
  const thoughtLevel = typeof parsed.agyThoughtLevel === 'string' && parsed.agyThoughtLevel.trim()
    ? parsed.agyThoughtLevel.trim().slice(0, 40)
    : (typeof parsed.agyEffort === 'string' && parsed.agyEffort.trim() ? parsed.agyEffort.trim().slice(0, 40) : undefined);
  const mode = typeof parsed.agyMode === 'string' && parsed.agyMode.trim()
    ? parsed.agyMode.trim().slice(0, 40)
    : undefined;

  await settleSeat(ctx, sessionId, { model: model || savedMeta?.config?.model || settings.defaultModel, at: () => seatsHolding(ctx, sessionId) });
  return runAgyChat(req, res, {
    message,
    sessionId,
    cwd: workDir,
    projectId: projectId || null,
    model,
    thoughtLevel,
    mode,
    additionalDirectories: extraDirs,
    attachments: files,
    userAtts: cleanUserAtts(parsed.agyAtts),
    // 发送端（哪台电脑 / 手机发来的）与设备芯片里的选择：设备工具的默认目标、图表出图宽度按它
    client,
    computer: typeof parsed.agyComputer === 'string' ? parsed.agyComputer.slice(0, 40) : '',
    // queue：这个会话还在跑就排队、不在跑就直接开跑；两种都回 JSON（客户端另挂 /api/agy/attach 看直播）
    queue: parsed.queue === true,
    // steer：这个会话还在跑就中途插话（做完手头这一步就读到），不在跑就直接开跑；同样回 JSON
    steer: parsed.steer === true,
    ctx,
    // 新对话选的系统提示词预设；没选过就按文件夹指派或默认（prompt/turn.mjs）
    promptPreset: typeof parsed.promptPreset === 'string' ? parsed.promptPreset.slice(0, 60) : '',
    background: parsed.background === true && !sessionId,
    byUser: userSpoke(req, parsed),
    // 这一轮从哪种屏幕发起：内嵌图表的绘制规范按它给（手机 App / 窄屏拿手机版）
    vizPlatform: vizPlatform({ phone: parsed.client === 'apk', narrow: parsed.narrow === true }),
  });
}

export async function runAgyChat(req, res, {
  message,
  sessionId,
  cwd,
  projectId = null,
  model,
  thoughtLevel,
  mode,
  additionalDirectories = [],
  attachments = [],
  userAtts = [],
  queue = false,
  steer = false,
  client = null,
  computer = '',
  internalWake = false,
  // 这一轮没人看着（插件代跑，plugin-turn.mjs）：要批准的直接拒、提问直接取消。后台唤醒不算——用户多半还在，照常弹卡
  unattended = false,
  // 插件带给模型的说明：跟在 message 后面发，气泡、标题、通知里都不出现（plugin-note.mjs）
  promptNote = '',
  // background：新会话记成后台会话；byUser：这一条是用户本人发的，后台会话因此转为普通会话
  background: openInBackground = false,
  byUser = false,
  // 会话协作内核发起的轮（开会话 / 唤醒 / 排队的转来消息）：{ origin, calls }，原样挂到 gen.family（见 collab.mjs）
  family = null,
  // 新会话一拿到 id 就调一次（会话协作的 spawn 靠它补登父子关系）；出错吞掉
  onSession: onSessionCb = null,
  promptPreset = '',
  ctx,
  vizPlatform: turnVizPlatform = 'desktop',
}) {
  const genKey = agyGenKey(ctx?.key || 'admin');
  // 先把进程取到手：成员的进程可能起不了（没有能用的账号、同时在用的人到上限、守卫被认定没生效），这时还没回任何东西，直接答错误
  let acp, seat = null;
  try {
    const no = refusalOf(ctx);
    if (no) throw Object.assign(new Error(`${no.title}。${no.message}`), { status: 409, code: 'no-account' });
    // 进沙箱的成员：按这一轮的模型挑他自己的账号（两组模型的额度各算各的）
    const by = { model: model || (sessionId && getSessionMeta(ctx?.agyDir, sessionId)?.config?.model) || loadAgySettings(ctx?.agyDir).defaultModel || '' };
    seat = boxed(ctx) ? seatFor(ctx, sessionId, by) : null;
    if (internalWake && seat && !canUse(ctx, seat.accountId, by.model)) return;   // 自动续接不去撞一个已知用不了的账号
    acp = seat ? seatClient(ctx, seat) : acpFor(ctx, sessionId);
  } catch (err) {
    if (res) replyJson(res, err?.status || 503, { error: err?.message || 'Antigravity 暂时不可用', ...(err?.code ? { code: err.code } : {}) });
    return;
  }
  if (sessionId) {
    noteSessionOwner(ctx, acp, sessionId);
    const liveSame = findGenBySession(genKey, sessionId);
    if (liveSame && !liveSame.done) {
      // 被动后台监视 gen 不是在跑的 session/prompt 轮：用户发新消息时先干净收掉它，不阻拦正常对话
      if (liveSame.backgroundWake && !acp.hasActiveTurn(sessionId) && !runningLane(ctx, sessionId)) {
        finishPassiveGenForSession(ctx?.key || 'admin', sessionId);
      } else {
        if (steer && res) {
          const plan = buildPromptPlan(message, attachments, { caps: acp.promptCapabilities?.() ?? null });
          const done = steerAgyTurn(liveSame, { ctx, sessionId, message, attachments, userAtts, blocks: plan.blocks, fallback: plan.fallback });
          if (done.ok) {
            // 真人中途插过话（会话协作：这一轮的汇报标 driver="user"）
            liveSame.userTouched = true;
            noteAttended(ctx, sessionId);
            leaveBackground(ctx, sessionId, byUser);
            return replyJson(res, 200, { ok: true, steered: true, sessionId, steer: done.steer });
          }
          // 这一轮还在挂载会话、没到能收消息的那一步（或正在被停下）：改成排队，别把话丢了
          queue = true;
        }
        if (queue && res) {
          // 这一轮还在跑：先排着，收尾后自动作为下一轮发出去（见 queue.mjs）
          const item = enqueue(genKey, sessionId, {
            text: message, attachments, atts: userAtts, opts: { model, thoughtLevel, mode }, client, vizPlatform: turnVizPlatform,
          });
          if (!item) return replyJson(res, 429, { error: '排队的消息太多了，先等它处理几条' });
          leaveBackground(ctx, sessionId, byUser);
          const items = listQueue(genKey, sessionId);
          genEmit(liveSame, { type: 'queue', sessionId, items });
          return replyJson(res, 200, { ok: true, queued: true, sessionId, item: queueView(item), queue: items });
        }
        if (res) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: '该 Antigravity 会话已有任务正在执行，请等待完成或停止当前任务' }));
        }
        return;
      }
    }
  }

  // queue / steer 请求撞上「其实已经跑完了」：直接开跑，回 JSON，客户端自己去挂直播
  if ((queue || steer) && res) {
    replyJson(res, 200, { ok: true, queued: false, started: true, sessionId: sessionId || null });
    res = null;
  }
  if (res) writeSseHeaders(res);
  const abort = new AbortController();
  let settleGen;
  const gen = {
    agent: 'agy',
    sessionId: sessionId || null,
    cwd: cwd || '',
    projectId: projectId || null,
    vizPlatform: turnVizPlatform === 'mobile' ? 'mobile' : 'desktop',
    // 后台兜底唤醒（internalWake）不展示成用户气泡，直接作为助手的续接回复附在对话末尾
    userText: internalWake ? '' : message,
    userAtts: internalWake ? [] : userAtts,
    internalWake: Boolean(internalWake),
    backgroundWake: Boolean(internalWake),
    unattended: Boolean(unattended),
    // 会话协作：内核发起的轮原样挂它给的 family；后台兜底唤醒标成自动续（不算「用户在聊」）；用户自己发起的轮没有
    family: internalWake ? { origin: { kind: 'auto' } } : (family && typeof family === 'object' ? family : null),
    turnOrigin: client?.origin || null,
    deviceLink: '',
    events: [],
    subscribers: new Set(),
    abort,
    done: false,
    startedAt: Date.now(),
    pendingPermission: null,
    pendingPermissions: [],
    pendingQuestion: null,
    settled: new Promise((resolve) => { settleGen = resolve; }),
  };

  setCurrentGen(genKey, gen);
  leaveBackground(ctx, sessionId, byUser);
  if (res) genSubscribe(gen, res);
  // phoneSayTap：这一轮动过手机时把 agy 说的话推到那台手机上，轮末放租约（核心 runtime/phone-say.mjs）
  const send = (obj) => { genEmit(gen, obj); phoneSayTap(ctx?.key || 'admin', gen.sessionId, obj); };
  const hb = startMultiHeartbeat(gen.subscribers);

  const settings = loadAgySettings(ctx?.agyDir);
  const savedMeta = sessionId ? getSessionMeta(ctx?.agyDir, sessionId) : null;
  const workDir = turnWorkDir(ctx, { savedMeta, cwd, settings });
  const effectiveProjectId = savedMeta?.projectId || projectId || null;
  gen.cwd = workDir;
  gen.projectId = effectiveProjectId;

  const desiredConfig = {
    ...(savedMeta?.config || {}),
    ...(!sessionId && settings.defaultModel ? { model: settings.defaultModel } : {}),
    ...(!sessionId && settings.defaultThoughtLevel ? { thought_level: settings.defaultThoughtLevel } : {}),
    ...(!sessionId && settings.defaultMode ? { mode: settings.defaultMode } : {}),
    ...(model ? { model } : {}),
    ...(thoughtLevel ? { thought_level: thoughtLevel } : {}),
    ...(mode ? { mode } : {}),
  };

  // 附件怎么送要看 agy 报的 promptCapabilities，进程可能还没起：交给 runPrompt 在 initialize 之后再组装
  let turnPromptText = '';
  const planPrompt = (caps) => {
    const plan = buildPromptPlan(withPluginNote(message, promptNote), attachments, { caps });
    turnPromptText = stripPluginNote(plan.blocks.find((b) => b?.type === 'text')?.text || '');
    return plan;
  };
  const turnUserImages = !internalWake ? extractUserImageAtts(attachments, userAtts) : [];
  let savedTurnMedia = false;
  // 共用记忆：这个空间第一次有轮开工 → 建记忆目录与骨架（只挂载 / 只看历史不建；空间外什么都不做）
  agyMemoryTurnStart(ctx, workDir);
  // mountDirs：这次挂载交给 agy 的附加目录（协作空间的记忆目录在工作目录外时多一个）；会话元数据里记的仍是 additionalDirectories
  // 插件代跑的轮不带用户的提示词预设：那是给他自己的对话定的，会改掉插件要的输出（Claude 的 headless-turn 同样不带）
  const prompt = presetEligible(ctx) && !unattended
    ? await resolveAgyPrompt(ctx, { isNew: !sessionId, record: savedMeta?.promptPreset, requested: promptPreset, cwd: workDir, additionalDirectories })
    : null;
  const { mcpServers, systemPromptAppend: effectiveSystemPrompt, promptBody, toolingSig, additionalDirectories: mountDirs } = buildAgySessionTooling({
    ctx, settings, cwd: workDir, additionalDirectories, prompt,
  });
  let mountedSid = null;
  let sawMultiAgentTool = false;
  // 成员的进程：盯着守卫是不是真的在把关，没在就当场停（guard/liveness.mjs）
  let guardWatch = isAgyTenant(ctx) && !seat && guardLivenessOn() ? makeGuardWatch(ctx.key, { onUnhooked: (name) => warnSearchHookBypassed(ctx, name) }) : null;
  let guardTripped = false;
  // 这一轮收尾时替 agy 等自带生图子代理的回报，到了就续接；其余多代理交给 subagent-monitor.mjs 持续跟踪
  const background = makeBackgroundWaiter({
    dataDir: acp.dataDir,
    gen,
    send,
    onChange: () => publishAgyRun(ctx, gen),
    isAutoWaking: (sid) => readDbActivity(acp.dataDir, sid).hasRunning,
  });
  // 收尾时定下来：接着跑的那条排队消息
  let nextItem = null;
  const sidNow = () => mountedSid || sessionId || null;
  // 这一轮的结局交代排队的话怎么办：正常完成 → 取队首接着跑；人按了停止 → 整队退回输入框，
  // 除非点的是某条的「立即发送」（gen.sendQueuedId）；出错 → 整队退回。
  const settleQueue = (status) => {
    const sid = sidNow();
    if (!sid) return {};
    const wantId = gen.sendQueuedId || '';
    // 账号这会儿没了、服主收回了：接不下去，同出错一样把话退回去
    if ((status === 'completed' || (status === 'interrupted' && wantId)) && !refusalOf(ctx)) {
      nextItem = takeNext(genKey, sid, status === 'interrupted' ? wantId : '');
      return nextItem ? { next: queueView(nextItem), queue: listQueue(genKey, sid) } : {};
    }
    const back = drainQueue(genKey, sid).map(queueView);
    return back.length ? { queueReturned: back, queue: [] } : {};
  };
  // 续聊：一开跑别的设备就该看到；新会话要等 onSession 拿到 id
  if (sessionId) publishAgyRun(ctx, gen);
  // 开工钩子（会话协作：内核发起的轮告诉父会话那边「它开工了」）：有会话 id 时调一次，新会话等 onSession
  let startHooked = false;
  const turnStarted = () => {
    if (startHooked || !gen.sessionId) return;
    startHooked = true;
    // 会话协作：新主轮开工，后台封顶的起算时刻清零（subagent-monitor.mjs）
    try { noteMainTurnStarted(ctx?.key || 'admin', gen.sessionId); } catch {}
    runAgyTurnStartHooks(ctx, gen);
  };
  turnStarted();
  // 「先问我」（会话协作）：协作空间里按空间的设置，空间外恒为 true——开会话、发消息照旧弹审批卡（acp/client.mjs）
  // collabStrict：这个文件夹在协作空间里、且开着「先问我」——派活 / 发消息一定上卡，完全放行也不越过，且不给「始终允许」（整分支审查 M2）
  let collabAskFirst = true;
  let collabStrict = false;
  try {
    const pol = collabPolicy(ctx, workDir, 'agy');
    collabAskFirst = pol?.askFirst !== false;
    collabStrict = !!(pol?.on && pol?.askFirst);
  } catch {}

  // 这个会话连哪台电脑（device_* 工具的默认目标）：已经选过的不动；没选过时——新会话用设备芯片里的选择，
  // 其次是发起这条消息的那台桌面客户端（同 Claude：从哪台电脑发起就连哪台，之后从手机接着聊也还是它）。
  const myDevices = devicesEnabled() ? ownDevices(ctx) : [];
  const owns = (id) => myDevices.some((d) => d.id === id);
  const originPc = client?.fromComputer && owns(client.fromComputer) ? client.fromComputer : '';
  const picked = computer === 'none' || owns(computer) ? computer : '';
  gen.deviceLink = picked || originPc;
  const linkSession = (sid) => {
    if (!sid || !gen.deviceLink || !myDevices.length) return;
    try { if (!agentDeviceLink(ctx, 'agy', sid)) setAgentDeviceLink(ctx, 'agy', sid, gen.deviceLink); } catch {}
  };
  linkSession(sessionId);
  if (sessionId && !seat) noteSessionLabel(sessionId, savedMeta?.customTitle || savedMeta?.title || message);

  const onAccountSwitch = (ev) => {
    if (!ev) return;
    const curSid = sidNow();
    if (ev.sid && curSid && ev.sid !== curSid) return;
    send({
      type: 'account_switch',
      from: ev.from || '',
      to: ev.to || '',
      fromLabel: ev.fromLabel || '',
      toLabel: ev.toLabel || '',
      reason: ev.reason || '',
      group: ev.group || '',
      model: ev.model || '',
      sid: ev.sid || curSid || '',
      at: ev.at || Date.now(),
    });
  };
  // 用自己账号的成员不经号池：换账号由他那一层说（member/lane.mjs）
  if (!seat) agyUpstreamEvents.on('switch', onAccountSwitch);
  const lane = openLane(ctx, gen, {
    client: acp, seat, model: desiredConfig.model || '', clientOf: (s) => seatClient(ctx, s), claim: (c, sid) => claimSession(ctx, c, sid), send,
    onMove: (client) => { acp = client; if (sidNow()) noteSessionOwner(ctx, client, sidNow()); },
  });

  // 插件订阅的 turn.start / turn.end（turn-events.mjs）
  const byPlugin = unattended ? (gen.family?.origin?.plugin || savedMeta?.origin?.plugin || '') : '';
  gen.plugin = byPlugin;
  const turnEv = agyTurnEvents(ctx, gen, { plugin: byPlugin, model: desiredConfig.model || '', message: internalWake ? '' : message, isNew: !sessionId, wake: !!internalWake });
  turnEv.start();

  let drafted = !!sessionId || !!internalWake || !!family;
  let endHooked = false;   // 轮末钩子（runAgyTurnEndHooks）只调一次：正常收尾调过，出错分支就不再调
  try {
    const runOn = (client, over) => client.runPrompt({
      sessionId,
      cwd: workDir,
      promptBlocks: planPrompt,
      mcpServers,
      systemPromptAppend: effectiveSystemPrompt,
      additionalDirectories: mountDirs || additionalDirectories,
      promptBody,
      desiredConfig,
      toolingSig,
      signal: abort.signal,
      // 审批一直等到有人点（同 Claude 的逐次审批；人不在时靠通知叫回来）；表单提问按「提问无人回答时」那项设置
      permissionTimeoutMs: 0,
      // 插件的审批策略（agents 含 'agy'）：先问它再走自动放行 / 审批卡；后台唤醒的轮没人在，策略要用户批的按拒绝
      permissionPolicy: makeAgyPermissionPolicy(ctx, gen, { cwd: workDir, unattended: !!internalWake || !!unattended, plugin: byPlugin }),
      unattended: !!unattended,
      plugin: byPlugin,
      collabAskFirst,
      collabStrict,
      userOnlyCards: () => userOnlyOn(ctx),
      questionTimeoutMs: questionTimeoutMs(ctx),
      onIdle: background.onIdle,
      onSession: (snapshot) => {
        const sid = snapshot.sessionId;
        mountedSid = sid;
        gen.sessionId = sid;
        noteSessionOwner(ctx, acp, sid);
        lane?.started(sid);
        if (acp.dataDir && hasProtectedSubagents(acp.dataDir, sid)) {
          armSubagentMonitor(ctx, acp, sid);
        }
        linkSession(sid);
        if (!seat) noteSessionLabel(sid, snapshot.title || savedMeta?.customTitle || savedMeta?.title || message);
        const summary = extractConfigSummary(snapshot.configOptions, snapshot.modes, snapshot.models);
        // 仅在 ACP 实际完成 session/new 或 session/resume 后才写入本地会话侧车表
        rememberSessionConfig(ctx?.agyDir, sid, {
          ...(summary.model ? { model: summary.model } : {}),
          ...(summary.thoughtLevel ? { thought_level: summary.thoughtLevel } : {}),
          ...(summary.mode ? { mode: summary.mode } : {}),
        }, {
          cwd: workDir,
          projectId: effectiveProjectId,
          additionalDirectories,
          hidden: false,
          ...(!sessionId && prompt?.record ? { promptPreset: prompt.record } : {}),
          ...originPatch(gen, savedMeta),
          ...(openInBackground && !sessionId ? { background: true } : {}),
          ...(!savedTurnMedia && turnUserImages.length
            ? { appendUserMedia: { prompt: turnPromptText, images: turnUserImages, at: new Date().toISOString() } }
            : {}),
        });
        if (turnUserImages.length) savedTurnMedia = true;
        turnEv.note({ model: summary.model });
        if (summary.model) gen.collabModel = summary.model;   // 协作在跑表（collab.mjs）
        send({
          type: 'session',
          sessionId: sid,
          cwd: workDir,
          projectId: effectiveProjectId,
          ...summary,
          configOptions: snapshot.configOptions || [],
          modes: snapshot.modes || null,
          models: snapshot.models || null,
          tier: snapshot.tier || null,
        });
        publishAgyRun(ctx, gen);
        // 会话协作的 spawn 等的就是这个 id（只调一次）；之后才是开工钩子——父子关系已经登记好了
        if (onSessionCb) { const cb = onSessionCb; onSessionCb = null; try { cb(sid); } catch (e) { console.error('[agy] onSession 回调出错：', e?.message || e); } }
        turnStarted();
      },
      onEvent: (evt) => {
        if (lane?.hold(evt)) return;   // 官方程序说账号用不了的那一句，等弄清楚了再说
        // 新对话第一次模型调用报的占用 = 系统提示词、工具、记忆 + 用户这句话：给下一条新对话当预计占用
        if (!drafted && evt.type === 'usage' && evt.used > 0) {
          drafted = true;
          if (!attachments?.length) { try { noteDraftContext(ctx, { cwd: workDir, model: desiredConfig.model, promptPreset, message, used: evt.used }); } catch {} }
        }
        if (evt.type === 'title' && mountedSid) {
          noteSessionMeta(ctx?.agyDir, mountedSid, { title: evt.title, cwd: workDir, projectId: effectiveProjectId });
          if (!seat) noteSessionLabel(mountedSid, evt.title);
          publishAgySessions(ctx, { sessionId: mountedSid, why: 'title' });
        } else if (evt.type === 'config' && mountedSid) {
          rememberSessionConfig(ctx?.agyDir, mountedSid, {
            model: evt.model || undefined,
            thought_level: evt.thoughtLevel || undefined,
            mode: evt.mode || undefined,
          });
        } else if (evt.type === 'mode' && mountedSid) {
          rememberSessionConfig(ctx?.agyDir, mountedSid, { mode: evt.modeId });
        }
        if ((evt.type === 'tool' || evt.type === 'tool-update') && evt.tool?.name) {
          turnEv.note({ tool: evt.tool.name });
          const tn = String(evt.tool.name).toLowerCase();
          const isImageSub = tn === 'invoke_subagent' && /image/i.test(String(evt.tool.args?.TypeName || ''));
          if (!isImageSub && (tn === 'invoke_subagent' || tn === 'send_message' || tn === 'run_workflow' || tn === 'swarm' || tn === 'post_message' || tn === 'read_board' || tn === 'swarm_wait' || tn === 'schedule')) {
            sawMultiAgentTool = true;
            if (mountedSid) armSubagentMonitor(ctx, acp, mountedSid);
          }
        }
        if (guardWatch && guardWatch(evt)) {
          guardWatch = null;
          guardTripped = true;
          try { abort.abort(); } catch {}
          tripTenantGuard(ctx, `工具 ${evt.tool?.name || evt.tool?.title || ''} 执行完了，守卫却没被问过`);
        }
        // 协作在跑表的「最近一步」：思考 / 生成回复只在换类时记，工具按标题记、另带结构化的 { act, obj }
        if (evt.type === 'thinking') recordStep(gen, 'think', null, ctx?.key);
        else if (evt.type === 'text') recordStep(gen, 'write', null, ctx?.key);
        else if (evt.type === 'tool' && evt.tool) recordStep(gen, 'tool', evt.tool.title || evt.tool.name, ctx?.key, agyStepMeta(evt.tool));
        else if (evt.type === 'config' && evt.model) gen.collabModel = evt.model;
        // 共用记忆的即时回执：编辑类工具调用完成（fs 帧只在 completed 时出）的那一刻报，内核当场算内容哈希（collab-memory.mjs）。
        // onEvent 只收这一轮在跑时的活更新，挂载 / 看历史时的重放到不了这里
        if (evt.type === 'fs' && evt.path) { try { noteAgyToolWrite(ctx, gen, evt.path); } catch {} }
        send(evt);
      },
      onPermission: (perm) => {
        if (!gen.pendingPermissions.some((p) => p?.requestId === perm?.requestId)) {
          gen.pendingPermissions.push(perm);
        }
        gen.pendingPermission = gen.pendingPermissions[0] || perm;
        send(perm);
        noticeAgyPending(ctx, gen);
        publishAgyRun(ctx, gen);
      },
      onPermissionResolved: (resolved) => {
        const before = gen.pendingPermissions.length;
        gen.pendingPermissions = gen.pendingPermissions.filter((p) => p?.requestId !== resolved.requestId);
        const nextFirst = gen.pendingPermissions[0] || null;
        if (before !== gen.pendingPermissions.length || gen.pendingPermission?.requestId === resolved.requestId) {
          gen.pendingPermission = nextFirst;
          publishAgyRun(ctx, gen);
        }
        // 自动放行或子代理自身的审批不记进主会话的 toolApprovals（重开历史时也就不挂「已允许」）。
        // 例外是没弹卡就拒、带着原因的：用户没见过卡，重开后也得看得出这一步为什么没执行
        const isFromSubagent = Boolean(resolved.sourceSessionId && mountedSid && resolved.sourceSessionId !== mountedSid);
        if (mountedSid && !isFromSubagent && resolved.toolCallId && (!resolved.auto || resolved.reason)) {
          const denied = resolved.outcome === 'cancelled' || /^(?:deny|reject)/i.test(String(resolved.optionId || ''));
          noteSessionMeta(ctx?.agyDir, mountedSid, {
            toolApprovals: { [resolved.toolCallId]: denied ? 'denied' : 'allowed' },
            ...(denied && resolved.reason ? { toolApprovalNotes: { [resolved.toolCallId]: String(resolved.reason) } } : {}),
          });
        }
        send({ type: 'permission-resolved', ...resolved });
      },
      onQuestion: (q) => {
        gen.pendingQuestion = q;
        send(q);
        noticeAgyPending(ctx, gen);
        publishAgyRun(ctx, gen);
      },
      onQuestionResolved: (resolved) => {
        if (gen.pendingQuestion?.requestId === resolved.requestId) {
          gen.pendingQuestion = null;
          publishAgyRun(ctx, gen);
        }
        send({ type: 'question-resolved', ...resolved });
      },
      ...over,
    });
    const result = lane ? await lane.run(runOn) : await runOn(acp, {});

    const convId = mountedSid || result.sessionId || null;
    endHooked = true;
    runAgyTurnEndHooks(ctx, gen, { status: result.status || 'completed', text: result.text || '' });
    // 本轮用时与 token（输出 + 思考）：给消息底部状态栏；记进会话元数据，重新打开时最后一轮也能显示
    const elapsedMs = Math.max(0, Date.now() - (gen.startedAt || Date.now()));
    const turnTokens = result.usage
      ? (Number(result.usage.outputTokens) || 0) + (Number(result.usage.thoughtTokens) || 0)
      : 0;
    if (mountedSid) {
      noteSessionMeta(ctx?.agyDir, mountedSid, {
        cwd: workDir,
        projectId: effectiveProjectId,
        additionalDirectories,
        hidden: false,
        lastTurnStatus: result.status || 'completed',
        // 自己的账号用不了、没跑成，或中途换了一个：官方的记录里没有这件事，重开对话时靠它说
        ...(lane && (result.said || result.moves?.length) ? { appendOwnTurn: { prompt: gen.lastUserText ?? message, text: result.text, error: result.said ? result.errorMsg : '', limit: result.limit, moves: result.moves } } : {}),
        ...(!internalWake ? {
          lastTurnStats: {
            ms: elapsedMs,
            tokens: turnTokens,
            status: result.status || 'completed',
            prompt: String(gen.lastUserText ?? message ?? '').slice(0, 200),
            at: new Date().toISOString(),
          },
        } : {}),
        ...(result.status === 'interrupted' && !internalWake
          ? {
            appendInterruptedTurn: {
              prompt: String(gen.lastUserText ?? message ?? ''),
              partialText: String((gen.lastUserText != null ? result.segText : result.text) || ''),
              at: new Date().toISOString(),
            },
          }
          : {}),
      });
    }

    // 交付物严格限制在上传目录、当前会话工作目录及已授权的附加目录内（管理员亦不豁免，与 /api/agy/artifact 边界对齐）
    const assistantAttachments = collectDeliverableAttachments(result.text, {
      workDir,
      additionalDirectories,
      uploads: ctx?.uploads,
      // agy 自带的生图把成品存在会话自己的产物目录里（不在工作目录）
      artifactDir: sessionBrainDir(acp.dataDir, convId),
    });

    // 守卫没生效、服主中途收回了什么：不是他按的停止，把原因写出来
    const stopped = guardTripped ? GUARD_BROKEN_MESSAGE : gen.stopText || '';
    if (stopped) {
      send({
        type: 'error',
        status: 'failed',
        message: stopped,
        result: result.text || '',
        sessionId: convId,
        elapsedMs,
        ...settleQueue('failed'),
      });
      noticeAgyEnd(ctx, gen, { kind: 'error', text: stopped });
      turnEv.end({ ok: false, error: stopped });
    } else if (result.status === 'interrupted') {
      turnEv.end({ ok: false, stopped: true });
      send({
        type: 'interrupted',
        result: result.text || '',
        status: 'interrupted',
        sessionId: convId,
        usage: result.usage || undefined,
        contextUsage: result.contextUsage || undefined,
        attachments: assistantAttachments,
        elapsedMs,
        ...settleQueue('interrupted'),
      });
    } else if (result.isError || result.status === 'failed' || result.status === 'timed_out') {
      const errMsg = result.said ? result.errorMsg : 'Antigravity 调用失败：' + (result.errorMsg || '未知错误');
      send({
        type: 'error',
        status: result.status || 'failed',
        message: errMsg,
        ...(result.limit ? { limit: result.limit } : {}),
        result: result.text || '',
        sessionId: convId,
        attachments: assistantAttachments,
        elapsedMs,
        ...settleQueue('failed'),
      });
      noticeAgyEnd(ctx, gen, { kind: 'error', text: errMsg });
      turnEv.end({ ok: false, error: errMsg });
    } else {
      turnEv.end({ ok: true, result: result.text || '' });
      const queued = settleQueue('completed');
      send({
        type: 'done',
        result: result.text || '',
        status: 'completed',
        isError: false,
        cost: 0,
        sessionId: convId,
        usage: result.usage || undefined,
        contextUsage: result.contextUsage || undefined,
        attachments: assistantAttachments,
        elapsedMs,
        ...queued,
      });
      // 后面还排着话要接着跑：这一轮不算「做完了」，等最后一轮再通知
      if (!nextItem) noticeAgyEnd(ctx, gen, { kind: 'done', text: result.text || '' });
    }
  } catch (err) {
    const errMsg = guardTripped ? GUARD_BROKEN_MESSAGE : gen.stopText || 'Antigravity 调用失败：' + String(err?.message || err);
    send({
      type: 'error',
      status: 'failed',
      message: errMsg,
      sessionId: mountedSid || sessionId || null,
      ...settleQueue('failed'),
    });
    noticeAgyEnd(ctx, gen, { kind: 'error', text: errMsg });
    turnEv.end({ ok: false, error: errMsg });
    // 出错的轮也要收工（会话协作补送汇报、父会话等子会话收工都靠它）；上面已调过的不再调
    if (!endHooked) { endHooked = true; try { runAgyTurnEndHooks(ctx, gen, { status: 'failed', text: '' }); } catch {} }
  } finally {
    // 兜底：上面各分支都已发过就什么也不做
    turnEv.end({ ok: false, stopped: abort.signal.aborted });
    agyUpstreamEvents.off('switch', onAccountSwitch);
    lane?.close();
    gen.pendingPermission = null;
    gen.pendingPermissions = [];
    gen.pendingQuestion = null;
    clearInterval(hb);
    genFinish(gen);
    retireGen(genKey, gen);
    settleGen?.();
    // 排着的下一条：同步登记新一轮（客户端收到上面的终止事件后会立刻来挂直播，那时新 gen 必须已经在了）
    if (nextItem && sidNow()) {
      const it = nextItem;
      runAgyChat(null, null, {
        message: it.text,
        sessionId: sidNow(),
        cwd: workDir,
        projectId: effectiveProjectId,
        model: it.opts?.model,
        thoughtLevel: it.opts?.thoughtLevel,
        mode: it.opts?.mode,
        additionalDirectories,
        attachments: it.attachments,
        userAtts: it.atts,
        client: it.client || client,
        vizPlatform: it.vizPlatform || turnVizPlatform,
        ctx,
      }).catch((err) => console.error('[agy] 排队消息开跑失败：', err?.message || err));
    } else {
      publishAgyRun(ctx, gen, { live: false });
      const finalSid = sidNow();
      if (finalSid && acp?.dataDir) {
        markSessionTranscriptSynced(ctx?.key || 'admin', acp, finalSid);
        // 进沙箱的成员，会话库要过一会儿才读得回来：先盯上，没有后台的一分钟后自己撤
        if (sawMultiAgentTool || lane || hasProtectedSubagents(acp.dataDir, finalSid)) {
          armSubagentMonitor(ctx, acp, finalSid, { pollNow: true });
        }
      }
    }
  }
}
