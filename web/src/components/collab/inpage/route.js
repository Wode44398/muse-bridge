// 页内共用组件里「点了去哪」「这一行有没有菜单」的判断（纯函数，无 rune）：块里的行、派出卡的行、卡头的「打开 / 打开来源」
// 都走这里，四个分页的口径只有一份——
//   本页这一家的会话：交给页面自己的打开函数（保住那一页的分屏焦点、收抽屉这些）；
//   别家的会话：经数据来源的 open 跳去那一家的分页（lib/collab/open.js 的 openAgentSession）。页面不用管，也拿不到别家的 id；
//   聊天快照的访客（source.canOpen 为假）：都不可点。
// 菜单只给本页这一家的行（别家的行在本页没有可做的事）；派出卡例外，见 RelayCard.svelte。

/** 这个目标（{ agent, sessionId }）点不点得开。own = 页面给了自己的打开函数（onopen）。 */
export function canOpenTarget(target, { agent = '', source = null, own = false } = {}) {
  const a = String((target && target.agent) || ''), id = String((target && target.sessionId) || '');
  if (!a || !source || !source.canOpen) return false;
  // 本页的要有 id 才有东西可开；别家的没有 id 也能进那一页（刚开、还没拿到 id 的会话）
  return a === agent ? own && !!id : typeof source.open === 'function';
}

/**
 * 打开一个目标。本页这一家的 → onopen(sessionId, { agent, el })；别家的 → source.open({ agent, sessionId })。
 * 回 true = 发起了；false = 点不开（没给打开函数、访客、认不出是哪一家）。el = 被点的那个元素（页面要用就用）。
 */
export function openTarget(target, { agent = '', source = null, onopen = null } = {}, el = null) {
  if (!canOpenTarget(target, { agent, source, own: typeof onopen === 'function' })) return false;
  const a = String(target.agent), id = String(target.sessionId || '');
  if (a === agent) onopen(id, { agent: a, el });
  else source.open({ agent: a, sessionId: id });
  return true;
}

/** 这个目标是不是数据来源说的「正在打开」的那一条（点了别家的行、那一家的数据层分块还在取的那一小段）。 */
export function isOpening(target, source) {
  const o = source && source.opening;
  return !!o && !!target && o.agent === target.agent && !!o.sessionId && o.sessionId === target.sessionId;
}
