// 一轮断在网络上时怎么收：认出来、排上自动续（runtime/net-resume.mjs）、在对话里留一行说明。
//
// 每一段的结局都经 noteNetOutcome 报一次，没断的也报——前一段断了、CLI 自己又接着跑通了，就不该再续。四处调用：
// 出错的 result（result.mjs，各种错误卡之前）、收轮（emitDone）、后台任务还在跑先挂起的（bg-hold.mjs）、读循环抛异常（errors.mjs）。
// 同一个 result 会先后走到其中几处（挂起后又拿它定局），按对象认，只算一次。
import { isCustomModelId } from '../../runtime/claude-providers.mjs';
import { REPLAY_AS_HEADER, contextFor, identityFromReplayTag } from '../../runtime/identity.mjs';
import { isLentKey } from '../../runtime/principal.mjs';
import { networkFailure, noteNetFailure, noteNetSettled, noteNetRearmed, netFamily, setNetResumeReporter } from '../../runtime/net-resume.mjs';
import { familyAgentTurnEnded, turnFamilyOf } from '../../runtime/session-family.mjs';
import { attachedCalls } from '../../runtime/session-family/turn.mjs';
import { msgCalls } from '../../runtime/session-family/wake.mjs';

// 在前端 SysLine 经 tr() 翻译
export const NET_WAIT_LINE = '网络中断，恢复后将自动继续';

/** result 帧里的报错文字；没出错回空串。 */
export const resultError = (msg) => (msg && msg.is_error ? String(msg.result || (Array.isArray(msg.errors) ? msg.errors.join('\n') : '')) : '');

// 空闲压缩是 bridge 自己发起的维护动作，断了不必续，也不影响会话原来在等的那条
const isUpkeep = (g) => !!(g.family && g.family.origin && g.family.origin.kind === 'idle-compact');

// 续跑要接上的：这一轮是谁派的、挂着哪些调用。用户发话时附上的会话消息带的调用另记在 attachedCalls 里
// （turnFamilyOf 不含它），不一起带走就没有人结案、发回执了。插进来还没读到的消息会放回收件箱另外送，它的调用不能带走
function familyOf(ctx, g) {
  const f = turnFamilyOf(g);
  const unread = new Set(msgCalls(g.familyUnread ? [...g.familyUnread.values()].flat() : []));
  const calls = [...((f && f.calls) || []), ...(attachedCalls.get(ctx.key + '|' + g.sessionId) || [])].filter((id) => !unread.has(id));
  return { from: (f && f.from) || [], calls: [...new Set(calls)], ...(g.userTouched ? { user: true } : {}) };
}

/** 记下这一段的结局。msg = result 帧或异常，raw = 其中的错误文字（或异常本身），没出错给空。返回 true = 断在网络上、已排好自动续。 */
export function noteNetOutcome(run, msg, raw = resultError(msg)) {
  const g = run.gen;
  const { ctx, snap } = run.plan;
  if (!g || !g.sessionId || snap || g.netOff || isUpkeep(g)) return false;
  if (msg && g.netSeen === msg) return !!g.netArmed;
  g.netSeen = msg;
  g.netArmed = false;
  if (arm(run, g, raw)) return true;
  noteNetSettled(ctx.key, g.sessionId, g);
  return false;
}
function arm(run, g, raw) {
  const { ctx, custom } = run.plan;
  // 自定义模型服务断的不一定是出口：它有自己的地址，探官方接口说明不了什么
  if (!raw || custom || isCustomModelId(run.runModel) || !networkFailure(raw)) return false;
  let st = null;
  try {
    st = noteNetFailure({
      key: ctx.key, sid: g.sessionId, replay: run.limitReplay, family: familyOf(ctx, g),
      dataDir: ctx.dataDir || '', cwd: ctx.cwd || '', configDir: ctx.configDir || null,
    });
  } catch (e) { console.log('[net-resume] 登记失败:', e && e.message); }
  if (!st) return false;
  g.netArmed = true;
  if (!g.netLine) {
    g.netLine = true;
    run.send({ type: 'sys_line', level: 'notice', tag: 'network_wait', text: NET_WAIT_LINE, toolUseId: '', uuid: '', at: Date.now() });
  }
  return true;
}

/** 这一轮结清（retireTurn，在给父会话汇报之前调）。被新消息接走的旧轮、被停下的轮（netOff）不碰清单。 */
export function netTurnEnded(run) {
  const g = run.gen;
  const { ctx, snap } = run.plan;
  if (!g || !g.sessionId || snap || g.netOff || isUpkeep(g)) return;
  // 没报过结局的（被打断、被顶掉）也按翻篇算
  try {
    if (g.netArmed) noteNetRearmed(ctx.key, g.sessionId);
    else noteNetSettled(ctx.key, g.sessionId, g);
  } catch (e) { console.log('[net-resume] 结清失败:', e && e.message); }
}

// 放弃续跑：把扣着的那份失败汇报照正常收尾走一遍（可能隔了一次重启，原来那一轮的对象早没了，按落盘的 family 拼）
setNetResumeReporter((e, status) => {
  // 清单按人记键；断的是管理员代发的那一轮，这一点记在它的重放头里
  const tag = e.replay?.headers?.[REPLAY_AS_HEADER], id = identityFromReplayTag(isLentKey(tag) ? tag : e.key);
  if (!id) return;
  familyAgentTurnEnded(contextFor(id), 'claude', {
    sessionId: e.sid, events: [], family: netFamily(e.family), ...(e.family && e.family.user ? { userTouched: true } : {}),
  }, { status, text: e.report.text });
});
