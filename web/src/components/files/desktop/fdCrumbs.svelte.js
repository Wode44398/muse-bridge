// 工作空间 · 桌面版（FilesDesktop）的路径条：位置是第一段（带字形），后面是位置里的各级；放不下时先把位置收成一枚字形、
// 再把紧挨着它的祖先收进「…」；段的进出与补位、进出文件夹时名字在行与路径条之间飞；地址编辑（点空白处 / Ctrl+L 换成完整路径输入）。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { untrack } from 'svelte';
import { t } from '../../../lib/i18n.js';
import { M } from '../../../lib/files/wsMotion.js';
import { foldAbs, foldCrumbs, isWinAbs, joinPath, splitAbs } from './fdLook.js';
import { createListFlip, flyText, ghostIn } from './fdMotion.js';

export function createFdCrumbs(P) {
  let crumbsEl = $state();
  let addrEdit = $state(null);        // 地址栏编辑态：输入框里的路径文本（null＝显示路径条）
  const addrOn = $derived(addrEdit !== null);

  // 各段：{ key, label, rel }，rel 相对位置根（''＝根）。位置根之上的上级目录不摆在这里——
  // 往上走用 ↑（落进含它的那个位置），或者点空白处直接输路径。
  const recentOnly = $derived(P.mode === 'recent' && !P.searching);
  const crumbList = $derived.by(() => {
    if (recentOnly) return [{ key: 'recent', label: t('最近'), rel: null, recent: true }];
    const base = 'c:' + (P.locationId || '') + '/';
    return [{ key: base, label: P.rootLabel, rel: '', root: true }, ...P.segs.map((s, i) => { const rel = P.segs.slice(0, i + 1).join('/'); return { key: base + rel, label: s, rel }; })];
  });

  // —— 放不下时收几段：按文字宽度算，不在 DOM 上一段段试（试一次就是一次重排，拖侧栏时每帧都来）——
  let boxW = $state(0), fontFam = $state('');
  let measCtx = null;
  const textW = (s, weight) => {
    if (!measCtx) { try { measCtx = document.createElement('canvas').getContext('2d'); } catch { return String(s).length * 8; } }
    measCtx.font = `${weight} 13px ${fontFam || 'sans-serif'}`;
    return measCtx.measureText(String(s)).width;
  };
  const folded = $derived.by(() => {
    const list = crumbList, n = list.length;
    if (n < 2 || !boxW) return { k: 0, mini: false };
    return foldCrumbs(list.map((c, i) => 15 + textW(c.label, i === n - 1 ? 600 : 400) + (i ? 0 : 23)), boxW - 6);
  });
  const crumbFold = $derived(folded.k);
  const rootMini = $derived(folded.mini);
  // 画出来的那一串：段、分隔符、「…」，各带一个稳定的键（补位靠它认「同一个东西」）
  const crumbView = $derived.by(() => {
    const out = [], list = crumbList, k = crumbFold;
    list.forEach((c, i) => {
      if (i >= 1 && i <= k) { if (i === 1) out.push({ key: 'smore', sep: true }, { key: 'more', more: true }); return; }
      if (i) out.push({ key: 's' + c.key, sep: true });
      out.push({ ...c, cur: i === list.length - 1, i });
    });
    return out;
  });
  const crumbHidden = $derived(crumbList.slice(1, 1 + crumbFold));
  const crumbRel = (c) => c?.rel ?? null;
  function gotoCrumb(c) {
    if (!c || c.rel == null) return;
    if (c.rel === '') { if (P.path || !P.inBrowse) P.goRoot(); } else if (c.rel !== P.path || !P.inBrowse) P.navTo({ mode: 'browse', path: c.rel });
  }

  // —— 段的进出与补位 ——
  const liveKids = () => [...(crumbsEl?.querySelector('.fd-crumbs-in')?.children || [])].filter((el) => el.dataset.fk);
  const flip = createListFlip({
    els: liveKids, keyOf: (el) => el.dataset.fk, order: () => crumbView.map((c) => c.key), spring: [560, 42],
    clip: () => { const r = crumbsEl?.getBoundingClientRect(); return r ? { left: r.left - 400, right: r.right + 400, top: r.top - 40, bottom: r.bottom + 40 } : null; },
    onEnter: (el, i) => {
      const fi = P.flyIn;
      if (fi && el.dataset.fk === 'c:' + (P.locationId || '') + '/' + fi.rel && performance.now() - fi.at < 600 * M.scale) {
        P.flyIn = null;
        const tx = el.querySelector('.t');
        if (tx && P.rootEl) { flyText(P.rootEl, tx.textContent, fi.r, tx.getBoundingClientRect(), { reveal: el, from: 400, to: 600 }); return; }
      }
      M.play(el, [{ opacity: 0, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: M.EA.out, delay: 50 + i * 20, fill: 'backwards' });
    },
    onExit: (el, r) => {
      if (!crumbsEl) return;
      el.removeAttribute('data-fk'); el.classList.remove('hot');
      ghostIn(crumbsEl, el, r);
      M.done(M.play(el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-8px)' }], { duration: 110, easing: M.EA.in })).then(() => el.remove());
    },
  });
  let primed = false;   // 头一次画出来不播进场
  $effect.pre(() => { crumbView; addrOn; untrack(() => { if (primed) flip.snapshot(); }); });
  $effect(() => { crumbView; addrOn; untrack(() => { if (primed) flip.play(); else if (crumbsEl) primed = true; }); });
  $effect(() => () => flip.destroy());

  // 框宽变化（拖列宽 / 分档 / 搜索框展开）都走这里；crumbsEl 在第一行与第二行之间换挂时重新盯
  $effect(() => {
    const el = crumbsEl;
    if (!el) return;
    const read = () => { const w = el.clientWidth; if (w !== untrack(() => boxW)) boxW = w; };
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    untrack(() => { fontFam = getComputedStyle(el).fontFamily || ''; });
    // 品牌字晚到：宽度按系统字量的那一遍不准，字到了再量一次
    let dead = false;
    document.fonts?.ready?.then(() => { if (!dead) { measCtx = null; fontFam = getComputedStyle(el).fontFamily + ' '; } });
    return () => { dead = true; ro.disconnect(); };
  });

  // —— 地址栏编辑（Explorer 式：点空白处 / Ctrl+L / Alt+D 换成完整路径文本，可复制、可输入跳转）——
  const canAddr = $derived(P.absOk && P.inBrowse);
  function startAddr() { if (!canAddr) return; P.closeDrop(); addrEdit = P.curAbs; }
  function addrClick(e) { if (addrEdit === null && !e.target.closest?.('button, input')) startAddr(); }
  function addrKey(e) {
    e.stopPropagation();   // Esc/Backspace 这些是全局快捷键（清选择 / 上一级），输入框里的键别漏出去
    if (e.key === 'Escape') { e.preventDefault(); addrEdit = null; P.rowsEl?.focus({ preventScroll: true }); }
    else if (e.key === 'Enter') { e.preventDefault(); commitAddr(); }
  }
  // 输入的路径：绝对路径照用；相对路径按当前目录拼；. 与 .. 就地化简
  function typedAbs(v) {
    const parts = splitAbs(isWinAbs(v) || v.startsWith('/') ? v : joinPath(P.curAbs, v));
    const out = [];
    for (const p of parts.slice(1)) { if (p.label === '..') out.pop(); else if (p.label !== '.') out.push(p.label); }
    return joinPath(parts[0].abs, out.join('/'));
  }
  async function commitAddr() {
    const v = String(addrEdit ?? '').trim().replace(/^"(.*)"$/, '$1');
    addrEdit = null;
    P.rowsEl?.focus({ preventScroll: true });
    if (!v) return;
    const abs = typedAbs(v);
    if (foldAbs(abs) !== foldAbs(P.curAbs)) await P.goAbs(abs);
  }
  function addrMenu(e) {
    if (!P.absOk) return;
    P.popupMenu(e, [
      { label: t('复制地址'), icon: 'copy', act: () => P.copyText(P.curAbs, t('已复制路径')) },
      { label: t('编辑地址'), icon: 'rename', hint: 'Ctrl+L', act: startAddr, disabled: !canAddr },
    ]);
  }

  return {
    get addrClick() { return addrClick; },
    get addrEdit() { return addrEdit; }, set addrEdit(v) { addrEdit = v; },
    get addrKey() { return addrKey; },
    get addrMenu() { return addrMenu; },
    get addrOn() { return addrOn; },
    get canAddr() { return canAddr; },
    get crumbHidden() { return crumbHidden; },
    get crumbRel() { return crumbRel; },
    get crumbView() { return crumbView; },
    get crumbsEl() { return crumbsEl; }, set crumbsEl(v) { crumbsEl = v; },
    get gotoCrumb() { return gotoCrumb; },
    get rootMini() { return rootMini; },
    get startAddr() { return startAddr; },
  };
}
