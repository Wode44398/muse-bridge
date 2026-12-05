// 工作空间 · 桌面版（FilesDesktop）的导航：历史（后退回到原来的滚动位置和选中）、有方向的进出
// （进文件夹：旧的一屏往左退并淡出、新的各行从右依次进来；后退反过来；换位置是无方向的淡换）、
// 等待的时序（超过 0.14 秒才出骨架、出了至少留 0.26 秒、原地显影成内容）、文件夹名在那一行和路径条之间飞。
// 「去哪儿」由外壳定（位置、临时位置、上一级落进哪个位置），这里只管「怎么过去」。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { tick, untrack } from 'svelte';
import { M } from '../../../lib/files/wsMotion.js';
import { afterLayout, arriveScreen, flyText, hitR, leaveScreen } from './fdMotion.js';

const SKEL_WAIT = 140, SKEL_MIN = 260;

export function createFdNav(P) {
  let hist = { back: [], fwd: [] };             // 历史不需要响应式渲染，只有按钮禁用态看计数
  let histN = $state({ back: 0, fwd: 0 });
  let navTok = 0;
  let skel = $state(false);                     // 骨架出着
  let skAt = 0, skTimer = 0, skWait = [];
  // 等的时候不留白，也不闪：列表空着又在读，超过 0.14 秒才出骨架；出了至少留 0.26 秒，再原地显影成内容
  const skelDone = () => { const w = skWait; skWait = []; for (const r of w) r(); };
  $effect(() => {
    const busy = P.listBusy && !P.rows.length;
    untrack(() => {
      clearTimeout(skTimer);
      if (busy) { if (!skel) skTimer = setTimeout(() => { skel = true; skAt = performance.now(); }, SKEL_WAIT * M.scale); }
      else if (skel) skTimer = setTimeout(() => { skel = false; skelDone(); }, Math.max(0, SKEL_MIN * M.scale - (performance.now() - skAt)));
      else skelDone();
    });
  });
  $effect(() => () => { clearTimeout(skTimer); skelDone(); });
  let flyIn = null;                             // 刚双击的那个文件夹：{ rel, r（名字的矩形）, at }，它的那一段进路径条时从这儿飞上去
  let kbNav = false;                            // 这一次导航是键盘发起的：到了以后焦点框跟着落在选中的那一项上

  const snapshot = () => ({ locationId: P.locationId, mode: P.mode, path: P.path, scroll: P.rowsEl?.scrollTop || 0, sel: [...P.selected], focus: P.anchorRel });
  const under = (p, base) => !base || p === base || p.startsWith(base + '/');
  // 两处的关系：往里 / 往外 / 不相干（换位置、换成「最近」）
  function howOf(from, to, fallback = 'swap') {
    if (from.locationId !== to.locationId || from.mode !== 'browse' || to.mode !== 'browse' || from.path === to.path) return fallback;
    if (under(to.path, from.path)) return 'in';
    if (under(from.path, to.path)) return 'out';
    return fallback;
  }
  // 从 from 退到它的祖先 anc：anc 里通向 from 的那个子文件夹（退回去以后选中它）
  function childToward(anc, from) {
    if (anc.locationId !== from.locationId || anc.mode !== 'browse' || from.mode !== 'browse' || from.path === anc.path || !under(from.path, anc.path)) return '';
    const seg = from.path.slice(anc.path ? anc.path.length + 1 : 0).split('/')[0];
    return anc.path ? anc.path + '/' + seg : seg;
  }

  async function applyNav(next, { how = 'swap', restore = null, select = '', instant = false } = {}) {
    const tok = ++navTok, byKey = kbNav;
    kbNav = false;
    P.closeFloat();
    // 退回上一层、并且选中刚才出来的那个文件夹：路径条上那一段待会儿飞回它那一行
    let flyBack = null;
    if (!instant && how === 'out' && select && P.mode === 'browse' && select === P.path) {
      const tx = P.crumbsEl?.querySelector('.fd-crumb.cur .t');
      if (tx) flyBack = { rel: select, r: tx.getBoundingClientRect(), at: performance.now() };
    }
    if (!instant && P.ghostsEl) {
      const fi = flyIn;
      leaveScreen(P.ghostsEl, P.itemEls(), P.bodyRect(), how, { tweak: fi ? (g, el) => { if (el.dataset.rel === fi.rel) { const nm = g.querySelector('.fd-nm'); if (nm) nm.style.visibility = 'hidden'; } } : null });
    }
    P.listFlip.hold();
    try {
      if (next.locationId !== P.locationId) P.thumbs = {};   // 缩略图按 rel 缓存，跨位置同名 rel 会串
      P.locationId = next.locationId; P.mode = next.mode; P.path = next.path;
      P.query = ''; P.renaming = null; P.kb = false; P.hideFocus();
      P.selected = new Set(select ? [select] : restore?.sel || []);
      P.anchorRel = select || restore?.focus || ''; P.focusAt = P.anchorRel;
      // 新的一屏先空着：数据到了再长出来（等久了骨架自己会出，见上面那个 effect）
      P.items = []; P.recentItems = [];
      if (next.mode === 'recent') await P.loadRecent(); else await P.load(next.path);
      if (tok !== navTok) return;
      await tick();
      const hadSkel = skel;
      if (hadSkel) { await new Promise((r) => skWait.push(r)); await tick(); }
      if (tok !== navTok) return;
      // 记下来的选中里，已经不在了的不算
      if (P.selected.size) { const keep = [...P.selected].filter((rel) => P.rowOf(rel)); if (keep.length !== P.selected.size) P.selected = new Set(keep); }
      if (P.anchorRel && !P.rowOf(P.anchorRel)) P.anchorRel = '';
      P.focusAt = P.anchorRel;
      const sc = P.rowsEl;
      if (sc) sc.scrollTop = restore?.scroll || 0;
      P.syncEdge();
      const sel = select ? P.cellEls().get(select) : null;
      if (sel) P.ensureVisible(sel, true);
      const fb = flyBack && sel && hitR(sel.getBoundingClientRect(), P.visRect()) && performance.now() - flyBack.at < 900 * M.scale ? flyBack : null;
      if (!instant) arriveScreen(P.itemEls(), P.bodyRect(), how, { fade: hadSkel, skip: fb ? sel : null });
      if (fb) {
        // 这一行不走「从左边进来」：它的名字是从路径条飞回来的
        const nm = sel.querySelector('.fd-nm');
        M.play(sel, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: M.EA.out, fill: 'backwards' });
        // 终点等排版定了再量：这时候上面几行格子还是 content-visibility 的占位高度，同步量会偏低一截，
        // 飞到旧点、落地那一帧再跳回真名字的位置（12-05 维护者录屏里「往下走过头再 0 帧切回来」）
        if (nm && P.rootEl) {
          nm.style.visibility = 'hidden';
          afterLayout(nm, () => {
            nm.style.visibility = '';
            if (tok === navTok && nm.isConnected && P.rootEl) flyText(P.rootEl, nm.textContent, fb.r, nm.getBoundingClientRect(), { reveal: nm, from: 600, to: 400 });
          });
        }
      }
      if (sel && byKey) { P.kb = true; P.showFocus(sel, true); }
    } finally {
      P.listFlip.release();
    }
  }

  async function navTo(next, o = {}) {
    const cur = snapshot(), to = { locationId: cur.locationId, mode: cur.mode, path: cur.path, ...next };
    if (to.locationId === cur.locationId && to.mode === cur.mode && to.path === cur.path && !P.searching) return;
    hist.back.push(cur); hist.fwd = [];
    histN = { back: hist.back.length, fwd: 0 };
    const how = o.how || howOf(cur, to);
    await applyNav(to, { how, select: o.select ?? (how === 'out' ? childToward(to, cur) : ''), instant: o.instant });
  }
  async function goBack() {
    const prev = hist.back.pop(); if (!prev) return;
    const cur = snapshot();
    hist.fwd.push(cur); histN = { back: hist.back.length, fwd: hist.fwd.length };
    await applyNav(prev, { how: howOf(cur, prev, 'out'), restore: prev, select: childToward(prev, cur) });
  }
  async function goFwd() {
    const next = hist.fwd.pop(); if (!next) return;
    const cur = snapshot();
    hist.back.push(cur); histN = { back: hist.back.length, fwd: hist.fwd.length };
    await applyNav(next, { how: howOf(cur, next, 'in'), restore: next });
  }
  // 双击 / 回车进文件夹：文件夹先张开一下，名字记下来（等会儿飞上路径条），再进去
  function openDir(it) {
    const el = P.cellEls().get(it.rel);
    if (el && hitR(el.getBoundingClientRect(), P.visRect()) && !M.reduced) {
      el.classList.add('opening', 'pressed');
      const nm = el.querySelector('.fd-nm');
      if (nm) flyIn = { rel: it.rel, r: nm.getBoundingClientRect(), at: performance.now() };
      setTimeout(() => { el.classList.remove('opening', 'pressed'); P.enterDir(it.rel); }, 90 * M.scale);
      return;
    }
    P.enterDir(it.rel);
  }

  return {
    get flyIn() { return flyIn; }, set flyIn(v) { flyIn = v; },
    get goBack() { return goBack; },
    get goFwd() { return goFwd; },
    get histN() { return histN; },
    get navTo() { return navTo; },
    get openDir() { return openDir; },
    get skel() { return skel; },
    set kbNav(v) { kbNav = !!v; },
  };
}
