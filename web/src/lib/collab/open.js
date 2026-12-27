// 统一的「打开某家某会话」：主页通览里点一行、通知横幅、各分页里的会话卡、dimensio 里点别家会话，都走这一个。
// 在它之前四五处各认两三家（agentUi 的通知入口不认 dimensio、Claude 页的会话卡把 Codex 的 id 交给 Claude 自己的 openSession……）。
//
//   openAgentSession({ agent, sessionId, from, radius })
//     agent      claude / agy / codex / dimensio，必须给。信封里的 agent 为 '' 是「和收信的同一家」，调用方自己换成本页那一家再传；
//                这里不猜（猜成 Claude 的话，Antigravity 页里点同家的会话卡会被带去 Claude 页）
//     sessionId  那一家的会话 id；空 = 刚开、还没拿到 id，只进分页
//     from       从哪个元素长出来（主页通览里那一行的 .hit）；不给 = 现有行为（从 Dock 上的入口长出，或分页之间纵深淡换）
//     radius     起点的圆角（缺省 16，同样稿）
//     signal     可选，AbortSignal：调用方那边叫停了（手机下拉面板里点了一条、没等到又收起）。当场放掉「正在打开」——马上再点同一条
//                不会被当成连点挡回；取到分块后不切会话也不跳
//   回 true = 去了；false = 这个分页没对这个身份开放（已提示）、认不出是哪一家、那一家的数据层没取下来（已提示，可以再点）、
//   同一条正在打开（连点的第二下被挡回）、被后来的一次打开顶替了，或等分块期间用户已经去了别的页面（这两种不跳、不提示）。
//
// 一次只算最新的一条：从调用的那一刻（还没开始取分块）到转场起步，openBusy() 为真、opening() 给出正在打开的是哪一行（响应式，
// 界面拿它给那一行反馈）——都指最新的那一次。这期间再来一次打开别的会话：新的顶替旧的（旧的取到分块后发现自己不是最新的就放弃）；
// 同一条再来一次（连点）直接回 false。转场起步之后由转场引擎自己的 ui.morphing 接着挡。
//
// 顺序（和原来的通知入口相反）：【先】让目标分页切到那条会话，【再】开转场——转场拍的新快照里就已经是那条会话，
// 而不是上一条。Claude / Antigravity / Codex 三页保活，藏着时也能切；dimensio 页懒加载，记下 id 由它起好后自己打开。
// 「这一行长成分页、返回收回到这一行」：转场用现有的页面引擎（lib/pageMorph.js），这里只登记一个收回落点。
import { tick } from 'svelte';
import { ui, session, screenOn } from '../state.svelte.js';
import { showToast } from '../toast.svelte.js';
import { t } from '../i18n.js';
import { WINDOW_PAGE, isPageWindow, hasDesktopPageWindows, routeToPageWindow } from '../windowPage.svelte.js';
import { goto, setReturnTo } from '../pageMorph.js';
import { recoverStaleChunk } from '../staleGuard.js';
import { screenOf } from './agents.js';
import { collabView, noteViewed, opening, setOpening } from './hub.svelte.js';
import { findRow } from './viewCore.js';

export { opening };

const SWITCH_WAIT_MS = 120;   // 切会话后最多等这么久再开转场（让页面先换成那条会话的缓存或骨架）
const LOAD_WAIT_MS = 15_000;  // 取那一家的数据层分块最多等这么久（网络断着时 import() 可能一直悬着）
const ROUTE_WAIT_MS = 5000;   // 转给独立分页窗口最多等这么久（IPC 挂住时不把「正在打开」一直挂着）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 等 p，最多 ms 毫秒；到点就抛出去
function within(p, ms, what) {
  let timer = 0;
  return Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(what + ' timed out')), ms); })]).finally(() => clearTimeout(timer));
}

let seq = 0;          // 第几次打开；只有最新的那一次算数
let inFlight = 0;     // 正在打开的那一次的序号（0 = 没有）
let inFlightKey = '';
/** 有一条正在打开、转场还没起步（指最新的那一次）。 */
export function openBusy() { return inFlight > 0; }
// 只有最新的那一次能复位：被顶替的那一次收尾时不碰后来那一次的「正在打开」
function release(my) { if (!inFlight || inFlight !== my) return; inFlight = 0; inFlightKey = ''; setOpening(null); }

// 各家分页此刻开着哪条会话（收回时判断「这一页还是不是那一行」）。Claude 的在全局状态里；Antigravity / Codex 的数据层是懒加载分块，
// 打开过才有；dimensio 的在它自己的前端里，由 HarnessPage 登记。
const mods = { agy: null, codex: null };
const probes = new Map();
const lastOpen = new Map();   // 注销登记那一刻它开着哪条
/**
 * 分页登记「我此刻开着哪条会话」：fn() → 会话 id（没有回 ''）。dimensio 页用（components/HarnessPage.svelte）。
 * 回注销函数；传 null 也是注销。注销时记下那一刻开着的那条：dimensio 页离开即卸载，而「返回收回到这一行」是在它卸载【之后】
 * 才来问的——那时要答的正是「它关掉前开着哪条」。
 */
export function registerPageSession(agent, fn) {
  if (typeof fn === 'function') {
    probes.set(agent, fn);
    lastOpen.delete(agent);
    return () => { if (probes.get(agent) === fn) registerPageSession(agent, null); };
  }
  const old = probes.get(agent);
  if (old) { try { lastOpen.set(agent, String(old() || '')); } catch {} }
  probes.delete(agent);
  return () => {};
}
/** 这一家的分页此刻开着哪条会话（那一页已经卸载的，是它卸载前开着的那条）；不知道（那一页的代码还没加载过）回 null。 */
export function pageSessionOf(agent) {
  const a = String(agent || '');
  try {
    if (probes.has(a)) return String(probes.get(a)() || '');
    if (lastOpen.has(a)) return lastOpen.get(a);
    if (a === 'claude') return session.id || '';
    if (a === 'agy') return mods.agy ? String(mods.agy.agy.sessionId || '') : null;
    if (a === 'codex') return mods.codex ? String(mods.codex.codex.sessionId || '') : null;
  } catch {}
  return null;
}

// 各家的数据层。Claude 的在主包里；Antigravity / Codex 的是懒加载分块，首次要等它下来
const LOADERS = {
  claude: () => import('../chat.svelte.js'),
  agy: () => import('../agy/store.svelte.js'),
  codex: () => import('../codex/store.svelte.js'),
};
// 取那一家的数据层；取不到或等太久就抛出去（调用方复位、提示，用户可以再点）
function loadStore(agent) { return within(LOADERS[agent](), LOAD_WAIT_MS, 'store load'); }

// 让那一家的分页切到这条会话（m = 它的数据层）。不等它把历史拉完：会话 id 一换过来（缓存 / 骨架已经上屏）就算数，最多等 SWITCH_WAIT_MS
async function switchSession(agent, id, m) {
  let p = null, shown = () => true;
  if (agent === 'claude') {
    p = m.openSession(id);
    shown = () => session.id === id;
  } else if (agent === 'agy') {
    mods.agy = m;
    if (m.agy.sessionId !== id) p = m.openAgySession(id);
  } else if (agent === 'codex') {
    mods.codex = m;
    if (m.codex.sessionId !== id) p = m.openThread(id);
  }
  if (!p) return;
  let done = false;
  Promise.resolve(p).catch(() => {}).then(() => { done = true; });
  const end = Date.now() + SWITCH_WAIT_MS;
  while (!done && !shown() && Date.now() < end) await sleep(16);
}

const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&'));
const onPage = (el) => { try { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1; } catch { return false; } };

// 收回落点：主页排好版之后才被调。依次找——那条会话此刻的那一行（可能已经换了位置）→ 它所在工作空间的卡头 → null（回落到 Dock 图标）。
// 分页里的会话已经被换成别的了：这一页此刻已经不是那一行，直接回 Dock 图标。
function returnTarget(agent, sessionId, rowKey, wsKey) {
  if (sessionId) { const cur = pageSessionOf(agent); if (cur !== sessionId) return null; }
  if (typeof document === 'undefined') return null;
  const view = collabView();
  const row = (rowKey && view.sess[rowKey]) || (sessionId ? findRow(view, { agent, sessionId }) : null);
  const key = row ? row.id : rowKey;
  // 限定在通览自己的容器里找（.collab-home：.ov 这类类名别的组件也在用，作用域样式互不相干，但选择器会撞）。
  // 依次：详情卡里的那一行（从详情里点进去的，回来时详情还开着）→ 主页上以它为规划者的那一块 → 它所在的组的那一块
  //（成员没有自己的块）→ 它所在工作空间的那一叠最前的一块。块的圆角是 22，详情里的行是 16。
  // 块只认看得见的：叠在后面的（.back，透明）与正让位给详情卡的（.lift）有矩形、却不在眼前
  const SEEN = '.slot:not(.back):not(.lift)';
  const q = (sel) => { const el = document.querySelector(sel); return el && onPage(el) ? el : null; };
  if (key) {
    const inDetail = q(`.collab-home > .dt [data-sid="${esc(key)}"] .hit`);
    if (inDetail) return { el: inDetail, radius: 16, bump: 1.02 };
    const block = q(`.collab-home > .ov ${SEEN} > .nc[data-sid="${esc(key)}"] > .hit`);
    if (block) return { el: block, radius: 22, bump: 1.02 };
  }
  const gid = row && row.group;
  if (gid) {
    const block = q(`.collab-home > .ov ${SEEN} > .nc[data-g="${esc(gid)}"] > .hit`);
    if (block) return { el: block, radius: 22, bump: 1.02 };
  }
  const ws = row ? row.ws : wsKey;
  if (ws) {
    const front = q(`.collab-home > .ov [data-ws="${esc(ws)}"] ${SEEN} > .nc > .hit`);
    if (front) return { el: front, radius: 22, bump: 1.02 };
  }
  return null;
}

export async function openAgentSession({ agent, sessionId = '', from = null, radius = 16, signal = null } = {}) {
  const a = String(agent || '');
  const screen = screenOf(a);
  if (!screen || signal?.aborted) return false;
  if (!screenOn(screen)) { showToast(t('此分页未向你开放'), 'err'); return false; }
  const id = sessionId ? String(sessionId) : '';
  const key = a + ':' + id;
  if (inFlight && inFlightKey === key) return false;  // 同一条还没进到分页：连点的第二下不接

  // 从主页通览的哪一行来的（返回时收回到它）：起点元素所在的行与工作空间卡
  let rowKey = '', wsKey = '';
  try { rowKey = from?.closest?.('[data-sid]')?.dataset?.sid || ''; wsKey = from?.closest?.('[data-ws]')?.dataset?.ws || ''; } catch {}
  const row = (rowKey && collabView().sess[rowKey]) || (id ? findRow(collabView(), { agent: a, sessionId: id }) : null);

  // 在开始取分块之前就置位：从这一刻到转场起步，这一次就是「正在打开」的那一次；之前还在等分块的那一次就此作废
  const my = ++seq;
  inFlight = my; inFlightKey = key;
  setOpening({ agent: a, sessionId: id, sid: row ? row.id : rowKey });
  // 发起时用户在哪一页：取完分块回来发现已经去了别的页面（等不及先走了），就不再把人拽过去
  const startScreen = ui.screen;
  const stale = () => my !== seq || ui.screen !== startScreen || !!signal?.aborted;
  signal?.addEventListener('abort', () => release(my), { once: true });
  try {
    // 桌面壳开着独立分页窗口、而这一页不是那一家的：转给对应的窗口或主窗，不把当前独立窗跳歪（同通知入口的现有分支）。
    // IPC 挂住时到点按失败复位
    if (isPageWindow() && WINDOW_PAGE !== screen && hasDesktopPageWindows()) {
      try { await within(routeToPageWindow({ key: screen, action: 'open-session', func: a, sessionId: id }), ROUTE_WAIT_MS, 'route'); }
      catch (e) { if (/timed out/.test(String(e && e.message))) return false; }
      return true;
    }
    // 盖在页面上的层先收掉：设置 / 定时任务 / 登录卡挡着，换了页用户也看不见
    ui.settingsOpen = false; ui.routinesOpen = false; ui.loginOpen = false;

    if (id) {
      if (a === 'dimensio') ui.hxOpenSession = id;      // HarnessPage 等 dimensio 起好后打开它
      else {
        let m = null;
        try { m = await loadStore(a); } catch (e) {
          if (stale()) return false;                      // 已经被顶替 / 用户已经走了：不提示
          // 那一家的数据层没取下来（断网、等太久）：它的页面和数据层在同一批分块里，进去也是空白——不进，复位，可以再点。
          // 是构建换过之后的旧分块就整页刷新自愈（lib/staleGuard.js），那种情况不用提示
          if (!recoverStaleChunk(e)) showToast(t('打开失败'), 'err');
          return false;
        }
        if (stale()) return false;                        // 取到了，但这一次已经作废：不切会话、不跳
        try { await switchSession(a, id, m); } catch { /* 切会话出错（接口不通）：照样进分页，页面自己会报 */ }
      }
      await tick();
      if (stale()) return false;
    }
    // 已经在那一页（分页里点别的会话卡）不转场；在主页 = 从起点长出；在别的分页 = 纵深淡换
    const fromHome = ui.screen === 'home';
    const moving = goto(screen, from && fromHome ? { from, radius } : {});
    if (from && fromHome) setReturnTo(screen, () => returnTarget(a, id, row ? row.id : rowKey, row ? row.ws : wsKey));
    if (row) noteViewed(row.id);
    release(my);                                         // 转场已经起步：接下来由引擎的 ui.morphing 挡着
    await moving;
    return true;
  } finally {
    release(my);
  }
}
