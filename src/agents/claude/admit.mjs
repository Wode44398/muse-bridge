import { writeSseHeaders } from '../../runtime/sse.mjs';
import { genWrite, findGenBySession } from '../../runtime/gen.mjs';
import { clearSuggestion } from '../../runtime/suggestions.mjs';
import { sessionPaths } from '../../runtime/paths.mjs';
import { ranByAdmin } from '../../runtime/principal.mjs';
import { quotaBlock } from '../../runtime/quota.mjs';
import { pendingRewindAnchor } from '../claude-rewind.mjs';
import { refusePaused } from './paused.mjs';
import { netClaimed } from '../../runtime/net-resume.mjs';
import { handedTurn, markTurn } from '../../runtime/turn-timing.mjs';
import { spareRuns, sleep, warmRuns, warmStat, closeWarm } from './warm.mjs';

// 准入：这条消息要不要另起一个 CLI。预热只续期、额度超了、被预热 / 停放 / 挂起中的进程接走、
// 同会话上一轮让不出来——这些都在这里收场，返回 true；返回 false = 照常冷起。
export async function admitTurn(plan, req, res) {
  const {
    message, sessionId, model, attachments, source, origin, limitResume, restartResume, netResume, ctx, family, snap, isSpare, selfPaid, pick, permPolicy, turnPerm, billTo,
    pIn, warmSig, sigDiff, chatPrefs, limitReplay, pageChat, background, turnClient, effortOpts, compact,
  } = plan;
  if (isSpare) {
    // 已有同参数的预热进程：续期即可；参数变了（换模型/项目/开关）就换掉旧的。
    const cur = spareRuns.get(ctx.key);
    if (cur && cur.sig === warmSig) { cur.touch(); return true; }
    if (cur) cur.close();
  } else {
    writeSseHeaders(res);
  }

  // 额度（三端拆分 P4）：注册用户超了每天 / 最近 7 天的上限就不开跑——放在「顶掉同会话上一轮」
  // 之前，被拒的重发不该把还在跑的那一轮停掉。管理员不走这里（billTo 为空）。
  // 花他自己的（自己的 Key、自己登录的账号）不占也不受主机额度管（同下面记账处）；管理员共享的照常受管。
  if (billTo && !selfPaid) {
    const block = quotaBlock(billTo);
    if (block) {
      genWrite(res, { type: 'error', kind: 'quota', title: block.title, message: block.message });
      res.end();
      return true;
    }
  }

  // 新会话：有预热好的 CLI 且启动参数一致 → 接管它（与续聊的 warmTake 同一条路，首字不再等 spawn）；
  // 参数不一致就关掉它（它还没有 transcript，不必等它退干净），照常冷起。
  // 派生的子会话不碰预热进程：它的提示词带子会话身份，签名必然对不上，碰了只会白白关掉用户刚预热好的那个。
  // 后台会话也不碰：预热是给用户下一条消息留的，何况预热那一轮不知道自己要开成后台。
  if (!sessionId && !isSpare && !snap && !family && !background) {
    const sp = spareRuns.get(ctx.key);
    if (sp) {
      if (sp.sig === warmSig && await sp.take({ res, message, attachments, pin: pIn, source, model, effortOpts, chatPrefs, origin, client: turnClient, permMode: turnPerm.mode, limitReplay, pick })) { handedTurn(req, sessionId, 'spare'); return true; }
      console.log(`[claude] spare CLI not used (${sp.sig !== warmSig ? 'options changed: ' + sigDiff(sp.digest, sp.appendDigest) : 'gone'}) — cold start`);
      // 插件应用页面的对话签名对不上时不关它：那份预热是 Claude 页按自己选的项目 / 输入建议起的，留给那边的下一条消息；
      // 页面对话本来就在默认工作目录、不要输入建议，签名不一致是常态，关了只会让 Claude 页白等一次冷起。管理员代发的同理。
      if ((!pageChat && !ranByAdmin(ctx)) || sp.sig === warmSig) sp.close();
    }
  }
  // 上一轮定局后停放着的 CLI（见 WARM_IDLE_MS）：参数一致就直接接着用；否则关掉它再冷起
  //（一份 transcript 不许两个 CLI）。新一轮开跑，上一条输入建议也就过时了。
  if (sessionId) {
    clearSuggestion(ctx.key, sessionId);
    // 上一轮已经回了 done、正在做定局后的收尾（见 emitDone 里的 finalizing）：等它收完停放好，最多 10s。
    const fin = findGenBySession(ctx.key, sessionId);
    if (fin && !fin.done && fin.finalizing) { markTurn(req, 'prep'); if (fin.hurry) fin.hurry(); await Promise.race([fin.settled, sleep(10_000)]); markTurn(req, 'fin-wait'); }
    if (refusePaused(plan, res)) return true;
    const w = warmRuns.get(ctx.key + '|' + sessionId);
    if (w) {
      const sp = sessionPaths(sessionId, ctx.cwd, ctx.configDir);
      const why = w.sig !== warmSig ? 'options changed: ' + sigDiff(w.digest, w.appendDigest)
        : pendingRewindAnchor(sessionId) ? 'rewind pending'
          : (sp && warmStat(sp.file) !== w.stat()) ? 'transcript changed by someone else' : '';
      if (!why && await w.take({ res, message, attachments, pin: pIn, source, model, effortOpts, chatPrefs, origin, client: turnClient, family, permMode: turnPerm.mode, limitReplay, auto: !!limitResume, pick })) { handedTurn(req, sessionId, 'warm'); return true; }
      console.log(`[claude] warm CLI ${sessionId.slice(0, 8)} not reused (${why || 'gone'}) — cold start`);
      await closeWarm(w);
    }
  }
  // Supersede ONLY this conversation's own in-flight turn — an explicit resend of
  // the SAME session（一份 transcript 不能有两个写入者）。别的会话的轮不再被顶掉，
  // 各自并行（多对话并发）。
  const prev = sessionId ? findGenBySession(ctx.key, sessionId) : null;
  // 挂起接力（09-28）：上一轮只是在等后台任务（模型早已停笔）——这条消息直接送进【同一个】
  // 活着的 CLI 开新一轮，后台任务照跑、完成时照常续轮汇报。以前这里一律顶掉上一轮，
  // 顶掉 = abort = CLI 连同后台任务一起被杀（维护者报：想接着聊只能先点停止，一停任务就没了）。
  if (prev && !prev.done && typeof prev.handoff === 'function') {
    const took = await prev.handoff({ res, message, attachments, pin: pIn, source, model, effortOpts, pick, chatPrefs, origin, client: turnClient, family, permMode: turnPerm.mode, permPolicy, lent: ranByAdmin(ctx), limitReplay, auto: !!limitResume });
    if (took === 'policy' || took === 'mode' || took === 'model' || took === 'account' || took === 'busy') {
      genWrite(res, { type: 'error', kind: 'busy', title: '会话正在后台工作', message: took === 'policy'
        ? '该会话正在等待后台任务完成。此消息与当前轮的发起方式不同（管理台代聊 / 本人发送），未插入，也未中断当前轮。请在任务完成后再发送，或先在该会话中点击「停止」。'
        : took === 'model' ? '该会话正在等待后台任务完成。切换到或切换出自定义 API 模型需要重启会话进程，因此此消息未插入，也未中断当前轮。请在任务完成后再发送，或先在该会话中点击「停止」。'
        : took === 'account' ? '该会话正在等待后台任务完成。更换所用的 Claude 账号需要重启会话进程，因此此消息未插入，也未中断当前轮。请在任务完成后再发送，或先在该会话中点击「停止」。'
        : took === 'mode' ? '该会话正在等待后台任务完成，无法切换到所选的更严格权限模式，因此此消息未插入，也未中断当前轮。请在任务完成后再发送，或先在该会话中点击「停止」。'
          : '该会话正在接收另一条消息，此消息未插入。请稍后重新发送。' });
      res.end();
      return true;
    }
    if (took) { handedTurn(req, sessionId, 'handoff'); return true; }
  }
  // 服务端自动发起的轮（Auto-fix 唤醒，pr-monitor.mjs 的 family.noPreempt；重启后、网络恢复后自动继续，restart-resume.mjs / net-resume.mjs）
  // 绝不顶掉同会话正在跑的轮：回 busy，发起方下次再来。
  if (prev && !prev.done && ((family && family.noPreempt) || restartResume > 0 || netResume > 0)) {
    genWrite(res, { type: 'error', kind: 'busy', title: '会话正在工作', message: '该会话有一轮正在运行，自动发起的消息未插入。' });
    res.end();
    return true;
  }
  // 上面等旧进程退出的那几秒里会话被停下了：续跑不再开
  if (netResume > 0 && !netClaimed(ctx.key, sessionId)) {
    genWrite(res, { type: 'error', kind: 'busy', title: '自动继续已取消', message: '该会话已停止，自动继续的消息未发送。' });
    res.end();
    return true;
  }
  // prev.stopping：用户按了停止，那一轮对界面已收尾（done），但 CLI 还在退出中——同样要等它退干净，
  // 否则新旧两个进程同写一份 transcript。
  if (prev && (!prev.done || prev.stopping)) {
    if (!prev.done) { prev.familyPreempted = true; try { prev.abort.abort(); } catch {} } else if (prev.hurry) prev.hurry();
    markTurn(req, 'prep');
    const stopped = await Promise.race([
      (prev.done ? prev.stopping : prev.settled).then(() => true, () => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 10_000)),
    ]);
    markTurn(req, 'prev-stop');
    if (!stopped) {
      // Never start a second SDK writer for the same transcript. A wedged old
      // turn is inconvenient; overlapping JSONL writers permanently corrupt it.
      genWrite(res, { type: 'error', kind: 'busy', title: '上一轮仍在停止', message: '上一轮尚未安全退出，未启动新的请求。请稍后重试，或先在该会话中点击「停止」。' });
      res.end();
      return true;
    }
  }
  return false;
}
