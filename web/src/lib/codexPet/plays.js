// 你碰吉祥物：点（连着点依次挥手、眯眼、蹦着笑、转圈、晕，晕了还戳就躲进托盘）、点头顶拍头、
// 按住再松手蓄力跳、长按 / 右键出节目单、拎起来（甩出去翻跟头、来回猛晃晃晕）；
// 鼠标在他附近（只认鼠标）：移到身上踮脚、来回蹭、绕圈转晕、悬在头顶他跳起来够、侧面快速划过撞到他、停在旁边他走过来。
// 不跟着鼠标指针转头（2026-12-03 维护者定）。以 mixin 挂到 CodexPet 上，this 就是引擎。

import { F, seq, NEUTRAL, HAPPY, STARE, OUCH, closedFrame } from './frames.js';
import { G, clamp, easeIO } from './util.js';
import { reversals, circleStep, crossedFast } from './sense.js';

const BUSY = new Set(['thinking', 'search', 'command', 'edit', 'reply', 'compact']);

export const playMethods = {
  _bind() {
    const el = this.el;
    el.addEventListener('pointerdown', (e) => this._down(e));
    el.addEventListener('pointermove', (e) => this._move(e));
    el.addEventListener('pointerup', (e) => this._up(e));
    el.addEventListener('pointercancel', (e) => this._up(e, true));
    el.addEventListener('mousedown', (e) => e.preventDefault());     // 别抢输入框的焦点（手机上一碰就收键盘）
    // 右键；触屏长按时浏览器也会发一次（可能比我们自己的 520ms 早）：开过就别再开、松手也别当成点
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.press) {
        if (this.press.menu || this.press.drag) return;
        this.press.menu = true;
        clearTimeout(this._chargeT); clearTimeout(this._menuT);
        if (this.cur?.name === 'charge') { this.cur = null; this.syT = 1; this._settle(); }
      }
      this._menu();
    });
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') this.ptr.over = true; });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.ptr.over = false; });
    this._onRootMove = (e) => this._sense(e);
    this._onRootLeave = () => { this.ptr.samples = []; this.ptr.circ = null; };
    this.root.addEventListener('pointermove', this._onRootMove, { passive: true });
    this.root.addEventListener('pointerleave', this._onRootLeave);
    this._ro = new ResizeObserver(() => this.measure());
    this._ro.observe(this.host);
  },

  _unbind() {
    this.root.removeEventListener('pointermove', this._onRootMove);
    this.root.removeEventListener('pointerleave', this._onRootLeave);
    this._ro?.disconnect();
  },

  _local(e) {
    const lr = this.layer.getBoundingClientRect();
    return { x: e.clientX - lr.left, y: lr.bottom - e.clientY - this.floor };
  },

  _menu() { this.opt.onMenu?.(this.el); },

  // ---------------------------------------------------------------- 按下 / 拖 / 松手
  _down(e) {
    if (e.button > 0 || this.hiddenAll || !this.w) return;
    this.poke();
    try { this.el.setPointerCapture(e.pointerId); } catch {}
    const p = this._local(e);
    const wall = performance.now();
    this.press = { id: e.pointerId, wall, x0: e.clientX, y0: e.clientY, px: p.x, py: p.y, gx: p.x - this.x, gy: p.y - this.y, drag: false, charged: false, samples: [{ x: p.x, y: p.y, t: wall }] };
    if (this.hidden) return;
    // 按下就被按扁一点（只在站着的时候）
    if (this.mode === 'rest' && !this.reduced) { this.sy = 0.9; this.vsy = 0; this._kick(); }
    // 按住 200ms 开始蓄力（闲着才行），520ms 还没动就是长按：打开节目单
    this._chargeT = setTimeout(() => {
      if (!this.press || this.press.wall !== wall || this.press.drag) return;
      if (this.mood !== 'idle' || (this.cur && this.cur.pri > 1) || this.reduced) return;
      this.press.charged = true;
      if (this.cur) this._cancel();
      this.cur = { name: 'charge', pri: 3, dead: false };
      this._stopMoodFx();
      this._pose(F(4, 0));
      this.syT = 0.76;
      this._kick();
    }, 200);
    this._menuT = setTimeout(() => {
      if (!this.press || this.press.wall !== wall || this.press.drag) return;
      this.press.menu = true;
      if (this.cur?.name === 'charge') this.cur = null;
      this.syT = 1; this.squash(-0.06);
      this._settle();
      this._menu();
    }, 520);
  },

  _move(e) {
    const pr = this.press;
    if (!pr || pr.id !== e.pointerId) return;
    const p = this._local(e);
    pr.px = p.x; pr.py = p.y;
    pr.samples.push({ x: p.x, y: p.y, t: performance.now() });
    if (pr.samples.length > 12) pr.samples.shift();
    if (!pr.drag && !pr.menu && Math.hypot(e.clientX - pr.x0, e.clientY - pr.y0) > 6 && !this.reduced && !this.hidden) {
      // 拎起来
      pr.drag = true;
      clearTimeout(this._chargeT); clearTimeout(this._menuT);
      this._cancel();
      this._stopMoodFx();
      this.lookCur = null;
      this.syT = 1; this.sy = 1.08; this.vsy = 0;
      this.hold = { px: p.x, py: p.y, gx: pr.gx, gy: Math.max(pr.gy, this.headH * 0.55), vx: 0, ft: 0, fc: 0, wc: 0, stillT: this.clock, dirs: [], lastDir: 0, dizzy: false };
      this.pivot = this.hold.gy;
      this.anchor = true;
      this.mode = 'held';
      this.cur = { name: 'held', pri: 4, dead: false };
      this.el.classList.add('held');
      this._kick();
    }
    if (pr.drag && this.hold) {
      this.hold.px = p.x; this.hold.py = p.y;
      // 来回猛晃：一秒半里换向五次就晃晕了
      const s = pr.samples;
      if (s.length >= 3) {
        const dx = s[s.length - 1].x - s[s.length - 3].x;
        const dir = Math.abs(dx) > 10 ? Math.sign(dx) : 0;
        const now = performance.now();
        if (dir && dir !== this.hold.lastDir) { this.hold.dirs.push(now); this.hold.lastDir = dir; }
        this.hold.dirs = this.hold.dirs.filter((t) => now - t < 1500);
        if (this.hold.dirs.length >= 5 && !this.hold.dizzy) { this.hold.dizzy = true; this.dizzyStars(2600); }
      }
    }
  },

  _up(e, cancelled) {
    const pr = this.press;
    if (!pr || pr.id !== e.pointerId) return;
    this.press = null;
    clearTimeout(this._chargeT); clearTimeout(this._menuT);
    if (pr.menu) return;
    if (pr.drag) return this._throw(pr);
    if (cancelled) { this.syT = 1; if (this.cur?.name === 'charge') { this.cur = null; this._settle(); } return; }
    if (this.hidden) return this._unhide();
    if (pr.charged) {
      if (this.cur?.name === 'charge') this.cur = null;
      const held = performance.now() - pr.wall;
      const power = clamp((held - 200) / 300, 0.15, 1);
      this.syT = 1;
      this.run('charge', 3, async (s) => {
        await s.hop(18 + power * 62, 0, { noWindup: true });
        s.squash(0.12 + power * 0.1);
        if (power > 0.7) s.fx('spark', { up: 4 });
        await s.sleep(260);
      });
      return;
    }
    this._tap(pr);
  },

  _throw(pr) {
    this.el.classList.remove('held');
    const now = performance.now();
    const recent = pr.samples.filter((p) => now - p.t < 90);
    let vx = 0, vy = 0;
    if (recent.length >= 2) {
      const a = recent[0], b = recent[recent.length - 1];
      const dt = Math.max(16, b.t - a.t) / 1000;
      vx = (b.x - a.x) / dt; vy = (b.y - a.y) / dt;
    }
    const sp = Math.hypot(vx, vy);
    if (sp > 2600) { vx *= 2600 / sp; vy *= 2600 / sp; }
    const dizzy = this.hold?.dizzy;
    this.hold = null;
    this.cur = null;
    this._fling(vx, vy, dizzy);
  },

  /** 甩出去：带着手上的速度飞，快的会翻跟头；落地重了（或撞了墙、被晃晕过）就晕一下。 */
  _fling(vx, vy, dizzy) {
    if (this.cur) this._cancel();
    this._stopMoodFx();
    this.lookCur = null;
    if (this.mode === 'rest') this.pivot = this.h * 0.45;
    const fast = Math.hypot(vx, vy) > 900;
    const tok = { name: 'thrown', pri: 4, dead: false };
    this.cur = tok;
    new Promise((res) => this._air({ vx, vy, vr: fast ? clamp(vx * 0.6, -900, 900) : 0, res })).then((r) => {
      if (this.cur !== tok || this.dead) return;
      this.cur = null;
      const hard = r.impact > 1100 || r.tumbled || r.hits > 0 || dizzy;
      this.run('landed', 3, async (s) => {
        if (hard) {
          this.dizzyStars(1800);
          await s.frames(seq('failed', 1, 1.1));
          s.pose(OUCH);
          await s.sleep(300);
          for (let i = 0; i < 2; i++) { this.vr += (i % 2 ? -1 : 1) * 110; this._kick(); await s.sleep(110); }
        } else {
          await s.sleep(120);
          await s.glance(this.x > (this.minX + this.maxX) / 2 ? 12 : 4, 420);
        }
        s.pose(NEUTRAL);
      });
    });
  },

  // ---------------------------------------------------------------- 点
  _tap(pr) {
    const now = this.clock;
    const head = pr.py - this.y > this.headH * 0.62;
    this.taps = now - this.lastTap < 2400 ? this.taps + 1 : 1;
    this.lastTap = now;
    this.opt.onTap?.();
    if (this.reduced) return;
    this.squash(0.14);
    // Codex 在干活：只抬手示意一下，不打断
    if (BUSY.has(this.mood) || this.mood === 'ask') {
      this.run('busywave', 3, async (s) => { s.fx(this.mood === 'ask' ? 'ask' : 'note', { dx2: this.bodyW * 0.3 }); await s.frames(seq('waving', 1)); });
      return;
    }
    if (this.napping) { this.wake(); return; }
    if (head && this.taps < 4) {
      // 拍头：眯眼、冒一颗心
      this.run('pat', 3, async (s) => {
        s.pose(closedFrame(this.pet));
        s.squashTo(0.92);
        s.fx('heart');
        await s.sleep(560);
        this.syT = 1;
        s.squash(-0.04);
        s.pose(NEUTRAL);
        await s.sleep(200);
      });
      return;
    }
    const n = this.taps;
    if (n >= 6) return this._hide();
    const plays = [
      null,
      async (s) => { await s.frames(seq('waving', 1)); },
      async (s) => { this.anchor = true; s.fx('heart'); await s.frames([{ ...HAPPY, d: 600 }]); this.anchor = false; },
      async (s) => { s.fx('heart', { sway: -10 }); s.fx('heart', { sway: 12, delay: 140 }); await s.frames(seq('review', 1)); },
      async (s) => { await this._spinOnce(s); },
      async (s) => { this.dizzyStars(2400); await s.frames(seq('failed', 2, 1.1)); s.pose(OUCH); await s.sleep(500); },
    ];
    this.run('tap' + n, 3, plays[n]);
  },

  async _spinOnce(s) {
    this.lookOK = true;
    const hop = s.hop(14, 0, { keepFrame: true, windup: 70 });
    for (let i = 0; i < 16; i++) { this.lookCur = (8 + i) % 16; this._render(); await s.sleep(30); }
    await hop;
    this.lookCur = 8; this._lookRelease();
    s.squash(0.1);
    await s.sleep(300);
  },

  // 晕了还戳：钻进托盘只露半个脑袋，过一会儿自己探出来左右看；再点一下哄出来
  _hide() {
    this.run('hide', 3, async (s) => {
      this.hidden = true;
      s.squashTo(0.88); await s.sleep(90); this.syT = 1;
      s.pose(NEUTRAL);
      await s.tween({ y: -this.headH * 0.78, dur: 360, ease: (t) => t * t * (3 - 2 * t) });
      await s.sleep(2600);
      await s.tween({ y: -this.headH * 0.5, dur: 380, ease: easeIO });
      await s.glance(12, 700);
      await s.glance(4, 700);
      await s.sleep(1400);
      this.hidden = false;
      await this._popOut(s);
    });
  },
  _unhide() {
    this.run('unhide', 3, async (s) => { this.hidden = false; await this._popOut(s); });
  },
  async _popOut(s) {
    this.hidden = false;
    this.y = Math.min(this.y, -2);
    const vy = Math.sqrt(2 * G * (22 - this.y));
    await new Promise((res) => this._air({ vx: 0, vy, res, noBounce: true }));
    s.squash(0.14);
    await s.frames([{ ...STARE, d: 700 }]);
  },

  // ---------------------------------------------------------------- 鼠标在他附近
  _sense(e) {
    if (e.pointerType !== 'mouse' || this.press || this.hiddenAll || this.reduced || !this.w) return;
    const now = performance.now();
    const P = this.ptr;
    const c = this.center();
    const s = P.samples;
    s.push({ x: e.clientX, y: e.clientY, t: now });
    while (s.length && now - s[0].t > 1600) s.shift();
    const dx = e.clientX - c.x, dy = e.clientY - c.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 200) this.poke(dist < 90);
    if (this.napping) return;
    const free = !this.cur && this.mode === 'rest';
    const idle = this.mood === 'idle';

    // 侧面快速划过：被撞一下（三回生气走开）
    if (s.length >= 2 && idle && this.mode === 'rest' && (!this.cur || this.cur.pri <= 2)) {
      const dir = crossedFast(s[s.length - 2], s[s.length - 1], c.x, c.y, this.headH * 0.6);
      if (dir) return this._bumped(dir);
    }
    // 绕着他转圈：两圈就晕
    if (dist > 26 && dist < 170) {
      P.circ = circleStep(P.circ, Math.atan2(dy, dx), now);
      if (Math.abs(P.circ.sum) > Math.PI * 4 && idle && (!this.cur || this.cur.pri <= 1)) { P.circ = null; return this._circled(); }
    } else P.circ = null;

    // 头顶上方悬着不动：跳起来够（三次够不着放弃）
    const above = -dy > this.headH * 0.45 && -dy < this.headH * 0.45 + 80 && Math.abs(dx) < this.bodyW * 0.55;
    if (above && free && idle && !this.quiet) {
      if (!P.teaseT) P.teaseT = now;
      if (now - P.teaseT > 800 && now - (P.teaseEnd || -1e9) > 15000) { P.teaseT = 0; return this._reach(); }
    } else P.teaseT = 0;

    // 在他身上来回蹭：眯眼、冒心
    if (P.over && dist < this.headH) {
      if (reversals(s, now, 900) >= 3 && (!this.cur || this.cur.pri <= 1) && now - (P.rubEnd || -1e9) > 1200) {
        P.rubEnd = now;
        return this._rub();
      }
    }

    // 移到他身上：踮一下脚
    if (free && idle && P.over && !P.tiptoe) { P.tiptoe = true; this.syT = 1.04; this._kick(); }
    if (!P.over && P.tiptoe) { P.tiptoe = false; if (!this.cur) { this.syT = 1; this._kick(); } }

    // 停在他旁边（输入栏上面那一溜）不动：他走过来看看
    if (this._besideT) { this._besideT.fn = null; this._besideT = null; }
    if (free && idle && !this.quiet && Math.abs(dx) > 70 && Math.abs(dx) < 260 && dy > -90 && dy < 10) {
      const tx = e.clientX;
      this._besideT = this.after(1300, () => {
        this._besideT = null;
        if (this.cur || this.mood !== 'idle') return;
        if (this.clock - (this._besideLast ?? -1e9) < 12000) return;
        this._besideLast = this.clock;
        this._approach(tx);
      });
    }
  },

  _rub() {
    return this.run('rub', 3, async (s) => {
      s.pose(closedFrame(this.pet));
      s.squashTo(0.94);
      s.fx('heart'); await s.sleep(260); s.fx('heart', { sway: -12 });
      for (let i = 0; i < 3; i++) { this.vr += (i % 2 ? -1 : 1) * 60; this._kick(); await s.sleep(160); }
      this.syT = 1;
      this.anchor = true; s.pose(HAPPY); await s.sleep(500); this.anchor = false;
    });
  },

  _circled() {
    return this.run('circled', 3, async (s) => { this.dizzyStars(2200); await s.frames(seq('failed', 2)); s.pose(OUCH); await s.sleep(400); });
  },

  /** 走到指针旁边，正脸踮脚看看（不转头）。tx 是 client 坐标。 */
  _approach(tx) {
    const lr = this.layer.getBoundingClientRect();
    const goal = tx - lr.left - Math.sign(tx - lr.left - this.x) * (this.bodyW * 0.5 + 18);
    return this.run('approach', 1, async (s) => {
      await s.walkTo(goal, 64);
      s.pose(STARE);
      this.syT = 1.03;
      await s.sleep(1600);
      this.syT = 1;
    });
  },

  _bumped(dir) {
    const now = this.clock;
    this.bumps = this.bumps.filter((t) => now - t < 8000);
    this.bumps.push(now);
    const angry = this.bumps.length >= 3;
    if (angry) this.bumps = [];
    this.run('bumped', 3, async (s) => {
      s.fx('bang');
      s.pose(OUCH);
      this.vr += dir * 260; this._kick();
      await s.tween({ x: clamp(this.x + dir * 14, this.minX, this.maxX), dur: 200, ease: (t) => 1 - Math.pow(1 - t, 3) });
      await s.sleep(260);
      if (angry) {
        s.pose(STARE);
        await s.sleep(800);
        await s.walkTo(this.x - dir * 90, 70);
        await s.glance(dir > 0 ? 4 : 12, 500);
      } else {
        s.pose(NEUTRAL);
        await s.sleep(200);
      }
    });
  },

  _reach() {
    const P = this.ptr;
    this.run('reach', 1, async (s) => {
      for (let i = 0; i < 3; i++) {
        s.pose(STARE);
        await s.sleep(260);
        await s.hop(24 + i * 6, 0, { windup: 120 });
        s.squash(0.12);
        await s.sleep(420);
      }
      // 够不着：垂头叹气
      P.teaseEnd = performance.now();
      s.pose(OUCH);
      s.squashTo(0.92);
      await s.sleep(700);
      this.syT = 1;
      await s.glance(10, 600);
    });
  },

  /** 不用真鼠标也能把一种玩法演一遍（验证用；节目单里的节目走 program）。 */
  trigger(name) {
    const tap = (n, head) => { this.taps = n - 1; this.lastTap = this.clock; this._tap({ py: head ? this.y + this.headH * 0.9 : this.y + this.headH * 0.3 }); };
    const m = /^tap(\d)$/.exec(name);
    if (m) return tap(+m[1]);
    if (name === 'pat') return tap(1, true);
    if (name === 'hide') { this.taps = 5; this.lastTap = this.clock; return this._tap({ py: 0 }); }
    if (name === 'throw') return this._fling(this.x > (this.minX + this.maxX) / 2 ? -1250 : 1250, 820, false);
    if (name === 'toss') return this._fling(this.x > (this.minX + this.maxX) / 2 ? -260 : 260, 520, false);
    if (name === 'shake') return this._fling(0, 200, true);
    if (name === 'rub') return this._rub();
    if (name === 'circle') return this._circled();
    if (name === 'reach') return this._reach();
    if (name === 'bump') return this._bumped(this.x > (this.minX + this.maxX) / 2 ? -1 : 1);
    if (name === 'approach') { const lr = this.layer.getBoundingClientRect(); return this._approach(lr.left + (this.x > (this.minX + this.maxX) / 2 ? this.x - 150 : this.x + 150)); }
    if (name === 'menu') return this._menu();
    return this.program(name, { pri: 2 });
  },
};
