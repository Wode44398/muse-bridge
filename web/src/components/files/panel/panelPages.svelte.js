// 工作空间（手机 FilesPanel）的页栈：进文件夹＝推入一页，返回＝推出（也可以横着拖回去），换位置＝旧的退后、新的浮上来。
// 栈就是「位置根 → … → 当前文件夹」这一串；每一页一个页模型（路径、列表、加载态、滚动位置、派生出的文件夹 / 文件 / 最近 / 空态）。
// 只有栈顶和它下面一页挂着（横拖返回时底下那页要立刻看得见），再往下的只留模型：列表在内存缓存里，滚动位置记在模型上。
// 列表的增删、排序、搜索都经 reflow 走 FLIP：留下来的滑到新位置，新来的弹出来，走掉的在原位留影淡掉。
// 弹簧与时序照设计稿 bridge build/bridge前端设计/workspace-redesign-demo/phone.js。
// P 是外壳（FilesPanel.svelte）交出来的状态与动作视图，见那边的 P。
import { flushSync, tick, untrack } from 'svelte';
import { t, tr } from '../../../lib/i18n.js';
import { api } from '../../../lib/api.js';
import { isAlbumDir, viewFor, watchMeta } from '../../../lib/fileGrid.js';
import { localList } from '../../../lib/localfs.js';
import { nativeWorkspaceList } from '../../../lib/nativeDesktop.js';
import { filterFilesByName } from '../../../lib/files-business.js';
import { ROOT_LIST_KEY, forgetRoot, recallRoot, recallRootMeta, rememberRoot, rememberRootMeta } from '../../../lib/files/lastSeen.js';
import M from '../../../lib/files/wsMotion.js';
import { MOVE_TOL } from '../../../lib/dragdrop.svelte.js';
import { foldOpen, ghostOut, revealBlocks } from './panelFx.js';
import { isHid } from './panelLook.js';
import { chainOf, planNav } from './panelStack.js';

export const NO_META = { truncated: false, total: 0 };
const SKEL_AFTER = 140, SKEL_MIN = 260;   // 等超过这么久才出骨架；出了至少留这么久（一闪而过的骨架比没有更难看）
const PULL_AT = 62;                       // 下拉刷新：拉过这么多松手才刷新
const FLIP_MAX = 700;                     // 一页里的项目多过这个数就不逐项量位置了（上千项的目录，直接到位）
const BATCH = 1500;                       // 服务端列目录一批给这么多；大目录滚到底接着要下一批
const MORE_AT = 1600;                     // 离底部不到这么多像素就去要下一批（滚到底之前就接上，不停顿）
const flush = () => { try { flushSync(); } catch {} };
const dimPrev = (p) => `translateX(${(-30 * (1 - p)).toFixed(2)}%)`;

let pageSeq = 0;
/** 一页的模型。派生的那几组读外壳的显示偏好（排序、隐藏项、搜索词——搜索只作用在栈顶那一页）。 */
export class PageModel {
  key = 'pg' + (++pageSeq);
  kind = 'dir';                       // dir 一个文件夹 | pchome「这台电脑」的位置主页
  lk = '';                            // 列表缓存键（作用域 + 路径）：认「是不是同一页」用
  path = $state('');
  items = $state([]);
  loaded = $state(false);             // 至少拿到过一份列表（缓存也算）
  loading = $state(false);            // 第一份还在路上
  skel = $state(false);               // 骨架显出来了
  loadErr = $state('');
  listMeta = $state(NO_META);
  more = $state(false);               // 下一批还在路上
  moreErr = $state('');               // 下一批没要到（点底部那一行重试）
  meta = $state({});
  leaving = $state(false);
  el = null; sc = null; inner = null; ptr = null;   // 挂上来的元素（PanelBody 经 pageMount 交过来）
  top = 0;                            // 滚动位置（没挂着时靠它恢复）
  pull = 0; refreshing = false; pullSpr = null;
  seq = 0; ctrl = null; skelT = 0; skelAt = 0;
  #P; #keys = new Map(); #kn = 0;
  constructor(P, init) { this.#P = P; Object.assign(this, init); }

  get isTop() { return this.#P.top === this; }
  // 元素的 key：按「名字（搜索结果按相对路径）」发号，改名时把号挪给新名字——同一个元素接着用，图标和缩略图不重来
  keyOf(it) { const n = it.rel || it.name; let k = this.#keys.get(n); if (!k) { k = 'k' + (++this.#kn); this.#keys.set(n, k); } return k; }
  rekey(from, to) { const k = this.#keys.get(from); if (k) { this.#keys.delete(from); this.#keys.set(to, k); } }
  byKey(k) { for (const it of this.visibleAll) if (this.#keys.get(it.rel || it.name) === k) return it; return null; }

  segs = $derived(this.path ? this.path.split('/').filter(Boolean) : []);
  title = $derived.by(() => {
    const P = this.#P;
    if (this.kind === 'pchome') return t('这台电脑');
    return this.segs.length ? P.segLabel(this.segs[this.segs.length - 1], this.segs.length - 1) : P.rootLabel;
  });
  // 本地位置主页（已授权文件夹的列表）/ 未授权引导：不是「一个文件夹的内容」
  safHome = $derived(this.kind === 'dir' && this.#P.isLocal && this.#P.multiRoot && this.#P.localPicked && this.path === '');
  intro = $derived(this.kind === 'dir' && this.#P.isLocal && !this.#P.localPicked);
  isHome = $derived(this.kind === 'pchome' || this.safHome || this.intro);
  q = $derived(this.isTop ? this.#P.q : '');
  visibleAll = $derived.by(() => {
    const P = this.#P;
    if (!this.q) return this.items;
    return P.desktopNative ? P.desktopMatches : P.srvMatches || this.items;
  });
  hidTotal = $derived(this.q ? 0 : this.visibleAll.filter(isHid).length);
  // 有隐藏项、也有普通项：才有「收起」这回事（整个目录全是隐藏项时照常列出，不摆一屏空白）
  hidSwitch = $derived(this.hidTotal > 0 && this.hidTotal < this.visibleAll.length);
  visibleItems = $derived(this.hidSwitch && !this.#P.showHidden ? this.visibleAll.filter((i) => !isHid(i)) : this.visibleAll);
  folders = $derived(this.visibleItems.filter((i) => i.isDir).sort(this.#P.sortCmp));
  files = $derived(this.visibleItems.filter((i) => !i.isDir).sort(this.#P.sortCmp));
  showFolders = $derived(this.q && !this.#P.desktopNative ? filterFilesByName(this.folders, this.q) : this.folders);
  showFiles = $derived(this.q && !this.#P.desktopNative ? filterFilesByName(this.files, this.q) : this.files);
  // 「最近」只在位置根上出：分享只读、选择器、电脑位置（盘根的「最近」是 DumpStack.log 这类系统文件）都不出
  recents = $derived.by(() => {
    const P = this.#P;
    if (this.segs.length || this.q || P.readonly || P.wsPick || P.atPcLoc || P.pcLocal || this.isHome) return [];
    return [...this.files].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, 8);
  });
  gridOn = $derived(!this.isHome);
  albumDir = $derived(this.gridOn && isAlbumDir(this.segs.length ? this.title : '', this.items));
  viewMode = $derived(this.gridOn ? viewFor(this.#P.viewPrefs, this.albumDir) : 'list');
  isEmpty = $derived(!this.loading && !this.skel && !(this.isTop && this.#P.searchBusy) && !this.showFolders.length && !this.showFiles.length);
}

export function createPanelPages(P) {
  // 列表内存缓存（SPA 存活期）：listKey → items；截断信息同样按 listKey 记（服务端对上千项的目录只回前 1500 项）
  const LIST_CACHE = (window.__bridgeFilesListCache ||= new Map());
  const LIST_META = (window.__bridgeFilesListMeta ||= new Map());
  // 这一行的拼法和 lib/files/lastSeen.js 的 ROOT_LIST_KEY 对着（lastSeen.test.js 盯着），改了要一起改
  const listKey = (p) => (P.isLocal ? 'local' : P.desktopNative ? 'dt:' + P.desktopLocationId : P.readonly ? 'share' : 'cloud') + '\x1f' + (P.cloudRoot || '') + '\x1f' + p;

  let stack = $state([]);
  let leaving = $state([]);            // 正在退场的页（还画着）：{ pg, over }——over＝盖在新页上面（推出）/ 垫在底下（换位置）
  let busy = $state(false);            // 横拖返回的收尾还没落定：这会儿不接新的导航
  // 系统返回能退到的最浅一层（深度从 1 数起）。落位那一下（头一次进来、换位置）定在落点；之后往里走不动它，
  // 往外退到比它还浅就跟着变浅。于是返回键只把人自己往里走的那几步退回去，不会把人带到比进来的地方更上面——
  // 工作区里的文件卡落在会话目录，再往上是整块盘；那是屏幕上「上一级」钮的事，不是返回键的事。
  let base = $state(1);
  const top = $derived(stack[stack.length - 1] || null);
  const under = $derived(stack.length > 1 ? stack[stack.length - 2] : null);
  // 挂着的页，自下而上：垫底退场的、栈顶下面那页、栈顶、盖着退场的
  const shown = $derived([...leaving.filter((x) => !x.over).map((x) => x.pg), ...stack.slice(-2), ...leaving.filter((x) => x.over).map((x) => x.pg)]);

  function mkPage(path, kind = 'dir') {
    const pg = new PageModel(P, { kind, path, lk: kind === 'pchome' ? 'pchome' : listKey(path) });
    if (kind !== 'dir') { pg.loaded = true; return pg; }
    // 身份工作空间根目录：冷开时内存里还没有，先摆上次的快照——推进来的第一帧就是上次的内容
    if (pg.lk === ROOT_LIST_KEY && !LIST_CACHE.has(ROOT_LIST_KEY) && P.rootSnapshotOk) {
      const seen = recallRoot();
      if (seen) { LIST_CACHE.set(ROOT_LIST_KEY, seen.items); LIST_META.set(ROOT_LIST_KEY, seen.truncated ? { truncated: true, total: seen.total } : NO_META); }
    }
    const cached = LIST_CACHE.get(pg.lk);
    if (cached) { pg.items = cached; pg.listMeta = LIST_META.get(pg.lk) || NO_META; pg.loaded = true; }
    if (pg.lk === ROOT_LIST_KEY) pg.meta = recallRootMeta() || {};
    return pg;
  }
  const rest = (pg, where) => {
    const s = pg?.el?.style; if (!s) return;
    if (where === 'top') { s.transform = ''; s.opacity = ''; s.visibility = ''; }
    else { s.transform = dimPrev(0); s.opacity = '.5'; s.visibility = 'hidden'; }
  };
  const drop = (pg) => { leaving = leaving.filter((x) => x.pg !== pg); };
  const live = (pg) => !!pg?.el?.isConnected;

  // —— 导航：算出新栈和怎么过去 ——
  // o.home：去「这台电脑」的位置主页；o.fromEl：点的那一格（文件夹图标先张开一下再推页）；o.how：'none' 不播过渡
  function go(p, o = {}) {
    if (busy) return null;
    // 该是哪一串页、怎么过去（纯逻辑在 panelStack.js）
    const want = chainOf(p, { key: listKey, pc: P.pcLocal, home: o.home }), cur = stack;
    const { how, keep: c } = planNav(cur, want);
    if (how === 'same') return top;                       // 同一页：只是刷新
    const old = top, anim = o.how !== 'none' && live(old);
    if (how === 'push') {
      // 往里走：中间隔着的几层只垫模型，最后一层推进来
      const add = want.slice(c).map((w) => mkPage(w.path, w.kind));
      stack.push(...add);
      flush();
      const np = top;
      if (anim && live(np)) {
        M.play(np.el, [{ transform: 'translateX(100%)' }, { transform: 'none' }], { spring: 'push', fill: 'backwards' });
        old.el.style.transform = dimPrev(0); old.el.style.opacity = '.5';
        M.done(M.play(old.el, [{ transform: 'none', opacity: 1 }, { transform: dimPrev(0), opacity: .5 }], { spring: 'push', fill: 'none' }))
          .then(() => { if (old !== top && old.el) old.el.style.visibility = 'hidden'; foldOpen(o.fromEl, false); });
      } else foldOpen(o.fromEl, false);
    } else if (how === 'pop') {
      // 往外退：栈顶推出去，目标那页从左边回来
      const out = old, tgt = cur[c - 1];
      leaving.push({ pg: out, over: true }); out.leaving = true;
      stack.splice(c);
      if (stack.length < base) base = stack.length;
      flush();
      rest(tgt, 'top');
      if (anim && live(out)) {
        if (live(tgt)) M.play(tgt.el, [{ transform: dimPrev(0), opacity: .5 }, { transform: 'none', opacity: 1 }], { spring: 'push', fill: 'none' });
        M.done(M.play(out.el, [{ transform: 'none' }, { transform: 'translateX(100%)' }], { spring: 'push' })).then(() => drop(out));
      } else drop(out);
    } else {
      // 换了一棵树（换位置、跳到别处）：旧的往后退着淡掉，新的浮上来；没有方向
      const olds = [...cur];
      const next = want.map((w, i) => (i < c ? cur[i] : mkPage(w.path, w.kind)));
      if (anim) for (const pg of olds.slice(-2)) if (!next.includes(pg)) { pg.leaving = true; leaving.push({ pg, over: false }); }
      stack = next;
      // 同一个位置里跳到旁支：退到两边共同的那一层为止；换了位置 / 头一次落位：落点就是底
      base = c > 0 ? Math.min(base, c) : next.length;
      flush();
      const np = top;
      rest(np, 'top');
      if (anim && live(np)) {
        const lastOld = olds[olds.length - 1];
        for (const pg of olds.slice(0, -1)) if (pg.leaving && pg.el) pg.el.style.visibility = 'hidden';
        if (lastOld.leaving && live(lastOld)) M.done(M.to(lastOld.el, { opacity: 0, transform: 'scale(.97)' }, { duration: 170, easing: M.EA.in })).then(() => { for (const pg of olds) drop(pg); });
        else for (const pg of olds) drop(pg);
        M.play(np.el, [{ opacity: 0, transform: 'scale(1.035)' }, { opacity: 1, transform: 'none' }], { spring: [300, 30], delay: 90, fill: 'backwards' });
      }
    }
    if (under) { rest(under, 'under'); ensure(under); }
    syncEdge();
    return top;
  }

  // —— 取列表 ——
  // 乐观导航：页先推进来——缓存命中立即是上次的内容，网络退到后面对账；没缓存才等，等久了才出骨架。
  // 同一页的刷新（agent 改了文件、写操作后对账）保留现有内容，变了的走 FLIP，不清屏不回顶。
  const sameList = (a, b) => a.length === b.length && a.every((x, i) => x.name === b[i].name && x.mtime === b[i].mtime && x.size === b[i].size && !!x.isDir === !!b[i].isDir && x.linkType === b[i].linkType);
  let lastCloudLoadAt = 0;
  let lastCloudLoadFailed = false;
  async function fetchPage(pg, { quiet = false } = {}) {
    if (!pg || pg.kind !== 'dir') return;
    const my = ++pg.seq, p = pg.path, key = pg.lk;
    if (P.isLocal) {
      // 手机本地：SAF 列目录是同步桥调用，没有「等」这回事
      let list = [];
      try { list = localList(p) || []; } catch {}
      apply(pg, list, NO_META);
      return;
    }
    if (!pg.loaded && !pg.loading) {
      pg.loading = true;
      clearTimeout(pg.skelT);
      pg.skelT = setTimeout(() => { if (pg.loading && !pg.loaded) { pg.skel = true; pg.skelAt = performance.now(); } }, SKEL_AFTER * M.scale);
    }
    pg.ctrl?.abort();
    const ctrl = (pg.ctrl = new AbortController());
    const timer = setTimeout(() => ctrl.abort(), 15000);   // 半开 socket 永挂兜底：15s 超时
    // 已经往下加载过几批的大目录：刷新时按已加载的量（凑整到一批）一次要回来，不然对账会把后面几批当成被删掉
    const limit = pg.items.length > BATCH ? Math.ceil(pg.items.length / BATCH) * BATCH : 0;
    try {
      const r = P.desktopNative ? await nativeWorkspaceList(p, P.desktopLocationId) : await api.files(p, P.cloudRoot, { signal: ctrl.signal, limit });
      const meta = r.truncated ? { truncated: true, total: r.total || 0 } : NO_META;
      LIST_CACHE.set(key, r.items || []);
      LIST_META.set(key, meta);
      if (key === ROOT_LIST_KEY) rememberRoot(r.items || [], meta);
      if (my !== pg.seq) return;   // 已被更新的请求替代：结果只进缓存不上屏
      await settleSkel(pg);
      if (my !== pg.seq) return;
      if (!P.desktopNative && !P.isLocal) { lastCloudLoadAt = Date.now(); lastCloudLoadFailed = false; }
      apply(pg, r.items || [], meta);
      if (P.desktopNative) P.hydrateDesktopThumbs(pg.items, P.desktopLocationId, false, pg);
    } catch (e) {
      // 断网 / 超时不动快照；只有确定打不开了（没登录 / 没权限 / 不存在）才作废，下次冷开别再先画它
      if (key === ROOT_LIST_KEY && [401, 403, 404].includes(e?.status)) forgetRoot();
      if (my !== pg.seq) return;
      if (!P.desktopNative && !P.isLocal) lastCloudLoadFailed = true;
      await settleSkel(pg);
      const why = e?.name === 'AbortError' ? t('加载超时')
        : tr(e.body?.error || '') || (e.status === 404 ? t('这个文件夹不存在（可能已被移走或删除）') : e.status === 403 ? t('没有权限打开这个文件夹') : '') || tr(e.message || '');
      pg.loadErr = why || t('加载失败');
      pg.loading = false;
      if (!quiet && pg === top) P.toast(e?.name === 'AbortError' ? why : t('加载失败：{reason}', { reason: why }));
    } finally { clearTimeout(timer); }
  }
  // 骨架出了就至少留一会儿，再淡掉让位给真内容
  async function settleSkel(pg) {
    clearTimeout(pg.skelT);
    if (!pg.skel) return;
    const left = SKEL_MIN * M.scale - (performance.now() - pg.skelAt);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
    const sk = pg.inner?.querySelector('.skel');
    if (sk) await M.done(M.play(sk, [{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: M.EA.in }));
  }
  function apply(pg, list, meta) {
    const first = !pg.loaded || pg.skel;
    pg.loadErr = ''; pg.listMeta = meta;
    if (first) {
      pg.items = list; pg.loaded = true; pg.loading = false; pg.skel = false;
      if (live(pg)) { flush(); revealBlocks(pg.inner); }
      return;
    }
    pg.loading = false;
    if (sameList(pg.items, list)) return;
    // 桌面壳现取的缩略图挂在旧对象上：名字和时间都没变的沿用旧对象，图不重取
    const old = new Map(pg.items.map((x) => [x.name, x]));
    const next = list.map((x) => { const o = old.get(x.name); return o && o.nativeThumb && o.mtime === x.mtime ? { ...x, nativeThumb: o.nativeThumb, nativeThumbW: o.nativeThumbW, nativeThumbH: o.nativeThumbH } : x; });
    reflow(() => { pg.items = next; }, { page: pg });
  }
  // 大目录接着要下一批：offset 就是手上已有的项数（乐观删掉 / 新传的，服务端那边同样少了 / 多了，位置对得上），
  // 按名字去重后接在后面。期间整页刷新过（seq 变了）就作废，以刷新那份为准。
  async function loadMore(pg) {
    if (!pg || pg.kind !== 'dir' || pg.more || !pg.loaded || pg.loading || !pg.listMeta.truncated || P.isLocal || P.desktopNative) return;
    const my = pg.seq, key = pg.lk;
    pg.more = true; pg.moreErr = '';
    try {
      const r = await api.files(pg.path, P.cloudRoot, { offset: pg.items.length });
      if (my !== pg.seq) return;
      const have = new Set(pg.items.map((x) => x.name));
      const add = (r.items || []).filter((x) => !have.has(x.name));
      const meta = r.truncated ? { truncated: true, total: r.total || 0 } : NO_META;
      pg.listMeta = meta;
      LIST_META.set(key, meta);
      if (add.length) pg.items = [...pg.items, ...add];
      LIST_CACHE.set(key, pg.items);
      if (key === ROOT_LIST_KEY) rememberRoot(pg.items, meta);
    } catch (e) {
      if (my === pg.seq) pg.moreErr = tr(e.body?.error || '') || tr(e.message || '') || t('加载失败');
    } finally { pg.more = false; }
  }
  // 滚到离底部不远了：要下一批（出过错就等点重试，不在滚动里反复撞）
  function nearEnd(pg) {
    const sc = pg.sc;
    if (!sc || pg.more || pg.moreErr || pg.q || !pg.listMeta.truncated) return;
    if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < MORE_AT) loadMore(pg);
  }
  function ensure(pg) { if (pg && pg.kind === 'dir' && !pg.loaded && !pg.loading) fetchPage(pg, { quiet: true }); }

  /** 去 p（'' = 根）。同一页＝刷新；别处＝按栈的关系推页 / 退页 / 换页。返回取列表的 Promise。 */
  function load(p, o = {}) {
    const was = top;
    if (was?.kind === 'pchome' && !o.enter && !o.home) return Promise.resolve();   // 位置主页没有目录可列
    const pg = go(p || '', o);
    if (!pg || pg.kind !== 'dir') return Promise.resolve();
    if (pg !== was && P.selecting) P.exitSelect();
    return fetchPage(pg);
  }
  /** 作用域换了（换位置、换本地 / 服务器、这台电脑进出某个位置）之后调：整串重来 */
  function reset(p = '', o = {}) { return load(p, { ...o, enter: true }); }
  /** 回到第 depth 层（0 = 位置根） */
  function popTo(depth) {
    if (depth < 0 || depth >= stack.length - 1 || busy) return;
    const tgt = stack[depth];
    if (tgt.kind === 'pchome') { P.onPcHome?.(); go('', { home: true }); return; }
    load(tgt.path);
  }
  /** 进文件夹：图标先张开一下（约 80ms），新一页从右边推进来 */
  function enterDir(item, fromEl) {
    if (busy) return;
    const p = P.itemRel(item);
    if (fromEl && !M.reduced) { foldOpen(fromEl, true); setTimeout(() => load(p, { fromEl }), 80 * M.scale); }
    else load(p);
  }

  // 缓存镜像：屏上列表怎么变（乐观删除 / 改名 / 上传后刷新），缓存跟着变——返回时不会把刚删的文件短暂「复活」。
  // 还没到货的不写（别把空列表当真相存起来）。
  $effect(() => {
    const pg = top;
    if (!pg || pg.kind !== 'dir' || !pg.loaded || P.isLocal) return;
    const list = pg.items;
    LIST_CACHE.set(pg.lk, list);
    if (pg.lk === ROOT_LIST_KEY) untrack(() => rememberRoot(list, pg.listMeta));
  });
  // 补充元数据（/api/files/meta）：视频时长、文件夹项目数与「是不是代码仓库」、查看器先按宽高占好比例。
  // 列表先上屏、这份后到（没算完的接口会说 pending，隔一会儿再要）。桌面原生位置与手机本地不走服务端，没有这份。
  $effect(() => {
    const pg = top;
    if (!pg || pg.kind !== 'dir' || P.isLocal || P.desktopNative || !pg.loaded || !pg.items.length) return;
    const p = pg.path, root = P.cloudRoot, atRoot = pg.lk === ROOT_LIST_KEY;
    return untrack(() => watchMeta(() => api.filesMeta(p, root), (m) => {
      pg.meta = { ...pg.meta, ...m };
      if (atRoot) rememberRootMeta(pg.meta);
    }));
  });
  // 手机本地没有这个接口：图标视图里文件夹的项目数现数——SAF 列目录是同步桥调用，一次数 6 个、让出主线程再数，最多 60 个
  $effect(() => {
    const pg = top;
    if (!pg || !P.isLocal || pg.isHome || !pg.loaded) return;
    const p = pg.path, hid = P.showHidden;
    const names = pg.folders.slice(0, 60).map((f) => f.name).filter((n) => untrack(() => pg.meta[n]?.n == null));
    if (!names.length) return;
    let i = 0, timer = 0;
    const step = () => {
      const add = {};
      for (const end = Math.min(i + 6, names.length); i < end; i++) {
        try {
          const list = localList(p ? p + '/' + names[i] : names[i]) || [];
          add[names[i]] = { n: hid ? list.length : list.filter((x) => !isHid(x)).length };
        } catch {}
      }
      pg.meta = { ...pg.meta, ...add };
      if (i < names.length) timer = setTimeout(step, 40);
    };
    timer = setTimeout(step, 120);
    return () => clearTimeout(timer);
  });

  // —— 列表变了：FLIP ——
  const clipR = () => { const a = P.rootEl.getBoundingClientRect(); return { top: a.top - 80, bottom: a.bottom + 80, left: a.left - 40, right: a.right + 40 }; };
  /**
   * 在 mutate 里改状态；留下来的从旧位置滑到新位置，新来的弹进来，走掉的在原位留影淡掉，白卡的高度跟着弹。
   * 卡片里的行只走它相对卡片的那一段（卡片自己也在滑）。o.exit === false：走掉的不留影（它们自己播过退场了）。
   */
  function reflow(mutate, o = {}) {
    const pg = o.page || top, inner = pg?.inner;
    if (!inner || !live(pg) || pg.el.style.visibility === 'hidden' || M.reduced || inner.querySelectorAll('.it').length > FLIP_MAX) { mutate(); return null; }
    const card = inner.querySelector('.filecard'), cardH = card ? card.offsetHeight : null;
    const res = M.flip(() => inner.querySelectorAll('[data-fk]'), mutate, {
      spring: 'soft', clip: clipR,
      rel: (el) => (el.classList.contains('it') ? el.parentElement : null),
      enter: (el, i) => (el.classList.contains('it')
        ? M.play(el, [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], { spring: 'lift', delay: (o.enterDelay ?? 80) + Math.min(i * 22, 110), fill: 'backwards' })
        : M.play(el, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: M.EA.out, delay: 60, fill: 'backwards' })),
      exit: o.exit === false ? null : (el, r, i) => { if (el.classList.contains('it')) ghostOut(P.layerEl, el, r, i); },
    });
    const card2 = inner.querySelector('.filecard');
    if (cardH != null && card2) M.growH(card2, cardH);
    return res;
  }

  /**
   * 换视图：同一批东西从行变成格（或反过来）。每个文件的图标从旧位置飞到新位置并长大，名字跟着走；
   * 白卡和行里的次要信息留一份幻影在原位淡掉。弹簧 [300, 30]，逐项错开 12ms。
   */
  function morphView(mutate) {
    const pg = top, inner = pg?.inner;
    if (!inner || !live(pg) || M.reduced || pg.q || inner.querySelectorAll('.it').length > FLIP_MAX) { mutate(); return; }
    const a = P.rootEl.getBoundingClientRect();
    const seen = (r) => r.width > 0 && r.bottom > a.top - 60 && r.top < a.bottom + 60 && r.right > a.left && r.left < a.right;
    const old = new Map();
    for (const el of inner.querySelectorAll('.it:not(.dirt)')) {
      const ic = el.querySelector('.ic'), nm = el.querySelector('.nm');
      if (ic && nm) old.set(el.dataset.fk, { ic: ic.getBoundingClientRect(), nm: nm.getBoundingClientRect() });
    }
    const card = inner.querySelector('.filecard');
    if (card && P.layerEl) {
      const r = card.getBoundingClientRect(), g = card.cloneNode(true);
      g.classList.add('ghost', 'vghost'); g.removeAttribute('data-fk');
      for (const n of g.querySelectorAll('[data-fk], [data-rel], [data-orig]')) { n.removeAttribute('data-fk'); n.removeAttribute('data-rel'); n.removeAttribute('data-orig'); }
      Object.assign(g.style, { left: r.left - a.left + 'px', top: r.top - a.top + 'px', width: r.width + 'px', height: r.height + 'px', margin: '0' });
      P.layerEl.append(g);
      M.done(M.play(g, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: M.EA.in })).then(() => g.remove());
    }
    mutate();
    flush();
    inner.classList.add('morphing');
    setTimeout(() => inner.classList.remove('morphing'), 900 * M.scale);
    const nc = inner.querySelector('.filecard');
    if (nc && !card) M.play(nc, [{ backgroundColor: 'transparent', boxShadow: 'none' }, {}], { duration: 260, easing: M.EA.out, delay: 80, fill: 'backwards' });
    let i = 0;
    for (const el of inner.querySelectorAll('.it:not(.dirt)')) {
      const o = old.get(el.dataset.fk); if (!o) continue;
      const ic = el.querySelector('.ic'), nm = el.querySelector('.nm');
      if (!ic || !nm) continue;
      const b = ic.getBoundingClientRect();
      if (!b.width || (!seen(b) && !seen(o.ic))) continue;
      const d = Math.min(i++ * 12, 96);
      M.play(ic, [{ transform: `translate(${o.ic.left - b.left}px,${o.ic.top - b.top}px) scale(${o.ic.width / b.width})`, transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }], { spring: 'morph', delay: d, fill: 'backwards' });
      const an = nm.getBoundingClientRect();
      M.play(nm, [{ transform: `translate(${o.nm.left - an.left}px,${o.nm.top - an.top}px)`, transformOrigin: '0 0', opacity: .35 }, { opacity: 1, offset: .5 }, { transform: 'none', transformOrigin: '0 0', opacity: 1 }], { spring: 'morph', delay: d, fill: 'backwards' });
      for (const x of el.querySelectorAll('.mt, .more')) M.play(x, [{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: M.EA.out, delay: 150 + d, fill: 'backwards' });
    }
  }

  // —— 顶栏底下那道渐隐：内容滚进去多少就显多少，不是到某个点突然出现 ——
  function syncEdge(pg = top) { P.rootEl?.style.setProperty('--edge', String(M.clamp((pg?.sc?.scrollTop || 0) / 28, 0, 1))); }

  // —— 横着拖回上一级：页跟着手指走，松手看拖了多远 / 甩得多快 ——
  let bk = null;
  function backStart() {
    if (busy || stack.length < 2 || !live(top) || !live(under)) return false;
    bk = { out: top, under, W: P.rootEl.clientWidth || 1, p: 0 };
    for (const pg of [bk.out, bk.under]) pg.el.getAnimations().forEach((a) => a.cancel());
    bk.under.el.style.visibility = '';
    P.rootEl.classList.add('swiping');
    backSet(0);
    return true;
  }
  function backSet(p) {
    if (!bk) return;
    bk.p = p;
    bk.out.el.style.transform = `translateX(${(p * bk.W).toFixed(1)}px)`;
    bk.under.el.style.transform = dimPrev(p); bk.under.el.style.opacity = String(.5 + .5 * p);
    P.rootEl.style.setProperty('--swipe', p.toFixed(3));
  }
  const backMove = (dx) => { if (bk) backSet(M.clamp(dx / bk.W, 0, 1)); };
  function backEnd(vx, cancel) {
    const g = bk; if (!g) return;
    const go1 = !cancel && (vx > 420 || (g.p > .4 && vx > -200));
    busy = true;
    M.run({ from: g.p, to: go1 ? 1 : 0, v: vx / g.W, k: 330, z: .92, eps: .002, veps: .02, onUpdate: (p) => backSet(M.clamp(p, -.02, 1.02)),
      onDone: () => {
        bk = null; busy = false;
        P.rootEl?.classList.remove('swiping'); P.rootEl?.style.removeProperty('--swipe');
        if (!go1) { if (g.out.el) g.out.el.style.transform = ''; rest(g.under, 'under'); return; }
        // 已经拖到头了：直接把栈顶摘掉（它这会儿在屏幕外），不再另播一遍
        const tgt = g.under;
        if (tgt.kind === 'pchome') P.onPcHome?.();
        stack.pop();
        if (stack.length < base) base = stack.length;
        flush();
        rest(tgt, 'top');
        if (under) { rest(under, 'under'); ensure(under); }
        syncEdge();
        if (P.selecting) P.exitSelect();
        fetchPage(tgt);
      } });
  }

  // —— 下拉刷新：往下拉，月桥的拱一点点描出来；拉过 PULL_AT，水面线铺开、倒影显出来 ——
  function pullSet(pg, d) {
    pg.pull = d;
    if (pg.inner) pg.inner.style.transform = d ? `translateY(${d.toFixed(1)}px)` : '';
    const ptr = pg.ptr; if (!ptr) return;
    const p = M.clamp(d / PULL_AT, 0, 1);
    ptr.style.opacity = String(M.clamp(d / 22, 0, 1));
    ptr.style.transform = `translateY(${(d * .5 - 26).toFixed(1)}px) scale(${(.8 + .2 * p).toFixed(3)})`;
    ptr.style.setProperty('--p', p.toFixed(3));
    const armed = p >= 1;
    if (armed !== ptr.classList.contains('armed')) { ptr.classList.toggle('armed', armed); if (armed) P.haptic('tick'); }
  }
  function pullRelease(pg, vy = 0) {
    const go1 = pg.pull >= PULL_AT * .98 && !pg.refreshing;
    pg.pullSpr?.stop();
    const settle = (to, done) => { pg.pullSpr = M.run({ from: pg.pull, to, v: vy * .4, k: 300, z: .9, eps: .3, onUpdate: (v) => pullSet(pg, Math.max(0, v)), onDone: () => { pg.pullSpr = null; done?.(); } }); };
    if (!go1) return settle(0, () => pg.ptr?.classList.remove('armed'));
    pg.refreshing = true; pg.ptr?.classList.add('busy');
    settle(46);
    const t0 = performance.now();
    Promise.resolve(P.onRefresh?.(pg) ?? fetchPage(pg)).catch(() => {}).then(async () => {
      const left = 700 * M.scale - (performance.now() - t0); if (left > 0) await new Promise((r) => setTimeout(r, left));
      pg.refreshing = false; pg.ptr?.classList.remove('busy');
      pg.pullSpr?.stop();
      vy = 0; settle(0, () => pg.ptr?.classList.remove('armed'));
    });
  }

  /**
   * 一页挂上来（Svelte action，挂在页的根元素上）：记下它的几个元素、恢复滚动位置；滚动时写顶栏渐隐；
   * 触屏滚到顶还往下拉就由这里接手（否则浏览器会把这个手势当成滚动吃掉）。
   */
  function pageMount(node, pg) {
    pg.el = node; pg.sc = node.querySelector('.ws-scroll'); pg.inner = node.querySelector('.ws-inner'); pg.ptr = node.querySelector('.ws-ptr');
    const sc = pg.sc;
    rest(pg, pg === top || pg.leaving ? 'top' : 'under');
    if (pg.top) sc.scrollTop = pg.top;
    const onScroll = () => { pg.top = sc.scrollTop; if (pg === top) { syncEdge(pg); nearEnd(pg); } };
    let tch = null;
    const onTs = (e) => {
      if (e.touches.length !== 1 || pg !== top || pg.isHome || P.gestureBusy?.()) { tch = null; return; }
      tch = { y: e.touches[0].clientY, x: e.touches[0].clientX, on: false, vel: M.vel() };
      if (pg.pullSpr && !pg.refreshing) { pg.pullSpr.stop(); pg.pullSpr = null; tch.base = pg.pull; }
    };
    const onTm = (e) => {
      // 浮起之后（拿着、出了菜单、连选、横拖返回）浏览器不许再滚动：按压阶段没超过 8px，滚动还没开始，这时拦得住
      if (P.gestureHolds?.()) { if (e.cancelable) e.preventDefault(); return; }
      if (!tch) return;
      const dy = e.touches[0].clientY - tch.y, dx = e.touches[0].clientX - tch.x;
      if (!tch.on) {
        // 门槛不能低于按住的抖动容忍（MOVE_TOL）：列表在顶上时，按住文件不动的那几百毫秒里手指往下溜个四五像素是常事，
        // 下拉刷新先接手就把这次长按掐掉了（拿不起来）。超过 MOVE_TOL 时按住那边已经自己作罢，这里再接
        if (sc.scrollTop > 0 || dy <= MOVE_TOL + 1 || Math.abs(dx) > Math.abs(dy) || pg.refreshing) return;
        tch.on = true; tch.y0 = e.touches[0].clientY - (tch.base ? tch.base * 2 : 0);
        P.cancelPress?.();
      }
      if (e.cancelable) e.preventDefault();
      tch.vel.push(0, e.touches[0].clientY);
      pullSet(pg, M.rubber(Math.max(0, e.touches[0].clientY - tch.y0), 420, .55));
    };
    const onTe = () => { if (tch?.on) pullRelease(pg, tch.vel.get().vy); tch = null; };
    sc.addEventListener('scroll', onScroll, { passive: true });
    sc.addEventListener('touchstart', onTs, { passive: true });
    sc.addEventListener('touchmove', onTm, { passive: false });
    sc.addEventListener('touchend', onTe); sc.addEventListener('touchcancel', onTe);
    if (pg === top) syncEdge(pg);
    return {
      destroy() {
        pg.top = sc.scrollTop;
        sc.removeEventListener('scroll', onScroll); sc.removeEventListener('touchstart', onTs); sc.removeEventListener('touchmove', onTm);
        sc.removeEventListener('touchend', onTe); sc.removeEventListener('touchcancel', onTe);
        pg.pullSpr?.stop(); pg.pullSpr = null; pg.pull = 0;
        if (pg.el === node) { pg.el = pg.sc = pg.inner = pg.ptr = null; }
      },
    };
  }
  // 卸载：在途的请求掐掉
  $effect(() => () => { for (const pg of untrack(() => stack)) { pg.ctrl?.abort(); clearTimeout(pg.skelT); } });

  return {
    get stack() { return stack; },
    get shown() { return shown; },
    get top() { return top; },
    get under() { return under; },
    get navBusy() { return busy; },
    get base() { return base; },
    /** 接着上一次的现场重挂时用：人已经往里走了 n 层 */
    get walked() { return (n) => { base = Math.max(1, Math.min(stack.length, stack.length - Math.max(0, n | 0))); }; },
    get listKey() { return listKey; },
    get load() { return load; },
    get reset() { return reset; },
    get popTo() { return popTo; },
    get enterDir() { return enterDir; },
    get fetchPage() { return fetchPage; },
    get loadMore() { return loadMore; },
    get reflow() { return reflow; },
    get morphView() { return morphView; },
    get syncEdge() { return syncEdge; },
    get backStart() { return backStart; },
    get backMove() { return backMove; },
    get backEnd() { return backEnd; },
    get pageMount() { return pageMount; },
    get whenIdle() { return () => tick(); },
    get lastCloudLoadAt() { return lastCloudLoadAt; },
    get lastCloudLoadFailed() { return lastCloudLoadFailed; },
  };
}
