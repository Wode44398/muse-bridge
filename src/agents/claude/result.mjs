import { applySdkUsage, applyContext, limitNotice, classifyError } from '../../runtime/status.mjs';
import { limitsFrame } from './limits-frame.mjs';
import { applyEffort } from '../../runtime/ctx-usage.mjs';
import { autoContinueDefault } from '../../runtime/claude-turn-settings.mjs';
import { sessionPaths } from '../../runtime/paths.mjs';
import { addUsage, noteTurnStart } from '../../users.mjs';
import { boxed } from '../../runtime/member-box.mjs';
import { claudeRefused, ownGate, sideReason, takeLent } from '../../runtime/member-accounts.mjs';
import { noteTurnUsage } from '../../runtime/audit-log.mjs';
import { noteTurnSettled as noteLimitTurnSettled, noteLimitTurn } from '../../runtime/limit-resume.mjs';
import { findRetryAnchor, setPendingRewind } from '../claude-rewind.mjs';
import { reasonText, clearTermsHold } from '../../runtime/account-router.mjs';
import { isThinkingBlockError, emitThinkingError, customErrorCard } from './errors.mjs';
import { startupFailureCard, startupLimitKind, startupReason, poolLabel } from './startup-failure.mjs';
import { emitDone } from './turn-ledger.mjs';
import { noteNetOutcome, resultError } from './net-interrupt.mjs';
import { lastRealUserUuid } from './transcript.mjs';
import { liveBgTasks, bgPayload, bgDeadline, segmentEnded } from './bg-hold.mjs';
import { readContextUsage, usageSink } from './context-usage.mjs';

// result 帧：这一轮怎么定局。

// 幻影 result：CLI 在 resume 时替上一条命的孤儿后台任务「补一轮」时吐出的 result（SDK 0.3.257 实测
// 形状：origin:{kind:'task-notification'}、num_turns:0、duration_api_ms:0、is_error:false、result:''），
// 它出现在用户这轮的 init 之前，不是本轮的定局。判据=【零轮次空壳】：没走过 API（num_turns 0 且
// duration_api_ms 0）、没正文、没报错。
// ⚠ origin.kind 不能单独作准（2026-09-15 探针实测纠正）：悬停续轮——后台任务跑完、CLI 注入
// task-notification 把模型唤醒说完话——的那个【真】result 同样带 origin:{kind:'task-notification'}，
// 但 num_turns=1、正文齐全。按 origin 判会把「后台任务完成后的汇报」整轮当幻影丢掉。
export function isPhantomResult(msg) {
  if (!msg || msg.type !== 'result') return false;
  const hasText = msg.result != null && String(msg.result).trim() !== '';
  if (hasText || msg.is_error) return false;
  return msg.num_turns === 0 && !(msg.duration_api_ms > 0);
}

// SDK usage 控制接口（额度窗口/套餐）的节流时钟：进程级，10 分钟一次——那接口背后是
// api/oauth/usage，直连实测很容易 429。
let lastSdkUsageAt = 0;

// 见 result 分支：定局后、break 前经控制通道取本轮的上下文分布。8s 兜底——控制请求在
// 子进程异常退出时可能永不回，绝不能把收尾卡死。插件沙箱没有环形面板，跳过。
export async function captureContextUsage(run, rmsg) {
  const { snap, usageAcct } = run.plan;
  const sid = rmsg.session_id || run.gen.sessionId;
  if (!sid || snap) return;
  // 'full' 首次要逐类真打 count_tokens（10-25 实测 5.8s，之后有缓存 4ms）；这期间同会话的下一条在 fin-wait 里干等。
  // 它一喊（gen.hurry）就不等了：控制请求在 CLI 里与新一轮并发无碍（实测），结果晚到照样记账、推给界面。
  const HURRIED = Symbol('hurried'), LATE = Symbol('late');
  const apply = usageSink(run, sid);
  try {
    // 轮中先取的那份（seedContextUsage）还在路上就排在它后面：晚回来的旧数不能盖掉这一份
    const p = run.usageSeed ? run.usageSeed.p.then(() => readContextUsage(run)) : readContextUsage(run);
    const got = await Promise.race([
      p,
      new Promise((resolve) => setTimeout(() => resolve(LATE), 8000)),
      ...(run.finHurry ? [run.finHurry.then(() => HURRIED)] : []),
    ]);
    if (got === HURRIED) {
      console.log('[claude] next message waiting — context usage finishes in background');
      p.then(apply, () => {});
      return;   // 额度窗口也留给下一轮收尾
    }
    // 大上下文（几十万 token）首次逐类 count_tokens 可能超 8s：不再卡收尾，但晚到的结果照样记账
    //（以前直接丢掉 → 这个会话一直没有分布）。停放的 CLI 还活着，结果会到；进程已关就静默作罢。
    if (got === LATE) { console.log('[claude] context usage slow (>8s) — applying when it lands'); p.then(apply, () => {}); }
    else apply(got);
  } catch (e) {
    console.log('[claude] getContextUsage failed:', e && e.message);
  }
  // 额度窗口（= Claude Code /usage 的数据源）：五小时/每周之外还有按模型的每周桶
  //（Fable/Opus/Sonnet 单桶，服务端给了才有）与套餐类型。接口是实验性的，10 分钟一次、
  // 5s 兜底，失败只记日志——响应头那条路（无缝换号上游代理逐请求记；配了 overlay 用量来源时还有它）照常兜着。
  // 进沙箱的成员不问：手里不是占位令牌就是只能推理的长期令牌，那个接口都不认
  if (!run.plan.pick && Date.now() - lastSdkUsageAt > 600_000) {
    lastSdkUsageAt = Date.now();
    try {
      const u = await Promise.race([
        run.q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(),
        new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      if (u && u.rate_limits_available && applySdkUsage(u, usageAcct)) run.send(limitsFrame(run));
    } catch (e) {
      console.log('[claude] sdk usage failed:', e && e.message);
    }
  }
}

// effort 实况定局（仅 ultracode 轮）：Stop hook 回报档位（没有 ultracode 标记）；Ultracode 的真值是控制通道
// getSettings() 的 applied.ultracode——工作流没真开（Pro 计划默认关 / org policy 关 / CLAUDE_CODE_WORKFLOWS=false /
// 模型不支持）时它是 false，芯片就该老实褪掉紫色而不是说谎。
// 只能在 result 后、break 前调（同 getContextUsage）；3s 兜底，取不到就不回报 Ultracode（芯片按所选显示）。
export async function settleEffort(run) {
  const { ctx, snap, custom, customEffort, wantUltracode } = run.plan;
  if (!wantUltracode) return;
  const sid = run.gen.sessionId;
  if (!sid || snap) return;
  let level = run.hookLevel, uc;
  try {
    const st = await Promise.race([run.q.getSettings(), new Promise((resolve) => setTimeout(() => resolve(null), 3000))]);
    if (st && st.applied && typeof st.applied.ultracode === 'boolean') uc = st.applied.ultracode;
  } catch (e) {
    console.log('[claude] getSettings failed:', e && e.message);
  }
  // 自定义模型：hook 回的是 CLI 眼里的官方档位，换成代理实际发的那档（前端对自定义模型只看 ultracode）
  if (custom) level = customEffort || null;
  applyEffort(ctx.key, sid, level, uc);
  run.send({ type: 'effort', sessionId: sid, level, ...(uc !== undefined ? { ultracode: uc } : {}) });
}

// 幻影 result（09-13 复现定案）：resume 的 transcript 里若有【上一条命遗留的后台 shell 任务】
//（只有 "Command running in background with ID" 的 tool_result、没有完成记录——进程中途退出
// 的会话几乎必有），CLI 会先把那条孤儿 <task-notification> 当成一轮自己消化掉，并在【还没
// 开始处理我们这条提示词之前】就吐一个 result：origin.kind='task-notification'、num_turns=0、
// duration_api_ms=0、result=''，随后才发第二个 init 开始用户这轮。以前这里把它当本轮定局：
// done 发出、break → SDK 收尾杀掉 CLI，用户的「继续」刚写进 transcript 就被腰斩，永远等不到
// 回答（08-27 / 09-11 / 09-13 三次「说继续也不继续」同此病根）。这种 result 只记一笔、不定局。
// 例外：用户发的就是 /compact（本地命令，不调模型）——压缩完那个零轮次空壳就是本轮真正的结局，
// 不认的话要白等 30s 兜底才收轮。只在「本轮确实压缩过」时放行，别的形态照旧扣住。
// 返回 true = 是幻影 result，已扣住，循环接着读。
export function holdPhantomResult(run, msg) {
  if (isPhantomResult(msg) && !(run.compactCmd && run.compactSeen)) {
    console.log(`[claude] phantom result before the user turn (origin=${msg.origin && msg.origin.kind}) — ignored, waiting for the real turn`);
    // 兜底：万一判错（真轮就是空的），别让这轮无限挂着——30s 内没有任何后续消息就以它定局。
    clearTimeout(run.phantomTimer);
    run.phantomTimer = setTimeout(() => {
      if (run.doneEmitted) return;
      console.log('[claude] nothing followed the phantom result for 30s — finalizing with it');
      run.bgFinalized = true;
      emitDone(run, msg);
      try { run.abort.abort(); } catch {}
    }, 30_000);
    if (run.phantomTimer.unref) run.phantomTimer.unref();
    return true;
  }
  return false;
}

// 接力消息对账：result 的 user_message_uuids 就是这一轮消化掉的用户消息（SDK 0.3.280 实测带回我们给的 uuid）。
// 不回 uuid 的老 CLI：非通知来源的 result 当作答了最早那条——gen 已经换过就不能这么认，最早那条可能是刚接力进来的。
function settleAnswered(run, msg, gen) {
  const notified = !!msg.origin && msg.origin.kind === 'task-notification';
  if (notified) run.notifyOwed = false;   // 通知开的那一轮收了：欠的轮已还（见 bg-hold noteTaskNotification）
  const answered = Array.isArray(msg.user_message_uuids) ? msg.user_message_uuids : (msg.user_message_uuid ? [msg.user_message_uuid] : []);
  for (const u of answered) { run.awaitingUser.delete(u); run.gen.familyUnread?.delete(u); }
  if (!answered.length && run.awaitingUser.size && !notified && run.gen === gen) {
    run.awaitingUser.delete(run.awaitingUser.values().next().value);
  }
}

// gen = 这个 result 所属的那一轮（读锚点期间可能已经换成下一轮了）。
function billResult(run, msg, gen) {
  const { ctx, custom, selfPaid, modelFor, billTo, servedAcct } = run.plan;
  // Per-user usage accounting（admin 不记账）。花费按这个 CLI 进程上一次报的累计值取差（costMeter），
  // 不再把整段会话的累计花费每轮加一遍；tokens 本来就是这一轮的。
  if (billTo) {
    const u = msg.usage || {};
    let toks = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    let turnCost = run.costMeter.turnCost(msg.total_cost_usd);
    // 进沙箱的成员：花服主的（他的 Claude 账号、共享的第三方服务）已在门上按每个请求记过了（member-accounts/meter.mjs），这里只记「一轮」
    const box = boxed(ctx), lent = box ? takeLent(box, msg.session_id) : null;
    if (lent && !selfPaid) { toks = lent.tokens; turnCost = lent.costUsd; }
    // 他自己的（自己的 Key、自己登录的账号）不进额度账本。管理员共享的服务进账本，但第三方型号的价钱 CLI 算不准，花费记 0、只记轮数与 token
    if (!selfPaid) try { addUsage(billTo, lent ? {} : { tokens: toks, costUsd: custom ? 0 : turnCost }); } catch {}
    // 主对话是他自己的，子 agent 却用了服主共享的服务：这一轮也算花了服主的一轮
    else if (lent?.tokens && !gen.lentCounted) { gen.lentCounted = true; try { noteTurnStart(billTo); addUsage(billTo, {}); } catch {} }
    // 用量事件流（开源路线 C12，runtime/audit-log.mjs）：同一口径再落一条带维度的元数据——谁发的、归谁、记谁的账、
    // 哪个号、哪个模型。只追加写 _system/usage-events，不读、不影响额度与界面；是将来按组 / 按号分摊的底账。
    // 他自己的只记一个数：哪个账号、哪个服务、哪个模型都不写（这份记录是服主的）
    if (selfPaid) try { noteTurnUsage(ctx, { own: true, tokens: toks }); if (lent?.tokens) noteTurnUsage(ctx, { billTo, tokens: lent.tokens, cost: lent.costUsd, source: 'chat' }); } catch {}
    else try { noteTurnUsage(ctx, { billTo, accountId: custom ? '' : servedAcct(gen.sessionId), model: custom ? custom.model.id : modelFor(run.runModel), tokens: toks, cost: custom ? 0 : turnCost, source: ctx.actor && ctx.actor !== ctx.key ? 'proxy' : 'chat' }); } catch {}
  }
}

// 回滚锚点：把本轮用户消息的 transcript uuid 发给前端（用户气泡「回滚到此」入口用）。
// 插件沙箱没有回滚 UI，跳过这次文件读。事件进缓冲，attach 重放同样能重建。
// 读的时候读循环停着，控制口照样能进来：停止、挂起接力（换 gen）、插话。前两种这一轮已经收了；插话的那条是前端眼下
// 最近的用户气泡，锚点会挂到它上面。都不发。
export async function sendAnchor(run, msg) {
  const { ctx, snap } = run.plan;
  clearTimeout(run.interruptTimer);   // 软停止等的 result 已经到了：读得再久也不能让兜底把这一轮掐掉
  if (snap) return;
  const gen = run.gen, waiting = run.awaitingUser.size;
  const sp = sessionPaths(msg.session_id, ctx.cwd, ctx.configDir);
  const anchor = sp ? await lastRealUserUuid(sp.file) : null;
  if (!anchor || run.gen !== gen || run.awaitingUser.size > waiting) return;
  if (run.userStopped || run.bgFinalized || run.doneEmitted) return;
  run.send({ type: 'anchor', uuid: anchor, sessionId: msg.session_id });
}

// 处理 msg 时等了一下读盘，回来先问一句：它所属的那一轮（gen）是不是已经收了。
// 'stop' = 被停止或被看门狗定局，收尾；'next' = 被挂起接力换到下一轮，接着读；'' = 没变，照常往下走。
// 收了的那一轮只补与轮无关的账（已经记过的传 billed），判错、出卡、发帧一概不做——那些会落到新一轮头上。
export function overtaken(run, msg, gen, { billed = false } = {}) {
  const over = run.userStopped || run.bgFinalized;
  if (!over && run.gen === gen) return '';
  if (!billed) { settleAnswered(run, msg, gen); billResult(run, msg, gen); }
  if (over) return 'stop';
  // 这一段若在答别的会话发来的话，答复现在就交回去：那些调用已随接力转到新一轮，留到它收尾就会拿用户的答复去交差
  segmentEnded(run, msg, true);
  return 'next';
}

// result 一到先记的账：会话 id、接力消息对账、按人的用量、上下文与额度条。
export function noteResult(run, msg) {
  const { ctx } = run.plan;
  run.gen.sessionId = msg.session_id;
  clearTimeout(run.interruptTimer);   // 软停止等的就是这个 result；读锚点期间按的停止也在这里销掉
  settleAnswered(run, msg, run.gen);
  billResult(run, msg, run.gen);
  const ctxInfo = applyContext(msg.modelUsage, msg.session_id, run.lastMainUsage || msg.usage, ctx.key);
  if (ctxInfo) {
    run.send({ type: 'context', used: ctxInfo.used, total: ctxInfo.total, pct: ctxInfo.pct, sessionId: ctxInfo.sessionId, at: ctxInfo.at });
  }
  run.send(limitsFrame(run));
}

// 软停止等的那个 result 到了。返回 true = 还不收轮（接力消息没答完 / 转入挂起），false = 已发 done。
export function settleSoftStop(run, msg) {
  run.softStopping = false;
  // 软停止打断的这一轮：CLI 回 error_during_execution（is_error、无正文，e2e 实测）——这是用户要的
  //「停下」，不是故障，不发错误卡。后台任务还在就转入挂起（与正常收笔同一套），没有了就干净收尾。
  const clean = { ...msg, is_error: false, api_error_status: null, result: msg.is_error ? '' : (msg.result || '') };
  const live = liveBgTasks(run);
  console.log(`[claude] interrupted reply settled (${msg.subtype}) — ${live.length} background task(s) still running`);
  if (run.awaitingUser.size) { run.interimResult = clean; run.interimStirred = false; return true; }
  if (live.length) {
    run.heldResult = clean;
    run.heldBusy = false;
    if (!run.holdStartedAt) run.holdStartedAt = Date.now();
    run.send({ type: 'bg_hold', count: live.length, tasks: bgPayload(run, live), deadline: bgDeadline(run, live) });
    return true;
  }
  emitDone(run, clean);
  return false;
}

// 这个 result 算不算出错、撞的是哪种限额。
export function judgeResult(run, msg) {
  const { ctx, custom, model, pick } = run.plan;
  const apiStatus = typeof msg.api_error_status === 'number' ? msg.api_error_status : null;
  const errored = Boolean(msg.is_error) || (apiStatus != null && apiStatus >= 400) || run.authFailed || !!run.limitFrame;
  const hasText = msg.result && String(msg.result).trim();
  // 号池智能路由（可选，默认关——关着时 noteLimitHit 直接回 null，下面照旧）：撞额度墙（429 /
  // 本轮收到 rejected）或 token 失效 → 给发起这轮的号记冷却、换到可用号。换成了就由前端无缝接上：
  //   · 本轮什么都没产出（第一个请求就被拒）→ 'resend'：把失败那条从上下文分叉掉（下一轮
  //     resumeSessionAt 锚到它之前），前端撤掉这对气泡、用新号原样重发；
  //   · 已经干了一半 → 'continue'：上下文不动，前端用新号发一句「接着做」。
  // 只对声明了 autoRetry 的前端这么做；老 apk 收到的是普通错误卡（文案里写明已换号，手动重试即可）。
  // 自定义 API 不进这套：第三方的 401 / 429 跟官方号的额度、登录态无关（不冷却官方号、不弹官方限额卡、不挂自动续跑）
  // 启动就失败、原因落在号上（没同意新条款 / 组织登录结束）：同样记账换号（startup-failure.mjs startupLimitKind）
  // 断在门上（服主换了认证的种类、不再提供，或额度用完）：不是哪个号坏了，不记冷却，换个进程接着跑或说清楚
  const refused = errored ? claudeRefused(ctx, pick, { sid: msg.session_id || run.gen.sessionId, since: run.gen.startedAt, model }) : null;
  const limitKind = !errored || custom || refused || isThinkingBlockError(msg.result) ? ''
    : startupLimitKind(msg) || ((apiStatus === 429 || run.turnRejection || run.limitFrame) ? 'rate_limit'
      : (run.authFailed || apiStatus === 401) ? 'auth' : '');
  // 撞的是哪个限额、几点重置：合成回答带的 info 最准，其次本轮的 rejected 事件，再其次最近一次硬拒绝。
  const lim = limitKind === 'rate_limit' ? limitNotice((run.limitFrame && run.limitFrame.info) || run.turnRejection, run.limitFrame && run.limitFrame.text, { live: true }) : null;
  return { apiStatus, errored, hasText, limitKind, lim, refused };
}

// 换了号之后前端怎么接着跑（见 judgeResult 里的两种）。
function retryKind(run) {
  if (!run.plan.autoRetry) return '';
  return run.turnOut === 0 && !run.taskGuard.mainTools.size ? 'resend' : 'continue';
}

// 原样重发时从哪里分叉。要读转录，所以在 reportTurnError 之前单独算好：前端收到错误卡就重发，分叉点得先记下。
// 会话首条消息前面没有可锚的回答 → null：不分叉，原样重发（transcript 里会留一条重复的提问，无害）。
export async function findResendAnchor(run, msg) {
  const { ctx, snap } = run.plan;
  const sid = msg.session_id || run.gen.sessionId;
  // 启动就失败的轮，这条消息没进 transcript：最后那条用户消息是上一轮的，按它分叉会把上一轮整个丢掉
  if (retryKind(run) !== 'resend' || !sid || snap || startupReason(msg)) return null;
  const sp = sessionPaths(sid, ctx.cwd, ctx.configDir);
  const failedUuid = sp ? await lastRealUserUuid(sp.file) : null;
  return failedUuid ? findRetryAnchor(sp.file, failedUuid) : null;
}

// 出错的轮发哪张错误卡。resendAnchor 来自 findResendAnchor。返回 false = 没出错，按正常收轮走。
export function reportTurnError(run, msg, { apiStatus, errored, hasText, limitKind, lim, failover, refused, resendAnchor }) {
  const { model, ctx, snap, custom, ownKey, pick } = run.plan;
  const settledSid = msg.session_id || run.gen.sessionId;
  // 换了号、撞了限额、断在门上的各有自己的续法，不算断网
  if (errored) noteNetOutcome(run, msg, failover || lim || refused ? '' : msg.result || resultError(msg));
  if (errored && !snap && settledSid && !(lim && !failover)) noteLimitTurnSettled(ctx.key, settledSid);
  if (failover) {
    const retry = retryKind(run);
    if (retry === 'resend' && resendAnchor) setPendingRewind(settledSid, resendAnchor);
    const why = failover.crossed ? sideReason(failover.reason) : reasonText(failover.reason);
    // 成员：自己的号之间换，说得出是哪个；跨到另一边（他打开了那个开关），说清楚从谁的换到谁的
    const title = failover.changed ? refused.title : failover.crossed ? (failover.crossed === 'shared' ? `自己的账号不可用（${why}），已改用服务器账号` : `服务器账号不可用（${why}），已改用自己的账号「${failover.toLabel}」`)
      : run.showAccounts || failover.own ? `账号「${failover.fromLabel}」${why}，已自动切换到「${failover.toLabel}」` : '额度已用尽，已自动切换到账号池中的其他账号';
    const hint = retry === 'resend' ? '正在使用新账号重新发送此消息…' : retry === 'continue' ? '正在使用新账号继续…' : '请重试此消息，或发送「继续」以恢复执行。';
    console.log(`[claude] ${limitKind || 'refused'} on ${failover.fromLabel} → ${failover.toLabel}${retry ? ' (client ' + retry + ')' : ''}`);
    // 前端收到错误卡会立刻重发同一会话：让它等这个 CLI 退干净再冷起（同硬停止的 stopping 闸），
    // 一份 transcript 不许两个写入者。
    run.gen.stopping = run.procExited;
    run.send({ type: 'error', kind: failover.changed ? 'auth' : 'rate_limit', title, hint, resetsAt: 0, autoRetry: retry || undefined, changed: (refused && refused.kind !== 'quota') || undefined, message: title + '。' + hint });
  } else if (lim) {
    // 撞限额且没有别的号可换（号池路由关着 / 全员用尽）：官方 /code 页同款限额卡（Session limit reached /
    // Weekly limit reached）。CLI 那句英文原话不再当回答渲染——以前它要么顶替正文（零产出时），要么
    // 干了一半时直接被吞，这一轮看着像无声结束。limit 字段给新前端排版；title/hint/message 给老 apk 的错误框。
    // 5 小时限额另带自动续跑的状态（limit-resume.mjs：默认勾上，到点服务端自己发「接着做」）。
    const resume = !snap && settledSid && run.limitReplay
      ? noteLimitTurn(ctx.key, settledSid, { type: lim.type, resetsAt: lim.resetsAt, replay: run.limitReplay, defaultOn: autoContinueDefault(ctx), model })   // 撞墙时现读设置（停放复用的闭包里 ts 是首轮的值）
      : null;
    console.log(`[claude] usage limit reached (${lim.type || '?'}, resets ${lim.resetsAt ? new Date(lim.resetsAt).toISOString() : '?'})${resume && resume.armed ? ' — auto-continue armed' : ''}`);
    run.send({
      type: 'error', kind: 'rate_limit', title: lim.title, hint: lim.hint, resetsAt: lim.resetsAt,
      limit: { type: lim.type, resetsAt: lim.resetsAt, text: (run.limitFrame && run.limitFrame.text) || String(msg.result || '').trim() },
      resume, sessionId: settledSid || undefined,
      message: lim.title + ' — ' + lim.hint,
    });
  } else if (refused) {
    run.send({ type: 'error', kind: refused.kind, title: refused.title, hint: refused.message, resetsAt: 0, message: refused.title + ' — ' + refused.message });
  } else if (errored && isThinkingBlockError(msg.result)) {
    // SDK wrote dead thinking blocks mid tool-loop → the 400 came back AS the
    // result text. Don't render that raw error as the answer; clean + hint.
    emitThinkingError(run);
  } else if (errored && startupFailureCard(msg)) {
    // CLI 启动就失败（result 带 startup_failure_reason）：按原因说清楚，不落到「HTTP」这类通用卡。排在自定义 API 之前——
    // 会话找不到、工作目录没了这类跟用哪家模型无关。
    const own = pick?.side === 'own';
    const c = startupFailureCard(msg, { label: own ? pick.label : run.showAccounts ? poolLabel(run.plan.servedAcct(settledSid)) : '', own });
    run.send({ type: 'error', kind: c.kind, title: c.title, hint: c.hint, resetsAt: 0, message: c.title + ' — ' + c.hint });
  } else if (errored && pick && (limitKind === 'auth' || apiStatus === 401)) {
    // 进沙箱的成员：登录失效要他去的地方和服主不一样，按用的是谁的说
    const c = pick.side === 'own'
      ? { title: `自己的 Claude 账号「${pick.label}」登录已失效`, hint: '请在设置 › Claude Code › 账号中重新登录。' }
      : { title: '服务器的 Claude 账号无法使用', hint: ownGate(ctx).ok ? '请联系管理员，或在设置 › Claude Code › 账号中改用自己的账号。' : '请联系管理员，或改用模型服务中的模型。' };
    run.send({ type: 'error', kind: 'auth', title: c.title, hint: c.hint, resetsAt: 0, message: c.title + ' — ' + c.hint });
  } else if (errored && custom && (apiStatus != null || run.authFailed || run.limitFrame || !hasText)) {
    // 自定义 API 的错：代理已把上游的 404 / 401 / 403 / 非 JSON 改写成人话（claude-providers-proxy.mjs upstreamError），
    // CLI 把它包成「API Error: 400 {…}」——抠出那句人话，别按「Claude 登录失效」「额度已满」分类。
    const c = customErrorCard({ ...custom, lent: !ownKey }, msg.result, apiStatus);
    run.send({ type: 'error', kind: 'model', title: c.title, hint: c.hint, resetsAt: 0, message: c.title + ' — ' + c.hint });
  } else if (errored && (!hasText || run.authFailed || /^\s*(not logged in|invalid api key)/i.test(String(msg.result)))) {
    // 认证类错误哪怕带了文字（「Not logged in · Please run /login」）也不当回答渲染：
    // bridge 用户没有地方跑 /login，要给的是服务端该怎么配。
    // No usable text came back — surface a classified notice instead of an
    // empty bubble. 429 → rate limit, otherwise infer from the result text.
    const c = classifyError(msg.result || ('HTTP ' + (apiStatus || '')), apiStatus === 429 ? 'rate_limit' : run.authFailed ? 'authentication_failed' : '');
    run.send({ type: 'error', kind: c.kind, title: c.title, hint: c.hint, resetsAt: c.resetsAt || 0, message: c.hint ? (c.title + ' — ' + c.hint) : c.title });
  } else {
    // 这个号跑通了一轮：它的「待同意条款」标记作废（人已经去同意过了）
    if (!errored && !custom && !snap) clearTermsHold(run.plan.servedAcct(settledSid));
    return false;
  }
  return true;
}
