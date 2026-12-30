// 会话协作内核·会话没了与移出会话树：谁在这个身份的父子表里（inFamily）、会话删掉之后的收尾（sessionGone）、
// 用户手动把一条移出会话树（removeFromTree）。
// 只在删除发生的当下、或用户 / agent 点名时动父子表，不做后台扫描：一家「查不到」不等于会话删了——移除项目、进了回收站、
// 盘没挂上都会查不到，会话却还在，父子关系清掉就找不回来。
import { busPublish } from '../bus.mjs';
import { load, enabled } from './state.mjs';
import { forgetSession, removeLink, linkAgent, driverFor, driverOverride } from './links.mjs';
import { groupLeaving } from './group-hooks.mjs';
import { allCollabDrivers } from '../../collab/drivers.mjs';

const linkOf = (ctx, sid) => { const all = load(ctx).links; return sid && Object.hasOwn(all, sid) ? all[sid] : null; };

/** 这个会话在不在本身份的会话树里：有自己那条链接，或者是别人的父会话。agent 要对得上（不给 = claude）。 */
export function inFamily(ctx, sid, agent = 'claude') {
  if (!enabled(ctx) || !sid) return false;
  const own = linkOf(ctx, sid);
  if (own && linkAgent(own.agent) === agent) return true;
  return Object.values(load(ctx).links).some((l) => l.parent === sid && linkAgent(l.parentAgent) === agent);
}

// 侧栏据此重拉会话树。sessionId / child / agent 与「多了一个子会话」的那种同形（老前端照样认），gone 说明是移出。
function publishGone(ctx, child, link) {
  busPublish(ctx.key, { type: 'family', sessionId: link.parent, child, title: link.title || '', agent: linkAgent(link.agent), gone: true });
}

// 自己另存一份父子表的那几家（驱动给了 peerGone）：告诉它们别家的一个会话没了。会话所属的那家不用说，它自己知道，说了会来回转。
// 不按链接上写着谁来挑：链接改挂过之后看不出原来是哪家开的，对方的表里却还记着。送不到就算了，对方那边留着一条，不影响这边。
function tellPeers(ctx, sid, agent) {
  let agents = [];
  try { agents = [...new Set([...allCollabDrivers().map((d) => d.agent), ...driverOverride.keys()])]; } catch { return; }
  for (const a of agents) {
    if (a === agent) continue;
    const d = driverFor(a);
    if (typeof d?.peerGone !== 'function') continue;
    try { Promise.resolve(d.peerGone(ctx, sid, agent)).catch(() => {}); } catch {}
  }
}

/**
 * 会话确定没了（删掉、或那一家明确查不到而调用方点名要收尾）：forgetSession 之外再告诉各设备的侧栏。幂等。
 * 只为真正消失的链接发事件：工作组可能先把它的子会话改挂给别人，那几条还在，改挂那边自己通知。
 * agent = 它是哪一家的：清本地的表用不到，用来告诉另存一份表的那几家、并跳过它自己。没清掉东西（之前清过了）就不通知。
 * 返回 { cleared }：这次清掉了几条链接。
 */
export function sessionGone(ctx, sid, { agent = 'claude' } = {}) {
  const before = enabled(ctx) && sid ? Object.entries(load(ctx).links).filter(([id, l]) => id === sid || l.parent === sid).map(([id, l]) => [id, { ...l }]) : [];
  forgetSession(ctx, sid);
  let cleared = 0;
  for (const [id, l] of before) {
    if (linkOf(ctx, id)) continue;
    cleared++;
    publishGone(ctx, id, l);
  }
  if (cleared) tellPeers(ctx, sid, linkAgent(agent));
  return { cleared };
}

/**
 * 用户在侧栏把一个会话移出会话树：只摘掉它作为子会话的那一条，它升到顶层（在工作组里的随之离组）。会话本身、它名下的子会话、收件箱都不动，
 * 也不查它还在不在——那一家的扩展停用了、没有驱动可问时一样能移。不在表里回 { ok:false }。
 */
export function removeFromTree(ctx, id) {
  if (!enabled(ctx)) return { ok: false };
  const l = linkOf(ctx, id);
  if (!l) return { ok: false };
  const was = { ...l };
  const left = groupLeaving(ctx, linkAgent(l.agent), id);
  removeLink(ctx, id);
  left();
  publishGone(ctx, id, was);
  return { ok: true };
}
