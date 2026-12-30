// 临时对话的「未读」：跑完（完成 / 出错）还没被看过的那几条。侧栏「临时对话」区折着时只列在跑、待处理与未读的，
// 看过才收进「显示更多」——所以这个标记要活过服务重启、活过协作「最近结局」的 30 分钟，落在 runtime/session-activity.mjs。
//
// 只管临时对话：项目里的会话本来就按最近活动全列着，不需要它。

import { inQuickRoots } from './claude-quick.mjs';
import { inBackground } from './runtime/background-session.mjs';
import { busPublish } from './runtime/bus.mjs';
import { noticeSuppressed, turnOutcome } from './runtime/notices.mjs';
import { clearUnread, getActivity, markUnread } from './runtime/session-activity.mjs';

/**
 * 一轮有了结局：记下它看没看过。返回那一刻的时间戳 = 未读、0 = 已读，null = 不归这里管（不是临时对话 / 这一轮没有结局）。
 * 每轮只记一次：done 那一刻记过的，收尾时再问只回现状——这中间人可能已经看过了。
 */
export function noteQuickOutcome(ctx, gen) {
  if (!ctx || ctx.snap || !ctx.cwd || !gen || !gen.sessionId || !inQuickRoots(ctx, ctx.cwd)) return null;
  const id = gen.sessionId;
  if (inBackground(ctx, id)) return null;   // 后台的不进临时对话区，没有地方看未读
  if (gen.quickNoted) return getActivity(ctx).unread[id] || 0;
  const { kind } = turnOutcome(gen);
  // 替用户发的空闲压缩没人在等，保持原样
  if (kind === 'skip' || gen.family?.origin?.kind === 'idle-compact') return null;
  gen.quickNoted = true;
  // 人自己按的停止、盯着悬浮胶囊看完的、插件页面正开着它的：等于看过
  if (kind === 'stopped' || gen.source === 'capsule' || noticeSuppressed(ctx.key, id)) { clearUnread(ctx, [{ id }]); return 0; }
  markUnread(ctx, id);
  return getActivity(ctx).unread[id];
}

/**
 * done 刚发出就记，并告诉前端：到 run.end 还有几秒收尾，这期间列表已不把它算在跑，人也可能看完就切走了——
 * 等 run.end 才记，那一行会先消失再回来，看过的也会被标回未读。
 */
export function noteQuickDone(ctx, gen) {
  const at = noteQuickOutcome(ctx, gen);
  if (at) busPublish(ctx.key, { type: 'quick.unread', id: gen.sessionId, at });
}

/** 上一条命没跑完的轮（runtime/inflight.mjs 的 initInflight 回的那份）：停在半途的临时对话也算没看过。 */
export function noteQuickOrphans(orphans) {
  for (const r of orphans || []) {
    if (!r || !r.dataDir || !r.cwd || (r.agent && r.agent !== 'claude')) continue;
    if (['admin', 'user'].some((kind) => inQuickRoots({ kind, dataDir: r.dataDir }, r.cwd))) markUnread({ dataDir: r.dataDir }, r.sessionId);
  }
}

/** 看过了（items = [{ id, at? }]）：清掉并告诉这个账号的其他设备。返回清掉的 id。 */
export function readQuick(ctx, items) {
  const ids = clearUnread(ctx, items);
  if (ids.length) busPublish(ctx.key, { type: 'quick.read', ids });
  return ids;
}
