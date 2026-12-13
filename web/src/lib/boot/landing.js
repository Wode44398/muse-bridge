// 门出画之后，主页上的东西挂在同一台相机上落位：每样东西从离门心近一成的地方、稍小一点，
// 被弹簧推到原位（几乎不回弹，相机落定不该晃）；离门心越远越晚到。图标晚 40ms 自己再弹一下。
//
// 透明度只加在「玻璃本身」和玻璃外面的东西上，绝不加在液态玻璃的祖先上：祖先 opacity < 1 会成为
// backdrop 根，玻璃采不到底下的页面、整块发黑。位移、缩放放在外层，透明度放在玻璃那一层。
import { ui } from '../state.svelte.js';
import { springCurve } from '../motion.js';

const SP = {
  place: springCurve({ stiffness: 520, damping: 42 }),   // ζ≈.92
  glyph: springCurve({ stiffness: 620, damping: 36 }),   // ζ≈.72
  slab: springCurve({ stiffness: 420, damping: 39 }),    // ζ≈.95
  dicon: springCurve({ stiffness: 620, damping: 35 }),   // ζ≈.70
};
const FADE = 'cubic-bezier(0, 0, .2, 1)';

function center(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, ok: r.width > 0 && r.height > 0 };
}
function run(el, frames, opts) {
  if (!el) return 0;
  try {
    const a = el.animate(frames, { fill: 'backwards', ...opts });
    if (import.meta.env.DEV) (window.__landAnims ||= []).push(a);   // 调试：逐帧定格落位
  } catch {}
  return (opts.delay || 0) + (opts.duration || 0);
}
const fade = (el, delay, duration = 160) => run(el, [{ opacity: 0 }, { opacity: 1 }], { duration, delay, easing: FADE });

/**
 * 在门出画的那一帧调用（此时这些元素还藏着、几何已经是终态）。o = { cx, cy }：门心。
 * 返回落位全部结束还要多久（毫秒）。
 */
export function land({ cx, cy }) {
  let end = 0;
  const off = (p, amt) => `translate(${((cx - p.x) * amt).toFixed(2)}px, ${((cy - p.y) * amt).toFixed(2)}px)`;
  const dist = (p) => Math.hypot(p.x - cx, p.y - cy);

  // 右上账户胶囊：透明度由它自己按 ui.booted 淡入（容器里有液态玻璃，不能在容器上叠透明度），这里只给位移
  const pill = document.querySelector('.home .plabel');
  const lc = document.querySelector('.home .lc-fade');
  if (pill && lc) {
    const p = center(pill);
    if (p.ok) run(lc, [{ transform: off(p, 0.05) }, { transform: 'none' }], { duration: SP.place.duration, delay: 50, easing: SP.place.easing });
  }

  // —— Dock：桌面主页 .dh .dock；手机 / 网页主页 .home .mdock（12-05 起也是底部 Dock，玻璃画在条自己身上或条里的画布上）——
  const dock = document.querySelector('.dh .dock, .home .mdock');
  if (dock) {
    const p = center(dock);
    const t0 = 0;
    const slab = [{ transform: `${off(p, 0.06)} scale(.97)` }, { transform: 'none' }];
    const so = { duration: SP.slab.duration, delay: t0, easing: SP.slab.easing };
    run(dock, slab, so);
    // DOM 玻璃 / 手机 Dock：玻璃就在它身上（或画在它里面的画布上），透明度加在它自己
    if (dock.classList.contains('domglass') || dock.classList.contains('mdock')) fade(dock, t0, 160);
    const fgd = document.querySelector('.dh .fgd');                 // Figma 玻璃画在 Dock 外面的画布上，跟着一起动
    if (fgd) { run(fgd, slab, so); fade(fgd, t0, 160); }
    end = Math.max(end, t0 + SP.slab.duration);
    // 图标从中间往两边弹出：中间离门心最近，最先到
    for (const it of dock.querySelectorAll('.ditem, .dsep')) {
      const q = center(it);
      const d = t0 + 25 + Math.abs(q.x - cx) * 0.18;
      if (!it.classList.contains('dsep')) run(it, [{ scale: '.62' }, { scale: '1' }], { duration: SP.dicon.duration, delay: d, easing: SP.dicon.easing });
      fade(it, d, 130);
      end = Math.max(end, d + SP.dicon.duration);
    }
    fade(document.querySelector('.dh .hint'), t0 + 240, 260);
  }

  // —— 插件卡片（两种主页都有）——
  for (const phc of document.querySelectorAll('.phc')) {
    const p = center(phc);
    if (!p.ok) continue;
    const d = Math.min(50, dist(p) * 0.14);
    run(phc, [{ transform: off(p, 0.06) }, { transform: 'none' }], { duration: SP.place.duration, delay: d, easing: SP.place.easing });
    for (const c of phc.querySelectorAll('.phc-card')) fade(c, d);
    end = Math.max(end, d + SP.place.duration);
  }

  // —— 协作通览（两种主页都有；没有工作组在活动时这一层不存在）：位移给容器，透明度逐块给（块是玻璃 / 磨砂；一叠里叠在后面的不算）——
  for (const ov of document.querySelectorAll('.collab-home > .ov')) {
    // 容器从账户胶囊下面一直铺到 Dock 上沿，卡只占贴着 Dock 的那一截：离门心多远按卡实际占的那一块算
    const cards = [...ov.querySelectorAll('.slot:not(.back) > .nc, .peek.on')];
    const rs = cards.map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    if (!rs.length) continue;
    const p = { x: (Math.min(...rs.map((r) => r.left)) + Math.max(...rs.map((r) => r.right))) / 2,
                y: (Math.min(...rs.map((r) => r.top)) + Math.max(...rs.map((r) => r.bottom))) / 2 };
    const d = Math.min(50, dist(p) * 0.14);
    run(ov, [{ transform: off(p, 0.06) }, { transform: 'none' }], { duration: SP.place.duration, delay: d, easing: SP.place.easing });
    for (const c of cards) fade(c, d);
    end = Math.max(end, d + SP.place.duration);
  }

  // —— 左上标题：整行同一个落位进度（字距随之等比收拢、不参差），显影按字错开 10ms ——
  const brand = document.querySelector('.brand');
  if (brand) {
    brand.querySelectorAll('.bl').forEach((line, li) => {
      const d = 35 + li * 20;
      line.querySelectorAll('.ch').forEach((ch, i) => {
        const p = center(ch);
        run(ch, [{ transform: off(p, 0.05) }, { transform: 'none' }], { duration: SP.place.duration, delay: d, easing: SP.place.easing });
        fade(ch, d + i * 10, 160);
      });
      end = Math.max(end, d + SP.place.duration);
    });
  }

  ui.bootStage = 'land';
  setTimeout(() => { if (ui.bootStage === 'land') ui.bootStage = ''; }, end + 50);
  return end;
}
