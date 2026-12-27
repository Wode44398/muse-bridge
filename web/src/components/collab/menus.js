// 主页通览的长按（触屏）/ 右键（鼠标）菜单：哪一行、哪张卡头弹哪几项，以及每一项做什么。
// 菜单的样子用主页现成的那一份（components/apps/HomeEntryMenu.svelte → ios27 MorphMenu 的长按形态，从按压点弹出），
// 手势用现成的 lib/longPress.js 的 longPress action（长按与右键同一个出口，自己吞掉随后的 click）。通览上不加任何看得见的控件。
//
//   行（rowMenu）：任意一行「打开会话」；已完成 / 失败且未读的「标为已读」；规划者「工作组详情」「归档」；
//                 规划者另有「暂停全组」/「继续全组」（host.ctlOf 给了才出）；成员「设为规划者」（直达接任确认）、加入进来的「退出工作组」；规划者空缺的那一行「工作组详情」（落在接任那一步）「归档」。
//   卡头（spaceMenu）：协作空间「新建目标」「协作设置…」「关闭协作」；没开协作的工作空间「开启协作」；临时对话没有菜单。
//
// 拆两层：*Spec 只给「出哪几项」（纯函数，node --test 直接测）；rowMenu / spaceMenu 再接上文案、图标与处理函数。
// 处理函数要用的数据层与对话框都是懒加载（本文件在 node 里也能直接跑）；单测经 deps 换成桩。
import { t } from '../../lib/i18n.js';
import { isAgent } from '../../lib/collab/agents.js';
import { seenRefsFor } from '../../lib/collab/viewCore.js';
import { groupErrorText, clipTitle } from './sheetsCore.js';
import { GROUP_ICONS } from './groupIcons.js';

// 线稿图标（符号表里没有的几样）：24 格、1.7 线宽，同 HomeEntryMenu 的那几枚
const ARCHIVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2"/><path d="M5 9v8.8A1.7 1.7 0 0 0 6.7 19.5h10.6A1.7 1.7 0 0 0 19 17.8V9"/><path d="M10 12.8h4"/></svg>';   // i18n-ignore 图标
const PLANNER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="6" r="2.6"/><path d="M12 8.6v4.4"/><path d="M6 19.5v-3.2a3.3 3.3 0 0 1 3.3-3.3h5.4a3.3 3.3 0 0 1 3.3 3.3v3.2"/><circle cx="6" cy="19.5" r=".4"/><circle cx="12" cy="19.5" r=".4"/><circle cx="18" cy="19.5" r=".4"/></svg>';   // i18n-ignore 图标
const SLIDERS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5h9M17.5 7.5H20M4 16.5h2.5M11 16.5h9"/><circle cx="15.2" cy="7.5" r="2.2"/><circle cx="8.8" cy="16.5" r="2.2"/></svg>';   // i18n-ignore 图标
const UNLINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 14.5l5-5"/><path d="M11 6.6l1.1-1.1a4.2 4.2 0 0 1 5.9 5.9l-1.1 1.1"/><path d="M13 17.4l-1.1 1.1a4.2 4.2 0 0 1-5.9-5.9l1.1-1.1"/><path d="M4 4l16 16"/></svg>';   // i18n-ignore 图标

const UNREAD = new Set(['done', 'err']);

/** 这个成员能不能被设为规划者（服务端会拒的不出：project 类型的组、dimensio、还没拿到 id、组开着严格模式而它不是 Claude）。 */
function promotable(s, G) {
  if (!s || !G || s.role !== 'member' || G.kind === 'project') return false;
  if (!s.sessionId || !s.agent || s.agent === 'dimensio' || !isAgent(s.agent)) return false;
  if (G.strict && s.agent !== 'claude') return false;
  return true;
}

/**
 * 一行的菜单出哪几项（按出现的先后）：'open' | 'read' | 'group' | 'pause' | 'resume' | 'promote' | 'leave' | 'archive'。
 * 这一行不在视图里回 []（调用方据此不弹菜单）。act = 这个组此刻的整组操作（'pause' | 'resume' | ''），member = 服务端有没有退组的接口。
 */
export function rowMenuSpec(view, sid, { act = '', member = false } = {}) {
  const s = view && view.sess && view.sess[sid];
  if (!s) return [];
  const G = s.group && view.groups ? view.groups[s.group] : null;
  // 规划者空缺的那一行：没有会话可开，点它与菜单都进工作组详情的接任那一步
  if (s.need && s.need.kind === 'vacant') return G ? ['group', ...(act ? [act] : []), 'archive'] : [];
  const out = [];
  if (isAgent(s.agent)) out.push('open');
  if (UNREAD.has(s.st) && s.unreadAt > 0) out.push('read');
  if (s.role === 'planner' && G) { out.push('group'); if (act) out.push(act); }
  if (promotable(s, G)) out.push('promote');
  if (member && s.joined && G) out.push('leave');
  if (s.role === 'planner' && G) out.push('archive');
  return out;
}

/**
 * 一张工作空间卡头的菜单出哪几项：协作空间 'goal' | 'settings' | 'off'；没开协作的 'on'；临时对话 / 没有路径的回 []。
 * settings = 有没有「协作设置…」的去处（设置里的「协作」一节合进来之前没有，不出这一项）。
 */
export function spaceMenuSpec(view, wsKey, { settings = false } = {}) {
  const sp = view && Array.isArray(view.spaces) ? view.spaces.find((x) => x && x.id === wsKey) : null;
  if (!sp || sp.temp || !sp.path) return [];
  if (!sp.collab) return ['on'];
  return settings ? ['goal', 'settings', 'off'] : ['goal', 'off'];
}

// —— 处理函数要用的东西：懒加载（主页通览挂着时这些模块早已在包里，不多一次请求）——
const DEFAULT_DEPS = {
  openAgentSession: async (o) => (await import('../../lib/collab/open.js')).openAgentSession(o),
  markSeen: async (items) => (await import('../../lib/collab/hub.svelte.js')).markSeen(items),
  setGroup: async (body) => (await import('../../lib/collab/api.js')).setGroup(body),
  moveMember: async (gid, ref, on) => (await import('../../lib/collab/groupActs.svelte.js')).moveMember(gid, ref, on),
  setSpace: async (body) => (await import('../../lib/collab/api.js')).setSpace(body),
  confirm: async (msg, o) => (await import('../../lib/dialogs.js')).uiConfirm(msg, o),
  toast: async (text, kind) => (await import('../../lib/toast.svelte.js')).showToast(text, kind),
};
const SEP = { sep: true };
const DESTRUCTIVE = new Set(['archive', 'off']);

// 菜单项之间的分隔：破坏性的那一项前面隔一道
function withSeps(items, ids) {
  const out = [];
  ids.forEach((id, i) => { if (i > 0 && DESTRUCTIVE.has(id)) out.push(SEP); out.push(items[id]); });
  return out;
}

/**
 * 一行的菜单：{ title, fullTitle, items }（items 直接交给 HomeEntryMenu / MorphMenu）；没有可出的项回 null。
 *   title 截到菜单头两行以内（目标最长 200 字，整段放上去会占五六行）；fullTitle 是全文（给读屏 / 悬停，看宿主怎么接）。
 *   host = { openGroup(gid, { page: 'main' | 'handover', to? }), ctlOf?(G) → { act, busy, run } | null, canMove? }（工作组详情由 CollabHome 挂；to = 预选的接任者 ref，直达接任确认）
 *   opts.el   = longPress 的 onTrigger 给的那个元素（行的容器或 .hit）：「打开会话」从这一行长出分页、返回时收回到它
 *   opts.deps = 换掉处理函数用的数据层与对话框（单测）
 */
export function rowMenu(view, sid, host = {}, { el = null, deps = null } = {}) {
  const row = view && view.sess ? view.sess[sid] : null;
  const ctl = row && row.group && typeof host.ctlOf === 'function' ? host.ctlOf(view.groups[row.group]) : null;
  const ids = rowMenuSpec(view, sid, { act: ctl ? ctl.act : '', member: !!host.canMove });
  if (!ids.length) return null;
  const D = { ...DEFAULT_DEPS, ...(deps || {}) };
  const s = view.sess[sid];
  const G = s.group ? view.groups[s.group] : null;
  const vacant = !!(s.need && s.need.kind === 'vacant');
  const from = () => { try { return el ? el.querySelector?.('.hit') || el : null; } catch { return el; } };
  const items = {
    open: {
      label: t('打开会话'), symbol: 'arrow.up.forward.app',
      onclick: () => D.openAgentSession({ agent: s.agent, sessionId: s.sessionId || '', from: from(), radius: 16 }),
    },
    read: {
      label: t('标为已读'), symbol: 'checkmark',
      onclick: () => D.markSeen(seenRefsFor(view, sid)),
    },
    group: {
      label: t('工作组详情'), symbol: 'info.circle',
      onclick: () => host.openGroup?.(G.id, { page: vacant ? 'handover' : 'main' }),
    },
    promote: {
      label: t('设为规划者'), icon: PLANNER,
      onclick: () => host.openGroup?.(G.id, { page: 'handover', to: s.ref }),
    },
    pause: { label: t('暂停全组'), icon: GROUP_ICONS.pause, disabled: !!(ctl && ctl.busy), onclick: () => ctl.run() },
    resume: { label: t('继续全组'), icon: GROUP_ICONS.resume, disabled: !!(ctl && ctl.busy), onclick: () => ctl.run() },
    leave: { label: t('退出工作组'), icon: GROUP_ICONS.leave, onclick: () => D.moveMember(G.id, s.ref, false) },
    archive: {
      label: t('归档'), icon: ARCHIVE, destructive: true,
      onclick: () => archiveGroup(G, D),
    },
  };
  const full = vacant ? (G && G.goal) || t('待接任') : s.title || '';
  return { title: clipTitle(full), fullTitle: full, items: withSeps(items, ids) };
}

/**
 * 一张卡头的菜单：{ title, items }；没有可出的项回 null。
 *   host = { openGoal(wsKey), openCollabSettings?(path, wsKey) }——openCollabSettings 不给就不出「协作设置…」
 *   （设置里「协作」一节合进来之后，CollabHome 传一个打开那一节并定位到这个空间的函数）。
 */
export function spaceMenu(view, wsKey, host = {}, { deps = null } = {}) {
  const ids = spaceMenuSpec(view, wsKey, { settings: typeof host.openCollabSettings === 'function' });
  if (!ids.length) return null;
  const D = { ...DEFAULT_DEPS, ...(deps || {}) };
  const sp = view.spaces.find((x) => x.id === wsKey);
  const items = {
    goal: { label: t('新建目标'), symbol: 'plus', onclick: () => host.openGoal?.(sp.id) },
    settings: { label: t('协作设置…'), icon: SLIDERS, onclick: () => host.openCollabSettings?.(sp.path, sp.id) },
    on: { label: t('开启协作'), symbol: 'link', onclick: () => turnSpace(sp, true, D) },
    off: { label: t('关闭协作'), icon: UNLINK, destructive: true, onclick: () => turnSpace(sp, false, D) },
  };
  return { title: clipTitle(sp.name || ''), fullTitle: sp.name || '', items: withSeps(items, ids) };
}

/** 归档：先确认；失败用提示条说一句（菜单已经收了，没有表单可写）。回 Promise<成没成>。 */
export async function archiveGroup(G, deps = null) {
  const D = { ...DEFAULT_DEPS, ...(deps || {}) };
  if (!G || !G.id) return false;
  const ok = await D.confirm(t('归档工作组「{goal}」？', { goal: G.goal || '' }), {
    detail: t('归档后不再显示在主页，组内会话保留。'), okLabel: t('归档'), danger: true,
  });
  if (!ok) return false;
  try { await D.setGroup({ group: G.id, archived: true }); return true; }
  catch (e) { D.toast(groupErrorText(e, 'archive'), 'err'); return false; }
}

/** 开 / 关协作：关要先确认。成功后服务端推 collab.space，总览与通览随之更新。回 Promise<成没成>。 */
export async function turnSpace(sp, on, deps = null) {
  const D = { ...DEFAULT_DEPS, ...(deps || {}) };
  if (!sp || !sp.path) return false;
  if (!on) {
    const ok = await D.confirm(t('关闭「{name}」的协作？', { name: sp.name || '' }), { okLabel: t('关闭协作'), danger: true });
    if (!ok) return false;
  }
  try { await D.setSpace({ path: sp.path, on: !!on }); return true; }
  catch (e) { D.toast(spaceErrorText(e, on), 'err'); return false; }
}

function spaceErrorText(e, on) {
  const s = Number(e && e.status) || 0;
  if (!s) return t('无法连接服务器');
  if (s === 401) return t('登录已失效');
  if (s === 403) return t('当前账号无权修改协作设置');
  return on ? t('开启协作失败') : t('关闭协作失败');
}

/**
 * 一块（一个项目组）的菜单出哪几项：{ row, space }——这个组的（规划者那一行的那几项）与它所在协作空间的
 * （新建目标 / 协作设置… / 关闭协作）。主页上空着的协作空间不再显示，「新建目标」就挂在这里。
 */
export function blockMenuSpec(view, gid, { settings = false } = {}) {
  const G = view && view.groups ? view.groups[gid] : null;
  if (!G) return { row: [], space: [] };
  return { row: rowMenuSpec(view, G.planner), space: spaceMenuSpec(view, G.ws, { settings }) };
}
/** 一块的菜单：{ title, fullTitle, items }；先组的、再空间的，破坏性的两项（归档、关闭协作）排在最后；没有可出的项回 null。 */
export function blockMenu(view, gid, host = {}, opts = {}) {
  const G = view && view.groups ? view.groups[gid] : null;
  if (!G) return null;
  // 宿主不接新建目标（协作功能还没连上）：空间那几项整组不出——新建、设置、关闭这时都只会报错
  const a = rowMenu(view, G.planner, host, opts), b = typeof host.openGoal === 'function' ? spaceMenu(view, G.ws, host, opts) : null;
  if (!a && !b) return null;
  const plain = (m) => (m ? m.items.filter((x) => !x.sep && !x.destructive) : []);
  const danger = [...(a ? a.items : []), ...(b ? b.items : [])].filter((x) => !x.sep && x.destructive);
  const pa = plain(a), pb = plain(b);
  const items = [...pa, ...(pa.length && pb.length ? [SEP] : []), ...pb, ...(danger.length && (pa.length || pb.length) ? [SEP] : []), ...danger];
  return { title: (a || b).title, fullTitle: (a || b).fullTitle, items };
}
