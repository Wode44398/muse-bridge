// 挂在 gen 上的控制口：停后台任务、软停 / 硬停、挂起接力、插话与撤回。

import { takeUnanswered } from '../../runtime/session-family.mjs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { startMultiHeartbeat } from '../../runtime/sse.mjs';
import { takeSide } from './side.mjs';
import { genEmit, tryStartGen, genWrite, genSubscribe } from '../../runtime/gen.mjs';
import { makeRetractLedger } from '../../runtime/retract-ledger.mjs';
import { noteTurnStart } from '../../users.mjs';
import { ranByAdmin } from '../../runtime/principal.mjs';
import { splitAttachments, toClientAtt } from '../../runtime/client-atts.mjs';
import { recordChatPrefs } from '../../runtime/chat-prefs.mjs';
import { isCustomModelId } from '../../runtime/claude-providers.mjs';
import { stricterMode } from '../../runtime/permissions.mjs';
import { expandAttachments } from '../../runtime/claude-prompt.mjs';
import { closeTurn, emitDone, retireTurn, newGen, setTurnOrigin, announceStart } from './turn-ledger.mjs';
import { composeTurnPrompt } from './turn-input.mjs';
import { pluginTap } from './emit.mjs';
import { liveBgTasks, releaseHold, noteUserStop } from './bg-hold.mjs';
import { notePermMode } from './permission.mjs';
import { retuneRun, retuneCompact } from './retune.mjs';

// 单条停止后台任务（工作台任务面板的 ⏹）：控制请求 stop_task 走同一条活着的控制通道，
// 所以必须挂在这一轮的 gen 上（悬停期间通道正是活的，这也是能停的前提）。
// 停掉后 CLI 会发 background_tasks_changed + task_notification(stopped)，UI 照常收敛；
// 任务表清零后本轮按正常路径定局。
// opts.byUser：用户亲手停的（任务面板），记一笔——停空后不再干等续轮（bg-hold noteUserStop）。
async function stopTask(run, taskId, opts = {}) {
  if (!taskId || run.doneEmitted) return false;
  if (opts.byUser) noteUserStop(run, taskId);   // 先记再停：电平帧可能比控制请求的应答先到
  await run.q.stopTask(String(taskId));
  return true;
}

// 后台 shell / Monitor 的输出末尾（任务面板展开一条命令时轮询）：控制请求 get_task_output 走同一条通道。
// 返回 null = 通道不在或这一版 CLI 不认（调用方退回读输出文件）。CLI 正忙时控制请求也会排队，限时 4 秒，
// 免得面板的轮询把请求堆起来。
async function taskOutput(run, taskId) {
  if (!taskId || run.doneEmitted || run.abort.signal.aborted || typeof run.q.getTaskOutput !== 'function') return null;
  let timer;
  try {
    return await Promise.race([
      run.q.getTaskOutput(String(taskId)),
      new Promise((r) => { timer = setTimeout(() => r(null), 4000); }),
    ]);
  } finally { clearTimeout(timer); }
}

// 停止键（POST /api/stop 不带 release）：后台任务还活着时只打断【当前这一轮作答】——官方 Esc 同款，
// 声明了 perTaskStopAffordance 的 interrupt 放过后台任务（探针实测：打断后后台 shell 照跑到完成、
// 照常触发完成通知续轮）。打断后的 result 走正常路径：后台任务还在 → 这一轮转入挂起。
// 返回 false = 调用方照旧 abort 整个进程：没有后台任务、或已经在挂起（那时停止 = 用户要连后台一起停，
// 老客户端在挂起期仍显示停止键，保持它原来的语义）。
function interruptTurn(run) {
  if (run.doneEmitted || run.bgFinalized || run.turnClosed || run.heldResult || !liveBgTasks(run).length) return false;
  console.log('[claude] stop with live background task(s) — interrupting the current reply only');
  run.softStopping = true;
  run.q.interrupt().catch(() => {});
  clearTimeout(run.interruptTimer);
  run.interruptTimer = setTimeout(() => {
    if (run.heldResult || run.doneEmitted) return;
    console.log('[claude] no result 10s after interrupt — aborting the run');
    try { run.abort.abort(); } catch {}
  }, 10_000);
  if (run.interruptTimer.unref) run.interruptTimer.unref();
  return true;
}

// 硬停止（没有后台任务、或已在挂起）。以前直接 abort：Windows 上 SDK 关 CLI 是「关 stdin → 等 2s →
// 再等 5s → SIGKILL」，主循环要等进程退出才抛出，于是停止键按下后这一轮还「活」7 秒以上——
// /api/active 照样列着它，前端同步内核把刚停掉的轮重新挂回来接着转圈，最后收到一张
//「出错了 — Operation aborted」错误卡（09-29 维护者报）。
// 现在：界面侧当场收尾（interrupted 事件 + 台账结清，重放缓冲以它结尾），CLI 在后台退——
// 先 interrupt 让它停笔、写下中断标记（transcript 干净，续聊不受影响），出 result 即 break
// 走正常收尾；3s 没回音再 abort。挂起中则直接 abort（用户要连后台任务一起停）。
function hardStop(run) {
  if (run.userStopped) return true;
  run.userStopped = true;
  run.doneEmitted = true;
  clearTimeout(run.interruptTimer);
  console.log('[claude] user stop — turn settled now, CLI shutting down in background');
  if (!run.turnClosed) {
    genEmit(run.gen, { type: 'interrupted', sessionId: run.gen.sessionId || null });
    pluginTap(run, { type: 'interrupted', sessionId: run.gen.sessionId || null });
    run.gen.stopping = run.procExited;
    if (!run.gen.hurry) run.finHurry = new Promise((r) => { run.gen.hurry = r; });   // 下一条已经在等：收尾不再等上下文用量（seedLanded）
    closeTurn(run);
  }
  if (run.heldResult || run.bgFinalized) { try { run.abort.abort(); } catch {} return true; }
  run.q.interrupt().catch(() => {});
  const t = setTimeout(() => { try { run.abort.abort(); } catch {} }, 3000);
  if (t.unref) t.unref();
  return true;
}

// 档位与 Ultracode 的比较口径、同进程换模型 / 换档挪到 retune.mjs（父会话改子会话设置也用），这里转导出，老调用方不变
export { effortKey } from './retune.mjs';

// 挂起接力：挂起中（模型已停笔、后台任务在跑）同会话又来一条消息 → 上一轮按正常定局收尾
//（done + 附件卡、台账结清），新消息推进同一个 CLI 的输入流开新一轮；gen 换新，后台任务、
// 权限通道、封顶计时都原样延续。返回 false = 不接（这一轮并没在挂起），调用方照旧顶掉重开。
async function handoff(run, { res: nres, message: nmsg, attachments: natts, pin: npin, source: nsrc, model: nmodel, effortOpts: neff, pick: npick, chatPrefs: nprefs, origin: norigin, client: nclient, family: nfam, permMode: nmode, permPolicy: npolicy, lent: nlent, limitReplay: nreplay, auto: nauto }) {
  const { ctx, permPolicy, modelFor, billTo, selfPaid, turnInput } = run.plan;
  // 软停止刚打断这一轮、result 还没回（停止键 / 插话「立即打断」之后紧跟着发来的这条）：等它定局——
  // 转入挂起就照常接力（后台任务照跑），收尾了就回 false 走普通新一轮。以前这里直接回 false，
  // 调用方见上一轮没收尾就 abort，连后台任务一起杀掉。interruptTimer 10s 没 result 会 abort，这里多等一点。
  if (run.softStopping && !run.heldResult && !run.doneEmitted && !run.bgFinalized && !run.abort.signal.aborted) {
    const until = Date.now() + 11_000;
    while (run.softStopping && !run.heldResult && !run.doneEmitted && !run.bgFinalized && !run.abort.signal.aborted && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!run.heldResult || run.doneEmitted || run.bgFinalized || run.turnClosed || run.abort.signal.aborted) return false;
  // 权限策略不同不接（管理台代聊 = 宿主放行 / 用户自己发 = 弹卡）：停放复用靠 warmSig 分开，接力不过签名，要在这里拦。
  // 混用的后果：用户的这一轮全程宿主放行；或代聊把用户的会话模式改成 default、弹出控制台看不到的卡。
  // 回 'policy'（不是 false）：调用方据此回 busy，不能照「没在挂起」那样顶掉——顶掉会连后台任务一起杀掉。
  // 管理员代发的和他本人的也不接：这个进程里的工具绑着起它的那份身份
  if ((npolicy && npolicy !== permPolicy) || !!nlent !== ranByAdmin(ctx)) return 'policy';
  // 换到 / 换出自定义 API 的模型：env（地址 / 鉴权）是 spawn 时定的，同一进程里换不了——不接（回 'model'，调用方回 busy，
  // 不顶掉挂起的后台任务）；等这一轮收掉，下一条消息按新模型冷起。
  if (nmodel && nmodel !== run.runModel && (isCustomModelId(nmodel) || isCustomModelId(run.runModel))) return 'model';
  // 成员换了用谁的 Claude 账号（自己的 / 服主提供的，或自己的另一个），或者服主那份的种类变了：凭据是 spawn 时给的，同上不接——
  // 接了就等于替他悄悄用了另一边
  const on = run.plan.pick;
  if ((npick?.side || '') !== (on?.side || '') || (npick?.kind || '') !== (on?.kind || '') || (on?.side === 'own' && npick.acct !== on.acct)) return 'account';
  // 权限模式先切（上一轮还没动）：切不过去、而要的比进程眼下的更严格 → 不接（'mode'，调用方回 busy）——
  // 不能让这条消息在更宽松的旧模式下跑（以前失败只打一行日志就照推）。切向更宽松的失败照旧用当前模式跑。
  // 等控制请求这一下让出了执行权：另一条接力这时进来不能也往下走（两条一起把上一轮收掉）——回 'busy'
  if (run.handoffSwitching) return 'busy';
  if (nmode && nmode !== run.runPermMode && permPolicy !== 'host') {
    run.handoffSwitching = true;
    try {
      try { await run.q.setPermissionMode(nmode); notePermMode(run, nmode, 'user'); }
      catch (e) {
        console.log('[claude] handoff setPermissionMode failed:', e && e.message);
        if (stricterMode(nmode, run.runPermMode)) return 'mode';
      }
    } finally { run.handoffSwitching = false; }
    if (!run.heldResult || run.doneEmitted || run.bgFinalized || run.turnClosed || run.abort.signal.aborted) return false;   // 等控制请求期间这一轮收了
  }
  const uuid = randomUUID();
  const next = composeTurnPrompt(npin ? npin.message : nmsg, npin ? npin.attachments : (natts || []));   // 插件改写过的那份（ctx.claude.input）
  const prevResult = run.heldResult;
  run.heldResult = null;
  run.heldBusy = false;
  // 会话间消息里还没答复的（没读到，或正在答）：答复会落在新的一轮里，交给它收尾，旧轮不能替它们结案
  const carry = takeUnanswered(ctx, run.gen);
  run.gen.netOff = true;   // 新消息这就接着跑：上一段若断在网络上，不再另排自动续
  emitDone(run, prevResult);
  retireTurn(run);
  run.gen = newGen(run, nmsg, nsrc, run.gen.sessionId, natts);
  if (carry) Object.assign(run.gen, carry, nfam && nfam.origin ? {} : { familyCarried: true, userTouched: true });
  run.gen.family = nfam || null;
  run.gen.autoTurn = !!nauto;
  if (nfam && nfam.userTouched === true) run.gen.userTouched = true;   // 同 lifecycle.mjs seatTurn
  // 并发槽原样继承（旧轮刚让出），只守「同会话一个写入者」。
  const slot = tryStartGen(ctx.key, run.gen, { singleSession: true });
  if (!slot.ok) {
    genWrite(nres, { type: 'error', kind: 'busy', title: '会话正在启动', message: '该会话刚开始新一轮，请稍后重试。' });
    nres.end();
    run.bgFinalized = true;
    try { run.abort.abort(); } catch {}
    return true;
  }
  setTurnOrigin(run, norigin, nmsg, nclient);
  if (billTo && !selfPaid) { try { noteTurnStart(billTo); } catch {} }
  genSubscribe(run.gen, nres);
  armGen(run, run.gen);
  run.heartbeat = startMultiHeartbeat(run.gen.subscribers);
  // 每轮的计数与记账归零（后台任务表 / 任务门禁 / shell 封顶计时是整个进程的，不动）
  run.doneEmitted = false;
  run.interimResult = null;
  run.turnOut = 0; run.turnThink = 0;
  if (run.rate) run.rate.resetTurn();
  run.authFailed = false;
  run.turnRejection = null; run.limitFrame = null;
  run.compactAwait = ''; run.compactSeen = false;
  run.compactCmd = /^\s*\/compact(?:\s|$)/.test(String(nmsg || ''));
  run.hookLevel = null;
  run.ledger = makeRetractLedger();
  for (const k of Object.keys(run.streamBlocks)) delete run.streamBlocks[k];
  run.lastMsgAt = Date.now();
  run.awaitingUser.add(uuid);
  // 这一轮的请求身份换成接力进来的这条（清空上下文后执行 / 限额续跑 / 重启后自动继续重放用它）——
  // 先换再 announceStart：inflight 台账记的要是眼下这条请求
  if (nreplay) run.limitReplay = nreplay;
  announceStart(run);
  takeSide(run, npick);
  if (nprefs && run.gen.sessionId) { try { recordChatPrefs(ctx, run.gen.sessionId, nprefs); } catch {} }
  // 选择器换了模型 / 档位 / Ultracode：同一进程里 setModel + applyFlagSettings（fast 这类启动参数本轮沿用，下一次新开进程才生效）。
  // 档位以前一律沿用旧的，setModel 还会把档位重置成新模型的默认档——12-09 实例：一个常年挂着后台任务的会话，Fable·High 起的进程里
  // 切到 Opus 5.5，此后每条消息都接力进同一进程，API 请求一直是 Opus 的默认 medium（芯片只能点线标「实际 Medium」）。细节见 retune.mjs
  await retuneRun(run, nmodel, neff, 'handoff');
  // 自动压缩点同理：12-27 实例，压缩点改回默认后，挂着后台任务的会话每条消息都接力进旧进程，一直按旧窗口反复压缩
  await retuneCompact(run, 'handoff');
  if (run.userStopped || run.abort.signal.aborted) return true;   // 等控制请求期间点了停止：这条不再送进去（界面已按中断收尾）
  // 后台子 agent 还在等的审批卡：重发进新一轮的缓冲、待回答点重新亮（retireTurn 刚把旧轮的清掉）
  if (run.permGate) run.permGate.rehome();
  // 权限模式：这一轮要的与进程眼下的不同（会话里切过 / 绕过权限待生效）→ 先切再推消息
  if (nmode && permPolicy !== 'host') run.askedPermMode = nmode;   // 模式已在接力开头切过
  turnInput.push(next.prompt, next.imageBlocks, uuid, undefined, !(nfam && nfam.origin) && !nauto ? 'human' : null);
  console.log(`[claude] handoff — new message fed into the held run (${liveBgTasks(run).length} background task(s) keep running)`);
  return true;
}

// 插话（官方 Code 页：Claude 工作中按回车）：消息带 priority:'next' 推进【正在跑的】这一轮，
// CLI 做完手头这一步就读到，不打断、不另起一轮。界面上它是这一轮回答流里的一个插话气泡（steer 事件，
// 进可重放缓冲，别的设备 attach 也看得见）；CLI 读到 / 这轮答完时发 steer_state。
// 返回 uuid；返回 null = 现在插不进（这一轮已定局 / 进程在收尾 / 真人的消息撞上挂起），调用方按普通发送处理。
function steer(run, { message: smsg, attachments: satts, pin: spin, origin: sorigin, client: sclient }) {
  const { ctx, turnInput } = run.plan;
  // 挂起过的轮：真人的消息交给接力（另起一轮、各有各的结局）；会话间消息没有接力可走，照插——CLI 闲着等后台时收到会当场开一段，
  // 正在续跑的那一段会在下一步读到，后台任务不受影响
  if (run.heldResult && sorigin) return null;
  if (run.doneEmitted || run.bgFinalized || run.turnClosed || run.userStopped || run.abort.signal.aborted) return null;
  const uuid = randomUUID();
  const next = composeTurnPrompt(spin ? spin.message : smsg, spin ? spin.attachments : (satts || []));   // spin = 附件已展开进正文的那份（steerPin）
  // 带 origin 的是真人在输入框里插的话；没有的是服务端替别人送进来的（会话间消息、子会话汇报、Auto-fix），标 synthetic
  if (!turnInput.push(next.prompt, next.imageBlocks, uuid, 'next', sorigin ? 'human' : 'synthetic')) return null;
  run.awaitingUser.add(uuid);
  run.steerUuids.add(uuid);
  run.lastMsgAt = Date.now();
  // 插话也是一条用户消息：「这条消息发自」换成它的；客户端形态只升不降（见 setTurnOrigin 的 widen）
  if (sorigin) setTurnOrigin(run, sorigin, smsg, sclient, { widen: true });
  // atts：与历史重开同一套抽取与出口（runtime/client-atts.mjs），插话气泡据此画缩略图
  const atts = splitAttachments(next.prompt).attachments.map((a) => toClientAtt(a, ctx));
  if (sorigin) run.steerItems.set(uuid, { message: smsg || '', attachments: (satts || []).slice(), files: (satts || []).map((p) => path.basename(p)), read: false });
  run.send({ type: 'steer', uuid, text: smsg, files: (satts || []).map((p) => path.basename(p)), atts, at: Date.now(), ...(sorigin ? { retractable: true } : {}) });
  console.log(`[claude] steer — message fed into the running turn at priority next (${uuid.slice(0, 8)})`);
  return uuid;
}

// 撤回插话：Claude 真读到之前它是「虚」的——还在 bridge 的发送队列里就直接摘掉；已写进 CLI、
// 还在 CLI 队列里等（command_lifecycle 只报过 queued）就经控制通道 cancel_async_message 撤回，
// CLI 回 cancelled:false = 已经出队读进这一轮了（判定在 CLI 那边原子完成，不会撤一半）。
// 成功：发 steer_state withdrawn（进重放缓冲，各设备的气泡一起消失），返回原文与附件交还输入栏。
async function unsteer(run, uuid) {
  const { turnInput } = run.plan;
  const it = run.steerItems.get(uuid);
  if (!it) return { ok: false, reason: 'unknown' };
  if (it.read) return { ok: false, reason: 'read' };
  while (run.withdrawing) await run.withdrawing.catch(() => {});
  if (!run.steerItems.has(uuid) || it.read) return { ok: false, reason: it.read ? 'read' : 'unknown' };
  // 这一轮已经答完、读循环只在等它开的下一轮（interimResult）：CLI 马上就拿它开轮，撤回后
  // 读循环会空等一个不会来的 result——这时按「已读」处理，不撤。
  // 下一轮已经开了（interimStirred）就不算：名单里的旧条目在 started 时已销掉，剩下的这条可能还排着，照常撤。
  if (run.interimResult && !run.interimStirred && run.awaitingUser.size <= 1) return { ok: false, reason: 'read' };
  it.pending = true;
  let done = turnInput.withdraw(uuid);
  if (!done) {
    const p = (async () => {
      try { return (await Promise.race([run.q.cancelAsyncMessage(uuid), new Promise((r) => setTimeout(() => r(false), 5000))])) === true; }
      catch (e) { console.log('[claude] cancelAsyncMessage failed:', e && e.message); return false; }
    })();
    run.withdrawing = p;
    try { done = await p; } finally { run.withdrawing = null; }
  }
  it.pending = false;
  if (!done) { it.read = true; return { ok: false, reason: 'read' }; }
  run.steerItems.delete(uuid);
  run.steerUuids.delete(uuid);
  run.awaitingUser.delete(uuid);
  run.send({ type: 'steer_state', uuid, state: 'withdrawn' });
  console.log(`[claude] steer withdrawn before Claude read it (${uuid.slice(0, 8)})`);
  return { ok: true, message: it.message, attachments: it.attachments, files: it.files };
}

// 挂在 gen 上的控制口（/api/stop、任务面板 ⏹、同会话新消息都按会话找到当前 gen 来调）。
export function armGen(run, g) {
  g.stopTask = (...a) => stopTask(run, ...a);
  g.taskOutput = (id) => taskOutput(run, id);
  g.releaseHold = () => releaseHold(run);
  g.interruptTurn = () => interruptTurn(run);
  g.hardStop = () => hardStop(run);
  g.handoff = (...a) => handoff(run, ...a);
  g.steer = (...a) => steer(run, ...a);
  // 系统提示词预设开了「文本附件展开」：插话带的附件也要先读进来（steer 本身是同步的，调用方先等这一步）
  g.steerPin = async (message, attachments) => (run.plan.applied?.attach && attachments?.length ? expandAttachments(run.plan.ctx.cwd, message || '', attachments) : null);
  g.unsteer = (...a) => unsteer(run, ...a);
  // 说完话、只在等后台任务（没有在作答，也没有插进去还没读的话）
  g.idleHold = () => !!run.heldResult && !run.heldBusy && !run.awaitingUser.size && !run.doneEmitted && !run.bgFinalized && !run.turnClosed;
  g.markReady?.();
}
