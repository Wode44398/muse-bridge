// 吉祥物身边冒出来的小东西：心、星星、「!」「?」、z、跑命令时的 >_ 小条、改文件时的 + −、打完一轮的勾、落地扬灰；
// 还有跟着他走的两样：思考时头顶的三个点、晕的时候绕头转的星星。
// 都用 WAAPI 一次排好、播完自己删；颜色用各角色的主色，个头小、数量少。系统开了减少动态效果时一个都不出。
// 以 mixin 挂到 CodexPet 上（engine.js 末尾），this 就是引擎。

const SVG = {
  heart: '<svg viewBox="0 0 12 11" aria-hidden="true"><path d="M6 10.2 1.6 6.1A2.8 2.8 0 0 1 6 2.4a2.8 2.8 0 0 1 4.4 3.7Z" fill="currentColor"/></svg>',
  spark: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 0c.5 3.4 2.6 5.5 6 6-3.4.5-5.5 2.6-6 6-.5-3.4-2.6-5.5-6-6 3.4-.5 5.5-2.6 6-6Z" fill="currentColor"/></svg>',
  check: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.6 7.4 5.6 10.2 11.4 3.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>',
  note: '<svg viewBox="0 0 10 12" aria-hidden="true"><path d="M8.6 1v7.2a1.9 1.9 0 1 1-1.2-1.8V3.2L4 4v5.4a1.9 1.9 0 1 1-1.2-1.8V2.1Z" fill="currentColor"/></svg>',
};

const CHIPS = ['&gt;_', 'ls', 'git st', '✓'];

export const fxMethods = {
  _fxEl(cls, html, x, y) {
    const e = document.createElement('div');
    e.className = 'cxp-p ' + cls;
    e.innerHTML = html || '';
    e.style.left = x.toFixed(1) + 'px';
    e.style.bottom = y.toFixed(1) + 'px';
    this.fxL.appendChild(e);
    return e;
  },

  _anim(e, kf, o) {
    if (this.reduced || this.dead) { e.remove(); return null; }
    const a = e.animate(kf, { fill: 'both', ...o });
    a.playbackRate = this.speed;
    this._fxAnims.add(a);
    a.onfinish = () => { this._fxAnims.delete(a); if (!o.keep) e.remove(); };
    a.oncancel = () => { this._fxAnims.delete(a); if (!o.keep) e.remove(); };
    return a;
  },

  fx(kind, o = {}) {
    if (this.reduced || this.dead || !this.w) return null;
    const h = o.at || this.head(o.dx || 0, o.up != null ? o.up : 6);
    const acc = this.accent();
    const R = () => this.rand() - 0.5;
    if (kind === 'heart') {
      const e = this._fxEl('heart', SVG.heart, h.x, h.y);
      e.style.color = acc;
      const sx = o.sway != null ? o.sway : R() * 16;
      return this._anim(e, [
        { transform: 'translate(-50%,0) scale(.4)', opacity: 0 },
        { transform: `translate(calc(-50% + ${sx * 0.4}px),-8px) scale(1.08)`, opacity: 1, offset: 0.25 },
        { transform: `translate(calc(-50% + ${sx}px),-26px) scale(.9)`, opacity: 0 },
      ], { duration: 1100, easing: 'cubic-bezier(.2,.7,.3,1)', delay: o.delay || 0 });
    }
    if (kind === 'spark') {
      const e = this._fxEl('spark', SVG.spark, h.x, h.y);
      e.style.color = o.color || acc;
      const s = o.size || 1;
      return this._anim(e, [
        { transform: 'translate(-50%,50%) scale(0) rotate(0deg)' },
        { transform: `translate(-50%,50%) scale(${1.15 * s}) rotate(45deg)`, offset: 0.35 },
        { transform: 'translate(-50%,50%) scale(0) rotate(90deg)' },
      ], { duration: 620, easing: 'cubic-bezier(.3,.7,.4,1)', delay: o.delay || 0 });
    }
    if (kind === 'dust') {
      const e = this._fxEl('dust', '', o.at.x, o.at.y);
      const dir = o.dir || (R() > 0 ? 1 : -1);
      return this._anim(e, [
        { transform: 'translate(-50%,0) scale(.5)', opacity: 0.55 },
        { transform: `translate(calc(-50% + ${dir * (10 + this.rand() * 8)}px),-${3 + this.rand() * 4}px) scale(1.5)`, opacity: 0 },
      ], { duration: 480, easing: 'cubic-bezier(.2,.8,.3,1)' });
    }
    if (kind === 'z') {
      const e = this._fxEl('glyph z', 'z', h.x + 6, h.y - 4);
      return this._anim(e, [
        { transform: 'translate(-50%,0) scale(.6) rotate(-8deg)', opacity: 0 },
        { transform: 'translate(calc(-50% + 6px),-8px) scale(1) rotate(0deg)', opacity: 0.9, offset: 0.3 },
        { transform: 'translate(calc(-50% + 16px),-24px) scale(1.15) rotate(8deg)', opacity: 0 },
      ], { duration: 2000, easing: 'linear' });
    }
    if (kind === 'bang' || kind === 'ask') {
      const e = this._fxEl('glyph mark', kind === 'bang' ? '!' : '?', h.x + (o.dx2 || 0), h.y + 2);
      return this._anim(e, [
        { transform: 'translate(-50%,6px) scale(.2)', opacity: 0 },
        { transform: 'translate(-50%,-2px) scale(1.18)', opacity: 1, offset: 0.16 },
        { transform: 'translate(-50%,0) scale(1)', opacity: 1, offset: 0.26 },
        { transform: 'translate(-50%,0) scale(1)', opacity: 1, offset: 0.8 },
        { transform: 'translate(-50%,-6px) scale(.9)', opacity: 0 },
      ], { duration: o.dur || 1150, easing: 'ease-out' });
    }
    if (kind === 'chip') {
      // 从电脑屏幕那儿冒出一小条终端提示
      const text = o.text || (o.random ? CHIPS[Math.floor(this.rand() * CHIPS.length)] : '&gt;_');
      const e = this._fxEl('chip', text, this.x + this.bodyW * 0.32, this.feetY() + this.headH * 0.42);
      return this._anim(e, [
        { transform: 'translate(-50%,4px) scale(.7)', opacity: 0 },
        { transform: 'translate(-50%,-4px) scale(1)', opacity: 1, offset: 0.2 },
        { transform: `translate(calc(-50% + ${6 + this.rand() * 6}px),-22px) scale(.96)`, opacity: 0 },
      ], { duration: 1300, easing: 'cubic-bezier(.2,.7,.3,1)' });
    }
    if (kind === 'diff') {
      const add = o.add != null ? o.add : this.rand() < 0.62;
      const e = this._fxEl('glyph diff ' + (add ? 'add' : 'del'), add ? '+' : '−', this.x + this.bodyW * (0.18 + this.rand() * 0.28), this.feetY() + this.headH * 0.5);
      return this._anim(e, [
        { transform: 'translate(-50%,4px) scale(.5)', opacity: 0 },
        { transform: 'translate(-50%,-3px) scale(1.12)', opacity: 1, offset: 0.2 },
        { transform: `translate(calc(-50% + ${R() * 10}px),-20px) scale(.9)`, opacity: 0 },
      ], { duration: 1000, easing: 'cubic-bezier(.2,.7,.3,1)' });
    }
    if (kind === 'note') {
      const e = this._fxEl('note', SVG.note, h.x + (o.dx2 || R() * 18), h.y - 6);
      e.style.color = acc;
      return this._anim(e, [
        { transform: 'translate(-50%,0) scale(.5) rotate(-10deg)', opacity: 0 },
        { transform: 'translate(-50%,-6px) scale(1) rotate(0deg)', opacity: 1, offset: 0.25 },
        { transform: `translate(calc(-50% + ${R() * 14}px),-22px) scale(.9) rotate(12deg)`, opacity: 0 },
      ], { duration: 1200, easing: 'ease-out' });
    }
    if (kind === 'check') {
      const e = this._fxEl('check', SVG.check, h.x, h.y + 4);
      e.style.color = acc;
      const p = e.querySelector('path');
      this._anim(p, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 360, delay: 140, easing: 'cubic-bezier(.3,.7,.3,1)', keep: true });
      return this._anim(e, [
        { transform: 'translate(-50%,6px) scale(.3)', opacity: 0 },
        { transform: 'translate(-50%,-2px) scale(1.12)', opacity: 1, offset: 0.15 },
        { transform: 'translate(-50%,0) scale(1)', opacity: 1, offset: 0.25 },
        { transform: 'translate(-50%,0) scale(1)', opacity: 1, offset: 0.8 },
        { transform: 'translate(-50%,-8px) scale(.9)', opacity: 0 },
      ], { duration: 1500, easing: 'ease-out' });
    }
    return null;
  },

  _fxBurst(kind, n, o) {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + this.rand();
      const r = (o.spread || 14) * (0.6 + this.rand() * 0.6);
      this.fx(kind, { at: { x: o.x + Math.cos(a) * r, y: o.y + Math.sin(a) * r * 0.7 }, delay: i * 50, size: 0.8 + this.rand() * 0.4 });
    }
  },

  _dust(impact) {
    const n = impact > 900 ? 3 : 2;
    for (let i = 0; i < n; i++) for (const dir of [-1, 1]) this.fx('dust', { at: { x: this.x + dir * this.bodyW * 0.3, y: this.feetY() - 2 }, dir });
  },

  /** 跟着他走的常驻小东西：每一拍按 place() 摆位置；kill() 淡出删掉。 */
  _attach(cls, html, place) {
    const e = this._fxEl(cls, html, 0, 0);
    const f = () => { const p = place(); e.style.left = p.x.toFixed(1) + 'px'; e.style.bottom = p.y.toFixed(1) + 'px'; };
    f();
    const item = {
      e, f,
      kill: () => {
        const i = this._follow.indexOf(f);
        if (i >= 0) this._follow.splice(i, 1);
        e.classList.add('out');
        setTimeout(() => e.remove(), 260);
      },
    };
    this._follow.push(f);
    this._kick();
    return item;
  },

  dizzyStars(ms) {
    if (this.reduced) return;
    const it = this._attach('orbit', SVG.spark + SVG.spark + SVG.spark, () => this.head(0, 2));
    it.e.style.color = this.accent();
    this.after(ms, it.kill);
  },
};
