// Clawd 桌宠引擎：一只站在页面上的像素小螃蟹。不依赖 Svelte，宿主是 components/claude/ClawdPet.svelte。
//
//   const pet = new ClawdPet({ layer, scope, sprites })   layer = 他所在的那一层（pointer-events:none），scope = 找台面的范围
//   pet.mount()               出场
//   pet.setScene('think')     Claude 此刻在做什么（见 scenes.js 的 SCENES），'idle' = 没在干活
//   pet.react('sent')         一次性的反应（见 REACT）
//   pet.perform('coffee')     点播一个动作（见 acts.js 的 ACTS）
//   pet.typing(true, {x, y})  用户正在输入框里打字（坐标是 layer 内的像素）
//
// 台面：scope 的直接子元素里带 data-pet-zone 的是「有台面的区域」，只在它们里面找（不去翻整条对话）。
//       区域里带 data-pet-ground="<类别>" 的是能站的信息块；带 data-pet-avoid 的是不能挡的东西（文字、按钮）；
//       带 data-pet-shelf="<类别>" 的是一排小东西（芯片行）：其中有底色或描边的（真正的块）能站，只是一行字的只能让开。
//       每块各算各的（芯片折成两行也是一颗一颗的）：脚要整个踩在块上，头顶不能压着别的块，算法在 terrain.js。
//       data-pet-pref 越大越优先；你把他放到哪类块上，他就住那类（home）。看不见的、正在退场的都不算。
// 挪地方：同一块上走、跑、踩滑板；块和块之间跳过去、扒着边沿爬上去，太远太高就叫云来驾云过去。
//       脚下那块没了就掉下去（下面太远的话云会来接）；块从他脚下长出来就被顶上去；突然冒出来插在他身上，就吓一跳蹦到它上面。
//
// 互动：你碰他时的反应在 plays.js，鼠标悬停的感知在 hover.js，身边冒出来的小东西（心、星星……）在 fx.js。
//
// 节拍：素材是每秒 12 帧的像素画，动作按 12 帧走；走路每帧挪一格，不滑步。
//       拎起来、下落、骑车这些用连续的位置，画面仍然落在设备像素上。
import { Sprites } from './sprites.js';
import { Fx } from './fx.js';
import { Hover } from './hover.js';
import { ACTS, RIDES } from './acts.js';
import { BODY, WALK, spansOf, inSpans, nearestIn, box, touching, plan, jumpPath } from './terrain.js';
import { SCENES, kitOf, runScene, REACT, KEYWORDS, HOBBY, SMALL, idleDirector } from './scenes.js';
import { Tempo, follow } from '../petTempo.js';
import { TICK, irnd, clamp, shuffle } from './util.js';

const SETTLE = 600;       // 站的地方变得不合适以后，等版面停稳多久（毫秒）才挪
const JOLT = 160;         // 有块突然插在他身上：等多久（毫秒）再蹦（块多半正在淡进来）
const GRACE = 100;        // 脚下那块不见了、原地又没有新的一块接上：等多久（毫秒）认定它真没了，掉下去
const HOVER = 7;          // 驾云时他的脚离台面几格（云的下半截正好 7 格：云底贴着台面）
const SEAT = 3;           // 站在云上时脚陷进云里几格（云顶的绒毛挡住一截腿）
const clear = (c) => !c || c === 'transparent' || /(?:,|\/)\s*0(?:\.0+)?\s*\)$/.test(c);   // 颜色是不是全透明
const VIS = { checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true };   // 新旧两套参数名都带上

export class ClawdPet {
  constructor(o) {
    this.o = o || {};
    this.layer = o.layer; this.scope = o.scope || o.layer.parentElement;
    this.S = new Sprites(o.sprites);
    this.cellCss = o.cell || 2; this.valTick = 0;
    this.clock = { now: 0, scale: 1, paused: false, last: performance.now() };
    this.timers = []; this.acc = 0; this.rate = 1; this.wait = 0; this.tickN = 0; this.trackUntil = 0;
    this.pos = { x: 0, y: 0 }; this.prev = { x: 0, y: 0 }; this.smooth = false; this.free = false;
    this.pose = { clip: 'Looking', f: 0, flip: false, dy: 0, cg: false };
    this.cur = null; this.queue = []; this.sys = []; this.scene = 'idle'; this.doing = 'idle'; this.sceneOpt = null; this.tempo = new Tempo();
    this.mode = 'off'; this.blocks = []; this.plats = []; this.byEl = new Map(); this.plat = null; this.pel = null; this.gx = 0; this.home = o.home || null; this.cloud = null;
    this.vel = { x: 0, y: 0 }; this.taps = []; this.lastTap = 0; this.tapI = 0;
    this.quiet = !!o.quiet; this.sound = !!o.sound; this.sfxMap = o.sfx || null; this.reduced = !!o.reduced; this.activeAt = 0; this.hobbies = [];
    this.hobbyAfter = o.hobbyAfter ?? 25000; this.napAfter = o.napAfter ?? 180000;
    this.ptr = null; this.ptrAt = -1e9; this.look = null; this.typingOn = false; this.typingAt = null;
    this.flipAct = false; this.sunk = 0; this.napping = false; this.wakeFlag = false; this.menuOpen = false; this.bubble = null;
    this.fx = new Fx(); this.hv = new Hover(); this.over = false; this.boopN = 0; this.bumps = []; this.pats = 0; this.patAt = 0; this.dizzyAt = -1e9; this.purrUntil = 0; this.shakenAt = -1e9;
    this._loopB = (t) => this._loop(t);
    this._off = new AbortController();
    this._build(); this._listen();
    this.P = this._makeP();
  }

  /* ---------- 搭 DOM（样式在宿主组件里） ---------- */
  _build() {
    const root = this.root = document.createElement('div'); root.className = 'cp-pet'; root.style.visibility = 'hidden';
    const cv = this.cv = document.createElement('canvas'); cv.className = 'cp-cv'; this.ctx = cv.getContext('2d');
    const hit = this.hit = document.createElement('button'); hit.className = 'cp-hit'; hit.type = 'button';
    if (this.o.label) hit.setAttribute('aria-label', this.o.label);
    root.append(cv, hit); this.layer.appendChild(root);
    const ccv = this.ccv = document.createElement('canvas'); ccv.className = 'cp-cloud'; ccv.style.visibility = 'hidden';   // 他驾的云：画在他前面，云顶的绒毛盖住一截腿
    this.layer.appendChild(ccv);
    this.cloudArt = this.S.prop('CloudCarry', 12, [-34, -21]);
    this._metrics();
  }
  _metrics() {
    const dpr = window.devicePixelRatio || 1, e = this.S.ext;
    this.dpr = dpr; this.s = Math.max(1, Math.round(this.cellCss * dpr)); this.u = this.s / dpr;   // u = 一格的 CSS 像素；s = 一格的设备像素（整数，所以不糊）
    this.cols = e.l * 2; this.rows = e.u + e.d;
    this.cv.width = this.cols * this.s; this.cv.height = this.rows * this.s;
    this.cv.style.width = this.cols * this.u + 'px'; this.cv.style.height = this.rows * this.u + 'px';
    this.ox = e.l * this.s; this.oy = e.u * this.s;
    const A = this.cloudArt, cc = this.ccv, k = this.s;
    cc.width = A.w * k; cc.height = A.h * k; cc.style.width = A.w * this.u + 'px'; cc.style.height = A.h * this.u + 'px';
    const cx = cc.getContext('2d'); for (const [x, y, col] of A.px) { cx.fillStyle = col; cx.fillRect(x * k, y * k, k, k); }
    this._drawn = null; this._ck = null; this._hitBox();
  }
  _hitBox() {
    const e = this.S.ext, u = this.u, vis = Math.max(6, 16 - Math.max(0, this.pose.dy || 0)) * u;        // 钻下去以后只剩露出来的那一截能点
    const w = 24 * u + 8, h = Math.max(vis + 10, this.touchy ? 44 : 32);
    Object.assign(this.hit.style, { left: (e.l - 12) * u - 4 + 'px', top: e.u * u - Math.min(h, vis + 12) + 'px', width: w + 'px', height: Math.min(h, vis + 12) + 'px' });
  }

  /* ---------- 时间 ---------- */
  _after(ms, fn) { const t = { at: this.clock.now + ms, fn }; this.timers.push(t); this._kick(); return t; }
  _cancel(t) { const i = this.timers.indexOf(t); if (i >= 0) this.timers.splice(i, 1); }
  after(ms, fn) { return this._after(ms, fn); }                  // 给宿主用的定时器：跟着他的时钟走，暂停时不走
  cancel(t) { if (t) this._cancel(t); }
  _runTimers() { const now = this.clock.now; for (let i = 0; i < this.timers.length; i++) if (this.timers[i].at <= now) { const t = this.timers.splice(i--, 1)[0]; t.fn(); } }
  _tracking() { return performance.now() < this.trackUntil; }
  _loop(t) {
    this.raf = 0;
    const c = this.clock, dt = Math.min(120, t - c.last); c.last = t;
    if (this._tracking()) { this._readTerrain(); this._syncGround(); }
    if (!c.paused && this.mode !== 'off') this._advance(dt * c.scale);
    this._render();
    this._plan();
  }
  _advance(ms) {
    this.clock.now += ms; this._runTimers();
    if (this.mode === 'fall') this._physics(ms);
    this.acc += ms * this.rate;
    let guard = 0;
    while (this.acc >= TICK && guard++ < 6) { this.acc -= TICK; this._tick(); }
    if (this.acc > TICK) this.acc = 0;
  }
  _plan() {
    if (this.raf || this.sleepT || this.clock.paused || this.mode === 'off' || document.hidden) return;
    if ((this.mode === 'live' || this.mode === 'hidden') && !this.smooth && !this.ptrDown && !this.pressPose && !this._tracking()) {
      // 画面只在拍子上变：离下一个要演的拍子还远，就定个闹钟睡过去，不必每一帧都醒
      const next = this.timers.reduce((m, t) => Math.min(m, t.at - this.clock.now), Infinity);
      const need = Math.min(((this._lively() ? 0 : this.wait) * TICK + TICK - this.acc) / this.rate, next) / this.clock.scale;   // 身边有东西在飘：每一拍都要醒
      if (need > 24) {
        const t0 = performance.now();
        this.sleepT = setTimeout(() => { this.sleepT = 0; this._slept(performance.now() - t0); this._loop(performance.now()); }, Math.min(400, need));   // 闹钟响了直接演这一拍，不再等下一帧
        this.sleepAt = t0;
        return;
      }
    }
    this.raf = requestAnimationFrame(this._loopB);
  }
  _slept(real) {
    const c = this.clock, ms = real * c.scale; c.now += ms; c.last = performance.now();
    let acc = this.acc + ms * this.rate;
    const skip = this._lively() ? 0 : Math.min(this.wait, Math.floor(acc / TICK));           // 只跳过本来就不用演的拍子；该演的那一拍留给下一帧
    acc -= skip * TICK; this.wait -= skip; this.tickN += skip; this.acc = Math.min(acc, TICK * 2);
    this._runTimers(); this._readTerrain(); this._syncGround(); this._restSense();
    if (skip && this.o.onTick) this.o.onTick(this.info());
  }
  _kick() {
    if (this.sleepT) { clearTimeout(this.sleepT); this.sleepT = 0; this._slept(performance.now() - this.sleepAt); }
    if (!this.raf && !this.clock.paused && this.mode !== 'off' && !document.hidden) this.raf = requestAnimationFrame(this._loopB);
  }
  _lively() { return this.fx.live || this.boopN > 0 || !!(this.cloud && this.cloud.leaving); }
  _wake() { this.wait = 0; this._kick(); }                       // 外面有事：别等了，下一拍就看
  setTimeScale(k) { this._kick(); this.clock.scale = k; this.layer.style.setProperty('--cp-k', String(1 / k)); }
  // 页面不在眼前（切到别的分页）：整个停住，回来接着演；离开得久，回来先打个招呼
  pause(on) {
    on = !!on; if (on === this.clock.paused) return;
    this._kick(); this.clock.paused = on;
    if (on) { this.pausedAt = performance.now(); return; }
    this.clock.last = performance.now();
    if (this.mode === 'off') { if (this._mountOpt) this.mount(this._mountOpt); return; }
    this.layoutChanged();
    if (performance.now() - (this.pausedAt || performance.now()) > 60000 && this.scene === 'idle') this.react('welcome');
  }
  step() { if (!this.clock.paused) return; this.clock.now += TICK; this._runTimers(); this._tick(); this._render(); }       // 逐帧：往前走一拍（调试用）
  // 台面正在挪（页面在做过渡）：接下来这段时间每一帧都重新量，他跟着走，不一顿一顿地追
  track(ms = 600) { this.trackUntil = performance.now() + ms; this._kick(); }

  /* ---------- 一拍 ---------- */
  _tick() {
    this.tickN++;
    this.prev.x = this.pos.x; this.prev.y = this.pos.y;
    if (this.boopN > 0) this.boopN--;
    this.fx.tick();
    const cl = this.cloud;
    if (cl && cl.leaving) { cl.x += (cl.dir || 1) * 3 * this.u; cl.y -= this.u; if (++cl.gone > 3) cl.a -= 0.14; if (cl.a <= 0) this.cloud = null; }   // 云送完他：横着开走、往上飘一点、淡出（不从他身前擦过）
    if (this.tickN % 3 === 0) this._readTerrain();
    this._syncGround();
    if (this.mode === 'held') this._heldPose();
    else if (this.mode === 'fall') {
      if (this.thrown) this._show('Turning', [5, 6, 17, 18][this.tickN % 4], { air: true, flip: (this.tickN >> 2) % 2 === 1 });   // 被甩出去：翻着跟头飞
      else this._show('Jumping', this.vel.y < 0 ? 6 : 12, { air: true });
    }
    else if (this.mode === 'live' || this.mode === 'hidden') {
      if (this.mode === 'live' && this.lost && !this.free) this._fallNow();
      else if (this.lost || this.tickN - this.valTick >= 6) { this.valTick = this.tickN; this._validate(); }
      if (this.mode === 'live' || this.mode === 'hidden') this._step();
    }
    if (this.o.onTick) this.o.onTick(this.info());
  }
  _step() {
    if (this.wait > 0) { this.wait--; return; }
    for (let guard = 0; guard < 5; guard++) {
      if (!this.cur) this._next();
      if (!this.cur) return;
      const cur = this.cur, r = cur.gen.next();
      if (!r.done) { if (typeof r.value === 'number' && r.value > 1) this.wait = Math.round(r.value) - 1; return; }
      if (this.cur === cur) this.cur = null;
      if (cur.done) cur.done();
    }
  }
  _next() {
    this.rate = 1; this.smooth = false; this.wait = 0;
    if (this.free) {                                           // 上一段在半空里被打断了：脚下踩着那块就接着站，悬空就掉下去
      this.free = false;
      const P = this.plat;
      if (P && Math.abs(P.top - this.pos.y) <= 1 && this.pos.x >= P.left && this.pos.x <= P.right) this.gx = this.pos.x - P.left; else this.lost = true;
    }
    if (this.sys.length) { const s = this.sys.shift(); return this._start('system', s.name, s.run, s.opt, s.done); }
    if (this.mode === 'hidden') return this._start('system', 'peek', peekScript);
    this.flipAct = false; this.actNow = null;
    if (this.queue.length) { const q = this.queue.shift(); return this._start('react', q.name, q.run, q.opt); }
    if (this.doing !== 'idle') return this._start('scene', this.doing, runScene, this.sceneOpt);
    return this._start('idle', 'idle', idleDirector);
  }
  _start(kind, name, run, opt, done) {
    const cur = { kind, name, stop: false, t0: this.clock.now, opt: opt || {}, done };
    this.cur = cur; cur.gen = run.call(this, this.P, cur.opt);
  }
  _stop(fast = true) { const c = this.cur; if (c && !c.stop) { c.stop = true; if (fast) this.rate = Math.max(this.rate, fast === true ? 2 : fast); } this._wake(); }   // 收势按两倍速走（或给定的倍速）：退场比进场快
  _kill() { this.cur = null; this.wait = 0; this.rate = 1; this.smooth = false; this.napping = false; this._dropCloud(); }
  _dropCloud() { const c = this.cloud; if (c && !c.leaving) { if (c.ride) { c.x = this.pos.x; c.y = this.pos.y; } c.ride = false; c.leaving = true; c.gone = 0; } }
  info() {
    const c = this.cur, sc = c && c.kind === 'scene' ? SCENES[c.name] : null;
    return { mode: this.mode, scene: this.scene, doing: this.doing, kind: c ? c.kind : '', name: c ? c.name : '', act: this.actNow || (sc ? sc.act : c ? c.name : ''),
      clip: this.pose.clip, frame: this.pose.f, x: Math.round(this.pos.x), y: Math.round(this.pos.y), ground: this.plat ? this.plat.cat : null, idle: Math.round(this.idleMs() / 1000), tick: this.tickN };
  }

  /* ---------- 对外：状态、反应、点播 ---------- */
  // opt.say = 头顶一直挂着的一句话（等你批准时用），opt.onTap / opt.go = 这句话能点、点了做什么、后面跟的小字
  // this.scene = Claude 此刻在做什么；this.doing = 他手上正在干的那件（_next 演的是它）。两者不总是一样：
  // Claude 一两秒换一个工具时，他跟的是最近这一阵主要在干什么（tempo.js），不跟每一下收道具、掏道具
  setScene(name, opt) {
    name = SCENES[name] ? name : 'idle';
    const prev = this.scene;
    this.sceneOpt = opt || null;
    this._sceneSay();
    if (name === prev) return;
    this.scene = name; this._touch(); this.wakeFlag = true;
    if (name === 'idle') this.tempo.reset(this.clock.now);                       // 一轮结束：下一轮从头攒
    else if (SCENES[name].urgent) this.tempo.rest(this.clock.now);               // 停下来等你：哪件都不涨（不然等完了会被它顶回去）
    else this.tempo.request(kitOf(name), name, SCENES[name].w, this.clock.now);
    this._settle();
  }
  _settle() {
    if (this._recheck) { this._cancel(this._recheck); this._recheck = null; }
    const was = this.doing, c = this.cur, live = this.mode === 'live';
    // 手上这件拿出来多久了。没拿着（正在演反应、挪地方，或者上一件还在往回收）：不用等它用够
    const held = live && c && c.kind === 'scene' && !c.stop && kitOf(c.name) === kitOf(was) ? this.clock.now - c.t0 : Infinity;
    const { to, wait, urgent } = follow(this.tempo, SCENES, this.scene, was, held, this.clock.now);
    if (wait) this._recheck = this._after(wait, () => { this._recheck = null; this._settle(); });
    if (to === was) return;
    this.doing = to;
    if (!c || !live) return this._wake();
    if (c.kind === 'idle') return this._stop();
    if (c.kind !== 'scene') return;                                              // 正在演反应或挪位置：演完自然接上
    if (to !== 'idle' && kitOf(to) === kitOf(c.name)) {                           // 同一件道具（本子上读 ↔ 写、笔记本电脑 ↔ 台式机）：不收起来，接着用
      if (SCENES[to].act === SCENES[c.name].act) c.name = to;
      return;
    }
    this._stop(urgent ? true : 1.4);                                              // 不急的换手按平常的速度收，不手忙脚乱
  }
  _sceneSay() {
    const o = this.sceneOpt;
    if (o && o.say) { if (this.mode !== 'off' && (!this.bubble || this.bubble.text !== o.say)) this.say(o.say, { sticky: true, onTap: o.onTap, go: o.go }); }
    else if (this.bubble && this.bubble.sticky) this.hush();
  }
  react(name, opt) {
    const R = REACT[name];
    if (!R || this.mode !== 'live') return false;
    if (R.low && this.scene !== 'idle') return false;
    if (this.reduced) { this.blinkNow = true; this._wake(); return true; }
    const c = this.cur;
    if (c && c.kind === 'react' && !R.cut) { if (this.queue.length < 2) this.queue.push({ name, run: R.run, opt }); this._touch(); return true; }
    this.queue.length = 0; this.queue.push({ name, run: R.run, opt });
    if (c && c.kind !== 'system') { if (c.kind === 'react') this._kill(); else this._stop(); }
    this._touch(); this._wake(); return true;
  }
  perform(id) {
    const a = ACTS[id]; if (!a || this.mode !== 'live') return false;
    const pet = this;
    this.queue.length = 0;
    this.queue.push({ name: id, run: function* (p, o) { pet._autoFlip(a); pet.actNow = id; if (pet.reduced) { pet._show(a.thumb[0], a.thumb[1]); yield 24; } else yield* a.run(p, o); pet.actNow = null; }, opt: {} });
    if (this.cur && this.cur.kind !== 'system') this._stop();
    this._touch(); this._wake(); return true;
  }
  heard(text) { for (const [re, r] of KEYWORDS) if (re.test(text)) return r; return null; }
  typing(on, at) { this.typingOn = !!on; this.typingAt = at || null; if (on) { this._touch(); this.wakeFlag = true; if (this.cur && this.cur.kind === 'idle' && this.actNow) this._stop(); } this._wake(); }
  lookAt(pt, ms = 1500) { this.look = pt ? { x: pt.x, y: pt.y, until: this.clock.now + ms } : null; this._wake(); }
  setQuiet(on) { this.quiet = !!on; if (on && this.cur && this.cur.kind === 'idle' && this.actNow) this._stop(); }
  setSound(on, sfx) { this.sound = !!on; if (sfx) this.sfxMap = sfx; }
  setCell(px) { this.cellCss = px; this._metrics(); this._readTerrain(); this._syncGround(); this.valTick = -99; this._kick(); }
  setReduced(on) { on = !!on; if (on === this.reduced) return; this.reduced = on; if (this.cur && this.cur.kind !== 'system') this._stop(); this._wake(); }
  // 节目单是宿主画的：开着的时候他抬头看、不自己找事做
  setMenuOpen(on) { this.menuOpen = !!on; if (on) { this.hush(); if (this.cur && this.cur.kind === 'idle' && this.actNow) this._stop(); } this._wake(); }
  idleMs() { return this.clock.now - this.activeAt; }
  idleSkip(kind) { this.idleWant = kind; this.wakeFlag = true; this.nudge = true; if (this.cur && this.cur.kind === 'idle' && this.actNow) this._stop(); else this._wake(); }
  _touch() { this.activeAt = this.clock.now; }
  _nextHobby() { if (!this.hobbies.length) this.hobbies = shuffle(HOBBY); return this.hobbies.pop(); }
  // 他的身子在视口里的位置（节目单从这儿长出来）
  bodyRect() { const L = this.layer.getBoundingClientRect(), u = this.u; return new DOMRect(L.left + this.pos.x - 12 * u, L.top + this.pos.y - 18 * u, 24 * u, 18 * u); }

  /* ---------- 出场、回屋 ---------- */
  // away = 上次让他回屋了：直接只露半个脑袋，不演出场。页面还没摆好（没有能站的地方）就过一会儿再试
  mount(o = {}) {
    if (this.mode !== 'off' || this.dead) return true;
    this._mountOpt = o; clearTimeout(this._mountT);
    if (this.clock.paused) return false;                          // 页面不在眼前：等回来再出场（见 pause）
    this._readTerrain();
    const t = this._spot(this._goals());
    if (!t) { this._mountT = setTimeout(() => this.mount(o), 400); return false; }
    this._place(t.P, t.x); this.root.style.visibility = '';
    if (o.away) { this.mode = 'hidden'; this.sunk = 19; this._show('Looking', 0, { dy: 13, cg: true }); }
    else if (this.reduced) { this.mode = 'live'; this.sunk = 0; this._show('Looking', 0); }             // 减少动态：直接站好，不演出场
    else { this.mode = 'live'; this.sunk = 18; this._show('Looking', 0, { dy: 18, cg: true }); this.sys.push({ name: 'enter', run: enterScript }); }
    this._sceneSay(); this._touch(); this._kick(); return true;
  }
  hide() {
    if (this.mode !== 'live') return;
    this.hush();
    this.sys.push({ name: 'hide', run: hideScript, done: () => { this.mode = 'hidden'; if (this.o.onAway) this.o.onAway(true); } });
    if (this.cur) this._stop(); this._wake();
  }
  show() {
    if (this.mode !== 'hidden') return;
    this.mode = 'live'; this.sys.push({ name: 'show', run: showScript });
    if (this.cur) this._stop(false); this._touch(); this._wake();
    if (this.o.onAway) this.o.onAway(false);
  }

  /* ---------- 画 ---------- */
  _show(clip, f, o) {
    const p = this.pose; p.clip = clip; p.f = f; p.flip = o && o.flip != null ? o.flip : this.flipAct;
    p.dy = (o && o.dy) || 0; p.cg = !!(o && o.cg); p.sq = (o && o.sq) || 0;
    if (o && o.air) p.dy += this.S.lift(clip, f);
    if ((p.dy > 0) !== (this._hitDy > 0) || (p.dy > 0 && p.dy !== this._hitDy)) { this._hitDy = p.dy; this._hitBox(); }
  }
  _render() {
    if (this.mode === 'off') return;
    const gone = this.mode === 'live' && !this.free && !this.plat;       // 哪儿都没站着（页面被收起来了）：先不露面
    if (gone !== this._gone) { this._gone = gone; this.root.style.visibility = gone ? 'hidden' : ''; if (this.bubble) this.bubble.el.style.visibility = gone ? 'hidden' : ''; }
    const p = this.pressPose || this.pose, sq = (p.sq || 0) + (this.boopN > 0 ? 1 : 0);                // 刚被点了一下：不管在演什么，先被按扁一格
    const key = p.clip + '|' + p.f + '|' + (p.flip ? 1 : 0) + '|' + p.dy + '|' + (p.cg ? 1 : 0) + '|' + sq + '|' + this.fx.ver;
    if (key !== this._drawn) {
      const ctx = this.ctx; ctx.clearRect(0, 0, this.cv.width, this.cv.height);
      if (p.cg) { ctx.save(); ctx.beginPath(); ctx.rect(0, 0, this.cv.width, this.oy); ctx.clip(); }
      this.S.draw(ctx, p.clip, p.f, this.ox, this.oy, this.s, { flip: p.flip, dy: p.dy, sq });
      if (p.cg) ctx.restore();
      this.fx.draw(ctx, this.ox, this.oy, this.s);
      this._drawn = key;
    }
    let x = this.pos.x, y = this.pos.y;
    if (this.smooth && this.mode === 'live') { const t = clamp(this.acc / TICK, 0, 1); x = this.prev.x + (x - this.prev.x) * t; y = this.prev.y + (y - this.prev.y) * t; }
    const L = this.LR || { left: 0, top: 0 }, e = this.S.ext, d = this.dpr;
    const tx = Math.round((L.left + x - e.l * this.u) * d) / d - L.left, ty = Math.round((L.top + y - e.u * this.u) * d) / d - L.top;   // 落在设备像素上
    if (tx !== this._tx || ty !== this._ty) { this._tx = tx; this._ty = ty; this.root.style.transform = `translate(${tx}px,${ty}px)`; this._follow(); }
    const c = this.cloud;
    if (c) {
      const A = this.cloudArt, cx = c.ride ? x : c.x, cy = c.ride ? y : c.y;
      const qx = Math.round((L.left + cx + A.x0 * this.u) * d) / d - L.left, qy = Math.round((L.top + cy - SEAT * this.u) * d) / d - L.top, a = clamp(c.a, 0, 1);
      const key = qx + '|' + qy + '|' + a.toFixed(2);
      if (key !== this._ck) { this._ck = key; Object.assign(this.ccv.style, { transform: `translate(${qx}px,${qy}px)`, opacity: String(a), visibility: '' }); }
    } else if (this._ck) { this._ck = null; this.ccv.style.visibility = 'hidden'; }
  }

  /* ---------- 台面 ---------- */
  _geo() { return { u: this.u, W: this.W, H: this.H }; }
  // 量页面上的块。每块各算各的；看不见的、正在退场的、在滚动容器里滚出去的都不算能站
  _readTerrain() {
    const L = this.layer.getBoundingClientRect(); this.LR = L; this.W = L.width; this.H = L.height;
    const blocks = [], byEl = new Map(), seen = new Set(), H = BODY.h * this.u, scope = this.scope;
    // 记一块：el = 量这块的元素，cfg = 带着配置的元素（芯片行的话是芯片行本身），plat = 上沿能不能站。
    // dying = 在正在退场的那一块里：别的都不算了，只有他脚下这块让他站到它真被拿掉为止（不提前踩空）
    const add = (el, cfg, cat, plat, dying) => {
      if (dying && el !== this.pel) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility(VIS)) return;
      if (plat && (r.width < 8 || r.top - L.top < H + 2 || r.top > L.bottom - 4)) plat = false;
      if (plat) { const box = this._clipOf(cfg); if (box) { const b = box.getBoundingClientRect(); if (r.top < b.top + H || r.top > b.bottom - 2) plat = false; } }
      const d = cfg.dataset, k = { el, cat, plat, left: r.left - L.left, right: r.right - L.left, top: r.top - L.top, bottom: r.bottom - L.top, pref: +(d.petPref || 1), inset: +(d.petInset ?? 8) };
      if (!dying) blocks.push(k);
      if (plat) byEl.set(el, k);
    };
    for (const zone of scope.querySelectorAll(':scope > [data-pet-zone]')) {
      if (!this._zones.has(zone)) { this._zones.add(zone); this._zmo.observe(zone, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] }); }
      for (const el of zone.querySelectorAll('[data-pet-ground], [data-pet-avoid], [data-pet-shelf]')) {
        const dead = el.closest('[inert]'), dying = !!dead && dead !== scope && scope.contains(dead);   // 正在退场（过渡期间带 inert）
        if (dying && !(this.pel && el.contains(this.pel))) continue;
        const d = el.dataset;
        if (d.petShelf != null) { seen.add(el); for (const kid of el.children) { const sf = this._surface(kid); add(sf || kid, el, d.petShelf, !!sf, dying); } continue; }
        if (d.petGround) seen.add(el);
        add(el, el, d.petGround || '', !!d.petGround, dying);
      }
    }
    this.blocks = blocks; this.plats = blocks.filter((k) => k.plat); this.byEl = byEl;
    if (this.pel && byEl.has(this.pel)) this.plat = byEl.get(this.pel);   // 脚下这块换成这一次量的（规划时要和别的块是同一批）
    // 台面自己长高、缩回去（输入框多打了几行、上方冒出一条提示）要当帧跟上，不等下一拍
    for (const el of seen) if (!this._gEls.has(el)) { this._gEls.add(el); this._gro.observe(el); }
    if (this._gEls.size !== seen.size) for (const el of this._gEls) if (!seen.has(el)) { this._gEls.delete(el); this._gro.unobserve(el); }
  }
  // 一排小东西里哪些是真正的块：自己有底色或描边；或者里面裹着一颗差不多一样大、有底色的（设备芯片外面包了一层）
  _surface(el) {
    const solid = (e) => { const cs = getComputedStyle(e); return !clear(cs.backgroundColor) || cs.backgroundImage !== 'none' || (!!cs.boxShadow && cs.boxShadow !== 'none') || (parseFloat(cs.borderTopWidth) > 0 && !clear(cs.borderTopColor)); };
    if (solid(el)) return el;
    const a = el.getBoundingClientRect();
    for (const k of el.children) {
      const b = k.getBoundingClientRect();
      if (b.left >= a.left - 1 && b.right <= a.right + 1 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1 && b.width * b.height >= 0.7 * a.width * a.height && solid(k)) return k;
    }
    return null;
  }
  _clipOf(el) {
    const m = this._clips || (this._clips = new WeakMap());
    if (m.has(el)) return m.get(el);
    let box = null;
    for (let a = el.parentElement; a && a !== this.scope; a = a.parentElement) { const o = getComputedStyle(a).overflowY; if (o === 'auto' || o === 'scroll') { box = a; break; } }
    if (box) box.addEventListener('scroll', this._onScroll, { passive: true, signal: this._off.signal });   // 重复登记同一个函数浏览器只留一份
    m.set(el, box); return box;
  }
  _spansOf(P) { return spansOf(P, this.blocks, this._geo()); }
  _span() { const P = this.plat; if (!P) return null; return this._spansOf(P).find(([s, e]) => this.pos.x >= s - 1 && this.pos.x <= e + 1) || null; }
  _fresh(P) { return (P && this.byEl.get(P.el)) || null; }       // 同一个元素此刻量出来的那块（规划完到走过去之间版面可能动了）
  // 该去哪几块：上次你把他放在哪类上就去那类；没有的话按优先级（输入框 > 芯片 > 用量卡）
  _goals() {
    const ok = this.plats.filter((P) => this._spansOf(P).length);
    const home = ok.filter((P) => P.cat === this.home);
    if (home.length) return new Set(home);
    const top = Math.max(-Infinity, ...ok.map((P) => P.pref));
    return new Set(ok.filter((P) => P.pref === top));
  }
  // 这几块里挑一个站的地方：正站着的那块优先（就近），否则挑最宽的那一段的正中
  _spot(goals) {
    let best = null;
    for (const P of goals) for (const [a, b] of this._spansOf(P)) {
      const mine = P === this.plat, x = mine ? clamp(this.pos.x, a, b) : (a + b) / 2, score = (mine ? 1e6 : 0) + (b - a);
      if (!best || score > best.score) best = { P, x, score };
    }
    return best;
  }
  _place(P, x) {
    if (!P) return;
    this.plat = P; this.pel = P.el; this.gx = x - P.left; this.pos.x = x; this.pos.y = P.top; this.prev.x = x; this.prev.y = P.top;
    this.free = false; this.lost = false; this.missAt = 0;
  }
  _moveBy(dx) { this.pos.x += dx; if (this.plat) this.gx = this.pos.x - this.plat.left; }
  // 跟着脚下那块走（滚动、版面变了）
  _syncGround() {
    if (this.free || this.mode === 'held' || this.mode === 'fall' || this.mode === 'off') return;
    const P = this.pel && this.byEl.get(this.pel);
    if (P) {
      this.plat = P; this.missAt = 0; this.lost = false; this.pos.y = P.top; this.pos.x = P.left + this.gx; this._lifted();
      if (this.mode === 'live' && !this.moveAt && this._inside(false).length) this.valTick = -99;   // 有块插在他身上：这一拍就去看，别等半秒一次的例行检查
      return;
    }
    // 脚下那块不见了。同一个位置上换了一块新的（换页时新旧两块交接）：直接站上去，什么都没发生
    const R = this.plats.find((B) => Math.abs(B.top - this.pos.y) <= 3 && this.pos.x >= B.left && this.pos.x <= B.right);
    if (R) { this._place(R, this.pos.x); return; }
    if (!this.missAt) this.missAt = performance.now();
    this.lost = performance.now() - this.missAt > GRACE;
  }
  // 一块从他脚下长出来（输入框上方冒出一条提示、一张审批卡）：底边就落在他站的那条线上、宽度罩着他——他被顶上去，站在它上面跟着长。
  // （芯片那种和台面之间隔着一道缝的不算：那是突然插在他身上，走「吓一跳蹦上去」）
  _lifted() {
    const x = this.pos.x, y = this.pos.y, u = this.u;
    for (const B of this.plats) {
      if (B === this.plat || x < B.left || x > B.right) continue;
      if (B.top < y - 0.5 && Math.abs(B.bottom - y) <= 2 * u) { this._place(B, x); return; }
    }
  }
  // 此刻插在他身上的信息块（不算脚下这块，也不算和脚下这块套在一起的）
  _inside(all) {
    const P = this.plat, nest = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
    return touching(box(this.pos.x, this.pos.y, this._geo()), (all ? this.blocks : this.plats).filter((B) => B !== P && !(P && (nest(B, P) || nest(P, B)))), null);
  }
  // 站的地方还行不行。行就不动（就算有更想去的块，只要站得好好的也不挪，免得来回折腾）；
  // 不行就规划一条路挪过去：块突然插在他身上的，等一下下就蹦；别的等版面停稳了再挪
  _validate() {
    if (this.free) return;
    if (this.mode === 'hidden') {                                   // 回屋的时候本来就只露半个头：直接换地方
      if (!this.plat || this.lost || !inSpans(this._spansOf(this.plat), this.pos.x)) { const s = this._spot(this._goals()); if (s) this._place(s.P, s.x); }
      return;
    }
    if (this.mode !== 'live') return;
    if (this.cur && this.cur.kind === 'system') return;
    if (this.sys.some((s) => s.name === 'relocate' || s.name === 'rescue')) return;
    if (!this.plat) {                                              // 哪儿都没站着（页面换过一轮）：从该待的地方冒出来
      const s = this._spot(this._goals());
      if (s) { this._place(s.P, s.x); this.sunk = 19; this._show('Looking', 0, { dy: 19, cg: true }); this.sys.push({ name: 'emerge', run: function* (p) { yield* p.rise(); } }); if (this.cur) this._kill(); this._wake(); }
      return;
    }
    let need = 'stay';
    if (this._inside(false).length) need = 'jolt';
    else if (!inSpans(this._spansOf(this.plat), this.pos.x)) need = 'move';
    else if (this.home && this.plat.cat !== this.home && this.plats.some((P) => P.cat === this.home && this._spansOf(P).length)) need = 'move';
    if (need === 'stay') { this.moveAt = 0; return; }
    const wait = need === 'jolt' ? JOLT : SETTLE, now = performance.now();
    if (!this.moveAt) { this.moveAt = now; this._after(wait + 20, () => { this.valTick = -99; this._wake(); }); return; }
    if (now - this.moveAt < wait) return;
    this.moveAt = 0;
    this.sys.push({ name: 'relocate', run: relocateScript });
    if (this.cur) this._stop();
  }
  // 脚下那块没了：照常往下掉，落到下面那块上。掉了一会儿下面还是空的（或者远得很），云会来接（见 _physics）。
  // 换页时新的输入框常常晚一两百毫秒才从下面升上来：他会往下一沉、落在它上面，被它托回原位
  _fallNow() {
    this.lost = false; this.missAt = 0; this._kill(); this.queue.length = 0; this.sys = this.sys.filter((s) => s.name !== 'relocate');
    this.plat = null; this.pel = null; this.free = true;
    this.mode = 'fall'; this.vel.x = 0; this.vel.y = 0; this.dropped = false; this.thrown = false; this.slip = performance.now(); this._kick();
  }
  _below(x, y) { let B0 = null; for (const B of this.plats) if (B.top >= y - 1 && x >= B.left - 2 && x <= B.right + 2 && (!B0 || B.top < B0.top)) B0 = B; return B0; }
  // 从现在的位置到该去的地方怎么走（terrain.js 的 plan）。有块插在他身上：就去那块上面（从里面蹦出来）
  _route() {
    const g = this._geo(), inside = new Set(this._inside(true));
    const pops = [...inside].filter((B) => B.plat && this._spansOf(B).length);
    const r = plan({ P: this.plat, x: this.pos.x, y: this.pos.y, inside }, pops.length ? new Set(pops) : this._goals(), this.blocks, g);
    if (r) r.jolt = pops.length > 0;
    return r;
  }
  // 驾云的航线（不含起点）。直着飞会从别的块前面穿过去：先横到目标块旁边那条空道，沿着空道升（降）上去，再平移过去落下
  _skyRoute(x0, y0, d) {
    const u = this.u, half = 13 * u, solid = this.plats;
    const clear = (a, b) => {
      for (let i = 0; i <= 14; i++) {
        const t = i / 14, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
        if (touching({ l: x - half, r: x + half, t: y - BODY.h * u, b: y + HOVER * u }, solid, null).length) return false;   // 他连同脚下那朵云
      }
      return true;
    };
    const ok = (pts) => { let a = { x: x0, y: y0 }; for (const b of pts) { if (!clear(a, b)) return false; a = b; } return true; };
    const end = { x: d.x, y: d.y };
    if (ok([end])) return [end];
    const sides = [-1, 1].sort((p, q) => Math.abs((p < 0 ? d.k.left : d.k.right) - x0) - Math.abs((q < 0 ? d.k.left : d.k.right) - x0));
    for (const side of sides) {
      const xw = side < 0 ? d.k.left - half - 4 * u : d.k.right + half + 4 * u;
      if (xw < half || xw > this.W - half) continue;
      const pts = [{ x: xw, y: y0 - 4 * u }, { x: xw, y: Math.min(y0, d.y) - 10 * u }, end];
      if (ok(pts)) return pts;
    }
    return [end];
  }
  _roomy() { const sp = this._span(); return !!sp && sp[1] - sp[0] >= 60; }
  _strollTarget() {
    const sp = this._span(); if (!sp || sp[1] - sp[0] < 24) return null;
    for (let i = 0; i < 6; i++) { const x = sp[0] + (0.15 + Math.random() * 0.7) * (sp[1] - sp[0]); if (Math.abs(x - this.pos.x) > Math.min(30, (sp[1] - sp[0]) / 3)) return clamp(Math.round(x / this.u) * this.u, sp[0], sp[1]); }
    return null;
  }
  // 道具大多画在右手边：右边地方不够就镜像，把道具放到左边去
  _autoFlip(act) {
    this.flipAct = false;
    if (!act || !act.side) return;
    const need = act.side * this.u, right = this.W - this.pos.x - 12 * this.u, left = this.pos.x - 12 * this.u;
    let roomR = right, roomL = left;
    for (const a of this.blocks) {                                   // 道具也尽量别盖住别的块
      if (a === this.plat || a.bottom <= this.pos.y - 16 * this.u || a.top >= this.pos.y) continue;
      if (a.left >= this.pos.x) roomR = Math.min(roomR, a.left - this.pos.x - 12 * this.u); else if (a.right <= this.pos.x) roomL = Math.min(roomL, this.pos.x - a.right - 12 * this.u);
    }
    if (roomR < need && roomL > roomR) this.flipAct = true;
  }

  /* ---------- 眼神 ---------- */
  _gazeFrame() {
    let g = null; const now = this.clock.now;
    if (this.menuOpen) g = { x: this.pos.x, y: this.pos.y - 200 };
    else if (this.look && this.look.until > now) g = this.look;
    else if (this.typingOn && this.typingAt) g = this.typingAt;
    else if (this.ptr && performance.now() - this.ptrAt < 3500) g = this.ptr;
    if (!g) return 0;
    const dx = g.x - this.pos.x, dy = g.y - (this.pos.y - 13 * this.u), d = Math.hypot(dx, dy);
    if (d < 9 * this.u) return 0;
    const gx = Math.abs(dx) < d * 0.38 ? 0 : Math.sign(dx), gy = dy < -d * 0.38 ? -1 : dy > d * 0.8 ? 2 : dy > d * 0.3 ? 1 : 0, G = this.S.gaze;
    return G[gx + ',' + gy] ?? G[gx + ',' + (gy === 1 ? 2 : gy)] ?? G[gx + ',0'] ?? 0;
  }

  /* ---------- 脚本工具 ---------- */
  _makeP() {
    const pet = this, S = this.S;
    const P = {
      pet, S,
      get stop() { return !pet.cur || pet.cur.stop; },
      get now() { return pet.clock.now; },
      set rate(v) { pet.rate = Math.max(pet.rate, v); },
      sfx: (n) => pet.sfx(n),
      fx: pet.fx,
      // 顺着（或倒着）演 a..b。exit：被叫停时跳到哪一帧接着演到头（true = 最后五帧）；bail：被叫停时立刻交还（返回 'bail'）
      *seq(clip, a, b, o = {}) {
        const st = a <= b ? 1 : -1; let f = a, jumped = false;
        for (;;) {
          pet._show(clip, f, o); if (o.sfx && o.sfx[f]) pet.sfx(o.sfx[f]);
          yield;
          if (f === b) return 'end';
          if (P.stop) {
            if (o.bail && Math.abs(b - f) > 2) return 'bail';
            if (o.exit != null && !jumped) { const e = o.exit === true ? b - st * Math.min(4, Math.abs(b - f) - 1) : o.exit; jumped = true; if ((e - f) * st > 1) { f = e; continue; } }
          }
          f += st;
        }
      },
      // 循环 a..b。n = 几遍；ms = 多久；until = 条件。被叫停时在 exits 列出的帧上收住（'any' = 任何一帧，缺省 = 段尾）
      *loop(clip, a, b, o = {}) {
        const t0 = pet.clock.now; let n = 0;
        for (;;) {
          for (let f = a; f <= b; f++) {
            pet._show(clip, f, o); if (o.sfx && o.sfx[f]) pet.sfx(o.sfx[f]);
            yield;
            const out = P.stop || (o.until && o.until()) || (o.ms != null && pet.clock.now - t0 >= o.ms);
            if (out && (o.exits === 'any' || (o.exits ? o.exits.includes(f) : f === b))) return f;
          }
          if (o.n != null && ++n >= o.n) return b;
        }
      },
      *hold(clip, f, ticks, o = {}) { pet._show(clip, f, o); for (let i = 0; i < ticks; i++) { yield; if (P.stop && !o.firm) return; } },
      // 站着。眼睛跟着鼠标 / 你打字的地方；隔几秒眨一下，偶尔连眨两下
      // 鼠标移到他身上：踮起脚（先多窜一格再落稳）；移开时落回来压一下
      *stand(ticks) {
        let blink = irnd(26, 66), i = 0, up = false;
        while (i < ticks && !P.stop && !pet.nudge) {
          const tip = pet.over && !pet.reduced;
          if (tip !== up) { up = tip; pet._show('Looking', pet._gazeFrame(), { sq: tip ? -2 : 1 }); yield; i++; continue; }
          if (pet.blinkNow || blink <= 0) { pet.blinkNow = false; pet._show('Disappointed', 6, tip ? { sq: -1 } : undefined); yield; yield; i += 2; blink = Math.random() < 0.16 ? 3 : irnd(30, 72); continue; }
          pet._show('Looking', pet.reduced ? 0 : pet._gazeFrame(), tip ? { sq: -1 } : undefined);
          const k = Math.max(1, Math.min(blink, ticks - i, 14)); blink -= k; i += k;
          yield k;
        }
      },
      // 走到 x：每拍一格。先侧身，到了再转回来
      *walk(toX, o = {}) {
        const u = pet.u, dir = toX > pet.pos.x ? 1 : -1;
        if (Math.abs(toX - pet.pos.x) < u * 2) return;
        pet._show('Walking', 4, { flip: dir < 0 }); yield;
        let f = 5;
        while ((toX - pet.pos.x) * dir > u * 0.5 && (o.firm || !P.stop)) { pet._moveBy(dir * u); pet._show('Walking', f, { flip: dir < 0 }); f = f === 9 ? 5 : f + 1; yield; }
        pet._show('Walking', 4, { flip: dir < 0 }); yield;
      },
      // 跳到 (x, y)：蹲 → 蹬 → 空中走抛物线（比两头高的那头再高 lift 像素）→ 落地压扁、扬灰、弹一下。
      // B = 落在哪块上；不给就是落在半空里（跳上云）
      *hopTo(x, y, B, lift) {
        const u = pet.u, x0 = pet.pos.x, y0 = pet.pos.y, dx = x - x0, dy = y - y0;
        lift = lift ?? (6 * u + 0.12 * Math.abs(dx));
        const path = jumpPath(x0, y0, x, y, Math.min(y0, y) - lift), up = dy < -2 * u;
        const n = clamp(Math.round(5 + (Math.abs(dx) + Math.abs(dy) + lift) / (9 * u)), 6, 15);
        pet._show('Jumping', 4, { sq: 1 }); yield; pet._show('Jumping', 4); yield;
        pet._show('Jumping', 5, { air: true }); pet.sfx('jump'); pet.free = true; pet.smooth = true; yield;
        for (let i = 1; i <= n; i++) {
          const t = i / n, q = path(t), vy = path(Math.min(1, t + 0.06)).y - q.y;
          pet.pos.x = q.x; pet.pos.y = q.y;
          if (vy < -0.5) pet._show('Jumping', i % 2 ? 6 : 7, { air: true });                 // 往上窜：手举着、腿收着
          else if (vy < 0.5) pet._show(up ? 'JumpingHappy' : 'Jumping', 8, { air: true });    // 最高点（往高处跳的话眯眼笑）
          else pet._show('Jumping', 12, { air: true });                                      // 往下落：张开准备着地
          yield;
        }
        pet.smooth = false;
        if (B) {
          const now = pet._fresh(B);
          if (now) pet._place(now, x + (now.left - B.left)); else { pet.free = false; pet.lost = true; }   // 跳的途中那块没了：落下去再说
          pet.fx.dust();
        }
        pet.sfx('land');
        pet._show('Jumping', 13); yield 2; pet._show('Looking', 0, { sq: -1 }); yield; pet._show('Jumping', 15); yield;
      },
      // 同一块上去 x：近的走，远一点跑，再远踩滑板
      *go(x) {
        const d = Math.abs(x - pet.pos.x), u = pet.u;
        if (d <= WALK.run * u) yield* P.walk(x, { firm: true });
        else if (d <= WALK.ride * u) yield* P.runTo(x);
        else yield* P.rideTo(x);
      },
      *runTo(x) {
        const u = pet.u, dir = x > pet.pos.x ? 1 : -1; let f = 4;
        while ((x - pet.pos.x) * dir > u * 0.5) { pet._moveBy(dir * Math.min(2 * u, Math.abs(x - pet.pos.x))); pet._show('Running', f, { flip: dir < 0 }); f = f === 19 ? 4 : f + 1; yield; }
        pet._show('Disappointed', 6); yield;                                                     // 刹住，眨一下眼
      },
      // 踩着滑板（或滑板车）溜过去：起步加速、匀速、到跟前减速停稳
      *rideTo(x) {
        const [, clip, spec] = Math.random() < 0.5 ? RIDES.skate : RIDES.scooter, c = S.clip(clip), u = pet.u, end = c.n - c.tail - 1;
        const dir = x > pet.pos.x ? 1 : -1, dist = Math.abs(x - pet.pos.x), flip = dir < 0;
        const v = clamp(dist / 30, spec.speed * u, 8 * u), outN = end - spec.out + 1, brake = v * outN * 0.5;
        let gone = 0, i = 0;
        const adv = (dd) => { dd = Math.max(0, Math.min(dd, dist - gone)); gone += dd; pet._moveBy(dir * dd); };
        pet.smooth = true;
        for (let f = c.lead; f < spec.cruise[0]; f++) { if (f >= spec.go) adv(v * clamp((f - spec.go + 1) / (spec.cruise[0] - spec.go), 0, 1)); pet._show(clip, f, { flip }); yield; }
        while (gone < dist - brake - 0.5) { adv(Math.min(v, dist - brake - gone)); pet._show(clip, spec.cruise[i++ % spec.cruise.length], { flip }); yield; }
        for (let f = spec.out; f <= end; f++) { adv(v * (1 - (f - spec.out + 0.5) / outN)); pet._show(clip, f, { flip }); yield; }
        adv(dist - gone); pet.smooth = false;
      },
      // 扒住边沿爬上去：先抬头看准那条边，蹲下一蹬，双手扒住上沿，使把劲，胳膊肘撑上台面，翻上去，再走到站的地方。
      // 台阶比他吊着的身长还高就真的离地吊着晃两下；不够高（吊着脚会插进地板里）就踮着脚伸手扒上去
      *climb(B, st) {
        const u = pet.u, side = st.side, G = S.gaze, k = () => pet._fresh(B) || B, edge = () => (side < 0 ? k().left : k().right), top = () => k().top;
        const floor = pet.pos.y, x0 = pet.pos.x;
        pet._show('Looking', G['0,-1'] ?? 0); yield 3;
        pet._show('Looking', G[-side + ',-1'] ?? 0); yield 3;                                    // 看一眼要扒的那条边
        const e5 = S.extent('Jumping', 5), lf = S.lift('Jumping', 5);                            // 这一帧最上面两行是举过头的手
        const hang = () => ({ x: edge() + side * BODY.slim * u, y: Math.min(top() - u - (e5.t + lf) * u, floor) });
        const dangle = hang().y < floor - 2 * u, n = dangle ? 4 : 2;
        pet._show('Jumping', 4, { sq: 1 }); yield 2;
        pet.free = true; pet.smooth = true; if (dangle) pet.sfx('jump');
        for (let i = 1; i <= n; i++) { const t = 1 - (1 - i / n) ** 2, h = hang(); pet.pos.x = x0 + (h.x - x0) * t; pet.pos.y = floor + (h.y - floor) * t; pet._show('Jumping', 5, { air: true }); yield; }
        P.fx.sweat(side);
        for (let i = 0; i < (dangle ? 6 : 4); i++) {                                              // 吊着晃两下 / 踮着脚够两下，使把劲
          const h = hang(); pet.pos.x = h.x; pet.pos.y = dangle ? h.y + (i % 2 ? u : 0) : h.y - (i % 2 ? u : 0);
          pet._show('Jumping', 5, { air: true }); yield;
        }
        pet.pos.x = edge() + side * 5 * u; pet.pos.y = Math.min(top() + 11 * u, floor); pet._show('Jumping', 13); yield 2;   // 胳膊肘撑上台面
        pet.pos.x = edge() - side * 2 * u; pet.pos.y = Math.min(top() + 3 * u, floor); pet._show('Jumping', 14); yield;      // 身子翻上去
        pet.smooth = false;
        const now = pet._fresh(B);
        if (!now) { pet.free = false; pet.lost = true; return; }
        pet._place(now, (side < 0 ? now.left : now.right) - side * (BODY.feet + 1) * u);
        pet.sfx('land'); pet.fx.dust(); pet._show('Jumping', 15); yield; pet._show('Looking', 0, { sq: -1 }); yield;
        yield* P.walk(st.x + (now.left - B.left), { firm: true });
      },
      // 叫云：抬头看，云从前方高处飘下来，停在他前面、云底贴着台面（不从他身前穿过）；他跳上去
      *cloudIn(dir) {
        const u = pet.u, tx = clamp(pet.pos.x + dir * 27 * u, 14 * u, pet.W - 14 * u), ty = pet.pos.y - HOVER * u, x0 = tx + dir * 30 * u, y0 = ty - 26 * u;
        const c = pet.cloud = { x: x0, y: y0, a: 0, ride: false, dir };
        pet.lookAt({ x: x0, y: y0 }, 900);
        for (let i = 1; i <= 10; i++) { const t = 1 - (1 - i / 10) ** 3; c.x = x0 + (tx - x0) * t; c.y = y0 + (ty - y0) * t; c.a = Math.min(1, i / 4); if (i === 6) pet.lookAt({ x: tx, y: ty }, 900); pet._show('Looking', pet._gazeFrame()); yield; }
        yield* P.hopTo(tx, ty, null, 4 * u);
        c.ride = true;
      },
      // 驾着云飞到 B 上的 x 的上空（云底贴着台面），一路微微起伏。直着飞会从别的块前面穿过去，就绕到 B 旁边那条空道里升降（_skyRoute）
      *cloudFly(B, x) {
        const u = pet.u, x0 = pet.pos.x, y0 = pet.pos.y;
        const dest = () => { const k = pet._fresh(B) || B; return { x: x + (k.left - B.left), y: k.top - HOVER * u, k }; };
        const pts = [{ x: x0, y: y0 }, ...pet._skyRoute(x0, y0, dest())], direct = pts.length === 2;
        const len = () => { let s = 0; for (let j = 1; j < pts.length; j++) s += Math.hypot(pts[j].x - pts[j - 1].x, pts[j].y - pts[j - 1].y); return s; };
        const L0 = len(), n = clamp(Math.round(L0 / (14 * u)), 10, 44), arc = direct ? Math.min(28 * u, L0 * 0.2) : 0;
        const dir = Math.sign(pts[pts.length - 1].x - x0) || 1;
        pet.free = true; pet.smooth = true;
        for (let i = 1; i <= n; i++) {
          const t = i / n, e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2, d = dest();
          pts[pts.length - 1] = { x: d.x, y: d.y };                                                // 目标块动了：终点跟着它
          let s = e * len(), j = 1;
          for (; j < pts.length - 1; j++) { const sl = Math.hypot(pts[j].x - pts[j - 1].x, pts[j].y - pts[j - 1].y); if (s <= sl) break; s -= sl; }
          const a = pts[j - 1], b = pts[j], sl = Math.hypot(b.x - a.x, b.y - a.y) || 1, k = Math.min(1, s / sl);
          pet.pos.x = a.x + (b.x - a.x) * k; pet.pos.y = a.y + (b.y - a.y) * k - arc * Math.sin(Math.PI * t) + Math.sin(i * 0.9) * u * 0.6;
          if (i % 9 === 4) P.fx.notes(1);
          const gy = b.y < a.y - 4 * u ? -1 : b.y > a.y + 4 * u ? 1 : 0, gx = Math.sign(b.x - a.x);
          if (i % 10 < 6) pet._show('Looking', S.gaze[gx + ',' + gy] ?? S.gaze[gx + ',0'] ?? 0); else pet._show('Excited', 5);   // 看着往哪飞；隔一会儿眯眼乐一下
          yield;
        }
        if (pet.cloud) pet.cloud.dir = dir;
        pet.smooth = false;
      },
      // 从云上跳下来站到 B 上；云自己飘走
      *cloudOff(B, x) {
        const now = pet._fresh(B);
        pet._dropCloud();
        if (!now) { pet.free = false; pet.lost = true; return; }
        yield* P.hopTo(x + (now.left - B.left), now.top, now, 3 * pet.u);
      },
      *cloudTo(B, x) { const dir = Math.sign(x - pet.pos.x) || 1; yield* P.cloudIn(dir); yield* P.cloudFly(B, x); yield* P.cloudOff(B, x); },
      // 钻进脚下的台面：先蹲，再越沉越快
      *dive(o = {}) {
        if (!o.clip) { pet._show('Jumping', 4); yield; }
        for (const d of [2, 7, 13, 19]) { pet._show(o.clip || 'Looking', o.f || 0, { dy: d, cg: true }); yield; }
        pet.sunk = 19;
      },
      // 冒出来：冲过头两格，再落稳
      *rise(o = {}) {
        for (const d of [11, 4, -2, 0]) { pet._show(o.clip || 'Looking', o.f || 0, { dy: d, cg: true }); yield; }
        pet.sunk = 0; pet._show(o.clip || 'Looking', o.f || 0);
      },
      // 骑车：起步加速 → 匀速 → 减速停下。脚下这段够长就从这头骑到那头；这块从屏幕这头铺到那头（手机上的输入框）就骑出右边、
      // 从左边回来，停回出发的地方；都不行就原地蹬两下——别骑出台面悬在半空
      *ride(clip, spec) {
        const c = S.clip(clip), u = pet.u, x0 = pet.pos.x, end = c.n - c.tail - 1, sp = pet._span(), Pl = pet.plat;
        const roomy = !!sp && sp[1] - sp[0] >= 220, edgeToEdge = !!Pl && Pl.left <= 14 * u && Pl.right >= pet.W - 14 * u;
        if (!roomy && !edgeToEdge) {
          for (let f = c.lead; f < spec.cruise[0]; f++) { pet._show(clip, f); yield; }
          for (let i = 0; i < 14; i++) { pet._show(clip, spec.cruise[i % spec.cruise.length]); yield; }
          for (let f = spec.out; f <= end; f++) { pet._show(clip, f); yield; }
          return;
        }
        const wrap = edgeToEdge && (pet.W <= 560 || !roomy);
        let dir = 1; if (!wrap) dir = sp[1] - x0 > x0 - sp[0] ? 1 : -1;
        const dist = wrap ? pet.W + 60 * u : Math.abs((dir > 0 ? sp[1] : sp[0]) - x0);
        let v = spec.speed * u; const lap = dist / v / 12; if (lap > 7) v *= lap / 7;                  // 路太长就骑快点，别超过七秒
        const outN = end - spec.out + 1, brake = v * outN * 0.5;
        const flip = dir < 0; pet.free = true; pet.smooth = true;
        let f = c.lead, gone = 0, i = 0, wrapped = false;
        const advance = (d) => {
          pet.pos.x += d * dir; gone += d;
          if (wrap && !wrapped && pet.pos.x > pet.W + 30 * u) { pet.pos.x -= pet.W + 60 * u; pet.prev.x = pet.pos.x; wrapped = true; }
        };
        for (; f < spec.cruise[0]; f++) { if (f >= spec.go) advance(v * clamp((f - spec.go + 1) / (spec.cruise[0] - spec.go), 0, 1)); pet._show(clip, f, { flip }); yield; }
        while (gone < dist - brake - 0.5) { if (P.stop) v = Math.min(v * 1.25, spec.speed * u * 4); advance(Math.min(v, dist - brake - gone)); pet._show(clip, spec.cruise[i++ % spec.cruise.length], { flip }); yield; }
        for (f = spec.out; f <= end; f++) { const k = 1 - (f - spec.out + 0.5) / outN; advance(Math.max(0, Math.min(dist - gone, v * k))); pet._show(clip, f, { flip }); yield; }
        pet.smooth = false; pet.free = false;
        const now = pet._fresh(Pl); if (now) { const nx = nearestIn(pet._spansOf(now), wrap ? x0 : pet.pos.x); pet._place(now, nx ?? clamp(pet.pos.x, now.left, now.right)); } else pet.lost = true;
      },
    };
    return P;
  }

  /* ---------- 拎起来、扔、落地 ---------- */
  _grab(e) {
    if (this.mode !== 'live') return;
    this.hush(); this._kill(); this.queue.length = 0; this.sys.length = 0;
    this.mode = 'held'; this.free = true; this.sunk = 0; this.slip = 0; this.layer.classList.add('cp-held');
    const p = this._pt(e);
    this.grab = { dx: this.pos.x - p.x, dy: this.pos.y - p.y, lift: 0, liftTo: e.pointerType === 'mouse' ? 0 : -34, hist: [{ x: p.x, y: p.y, t: performance.now() }], lx: p.x, ly: p.y, sx: p.x, dir: 0, rev: [], moveAt: performance.now() };   // 手指会把他挡住：拎高一点
    this.vel.x = 0; this.vel.y = 0; this.sfx('pickup'); this._touch(); this._heldPose(); this._kick();
  }
  _dragTo(e) {
    const p = this._pt(e), g = this.grab; if (!g) return;
    g.lift += (g.liftTo - g.lift) * 0.35;
    this.pos.x = clamp(p.x + g.dx, 12 * this.u, this.W - 12 * this.u); this.pos.y = clamp(p.y + g.dy + g.lift, 18 * this.u, this.H + 30);
    const now = performance.now(); g.hist.push({ x: p.x, y: p.y, t: now }); while (g.hist.length > 2 && now - g.hist[0].t > 90) g.hist.shift();
    const h0 = g.hist[0], dt = Math.max(16, now - h0.t) / 1000;
    this.vel.x = (p.x - h0.x) / dt; this.vel.y = (p.y - h0.y) / dt;
    // 拎着左右猛晃（一秒里来回四趟）：晃晕了
    const dir = Math.sign(p.x - g.lx);
    if (dir && dir !== g.dir) { if (g.dir && Math.abs(g.lx - g.sx) >= 24) g.rev.push(now); g.dir = dir; g.sx = g.lx; }
    if (Math.abs(p.x - g.lx) + Math.abs(p.y - g.ly) > 2) g.moveAt = now;
    g.lx = p.x; g.ly = p.y; g.rev = g.rev.filter((t) => now - t < 1100);
    if (g.rev.length >= 4) this.shakenAt = now;
    this._render();
  }
  _heldPose() {
    const v = this.vel.x, a = Math.abs(v), now = performance.now();
    if (now - this.shakenAt < 1400) { this._show('Dizzy', 6 + (this.tickN % 15), { air: true, flip: false }); this.fx.stars(18); }   // 被晃晕了：眼睛打转，头顶冒星星
    else if (a > 520) this._show('Swaying', v > 0 ? 10 : 19, { air: true, flip: false });          // 拎着跑：身子往后甩
    else if (a > 160) this._show('Swaying', v > 0 ? 8 : 17, { air: true, flip: false });
    else if (this.grab && now - this.grab.moveAt > 1600) this._show('Waving', this.tickN % 6 < 3 ? 7 : 8, { air: true, flip: false });   // 拎着不动：他冲你挥手
    else this._show('Jumping', Math.floor(this.tickN / 5) % 2 ? 7 : 6, { air: true, flip: false });   // 悬着：手举着、腿垂着，微微晃
    if (this.grab && performance.now() - this.grab.hist[this.grab.hist.length - 1].t > 120) { this.vel.x *= 0.5; this.vel.y *= 0.5; }
  }
  _release() {
    if (this.mode !== 'held') return;
    this.mode = 'fall'; this.thrown = Math.hypot(this.vel.x, this.vel.y) > 900; this.woozy = performance.now() - this.shakenAt < 2500;
    this.vel.x = clamp(this.vel.x, -1600, 1600); this.vel.y = clamp(this.vel.y, -1600, 1200); this.grab = null; this.dropped = true; this._kick();
  }
  _physics(ms) {
    const dt = ms / 1000, v = this.vel, hw = 12 * this.u, y0 = this.pos.y;
    v.y += 2800 * dt; v.x *= Math.pow(0.25, dt);
    let nx = this.pos.x + v.x * dt; const ny = y0 + v.y * dt;
    if (nx < hw || nx > this.W - hw) {                            // 撞到边上：弹回来，撞得重就迸出星星
      const side = nx < hw ? -1 : 1;
      if (Math.abs(v.x) > 500) { this.fx.spark(side); this.sfx('hit'); }
      nx = side < 0 ? hw : this.W - hw; v.x = -side * Math.abs(v.x) * 0.45;
    }
    if (v.y > 0) {
      let hit = null;
      for (const g of this.plats) if (y0 <= g.top + 0.5 && ny >= g.top && nx >= g.left - 2 && nx <= g.right + 2 && (!hit || g.top < hit.top)) hit = g;
      if (hit) return this._land(hit, nx, v.y);
    }
    this.pos.x = nx; this.pos.y = ny;
    if (this.slip && performance.now() - this.slip > 350) {      // 脚下一空掉了一会儿，下面还是空的（或者远得很）：云来接
      const B = this._below(nx, ny);
      if (!B || B.top - ny > 60 * this.u) { this.slip = 0; this.mode = 'live'; this.free = true; this.sys.unshift({ name: 'rescue', run: rescueScript, opt: { vy: v.y / 12 } }); this._wake(); return; }
    }
    if (ny > this.H + 40 * this.u) {                              // 掉出去了：从该待的地方冒出来
      const t = this._spot(this._goals()); this.mode = 'live'; this.free = false; this.dropped = false; this.layer.classList.remove('cp-held');
      if (t) { this._place(t.P, t.x); this.sunk = 19; this._show('Looking', 0, { dy: 19, cg: true }); this.sys.push({ name: 'emerge', run: function* (p) { yield* p.rise(); } }); }
      else { this.plat = null; this.pel = null; }
    }
  }
  _land(g, x, speed) {
    this.mode = 'live'; this.slip = 0; this._place(g, x);
    this.layer.classList.remove('cp-held');
    if (this.dropped) { this.dropped = false; if (this.home !== g.cat) { this.home = g.cat; if (this.o.onHome) this.o.onHome(g.cat); } }   // 你把他放到哪类块上，他就住哪类
    const hard = speed > 1500 || this.thrown || this.woozy, pet = this; this.thrown = false; this.woozy = false; this.sfx('land'); this.fx.dust();
    this.sys.push({ name: 'land', run: function* (p) {
      pet._show('Jumping', 13); yield; yield; pet._show('Jumping', 14); yield; pet._show('Jumping', 15); yield;
      if (hard) { p.sfx('hit'); p.fx.stars(18); yield* p.loop('Dizzy', 6, 17, { n: 1 }); yield* p.seq('Dizzy', 30, 36); }      // 摔重了、或者刚被晃晕：晕一下
    } });
    this.valTick = this.tickN;                                    // 落地先站稳，过半秒再看这儿挡不挡东西
    this._touch(); this._kick();
  }

  /* ---------- 指针：点、连点、双击、长按、拖、摸 ---------- */
  _pt(e) { const L = this.layer.getBoundingClientRect(); return { x: e.clientX - L.left, y: e.clientY - L.top }; }
  _listen() {
    const hit = this.hit, signal = this._off.signal;
    hit.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
      this.touchy = e.pointerType !== 'mouse';
      try { hit.setPointerCapture(e.pointerId); } catch {}
      this.ptrDown = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, sx: e.clientX, dir: 0, rev: 0, mode: 'press', t0: performance.now() };
      clearTimeout(this.lpT); this.lpT = setTimeout(() => this._longPress(), 450);
      clearTimeout(this.sqT); this.sqT = setTimeout(() => { if (this.ptrDown && this.ptrDown.mode === 'press' && this.mode === 'live' && !this.menuOpen) { this.pressPose = { clip: 'Jumping', f: 4, flip: false, dy: 0, cg: false }; this._kick(); } }, 110);   // 按住：先蹲下蓄力
      clearTimeout(this.sq2T); this.sq2T = setTimeout(() => { if (this.pressPose) { this.pressPose = { ...this.pressPose, sq: 1 }; this._kick(); } }, 280);                  // 再按着：蹲得更深
      this._kick();
    });
    hit.addEventListener('mousedown', (e) => e.preventDefault());         // 点他不抢焦点：正在打字时碰他一下，输入框的光标和手机上的软键盘都还在
    hit.addEventListener('pointermove', (e) => {
      const d = this.ptrDown;
      if (!d) return;
      if (d.id !== e.pointerId) return;
      const dx = e.clientX - d.x0, dy = e.clientY - d.y0, dist = Math.hypot(dx, dy);
      if (d.mode === 'press') {
        const dir = Math.sign(e.clientX - d.x);
        if (dir && dir !== d.dir) { if (d.dir && Math.abs(d.x - d.sx) >= 5) d.rev++; d.dir = dir; d.sx = d.x; }
        if (dist > (this.touchy ? 10 : 5)) clearTimeout(this.lpT);
        if (d.rev >= 2 && dist < 30) { d.mode = 'rub'; this._unpress(); this._rub(true); }                       // 在原地来回蹭 = 摸
        else if (dy < -14 || dist > 30) { d.mode = 'drag'; this._unpress(); this._grab(e); }                     // 往上提或者拖远了 = 拎起来
      } else if (d.mode === 'drag') this._dragTo(e);
      else if (d.mode === 'rub' && dist > 48) { this._rub(false); d.mode = 'drag'; this._grab(e); }
      d.x = e.clientX;
    });
    const up = (e) => {
      const d = this.ptrDown; if (!d || d.id !== e.pointerId) return;
      this.ptrDown = null; clearTimeout(this.lpT); this._unpress();
      if (d.mode === 'drag') this._release();
      else if (d.mode === 'rub') this._rub(false);
      else if (d.mode === 'press' && e.type === 'pointerup') {
        const held = performance.now() - d.t0, r = hit.getBoundingClientRect();
        if (held >= 200 && this.mode === 'live' && this.scene === 'idle' && !this.napping && !this.menuOpen && !this.reduced) this.react('leap', { power: (held - 200) / 250 });   // 按住蓄了力：松手就跳，按得越久跳得越高
        else this._tap(e.clientY - r.top < r.height * 0.42 ? 'head' : 'body');
      }
    };
    hit.addEventListener('pointerup', up); hit.addEventListener('pointercancel', up);
    hit.addEventListener('contextmenu', (e) => { e.preventDefault(); if (this.ptrDown && this.ptrDown.mode !== 'press') return; if (this.ptrDown) this.ptrDown.mode = 'menu'; clearTimeout(this.lpT); this._unpress(); this._openMenu(); });
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this._tap('body'); }
      else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); this._openMenu(); }
    });
    // 鼠标在附近：眼睛跟着
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || this.mode === 'off' || this.clock.paused) return;
      const L = this.LR || { left: 0, top: 0 }, p = { x: e.clientX - L.left, y: e.clientY - L.top }; this.ptr = p; this.ptrAt = performance.now();
      const d = Math.hypot(p.x - this.pos.x, p.y - (this.pos.y - 8 * this.u));
      if (this.napping) { if (d < 90) { this.wakeFlag = true; this._touch(); } return; }                // 凑到跟前才吵醒
      if (this.mode === 'live' && e.buttons === 0) for (const ev of this.hv.move(p, { x: this.pos.x, y: this.pos.y, u: this.u }, performance.now())) this._onHover(ev);
      if (d < 420 && this.cur && this.wait > 0) { const f = this._gazeFrame(); if (f !== this._gz) { this._gz = f; this._wake(); } }
    }, { passive: true, signal });
    document.documentElement.addEventListener('pointerleave', () => { this.hv.reset(); if (this.over) { this.over = false; this._wake(); } }, { passive: true, signal });
    // 页面上任何地方按下：打盹的话该醒了
    document.addEventListener('pointerdown', (e) => {
      if (this.clock.paused || this.mode !== 'live') return;
      if (this.napping) { this.wakeFlag = true; this._touch(); this._wake(); return; }
      if (e.target === this.hit) return;
      const p = this._pt(e);                                       // 在他附近点了别的东西：他瞥一眼
      if (Math.hypot(p.x - this.pos.x, p.y - (this.pos.y - 8 * this.u)) < 160) this.lookAt(p, 900);
    }, { capture: true, passive: true, signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; clearTimeout(this.sleepT); this.sleepT = 0; this.hiddenAt = performance.now(); }
      else { this.clock.last = performance.now(); const away = performance.now() - (this.hiddenAt || performance.now()); if (away > 60000 && this.scene === 'idle' && !this.clock.paused) this.react('welcome'); this._kick(); }
    }, { signal });
    const relayout = () => { if (this.mode === 'off') return; this._readTerrain(); this._syncGround(); this.valTick = -99; this._render(); this._kick(); };
    this._ro = new ResizeObserver(() => { if ((window.devicePixelRatio || 1) !== this.dpr) this._metrics(); this._drawn = null; this._tx = null; relayout(); });
    this._ro.observe(this.layer);
    this._gEls = new Set(); this._gro = new ResizeObserver(relayout);
    // 台面区域里有东西换了样子（芯片行淡进淡出、横条在长）：接下来逐帧量，别等例行的那一下。他自己那一层的变化不算
    this._zones = new WeakSet(); this._zmo = new MutationObserver((rs) => { if (this.mode !== 'off' && !this.clock.paused && rs.some((r) => !this.layer.contains(r.target))) this.track(450); });
    this._onScroll = () => { if (this.mode === 'off' || this.clock.paused) return; this._readTerrain(); this._syncGround(); this._render(); };
  }
  layoutChanged() { if (this.mode === 'off') { if (this._mountOpt) this.mount(this._mountOpt); return; } this._readTerrain(); this._syncGround(); this.valTick = -99; this._render(); this._kick(); }      // 宿主的版面动了：下一拍就重新看站位
  _unpress() { clearTimeout(this.sqT); clearTimeout(this.sq2T); if (this.pressPose) { this.pressPose = null; this._drawn = null; this._kick(); } }
  // 点他。zone = 点在头上还是身上。每一下都先被按扁一格；接着按点在哪、连着点了几下来：
  // 头 → 拍头；身上第一下轮着打招呼，双击比心，第三下被挠得直抖，第四下转圈，第五下晕；晕完还戳，他就钻进台面躲你
  _tap(zone) {
    const now = performance.now();
    if (this.mode === 'hidden') return this.show();
    if (this.mode !== 'live' || this.menuOpen) return;
    if (this.napping) { this.wakeFlag = true; this.fx.bang(); this._touch(); return this._wake(); }
    if (this.cur && this.cur.name === 'hideAway') { this.taps.length = 0; this.dizzyAt = -1e9; return this.react('popOut'); }   // 躲着的时候点他：哄好了
    this.taps = this.taps.filter((t) => now - t < 2600); this.taps.push(now);
    const n = this.taps.length, dbl = now - this.lastTap < 320; this.lastTap = now;
    if (!this.reduced) { this.boopN = 2; this._drawn = null; }
    if (this.scene !== 'idle') {                                   // Claude 在干活：不耽误他，抬手示意一下；戳多了擦汗、扶额
      if (n >= 5) { this.taps.length = 0; return this.react('pokedBusy'); }
      return this.react(n >= 3 ? 'busyPoke' : 'ack');
    }
    if (now - this.dizzyAt < 6000) { this.taps.length = 0; this.dizzyAt = -1e9; return this.react('hideAway'); }
    if (n >= 5) { this.taps.length = 0; this.dizzyAt = now; return this.react('poked'); }
    if (n === 4) return this.react('twirl');
    if (n === 3) return this.react('tickle');
    if (dbl) return this.react('heartBurst');
    if (zone === 'head') { this.pats = now - this.patAt < 4000 ? this.pats + 1 : 1; this.patAt = now; return this.react('pat', { n: this.pats }); }
    const kinds = ['hop', 'wave', 'happyHop', 'excited']; this.react(kinds[this.tapI++ % kinds.length]);
  }
  // 鼠标在他身边做了什么（hover.js 认出来的）→ 他怎么回应
  _onHover(ev) {
    const c = this.cur;
    if (ev.type === 'enter' || ev.type === 'leave') {
      this.over = ev.type === 'enter';
      if (this.over && c && c.kind === 'idle' && SMALL.includes(this.actNow)) this._stop();      // 正溜达着：停下来，看你
      return this._wake();
    }
    if (this.mode !== 'live' || this.menuOpen || this.ptrDown || this.reduced || this.napping) return;
    const idle = this.scene === 'idle', calm = this._calm();
    switch (ev.type) {
      case 'near': if (calm && !this.quiet) this.react('notice'); break;
      case 'bump': {
        if (!idle || (c && c.kind === 'system')) break;
        const now = performance.now(); this.bumps = this.bumps.filter((t) => now - t < 5000); this.bumps.push(now);
        if (this.bumps.length >= 3) { this.bumps.length = 0; this.react('huff', { dir: ev.dir }); } else this.react('bump', { dir: ev.dir });
        break;
      }
      case 'bonk': if (idle && !(c && c.kind === 'system')) this.react('bonk'); break;
      case 'orbit': if (idle && !(c && c.kind === 'react')) this.react('orbitDizzy', { dir: ev.dir }); break;
      case 'rub': {
        this.purrUntil = this.clock.now + 650;
        if (c && c.name === 'purr') break;                         // 已经在蹭了：接着蹭
        if (idle) this.react('purr'); else if (performance.now() - (this.ackAt || 0) > 2600) { this.ackAt = performance.now(); this.react('ack'); }
        break;
      }
      case 'tease': if (calm) this.react(ev.n < 3 ? 'reach' : 'giveUp', ev); break;
      case 'beside': if (calm && !this.quiet) this.react('comeLook', ev); break;
    }
  }
  // 站着没事，或者只是在溜达、张望（正经的节目——喝咖啡、钓鱼——不算）：这时候鼠标凑过来、逗他，他才分心
  _calm() { const c = this.cur; return this.scene === 'idle' && !!c && c.kind === 'idle' && (!this.actNow || SMALL.includes(this.actNow)) && !this.typingOn; }
  // 鼠标停着不动时：是不是悬在他头顶、或者停在他旁边
  _restSense() {
    if (this.mode !== 'live' || !this.hv.p || this.ptrDown || this.menuOpen || this.reduced || this.napping || this.clock.paused) return;
    if (!this._calm()) return;
    const ev = this.hv.rest({ x: this.pos.x, y: this.pos.y, u: this.u }, performance.now());
    if (ev) this._onHover(ev);
  }
  _longPress() { const d = this.ptrDown; if (!d || d.mode !== 'press') return; d.mode = 'menu'; this._unpress(); if (navigator.vibrate) { try { navigator.vibrate(8); } catch {} } this._openMenu(); }
  _openMenu() {
    if (this.mode === 'hidden') return this.show();
    if (this.mode !== 'live' || this.menuOpen) return;
    this.sfx('click');
    if (this.o.onMenu) this.o.onMenu();
  }
  _rub(on) {
    if (on) {
      if (this.mode !== 'live' || this.rubbing) return;
      this.rubbing = true; const pet = this, t0 = this.clock.now;
      this.sys.push({ name: 'rub', run: function* (p) {
        yield* p.seq('Excited', 3, 4);
        for (let i = 0; pet.rubbing; i++) { pet._show('Excited', 5); yield; pet._show('Excited', 6); yield; if (i % 3 === 1) p.fx.hearts(1); }
        yield* p.seq('Excited', 21, 22);
        if (pet.clock.now - t0 > 1400) yield* ACTS.heart.run(p);                                              // 摸得够久：回你一颗心
      } });
      if (this.cur) { if (this.cur.kind === 'react') this._kill(); else this._stop(); }
      this._touch(); this._wake();
    } else this.rubbing = false;
  }

  /* ---------- 气泡：只在需要你的时候说话 ---------- */
  say(text, o = {}) {
    if (this.mode === 'off' || (this.quiet && !o.sticky)) return;
    this.hush(true);
    const b = document.createElement(o.onTap ? 'button' : 'div'); b.className = 'cp-bubble';
    b.textContent = text;
    if (o.onTap) { b.type = 'button'; if (o.go) { const go = document.createElement('span'); go.className = 'cp-go'; go.textContent = o.go; b.appendChild(go); } b.addEventListener('click', () => o.onTap()); }
    if (this._gone) b.style.visibility = 'hidden';
    this.layer.appendChild(b); this.bubble = { el: b, sticky: !!o.sticky, text };
    this._follow(); b.getBoundingClientRect(); b.classList.add('on');
    if (!o.sticky) this.bubble.t = this._after(o.ms || 3200, () => this.hush());
    this._kick();
  }
  hush(now) {
    const b = this.bubble; if (!b) return; this.bubble = null; if (b.t) this._cancel(b.t);
    if (now) return b.el.remove();
    b.el.classList.remove('on'); setTimeout(() => b.el.remove(), 160 / this.clock.scale);
  }
  // 气泡跟着他走：顶在头上，出边了就往回收
  _follow() {
    const box = this.bubble && this.bubble.el; if (!box) return;
    const u = this.u, head = this.pos.y - (22 + Math.max(0, -this.pose.dy)) * u, feet = this.pos.y + 6, gap = 8;
    const w = box.offsetWidth, h = box.offsetHeight, x = clamp(this.pos.x - w / 2, 8, Math.max(8, this.W - w - 8));
    const below = head - gap - h < 8;
    box.classList.toggle('below', below);
    box.style.setProperty('--cp-ox', clamp(this.pos.x - x, 14, w - 14) + 'px');
    box.style.left = Math.round(x) + 'px';
    if (below) { box.style.bottom = 'auto'; box.style.top = Math.round(feet + gap) + 'px'; }
    else { box.style.top = 'auto'; box.style.bottom = Math.round(this.H - head + gap) + 'px'; }           // 钉住下沿：内容变多时往上长，不会盖住他
  }

  /* ---------- 声音（默认关） ---------- */
  sfx(name) {
    if (!this.sound || !this.sfxMap || !this.sfxMap[name] || this.clock.paused) return;
    try { const a = new Audio(this.sfxMap[name]); a.volume = 0.45; a.play().catch(() => {}); } catch {}
  }

  destroy() {
    this.dead = true; this.mode = 'off';
    cancelAnimationFrame(this.raf); clearTimeout(this.sleepT); clearTimeout(this.lpT); clearTimeout(this.sqT); clearTimeout(this.sq2T); clearTimeout(this._mountT);
    this._off.abort(); this._ro.disconnect(); this._gro.disconnect(); this._zmo.disconnect(); this.timers.length = 0;
    this.layer.classList.remove('cp-held'); this.root.remove(); this.ccv.remove(); this.hush(true);
  }
}

/* ---------- 系统脚本：出场、回屋、冒头、挪位置 ---------- */
// 出场：先从台面里探出半个脑袋，左右看看，再蹦出来挥手
function* enterScript(p) {
  const pet = p.pet, peek = 8, G = pet.S.gaze;
  for (const d of [15, 11, peek]) { pet._show('Looking', 0, { dy: d, cg: true }); yield; }
  for (const [g, n] of [['-1,0', 5], ['1,0', 6], ['0,0', 3]]) { pet._show('Looking', G[g] || 0, { dy: peek, cg: true }); yield n; }
  pet._show('Disappointed', 6, { dy: peek, cg: true }); yield 2;
  for (const d of [3, -3, -1, 0]) { pet._show('Looking', 0, { dy: d, cg: true }); yield; }
  pet.sunk = 0; pet.sfx('land');
  yield* p.stand(4);
  yield* ACTS.wave.run(p, { n: 4 });
}
function* hideScript(p) {
  const pet = p.pet;
  if (!pet.reduced) { yield* ACTS.wave.run(p, { n: 2 }); yield* p.dive(); }
  for (const d of pet.reduced ? [8] : [13, 9, 8]) { pet._show('Looking', 0, { dy: d, cg: true }); yield; }
}
function* showScript(p) {
  const pet = p.pet;
  for (const d of pet.reduced ? [0] : [3, -3, -1, 0]) { pet._show('Looking', 0, { dy: d, cg: true }); yield; }
  pet.sunk = 0; pet.sfx('land'); yield* p.stand(3);
}
// 回屋以后：只露半个脑袋，眼睛照样跟着你；隔一阵缩下去再冒出来
function* peekScript(p) {
  const pet = p.pet;
  for (;;) {
    for (let i = 0, n = irnd(40, 110); i < n && pet.mode === 'hidden'; i += 6) { pet._show('Looking', pet._gazeFrame(), { dy: 8, cg: true }); yield 6; if (Math.random() < 0.12) { pet._show('Disappointed', 6, { dy: 8, cg: true }); yield 2; } }
    if (pet.mode !== 'hidden' || p.stop) return;
    for (const d of [10, 13]) { pet._show('Looking', 0, { dy: d, cg: true }); yield; }
    yield irnd(10, 30);
    if (pet.mode !== 'hidden' || p.stop) return;
    for (const d of [10, 8]) { pet._show('Looking', 0, { dy: d, cg: true }); yield; }
  }
}
// 挪地方：规划一条路（terrain.js 的 plan），一步一步走过去。半路上那块没了就停下，下一拍重新看
function* relocateScript(p) {
  const pet = p.pet;
  pet._readTerrain();
  const r = pet._route();
  if (!r || !r.steps.length) return;
  if (pet.reduced) {                                                // 减少动态：不走不跳，直接换到新位置
    const st = r.steps[r.steps.length - 1], B = pet._fresh(st.P);
    if (B) pet._place(B, st.x + (B.left - st.P.left));
    pet._show('Looking', 0); yield; return;
  }
  if (r.jolt) { p.fx.bang(); pet._show('Looking', 0, { sq: -2 }); yield 2; }   // 有块突然冒出来插在他身上：吓一跳，再从里面蹦上去
  for (const st of r.steps) {
    const B = pet._fresh(st.P);
    if (!B) return;
    const x = st.x + (B.left - st.P.left);
    if (st.type === 'walk') yield* p.go(x);
    else if (st.type === 'jump') yield* p.hopTo(x, B.top, B, st.lift);
    else if (st.type === 'climb') yield* p.climb(B, st);
    else if (st.type === 'cloud') yield* p.cloudTo(B, x);
    if (pet.lost || !pet.plat) return;
  }
}
// 脚下一空、掉了一会儿下面还是空的：手脚乱挥，云从下面冲上来接住他，驾云送到该待的地方
function* rescueScript(p, o = {}) {
  const pet = p.pet, u = pet.u;
  pet.free = true; pet.smooth = true; p.fx.bang();
  let vy = clamp(o.vy || u, u, 9 * u);
  for (let i = 0; i < 2; i++) { vy = Math.min(vy + 2.4 * u, 9 * u); pet.pos.y += vy; pet._show('Jumping', i % 2 ? 6 : 7, { air: true }); yield; }
  const spot = pet._spot(pet._goals());
  if (!spot || pet.reduced) { pet.smooth = false; pet.mode = 'fall'; pet.vel.x = 0; pet.vel.y = vy * 12; pet.dropped = false; pet.thrown = false; return; }   // 没地方可去：照常掉下去
  const c = pet.cloud = { x: pet.pos.x, y: pet.pos.y + 44 * u, a: 0.3, ride: false, dir: spot.x >= pet.pos.x ? 1 : -1 };
  for (let i = 0; i < 12 && c.y > pet.pos.y; i++) {
    vy = Math.min(vy + 2.4 * u, 9 * u); pet.pos.y += vy;
    c.y = Math.max(pet.pos.y, c.y - 10 * u); c.x = pet.pos.x; c.a = Math.min(1, c.a + 0.3);
    pet._show('Jumping', i % 2 ? 6 : 7, { air: true }); yield;
  }
  c.ride = true; p.sfx('land');
  for (const [d, f] of [[3, 13], [2, 14], [1, 14], [0, 15]]) { pet.pos.y += d * u; pet._show('Jumping', f); yield; }   // 接住：一起往下一沉，再稳住
  yield* p.cloudFly(spot.P, spot.x);
  yield* p.cloudOff(spot.P, spot.x);
}
