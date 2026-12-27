// 无头 Claude 执行器：没有前端连着、没人能点审批卡的一轮 Claude。定时任务（routines-runner.mjs）与
// 插件代跑（plugins/chat.mjs 的 ctx.chat）共用这一份，所以两者的沙箱、额度记账、号池路由、后台任务悬停口径永远一致。
//
// 与主聊天（agents/claude.mjs runClaudeChat）的区别：
//   · 不登记 gen 台账、不进 /api/chat 的单写者——不会顶掉这个身份正在前端进行的对话，也不会被它顶掉；
//   · 无人值守：AskUserQuestion 直接拒（让模型按默认判断推进）、不给 EnterPlanMode，其余工具按身份档位放行或拒绝
//     （沙箱身份过 sandboxFence / 无 shell 拒 Bash，与主聊天同一套），不会出现等 30 分钟的审批卡；
//   · 一轮跑完就收（后台任务悬停除外），不留常驻进程。
//
// 额度闸（quotaBlock / noteTurnStart）由调用方在开跑前判：定时任务和插件对「这次没跑」的交代方式不同。

import { pluginClaudeTurn, mergeHooks, pluginInput, pluginOptions, pluginPermission } from '../plugins/claude-tools.mjs';
import { emitBridgeEvent, ownerOf as eventOwner, clip as eventClip } from '../plugins/events.mjs';
import { CLAUDE_MODELS, CLAUDE_EFFORTS } from '../config/capabilities.mjs';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { claudeCliOptions, cliCompatArgs } from './claude-cli.mjs';
import { boxed, boxedClaudeOptions, readyBox } from './member-box.mjs';
import { compactWindowFor } from './ctx-usage.mjs';
import { markBridgeSession } from './gen.mjs';
import { applyRateLimit, applyContext } from './status.mjs';
import { moduleClaudeMcp } from '../modules/registry.mjs';
import { hostNudge, mediaNudge, USER_NUDGE, REGULAR_NUDGE, NO_SHELL_MSG, sandboxFence, identityNudge, makeSandboxPreToolUse, SHELL_DENY, makeTurnInput, isPhantomResult, composeTurnPrompt } from '../agents/claude.mjs';
import { UPLOADS, MEDIA, MODEL, VAULT } from '../config/index.mjs';
import { to1M, claudeEffortOptions, splitUltracode, claudeSupportsFast } from '../config/capabilities.mjs';
import { billingUser, memberRules } from './quota.mjs';
import { makeCostMeter } from './usage-ledger.mjs';
import { noteTurnUsage } from './audit-log.mjs';
import { claudeEngineEnv, activeAccountId, CLI_COMPAT_ENV, TOOL_DEFAULT_ENV } from './claude-account.mjs';
import { routeBeforeQuery, reasonText } from './account-router.mjs';
import { claudeLimitHit, claudeRefused, holdAdmitted, noteSource, pickClaude, sideReason, takeLent, usesPool } from './member-accounts.mjs';
import { startupReason as startupReasonOf, startupLimitKind } from '../agents/claude/startup-failure.mjs';
import { isUpstreamEnv, lastServedAccount, memberSid, servedAccount } from './claude-upstream.mjs';
import { withSessionLogin } from './claude-side-login.mjs';
import { claudeExtensionsFor, sharedExtensionDirs } from '../extensions.mjs';
import { memberClaudePlugins, memberSkillRootIfAny } from '../member-skills.mjs';
import { collectDeliverables, deliverAnywhere, deliverRoots } from './deliverables.mjs';
import { addUsage } from '../users.mjs';
import { PEER_OFF_ENV, PEER_OFF_SETTINGS } from './session-peers.mjs';   // 无人值守：跨会话通道关门
import { makeKillGuardHook } from './kill-guard.mjs';
import { cleanQueryOptions } from './claude-modes.mjs';
import { claudeMemoryPlan, startClaudeMemory, memoryReceiptHooks } from '../agents/claude/collab-memory.mjs';   // 协作空间的共用记忆（第 5 期 M2）
// 记忆内核的「这个会话在干活」登记（第 5 期审查：无头轮不在在跑表里，内核认不出它还在跑，没收尾就把它写的记忆定下并盖章）。
// noteSessionWorking 由记忆内核导出；按命名空间导入、有才调——两边谁先合进来都不出错
import * as collabMemory from '../collab/memory/index.mjs';
let noteWorkingImpl = null;   // 测试注入（null = 用记忆内核的）
/** 测试用：换掉「会话在干活」的登记函数（null = 复原）。 */
export function _setNoteSessionWorkingForTest(fn) { noteWorkingImpl = typeof fn === 'function' ? fn : null; }
// 第四个参数 { cwd }：这一轮的工作目录。内核拿它判这一轮在不在某个协作空间里；不给就去问驱动的 sessionCwd，
// 而无头轮不在驱动的表里——它用命令行写的记忆会被记成外部（第 5 期复核）
function noteSessionWorking(ctx, ref, working) {
  try {
    const fn = noteWorkingImpl || (typeof collabMemory.noteSessionWorking === 'function' ? collabMemory.noteSessionWorking : null);
    if (fn) fn(ctx, ref, working, { cwd: String((ctx && ctx.cwd) || '') });
  } catch (e) { console.warn('[headless] 登记会话在干活出错：', (e && e.message) || e); }
}

const UNATTENDED_DENY = '（这一轮是无人值守运行，没有用户在线作答。请基于已有信息用最合理的判断继续完成任务，不要提问。）';

// 测试用：换掉 SDK 的 query（假 CLI 只要吐 init / result 两帧就能把一轮跑完）；null = 复原
let queryImpl = query;
export function _setHeadlessQueryForTest(fn) { queryImpl = typeof fn === 'function' ? fn : query; }

/**
 * 跑一轮无头 Claude。
 * @param ctx  身份上下文（runtime/identity.mjs contextFor）
 * @param o    { prompt, attachments?: 绝对路径[], resume?: sessionId, model?, effort?, append?: 追加到系统提示末尾,
 *              turn?: { kind, plugin? }（给插件工具槽判断：'routine' / 'plugin'）, source?: 用量事件来源,
 *              label?: 日志名, signal?: AbortSignal, onInit?(sessionId), onEvent?(ev),
 *              runTools?: { owner, tools }（插件 ctx.chat.run 的 tools：只在这一轮可用）, mcpServers?: 追加的 MCP,
 *              disallowedTools?: 追加禁用的工具, fast?: 快速模式,
 *              clean?: { tools: 内置工具名[] }（净室，runtime/claude-modes.mjs：系统提示词整段 = append，不挂插件参数 / 改写 / 扩展 / 媒体工具，
 *                      插件工具只剩 runTools；CLI 不自动注入 CLAUDE.md / 记忆；plugins/chat.mjs 的 ctx.chat.run({ clean }) 用） }
 *   onEvent 的帧：{ type:'text', text }（主对话每条 assistant 文字）/ { type:'tool', name, input } / { type:'note', text }
 * @returns { sessionId, text, isError, files, answer, notes, costUsd, aborted, startupReason }
 *   startupReason = CLI 启动就失败时的原因（SDK startup_failure_reason，如 resume_target_not_found；旧 CLI / 没失败为 ''）
 *   files = 最终回答里链接到的真实文件（同主聊天的产物附件卡）；text = 「⚠ 通知」前缀 + 回答（定时任务原样展示），
 *   answer = 不带通知的回答、notes = 通知原文（插件分开处理）；costUsd = 这次运行的花费（CLI 报的累计值）。
 */
export async function runHeadlessTurn(ctx, o, attempt = 0) {
  const abort = new AbortController();
  const onExternalAbort = () => { try { abort.abort(); } catch {} };
  if (o.signal) { if (o.signal.aborted) onExternalAbort(); else o.signal.addEventListener('abort', onExternalAbort, { once: true }); }
  const emit = (ev) => { try { o.onEvent?.(ev); } catch {} };
  const label = o.label || 'headless';
  let sessionId = o.resume || null, text = '', isError = false, costUsd = 0;
  let rejection = null, apiStatus = null, produced = false;   // 撞额度墙判定（见文末 noteLimitHit）
  let startup = null;   // 定局的 result（启动失败的原因从它读，agents/claude/startup-failure.mjs）
  // 插件看到的这一轮（工具槽、钩子、审批策略、消息改写、每轮参数同一个）；kind 由调用方给：'routine' / 'plugin'
  const tbase = { ...(o.turn || { kind: 'routine' }), ctx, snap: null, message: o.prompt || '', sessionId: o.resume || null, source: o.source || '' };
  const t0 = Date.now();
  // 插件的每轮参数（ctx.claude.options）：无头轮只认官方模型（定时任务本来就不走自定义 API）
  const clean = o.clean && typeof o.clean === 'object' ? o.clean : null;
  const pOpts = clean ? null : await pluginOptions(tbase);
  const runModelBase = (pOpts?.model && CLAUDE_MODELS.has(pOpts.model) ? pOpts.model : '') || o.model || MODEL;
  if (attempt === 0) emitBridgeEvent('turn.start', {
    agent: 'claude', kind: tbase.kind, plugin: tbase.plugin || '', owner: eventOwner(ctx), sessionId: o.resume || null, isNew: !o.resume,
    model: runModelBase || '', effort: o.effort || '', source: o.source || '', cwd: ctx.cwd || '', message: eventClip(o.prompt || '', 4000),
  });
  // 进沙箱的成员：用自己的 Claude 账号还是服主提供的（同主聊天，agents/claude/plan.mjs）
  const pick = pickClaude(ctx, { model: runModelBase });
  if (pick?.side === 'none') {
    o.signal?.removeEventListener?.('abort', onExternalAbort);
    const why = pick.title + ' — ' + pick.message;
    emitBridgeEvent('turn.end', { agent: 'claude', kind: tbase.kind, plugin: tbase.plugin || '', owner: eventOwner(ctx), sessionId, model: runModelBase || '', ok: false, stopped: false, error: eventClip(why, 1000), result: '', costUsd: 0, durationMs: Date.now() - t0, tools: [] });
    return { sessionId, text: why, isError: true, files: [], answer: why, notes: [], costUsd: 0, aborted: false, startupReason: '' };
  }
  const own = pick?.side === 'own';
  // 号池智能路由（可选，默认关）：激活号已知用尽就先换号再开跑。
  if (usesPool(pick)) await routeBeforeQuery({ model: runModelBase });
  // 扩展中心与主聊天同源注入（管理员 = 自用 + 全服，注册用户 = 只有全服）。
  const ext = claudeExtensionsFor(ctx, { snap: !!clean });   // 净室：扩展中心一样都不给
  if (ctx.kind === 'user' && !clean) ext.plugins.push(...memberClaudePlugins(ctx.user));
  const attachments = Array.isArray(o.attachments) ? o.attachments.filter((p) => typeof p === 'string' && p) : [];
  // 插件的消息改写（ctx.claude.input）
  const pIn = clean ? { message: o.prompt || '（没有内容）', attachments } : await pluginInput(tbase, { message: o.prompt || '（没有内容）', attachments });
  const composed = composeTurnPrompt(pIn.message || '（没有内容）', pIn.attachments);
  // 恒流式输入 + gate 挂流（同主聊天，见 agents/claude.mjs makeTurnInput 注释）：
  // 字符串 prompt 会让 SDK 在 result 后自动关 stdin，后台子任务被杀、续轮通知丢失。
  const turnInput = makeTurnInput(composed.prompt, composed.imageBlocks);
  // effort 经 claudeEffortOptions 翻译（Ultracode 与档位独立，合进 settings；旧写法 'ultracode' = xhigh + Ultracode）。
  // 成员（runtime/quota.mjs memberRules）没给开放 Ultracode / 1M 就不开、用裸模型 id；没有命令行的身份一律不开 Ultracode。
  // 花他自己的账号时，替号池省的那几个开关不关（同主聊天）
  const caps = { ...memberRules(ctx), ...(own ? { fast: true, ultracode: true, ctx1m: true } : {}) };
  const picked = splitUltracode(pOpts?.effort && CLAUDE_EFFORTS.has(pOpts.effort) ? pOpts.effort : o.effort, o.ultracode);
  const effortOpts = claudeEffortOptions(picked.effort, picked.ultracode && caps.ultracode && !(ctx.sandbox && !ctx.shell));
  const modelId = runModelBase ? (caps.ctx1m ? to1M(runModelBase) : String(runModelBase).replace(/\[1m\]$/i, '')) : '';
  // 按人记账：新会话 CLI 的累计花费从 0 起；续写的会话也从 0 起算（CLI 每次启动都重新累计）。
  const billTo = billingUser(ctx);
  const costMeter = makeCostMeter(0);
  const notes = [];   // model_* 系统帧（安全栅门切换等）的官方文案——无人值守没有 UI，记进结果
  const engineAcct = usesPool(pick) ? activeAccountId() : pick.acct;
  const engineEnv = await withSessionLogin(claudeEngineEnv(ctx, { pick }), { ctx, sid: sessionId || '', model: modelId });
  const servedAcct = () => (!usesPool(pick) ? '' : pick ? servedAccount(memberSid(pick.member, sessionId)) : isUpstreamEnv(engineEnv) && lastServedAccount(sessionId)) || engineAcct;
  // 用量来源台账：这个会话从这一轮起花的是谁的；按他打开的开关换到了另一边，写进结果的提示里
  const noteSide = (sid) => noteSource(ctx, { agent: 'claude', sid, side: own ? 'own' : 'shared', ref: own ? pick.acct : '', auto: !!pick?.moved, at: t0 });
  if (pick?.moved) notes.push(own ? `服务器账号不可用（${pick.reason}），本次使用自己的账号「${pick.label}」。` : `自己的账号不可用（${pick.reason}），本次使用服务器账号。`);
  if (sessionId) noteSide(sessionId);
  // 插件给 Claude 的工具与提示段（kind 由调用方给：插件可据此决定无人值守的轮次里给不给）
  // 净室：只认发起的插件，它的常驻工具不挂（只剩这一轮的 runTools 与它的钩子）
  const plug = clean ? pluginClaudeTurn({ ...tbase, mode: 'clean', pluginScope: tbase.plugin || '-' }, o.runTools || null, { resident: false }) : pluginClaudeTurn(tbase, o.runTools || null);
  // 插件订阅的 tool.end：无头轮也发（与主聊天同一形状）
  const toolEndHook = async (input) => {
    try {
      emitBridgeEvent('tool.end', {
        agent: 'claude', owner: eventOwner(ctx), sessionId: input?.session_id || sessionId || null,
        tool: String(input?.tool_name || ''), input: eventClip(JSON.stringify(input?.tool_input ?? {}), 2000),
        isError: !!(input?.tool_response && typeof input.tool_response === 'object' && input.tool_response.is_error), agentId: input?.agent_id || '',
      });
    } catch {}
    return {};
  };
  // 共用记忆（协作第 5 期 M2，agents/claude/collab-memory.mjs）：协作空间里的定时任务 / 插件代跑同样读写共用记忆目录——
  // settings 多 autoMemoryDirectory、挂写入回执、开工建目录；目录在工作目录外时管理员补附加目录。只补记忆，不补协作说明（D13）。
  // 空间外 / 净室 / 插件沙箱（ctx.snap）：OFF，启动参数与以前逐字相同
  const mem = claudeMemoryPlan(ctx, { cwd: ctx.cwd, snap: ctx.snap || null, clean });
  if (mem.on) startClaudeMemory(ctx, mem.info);
  const baseOptions = {
    ...claudeCliOptions(),
    cwd: ctx.cwd,
    ...(o.resume ? { resume: o.resume } : {}),
    extraArgs: cliCompatArgs(),
    additionalDirectories: ctx.sandbox ? (ctx.kind === 'user' ? [...sharedExtensionDirs(), ...[memberSkillRootIfAny(ctx.user)].filter(Boolean), ...mem.fenceRoots] : (ctx.readRoots || []).map((r) => r.root)) : [UPLOADS, MEDIA, ...(pOpts ? pOpts.additionalDirectories : []), ...mem.addDirs],
    // 功能扩展的工具（媒体）跟着 agent 开关走（ctx.allowStudio），与主聊天同口径。
    mcpServers: { ...(clean ? {} : moduleClaudeMcp(ctx)), ...plug.mcpServers, ...ext.mcpServers, ...(o.mcpServers || {}) },
    ...(ext.plugins.length ? { plugins: ext.plugins } : {}),
    // snapshot:false 同 claude.mjs：SDK 0.3.267 起默认首轮录制复用，换模型后的身份 nudge 会被冻住。
    systemPrompt: { type: 'preset', preset: 'claude_code', snapshot: false, append: identityNudge(runModelBase) + (ctx.sandbox ? (USER_NUDGE + (ctx.shell ? '' : REGULAR_NUDGE) + mediaNudge(ctx)) : (hostNudge(ctx) + mediaNudge(ctx))) + plug.prompt + (pOpts?.append.length ? '\n\n' + pOpts.append.join('\n\n') : '') + (o.append || '') },
    // 跨会话通道（Desktop / 终端会话互发）一律关：env 关总开关、settings 关入站闸（session-peers.mjs PEER_OFF_*）
    env: { ...TOOL_DEFAULT_ENV, ...CLI_COMPAT_ENV, ...(engineEnv || process.env), ...PEER_OFF_ENV, ...(pOpts ? pOpts.env : {}) },
    ...(pOpts && Object.keys(pOpts.agents).length ? { agents: pOpts.agents } : {}),
    ...(modelId ? { model: modelId } : {}),
    ...(effortOpts.effort ? { effort: effortOpts.effort } : {}),
    // 压缩点照主聊天注整窗（CLI 新版 1M 模型的「自动」会砍到约 400K，见 ctx-usage.mjs compactPlan）；插件的 settings 排后面照样说了算
    settings: JSON.stringify({ autoCompactWindow: compactWindowFor(undefined, modelId || runModelBase || ''), ...(pOpts ? pOpts.settings : {}), ...(effortOpts.settings || {}), ...PEER_OFF_SETTINGS, ...(o.fast && claudeSupportsFast(modelId || runModelBase) ? { fastMode: true } : {}), ...mem.settings }),
    // 沙箱身份同样套硬边界（PreToolUse hook 含只读 + 无 shell disallow + 设置隔离）；插件钩子排在后面。
    // 停进程闸全员挂（runtime/kill-guard.mjs）：无人值守、宿主一律放行，没有分类器把关，按端口 / 进程名停进程只能在这里拦。
    hooks: mergeHooks({
      PreToolUse: [...(ctx.sandbox ? [{ hooks: [makeSandboxPreToolUse(ctx, mem.fenceRoots.length ? { extraRoots: mem.fenceRoots } : {})] }] : []), ...(boxed(ctx) ? [] : [{ matcher: 'Bash|PowerShell', hooks: [makeKillGuardHook()] }])],
      PostToolUse: [{ hooks: [toolEndHook] }, ...(mem.on ? memoryReceiptHooks({ ctx, cwd: ctx.cwd, sessionId: () => sessionId, origin: () => String(tbase.kind || 'routine') }) : [])],
    }, plug.hooks),
    ...(ctx.sandbox ? { settingSources: [] } : {}),
    // 权限模式显式传 default（不传 = CLI 按服务端闸自己挑，可能静默变成 auto 分类器审批）+ 下面的宿主放行。
    // 没人能批计划：不给 EnterPlanMode（ExitPlanMode 万一来了也直接放行）。
    permissionMode: 'default',
    disallowedTools: [...(ctx.sandbox && !ctx.shell ? SHELL_DENY : []), 'EnterPlanMode', ...(Array.isArray(o.disallowedTools) ? o.disallowedTools : [])],
    includePartialMessages: false,
    abortController: abort,
    canUseTool: async (name, input) => {
      if (name === 'AskUserQuestion') return { behavior: 'deny', message: UNATTENDED_DENY };
      if (name === 'ExitPlanMode') return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] };
      if (ctx.sandbox) {
        if (!ctx.shell && (name === 'Bash' || name === 'PowerShell')) return { behavior: 'deny', message: NO_SHELL_MSG };
        // 多根围栏（principal.allowedRoots，开源路线 C5）+ 全服扩展目录只读豁免，与主聊天同一口径
        const v = sandboxFence(ctx, name, input, mem.fenceRoots.length ? { extraRoots: mem.fenceRoots } : {}); if (v) return { behavior: 'deny', message: v };
      }
      // 插件的审批策略（ctx.claude.permission）：无人值守的轮里主要用来拦——没表态就照常放行
      const pr = await pluginPermission({ ...tbase, sessionId }, { tool: name, input, mode: 'default', signal: abort.signal });
      if (pr && pr.behavior === 'deny') return { behavior: 'deny', message: pr.message };
      // 插件要用户本人批（'ask'）：无人值守没人能批，拒
      if (pr && pr.behavior === 'ask') return { behavior: 'deny', message: pr.message || "This tool requires user approval, which isn't available in this context." };
      if (pr && pr.behavior === 'allow') return { behavior: 'allow', updatedInput: pr.updatedInput };
      return { behavior: 'allow', updatedInput: input };
    },
  };
  if (boxed(ctx)) await readyBox(ctx);
  Object.assign(baseOptions, boxedClaudeOptions(ctx, { readable: [...baseOptions.additionalDirectories, ...ext.plugins.map((p) => p && p.path).filter(Boolean)] }));
  const q = queryImpl({
    prompt: turnInput.stream,
    options: clean ? cleanQueryOptions(baseOptions, { systemPrompt: String(o.append || '').trim(), tools: clean.tools }, { mcpServers: plug.mcpServers, allowedTools: plug.allowedTools }) : baseOptions,
  });
  let lastMainUsage = null; // main conversation's last API call usage (real context fill)
  // 后台任务悬停收轮（与主聊天同一机制、同一策略，见 agents/claude.mjs）：result 出来时只要还有
  // 【非 ambient】的后台任务在跑就不收——等 CLI 注入 task-notification 自动续轮，最终 result 覆盖 text。
  // 后台 shell（local_bash）同样悬停：不悬停 = CLI 收尾时把它杀掉（探针实测 ~8s）。常驻服务用封顶兜。
  const AGENTISH = new Set(['local_agent', 'remote_agent', 'in_process_teammate', 'local_workflow']);
  const BG_SHELL_HOLD_MS = Math.max(60_000, Number(process.env.BRIDGE_BG_HOLD_MS) || 60 * 60_000);
  let bgTasks = [];
  let held = false;          // 出过 result 但后台任务未清
  let lastMsgAt = Date.now();
  const shellSeenAt = new Map();
  const cutShells = new Set();
  const liveBgTasks = () => bgTasks.filter((t) => t && t.task_id && !t.ambient && !cutShells.has(t.task_id));
  // 悬停期兜底（与主聊天同口径）：全 agent 集合看 15 分钟静默；任务表清零却没等来续轮看 2 分钟；
  // 后台 shell 逐条封顶——还有 agent/workflow 在跑时只掐超时的 shell，只剩 shell 时才 abort 收残局。
  const bgWatch = setInterval(() => {
    if (!held) return;
    const now = Date.now();
    const live = liveBgTasks();
    const shells = live.filter((t) => !AGENTISH.has(t.task_type));
    for (const t of shells) if (!shellSeenAt.has(t.task_id)) shellSeenAt.set(t.task_id, now);
    const agentOnly = live.length > 0 && !shells.length;
    const quiet = now - lastMsgAt;
    const overdue = shells.filter((t) => now - shellSeenAt.get(t.task_id) > BG_SHELL_HOLD_MS);
    if (overdue.length && shells.length < live.length) {
      for (const t of overdue) {
        cutShells.add(t.task_id);
        console.log(`[${label}] bg-hold shell cap — stopping ${t.task_id}, agents keep running`);
        q.stopTask(String(t.task_id)).catch(() => {});
      }
      return;
    }
    const over = (agentOnly && quiet > 15 * 60_000)
      || (!live.length && quiet > 2 * 60_000)
      || (overdue.length > 0);
    if (!over) return;
    console.log(`[${label}] bg-hold timeout — aborting leftovers`);
    try { abort.abort(); } catch {}
  }, 15_000);
  if (bgWatch.unref) bgWatch.unref();
  // 协作空间里、有共用记忆目录时：这一轮开工报「在干活」，收尾（成功、出错、被停）报「不干了」。新会话等 init 拿到 id 再报；
  // 续跑的会话一开工就报；id 中途变了（续跑落到新会话）先撤旧的再报新的
  let workingRef = '';
  const markWorking = (sid) => {
    if (!mem.on || !sid) return;
    const ref = 'claude:' + sid;
    if (ref === workingRef) return;
    if (workingRef) noteSessionWorking(ctx, workingRef, false);
    workingRef = ref;
    noteSessionWorking(ctx, ref, true);
  };
  const letGo = billTo && pick?.member && !own ? holdAdmitted(pick.member) : null;   // 调用方已经过了额度闸：这一轮可以跑完
  try {
    markWorking(sessionId);
    for await (const msg of q) {
      lastMsgAt = Date.now();
      if (msg.type === 'system' && msg.subtype === 'background_tasks_changed') {
        bgTasks = Array.isArray(msg.tasks) ? msg.tasks : [];
      } else if (msg.type === 'system' && msg.subtype === 'init') {
        sessionId = msg.session_id;
        noteSide(sessionId);
        markBridgeSession(sessionId);
        markWorking(sessionId);
        try { o.onInit?.(sessionId); } catch {}
      } else if (msg.type === 'rate_limit_event') {
        if (pick?.side !== 'shared') applyRateLimit(msg.rate_limit_info, servedAcct());   // 同主聊天：服主的号的读数由门记
        if (msg.rate_limit_info && msg.rate_limit_info.status === 'rejected') rejection = msg.rate_limit_info;
      } else if (msg.type === 'system' && typeof msg.subtype === 'string' && msg.subtype.startsWith('model_')) {
        // 模型安全栅门 / 模型切换通知：这里没有 UI，只把官方文案记下来，结果前缀「⚠」。子 agent 内的不记。
        if (!msg.parent_tool_use_id && msg.content) { notes.push(String(msg.content)); emit({ type: 'note', text: String(msg.content) }); }
      } else if (msg.type === 'assistant') {
        // Main turn's own last API call = real context fill; skip subagents (parent_tool_use_id).
        if (!msg.parent_tool_use_id && msg.message && msg.message.usage) lastMainUsage = msg.message.usage;
        if (!msg.parent_tool_use_id && msg.message && !msg.error && (msg.message.usage?.output_tokens || 0) > 0) produced = true;
        if (!msg.parent_tool_use_id && Array.isArray(msg.message?.content)) {
          for (const b of msg.message.content) {
            if (b.type === 'text' && b.text) emit({ type: 'text', text: b.text });
            else if (b.type === 'tool_use') emit({ type: 'tool', name: b.name, input: b.input });
          }
        }
      } else if (msg.type === 'result') {
        // 幻影 result（resume 时 CLI 替上一条命的孤儿后台任务补的那一轮，在真轮 init 之前）——不是本轮定局。
        if (isPhantomResult(msg)) { console.log(`[${label}] phantom result before the real turn — ignored`); continue; }
        sessionId = msg.session_id;
        text = msg.result || '';
        // 启动就失败：result 没有正文，原因在 startup_failure_reason、原话在 errors
        startup = msg;
        if (!text && startupReasonOf(msg) && Array.isArray(msg.errors)) text = msg.errors.filter((s) => typeof s === 'string').join('\n');
        apiStatus = typeof msg.api_error_status === 'number' ? msg.api_error_status : null;
        isError = Boolean(msg.is_error) || (apiStatus != null && apiStatus >= 400);
        if (typeof msg.total_cost_usd === 'number') costUsd = msg.total_cost_usd;
        if (billTo) {
          const u = msg.usage || {};
          let toks = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
          let turnCost = costMeter.turnCost(msg.total_cost_usd);
          const lent = pick?.member && !own ? takeLent(pick.member, sessionId) : null;   // 同主聊天：按代签的请求记过了
          if (lent) { toks = lent.tokens; turnCost = lent.costUsd; }
          if (!own) try { addUsage(billTo, lent ? {} : { tokens: toks, costUsd: turnCost }); } catch {}
          // 用量事件流（开源路线 C12，runtime/audit-log.mjs）：与 usage.json 同一口径，多带号与模型的维度
          if (own) try { noteTurnUsage(ctx, { own: true, tokens: toks }); } catch {}
          else try { noteTurnUsage(ctx, { billTo, accountId: servedAcct(), model: modelId || runModelBase || '', tokens: toks, cost: turnCost, source: o.source || 'routine' }); } catch {}
        }
        applyContext(msg.modelUsage, msg.session_id, lastMainUsage || msg.usage, ctx.key);
        // gate 挂着输入流，stream 不会自然结束——不悬停就由我们收轮。
        held = !isError && liveBgTasks().length > 0;
        if (held) { console.log(`[${label}] result with live background task(s) — holding`); }
        else break;
      }
    }
  } catch (err) {
    // 看门狗 abort / CLI 半途死掉：已有的 text 就是最好结果；从没出过 result 才算失败。
    if (!text) { isError = true; text = o.signal?.aborted ? '已停止' : String((err && err.message) || err || ''); }
  } finally {
    clearInterval(bgWatch);
    turnInput.release();
    o.signal?.removeEventListener?.('abort', onExternalAbort);
    if (workingRef) { noteSessionWorking(ctx, workingRef, false); workingRef = ''; }
    letGo?.();
  }
  // 号池智能路由：撞了额度墙 / token 失效就给这个号记冷却并换号；换成了且这次什么都没干成 → 用新号整条重跑
  //（最多换两次，防在全员用尽时来回打转——noteLimitHit 找不到可用号会回 null，本身也会停）。
  // 断在门上（服主换了认证的种类、不再提供，或额度用完）同样换个进程重跑，但不记到哪个号头上（member-accounts/claude.mjs claudeRefused）
  const refused = isError ? claudeRefused(ctx, pick, { sid: sessionId, since: t0, model: runModelBase }) : null;
  const limitKind = !isError || refused ? '' : startupLimitKind(startup) || ((apiStatus === 429 || rejection) ? 'rate_limit' : apiStatus === 401 ? 'auth' : '');
  if ((limitKind || refused) && !o.signal?.aborted) {
    const sw = refused ? refused.next : await claudeLimitHit(ctx, pick, servedAcct(), {
      kind: limitKind,
      type: rejection ? rejection.rateLimitType : '',
      resetsAt: rejection && rejection.resetsAt ? (rejection.resetsAt < 1e12 ? rejection.resetsAt * 1000 : rejection.resetsAt) : 0,
      model: runModelBase,
      sid: sessionId || '',
      since: t0,
    });
    if (sw && !produced && attempt < 2) {
      console.log(`[${label}] hit ${limitKind || 'a closed door'} on ${sw.fromLabel} — rerunning on ${sw.toLabel}`);
      return runHeadlessTurn(ctx, o, attempt + 1);
    }
    if (refused && !sw) text = `${refused.title} — ${refused.message}`;   // 官方程序只报得出一句 403
    else if (sw?.changed) notes.push('服务器的 Claude 账号已变更。下次运行将使用新账号。');
    else if (sw?.crossed) notes.push(sw.crossed === 'shared' ? `自己的账号不可用（${sideReason(sw.reason)}），下次运行将使用服务器账号。` : `服务器账号不可用（${sideReason(sw.reason)}），下次运行将使用自己的账号「${sw.toLabel}」。`);
    else if (sw) notes.push(`账号「${sw.fromLabel}」${reasonText(sw.reason)}，已自动切换到「${sw.toLabel}」。下次运行将使用新账号。`);
  }
  const answer = text;
  if (notes.length) text = notes.map((n) => '⚠ ' + n).join('\n') + (text ? '\n\n' + text : '');
  let files = [];
  if (!isError && answer) {
    try {
      files = collectDeliverables(answer, { cwd: ctx.cwd, roots: deliverRoots(ctx, ctx.cwd, VAULT), anywhere: deliverAnywhere(ctx) });
    } catch {}
  }
  emitBridgeEvent('turn.end', {
    agent: 'claude', kind: tbase.kind, plugin: tbase.plugin || '', owner: eventOwner(ctx), sessionId, model: runModelBase || '',
    ok: !isError, stopped: !!o.signal?.aborted, ...(isError ? { error: eventClip(answer, 1000) } : {}),
    result: isError ? '' : eventClip(answer, 8000), costUsd, durationMs: Date.now() - t0, tools: [],
  });
  return { sessionId, text, isError, files, answer, notes: notes.slice(), costUsd, aborted: !!o.signal?.aborted, startupReason: startupReasonOf(startup) };
}
