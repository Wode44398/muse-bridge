// 设置 ›「协作」的状态与动作（两套设置外壳共用一份，模块级单例：手机外壳一页一个组件实例，推进去的详情页和底下的列表读同一份）。
// 数据从哪来（只经 lib/collab 的接口封装与全局 store，不碰 lib/collab 的实现）：
//   工作空间表与能用的几家 agent：hub.workspaces / hub.agents（总览，hub 自己按 hello、collab.space、collab.agents 重拉）
//   协作空间的完整条目（上限、记忆目录）：GET /api/collab/spaces（S4）——面板挂着时拉，collab.space 到了重拉；
//     12-13 起还带全局上限（builtin 内置默认、global 存着的），改它走 POST /api/collab/limits
//   擅长表：GET /api/collab/agents（带 hintBy，总览里没有）
//   记忆目录的状态（boundary 只有它说得出来）：GET /api/collab/memory?ws=
// 写：POST /api/collab/space、POST /api/collab/agents；成功后立即重拉总览（refreshOverview），主页通览与本页同步，
// 不等 collab.space 事件绕一圈（它到了 hub 也会再拉，hub 自己去重、两次之间至少隔 1 秒）。
// 同一个协作空间的写排成一列（./writer.js：agents 与 limits 是整份替换，每发轮到时才按上一发落定后的登记算请求体）；
// 界面显示 = 已落定的登记 + 排队中的意图（viewEntry），点下去当场是新状态，失败的那一发只退它自己那一项。
// 被拒绝时把原因写在出错的那一行上（err[行键]），不用提示条。
// 纪律：写都在请求回调里，不放进 $effect；面板挂载 / 卸载经 mountCollabSettings 计数（第一个挂上时拉数据、订阅总线）。
import { untrack } from 'svelte';
import { createSpaceWriter, foldIntents } from './writer.js';
import { busOn } from '../../../lib/bus.js';
import { t } from '../../../lib/i18n.js';
import { agentName } from '../../../lib/collab/agents.js';
import { uiConfirm } from '../../../lib/dialogs.js';
import { hub, collabOn, refreshOverview } from '../../../lib/collab/hub.svelte.js';
import { getSpaces, getAgents, getMemory, setSpace, setGlobalLimits, setAgentHints, isGone } from '../../../lib/collab/api.js';
import {
  LIMIT_KEYS, HINT_MAX, cleanSpaces, spaceRows, rowOf, availableAgents, hintBody, hintRows, limitsWith, UNLIMITED,
  errorKind, normPath, samePath, baseName, parsePid, PID_LIST, pidSpace,
} from './core.js';

/**
 * spaces：登记（cleanSpaces 规整过的）；null = 还没拿到，或服务端没有 S4（noApi）。
 * defaults / range：上限的默认值与范围（只含认得的几项）。12-13：defaults = 全局生效的上限（空间里没单独设的项跟随它）；
 *   builtin = 内置默认（全部不限）；global = 存着的全局上限（null = 都用内置默认）；hasGlobal = 服务端有全局上限这一项（老服务端没有）。
 *   上限的值 0 = 不限。hints：擅长表 [{ id, label, hint, hintBy }]，null = 还没拿到。
 * mem：normPath(空间路径) → GET /api/collab/memory 的回包。err / busy：行键 → 一句说明 / 排着或在路上。
 * pend：normPath(空间路径) → 排队中的意图（写队列的镜像，界面叠在登记上显示）。
 * reset：行键 → 计数。这一行的改动没生效（失败、确认框取消、算不出请求体）时加一：桌面的开关与下拉自己先翻了，
 *   而它们的入参可能一直没变（例如关之前的确认被取消），只有这一处按它重挂一次回到真实状态，别的控件不动。
 */
export const collabSet = $state({
  spaces: null, defaults: {}, range: {}, builtin: {}, global: null, hasGlobal: false, noApi: false, loadErr: '',
  hints: null, hintsErr: '',
  mem: {}, err: {}, busy: {}, pend: {}, reset: {},
});

// 行键：详情里的 '<键>|agent:<id>' '<键>|ask' '<键>|debug' '<键>|lim:<项>' '<键>|limits'（四项一起恢复默认）'<键>|mem' '<键>|off'、
// 擅长 'hint:<id>'、全局上限 'g|lim:<项>' 'g|limits'。
// 12-13 起列表页不再开关协作空间（设为 / 取消在四个分页侧栏的文件夹菜单里），关闭只在详情页最后一行。
export const rk = (key, part) => key + '|' + part;

/** 四个上限的名字（术语照落地方案第 6 节）。 */
export function limitName(k) {
  if (k === 'maxLive') return t('同时运行的会话');
  if (k === 'maxChildren') return t('单个会话可派出的会话');
  if (k === 'maxStreak') return t('连续自动轮次');
  if (k === 'maxDepth') return t('派发层数');
  return String(k || '');
}

/** 一项上限的值在界面上的写法：0 = 不限。 */
export const limitText = (n) => (n === UNLIMITED ? t('不限') : String(n));

/** 记忆目录的来源（memorySource）在界面上的叫法。 */
export function memorySourceName(src) {
  if (src === 'pinned') return t('手动指定');
  if (src === 'legacy') return t('沿用原有设置');
  if (src === 'claude-config') return t('Claude 设置中的记忆目录');
  if (src === 'claude-memory') return t('Claude 记忆目录');
  if (src === 'workspace') return t('协作空间内的 memory 文件夹');
  return '';
}

/** 服务端拒绝 → 写在那一行上的一句。服务端的原话只拿来判类，不上界面；认不出的一律「保存失败（状态码）」（读的时候是「读取失败」）。 */
export function errMsg(e, { load = false } = {}) {
  switch (errorKind(e)) {
    case 'outside': return t('所选文件夹不在你的工作空间内');
    case 'system': return t('不可使用系统目录');
    case 'data': return t('不可使用数据目录');
    case 'root': return t('不可使用磁盘根目录');
    case 'network': return t('不可使用网络路径');
    case 'self': return t('不可使用协作空间本身或其上级目录');
    case 'broad': return t('不可使用主目录、整个工作空间或其上级目录');
    case 'missing': return t('文件夹不存在');
    case 'notdir': return t('所选项目不是文件夹');
    case 'range': return t('超出可选范围');
    case 'long': return t('最多 {n} 字', { n: HINT_MAX });
    case 'full': return t('协作空间数量已达上限');
    case 'denied': return t('无修改权限');
    case 'offline': return t('网络连接失败');
    default: {
      const code = Number(e && e.status) || 0;
      if (load) return code ? t('读取失败（{code}）', { code }) : t('读取失败');
      return code ? t('保存失败（{code}）', { code }) : t('保存失败');
    }
  }
}

// —— 读 ——
let spacesSeq = 0, hintsSeq = 0;
/** 最近发出的那次读：先发的被它顶掉时跟着它走，等的人拿到的才是新的一份（写完重读核对时，总线恰好也要重拉） */
let spacesRead = Promise.resolve(), hintsRead = Promise.resolve();
const memSeq = {};

/** 拉协作空间的完整条目（S4）。老服务端（404）：上限与记忆目录那几组不画，开关照常。 */
export function loadSpaces() {
  const my = ++spacesSeq;
  const superseded = () => (spacesRead === p ? undefined : spacesRead);   // 被写入的回包顶掉的，屏幕上已经是新的
  const p = getSpaces().then((r) => {
    if (my !== spacesSeq) return superseded();
    const c = cleanSpaces(r);
    collabSet.spaces = c.spaces; collabSet.defaults = c.defaults; collabSet.range = c.range;
    collabSet.builtin = c.builtin; collabSet.global = c.global; collabSet.hasGlobal = c.hasGlobal;
    collabSet.noApi = false; collabSet.loadErr = '';
  }, (e) => {
    if (my !== spacesSeq) return superseded();
    if (e && e.status === 404) { collabSet.noApi = true; collabSet.spaces = null; collabSet.loadErr = ''; return; }
    collabSet.loadErr = isGone(e) ? '' : errMsg(e, { load: true });
  });
  return (spacesRead = p);
}

/** 拉擅长表。 */
export function loadHints() {
  const my = ++hintsSeq;
  const superseded = () => (hintsRead === p ? undefined : hintsRead);
  const p = getAgents().then((r) => {
    if (my !== hintsSeq) return superseded();
    collabSet.hints = cleanHints(r && r.agents);
    collabSet.hintsErr = '';
  }, (e) => {
    if (my !== hintsSeq) return superseded();
    collabSet.hintsErr = errMsg(e, { load: true });
  });
  return (hintsRead = p);
}
const cleanHints = (list) => (Array.isArray(list) ? list : []).filter((a) => a && typeof a.id === 'string' && a.id)
  .map((a) => ({ id: a.id, label: String(a.label || a.id), hint: String(a.hint || ''), hintBy: a.hintBy === 'user' ? 'user' : String(a.hintBy || 'default') }));

/** 拉某个协作空间的记忆状态（详情页露面时、改过记忆目录后）。出错不报：这一行退回只看登记。 */
export function loadMemory(path) {
  const k = normPath(path);
  if (!k) return Promise.resolve();
  const my = memSeq[k] = (memSeq[k] || 0) + 1;
  return getMemory(path).then((r) => { if (memSeq[k] === my) collabSet.mem[k] = r && typeof r === 'object' ? r : null; }, () => {});
}
export const memOf = (path) => collabSet.mem[normPath(path)] || null;

// —— 挂载计数：第一个面板挂上时拉数据、订阅总线；最后一个卸下时退订 ——
let mounts = 0, offBus = null;
/** 面板在 $effect 里调，回卸载函数。read 为假：只订阅，这一次的数据由调用方自己取（新外壳的适配层）。 */
export function mountCollabSettings(read = true) {
  mounts++;
  if (mounts === 1) untrack(() => {
    offBus = busOn((ev) => {
      const type = ev && ev.type;
      // 写队列没排空时不重拉：中途的登记会盖掉刚落定的那份；排空时会拉一次
      if (type === 'collab.space' || type === 'hello') { if (!writer.busy()) loadSpaces(); }
      else if (type === 'collab.agents') loadHints();
      else if (type === 'collab.memory' && ev.ws && collabSet.mem[normPath(ev.ws)] !== undefined) loadMemory(ev.ws);
    });
    if (read) { loadSpaces(); loadHints(); }
    refreshOverview('settings');
  });
  return () => {
    mounts = Math.max(0, mounts - 1);
    if (!mounts && offBus) { offBus(); offBus = null; }
  };
}

// —— 视图 ——
/** 工作空间表对上登记：on = 协作空间（列表页只列这一组）；off = 其余工作空间（只用来认出直达了一个已经不是协作空间的文件夹）。 */
export const collabRows = () => spaceRows(hub.workspaces, collabSet.spaces);
/** 能参与的几家（总览给的这个身份能用的 agent，四家的固定顺序）。 */
export const collabAgents = () => availableAgents(hub.agents);
/** 根页 / 侧栏那一行的状态：协作空间的个数（总览里的，设置没打开时也有）。 */
export const collabSpaceCount = () => (hub.workspaces || []).filter((w) => w && w.collab && !w.temp).length;
export { collabOn };

/** 手机外壳的页标题（Settings.svelte 的 titleOf 转到这里）。 */
export function collabTitle(pid) {
  const p = parsePid(pid);
  if (!p) return '';
  if (p.page === 'list') return t('协作');
  if (p.page === 'hint') return agentName(p.key);
  if (p.page === 'limit') return limitName(p.limit);
  const r = rowOf(collabRows(), p.key);
  return r ? r.name : baseName(p.key);
}

// —— 写 ——
const setBusy = (k, v) => { if (v) collabSet.busy[k] = true; else delete collabSet.busy[k]; };
const setErr = (k, msg) => { if (msg) collabSet.err[k] = msg; else delete collabSet.err[k]; };
const bumpReset = (k) => { collabSet.reset[k] = (collabSet.reset[k] || 0) + 1; };

// 回包里的 space 是完整条目、但没有工作空间键：按路径换进本地登记（键留原来的），删掉的按路径拿掉。
// 换进来的这一刻作废还在路上的整份重拉（它可能是这一发落定之前的样子）
function applySpace(path, space, key) {
  const list = Array.isArray(collabSet.spaces) ? collabSet.spaces : null;
  if (!list) return;
  spacesSeq++;
  const i = list.findIndex((s) => samePath(s.path, path) || (space && samePath(s.path, space.path)));
  if (!space) { if (i >= 0) collabSet.spaces = list.filter((_, j) => j !== i); return; }
  const one = cleanSpaces({ spaces: [{ ...space, key: (i >= 0 && list[i].key) || key || '' }] }).spaces[0];
  if (!one) return;
  collabSet.spaces = i >= 0 ? list.map((s, j) => (j === i ? one : s)) : [...list, one];
}

const wctx = () => ({ available: collabAgents(), defaults: collabSet.defaults, range: collabSet.range });
let memTouched = new Set();
const writer = createSpaceWriter({
  send: (body) => setSpace(body),
  ctx: wctx,
  // 一发落定：先把新登记换进来，再由 onChange 撤掉它的意图——界面上同一项不会先退回旧值
  onSuccess: (path, body, r) => {
    applySpace(path, body.on ? (r && r.space) || null : null);
    if (body.on && body.memoryDir !== undefined) memTouched.add(path);
    refreshOverview('settings');
  },
  onChange: (path) => {
    const k = normPath(path), list = writer.pending(path);
    if (list.length) collabSet.pend[k] = list.map((it) => ({ ...it }));
    else delete collabSet.pend[k];
    // 整个队列排空：拉一次带键的整份登记，改过记忆目录的问一次记忆状态
    if (!writer.busy()) {
      loadSpaces();
      for (const p of memTouched) loadMemory(p);
      memTouched = new Set();
    }
  },
});

/** 界面上显示的那条登记：已落定的叠上排队中的意图（开关、派发前确认、上限）。 */
export function viewEntry(row) {
  if (!row || !row.entry) return null;
  const pend = collabSet.pend[normPath(row.path)];
  return pend && pend.length ? foldIntents(row.path, row.entry, pend, wctx()) : row.entry;
}

/** 这个空间的「关闭协作」排着或在路上：详情页的控件都置灰（排在它后面的改动落定时空间已经关了，写队列也不会再发）。 */
export function closing(row) {
  const pend = row && collabSet.pend[normPath(row.path)];
  return !!pend && pend.some((it) => it && it.type === 'off');
}

// 算不出请求体的意图写在那一行上的一句。'off'（排在「关闭协作」后面、空间已经关了）不报：静默丢掉，开关回到真实状态
const REASON = { range: () => t('超出可选范围') };
/** 排一发写；errKey = 出错时写在哪一行（也是这一行的「排着」标记，同一行没落定前不再接第二下）。回成没成。 */
async function write(errKey, row, intent) {
  if (!row || collabSet.busy[errKey]) return false;
  setBusy(errKey, true);
  setErr(errKey, '');
  const res = await writer.enqueue(row.path, row.entry || null, intent);
  setBusy(errKey, false);
  if (!res.ok) {
    setErr(errKey, res.error ? errMsg(res.error) : (REASON[res.reason] || (() => ''))());
    bumpReset(errKey);
  }
  return res.ok;
}

/** 详情页最后一行「关闭协作」：先确认（参与名单、上限、记忆目录的设置一并清掉，记忆文件保留）。回成没成。 */
export async function turnOffSpace(row) {
  const errKey = row ? rk(row.key, 'off') : '';
  if (!row || collabSet.busy[errKey]) return false;
  setBusy(errKey, true);   // 确认框开着时「关闭协作」保持置灰，不接第二下
  let ok = false;
  try {
    ok = await uiConfirm(t('关闭「{name}」的协作？', { name: row.name }), {
      detail: t('参与的 agent、上限与记忆目录的设置将一并清除，记忆文件保留。'), okLabel: t('关闭协作'), danger: true,
    });
  } finally { setBusy(errKey, false); }
  if (!ok) { bumpReset(errKey); return false; }
  return write(errKey, row, { type: 'off' });
}

/** 拨某一家参不参与。最后一家不能关（开关置灰；万一还是点到了，算不出请求体、不发）。 */
export const setAgent = (row, id, on) => write(rk(row.key, 'agent:' + id), row, { type: 'agent', id, on: !!on });

/** 派发前确认（askFirst）。 */
export const setAskFirst = (row, on) => write(rk(row.key, 'ask'), row, { type: 'ask', on: !!on });

/** 协作调试（debug）：开着时四家会话把协作机制的问题记进反馈文件夹（feedback.collab）。 */
export const setDebug = (row, on) => write(rk(row.key, 'debug'), row, { type: 'debug', on: !!on });

/** 改一项上限；value 为 null = 这一项恢复默认。越界的不发，错误写在那一行。 */
export const setLimit = (row, k, value) => write(rk(row.key, 'lim:' + k), row, { type: 'limit', k, value });
/** 四项上限一起恢复默认。 */
export function resetLimits(row) {
  for (const k of LIMIT_KEYS) setErr(rk(row.key, 'lim:' + k), '');
  return write(rk(row.key, 'limits'), row, { type: 'limits' });
}

// —— 全局上限（12-13）：整份替换，一次只发一发（下一发要按上一发落定后的全局算） ——
const gk = (k) => 'g|lim:' + k;
/** 全局上限有一发排着或在路上（全局那一组的控件都置灰）。 */
export const globalBusy = () => Object.keys(collabSet.busy).some((k) => k.startsWith('g|'));
// 回包换进来：defaults（空间里跟随全局的那几项）当场跟着变；随后的 collab.space 事件会再拉一次整份
function applyGlobal(r) {
  const c = cleanSpaces({ defaults: r && r.defaults, range: collabSet.range, builtin: collabSet.builtin, global: r && r.global });
  if (Object.keys(c.defaults).length) collabSet.defaults = c.defaults;
  collabSet.global = c.global;
}
async function writeGlobal(errKey, limits) {
  if (globalBusy()) { bumpReset(errKey); return false; }
  setBusy(errKey, true);
  setErr(errKey, '');
  try {
    applyGlobal(await setGlobalLimits(limits));
    return true;
  } catch (e) {
    setErr(errKey, errMsg(e));
    bumpReset(errKey);
    return false;
  } finally {
    setBusy(errKey, false);
  }
}
/** 改一项全局上限；value 为 null = 这一项回内置默认。 */
export function setGlobalLimit(k, value) {
  const r = limitsWith(collabSet.global, k, value, collabSet.builtin, collabSet.range);
  if (!r.ok) { setErr(gk(k), t('超出可选范围')); bumpReset(gk(k)); return Promise.resolve(false); }
  return writeGlobal(gk(k), r.limits);
}
/** 四项全局上限一起回内置默认。 */
export function resetGlobalLimits() {
  for (const k of LIMIT_KEYS) setErr(gk(k), '');
  return writeGlobal('g|limits', null);
}

/** 钉住记忆目录（绝对路径）；dir 为 '' = 恢复自动判定。 */
export const setMemoryDir = (row, dir) => write(rk(row.key, 'mem'), row, { type: 'mem', dir: String(dir || '') });

/** 改擅长表的一句；text 为空 = 恢复默认。超长的不发。 */
export async function saveHint(id, text) {
  const k = 'hint:' + id;
  const b = hintBody(id, text);
  if (!b.ok) { setErr(k, t('最多 {n} 字', { n: HINT_MAX })); return false; }
  if (collabSet.busy[k]) return false;
  setBusy(k, true);
  setErr(k, '');
  try {
    const r = await setAgentHints(b.hints);
    if (r && Array.isArray(r.agents)) collabSet.hints = cleanHints(r.agents);
    else loadHints();
    refreshOverview('settings');
    return true;
  } catch (e) {
    setErr(k, errMsg(e));
    return false;
  } finally {
    setBusy(k, false);
  }
}

// —— 新设置外壳（web/src/settings/adapters/collab、space）用的 ——
// 同一份状态、同一个写队列；没写成就把原因抛出去，行上的「正在保存」「保存失败」由那边画，不进 err / busy。
const declined = (msg) => Object.assign(new Error(msg), { rejected: true });
/** 排一发对某个协作空间的改动，等它有结果。 */
export async function sendSpace(row, intent) {
  const res = await writer.enqueue(row.path, row.entry || null, intent);
  if (res.ok) return { body: res.body };
  if (res.error) throw res.error;
  throw declined(res.reason === 'last' ? t('至少保留一个 agent') : res.reason === 'off' ? t('此文件夹已不再是协作空间') : res.reason === 'range' ? t('超出可选范围') : t('保存失败'));
}
// 全局上限是整份替换：前一发落定以后才算下一发的请求体
let globalLine = Promise.resolve();
/** k 为空 = 四项一起回内置默认；value 为 null = 这一项回内置默认。 */
export function sendGlobalLimit(k, value) {
  const run = async () => {
    const r = k ? limitsWith(collabSet.global, k, value, collabSet.builtin, collabSet.range) : { ok: true, limits: null };
    if (!r.ok) throw declined(t('超出可选范围'));
    const got = await setGlobalLimits(r.limits);
    applyGlobal(got);
    return got || {};
  };
  const p = globalLine.then(run, run);
  globalLine = p.catch(() => {});
  return p;
}
/** 改擅长表的一句；空 = 恢复默认。 */
export async function sendHint(id, text) {
  const b = hintBody(id, text);
  if (!b.ok) throw declined(t('最多 {n} 字', { n: HINT_MAX }));
  const r = await setAgentHints(b.hints);
  if (r && Array.isArray(r.agents)) { hintsSeq++; collabSet.hints = cleanHints(r.agents); }   // 写之前发出的读，回来的是旧的一句
  refreshOverview('settings');
  return r || {};
}

// —— 设置搜索的条目（两套外壳各一种写法；只列此刻看得见的：这套功能开着，协作空间取总览里已开的） ——
// 擅长那几行：拿到擅长表就照它（列表页画的就是它），设置还没打开过时先用总览里能用的几家
const hintIds = () => (collabSet.hints ? hintRows(collabSet.hints).map((a) => a.id) : collabAgents());
/** 手机外壳（settings/ios/search.svelte.js 的 add(标题, 页面栈, { path, k, kw })）。 */
export function collabTouchIndex(add) {
  if (!collabOn()) return;
  const P = [t('协作')];
  add(t('协作'), [PID_LIST], { kw: t('协作空间 跨 agent 派发 共用记忆 collaboration') });
  for (const k of LIMIT_KEYS) add(limitName(k), [PID_LIST], { path: [...P, t('全局上限')], k: 'glim:' + k, kw: t('全局上限') + ' ' + t('不限') });
  add(t('敏感操作须本人批准'), [PID_LIST], { path: [...P, t('审批')], k: 'own', kw: t('审批 代答 代批 本人 助手 插件 approval') });
  // 「各 agent 擅长」：一家一行，命中时列表页那一行亮两下
  for (const id of hintIds()) add(agentName(id), [PID_LIST], { path: [...P, t('各 agent 专长')], k: 'hint:' + id, kw: t('擅长 专长 分工 适合的任务') });
  for (const r of spaceRows(hub.workspaces, null).on) {
    const st = [PID_LIST, pidSpace(r.key)], sp = [...P, r.name];
    add(r.name, st, { path: P, kw: t('协作空间') + ' ' + r.path });
    add(t('参与的 agent'), st, { path: sp, k: 'agents' });
    add(t('派发前确认'), st, { path: sp, k: 'askFirst', kw: t('确认 派发') });
    add(t('协作调试'), st, { path: sp, k: 'debug', kw: t('调试 反馈 问题') });
    for (const k of LIMIT_KEYS) add(limitName(k), st, { path: sp, k: 'lim:' + k, kw: t('上限') });
    add(t('记忆目录'), st, { path: sp, k: 'memory', kw: t('共用记忆 memory') });
  }
}
/** 桌面外壳（SettingsDesktop.svelte 的 INDEX：{ sec, sub?, id, label, keys }；id 同时是那一行的搜索闪烁键）。 */
export function collabDeskIndex() {
  if (!collabOn()) return [];
  const out = [
    { sec: 'collab', id: 'collab', label: t('协作空间'), keys: t('协作 跨 agent 派发 共用记忆 collaboration') },
    ...LIMIT_KEYS.map((k) => ({ sec: 'collab', id: 'collab-glim:' + k, label: t('全局上限') + ' · ' + limitName(k), keys: t('上限') + ' ' + t('不限') })),
    { sec: 'collab', id: 'collab-own', label: t('敏感操作须本人批准'), keys: t('审批 代答 代批 本人 助手 插件 approval') },
    ...hintIds().map((id) => ({ sec: 'collab', id: 'collab-hint:' + id, label: t('各 agent 专长') + ' · ' + agentName(id), keys: t('擅长 专长 分工 适合的任务') })),
  ];
  for (const r of spaceRows(hub.workspaces, null).on) {
    const sub = 'sp:' + r.key, at = (s) => r.name + ' · ' + s;
    out.push({ sec: 'collab', sub, id: 'collab-sp:' + r.key, label: r.name, keys: t('协作空间') + ' ' + r.path });
    out.push({ sec: 'collab', sub, id: 'collab-agents:' + r.key, label: at(t('参与的 agent')), keys: '' });
    out.push({ sec: 'collab', sub, id: 'collab-ask:' + r.key, label: at(t('派发前确认')), keys: t('确认 派发') });
    out.push({ sec: 'collab', sub, id: 'collab-debug:' + r.key, label: at(t('协作调试')), keys: t('调试 反馈 问题') });
    for (const k of LIMIT_KEYS) out.push({ sec: 'collab', sub, id: 'collab-lim:' + k + ':' + r.key, label: at(limitName(k)), keys: t('上限') });
    out.push({ sec: 'collab', sub, id: 'collab-mem:' + r.key, label: at(t('记忆目录')), keys: t('共用记忆 memory') });
  }
  return out;
}
