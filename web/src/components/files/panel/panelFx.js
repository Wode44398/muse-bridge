// 工作空间（手机 FilesPanel）的一次性小动作：滚动数字、文字原地换、文件夹张开 / 吞一下、冒一个 +N、走掉的那一份留影。
// 都是「发生了一件事」时播一遍就完的 WAAPI，不在常驻元素上留填充（状态的常驻样子归样式表管）。
// 参数照设计稿 workspace-redesign-demo/core.js。
import M from '../../../lib/files/wsMotion.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 滚动数字（Svelte action）：只滚变了的那一位。<span use:roll={n}> */
export function roll(el, value) {
  const draw = (v) => {
    const s = String(v), old = el.dataset.v;
    el.dataset.v = s; el.classList.add('ws-roll');
    if (old == null || old === s || M.reduced || !el.isConnected) { el.innerHTML = [...s].map((d) => `<span class="d"><span>${esc(d)}</span></span>`).join(''); return; }
    const up = parseFloat(s) >= parseFloat(old), L = Math.max(old.length, s.length), po = old.padStart(L, ' '), pn = s.padStart(L, ' ');
    el.innerHTML = '';
    for (let i = 0; i < L; i++) {
      const a = po[i], b = pn[i];
      if (a === ' ' && b === ' ') continue;
      const d = document.createElement('span'); d.className = 'd'; d.innerHTML = `<span>${b === ' ' ? '' : esc(b)}</span>`;
      el.append(d);
      if (a === b) continue;
      const o = document.createElement('span'); o.textContent = a === ' ' ? '' : a; o.style.cssText = 'position:absolute;left:0;top:0';
      d.append(o);
      M.play(d.firstChild, [{ transform: `translateY(${up ? .9 : -.9}em)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { spring: 'snap', fill: 'backwards' });
      M.done(M.play(o, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${up ? -.9 : .9}em)`, opacity: 0 }], { duration: 170, easing: M.EA.in })).then(() => o.remove());
    }
  };
  draw(value);
  return { update: draw };
}

/** 一段文字原地换掉（Svelte action）：旧的往上走、新的从下面来（位置名、行里的副文）。<span use:swapText={text}> */
export function swapText(el, text) {
  el.textContent = text ?? '';
  return {
    update(next) {
      const tx = next ?? '';
      if (el.textContent === tx) return;
      const p = el.offsetParent || el.parentElement;
      if (!el.isConnected || M.reduced || !p) { el.textContent = tx; return; }
      const old = el.cloneNode(true), r = el.getBoundingClientRect(), pr = p.getBoundingClientRect();
      Object.assign(old.style, { position: 'absolute', left: r.left - pr.left + 'px', top: r.top - pr.top + 'px', width: r.width + 'px', margin: 0, pointerEvents: 'none' });
      p.append(old);
      el.textContent = tx;
      M.done(M.play(old, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 130, easing: M.EA.in })).then(() => old.remove());
      M.play(el, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: M.EA.out, delay: 50, fill: 'backwards' });
    },
  };
}

/** 文件夹张开 / 合上（拖放目标、进入前的一瞬） */
export function foldOpen(el, on) { const svg = el?.querySelector?.('svg.fo'); if (svg) svg.classList.toggle('fo-open', !!on); }
/** 文件夹「吞」一下（东西落进去） */
export function gulp(el) {
  if (!el) return;
  M.play(el, [{ transform: 'scale(1.1)' }, { transform: 'scale(.86)', offset: .3 }, { transform: 'scale(1.06)', offset: .66 }, { transform: 'scale(1)' }], { duration: 460, easing: 'ease-out', fill: 'none' });
}
/** 在 layer 里冒一个 +N（pt：视口坐标） */
export function plusN(layer, pt, n) {
  if (!layer) return;
  const a = layer.getBoundingClientRect(), p = document.createElement('div');
  p.className = 'plusn'; p.textContent = '+' + n;
  p.style.left = pt.x - a.left + 'px'; p.style.top = pt.y - a.top + 'px';
  layer.append(p);
  M.done(M.play(p, [{ opacity: 0, transform: 'translate(-50%, -30%) scale(.6)' }, { opacity: 1, transform: 'translate(-50%, -110%) scale(1)', offset: .35 }, { opacity: 0, transform: 'translate(-50%, -190%) scale(1)' }], { duration: 820, easing: 'cubic-bezier(.2,.7,.3,1)' })).then(() => p.remove());
}
/** 走掉的那一份：在原位留一份幻影（克隆进 layer），缩一点、淡掉。r：它原来的视口矩形 */
export function ghostOut(layer, el, r, i = 0) {
  if (!layer || !el) return;
  // layer 是零尺寸的坐标原点（见 panel.css .ws-layer）：摆位置按它，看不看得见按它的宿主
  const a = layer.getBoundingClientRect(), b = layer.parentElement?.getBoundingClientRect() || a;
  if (r.bottom < b.top - 60 || r.top > b.bottom + 60) return;
  const g = el.cloneNode(true);
  g.classList.remove('p1', 'p2', 'taken', 'hide', 'on'); g.classList.add('ghost'); g.removeAttribute('data-fk');
  Object.assign(g.style, { position: 'absolute', left: r.left - a.left + 'px', top: r.top - a.top + 'px', width: r.width + 'px', height: r.height + 'px', margin: '0', contentVisibility: 'visible' });
  layer.append(g);
  M.done(M.play(g, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.86)' }], { duration: 170, easing: M.EA.in, delay: Math.min(i * 14, 84) })).then(() => g.remove());
}
/** 一页的内容一块块显出来（数据晚到、骨架淡掉以后） */
export function revealBlocks(inner) {
  if (!inner) return;
  [...inner.children].forEach((c, i) => M.play(c, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: M.EA.out, delay: i * 45, fill: 'backwards' }));
}
