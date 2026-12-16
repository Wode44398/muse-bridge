// 会话列表里的工作组标记（12-15 维护者：协作空间里的会话不许先显示成父子会话树、等组列表到了再变成工作组块）。
//
// 四个分页的会话列表接口（Claude /api/sessions、Antigravity /api/agy/sessions、Codex /api/codex/sessions、dimensio 经反代的
// /api/harness/api/sessions）在每条会话上带 collab，侧栏拿到会话的同一份数据就能排出块，不再依赖另取的 GET /api/collab/groups：
//   { gid, role: 'planner' | 'member', group }   在一个没归档（或归档了但此刻在跑）的组里；group = 画块要的组摘要
//   { gid, shelved: true }                        在归档的组里（含闲置 7 天按归档算的）：侧栏里不出现（同前端 pagesCore.splitArchived）
// 组摘要的形状同 GET /api/collab/groups 的组（GroupView），抹掉「此刻在干活」的几项（同前端 pagesCore.stillGroups：成员的
// working / background、规划者的 wake / waiting、counts.working）——列表可能被前端缓存很久，照存会把早就结束的会话画成在跑；
// 调用结局的原文也去掉（体积；完整组表到了再补）。另带 spaceName / spaceAgents（这个协作空间的名字与参与名单），
// 前端总览还没到时据此认出文件夹是不是协作空间。同一个组的摘要在一份响应里只挂在它的第一条会话上，其余只带 gid / role。
// 只标这一家参与的协作空间里的组（同前端 spaceOfFolder：不参与的文件夹在这一页上与没开协作完全相同）。
// 这个身份一个协作空间都没有、快照访客、出错：一条都不标（返回 null），列表与原来逐字相同。
import { readSpaces } from './spaces.mjs';
import { samePath } from './paths.mjs';
import { groupOfSession, groupById, rememberGroupsCtx } from './groups.mjs';

const tail = (p) => { const s = String(p || '').replace(/[\\/]+$/, ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(i + 1) : s; };

/** 组视图 → 挂在会话列表上的组摘要（见文件头）。space = 这个组所在协作空间的登记条目（可缺）。 */
export function slimGroup(v, space = null) {
  if (!v || !v.id) return null;
  const counts = v.counts ? { ...v.counts, working: 0 } : undefined;
  const planner = v.planner ? (() => { const { wake, ...p } = v.planner; return { ...p, waiting: 0 }; })() : v.planner;
  const members = (Array.isArray(v.members) ? v.members : []).map((m) => {
    if (!m) return m;
    const { live, call, ...rest } = m;
    const out = { ...rest };
    if (live && live !== 'working' && live !== 'background') out.live = live;
    if (call) out.call = { state: call.state, endedAt: call.endedAt || 0, result: '' };
    return out;
  });
  return {
    ...v, active: v.active === true, planner, members, ...(counts ? { counts } : {}),
    spaceName: tail(v.space), spaceAgents: space && Array.isArray(space.agents) ? space.agents.map(String) : null,
  };
}

/**
 * 一页会话的工作组标记：Map<会话 id, collab>（见文件头）；没有可标的回 null。
 * agent = 这一页是哪一家；sids = 这份响应里的会话 id（照响应的先后：组摘要挂在第一条上）。
 */
export function listTags(ctx, agent, sids) {
  try {
    if (!ctx || ctx.snap || ctx.kind === 'snap' || !agent) return null;
    const spaces = readSpaces(ctx);
    if (!spaces.length) return null;
    rememberGroupsCtx(ctx);
    const views = new Map();   // 组 id → { v, space } | null
    const carried = new Set();
    const out = new Map();
    for (const raw of Array.isArray(sids) ? sids : []) {
      const sid = String(raw || '');
      if (!sid || out.has(sid)) continue;
      const hit = groupOfSession(ctx, agent, sid, { sync: true });
      if (!hit || !hit.id) continue;
      let g = views.get(hit.id);
      if (g === undefined) {
        const v = groupById(ctx, hit.id, { sync: true });
        const space = v ? spaces.find((s) => samePath(s.path, v.space)) || null : null;
        // 这一家不参与那个协作空间：不标（前端认它是普通文件夹）
        g = v && space && (!Array.isArray(space.agents) || space.agents.includes(agent)) ? { v, space } : null;
        views.set(hit.id, g);
      }
      if (!g) continue;
      if (g.v.archived && g.v.active !== true) { out.set(sid, { gid: g.v.id, shelved: true }); continue; }
      const tag = { gid: g.v.id, role: hit.role === 'planner' ? 'planner' : 'member' };
      if (!carried.has(g.v.id)) { carried.add(g.v.id); tag.group = slimGroup(g.v, g.space); }
      out.set(sid, tag);
    }
    return out.size ? out : null;
  } catch (e) {
    console.warn('[collab] 会话列表的工作组标记出错：', e?.message || e);
    return null;
  }
}

/**
 * 给一页会话挂上 collab（见文件头）：list = 会话对象的数组，idOf(会话) → 会话 id。返回新数组：带标记的那几条是浅拷贝
 *（列表里的对象可能是各家缓存着的，不就地改），其余原样；没有可标的原样返回 list。
 */
export function tagSessions(ctx, agent, list, idOf = (s) => s && s.id) {
  if (!Array.isArray(list) || !list.length) return list;
  const tags = listTags(ctx, agent, list.map((s) => idOf(s)));
  if (!tags) return list;
  return list.map((s) => {
    const t = s && typeof s === 'object' ? tags.get(String(idOf(s) || '')) : null;
    return t ? { ...s, collab: t } : s;
  });
}
