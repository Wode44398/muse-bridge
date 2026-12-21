// 执行者的判断：拷不拷包、上次没做完的版本怎么接、新请求预计由哪一号带上、每条请求现在算什么状态。
// 纯函数：事实由调用方查好传进来，方便单测。

// 一版走过的阶段（batch.phase 记的是「已经做完」的那一步）
export const PHASES = ['merging', 'bumped', 'built', 'web-built', 'deployed', 'done'];
export const PHASE_TEXT = {
  merging: '合并请求、升号',
  bumped: '出包（build-apk）',
  built: '构建网页端',
  'web-built': '拷包与网页端',
  deployed: '排空闲重启',
  done: '完成',
};
// 失败时 error.phase 用的名字
export const STEP_TEXT = {
  bump: '升号', build: '出包', tamper: '出包工作树被外力动过', web: '构建网页端', deploy: '拷包', restart: '排重启', internal: '执行者内部错误',
};

// 出包失败最多出几次（含第一次）：第二次还失败多半是代码问题，重试只是白占 4 分钟
export const MAX_ATTEMPTS = { build: 2, web: 2, deploy: 3, restart: 3 };

export const maxCode = (codes) => codes.reduce((m, c) => Math.max(m, Number(c) || 0), 0);

// 拷包判据：主目录里有比我高的号就不拷（更新的已经在了）。
// 同号也不拷，除非就是我自己这一包（续跑时上次已拷过一半）：同号另一包说明有会话手工出了同一号，
// 再盖一次服务端广播的 sha256 会和手机正在下的对不上。
export function copyGuard({ mainCodes, code, sameCodeIsOurs = false }) {
  const top = maxCode(mainCodes);
  if (top > code) return { ok: false, reason: 'higher', by: top };
  if (mainCodes.map(Number).includes(code) && !sameCodeIsOurs) return { ok: false, reason: 'same-code', by: code };
  return { ok: true };
}

// 上次没做完（执行者被杀、某一步失败）的版本怎么接。facts：
//   bumpInMain      这一版的升号提交已经在 main 里
//   mainCodes       主目录里各包的号；sameCodeIsOurs 同号那包就是这一版出的
//   hasQueued       队列里还有新请求
//   allowContinue   允许就地重做（执行者刚启动时允许；处理完一版、接着处理下一版之前不允许，免得失败了马上原样重跑）
export function planResume(batch, facts) {
  if (!batch) return { action: 'none' };
  if (['done', 'superseded', 'abandoned'].includes(batch.status) || batch.gaveUp) return { action: 'none' };
  // 升号提交没进 main 就失败的没占号，不续做（只有执行者被杀、状态还是 running 的才放回队列）
  if (batch.status === 'failed' && (batch.error?.phase === 'bump' || batch.phase === 'merging')) return { action: 'none' };
  if (batch.phase === 'merging') {
    // 升号提交还没进 main：号没占上，请求放回队列重来就行
    if (!facts.bumpInMain) return { action: 'requeue', reason: '升号没完成，请求放回队列' };
    return { action: 'continue', setPhase: 'bumped', reason: '升号提交已在 main 里，接着出包' };
  }
  const guard = copyGuard({ mainCodes: facts.mainCodes || [], code: batch.code, sameCodeIsOurs: facts.sameCodeIsOurs });
  // 已经拷进主目录、只差排重启的，同号就是自己的
  if (!guard.ok && !(batch.phase === 'deployed' && guard.reason === 'same-code')) {
    return { action: 'superseded', by: guard.by, reason: guard.reason === 'higher' ? `主目录已有更高的 ${guard.by} 号包` : `主目录已有别的会话出的 ${guard.by} 号包` };
  }
  if (batch.phase === 'deployed') {
    if ((batch.attempts?.restart || 0) >= MAX_ATTEMPTS.restart) return { action: 'give-up', reason: '排重启失败次数用完' };
    return { action: 'continue', reason: '包和网页端已就位，补排重启' };
  }
  // 有新请求就把这一版并进下一版：反正下一版要从更新的提交重新出，单独补出这一号只是多花 4 分钟
  if (facts.hasQueued) return { action: 'fold', reason: '并入下一版一起出' };
  if (!facts.allowContinue) return { action: 'none' };
  const step = batch.phase === 'bumped' ? 'build' : batch.phase === 'built' ? 'web' : 'deploy';
  if ((batch.attempts?.[step] || 0) >= MAX_ATTEMPTS[step]) return { action: 'give-up', reason: `${STEP_TEXT[step]}已失败 ${batch.attempts[step]} 次` };
  return { action: 'continue', reason: `接着做：${PHASE_TEXT[batch.phase]}` };
}

// 新请求预计由哪一号带上。current = 执行者正在处理的那一版（没有就 null），mainCode = main 现在的号
export function estimateCode({ current, mainCode }) {
  if (current && current.status === 'running') {
    const base = current.code || mainCode + 1;
    return base + 1;
  }
  return mainCode + 1;
}

// 一条请求现在的状态（给 status 和 request 的输出用）
const mins = (from, now) => Math.max(0, Math.round((now - new Date(from).getTime()) / 60000));

export function ticketView(ticket, batch, { liveCode = 0, queuePos = 0, now = Date.now() } = {}) {
  if (ticket.state === 'queued') return { state: 'queued', text: `排队中（第 ${queuePos} 条）` };
  if (ticket.state === 'failed' && ticket.failReason && batch?.status !== 'failed') return { state: 'failed', text: `失败：${ticket.failReason}（修好后重新 request）` };
  if (!batch) return { state: ticket.state, text: `状态 ${ticket.state}（找不到它所在的那一版记录）` };
  const code = batch.supersededBy?.code || batch.code;
  const live = liveCode && code && liveCode >= code;
  if (batch.status === 'running') {
    if (batch.waiting) {
      const w = batch.waiting;
      return { state: 'waiting', text: `等待升号：${w.reason}${w.files?.length ? `（在等 ${w.files.join('、')} 被提交）` : ''}，已等 ${mins(w.since, now)} 分钟，自动重试` };
    }
    const step = PHASE_TEXT[batch.phase] || batch.phase;
    return { state: 'running', text: batch.code ? `在出 ${batch.code} 号（当前步骤：${step}）` : `正在合并请求、升号（${step}）` };
  }
  if (batch.status === 'done') {
    const web = batch.webSkipped ? `；网页端没拷：${batch.webSkipped}` : '';
    if (batch.restart?.skipped) return { state: 'shipped', text: `已出包（${batch.code} 号），没排重启：${batch.restart.skipped}${web}` };
    return live ? { state: 'live', text: `已上线（${batch.code} 号，正式服现在 ${liveCode}）${web}` }
      : { state: 'shipped', text: `已出包（${batch.code} 号），等空闲重启上线${liveCode ? `；正式服现在 ${liveCode}` : ''}${web}` };
  }
  if (batch.status === 'superseded') {
    if (batch.supersededBy?.folded) return { state: 'folded', text: `${batch.code ? batch.code + ' 号' : '这一版'}没出成，${batch.supersededBy.reason || '已并入下一版'}` };
    const by = batch.supersededBy?.code;
    return live ? { state: 'live', text: `已上线（由 ${by} 号带上，正式服现在 ${liveCode}）` }
      : { state: 'carried', text: `由 ${by} 号带上（${batch.supersededBy?.reason || ''}）${liveCode ? `；正式服现在 ${liveCode}` : ''}` };
  }
  if (batch.status === 'abandoned') return { state: 'requeued', text: '上次执行者中断，已放回队列' };
  if (batch.status === 'failed') {
    const step = STEP_TEXT[batch.error?.phase] || batch.error?.phase || '?';
    const more = batch.gaveUp ? '（不再自动重做，需要人看）' : batch.phase === 'merging' ? '（没占用版本号；修好后重新 request）' : '（下次执行者启动时会接着出）';
    return { state: 'failed', text: `失败：${step}${batch.code ? `，${batch.code} 号` : ''}——${batch.error?.message || ''}${more}` };
  }
  return { state: batch.status, text: batch.status };
}

// 出包后要收掉的 Gradle 守护进程：命令行带 GradleDaemon、程序在本出包工作树的工具链下、在这次出包开始之后才起的。
// 三条都要：别的出包工作树经同一份工具链目录起的守护进程，路径前缀不同，不碰。
export function pickGradleDaemons(procs, worktree, since) {
  const prefix = (worktree.replace(/[\\/]+$/, '') + '\\android\\.toolchain\\').toLowerCase().replace(/\//g, '\\');
  const t0 = new Date(since).getTime() - 5000;
  return procs.filter((p) => /GradleDaemon/.test(p.commandLine || '')
    && String(p.path || '').toLowerCase().replace(/\//g, '\\').startsWith(prefix)
    && new Date(p.created).getTime() >= t0).map((p) => ({ pid: p.pid, created: p.created }));
}
