// 用户在界面上对一个工作组做的几件事：全组暂停 / 继续、已有会话加入 / 退出。
// 四个分页的会话菜单、侧栏组块、芯片的卡、主页的详情卡与工作组详情都调这里，各处只管画自己的按钮。
//
//   groupCtl(view, G)                  这个组此刻该出哪个整组操作：{ act: 'pause' | 'resume', busy, run } | null
//   groupMenuItems(agent, 会话, opts)   一条会话的菜单里工作组的那几项（画法归各页）
//   actOnGroup(组 id, 'pause' | 'resume') / moveMember(组, 会话 ref, 入组没有)   直接做；失败与没做全的用提示条说明
// 能不能做、出哪几项的判断是纯函数（pagesCore.js 的 groupAct / sessionGroupOps），文案在 components/collab/sheetsCore.js。
// 执行前不弹确认框：同一处马上能改回来，和停止单条会话一致。
import { hub, noteGroup, collabView } from './hub.svelte.js';
import { groupOpsOf, pageView } from './pages.svelte.js';
import { refreshFamily } from '../collabFamily.svelte.js';
import { findRow } from './viewCore.js';
import { groupAct } from './pagesCore.js';
import { pauseGroup, resumeGroup, setGroupMember } from './api.js';
import { groupErrorText, unmovedText, clipTitle } from '../../components/collab/sheetsCore.js';
import { GROUP_ICONS } from '../../components/collab/groupIcons.js';
import { showToast } from '../toast.svelte.js';
import { t } from '../i18n.js';

// 服务端从这一版起才有这几条接口；低于它的一个入口都不出
const ACTS_V = 5;
export const canAct = () => hub.v >= ACTS_V;

// 请求在路上的组：组 id → 'pause' | 'resume' | 'member'（暂停最长等 6 秒，这期间按钮置灰、不接第二下）
const inflight = $state({});
export const groupBusy = (gid) => inflight[gid] || '';

async function once(gid, op, fn) {
  if (!gid || inflight[gid]) return null;
  inflight[gid] = op;
  try {
    const r = await fn();
    noteGroup(r && r.group);
    return r || {};
  } catch (e) {
    showToast(groupErrorText(e, op), 'err');
    return null;
  } finally { delete inflight[gid]; }
}

/** 全组暂停 / 继续。没停下、没恢复的逐个报名字——停不下来的还在改文件，不能说成已经停了。 */
export async function actOnGroup(gid, act) {
  const r = await once(gid, act, () => (act === 'resume' ? resumeGroup(gid) : pauseGroup(gid)));
  // 加入进来的会话接口只给得出 id 的前几位，名字从视图里取
  const name = (ref) => (findRow(collabView(), { ref }) || findRow(pageView(), { ref }) || {}).title || '';
  const left = r ? unmovedText(r, act, name) : '';
  if (left) showToast(left, 'err');
  return !!r;
}
/** 已有会话加入 / 退出一个组。 */
export async function moveMember(gid, ref, on) {
  const ok = !!(await once(gid, on ? 'join' : 'leave', () => setGroupMember(gid, ref, on)));
  if (ok) refreshFamily();
  return ok;
}

export function groupCtl(view, G) {
  if (!canAct()) return null;
  const busy = G ? groupBusy(G.id) : '';
  // 请求在路上时按发起的那一样画：服务端先记下暂停再逐个停，推送会先到，这时还不能点「继续」
  const act = busy === 'pause' || busy === 'resume' ? busy : groupAct(view, G);
  return act ? { act, busy: !!busy, run: () => actOnGroup(G.id, act) } : null;
}

/**
 * 菜单项：[{ key, svg, label, busy, stay, open, sub, moves, run }]，没有就是空数组。svg 为 '' = 不带图标；
 *   moves = 改的是这条会话在哪个组里，run() 完了页面把自己的会话列表重取一次（列表里带着组的标记与父子关系）。
 *   s     { id, folder: { id?, path? }, parent }：parent = 它有父会话
 *   opts  { picking, onpick }：能加入的不止一个组时先出「加入工作组」一项（stay：点了菜单不关），点它调 onpick()，
 *         页面把 picking 置真再问一次，就在它下面列出各个组（sub）
 */
export function groupMenuItems(agent, s, { picking = false, onpick = null } = {}) {
  if (!s || !s.id || !canAct()) return [];
  const ops = groupOpsOf(agent, s.id, s.folder, { parent: !!s.parent });
  const ref = agent + ':' + s.id;
  const out = [];
  if (ops.group) {
    const G = ops.group, busy = groupBusy(G.id);
    if (ops.act) out.push({ key: 'act', svg: GROUP_ICONS[ops.act], label: ops.act === 'resume' ? t('继续全组') : t('暂停全组'), busy: !!busy, run: () => actOnGroup(G.id, ops.act) });
    if (ops.leave) out.push({ key: 'leave', svg: GROUP_ICONS.leave, label: t('退出工作组'), busy: !!busy, moves: true, run: () => moveMember(G.id, ref, false) });
  }
  const join = (G) => ({ busy: !!groupBusy(G.id), moves: true, run: () => moveMember(G.id, ref, true) });
  const name = (G) => clipTitle(G.goal || t('工作组'), 16);
  if (ops.join.length === 1) out.push({ key: 'join', svg: GROUP_ICONS.join, label: t('加入「{goal}」', { goal: name(ops.join[0]) }), ...join(ops.join[0]) });
  else if (ops.join.length) {
    out.push({ key: 'join', svg: GROUP_ICONS.join, label: t('加入工作组'), stay: true, open: picking, busy: false, run: () => onpick?.() });
    if (picking) for (const G of ops.join) out.push({ key: G.id, svg: '', sub: true, label: name(G), ...join(G) });
  }
  return out;
}
