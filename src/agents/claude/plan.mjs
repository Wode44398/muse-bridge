import { createHash } from 'node:crypto';
import path from 'node:path';
import { writeSseHeaders } from '../../runtime/sse.mjs';
import { genWrite } from '../../runtime/gen.mjs';
import { noteNativeWindow, customCompactPlan, compactPlan } from '../../runtime/ctx-usage.mjs';
// Claude 设置（设置页 › Claude）→ 每轮启动参数：输出风格 / 回复语言 / 署名 / 动态工作流 / 安全栅门 / 输入建议 / 压缩点
import { turnSettings, dispatchScopes, dispatchNudge } from '../../runtime/claude-turn-settings.mjs';
import { policyFor, notePolicyOwner } from '../../runtime/dispatch-policy.mjs';   // 子 agent 调用策略（设置 › Claude Code › 对话）
import { VAULT, PHONE_FS, PHONE_CONTROL, CLAUDE_IN_CHROME } from '../../config/index.mjs';
import { CAPABILITIES, ULTRACODE, splitUltracode, CLAUDE_MODELS, CLAUDE_EFFORTS, to1M, claudeEffortOptions, claudeSupportsFast } from '../../config/capabilities.mjs';
import { CLAUDE_SETTING_BY_KEY } from '../../config/claude-settings.mjs';
import { claudeEngineEnv, activeAccountId, accountIdForToken } from '../../runtime/claude-account.mjs';
import { memberRules, billingUser } from '../../runtime/quota.mjs';
import { noteTurnStart as noteLimitTurnStart } from '../../runtime/limit-resume.mjs';
import { pausedTurn } from '../../runtime/session-family/group-hooks.mjs';
import { refusePaused } from './paused.mjs';
import { noteNetTurnStart } from '../../runtime/net-resume.mjs';
import { PHONE_NUDGE } from '../../mcp/phone-tools.mjs';
import { PHONE_CONTROL_NUDGE } from '../../mcp/phone-control-tools.mjs';
import { deviceNudge } from '../../mcp/device-tools.mjs';
import { TERMINAL_NUDGE } from '../../mcp/terminal-tools.mjs';
import { WORKSPACE_NUDGE } from '../../mcp/workspace-tools.mjs';
import { sessionsNudge, childNudge, sessionPolicy } from '../../mcp/session-tools.mjs';
import { isProjectSession, projectSettings, threadNudge, projectContextFor, projectNudge, coordinatorTools } from '../../runtime/project-mode.mjs';
import { debugNudge, BRIDGE_NUDGE } from '../../mcp/bridge-tools.mjs';
import { HARNESS_FEEDBACK_DIR } from '../../agent-api/ops/feedback.mjs';
import { familyLink, rememberReplay, familyTurnStart, watchTurn } from '../../runtime/session-family.mjs';
import { collabBrief } from '../../collab/instructions.mjs';
import { spawnTargets } from '../../collab/drivers.mjs';
import { collabPolicy } from '../../collab/spaces.mjs';
import { hintOf } from '../../collab/strengths.mjs';
import { autoMemoryOff, claudeMemoryPlan, startClaudeMemory } from './collab-memory.mjs';
import { cancelClaudeIdleCompact } from '../../runtime/claude-cache.mjs';
import { peersOn, peerInbound } from '../../runtime/session-peers.mjs';
import { vizOnFor, VIZ_ALLOWED_TOOLS } from '../../mcp/visualize.mjs';
import { playbookSummary } from '../../runtime/phone-playbook.mjs';
import { isControlOnline } from '../../runtime/phone-control.mjs';
import { devicesEnabled, ownDevices } from '../../runtime/devices.mjs';
import { isDeviceRef } from '../../runtime/device-refs.mjs';
import { claudeExtensionsFor } from '../../extensions.mjs';
import { memberClaudePlugins } from '../../member-skills.mjs';
import { routeBeforeQuery } from '../../runtime/account-router.mjs';
import { ensureClaudeUpstream, isUpstreamEnv, lastServedAccount, memberSid, servedAccount } from '../../runtime/claude-upstream.mjs';
import { pickClaude, usesPool } from '../../runtime/member-accounts.mjs';
import { withSessionLogin } from '../../runtime/claude-side-login.mjs';
import { deviceLinkFor, setDeviceLink, phoneToolsFor } from '../../runtime/chat-prefs.mjs';
// 自定义 API（设置 › Claude › 模型服务）：custom:<服务>:<模型> 的会话经本机代理转到第三方端点
import { ranByAdmin } from '../../runtime/principal.mjs';
import { isCustomModelId, customClosedReason, customOwner, resolveCustomModel, customTopTier, subagentModelCatalog, customSupportsFast, customSpeeds, providersRev } from '../../runtime/claude-providers.mjs';
import { normSpeed, effectiveSpeed } from '../../runtime/speed-tier.mjs';
import { providerRouteToken, providerEngineEnv } from '../../runtime/claude-providers-proxy.mjs';
import { levelForTier } from '../../runtime/claude-providers-transform.mjs';
import { unarchiveOnTurn } from '../../runtime/session-archive-auto.mjs';   // 真人在已归档会话里发消息 → 取消归档
import { resolveTurnMode, allowSkipFor } from '../../runtime/permissions.mjs';
import { autoBlockFor } from '../../runtime/auto-mode-reach.mjs';
import { autoModeRules, autoModeNudge } from './auto-mode-rules.mjs';
import { notePrTurnStart, prCapable } from '../../runtime/pr-monitor.mjs';
import { pluginOn, pluginOr, pluginConfig } from '../../plugins/state.mjs';
import { pluginOptions, pluginInput, pluginClaudeTurn } from '../../plugins/claude-tools.mjs';
import { isModeShape, resolveModeTurn } from '../../runtime/claude-modes.mjs';
import { applyPreset, expandAttachments, filterParts, presetClean, resolvePresetTurn } from '../../runtime/claude-prompt.mjs';
import { prNudge } from '../../mcp/pr-tools.mjs';
import { SEARCH_NUDGE } from '../../mcp/search-tools.mjs';
import { claudeSearchPolicy } from '../../runtime/model-hub/search/index.mjs';
import { markTurn } from '../../runtime/turn-timing.mjs';
import { customIdentityNudge, identityNudge, USER_NUDGE, REGULAR_NUDGE, hostNudge, mediaNudge, HOST_TOOLS_NUDGE, HOST_PHONE_PULL_NUDGE, HOST_PROC_NUDGE, BROWSER_NUDGE, chromeNudge, deliverNudge, RESEARCH_NUDGE } from './prompts.mjs';
import { chromeSplitServer, CHROME_MCP_NAME } from './chrome.mjs';
import { composeTurnPrompt, makeTurnInput } from './turn-input.mjs';
import { SPARE_MS } from './warm.mjs';
import { presetRef } from '../../runtime/draft-context.mjs';
import { joinParts, partsDigest, partsDiff } from './append-parts.mjs';

// 一轮开跑前把「这一轮怎么起」算清楚：入参归一、各项工具开不开、追加的系统提示、CLI 的环境变量与 settings、
// 停放复用的签名。算出来的东西装成一个对象（plan）——之后不再变，开跑、接管、收尾都照它。
// 返回 null = 这一轮不必往下走（预热不适用，或自定义模型已经不在了、错误帧已回）。
// originDevice（发自哪台手机）请求里还带着，但这里不再收：手机操控工具每次调用按 run.turnOrigin 现取，
// 以前把它放进停放签名，同一会话换一台设备发就冷起（12-04）。
export async function planTurn(req, res, { message, sessionId, model, effort, ultracode, fast, speed, chatPrefs, attachments, research, suggest, source, fromPhone, narrow, plain, fromComputer, origin, autoRetry, limitReplay, limitResume, restartResume = 0, netResume = 0, ctx, prewarm, family, permissionMode, permissionPolicy, shape, promptPreset, pluginOrigin, background, viaAgent, partsOnly = false }) {
  ctx = ctx || { kind: 'admin', sandbox: false, cwd: VAULT, configDir: null, key: 'admin' };
  // 插件沙箱身份。它的轮走 runtime/headless-turn.mjs，/api/chat 在门口就拒；下面按它收紧的地方照留——
  // 真有一轮带着它进来，拿到的也只会更少
  const snap = ctx.snap || null;
  // 新会话预热（见 SPARE_MS）：没有消息、没有 SSE 接收方，建好 query 停在第一轮之前等人接管。
  const isSpare = !!prewarm;
  // Ultracode 与档位独立（10-30）：旧写法 effort:'ultracode'（老客户端、助手、旧偏好重放）拆成 xhigh + Ultracode
  const legacyUltra = effort === ULTRACODE;
  ({ effort, ultracode } = splitUltracode(effort, ultracode));
  // 运行模式（插件登记的净室模式，runtime/claude-modes.mjs）：新会话看请求带来的形态、续聊看会话记着的。净室轮下面这些一概不挂：
  // 插件的每轮参数与消息改写、bridge 的提示段与工具、扩展中心、子 agent 调度、Ultracode；系统提示词与内置工具清单由模式给（options.mjs）。
  // 模式没了（插件停了）或准备失败：报错卡，不悄悄按普通会话跑。预热不备净室的 CLI。
  if (isSpare && isModeShape(shape)) return null;
  const cm = snap ? null : await resolveModeTurn(ctx, { sessionId, shape, family, message, source });
  if (cm && cm.error) {
    if (isSpare || !res) return null;
    writeSseHeaders(res);
    genWrite(res, { type: 'error', kind: 'mode', title: cm.error.title, message: cm.error.message });
    res.end();
    return null;
  }
  // 系统提示词预设（runtime/claude-prompt/turn.mjs）：主机账号自己的对话才有。工具收窄的预设也走净室这一套，
  // 提示词要等下面各段算好才拼得出来，先占位；预热不备。partsOnly = 设置页预览：按默认预设把各段都算出来
  const pr = partsOnly || (cm && cm.clean) ? null : resolvePresetTurn(ctx, { sessionId, shape, requested: promptPreset, auto: !!(family && family.origin) });
  if (pr && !sessionId && pr.record) chatPrefs = { ...chatPrefs, promptPreset: pr.record };
  const preset = pr && !pr.plain ? pr.preset : null;
  const clean = cm ? cm.clean : pr && pr.narrow ? presetClean(pr) : null;
  if (clean && isSpare) return null;
  const live = !clean;
  // 插件的每轮参数（ctx.claude.options，plugins/claude-tools.mjs）：模型 / 档位在这里就换（后面按换过的解析自定义模型），
  // env / settings / 子 agent / 附加目录 / 追加提示在组启动参数时合并，并进停放签名。不合法的模型 / 档位记日志、忽略。
  const pOpts = ctx.snap || clean ? null : await pluginOptions({ kind: 'chat', ctx, snap: null, message: message || '', sessionId: sessionId || null, source, model, effort });
  if (pOpts?.model) {
    if (CLAUDE_MODELS.has(pOpts.model) || isCustomModelId(pOpts.model)) model = pOpts.model;
    else console.warn('[plugins] ' + pOpts.by.join(',') + ' 给的模型「' + pOpts.model + '」不认识，忽略');
  }
  if (pOpts?.effort) {
    if (CLAUDE_EFFORTS.has(pOpts.effort) || isCustomModelId(model)) effort = pOpts.effort;
    else console.warn('[plugins] ' + pOpts.by.join(',') + ' 给的档位「' + pOpts.effort + '」不认识，忽略');
  }
  markTurn(req, 'pre');
  if (isSpare && !partsOnly && (snap || ctx.sandbox || ctx.kind !== 'admin' || sessionId || !SPARE_MS)) return null;
  // 自定义 API（runtime/claude-providers*.mjs）：主机管理员与成员各用各的注册表（成员自带 Key，2026-10-27）；插件沙箱不给。
  // 服务 / 模型被删或停用就直说，不悄悄换成别的模型。
  const cpOwner = snap ? null : customOwner(ctx);
  const custom = isCustomModelId(model) && cpOwner ? resolveCustomModel(model, cpOwner) : null;
  // 用的是不是这个人自己的 Key：成员用管理员共享的服务时 custom.provider 是管理员那份（owner = 管理员），花的是管理员的钱，
  // 照常过额度闸门、记轮数（runtime/claude-providers.mjs 文件头）
  const ownKey = !!custom && (custom.provider.owner || cpOwner) === cpOwner;
  if (isCustomModelId(model) && !custom) {
    if (isSpare || !res) return null;
    writeSseHeaders(res);
    genWrite(res, { type: 'error', kind: 'model', title: '模型不可用', message: !cpOwner ? '此处无法使用自定义 API' : customClosedReason(model, cpOwner) ? `${customClosedReason(model, cpOwner)}。可改用服务器提供的模型后重新发送。` : '该自定义模型已被删除或停用，请选择其他模型后重新发送。' });
    res.end();
    return null;
  }
  // 进沙箱的成员：这一轮用自己的 Claude 账号还是服主提供的（runtime/member-accounts.mjs）；别的身份为 null，照原来的路走
  //（服主不向成员提供订阅时，没进沙箱的成员也有值）
  const pick = custom || snap ? null : pickClaude(ctx, { model });
  if (pick?.side === 'none') {
    if (isSpare || !res) return null;
    writeSseHeaders(res);
    genWrite(res, { type: 'error', kind: 'auth', title: pick.title, hint: pick.message, message: pick.title + ' — ' + pick.message });
    res.end();
    return null;
  }
  // 花的是不是他自己的（自己的 Key 或自己登录的账号）：不占、不受服主的额度管
  const selfPaid = ownKey || pick?.side === 'own';
  // 自定义模型的推理强度 = 它自己档位表里的一档（设置 › Claude › 模型服务），走代理地址，不传给 CLI；不在表里的
  //（从官方模型带过来的 xhigh 之类）按没选算，代理用模型的默认档。Ultracode（动态工作流编排）第三方模型也有：
  // 和官方模型一样是独立勾选，主循环照所选档位跑，再加常驻工作流（见下面 effortOpts）。
  // 旧写法 effort:'ultracode'（那时它是档位表末尾追加的一档）= 模型自己最高的那档 + 工作流。
  const customEffort = !custom || !effort ? ''
    : legacyUltra ? customTopTier(custom.model)
    : (custom.model.efforts || []).some((t) => t.id === effort) ? effort : '';
  if (custom) noteNativeWindow(custom.model.id, custom.model.contextWindow);   // 用量面板按配置的真实窗口画
  // 5 小时限额「重置后自动继续」：这个会话又开跑了——人自己发的就作废等着的那次续跑（limit-resume.mjs）。
  // Auto-fix 唤醒轮（family origin 'ci'，pr-monitor.mjs）同样不算「人接手」。
  if (!isSpare && sessionId && !snap) noteLimitTurnStart(ctx.key, sessionId, { auto: !!limitResume || !!(family && family.origin && (family.origin.kind === 'ci' || family.origin.kind === 'idle-compact')) });
  // 提示缓存快过期时的自动压缩（runtime/claude-cache.mjs）：这个会话又开跑了，撤掉上一轮收尾时排的定时器
  if (!isSpare && sessionId && !snap) cancelClaudeIdleCompact(ctx.key, sessionId);
  // 会话派生与会话间消息（session-family.mjs）：family = 这一轮是服务端替别的会话发起的（派生 / 投递 / 唤醒）。
  // 真人发起的轮：把「连续自动续」清零、记下身份（以后唤醒这个会话要用），攒着没送出去的会话消息附在这条后面。
  // 新会话（派生的子会话）的 id 是预先定好的（SDK sessionId 选项），父子关系在它开跑前就已登记。
  family = family && family.origin ? family : null;
  // 在等网络恢复的会话又开跑了（net-resume.mjs）：真人接手就作废；别的会话把它叫醒的，这一轮连被中断的活一起接上。
  // 空闲压缩不算接手，条目照旧等着。
  // 所在工作组暂停着、又不是用户发起的：要在下面取走收件箱、接手断网续跑之前拦，不然扣着的消息跟着这一轮一起没了
  if (!isSpare && !snap && pausedTurn(ctx, sessionId, { family, auto: !!limitResume || restartResume > 0 || netResume > 0 })) {
    writeSseHeaders(res);
    refusePaused({ ctx, sessionId, family, limitResume, restartResume, netResume }, res);
    return null;
  }
  if (!isSpare && sessionId && !snap && !(family && family.origin.kind === 'idle-compact')) {
    const net = noteNetTurnStart(ctx.key, sessionId, { auto: !!limitResume || !!family, own: netResume > 0, quiet: !!limitResume, family });
    if (net.gone) {
      writeSseHeaders(res);
      genWrite(res, { type: 'error', kind: 'busy', title: '自动继续已取消', message: '该会话已停止，自动继续的消息未发送。' });
      res.end();
      return null;
    }
    family = net.family;
    if (net.note) message = message ? message + '\n\n' + net.note : net.note;
  }
  // 各项工具的开关先过插件（设置 › 扩展 › 功能扩展；插件系统没启动时恒开 = 老行为，见 plugins/state.mjs）。
  const sessionsOn = live && pluginOn('session-tools') && !snap && (ctx.kind === 'admin' || !!ctx.shell);
  // 项目对话（运行档位 › 项目，runtime/project-mode.mjs）：协调者只派活。讨论串靠会话工具开，没有会话工具就不成立，按普通会话跑。
  // 新会话由请求带来（chat 路由只收新会话、不收派生的子会话），续聊按 chat-prefs 记的形态。
  const projectShape = sessionsOn && (sessionId ? isProjectSession(ctx, sessionId) : shape === 'project' && !(family && family.origin && family.origin.kind !== 'routine'));
  // 讨论串 = 项目对话的子会话：追加段换成讨论串版（familyLink 在下面 appendText 里也要用）
  const ownLink = sessionsOn ? familyLink(ctx, sessionId || (family && family.newSessionId) || null) : null;
  // 父会话是别家 agent（dimensio / Antigravity / Codex …）的子会话不算讨论串：项目对话只能是 Claude 会话
  const inProject = !!ownLink && (!ownLink.parentAgent || ownLink.parentAgent === 'claude') && isProjectSession(ctx, ownLink.parent);
  // bridge 本身的项目手册 + 操作（mcp/bridge-tools.mjs，取代旧全局助手）：登录身份都给，插件沙箱不给。
  const bridgeOn = live && pluginOn('agent-api') && !snap && (ctx.kind === 'admin' || ctx.kind === 'user');
  const searchPolicy = live && !snap ? claudeSearchPolicy({ isCustom: !!custom, callerKind: ctx.kind }) : null;
  const searchMcpOn = !!(searchPolicy && searchPolicy.active && searchPolicy.mode === 'mcp');
  // 内嵌图表：没有主机能力，登录身份都给；插件沙箱 / 悬浮胶囊 / 只认文本的管理台代聊（plain）不挂，
  // 其余看设置「对话内交互图表」。出图平台（手机 App 或窄屏网页按 mobile）不在这里定：read_me 每次调用按本轮的
  // run.turnClient 现取（options.mjs），不进停放签名——同一会话手机、电脑换着发，图表按发这条的那端出，CLI 照样接着用。
  const vizOn = live && pluginOn('visualize') && vizOnFor(ctx, { source, plain });
  // 本轮客户端形态（手机 App / 窄屏网页）：开跑时挂到 run.turnClient，接手停放 / 预热 / 挂起的 CLI 与插话时换成那条的
  //（turn-ledger.setTurnOrigin）。手机文件工具与出图平台每次调用现读，它不进签名。
  const turnClient = { phone: fromPhone === true, narrow: narrow === true };
  const ownSid = sessionId || (family && family.newSessionId) || null;
  // 权限模式（runtime/permissions.mjs）：每轮显式传。permissionPolicy 'host' = 无人值守（管理台代聊），固定 default + 宿主放行。
  // 模式本身不进停放复用签名（接管停放 / 预热的 CLI 时 setPermissionMode 对齐）；启动期才定的 allowSkip / 策略进签名。
  const permPolicy = permissionPolicy === 'host' ? 'host' : 'interactive';
  const turnPerm = resolveTurnMode(ctx, {
    sessionId, requested: permissionMode, policy: permPolicy,
    // 派生的子会话（新开 / 分叉）继承父会话的模式；会话自己记过的优先（resolveTurnMode 先看会话记忆）
    inheritFrom: family && family.origin && family.origin.kind === 'spawn' && Array.isArray(family.origin.from) ? family.origin.from[0] : null,
    // 第三方模型够不着自动模式（安全检查只在官方接口上跑）：这一轮按退路跑，会话记着的「自动」不动
    autoBlock: autoBlockFor(custom),
  });
  const allowSkip = permPolicy !== 'host' && allowSkipFor(ctx);
  if (!isSpare && !snap) {
    if (!family) rememberReplay(ctx, limitReplay);
    // 已归档的会话（bridge 归档 / 跟随 Desktop）被真人接着用了：取消归档（自动续跑与派生唤醒不算）
    if (!family && !limitResume && sessionId) unarchiveOnTurn(ctx, sessionId);
    if (sessionId) {
      const held = familyTurnStart(ctx, sessionId, family, limitReplay, { auto: !!limitResume });
      if (held) message = message ? message + '\n\n' + held : held;
    }
    watchTurn(ctx, 'claude', ownSid);
    // 拉取请求：真人发话 → Auto-fix 连续唤醒计数清零、刷新唤醒用的身份（新会话也记一份身份：它可能接管预热的 CLI）
    notePrTurnStart(ctx, sessionId, { auto: !!family || !!limitResume, replay: limitReplay });
  }
  // 设置项（runtime/claude-turn-settings.mjs）：输入建议 / 压缩点以服务端设置为准，老客户端请求体兜底
  const ts = turnSettings(ctx, { suggest, sessionId: ownSid, outputStyle: chatPrefs && chatPrefs.outputStyle });
  const wantSuggest = ts.suggest;
  // Ultracode = 常驻动态工作流编排（Workflow 工具会派一群子 agent，成本倍增器）。插件沙箱 /
  // 无 shell 的沙箱用户不给：只关 Ultracode，档位照旧。
  if (ultracode && (snap || clean || (ctx.sandbox && !ctx.shell))) ultracode = false;
  // 成员的高消耗功能（开源路线 S2-6，控制台「额度与注册」）：没给成员开放的 fast 不开、Ultracode 关掉（档位照旧）、
  // 不跑 1M 上下文（见下面 effModel）。管理员、服务账号、管理员代发的轮不受限（runtime/quota.mjs memberRules）。
  // 那几个开关是替号池省的，花他自己的就不关；同时跑几轮是这台机器的事，照旧按策略
  const memberCaps = { ...memberRules(ctx), ...(selfPaid && billingUser(ctx) ? { fast: true, ultracode: true, ctx1m: true } : {}) };
  // 速度档（12-12）：speed = 想要的档（'standard' | 'fast' | 'ultrafast'），没给时老写法 fast: true 当作 'fast'；fast 从此只是「不是 Standard」。
  // 实际生效的档按型号算：官方 Claude / 官方 Anthropic 服务只有 Fast（想要 Ultrafast 也按 Fast），OpenAI 服务按型号的 speeds（下面 customSpeed）
  speed = normSpeed(speed, fast);
  if (!memberCaps.fast) speed = 'standard';
  fast = speed !== 'standard';
  if (ultracode && !memberCaps.ultracode) ultracode = false;
  const modelFor = (m) => (memberCaps.ctx1m ? to1M(m) : String(m || '').replace(/\[1m\]$/i, '') || m);
  // 这一轮记到谁的账上：注册用户本人（含管理员代他发的）；管理员自己不记（runtime/quota.mjs billingUser）
  const billTo = billingUser(ctx);
  const wantUltracode = !!ultracode;
  // 手机能力按【发起客户端】分流（fromPhone 由 chat 路由判定：apk WebView / 原生胶囊）——
  // 电脑网页端发起的轮以前也全量注入，Claude 会误宣称能操作手机/读手机文件（实测投诉）。
  //  · 手机文件（PHONE_FS）：phone_cmd 走本轮 SSE、由【发起设备】原生执行——发起方不是
  //    手机 App 就物理不可用，只在 fromPhone 时注入。
  //  · 手机操控（PHONE_CONTROL）：走手机前台服务的独立长轮询、与聊天客户端无关。手机 App
  //    发起时维持「开关开就注入」（离线时工具自答「未连接」引导开启，实测比凭空否认友好）；
  //    网页发起时只在操控服务【当前在线】才注入——在线=真能操控（跨设备是真实能力），
  //    离线再注入就变回「误以为能操作手机」。插件沙箱一律不给。
  // 两个开关原是 config.json 的 phoneFs / phoneControl，现在是插件「手机文件」与「手机操控」（后者的「给 Claude 工具」配置项）。
  // 12-04 起两组都粘在会话上（runtime/chat-prefs.mjs phoneToolsFor）：这个会话里挂上过一次，之后每轮照挂，不再逐条按发起端判——
  // 工具集与下面的手机段都进停放签名，逐条判的话同一会话手机、电脑换着发就来回冷起、整段提示缓存重写。
  // 前面那些可用性闸门（插件关了 / 净室 / 插件沙箱）照样先判，粘住的只是「发自哪台设备」这一条。
  // 粘住以后从电脑发的那一轮：手机文件工具调用时直接回「这条不是从手机 App 发的」（mcp/phone-tools.mjs 按 run.turnClient 现判），
  // 手机操控离线时照旧回「未连接」。记账在开跑时（turn-ledger.recordPhoneTools），新会话等 init 拿到 id。
  const phoneFsAvail = pluginOr('phone-files', PHONE_FS);
  const phoneCtlAvail = pluginOr('phone-control', PHONE_CONTROL) && (pluginConfig('phone-control')?.tools ?? PHONE_CONTROL);
  const sticky = live && !snap && ownSid ? phoneToolsFor(ctx, ownSid) : {};
  const phoneFsOn = live && phoneFsAvail && !snap && (fromPhone === true || !!sticky.fs);
  const phoneControlOn = live && phoneCtlAvail && !snap && (fromPhone === true || !!sticky.ctl || isControlOnline(ctx.key));
  // 浏览器手眼：admin/Pro 拿全量（ctx.shell）；普通 user 无（headless 浏览器可达内网，
  // 属主机能力）。按工作空间共享实例，面板实时同屏。
  const browserOn = live && pluginOn('browser') && !!ctx.shell;
  // 共享终端手眼：与右侧「终端」面板同一 PTY（人机同座）。shell 身份（admin/Pro）专属，
  // 插件沙箱绝不给（它就是个 shell）。
  const termOn = live && pluginOn('terminal') && !!ctx.shell && !snap;
  // 工作区协同（视图感知/预览下发/move/截图/草稿）：登录身份都给（无 shell 的普通 user
  // 也有文件面板与预览，move 正好补上他们没有 Bash 的缺口）；插件沙箱不给——它的轮没有人开着界面。
  const wsToolsOn = live && pluginOn('workspace-tools') && !snap;
  // 用户的电脑（mcp__device__*，对标官方「云会话连接本机」）：账号下登记过设备（桌面客户端登录即登记）
  // 且这个会话没设成「不连接」就注入。默认目标 = 会话连接的设备（设备芯片 / devices(use)）；新会话没选过时，
  // 从哪台桌面客户端发起就连哪台。设备离线 / 档位不够，工具自己回可读的错——能不能真操作由设备侧硬拦。
  // 插件沙箱不给。设备只归主人用，沙箱用户操作的是他自己的电脑，不涉及主机。
  // 管理员代某人发的轮（ctx.actor 是主机身份）不挂那个人的电脑（开源路线 S2-7）。
  const deviceOk = live && !snap && devicesEnabled() && (ctx.kind === 'admin' || (ctx.kind === 'user' && ctx.actor !== 'admin'));
  const myDevices = deviceOk ? ownDevices(ctx) : [];
  const originPc = fromComputer && myDevices.some((d) => d.id === fromComputer) ? fromComputer : '';
  const storedLink = ownSid ? deviceLinkFor(ctx, ownSid) : null;
  // 新会话：请求带来的选择（芯片）> 发起的这台桌面客户端；随 chatPrefs 在 init 拿到会话 id 时落盘。
  if (deviceOk && !storedLink && !ownSid && chatPrefs && !chatPrefs.computer && originPc) chatPrefs = { ...chatPrefs, computer: originPc };
  // 老会话第一次从桌面客户端发话（以前没连过）：连上这台，之后从手机接着聊也还是它。
  if (deviceOk && ownSid && !storedLink && originPc) { try { setDeviceLink(ctx, ownSid, originPc); } catch {} }
  const turnLink = storedLink || (chatPrefs && chatPrefs.computer) || originPc || '';
  // 这条消息引用了电脑上的文件夹（device://）：会话设成「不连接」也照样给工具——不给就读不到；工具按标注里的 device 指名，不改会话连接。
  const deviceOn = deviceOk && myDevices.length > 0 && (turnLink !== 'none' || (attachments || []).some(isDeviceRef));
  // Claude in Chrome（主机管理员真实的 Edge + 全部登录态）：只给主机 admin
  //（ctx.shell、非沙箱）。Pro 虽有 shell 但属沙箱身份，不给。
  const chromeOn = live && CLAUDE_IN_CHROME && pluginOn('edge') && !snap && !ctx.sandbox && !!ctx.shell;
  // 拆分模式：Chrome 工具走专用登录目录的独立子进程，推理照走号池（见 chromeSplitServer）。
  const chromeSplit = chromeOn ? chromeSplitServer() : null;
  // 扩展中心（设置→个性化→扩展）：托管技能聚合成本地 plugin、插件按目录、连接器并入
  // mcpServers。管理员自用的那一套只注入 admin 非沙箱会话（扩展可带任意脚本/凭据）；管理员「全服统一」
  // 加装的那一套也注入注册用户（沙箱）。插件沙箱两样都没有。每轮现读注册表，改动下一条消息即生效。
  const ext = claudeExtensionsFor(ctx, { snap: snap || !!clean });   // 净室轮：同插件沙箱，什么都不给
  if (ctx.kind === 'user' && !snap && live) ext.plugins.push(...memberClaudePlugins(ctx.user));   // 成员自己添加的技能（mine:<名>）
  // 拉取请求（mcp__pr__* + 流里认 PR）：gh 令牌是主机本人的 GitHub 账号——与 remotePc 同一道门（pr-monitor.prCapable）。
  const prOn = live && pluginOn('pr') && !snap && prCapable(ctx);
  // 反提示：全局开关开着但本轮没注入时，明确告诉 Claude「这轮没有」——旧会话 transcript
  // 里可能有成功的 mcp__phone__* 调用记录，不说清它会照着历史声称/重试这些不存在的工具。
  // 只讲工具有没有、怎样才有，不报「这条消息从哪个客户端发来」——发送端由 devices 工具现查（runtime/client-origins.mjs）。
  // 11-26 精简：一句话说清哪组没有、怎样才有。手机操控开着时不再说「不要声称能操作手机」（与同一提示里的手机操控段自相矛盾）。
  const fsOff = phoneFsAvail && !phoneFsOn, ctlOff = phoneCtlAvail && !phoneControlOn;
  const noPhoneNudge = (live && !snap && (fsOff || ctlOff))
    ? '\n\n[手机工具] 本轮没有'
      + [fsOff ? '手机文件（mcp__phone__*，只在从手机 App 发消息时才有）' : '', ctlOff ? '手机操控（mcp__phoneControl__*，手机端操控服务不在线）' : ''].filter(Boolean).join('和')
      + '，对话历史里用过也一样。'
      + (ctlOff ? '不要声称能操作用户的手机；要操作手机，请用户在手机 App 设置里开启「手机操控」服务。' : '')
      + (fsOff ? '要读写手机里的文件，请用户改在手机 App 里发起对话。' : '')
    : '';
  // 插件的消息改写（ctx.claude.input）：只改发给 Claude 的那份，界面与转录前的用户原话不变
  // 净室轮只问模式所属插件（它可以把附件里的文本展开进消息——净室里多半没有 Read 工具）
  let pIn = isSpare || snap ? null : await pluginInput({ kind: 'chat', ctx, snap: null, sessionId: sessionId || null, source, ...(viaAgent ? { via: viaAgent } : {}), ...(clean ? { mode: clean.shape, pluginScope: clean.owner } : {}) }, { message, attachments });
  if (preset && preset.attach && !isSpare) pIn = await expandAttachments(ctx.cwd, pIn ? pIn.message : message, pIn ? pIn.attachments : attachments);
  const { prompt, imageBlocks } = composeTurnPrompt(pIn ? pIn.message : message, pIn ? pIn.attachments : attachments);
  // 恒流式输入 + gate 挂流（见 makeTurnInput 注释）：release 在读循环收轮/finally 时调。
  // 真人发起的这一轮（不是服务端替别的会话 / 定时任务 / 自动续跑开的）第一条标 origin human，见 turn-input.mjs 的 whoFields
  const turnInput = makeTurnInput(prompt, imageBlocks, isSpare, !family && !limitResume ? 'human' : null);

  // 1M 默认开启（2026-07-12）：支持 [1m] 的模型一律直跑 1M 兄弟档——200k 以下按标准价
  // 计费，超了正好要大窗口，没有理由再走「近顶才升档」的旧 latch。picker 只见裸 id。
  const effModel = custom ? custom.model.id : modelFor(model);   // 自定义模型：直接用服务里的真实型号；成员没开放 1M 时用裸 id

  // ---- 启动参数（一律在这里算好：既喂给 query，也拼成 warmSig 判断停放的 CLI 能不能接着用）----
  // 子 agent 调用策略（设置 › Claude › 对话 › 子 agent 调用策略，dispatch-policy.mjs）：总开关关着 = 完全走 Claude Code 原生——
  // 不拼调度提示、不挂上游代理路由、start_session 不解析 auto:<档>。开着时按范围：workflow = 动态工作流开着（设置项或 Ultracode）的轮里
  // Workflow 脚本的 agent()；subagent = Agent 工具（不要求动态工作流）；session = start_session 的 auto:<档>（会话那段补一句）。
  // 第三方模型清单按身份各一份（自己的服务 + 管理员共享的）。官方订阅会话有可派的第三方模型、且 workflow 范围管着这一轮时，CLI 也经本机上游代理
  //（claude-upstream.mjs，地址带这个身份的令牌）：工作流 agent() 写第三方模型名 / auto:<档> 的请求按策略改写，其余照旧去 Anthropic。
  // 不调用非 Claude 模型时也照挂：auto:<档> 的改写要经过它（清单按原样算，不按开关过滤）。
  // 策略文本进 appendText → 进 warmSig：改了策略，下一条消息冷起生效。
  let policy = null;
  if (!snap && live) {
    try { policy = policyFor(ctx); } catch (e) { console.error('[claude] 读不出子 agent 调用策略，这一轮按原生调用：', e?.message || e); }
  }
  if (cpOwner) notePolicyOwner(cpOwner, ctx);   // 上游代理 / 自定义 API 代理改写 auto:<档> 时按 owner 找回这份策略
  const customSmall = custom && custom.provider.fastModel && custom.provider.models.some((m) => m.id === custom.provider.fastModel && m.enabled && m.kind !== 'other') ? custom.provider.fastModel : custom && custom.model.id;
  const workflowOn = !snap && live && (!!ts.sdk.enableWorkflows || wantUltracode);
  const dsc = dispatchScopes(policy, workflowOn);
  const catalog = cpOwner ? subagentModelCatalog(cpOwner) : [];
  const subRoute = dsc.workflow && !custom && cpOwner && catalog.length && await ensureClaudeUpstream() ? providerRouteToken(cpOwner) : null;
  const dispatchText = dispatchNudge({
    on: !snap && live, policy, workflowOn,
    custom: custom ? { main: custom.model.id, small: customSmall } : null,
    catalog, routed: !!subRoute, owner: cpOwner || undefined,
    lookup: bridgeOn,   // 有 bridge 工具：表外模型不逐个列，点名时用 dispatch.get 查
  });
  // 插件给 Claude 的工具与提示段（plugins/claude-tools.mjs）：工具合成各插件自己的 MCP server，提示段排在内置提示之后、
  // 子 agent 调度说明之前；sig 进下面的停放签名。这一轮的 gen 要等开跑才有（runClaudeChat 把取它的函数填进 lateGen）——工具被调用时它早已就绪。
  const lateGen = { get: null };
  // 净室轮只认模式所属插件：它的钩子照挂，常驻工具要模式回 ownTools 才挂（pluginScope，见 plugins/claude-tools.mjs）
  const plug = pluginClaudeTurn({ kind: 'chat', ctx, snap, getGen: () => lateGen.get(), fromPhone: fromPhone === true, narrow: narrow === true, source, message, sessionId: ownSid, ...(viaAgent ? { via: viaAgent } : {}), ...(clean ? { mode: clean.shape, pluginScope: clean.owner } : {}) }, null, { resident: !clean || clean.ownTools });
  // 项目对话：开讨论串默认不问（项目设置「开讨论串前先问我」才问）；讨论串的追加段接在子会话那段后面
  const projPolicy = projectShape ? (projectSettings(ctx).askFirst ? 'ask' : 'direct') : null;
  // 调用策略的「发起新会话」范围开着：start_session 的 model 参数说明里写 auto:<档>（sessionAuto → makeSessionsMcp 的 autoTiers），
  // 系统提示不再另拼一句。工具定义在 CLI 起来时就定了，所以它进 warmParts.switches，范围一变就冷起。
  const sessionAuto = sessionsOn && dsc.session;
  const sessionsPart = sessionsOn ? sessionsNudge(ctx, { peers: peersOn(ctx, snap), ...(projPolicy ? { policy: projPolicy } : {}) }) + childNudge(familyLink(ctx, ownSid), sessionPolicy(ctx)) + (inProject ? threadNudge(ownLink.parentTitle, projectContextFor(ctx, ownLink.parent)) : '') : '';
  // 跨 agent 协作说明（collab/instructions.mjs，四家同一份来源）：只在协作空间里非空，只随空间配置与能派给的几家变——
  // 进 appendText → 进 warmSig，协作空间一开一关、哪家 agent 开关，那个目录下的会话下一轮冷起一次（预期）
  let collabPart = '';
  // start_session 的 agent 参数（枚举 + 每家名字与特长）跟着登记表走，进下面的 warmParts.sessionTargets。
  // 特长（第 4 期）：协作空间里取 strengths.hintOf（用户改的 ‖ 驱动自带 ‖ 默认），同时交给会话工具的参数说明（sessionHints）；
  // 空间外仍是驱动自带的 hint（四家都没填 = 空）——空间外的参数说明与预热签名和以前逐字相同
  let sessionTargets = [];
  let sessionHints = null;
  // 这个会话所在的协作空间开着「先问我」（项目说明里「直接开」那一句据此改口，见 projectNudge 的 collabAsk）
  let collabAsk = false;
  if (sessionsOn) {
    // 子会话（别的会话派出来的组员）拿组员版：只讲汇报、信封真伪、再往下派的门槛（12-09；顶层会话不变）
    try { const t = collabBrief(ctx, { agent: 'claude', cwd: ctx.cwd || '', ...(ownLink ? { member: true } : {}) }); collabPart = t ? '\n\n' + t : ''; }
    catch (e) { console.warn('[claude] 拼协作说明出错，这一轮不带：', e?.message || e); }
    try {
      const list = spawnTargets(ctx).filter((d) => d.agent !== 'claude');
      if (collabPart) sessionHints = Object.fromEntries(list.map((d) => [d.agent, String(hintOf(ctx, d.agent) || '')]));
      sessionTargets = list.map((d) => [d.agent, String(d.label || ''), sessionHints ? sessionHints[d.agent] : String(d.hint || '')]);
    } catch (e) { console.warn('[claude] 取派活目标出错：', e?.message || e); }
    if (collabPart) { try { collabAsk = collabPolicy(ctx, ctx.cwd || '', 'claude').askFirst === true; } catch {} }
  }
  // 共用记忆（协作第 5 期 M2，collab-memory.mjs）：协作空间里、记忆目录钉住了才 on——settings 里多 autoMemoryDirectory、
  // append 在协作说明之后多一段规矩、options.mjs 挂写入回执钩子（目录在工作目录外时管理员再补 additionalDirectories）。
  // 空间外 / 没钉住 / 净室 / 插件沙箱：OFF，这三样都和以前逐字相同。开工（不是预热）时在旁路建目录与骨架索引
  // 子会话的规矩段是组员版指针（MEMORY.md 照旧只由 CLI 的自动记忆加载一次，bridge 不另注）
  const mem = claudeMemoryPlan(ctx, { cwd: ctx.cwd, snap, clean, member: !!ownLink });
  if (mem.on && !isSpare && !partsOnly) startClaudeMemory(ctx, mem.info);
  const memPart = mem.brief ? '\n\n' + mem.brief : '';
  // 调试模式（设置 › Claude › 调试）：排在系统提示最末，压过前面「专心做任务」的倾向
  const debugText = ts.debug && live ? debugNudge({ bridgeOn, dir: HARNESS_FEEDBACK_DIR }) : '';
  // 净室轮不用 append：系统提示词整段换成模式给的（options.mjs cleanQueryOptions），这里留空、模式提示词另进签名（warmParts.clean）
  // 按段排（append-parts.mjs）：拼出来与以前那条长表达式逐字相同，各段另留摘要，签名对不上时日志说得出是哪段变了。
  // 这里的每一段都不该按单条消息变（appendText 进签名，变了就冷起）：按消息内容匹配的手机经验已挪到 UserPromptSubmit 钩子
  //（hooks.mjs makePlaybookMentionHook，挂在 options.mjs），跟着那条用户消息走。
  const identity = custom ? customIdentityNudge(custom) : identityNudge(model);
  const pluginAppend = pOpts?.append.length ? '\n\n' + pOpts.append.join('\n\n') : '';
  const familyNudge = family && typeof family.nudge === 'string' ? family.nudge : '';
  // 主机自己的「怎么用这台 bridge」拆成几段：预设逐段开关靠段名，连起来和一整段时逐字相同
  const hostParts = ctx.sandbox ? [['host', USER_NUDGE + (ctx.shell ? '' : REGULAR_NUDGE) + mediaNudge(ctx)]] : [
    ['host', hostNudge(ctx)],
    ['media', mediaNudge(ctx)],
    ['hostTools', HOST_TOOLS_NUDGE + (phoneFsOn ? HOST_PHONE_PULL_NUDGE : '')],
    ['proc', HOST_PROC_NUDGE],
  ];
  let appendParts = clean ? (preset ? [['identity', identity], ['host', hostNudge(ctx)], ['deliver', deliverNudge(false)], ['family', familyNudge]] : []) : projectShape
    // 协调者的工具只剩看、问、派活：浏览器 / 终端 / 手机 / 设备这些工具的说明一概不拼（说了它也调不到），
    // 子 agent 调度说明也不拼——讨论串的模型、档位在【项目模式】段里按调用策略「发起新会话」范围讲（12-04 起不再定死）
    ? [
      ['identity', identity],
      ['host', ctx.sandbox ? USER_NUDGE + (ctx.shell ? '' : REGULAR_NUDGE) : hostNudge(ctx)],
      ['sessions', sessionsPart],
      ['collab', collabPart],
      ['collabMemory', memPart],
      ['project', projectNudge({ askFirst: projPolicy === 'ask', context: projectContextFor(ctx, ownSid), autoTiers: dsc.session, models: CAPABILITIES.claude.models, collabAsk })],
      ['pluginAppend', pluginAppend],
      ['family', familyNudge],
      ['debug', debugText],
    ]
    : [
      ['identity', identity],
      ...hostParts,
      ['browser', browserOn ? BROWSER_NUDGE : ''],
      ['chrome', chromeOn ? chromeNudge(chromeSplit ? CHROME_MCP_NAME : 'claude-in-chrome') : ''],
      ['terminal', termOn ? TERMINAL_NUDGE : ''],
      ['workspace', wsToolsOn ? WORKSPACE_NUDGE : ''],
      ['bridge', bridgeOn ? BRIDGE_NUDGE : ''],
      ['search', searchMcpOn ? SEARCH_NUDGE : ''],
      ['device', deviceOn ? deviceNudge() : ''],
      ['autoMode', autoModeNudge({ ctx, snap, custom })],
      ['deliver', deliverNudge(partsOnly !== 'narrow' && !snap && !!mediaNudge(ctx))],
      ['phoneFs', phoneFsOn ? PHONE_NUDGE : ''],
      // 经验库摘要只在 phone_learn 记了新 app / 新任务时变，不随消息变
      ['phoneControl', phoneControlOn ? PHONE_CONTROL_NUDGE + playbookSummary() : ''],
      ['noPhone', noPhoneNudge],
      ['research', research ? RESEARCH_NUDGE : ''],
      ['sessions', sessionsPart],
      ['collab', collabPart],
      ['collabMemory', memPart],
      ['pr', prOn ? prNudge(ctx, ownSid) : ''],
      ['plugins', plug.prompt],
      ['pluginAppend', pluginAppend],
      ['dispatch', dispatchText],
      ['family', familyNudge],
      ['debug', debugText],
    ];
  if (partsOnly) return { appendParts, effModel, custom, memoryOff: autoMemoryOff(ctx, ctx.cwd) };
  // 预设落到这一轮：说明按段筛、正文与附加内容拼好。工具收窄的整段进净室的系统提示词，其余接在说明后面或换成自定义提示词（options.mjs）
  let applied = null;
  if (preset) {
    applied = await applyPreset(ctx, { pr, parts: appendParts, cwd: ctx.cwd, model: effModel, memoryOff: autoMemoryOff(ctx, ctx.cwd) });
    if (applied.error) {
      if (isSpare || !res) return null;
      writeSseHeaders(res);
      genWrite(res, { type: 'error', kind: 'mode', title: '系统提示词准备失败', message: applied.error });
      res.end();
      return null;
    }
    if (clean) clean.systemPrompt = applied.systemPrompt;
    appendParts = clean || applied.systemPrompt !== null ? [] : [...filterParts(appendParts, preset), ...(applied.append ? [['preset', '\n\n' + applied.append]] : [])];
    if (!applied.kit) ext.plugins = [];
  }
  const appendText = joinParts(appendParts);
  const appendDigest = partsDigest(appendParts);
  // 号池智能路由（可选，默认关）：激活号已知用尽就先换号再开跑——必须在取 token / 算 warmSig 之前，
  // 换了号 token 变了，停放的旧 CLI 自然判 options changed 冷起。
  // 预热不换号：真消息来时若要换号，token 变了 warmSig 自然不一致、关掉冷起。
  const routed = isSpare || custom || !usesPool(pick) ? null : await routeBeforeQuery({ model });   // 自定义 API、成员自己的号、服主给的 API Key 不走号池
  markTurn(req, 'route');
  // 当前激活的 Claude 账号 token（+ 沙箱 configDir）现取现注——切账号即时生效。
  // 自定义 API：CLI 指向本机代理、去掉订阅 OAuth token（绝不发给第三方），后台小任务 / 子 agent 的模型也映射到这个服务。
  // 自定义服务填的是官方 api.anthropic.com + 自己的 Key：fast 由本机代理加 speed 与 beta 头（CLI 那套 settings.fastMode 点不亮，见 providerEngineEnv）
  const customFast = !!(fast && custom && customSupportsFast(custom.provider, custom.model));
  // 这一轮在自定义服务上实际生效的速度档：官方 Anthropic 服务能开 fast 的就是 Fast；OpenAI 服务（模型中心的官方 OpenAI）按型号的 speeds
  // 往下就近（想要 Ultrafast、型号只有 Fast → Fast）。代理按路径段 .f / .u 加 speed 与 beta 头，或把型号名拼成 @fast / @ultrafast
  const customSpeed = !custom ? 'standard' : customFast ? 'fast' : effectiveSpeed(speed, customSpeeds(custom.provider, custom.model));
  const engineEnv = custom
    ? await providerEngineEnv(claudeEngineEnv(ctx) || { ...process.env }, { provider: custom.provider, model: custom.model, effort: customEffort, fast: customFast, speed: customSpeed, owner: cpOwner })
    : await withSessionLogin(claudeEngineEnv(ctx, { route: subRoute, pick }), { ctx: snap ? null : ctx, sid: sessionId || '', model });
  markTurn(req, 'env');
  // 额度事件记回本轮启动时的那个号（号池下各号额度分槽，轮中切号不串）。
  const engineAcct = usesPool(pick) ? activeAccountId() : pick.acct;
  // 无缝换号 / 智能分派：CLI 走本机上游代理，一轮可能横跨几个号——额度事件 / 撞墙记到这个会话最近实际服务的号名下
  //（sid = 本轮会话 id，新会话 init 之后才有；智能分派下各会话各用各的号）。
  const seamless = usesPool(pick) && isUpstreamEnv(engineEnv);
  // 进沙箱的成员用服主的：由代理按请求签，哪个号签的按他名下的会话记（memberSid），认不出就是激活号
  const servedAcct = (sid) => (!pick ? seamless && lastServedAccount(sid) : usesPool(pick) && servedAccount(memberSid(pick.member, sid))) || engineAcct;
  // SDK usage 接口不走代理（CLI 拿 env 里自己那份凭据直连 OAuth 接口），读数归那份凭据的号。
  const usageAcct = (seamless && !pick && accountIdForToken(engineEnv.CLAUDE_CODE_OAUTH_TOKEN)) || engineAcct;
  // effort 原样传；Ultracode 不是 effort 取值，合成 settings {ultracode:true, enableWorkflows:true}
  //（Pro 计划 enableWorkflows 默认关，必须显式开）——两者独立，任意档位都能开 Ultracode（SDK 0.3.311 实测）。
  // settings 与 fast mode 合成【同一份】JSON 字面量（不是文件路径），不落盘、仅本轮生效。
  // 自定义模型：也给 CLI 一档 = 本轮档位换算成的官方档（levelForTier）。真正发出去的仍是代理按档位表写的值；
  // CLI 每个请求都带 output_config.effort，代理靠「是不是这一档」分辨主循环 / 继承的子 agent 与自己挑了档的子 agent（pickTarget）。
  const effortOpts = custom
    ? { ...claudeEffortOptions(null, wantUltracode), effort: levelForTier(custom.model, customEffort) }
    : claudeEffortOptions(effort, wantUltracode);
  // 安全栅门「会话暂停」（claude.ai 的 Paused 卡 / 官方 /code 的 refusal_fallback_prompt 对话框）：
  // switchModelsOnFlag=false + 声明 supportedDialogKinds 后，消息被拒时 CLI 不再自动切回退模型，而是
  // 发 request_user_dialog 停在原地等宿主回话（没声明 kind 则 fail-closed = 经典拒答直接收尾）。
  // 插件沙箱维持 CLI 默认的自动切换。设置「消息被拦时自动换模型」开着时也走自动切换（ts.pauseOnFlag=false）。
  const pauseOnFlag = ts.pauseOnFlag;
  // 自动压缩点（用量弹层滑块）→ 官方设置项 autoCompactWindow；没拖过也注整窗（CLI 新版的「自动」会砍到约 400K，见
  // ctx-usage.mjs compactPlan）。改了：活着的进程当场换（retune.mjs retuneCompact），停放 / 预热的那个另有 warmSig 不同 → 冷起。
  // 自定义模型：按它真实的上下文窗口算（CLI 不认识这个型号），设了压缩点就按比例。插件沙箱没有滑块，照样注整窗。
  const frac = snap ? undefined : ts.compactFrac;
  const compact = custom ? customCompactPlan(frac, custom.model.contextWindow) : compactPlan(frac, effModel);
  const sdkSettings = {
    // 自动模式安全检查看的 bridge 环境说明（agents/claude/auto-mode-rules.mjs）；排最前，插件与设置页的同名键照样说了算
    ...autoModeRules({ ctx, snap, custom, browserOn, deviceOn, phoneControlOn, termOn }),
    ...(compact.window ? { autoCompactWindow: compact.window } : {}),
    ...(fast && !custom && claudeSupportsFast(model) ? { fastMode: true } : {}),   // SDK 0.3.220 起 settings.fastMode 可点亮；仅支持的模型注入
    ...(pOpts ? pOpts.settings : {}),            // 插件的每轮 settings（排在设置页偏好之前：用户的设置、Ultracode 强制项照样说了算）
    ...ts.sdk,                                  // 设置页的偏好（含 switchModelsOnFlag:false）；排在 effort 之前——ultracode 仍强制开工作流
    ...(effortOpts.settings || {}),
    // 计划文件默认在 <CLAUDE_CONFIG_DIR>/plans——沙箱身份的 configDir 在工作目录外，会被自己的路径围栏拦死（计划卡是空的）。
    // 改到工作目录里（CLI 要求 plansDirectory 必须在项目根内）。
    ...(ctx.sandbox && !snap ? { plansDirectory: '.claude/plans' } : {}),
    // 跨会话消息入站闸（session-peers.mjs）：管理员按设置 accept / hold / refuse，其余身份一律 refuse。flag 层压过用户 / 项目设置。
    // 「跟随 Claude 默认」不写这个键：CLI 自己按权限模式判（绕过权限 / 对方模式不一致时扣留），显式 accept 会把这层保护压掉。
    ...(peerInbound(ctx, snap) ? { crossSessionInbound: peerInbound(ctx, snap) } : {}),
    // 共用记忆（协作空间里才有）：flag 层的 autoMemoryDirectory，压过用户自己的 local / project / user 设置；排最后，插件的每轮 settings 也盖不掉
    ...mem.settings,
    ...(applied ? applied.settings : {}),
  };
  // 停放 CLI 的复用判据：凡是只在 spawn 时定下、进程里改不了的东西都进来（插件沙箱不停放）。
  // ext 里有连接器凭据，只进哈希。
  // 路径按「同一个目录」比：新会话没选项目时 homeRoot 缺省（= cwd），续聊按 transcript 反查到默认项目后
  // homeRoot 显式等于 cwd——同一个地方，别因为写法不同把每段新对话的第二条消息都判成冷起。
  const normDir = (d) => { const r = path.resolve(String(d || '')); return process.platform === 'win32' ? r.toLowerCase() : r; };
  // 协调者补回的工具（完整工具名，CLI 不认服务前缀）：看 / 问 / 查 + 会话工具，挂了图表就带上图表
  // 协作空间里的项目对话（第 4 期 7.4）：白名单补 mcp__bridge__call（看板、组、调用台账都是 bridge 操作），由严格钩子按操作过滤
  //（collab-strict-hook.mjs）；空间外白名单不变。coordTools 进签名，协作空间开关本来就让它冷起
  const coordTools = projectShape ? coordinatorTools({ viz: vizOn ? VIZ_ALLOWED_TOOLS : [], bridge: !!collabPart && bridgeOn }) : null;
  // 各段单独留一份摘要：签名对不上时日志能说出是哪一段变了（否则「options changed」无从查起）。
  const warmParts = snap ? null : {
    where: [ctx.key, normDir(ctx.cwd), ctx.configDir || '', ctx.media || '', normDir(ctx.homeRoot || ctx.cwd)],
    model: [effModel || '', effortOpts], settings: sdkSettings, append: appendText, ext,
    // kind：服主给成员的那份认证的种类变了，占位凭据跟着换（member-accounts/placeholder.mjs），停放的不能接着用
    account: engineEnv ? [engineEnv.CLAUDE_CODE_OAUTH_TOKEN || '', engineEnv.CLAUDE_CONFIG_DIR || '', engineEnv.ANTHROPIC_BASE_URL || '', ...(pick?.kind ? [pick.kind] : [])] : null,
    // 发自哪台手机、出图平台不在这里：工具每次调用按本轮现取（12-04），进了签名同一会话换设备发就冷起
    switches: [!!ctx.sandbox, !!ctx.shell, !!ctx.allowStudio, phoneFsOn, phoneControlOn,
      browserOn, termOn, wsToolsOn, deviceOn, chromeOn, !!chromeSplit, wantSuggest, sessionsOn, vizOn, sessionAuto, searchMcpOn],
    perm: [permPolicy, allowSkip],
    // 管理员代他发的：进程里的工具绑着起它的那份身份（花不花得了他自己的 Key），两边不能互相接着用。本人的不加这一段
    ...(ranByAdmin(ctx) ? { lent: 1 } : {}),
    provider: custom ? providersRev(custom.provider.owner || cpOwner) : 0,   // 自定义 API：服务配置改了（输出上限 / 小任务模型 / 提示缓存这些 spawn 时定的 env）下一条冷起
    // 插件工具集（哪些插件、第几版代码、哪些工具）：CLI 起来时就定了，插件开关 / 重载后停放的 CLI 不能接着用。没有插件贡献时不加这一段，签名与插件化之前一致。
    ...(plug.sig.length ? { plugins: plug.sig } : {}),
    // 插件的每轮参数（env / 子 agent / 附加目录）：spawn 时定的，变了就冷起。没有时不加这一段
    ...(pOpts ? { pluginOpts: [pOpts.env, pOpts.agents, pOpts.additionalDirectories] } : {}),
    // 项目对话：协调者开关与工具白名单是 spawn 时的环境变量，普通会话的停放 CLI 不能接（反过来也不行）。普通会话不加这一段
    ...(coordTools ? { project: coordTools } : {}),
    // start_session 能开到哪几家（agent 参数的枚举与说明，mcp/session-tools.mjs，按协作驱动登记表）：工具定义在 CLI 起来时就定了，
    // 哪家 agent 开关后停放的 CLI 不能接着用。没有别家能派时不加这一段，签名与以前一致
    ...(sessionTargets.length ? { sessionTargets } : {}),
    // 运行模式（净室）：系统提示词与工具清单都是 spawn 时定的，变了（比如记忆改了）就冷起；普通会话不加这一段
    ...(clean ? { clean: [clean.shape, clean.systemPrompt, clean.tools, clean.ownTools] } : {}),
    // 手机操作员的步数上限写在子 agent 定义里，也是 spawn 时定的；默认值不加这一段
    ...(phoneControlOn && ts.operatorSteps !== CLAUDE_SETTING_BY_KEY.phoneOperatorMaxTurns.default ? { phoneOperator: ts.operatorSteps } : {}),
    // 系统提示词预设：与默认一样时不加这一段
    ...(applied ? { preset: applied.sig } : {}),
  };
  const warmDigest = warmParts && Object.fromEntries(Object.entries(warmParts).map(([k, v]) => [k, createHash('sha256').update(JSON.stringify(v ?? null)).digest('hex').slice(0, 16)]));
  const warmSig = snap ? '' : createHash('sha256').update(JSON.stringify(warmDigest)).digest('hex');
  // otherAppend：停放 / 预热条目记的追加提示分段摘要；给了就把 append 展开成 append(变了的段)，只进日志
  const sigDiff = (other, otherAppend) => (other && warmDigest ? Object.keys(warmDigest).filter((k) => other[k] !== warmDigest[k])
    .map((k) => (k === 'append' && otherAppend ? `append(${partsDiff(otherAppend, appendDigest).join('+') || '?'})` : k)).join('+') : '') || '?';
  return {
    message, sessionId, model, effort, fast, speed, customSpeed, chatPrefs, attachments, source, origin, autoRetry, limitReplay, limitResume, restartResume, netResume, ctx,
    family, snap, isSpare, pOpts, cpOwner, custom, ownKey, pick, selfPaid, customEffort, sessionsOn, sessionAuto, projectShape, ownLink, inProject, bridgeOn, searchMcpOn, vizOn, turnClient, ownSid,
    permPolicy, turnPerm, allowSkip, wantSuggest, memberCaps, modelFor, billTo, wantUltracode, phoneFsOn, phoneControlOn, operatorSteps: ts.operatorSteps, browserOn, termOn, wsToolsOn,
    turnLink, deviceOn, chromeOn, chromeSplit, ext, prOn, pIn, turnInput, effModel, compact, plug, projPolicy, appendText, appendDigest, routed, customFast, engineEnv, seamless,
    servedAcct, usageAcct, engineAcct, effortOpts, pauseOnFlag, sdkSettings, coordTools, warmDigest, warmSig, sigDiff, lateGen, clean, applied,
    // 协作空间里（协作说明非空）：options.mjs 据此挂严格模式钩子；sessionHints 给 start_session 的 agent 参数说明（空间外 null）
    collabOn: !!collabPart, sessionHints,
    // 这一轮用的哪套提示词预设（id@改动时间；不归预设管为空）：新对话的预计占用按它分开记（context-usage.mjs draftKeyOf）
    presetRef: presetRef(pr && pr.preset),
    // 共用记忆的安排（options.mjs 据 mem.on 挂写入回执钩子、据 mem.addDirs 补附加目录）
    mem,
    pageChat: !!pluginOrigin,
    background: !!background,
    viaAgent: viaAgent || '',
  };
}
