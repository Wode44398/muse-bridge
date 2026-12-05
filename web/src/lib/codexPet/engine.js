// Codex 吉祥物引擎（不依赖 Svelte；宿主是 components/codex/Pet.svelte）。
//
// 素材只有官方精灵图那 11 行（待机、左右跑、挥手、跳、晕、托腮、敲电脑、开心、16 个方向的「看你」），一帧没新画。
// 丰富感来自三件事：
//   1. 脸按「中性长停 + 一闪的眨眼 + 慢慢演完的表情」现编（frames.js 的 petCycle），不照官方一格一换地连播；
//   2. 身体由物理算：位置、抛物线、压扁拉伸、被拎着时的摆动；官方跳跃帧自带的离地量真跳时扣掉，不然会「跳两遍」；
//   3. 一套能互相打断的小脚本（Codex 的状态反应、闲着的节目、你碰他），按优先级顶替，从当前姿势接着演。
// 他住在输入栏上沿这一条地面：上面叠了卡片就站卡片上（setLift），输入栏变高变矮时被顶上去或掉下来。
// 不跟着鼠标指针转头（2026-12-03 维护者定）；16 个方向的帧只给节目用（转圈、张望、看你打字）。
//
// 宿主：new CodexPet({ host, root, pet, url, meta, ... })，再把 Codex 的状态告诉他：
//   setMood(idle|thinking|search|command|edit|reply|ask|compact|limit)、event(sent|typing|token|done|error|stopped|answered)、
//   setLift(px)、setPet(name, { url, meta })、setQuiet(b)、setReduced(b)、appear()、disappear()、destroy()。
// 拆在几处：fx.js（身边冒出来的小东西）、programs.js（状态反应与闲着的节目）、plays.js（你碰他、鼠标逗他）。

import { PET, F, seq, NEUTRAL, closedFrame, ring, framePos, petCycle, CELL_W, CELL_H } from './frames.js';
import { G, NAP_MS, CANCEL, clamp, lerp, easeIO } from './util.js';
import { fxMethods } from './fx.js';
import { programMethods } from './programs.js';
import { playMethods } from './plays.js';

// 每个心情的底子：face 常驻用哪一行编排；look 脚本能不能用回头帧（拿着电脑、托着腮时不用，免得道具凭空消失）
export const MOODS = {
  idle: { face: 'idle', look: true },
  thinking: { face: 'waiting', look: false },
  search: { face: 'idle', look: true },
  command: { face: 'running', look: false },
  edit: { face: 'running', look: false },
  reply: { face: 'idle', look: true },
  ask: { face: 'waiting', look: false },
  compact: { face: null, look: false },
  limit: { face: null, look: false },
};
export const BUSY = new Set(['thinking', 'search', 'command', 'edit', 'reply', 'compact']);
// 抱着电脑敲的两种心情（跑命令冒 >_、改文件冒 + −）：互相换时脸和敲键盘接着演，只换冒出来的小东西
const TYPING = new Set(['command', 'edit']);

// 从精灵图量出来的主色有几个偏暗或偏淡，手动校一下（小心心、星星用）
const ACCENT = { fireball: '#ff8a3d', seedy: '#8cc84b', stacky: '#a99cff', rocky: '#c9a27e', bsod: '#3b9cff', hoots: '#f39a3c' };
const DEFAULT_BOX = [24, 30, 168, 200];

export class CodexPet {
  constructor(opt) {
    this.opt = opt;
    this.host = opt.host;
    this.root = opt.root || opt.host;
    this.pet = opt.pet || 'codex';
    this.url = opt.url || '';
    this.meta = opt.meta || null;
    this.quiet = !!opt.quiet;
    this.reduced = !!opt.reduced;
    this.rand = opt.rand || Math.random;
    this.speed = 1;
    this.dead = false;

    // 引擎自己的钟（看不见时停、慢放靠它），定时器都挂在它上面
    this.clock = 0;
    this._wall = performance.now();
    this._timers = [];
    this._raf = 0;
    this._to = 0;
    this._wasActive = false;
    this._fxAnims = new Set();
    this._follow = [];

    // 身体
    this.x = null; this.y = 0; this.vx = 0; this.vy = 0;   // x 等第一次量到宽度才定（页面可能还藏着）
    this.rot = 0; this.vr = 0; this.rotT = 0; this.pivot = 0;
    this.sy = 1; this.vsy = 0; this.syT = 1;
    this.floor = 0; this.lift = 0;
    this.mode = 'rest';             // rest | walk | air | held | tween
    this.frame = NEUTRAL;
    this.anchor = false;            // 扣掉这一格自带的离地量（真跳的时候）
    this.lookCur = null; this.lookT = null; this._lookTimer = null; this.lookOK = false;

    // 状态
    this.mood = 'idle';
    this.cur = null;                // 正在演的脚本 { name, pri, dead }
    this._faceGen = 0;
    this._moodFx = [];
    this.lastAct = 0;               // 最近一次有人理他（打字、鼠标靠近、点他、状态变化）
    this.taps = 0; this.lastTap = -1e9;
    this.bumps = [];
    this.hidden = false;            // 被戳得躲进托盘
    this.hiddenAll = false;         // 收起了（disappear）
    this.napping = false;
    this.ptr = { samples: [], over: false, circ: null };

    this._build();
    this._watchShown();
    this._bind();
    this.measure();
    this._applySheet();
    this._settle();
    this._kick();
  }

  // ================================================================ DOM
  _build() {
    const L = (this.layer = document.createElement('div'));
    L.className = 'cxp-layer';
    L.setAttribute('aria-hidden', 'false');
    const shadow = document.createElement('div');
    shadow.className = 'cxp-shadow';
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'cxp';
    el.tabIndex = -1;
    el.setAttribute('aria-label', this.opt.label || 'Codex');
    const fx = document.createElement('div');
    fx.className = 'cxp-fx';
    L.append(shadow, el, fx);
    this.shadow = shadow; this.el = el; this.fxL = fx;
    this.host.appendChild(L);
  }

  _applySheet() {
    this.el.style.backgroundImage = this.url ? `url("${this.url}")` : 'none';
  }

  homeX() {
    const right = this.opt.rightFor ? this.opt.rightFor(this.rootW) : 26;
    return clamp(this.W - right - this.w / 2, this.minX, this.maxX);
  }

  /** 量一次尺寸。宿主盒子高度变了（输入栏长高 / 变矮、换成提问面板）：他脚下那条线跟着动，顶上去或者掉下来。 */
  measure() {
    const W = this.host.clientWidth, H = this.host.clientHeight;
    if (!W) return;
    this.rootW = this.root.clientWidth || W;
    const size = this.opt.sizeFor ? this.opt.sizeFor(this.rootW) : 60;
    const wasW = this.W;
    this.W = W;
    this.size = size;
    this.w = size; this.h = (size * CELL_H) / CELL_W; this.k = size / CELL_W;
    const m = 16;
    this.minX = m + this.w / 2 - this.w * 0.12;
    this.maxX = W - m - this.w / 2 + this.w * 0.12;
    this.el.style.width = this.w + 'px';
    this.el.style.height = this.h + 'px';
    const box = this.meta?.box || DEFAULT_BOX;
    this.headH = (box[3] - box[1]) * this.k;          // 脚到头顶
    this.bodyW = (box[2] - box[0]) * this.k;
    this.footPad = (CELL_H - box[3]) * this.k;         // 格子底边到脚
    this.shadow.style.width = this.bodyW * 0.62 + 'px';
    // 宽度变了：按离右边的距离留在原处（他平时就待在右边）
    if (this.x == null) this.x = this.homeX();
    else if (wasW && wasW !== W && this.mode === 'rest') this.x += W - wasW;
    this.x = clamp(this.x, this.minX, this.maxX);
    // 盒子底边贴着停靠条不动，长高 = 他脚下那条线往上走了 dh：先把他留在原处，再让物理顶上去（变矮就掉下来）
    if (this._hostH != null && H !== this._hostH && !this.hiddenAll) {
      const dh = H - this._hostH;
      if (Math.abs(dh) < 600) { this.floor -= dh; this._kick(); }
    }
    this._hostH = H;
    this._render();
  }

  accent() { return ACCENT[this.pet] || this.meta?.accent || '#6c9cfc'; }

  // ================================================================ 钟与循环
  after(ms, fn) {
    const t = { due: this.clock + ms, fn };
    this._timers.push(t);
    this._kick();
    return t;
  }
  // 看不看得见。别在帧回调里读 offsetParent：它会当场把样式和布局补算出来，分页休眠（content-visibility:hidden）时
  // 还会强行解开整页去算——12-05 真机 Codex 页每次 110–150ms，而他睡着时每秒醒来看一眼，转场前后正好各撞上一次。
  // 休眠用 closest 判（只走 DOM 树）；其余（宿主收起、display:none）交给 IntersectionObserver 异步报（_watchShown）。
  _visible() { return this.layer.isConnected && !this.layer.closest('.keep.dormant') && this._shown; }
  _watchShown() {
    this._shown = true;
    if (typeof IntersectionObserver === 'undefined') return;
    this._io = new IntersectionObserver((es) => {
      const v = es[es.length - 1]?.isIntersecting ?? true;
      if (v === this._shown) return;
      this._shown = v;
      if (v) this._kick();   // 露面当场接着演，不等那一秒一次的回看
    });
    this._io.observe(this.layer);
  }
  _kick() {
    if (this._raf || this.dead) return;
    if (this._to) { clearTimeout(this._to); this._to = 0; }
    this._raf = requestAnimationFrame((now) => { this._raf = 0; this._tick(now); });
  }
  _active() {
    return this.mode !== 'rest' || Math.abs(this.sy - this.syT) > 0.002 || Math.abs(this.vsy) > 0.02 ||
      Math.abs(this.rot - this.rotT) > 0.2 || Math.abs(this.vr) > 0.5 || Math.abs(this.floor - this.lift) > 0.3;
  }
  _tick(now) {
    if (this.dead) return;
    // 页面换走了（别的分页、设置盖住）：钟停着，过一秒再看
    if (!this._visible()) { this._wall = now; this._to = setTimeout(() => { this._to = 0; this._kick(); }, 1000); return; }
    const dWall = Math.min(250, Math.max(0, now - this._wall));
    this._wall = now;
    const dt = dWall * this.speed;
    this.clock += dt;
    // 到点的定时器（触发时可能又挂新的）
    for (let guard = 0; guard < 50; guard++) {
      let hit = -1;
      for (let i = 0; i < this._timers.length; i++) if (this._timers[i].due <= this.clock) { hit = i; break; }
      if (hit < 0) break;
      const t = this._timers.splice(hit, 1)[0];
      if (t.fn) t.fn();
    }
    const act = this._active();
    if (dt > 0) {
      // 刚从睡着醒来的这一拍不拿整段时间算物理
      let left = this._wasActive ? Math.min(dt, 100) / 1000 : 1 / 60;
      while (left > 1e-6) { const h = Math.min(left, 1 / 120); this._physics(h); left -= h; }
    }
    this._wasActive = act;
    this._render();
    if (this.dead) return;
    if (this._active()) { this._kick(); return; }
    let next = Infinity;
    for (const t of this._timers) if (t.fn && t.due < next) next = t.due;
    if (next < Infinity) this._to = setTimeout(() => { this._to = 0; this._kick(); }, Math.max(0, (next - this.clock) / this.speed - 4));
  }

  setSpeed(k) {
    this.speed = k;
    for (const a of this._fxAnims) a.playbackRate = k;
    this._kick();
  }

  // ================================================================ 物理
  _physics(dt) {
    // 地面（输入栏上方叠了卡片就站在卡片上）：升起来时顶着他走，降下去时他掉下来
    if (this.floor !== this.lift) {
      if (this.lift > this.floor) {
        const d = this.lift - this.floor;
        this.floor = d < 0.5 ? this.lift : this.floor + d * Math.min(1, dt * 14);
      } else {
        const drop = this.floor - this.lift;
        this.floor = this.lift;
        if (this.mode === 'rest' || this.mode === 'walk' || this.mode === 'tween') {
          if (this.hidden || this.y < -1) { this.y += drop; this.y = Math.min(this.y, 0); }
          else {
            // 正走着 / 正挪着：先把那一步算走完，免得脚本一直等
            const w = this.walk || this.tw;
            this.walk = null; this.tw = null;
            this.y += drop;
            this._air({ vx: 0, vy: 0, fall: true });
            if (w) w.res();
          }
        } else this.y += drop;
      }
    }
    // 压扁拉伸：带回弹的弹簧
    const ks = 560, ds = 17;
    this.vsy += (-ks * (this.sy - this.syT) - ds * this.vsy) * dt;
    this.sy += this.vsy * dt;
    // 摆动
    const kr = this.mode === 'held' ? 70 : 260, dr = this.mode === 'held' ? 5 : 20;
    if (this.mode !== 'air' || this.vr === 0) this.vr += (-kr * (this.rot - this.rotT) - dr * this.vr) * dt;
    this.rot += this.vr * dt;

    if (this.mode === 'walk') this._walkStep();
    else if (this.mode === 'tween') this._tweenStep();
    else if (this.mode === 'air') this._airStep(dt);
    else if (this.mode === 'held') this._heldStep(dt);
  }

  _render() {
    if (!this.w) return;
    const fr = this.lookCur != null && this.lookOK ? ring(this.lookCur) : this.frame;
    const feet = this.anchor ? this._feet(fr) : 0;
    const tx = this.x - this.w / 2;
    const ty = -(this.floor + this.y) + feet * this.k;
    const sy = this.sy;
    const sx = 1 / Math.sqrt(Math.max(0.3, sy));
    const pv = this.pivot;
    this.el.style.transform = `translate3d(${tx.toFixed(2)}px,${ty.toFixed(2)}px,0) translateY(${-pv}px) rotate(${this.rot.toFixed(2)}deg) translateY(${pv}px) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;
    this.el.style.backgroundPosition = framePos(fr);
    // 钻进托盘：地面以下的部分剪掉
    this.el.style.clipPath = this.y < -0.5 ? `inset(0 0 ${(-this.y / sy).toFixed(1)}px 0)` : '';
    // 影子：离地越高越小越淡；钻进去时没有
    const air = Math.max(0, this.y);
    const s = Math.max(0.35, 1 - air / 140);
    this.shadow.style.transform = `translate3d(${(this.x - (this.bodyW * 0.62) / 2).toFixed(1)}px,${(-(this.floor + this.footPad) + 3).toFixed(1)}px,0) scale(${s.toFixed(3)},${s.toFixed(3)})`;
    this.shadow.style.opacity = this.y < -2 || this.hiddenAll ? 0 : (air > 1 ? Math.max(0, 0.9 - air / 160) : 0).toFixed(3);
    // 跟着他走的小东西（三个点、绕头的星星）：他动了才挪；它们自己的跳动和转圈是 CSS 动画，不用每帧醒着
    for (const f of this._follow) f();
  }

  _feet(fr) {
    const row = this.meta?.feet?.[fr.r];
    const v = row ? row[fr.c] : 0;
    return v > 0 ? v : 0;
  }

  // ---------------------------------------------------------------- 走
  _walkStep() {
    const w = this.walk;
    const t = clamp((this.clock - w.t0) / w.dur, 0, 1);
    // 起步和停下各占一小截：加速、匀速、减速
    const a = w.acc;
    let p;
    if (t < a) p = (t * t) / (2 * a * (1 - a));
    else if (t > 1 - a) p = 1 - Math.pow(1 - t, 2) / (2 * a * (1 - a));
    else p = (t - a / 2) / (1 - a);
    this.x = lerp(w.from, w.to, clamp(p, 0, 1));
    if (t >= 1) { this.mode = 'rest'; this.walk = null; w.res(); }
  }

  // ---------------------------------------------------------------- 补间（钻进钻出这类直上直下）
  _tweenStep() {
    const w = this.tw;
    const t = clamp((this.clock - w.t0) / w.dur, 0, 1);
    const e = w.ease(t);
    if (w.x != null) this.x = lerp(w.x0, w.x, e);
    if (w.y != null) this.y = lerp(w.y0, w.y, e);
    if (t >= 1) { this.mode = 'rest'; this.tw = null; w.res(); }
  }
  tween(o) {
    return new Promise((res) => {
      this.tw = { t0: this.clock, dur: o.dur, ease: o.ease || easeIO, x0: this.x, y0: this.y, x: o.x, y: o.y, res };
      this.mode = 'tween';
      this._kick();
    });
  }

  // ---------------------------------------------------------------- 空中
  _air(o) {
    this.mode = 'air';
    this.vx = o.vx || 0; this.vy = o.vy || 0;
    this.vr = o.vr || 0;
    this.pivot = o.vr ? this.h * 0.45 : 0;
    this.anchor = true;
    this.airOpt = o;
    this._faceGen++;
    this._kick();
  }
  _airStep(dt) {
    this.vy -= G * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    // 左右两边是墙
    if (this.x < this.minX || this.x > this.maxX) {
      const side = this.x < this.minX ? -1 : 1;
      this.x = side < 0 ? this.minX : this.maxX;
      const hard = Math.abs(this.vx) > 650;
      this.vx = -this.vx * 0.42;
      this.vr = this.vr ? -this.vr * 0.5 : 0;
      if (hard) { this._fxBurst('spark', 3, { x: this.x + side * this.bodyW * 0.45, y: this.feetY() + this.headH * 0.55, spread: 10 }); this._hit = (this._hit || 0) + 1; }
    }
    // 天花板（Codex 页的顶）
    const ceil = this.ceil();
    if (this.y + this.headH > ceil && this.vy > 0) { this.y = ceil - this.headH; this.vy = -this.vy * 0.35; }
    // 帧：起跳、最高点、下落
    if (!this.airOpt.keepFrame) {
      this.frame = this.vy > 220 ? F(4, 1) : this.vy < -220 ? F(4, 3) : F(4, 2);
      if (this.airOpt.fall && this.vy > -220) this.frame = F(5, 1);
    }
    if (this.y <= 0 && this.vy < 0) this._land();
  }
  _land() {
    const impact = -this.vy;
    this.y = 0;
    const o = this.airOpt;
    if (impact > 760 && !o.noBounce) {
      // 弹一下
      this.vy = impact * 0.26;
      this.vx *= 0.55;
      this.sy = 0.74; this.vsy = 0;
      this._dust(impact);
      o.bounced = (o.bounced || 0) + 1;
      if (o.bounced > 1) this.vy = 0;
      if (this.vy > 60) return;
    }
    this.mode = 'rest';
    this.vx = 0; this.vy = 0;
    const tumbled = Math.abs(this.rot) > 35;
    if (this.vr) { this.vr = 0; this.rot = ((this.rot % 360) + 540) % 360 - 180; }
    this.pivot = this.h * 0.45;
    this.rotT = 0;
    this.anchor = false;
    this.frame = F(4, 4);
    this.sy = clamp(1 - impact / 2600, 0.72, 0.94); this.vsy = 0;
    if (impact > 380) this._dust(impact);
    const res = o.res;
    this.airOpt = null;
    this.after(140, () => { if (this.mode === 'rest') this.pivot = 0; });
    if (res) res({ impact, tumbled, hits: this._hit || 0 });
    this._hit = 0;
    // 没有脚本接着演（比如脚下的卡片没了掉下来）：落稳后回到底子
    this.after(180, () => { if (!this.cur && this.mode === 'rest') this._settle(); });
  }
  ceil() {
    const lr = this.layer.getBoundingClientRect();
    const rr = this.root.getBoundingClientRect();
    return Math.max(80, lr.bottom - rr.top - this.floor - 8);
  }

  // ---------------------------------------------------------------- 被拎着
  _heldStep(dt) {
    const p = this.hold;
    // 手跟指针走，身子挂在手底下晃
    const nx = clamp(p.px - p.gx, this.minX - this.w, this.maxX + this.w);
    const ny = Math.max(-4, p.py - p.gy);
    const vx = (nx - this.x) / Math.max(dt, 1e-3);
    this.x = nx; this.y = ny;
    p.vx = lerp(p.vx, vx, 0.25);
    this.rotT = clamp(p.vx * 0.022, -30, 30);
    // 帧：甩动时乱蹬腿（官方拖动时就是左右跑的那两行），停着冲你挥手
    const still = Math.abs(p.vx) < 60;
    if (p.dizzy) this.frame = F(5, 2);
    else if (!still) {
      const k = p.vx > 0 ? 1 : 2;
      if (this.frame.r !== k || this.clock - p.ft > 90) { p.ft = this.clock; p.fc = (p.fc + 1) % 8; this.frame = F(k, p.fc); }
      p.stillT = this.clock;
    } else if (this.clock - p.stillT > 650) {
      if (this.clock - p.ft > 150) { p.ft = this.clock; p.wc = (p.wc + 1) % 4; this.frame = F(3, p.wc); }
    } else this.frame = F(4, 2);
  }

  // ================================================================ 脸
  /** 一串帧按各自的时长播（loop 就一直循环），被别的脸顶掉时返回 false。 */
  _frames(frames, opt = {}) {
    const gen = ++this._faceGen;
    return new Promise((res) => {
      let i = 0;
      const step = () => {
        if (gen !== this._faceGen) return res(false);
        const f = frames[i];
        this.frame = f;
        this._render();
        this.after(f.d, () => {
          if (gen !== this._faceGen) return res(false);
          i++;
          if (i >= frames.length) {
            if (opt.loop) { i = 0; return step(); }
            return res(true);
          }
          step();
        });
      };
      if (!frames.length) return res(true);
      step();
    });
  }
  _pose(f) { this._faceGen++; this.frame = f; this._render(); }

  /** 常驻的脸：按 row（idle | running | waiting）每轮现编。 */
  _faceLoop(row = MOODS[this.mood].face) {
    const gen = ++this._faceGen;
    if (!row) return;
    if (this.reduced) { this.frame = F(PET[row].row, 0); this._render(); return; }
    const run = () => {
      if (gen !== this._faceGen) return;
      const frames = petCycle(this.pet, row, this.rand);
      let i = 0;
      const step = () => {
        if (gen !== this._faceGen) return;
        if (i >= frames.length) return run();
        const f = frames[i++];
        this.frame = f;
        this._render();
        this.after(f.d, step);
      };
      step();
    };
    run();
  }

  /** 转头：一格一格转过去（沿 16 个方向走最近的那边，45ms 一格）。只给节目用，不跟指针。 */
  lookAt(a) {
    if (a == null) return this._lookRelease();
    a = ((a % 16) + 16) % 16;
    this.lookT = a;
    if (this.lookCur == null) {
      // 从正脸出发：先落在离目标最近的「朝下」那几格（最接近正脸）
      let best = 8, bd = 99;
      for (const s of [7, 8, 9]) { const d = Math.abs(((a - s + 24) % 16) - 8); if (d < bd) { bd = d; best = s; } }
      this.lookCur = best;
      this._render();
    }
    if (!this._lookTimer) this._lookStep();
  }
  _lookStep() {
    this._lookTimer = null;
    if (this.lookCur == null) return;
    const tgt = this.lookT;
    if (tgt == null) {
      // 往回转到朝下，再回正脸
      if (this.lookCur === 8 || this.lookCur === 7 || this.lookCur === 9) { this.lookCur = null; this._render(); return; }
    } else if (tgt === this.lookCur) return;
    const goal = tgt == null ? 8 : tgt;
    const diff = ((goal - this.lookCur + 24) % 16) - 8;
    this.lookCur = (this.lookCur + Math.sign(diff || 1) + 16) % 16;
    this._render();
    this._lookTimer = this.after(45, () => this._lookStep());
  }
  _lookRelease() {
    this.lookT = null;
    if (this.lookCur != null && !this._lookTimer) this._lookStep();
  }
  /** 屏幕上某一点（client 坐标）在他的哪个方向。 */
  dirTo(cx, cy) {
    const c = this.center();
    const dx = cx - c.x, dy = cy - c.y;
    if (Math.hypot(dx, dy) < 6) return null;
    return Math.round((((180 / Math.PI) * Math.atan2(dx, -dy) + 360) % 360) / 22.5) % 16;
  }
  center() {
    const lr = this.layer.getBoundingClientRect();
    const f = lr.bottom - this.feetY();
    return { x: lr.left + this.x, y: f - this.headH * 0.65, top: f - this.headH, feet: f };
  }
  feetY() { return this.floor + this.y + this.footPad; }
  head(dx = 0, up = 6) { return { x: this.x + dx, y: this.feetY() + this.headH + up }; }

  // ================================================================ 压扁拉伸
  squash(a) { this.sy = 1 - a; this.vsy = 0; this._kick(); }          // 一下子按扁，弹回来
  squashTo(v) { this.syT = v; this._kick(); }                        // 慢慢压到某个程度（蓄力、伸懒腰）

  // ================================================================ 脚本
  // pri：1 闲着的节目、2 状态反应、3 你碰他、4 拎着 / 收起
  run(name, pri, fn) {
    if (this.dead || this.hiddenAll && name !== 'appear') return false;
    if (this.cur && this.cur.pri > pri) return false;
    this._cancel();
    const tok = { name, pri, dead: false };
    this.cur = tok;
    this._stopMoodFx();
    this._faceGen++;
    // 回头帧会盖住脚本自己的帧：开演先收起，脚本要转头再自己 s.look
    this.lookOK = false; this.lookCur = null; this.lookT = null;
    const s = this._ctx(tok);
    Promise.resolve().then(() => fn(s)).catch((e) => { if (e !== CANCEL) console.error(e); }).finally(() => {
      if (this.cur === tok) { this.cur = null; this._settle(); }
    });
    return true;
  }
  _cancel() {
    if (!this.cur) return;
    this.cur.dead = true;
    this.cur = null;
    this.syT = 1;
    if (this.mode === 'walk') { this.mode = 'rest'; this.walk = null; }
    if (this.mode === 'tween') { this.mode = 'rest'; this.tw = null; }
    this._faceGen++;
  }
  _ctx(tok) {
    const P = this;
    const alive = () => { if (tok.dead) throw CANCEL; };
    return {
      get dead() { return tok.dead; },
      sleep(ms) { return new Promise((res) => P.after(ms, res)).then(alive); },
      frames(f, o) { alive(); return P._frames(f, o).then(alive); },
      pose(f) { alive(); P._pose(f); },
      async walkTo(x, v = 52) {
        alive();
        x = clamp(x, P.minX, P.maxX);
        const d = x - P.x;
        if (Math.abs(d) < 4) return;
        P.lookCur = null; P.lookT = null;
        const k = d > 0 ? 'running-right' : 'running-left';
        const dur = (Math.abs(d) / v) * 1000 + 260;
        P._frames(seq(k, 1, 0.92), { loop: true });
        await new Promise((res) => { P.walk = { from: P.x, to: x, t0: P.clock, dur, acc: Math.min(0.3, 240 / dur), res }; P.mode = 'walk'; P._kick(); });
        alive();
        P._pose(F(PET[k].row, 0));
        P.squash(0.05);
        await this.sleep(120);
        P._pose(NEUTRAL);
      },
      async hop(h, dx = 0, o = {}) {
        alive();
        P.lookCur = null; P.lookT = null;
        if (!o.noWindup) { P._pose(F(4, 0)); P.squashTo(0.84); await this.sleep(o.windup || 110); P.syT = 1; }
        const vy = Math.sqrt(2 * G * Math.max(4, h));
        const t = (2 * vy) / G;
        P.sy = 1.12; P.vsy = 0;
        const r = await new Promise((res) => P._air({ vx: dx / t, vy, res, keepFrame: o.keepFrame, noBounce: true }));
        alive();
        return r;
      },
      look(a) { alive(); P.lookOK = true; P.lookAt(a); },
      async glance(a, ms = 700) { alive(); P.lookOK = true; P.lookAt(a); await this.sleep(ms); P._lookRelease(); await this.sleep(260); },
      fx(k, o) { alive(); return P.fx(k, o); },
      squash: (a) => P.squash(a),
      squashTo: (v) => P.squashTo(v),
      rand: () => P.rand(),
      tween: (o) => { alive(); return P.tween(o).then(alive); },
    };
  }

  /** 没有脚本时回到底子：按心情的脸 + 心情自带的小东西 + 闲着的计划。 */
  _settle() {
    if (this.dead || this.cur || this.mode === 'held' || this.mode === 'air' || this.hiddenAll) return;
    this.anchor = false;
    this.syT = 1;
    const m = MOODS[this.mood];
    this.lookOK = !!m.look;
    // 节目留下的转头（张望、转圈）一律收回正脸
    if (!m.look) { this.lookCur = null; this.lookT = null; } else this._lookRelease();
    if (this.mood === 'compact') { this._compactHold(); return; }
    if (this.mood === 'limit') {
      if (this.reduced) { this._pose(closedFrame(this.pet)); return; }
      this.program('nap', { pri: 1, forced: true });
      return;
    }
    this._faceLoop();
    this._startMoodFx();
    this._planIdle();
  }

  _startMoodFx() {
    this._stopMoodFx();
    if (this.reduced) return;
    const mood = this.mood;
    const loop = (fn, a, b) => {
      const go = () => { if (this.mood !== mood || this.cur) return; fn(); this._moodFx.push(this.after(a + this.rand() * (b - a), go)); };
      this._moodFx.push(this.after(a * 0.5 + this.rand() * a * 0.5, go));
    };
    if (mood === 'thinking') {
      const it = this._attach('dots', '<i></i><i></i><i></i>', () => this.head(this.bodyW * 0.26, 2));
      this._moodFx.push({ kill: it.kill });
    } else if (mood === 'command') {
      loop(() => this.fx('chip'), 1300, 2600);
      this._typing();
    } else if (mood === 'edit') {
      loop(() => this.fx('diff'), 650, 1500);
      this._typing();
    } else if (mood === 'search') {
      // 看文件 / 上网查：左右张望着找
      let side = 1;
      loop(() => { this.lookOK = true; this.lookAt(side > 0 ? 3 : 13); side = -side; }, 900, 1400);
    } else if (mood === 'ask') {
      this._nudges = 0;
      loop(() => { if (this._nudges++ < 3) this.program('nudge', { pri: 2 }); }, 8000, 11000);
    }
  }
  _stopMoodFx() {
    for (const t of this._moodFx) { if (t.kill) t.kill(); else t.fn = null; }
    this._moodFx = [];
  }
  // 敲键盘的身子：三五下一串、停一停（脸不动，只是很轻地一点一点）
  _typing() {
    const mood = this.mood;
    const burst = () => {
      if (this.mood !== mood || this.cur) return;
      const n = 3 + Math.floor(this.rand() * 4);
      for (let i = 0; i < n; i++) this._moodFx.push(this.after(i * (95 + this.rand() * 40), () => { if (this.mood === mood && !this.cur && this.mode === 'rest') { this.sy = 0.985; this.vsy = 0; this._kick(); } }));
      this._moodFx.push(this.after(n * 120 + 380 + this.rand() * 700, burst));
    };
    this._moodFx.push(this.after(300, burst));
  }

  // 压缩上下文：慢慢被压扁、憋着，结束时弹回来（setMood 里）
  _compactHold() {
    this._faceGen++;
    this.frame = closedFrame(this.pet);
    this.syT = this.reduced ? 1 : 0.62;
    this.anchor = false;
    this._render();
    if (this.reduced) return;
    const shake = () => { if (this.mood !== 'compact' || this.cur) return; this.vsy += (this.rand() - 0.5) * 0.6; this._moodFx.push(this.after(160 + this.rand() * 200, shake)); };
    this._moodFx.push(this.after(700, shake));
    this._kick();
  }

  // 闲着：过一阵演个节目；很久没人理就打盹
  _planIdle() {
    if (this._idleT) this._idleT.fn = null;
    if (this._napT) this._napT.fn = null;
    if (this.mood !== 'idle' || this.quiet || this.reduced || this.hidden) return;
    this._idleT = this.after(14000 + this.rand() * 16000, () => { if (!this.cur && this.mood === 'idle') this.program(this._nextHobby()); });
    this._planNap();
  }
  // 70 秒没人理就打盹：到点时有人理过就顺延，正忙着就过 5 秒再看
  _planNap() {
    if (this._napT) this._napT.fn = null;
    const left = NAP_MS - (this.clock - this.lastAct);
    this._napT = this.after(Math.max(1000, left), () => {
      this._napT = null;
      if (this.mood !== 'idle' || this.quiet || this.reduced || this.hiddenAll) return;
      if (this.clock - this.lastAct < NAP_MS - 50) return this._planNap();
      if (this.cur || this.mode !== 'rest') { this._napT = this.after(5000, () => this._planNap()); return; }
      this.program('nap');
    });
  }
  _nextHobby() {
    if (!this._bag || !this._bag.length) {
      this._bag = ['stroll', 'look', 'stretch', 'hop', 'tinker', 'ponder', 'spin', 'dance', 'stroll'];
      for (let i = this._bag.length - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); [this._bag[i], this._bag[j]] = [this._bag[j], this._bag[i]]; }
    }
    return this._bag.pop();
  }
  poke(wake = true) { this.lastAct = this.clock; if (wake && this.napping && this.mood !== 'limit') this.wake(); }

  // ================================================================ 对外：状态
  setMood(m) {
    if (!MOODS[m] || m === this.mood) return;
    const prev = this.mood;
    this.mood = m;
    this.poke(false);
    // 压缩完了：「啵」地弹回来
    if (prev === 'compact' && !this.reduced) { this.syT = 1; this.sy = 0.62; this.vsy = 9; this.after(120, () => this._fxBurst('spark', 4, { x: this.x, y: this.feetY() + this.headH * 0.8, spread: 18 })); }
    if (this.napping && m !== 'limit') { this.wake(); return; }
    if (TYPING.has(prev) && TYPING.has(m) && !this.cur) { this._startMoodFx(); return; }
    // 心情换了：正在演的闲着的节目让路
    if (this.cur && this.cur.pri <= 1) this._cancel();
    if (m === 'ask') { this.program('alert'); return; }
    if (!this.cur) this._settle();
  }

  event(name, data = {}) {
    if (name === 'token') return this._onToken();
    this.poke();
    if (name === 'typing') return this._onTyping(data);
    if (name === 'sent') return this.program('send');
    if (name === 'done') return this.program(data.long ? 'bigdone' : 'done');
    if (name === 'error') return this.program('error');
    if (name === 'stopped') return this.program('stopped');
    if (name === 'answered') return this.program('answered');
    // 已经在「改文件」的底子上、或者正演着别的反应：不另起一段；正抱着电脑跑命令：就地冒几个 + −，不换脸
    if (name === 'edited') {
      if (this.mood === 'edit' || this.cur || this.mode !== 'rest') return;
      if (this.mood === 'command') return this._diffPop(data.a, data.d);
      return this.program('edited', { a: data.a, d: data.d });
    }
  }

  _onTyping(d) {
    if (this.quiet || this.reduced) return;
    if (this.mood !== 'idle' || this.mode !== 'rest') return;
    if (!this.cur) {
      // 回头看你打字（看的是输入框，不是鼠标指针）
      if (d.at) { this.lookOK = true; const a = this.dirTo(d.at.x, d.at.y); if (a != null) this.lookAt(a); }
      if (this._typeRel) this._typeRel.fn = null;
      this._typeRel = this.after(1800, () => { this._typeRel = null; if (!this.cur) this._lookRelease(); });
      // 你一直在打字，他也掏出电脑陪你敲
      if (!this._typeStart || this.clock - this._typeLast > 1500) this._typeStart = this.clock;
      if (this.clock - this._typeStart > 5000) this.program('typealong');
    }
    this._typeLast = this.clock;
  }
  _diffPop(a = 0, d = 0) {
    if (this.reduced) return;
    const total = Math.min(4, Math.max(2, Math.ceil((a + d) / 4))), adds = a + d ? Math.round((total * a) / (a + d)) : total;
    for (let i = 0; i < total; i++) this._moodFx.push(this.after(i * (220 + this.rand() * 140), () => { if (this.mood === 'command' && !this.cur) this.fx('diff', { add: i < adds }); }));
  }
  _onToken() {
    if (this.mood !== 'reply' || this.cur || this.mode !== 'rest' || this.reduced) return;
    if (this.clock - (this._tokT || 0) < 260) return;
    this._tokT = this.clock;
    this.sy = 0.975; this.vsy = -0.4; this._kick();
  }

  /** 脚下那条线比底线高多少（负数 = 更低，比如托盘收起后站到输入栏顶上）。 */
  setLift(px) { this.lift = Number(px) || 0; this._kick(); }
  setQuiet(b) {
    this.quiet = !!b;
    if (this.quiet && this.cur && this.cur.pri <= 1) this._cancel();
    if (!this.cur) this._settle();
  }
  setReduced(b) {
    if (this.reduced === !!b) return;
    this.reduced = !!b;
    if (this.cur && this.cur.pri < 4) this._cancel();
    if (this.reduced) { for (const a of this._fxAnims) a.cancel(); this._fxAnims.clear(); this.fxL.replaceChildren(); this._follow.length = 0; }
    this._settle();
  }

  /** 换角色：url / meta 是新角色的精灵图和量好的尺寸。quiet 时直接换，否则一团烟里换人。 */
  setPet(name, { url, meta, quiet = false } = {}) {
    const apply = () => {
      this.pet = name;
      this.url = url || '';
      this.meta = meta || null;
      this._applySheet();
      this._hostH = null;
      this.measure();
    };
    if (quiet || this.reduced || this.hiddenAll) { apply(); if (!this.cur) this._settle(); return; }
    this.run('swap', 3, async (s) => {
      // 往下一蹲、扑地冒烟、换好的那位从烟里弹起来，挥个手
      s.squashTo(0.5);
      await s.sleep(150);
      this._fxBurst('dust', 5, { x: this.x, y: this.feetY() + this.headH * 0.35, spread: 16 });
      this.el.classList.add('poof');
      await s.sleep(90);
      apply();
      this.syT = 1; this.sy = 0.55; this.vsy = 10;
      this.el.classList.remove('poof');
      await s.sleep(360);
      await s.frames(seq('waving', 1));
    });
  }

  destroy() {
    if (this.dead) return;
    this.dead = true;
    if (this.cur) this.cur.dead = true;
    cancelAnimationFrame(this._raf); clearTimeout(this._to);
    clearTimeout(this._chargeT); clearTimeout(this._menuT);
    this._timers.length = 0;
    for (const a of this._fxAnims) a.cancel();
    this._fxAnims.clear();
    this._unbind();
    this._io?.disconnect();
    this.layer.remove();
  }
}

Object.assign(CodexPet.prototype, fxMethods, programMethods, playMethods);
