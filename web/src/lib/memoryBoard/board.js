// 记忆板的画布引擎：一个可以平移、缩放的无边板面，上面铺着「版」和卡（命令式 DOM，几百张卡每帧只动一个 transform）。
// 外面的 Svelte 组件（components/dock/memory/MemoryBoard.svelte）管浮在上面的控件、浮层与阅读面板，这里只管板面。
//
// 机位 cam = { k, x, y }（屏幕 = 世界 × k + (x, y)）。世界里的版面固定（layout.js），缩放只换「看多细」：
//   远景（k < .40）  卡是缩印的小样（越新墨越重），版名是盖在版顶上的标签、按版宽换行；点卡 = 推近到那一版
//   中景（.40–.82）  每张卡只留放大的标题；点卡 = 打开
//   近景（≥ .82）    标题 + 钩子 + 类型、时间、谁改的
// 手势：拖 = 平移（松手带惯性，出界变重、松手回弹）；滚轮一格 = 以指针为锚缩放；触控板双指 = 平移、捏合 = 缩放；
//       双击空白 = 「全景 ↔ 这一版」；触屏长按 = 先看一眼。每个动作都能被下一个动作打断。
//
// 性能（实测过的坑）：换档默认直接切，只给视野里的卡挂交叉淡入；运动期间版面层与卡片层各提成一个合成层，停下 0.6 秒后松开；
// 别给卡片用 content-visibility（机位一动就成批进出视野，反而更卡）。
import { L, overviewTall } from './layout.js';
import { ageClass, fmtTok, scopeText } from './model.js';
import { relTime } from '../format.js';
import { typeLabel, editSay } from '../memoryTree.js';
import { CLAWD, markSrc } from '../collab/agents.js';
import { reduced } from '../motion.js';
import { t } from '../i18n.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, u) => a + (b - a) * u;
const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
const mk = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const FAR = 0.40, NEAR = 0.82;
const HYS = 0.012, KMAX = 1.6;

const DOC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z"/><path d="M14 3.5V8h4M10 12.5h5M10 16h3.5"/></svg>';
const USER = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="5.6" r="2.6"/><path d="M3.2 13.6c.6-2.5 2.5-3.9 4.8-3.9s4.2 1.4 4.8 3.9"/></svg>';
const NONE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 2"><circle cx="8" cy="8" r="5.4"/></svg>';

/**
 * 「谁改的」标志（memoryTree.editOf 的结果）：四家各自的标志（Claude 用 Clawd）、用户画一个人、认不出画虚线圈；
 * 不确定的减淡。Codex、dimensio 的标志分深浅两枚，两枚都放、按板面明暗显示一枚（换主题不用重画卡片）。
 */
export function whoMark(w, { agentOnly = '' } = {}) {
  if (!w) return '';
  const cls = 'by' + (w.sure ? '' : ' unsure');
  const say = ` title="${esc(editSay(w))}" role="img" aria-label="${esc(editSay(w))}"`;
  if (w.who === 'agent') {
    const a = w.agent;
    if (agentOnly && a === agentOnly) return '';
    if (a === 'claude') return `<i class="${cls} claude"${say}><svg viewBox="${CLAWD.viewBox}"><path d="${CLAWD.body}" fill="${CLAWD.fill}"/><path d="${CLAWD.eyes}" fill="${CLAWD.eyeFill}"/></svg></i>`;
    const lt = markSrc(a, false), dk = markSrc(a, true);
    if (!lt) return '';
    return lt === dk ? `<i class="${cls} ${a}"${say}><img src="${lt}" alt="" draggable="false"></i>`
      : `<i class="${cls} ${a}"${say}><img class="on-l" src="${lt}" alt="" draggable="false"><img class="on-d" src="${dk}" alt="" draggable="false"></i>`;
  }
  if (agentOnly) return '';
  return w.who === 'user' ? `<i class="${cls} user"${say}>${USER}</i>` : `<i class="${cls} none"${say}>${NONE}</i>`;
}
const agentMark = (a) => whoMark({ who: 'agent', agent: a, sure: true });

// 标题按视觉宽度估长短：短标题的卡多留一行钩子
function vlen(s) { let n = 0; for (const ch of s) n += ch.charCodeAt(0) > 0x2e7f ? 1 : 0.56; return n; }

function noteHTML(n, host) {
  const ty = n.type ? typeLabel(n.type) : '';
  const hue = n.hue == null ? '<i class="hd n"></i>' : `<i class="hd" style="--h:${n.hue}"></i>`;
  // 中景只给「不是本页这一家改的」挂标志：满板都是同一枚标志等于没说
  const mid = n.who && n.whoKey !== host ? `<span class="c-who">${whoMark(n.who)}</span>` : '';
  return `<span class="c-near"><span class="c-t">${esc(n.title)}</span>${n.hook ? `<span class="c-h">${esc(n.hook)}</span>` : ''}`
    + `<span class="c-m">${hue}${ty ? `<span class="ty">${esc(ty)}</span>` : ''}<span>${esc(relTime(n.mtime))}</span>`
    + `${n.dead.length ? `<span class="bad">${esc(t('死链 {n}', { n: n.dead.length }))}</span>` : ''}<span class="sp"></span>${whoMark(n.who)}</span></span>`
    + `<span class="c-mid">${esc(n.title)}</span>${mid}`;
}
function bookHTML(n) {
  const ol = n.outline.slice(0, 5).map((o) => `<li class="d${o.d}"><span>${esc(o.t)}</span></li>`).join('') + (n.outline.length > 5 ? `<li class="more">+ ${n.outline.length - 5}</li>` : '');
  const body = n.outline.length ? `<ul class="b-ol">${ol}</ul>` : `<span class="b-ex">${esc(n.excerpt || '')}</span>`;
  const tok = esc(t('约 {n} tokens', { n: fmtTok(n.tok) }));
  return `<span class="b-ord"></span><span class="c-near"><span class="b-top"><span class="b-name">${esc(n.name)}</span><span class="b-readers">${n.readers.map(agentMark).join('')}</span></span>`
    + `<span class="b-scope"><b>${esc(scopeText(n.scope))}</b><span>${esc(n.show)}</span></span>${body}`
    + `<span class="c-m"><span>${esc(t('{n} 行', { n: n.lines }))}</span><span>${tok}</span><span class="sp"></span><span>${esc(relTime(n.mtime))}</span></span></span>`
    + `<span class="c-mid"><b>${esc(n.name)}</b><i>${esc(scopeText(n.scope))}</i><u>${tok}</u></span>`;
}

// 版名的短写：和别的版名共有一段以分隔符结尾的开头时，远景去掉那段开头（「bridge 本体·前端与设计」→「前端与设计」）
export function shortTitles(titles) {
  const out = new Map();
  for (const s of titles) {
    let cut = 0;
    for (const o of titles) {
      if (o === s) continue;
      let i = 0;
      while (i < s.length && i < o.length && s[i] === o[i]) i++;
      while (i > 0 && !/[·/\s:：\-—]/.test(s[i - 1])) i--;
      if (i >= 3 && i > cut && s.length - i >= 2) cut = i;
    }
    if (cut) out.set(s, s.slice(cut).trim());
  }
  return out;
}

/**
 * root：画布挂进的容器（组件给的空 div）。hooks：onOpen(id, el) / onHover / onHold / onFocus / onBlank / onTouch / onPan /
 * onCamera(cam) / onSettle / onLod / onResize(w, h) / onSearch / onEscape。
 */
export function createBoard(root, hooks = {}) {
  const el = mk('div', 'mb-board');
  el.tabIndex = 0;
  el.setAttribute('role', 'application');
  el.setAttribute('aria-label', t('记忆板'));
  el.setAttribute('data-sheet-nodrag', '');   // 手机工作台的 sheet 别把板上的拖动当成下拉关闭
  const grid = mk('div', 'mb-grid');
  const world = mk('div', 'mb-world');
  let sheetsEl = mk('div', 'mb-sheets');
  const cardsEl = mk('div', 'mb-cards');
  const labelsEl = mk('div', 'mb-labels');   // 远景的版名：盖在卡片层上面，按版宽换行
  const linksEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  linksEl.setAttribute('class', 'mb-links');
  world.append(sheetsEl, linksEl, cardsEl, labelsEl);
  el.append(grid, world);
  root.append(el);

  const cam = { k: 1, x: 0, y: 0 };
  const inset = { t: 58, r: 10, b: 54, l: 10 };
  let dockR = 0;                 // 阅读面板停靠在右边时占掉的宽度
  let vw = 0, vh = 0, lay = null, model = null, lod = '', dead = false;
  let cards = new Map(), pos = new Map();
  let cur = '', kf = '', hit = '';
  let lastHs = 0, lastTs = 0;
  const slow = () => (reduced() ? 0 : 1);

  function measure() { vw = el.clientWidth; vh = el.clientHeight; }
  measure();

  // —— 机位落到画面上 ——
  function lodFor(k) {
    if (lod === 'far') return k > FAR + HYS ? (k > NEAR + HYS ? 'near' : 'mid') : 'far';
    if (lod === 'mid') return k < FAR - HYS ? 'far' : k > NEAR + HYS ? 'near' : 'mid';
    if (lod === 'near') return k < NEAR - HYS ? (k < FAR - HYS ? 'far' : 'mid') : 'near';
    return k < FAR ? 'far' : k < NEAR ? 'mid' : 'near';
  }
  function apply() {
    const { k, x, y } = cam;
    world.style.transform = `translate(${x}px,${y}px) scale(${k})`;
    // 网格点距跟着倍率在 15–30px 之间翻倍 / 减半（倍率不合法时——卡片还没尺寸——别进循环，k ≤ 0 会让翻倍永不收敛）
    let g = 24 * k;
    if (!(g > 0) || !Number.isFinite(g)) g = 24;
    while (g < 15) g *= 2;
    while (g > 30) g /= 2;
    grid.style.backgroundSize = `${g}px ${g}px`;
    grid.style.backgroundPosition = `${x}px ${y}px`;
    // 版头的标题与小节标签反向缩放，保持在屏幕上看得清的大小
    const u = clamp((k - 0.3) / 0.2, 0, 1), lo = 12 + 4 * u * u * (3 - 2 * u);
    const hs = clamp(30 * k, lo, 22) / (30 * k), ts = clamp(15 * k, 11, 14) / (15 * k);
    if (Math.abs(hs - lastHs) > 0.002) { lastHs = hs; sheetsEl.style.setProperty('--hs', hs.toFixed(3)); }
    if (Math.abs(ts - lastTs) > 0.002) { lastTs = ts; sheetsEl.style.setProperty('--ts', ts.toFixed(3)); }
    if (k < 0.5) {
      labelsEl.style.setProperty('--k', k.toFixed(4));
      labelsEl.style.setProperty('--ik', (1 / k).toFixed(3));
      // 远景标签的行数按这一版此刻在屏幕上的高度算：矮的版少几行
      for (const l of labelsEl.children) { const n = Math.max(1, Math.min(3, Math.floor((l._h * k - 10) / 16))); if (l._n !== n) { l._n = n; l.style.setProperty('--lines', n); } }
    }
    const nl = lodFor(k);
    if (nl !== lod) {
      if (lod && lod !== 'far' && nl !== 'far') crossfade();
      if (lod) world.classList.remove('lod-' + lod);
      lod = nl;
      world.classList.add('lod-' + lod);
      hooks.onLod?.(lod);
    }
    hooks.onCamera?.(cam);
  }

  // 中景 ↔ 近景换档：只给此刻在视野里的卡挂交叉淡入（几十张）；视野外的直接切
  let fxT = 0, fxSet = [];
  function crossfade() {
    clearTimeout(fxT);
    for (const c of fxSet) c.classList.remove('fx');
    fxSet = [];
    if (!slow()) return;
    const { k, x, y } = cam;
    for (const [id, p] of pos) {
      const l = p.x * k + x, tp = p.y * k + y;
      if (l > vw || tp > vh || l + p.w * k < 0 || tp + p.h * k < 0) continue;
      const c = cards.get(id);
      if (c) { c.classList.add('fx'); fxSet.push(c); }
      if (fxSet.length > 90) break;
    }
    fxT = setTimeout(() => { for (const c of fxSet) c.classList.remove('fx'); fxSet = []; }, 230);
  }

  // —— 动画：同一时间只有一个，新的直接顶掉旧的 ——
  let anim = null, raf = 0, lastT = 0, settleT = 0, layerT = 0;
  function run(a) {
    anim = a;
    clearTimeout(settleT); clearTimeout(layerT);
    world.classList.add('moving');
    if (document.hidden || !slow()) { while (anim) { const b = anim; if (b.step(1e6)) { if (anim === b) anim = null; b.done?.(); } } apply(); settle(); return; }
    if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(tick); }
  }
  function tick(now) {
    raf = 0;
    if (dead) return;
    const dt = Math.min(48, now - lastT);
    lastT = now;
    if (!anim) return;
    const a = anim;
    const fin = a.step(dt);
    apply();
    if (fin) { if (anim === a) anim = null; a.done?.(); }
    if (anim) raf = requestAnimationFrame(tick); else settle();
  }
  function halt() { anim = null; }
  function settle() {
    clearTimeout(settleT);
    settleT = setTimeout(() => {
      if (anim || drag || pinch || dead) return;
      const dpr = window.devicePixelRatio || 1;
      cam.x = Math.round(cam.x * dpr) / dpr; cam.y = Math.round(cam.y * dpr) / dpr;
      apply();
      hooks.onSettle?.();
    }, 130);
    clearTimeout(layerT);
    // 合成层多留一会儿：连着滚几格、翻几版时不反复建层；彻底停下再松开，文字按当前倍率重描
    layerT = setTimeout(() => { if (!anim && !drag && !pinch) world.classList.remove('moving'); }, 620);
  }

  function flyTo(to, opt = {}) {
    const from = { k: cam.k, cx: (vw / 2 - cam.x) / cam.k, cy: (vh / 2 - cam.y) / cam.k };
    const dst = { k: to.k, cx: (vw / 2 - to.x) / to.k, cy: (vh / 2 - to.y) / to.k };
    const dist = Math.hypot(dst.cx - from.cx, dst.cy - from.cy) * Math.min(from.k, dst.k);
    const zr = Math.abs(Math.log2(dst.k / from.k));
    if (opt.jump || !slow() || (dist < 0.5 && zr < 0.002)) { halt(); cam.k = to.k; cam.x = to.x; cam.y = to.y; apply(); settle(); opt.done?.(); return; }
    const dur = opt.dur || clamp(300 + 110 * zr + 0.14 * dist, 300, 760);
    // 路远时先拉远一点再推近（走一道弧），近处的移动直接过去
    const bump = opt.flat ? 0 : clamp(Math.log(1 + dist / Math.max(vw, vh)) * 0.42 - 0.12, 0, 0.7);
    let u0 = 0;
    run({
      step(dt) {
        u0 += dt / dur;
        const u = Math.min(1, u0), e = ease(u);
        const k = Math.exp(lerp(Math.log(from.k), Math.log(dst.k), e) - bump * Math.sin(Math.PI * u));
        cam.k = k;
        cam.x = vw / 2 - lerp(from.cx, dst.cx, e) * k;
        cam.y = vh / 2 - lerp(from.cy, dst.cy, e) * k;
        return u >= 1;
      },
      done: opt.done,
    });
  }

  // 滚轮 / 按钮缩放：朝目标倍率指数追过去，锚点（指针下的那一点）全程不动
  function zoomAt(tk, sx, sy) {
    tk = clamp(tk, kMin(), KMAX);
    const wx = (sx - cam.x) / cam.k, wy = (sy - cam.y) / cam.k;
    if (anim && anim.zoom) { anim.tk = tk; anim.sx = sx; anim.sy = sy; anim.wx = wx; anim.wy = wy; return; }
    run({
      zoom: true, tk, sx, sy, wx, wy,
      step(dt) {
        const f = 1 - Math.exp(-dt / 68);
        cam.k = Math.exp(lerp(Math.log(cam.k), Math.log(this.tk), f));
        const fin = Math.abs(Math.log(this.tk / cam.k)) < 0.0015;
        if (fin) cam.k = this.tk;
        cam.x = this.sx - this.wx * cam.k; cam.y = this.sy - this.wy * cam.k;
        return fin;
      },
      done: () => bounce(),
    });
  }

  // —— 边界：内容不许整个滑出视野 ——
  const availW = () => vw - inset.l - inset.r - dockR;
  const availH = () => vh - inset.t - inset.b;
  function limit(k, x, y) {
    if (!lay) return { x, y };
    const W = lay.W * k, H = (lay.H + L.TOP) * k, top = -L.TOP * k;
    const ax = inset.l + availW() / 2, ay = inset.t + availH() / 2;
    const span = availW() * 0.32, spanY = availH() * 0.32;
    return { x: clamp(x, ax + span - W, ax - span), y: clamp(y, ay + spanY - H - top, ay - spanY - top) };
  }
  function bounce() {
    const c = limit(cam.k, cam.x, cam.y);
    if (Math.abs(c.x - cam.x) > 0.5 || Math.abs(c.y - cam.y) > 0.5) flyTo({ k: cam.k, x: c.x, y: c.y }, { dur: 320, flat: true });
  }
  const kMin = () => Math.min(fitAllCam().k * 0.82, 0.3);

  // —— 取景 ——
  function fitAllCam() {
    if (!lay) return { k: 1, x: 0, y: 0 };
    const top = L.TOP * 0.75;
    const k = Math.max(0.02, Math.min(lay.kSheet, availW() / lay.W, availH() * overviewTall(vw) / (lay.H + top)));
    const fy = inset.t + (availH() - (lay.H + top) * k) / 2 + top * k;
    return { k, x: inset.l + (availW() - lay.W * k) / 2, y: Math.max(fy, inset.t + top * k) };
  }
  // 开场：只有一栏的小库直接停在看得清标题的倍率，从第一版读起
  function homeCam() {
    const all = fitAllCam();
    if (!lay || !lay.parts.length || all.k >= FAR + HYS) return all;
    const k = Math.min(1, availW() / lay.SW);
    return lay.cols === 1 && (lay.H + L.TOP) * k <= availH() * 3 ? partCam(lay.parts[0]) : all;
  }
  function partCam(p) {
    const k = Math.max(0.05, Math.min(1, availW() / p.w));
    return { k, x: inset.l + (availW() - p.w * k) / 2 - p.x * k, y: inset.t + 4 - p.y * k };
  }
  const isOverview = () => (lay ? cam.k <= fitAllCam().k * 1.3 : true);
  const fitAll = (opt) => flyTo(fitAllCam(), opt);
  const fitPart = (p, opt) => { if (p) flyTo(partCam(p), opt); };
  // 飞到一张卡 = 取景到它所在的那一版（一版不超过一屏，卡一定在里面）；指定倍率时把卡摆到中间
  function cardCam(id, k) {
    const p = pos.get(id);
    if (!p) return null;
    const pc = partCam(p.part);
    const mid = (kk) => ({ k: kk, x: inset.l + availW() / 2 - (p.x + p.w / 2) * kk, y: inset.t + availH() / 2 - (p.y + p.h / 2) * kk });
    if (k && Math.abs(k - pc.k) > 0.02) return mid(k);
    const top = p.y * pc.k + pc.y;
    return top >= inset.t && top + p.h * pc.k <= vh - inset.b ? pc : mid(pc.k);
  }
  function flyToCard(id, opt = {}) { const c = cardCam(id, opt.k); if (c) flyTo(c, opt); else opt.done?.(); }
  function cardRect(id) {
    const p = pos.get(id);
    return p ? { left: p.x * cam.k + cam.x, top: p.y * cam.k + cam.y, width: p.w * cam.k, height: p.h * cam.k } : null;
  }
  function cardVisible(id, pad = 0) {
    const r = cardRect(id);
    return !!r && r.left + r.width > inset.l + pad && r.left < vw - inset.r - dockR - pad && r.top + r.height > inset.t + pad && r.top < vh - inset.b - pad;
  }
  function ensureVisible(id) {
    const r = cardRect(id);
    if (!r) return;
    let dx = 0, dy = 0;
    const l = inset.l + 8, tp = inset.t + 8, rr = vw - inset.r - dockR - 8, b = vh - inset.b - 8;
    if (r.left < l) dx = l - r.left; else if (r.left + r.width > rr) dx = rr - r.left - r.width;
    if (r.top < tp) dy = tp - r.top; else if (r.top + r.height > b) dy = b - r.top - r.height;
    if (dx || dy) flyTo({ k: cam.k, x: cam.x + dx, y: cam.y + dy }, { dur: 240, flat: true });
  }
  function partAt(wx, wy) {
    if (!lay) return null;
    let best = null, bd = Infinity;
    for (const p of lay.parts) {
      const dx = Math.max(p.x - wx, 0, wx - p.x - p.w), dy = Math.max(p.y - wy, 0, wy - p.y - p.h), d = Math.hypot(dx, dy);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }
  // 此刻在看哪一版、哪一节（面包屑用）；全景时 { overview: true }
  function where() {
    if (!lay || isOverview()) return { overview: true };
    const wx = (inset.l + availW() / 2 - cam.x) / cam.k, wy = (inset.t + availH() * 0.36 - cam.y) / cam.k;
    const part = partAt(wx, wy);
    let seg = null;
    if (part) for (const s of part.segs) if (s.title && wy >= (s.y || s.y0) - 20 && wy < s.y1) seg = s;
    return { part, seg };
  }
  function hop(dir) {
    if (!lay || !lay.parts.length) return null;
    const w = where();
    const i = clamp(w.part ? lay.parts.indexOf(w.part) + dir : dir > 0 ? 0 : lay.parts.length - 1, 0, lay.parts.length - 1);
    fitPart(lay.parts[i]);
    return lay.parts[i];
  }

  // —— 卡与版 ——
  function setModel(m) {
    model = m;
    cardsEl.textContent = '';
    cards = new Map(); pos = new Map(); cur = ''; kf = ''; hit = '';
    linksEl.textContent = '';
    const frag = document.createDocumentFragment();
    for (const n of m.notes.values()) {
      if (n.kind === 'note' && n.index) continue;
      const b = mk('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.dataset.id = n.id;
      paint(b, n);
      cards.set(n.id, b);
      frag.append(b);
    }
    cardsEl.append(frag);
  }
  function paint(b, n) {
    const keep = ['dim', 'hit', 'cur', 'rel', 'kf', 'ord'].filter((c) => b.classList.contains(c));
    b.className = 'mb-card ' + ageClass(n.mtime) + (n.kind === 'book' ? ' book' : vlen(n.title) <= 14.4 ? ' t1' : '') + (keep.length ? ' ' + keep.join(' ') : '');
    b.setAttribute('aria-label', n.title);
    b.innerHTML = n.kind === 'book' ? bookHTML(n) : noteHTML(n, model?.host || '');
  }
  function updateCard(id) { const b = cards.get(id), n = model?.notes.get(id); if (b && n) paint(b, n); }

  function buildSheets(into) {
    const frag = document.createDocumentFragment();
    const short = shortTitles([...new Set(lay.parts.map((p) => p.sheet.title))]);
    const cont = t('（续）');
    lay.parts.forEach((p, i) => {
      const s = p.sheet;
      const d = mk('div', 'mb-sheet' + (s.kind === 'ghost' ? ' ghost' : '') + (p.joined ? ' cont' : '') + (p.joinNext ? ' join-next' : ''));
      d.style.cssText = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px;--sw:${p.w}px;--i:${i}`;
      const count = p.count ? (p.parts > 1 ? `${p.count} · ${p.part}/${p.parts}` : String(p.count)) : '';
      const open = s.ref && p.part === 1 ? `<button type="button" class="mb-open" data-open="${esc(s.ref)}" aria-label="${esc(t('打开这一版的索引文件'))}" title="${esc(t('打开索引文件'))}">${DOC}</button>` : '';
      d.innerHTML = `<div class="mb-head">${s.eyebrow ? `<div class="mb-eyebrow">${esc(s.eyebrow)}</div>` : ''}<div class="mb-title-row">${s.hue != null ? `<i class="mb-hue" style="--h:${s.hue}"></i>` : ''}`
        + `<span class="mb-title" data-part="${i}" role="button">${esc(s.title)}</span><span class="mb-count">${count}</span>${open}</div></div>`
        + (s.kind === 'ghost' ? `<div class="mb-ghost-msg"><b>${esc(t('还没有记忆'))}</b><span>${esc(t('记下第一条后，它会出现在这里'))}</span></div>` : '');
      frag.append(d);
      for (const sg of p.segs) {
        if (!sg.title) continue;
        const tr = mk('div', 'mb-tray');
        tr.style.cssText = `left:${sg.x}px;top:${sg.y}px;--tw:${sg.w}px`;
        tr.innerHTML = `<span class="t">${esc(sg.title)}${sg.cont ? cont : ''}</span><span class="n">${sg.count}</span><i class="rule"></i>`;
        frag.append(tr);
      }
    });
    into.textContent = '';
    into.append(frag);
    // 远景的版名标签：每一版（以及另起一栏的续页）一条
    const lf = document.createDocumentFragment();
    lay.parts.forEach((p, i) => {
      const s = p.sheet;
      if (p.joined || s.kind === 'ghost') return;
      const l = mk('div', 'mb-label');
      l.dataset.part = i;
      l.style.cssText = `left:${p.x}px;top:${p.y}px;--pw:${p.w}`;
      const title = (short.get(s.title) || s.title) + (p.part > 1 ? cont : '');
      l.innerHTML = `<span class="lt">${s.hue != null ? `<i style="--h:${s.hue}"></i>` : ''}${esc(title)}${p.count ? `<span class="ln">${p.count}</span>` : ''}</span>`;
      l._h = p.h;
      lf.append(l);
    });
    labelsEl.textContent = '';
    labelsEl.append(lf);
    lastHs = 0;
    apply();
  }

  let flipT = 0;
  function setLayout(next, opt = {}) {
    const old = pos;
    lay = next; pos = next.cards;
    inset.l = inset.r = next.margin;
    const animate = opt.animate && slow() && !document.hidden;
    const moved = [];
    for (const [id, c] of cards) {
      const p = pos.get(id);
      if (!p) { c.style.display = 'none'; continue; }
      c.style.display = '';
      c.style.left = p.x + 'px'; c.style.top = p.y + 'px'; c.style.width = p.w + 'px';
      const o = old.get(id);
      if (animate && o && (o.x !== p.x || o.y !== p.y)) moved.push([c, o.x - p.x, o.y - p.y]);
    }
    clearTimeout(flipT);
    if (moved.length) {
      // 每张卡从旧位置滑到新位置；路近的先到，路远的晚一点出发
      for (const [c, dx, dy] of moved) { c.style.transition = 'none'; c.style.translate = `${dx}px ${dy}px`; }
      void cardsEl.offsetWidth;
      for (const [c, dx, dy] of moved) {
        const delay = Math.min(150, Math.hypot(dx, dy) * 0.035);
        c.style.transition = `translate 540ms cubic-bezier(.22,.8,.2,1) ${delay}ms`;
        c.style.translate = '';
      }
      flipT = setTimeout(() => { for (const [c] of moved) c.style.transition = ''; }, 760);
    }
    if (animate) {
      const olds = sheetsEl;
      olds.classList.add('out');
      const fresh = mk('div', 'mb-sheets out');
      fresh.style.setProperty('--hs', lastHs.toFixed(3)); fresh.style.setProperty('--ts', lastTs.toFixed(3));
      sheetsEl = fresh;
      buildSheets(fresh);
      world.insertBefore(fresh, linksEl);
      setTimeout(() => { olds.remove(); fresh.classList.remove('out'); }, 150);
    } else buildSheets(sheetsEl);
    drawLinks();
  }

  // —— 高亮 / 淡出 / 关联 ——
  function setDim(set) { for (const [id, c] of cards) c.classList.toggle('dim', !!set && !set.has(id)); }
  function swapClass(prev, next, cls) { if (prev && cards.get(prev)) cards.get(prev).classList.remove(cls); if (next && cards.get(next)) cards.get(next).classList.add(cls); return next || ''; }
  const setHit = (id) => { hit = swapClass(hit, id, 'hit'); };
  const setFocus = (id) => { kf = swapClass(kf, id, 'kf'); };
  let relIds = [];
  function setCurrent(id) {
    cur = swapClass(cur, id, 'cur');
    for (const r of relIds) cards.get(r)?.classList.remove('rel');
    relIds = [];
    if (id && model) { const r = model.related(id); relIds = [...new Set([...r.out, ...r.in])].filter((x) => cards.has(x)); for (const x of relIds) cards.get(x).classList.add('rel'); }
    drawLinks();
  }
  function drawLinks() {
    linksEl.textContent = '';
    if (!cur || !model || !pos.get(cur)) return;
    const a = pos.get(cur), r = model.related(cur);
    const ax = a.x + a.w / 2, ay = a.y + a.h / 2;
    const draw = (id, inbound) => {
      const b = pos.get(id);
      if (!b || !cards.has(id)) return;
      const bx = b.x + b.w / 2, by = b.y + b.h / 2;
      const lift = Math.min(260, 50 + Math.hypot(ax - bx, ay - by) / 5);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${ax} ${ay}C${ax} ${ay + lift},${bx} ${by + lift},${bx} ${by}`);
      path.setAttribute('pathLength', '1');
      if (inbound) path.setAttribute('class', 'in');
      linksEl.append(path);
    };
    r.out.forEach((id) => draw(id, false));
    r.in.filter((id) => !r.out.includes(id)).forEach((id) => draw(id, true));
  }
  // 写入反馈：一道墨从左扫到右，卡轻轻鼓一下
  function pulse(id) {
    const c = cards.get(id);
    if (!c || !slow()) return;
    c.classList.remove('ink');
    c.querySelector('.wash')?.remove();
    void c.offsetWidth;
    c.append(mk('span', 'wash'));
    c.classList.add('ink');
    setTimeout(() => { c.classList.remove('ink'); c.querySelector('.wash')?.remove(); }, 980);
  }
  // 常驻上下文：id → 第几个载入；没在表里的手册淡出（map = null 复原）
  function setOrder(map) {
    for (const [id, c] of cards) {
      const n = model?.notes.get(id);
      if (!n || n.kind !== 'book') continue;
      const o = map ? map.get(id) : 0;
      c.classList.toggle('ord', !!o);
      c.classList.toggle('dim', !!map && !o);
      const badge = c.querySelector('.b-ord');
      if (badge && o) badge.textContent = o;
    }
  }

  // —— 指针 ——
  const ptrs = new Map();
  let drag = null, pinch = null, lastTap = null, pressEl = null, holdT = 0;
  const cardOf = (tg) => tg?.closest?.('.mb-card') || null;
  function unpress() { if (pressEl) { pressEl.classList.remove('press'); pressEl = null; } clearTimeout(holdT); }
  function local(e) { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest?.('.mb-open')) return;
    const p = local(e);
    ptrs.set(e.pointerId, p);
    halt();
    hooks.onTouch?.();
    if (ptrs.size === 1) {
      const c = cardOf(e.target);
      drag = { id: e.pointerId, sx: p.x, sy: p.y, cx: cam.x, cy: cam.y, moved: false, target: e.target, card: c, touch: e.pointerType !== 'mouse', samples: [{ t: performance.now(), x: p.x, y: p.y }], held: false };
      if (c && lod !== 'far') { pressEl = c; c.classList.add('press'); }
      if (c && drag.touch) holdT = setTimeout(() => { if (drag && !drag.moved) { drag.held = true; unpress(); hooks.onHold?.(c.dataset.id, c); } }, 460);
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      unpress();
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: cam.k, wx: ((a.x + b.x) / 2 - cam.x) / cam.k, wy: ((a.y + b.y) / 2 - cam.y) / cam.k };
      if (drag) drag.moved = true;
      world.classList.add('moving');
    }
    try { el.setPointerCapture(e.pointerId); } catch { /* 指针已经抬起 */ }
  }
  function onMove(e) {
    if (!ptrs.has(e.pointerId)) return;
    const p = local(e);
    ptrs.set(e.pointerId, p);
    if (pinch && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()];
      const k = clamp(pinch.k * (Math.hypot(a.x - b.x, a.y - b.y) || 1) / pinch.d, kMin() * 0.8, KMAX * 1.15);
      cam.k = k; cam.x = (a.x + b.x) / 2 - pinch.wx * k; cam.y = (a.y + b.y) / 2 - pinch.wy * k;
      apply();
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const dx = p.x - drag.sx, dy = p.y - drag.sy;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < (drag.touch ? 9 : 4)) return;
      drag.moved = true;
      unpress();
      el.classList.add('grabbing');
      world.classList.add('moving');
      hooks.onPan?.();
    }
    const rawX = drag.cx + dx, rawY = drag.cy + dy, c = limit(cam.k, rawX, rawY);
    cam.x = c.x + (rawX - c.x) * 0.3; cam.y = c.y + (rawY - c.y) * 0.3;   // 出界后变「重」
    const now = performance.now();
    drag.samples.push({ t: now, x: p.x, y: p.y });
    while (drag.samples.length > 2 && now - drag.samples[0].t > 90) drag.samples.shift();
    apply();
  }
  function onUp(e) {
    if (!ptrs.has(e.pointerId)) return;
    const p = ptrs.get(e.pointerId);
    ptrs.delete(e.pointerId);
    try { el.releasePointerCapture(e.pointerId); } catch { /* 已释放 */ }
    if (pinch) {
      if (ptrs.size < 2) {
        pinch = null;
        // 剩下那根手指接着拖
        const rest = [...ptrs.entries()][0];
        if (rest) drag = { id: rest[0], sx: rest[1].x, sy: rest[1].y, cx: cam.x, cy: cam.y, moved: true, touch: true, samples: [{ t: performance.now(), x: rest[1].x, y: rest[1].y }] };
        else { drag = null; const k = clamp(cam.k, kMin(), KMAX); if (k !== cam.k) zoomAt(k, vw / 2, vh / 2); else { bounce(); settle(); } }
      }
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag;
    drag = null;
    el.classList.remove('grabbing');
    unpress();
    if (e.type === 'pointercancel') { settle(); return; }
    if (d.moved) {
      const s = d.samples, a = s[0], b = s[s.length - 1], dt = Math.max(1, b.t - a.t);
      let vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
      if (performance.now() - b.t > 60) vx = vy = 0;
      const c0 = limit(cam.k, cam.x, cam.y);
      if (Math.abs(c0.x - cam.x) > 1 || Math.abs(c0.y - cam.y) > 1 || Math.hypot(vx, vy) < 0.06) { bounce(); settle(); return; }
      run({
        step(dt2) {
          cam.x += vx * dt2; cam.y += vy * dt2;
          const f = Math.exp(-dt2 / 300);
          vx *= f; vy *= f;
          const c = limit(cam.k, cam.x, cam.y);
          if (Math.abs(c.x - cam.x) > 1) { cam.x = lerp(cam.x, c.x, 0.2); vx *= 0.6; }
          if (Math.abs(c.y - cam.y) > 1) { cam.y = lerp(cam.y, c.y, 0.2); vy *= 0.6; }
          return Math.hypot(vx, vy) < 0.012;
        },
        done: bounce,
      });
      return;
    }
    if (d.held) return;
    tap(d, p);
  }
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);

  function tap(d, p) {
    const now = performance.now();
    const dbl = lastTap && now - lastTap.t < 330 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 28;
    lastTap = dbl ? null : { t: now, x: p.x, y: p.y };
    const c = d.card;
    const wx = (p.x - cam.x) / cam.k, wy = (p.y - cam.y) / cam.k;
    if (c && !dbl) {
      const id = c.dataset.id;
      // 看不清字的时候，点一下是推近；看得清，点一下是打开
      if (lod === 'far') { flyToCard(id); hooks.onDive?.(id); }
      else hooks.onOpen?.(id, c);
      return;
    }
    const title = d.target?.closest?.('.mb-title, .mb-label');
    if (title && !dbl) { fitPart(lay.parts[+title.dataset.part]); return; }
    if (dbl) {
      if (lod === 'far' || isOverview()) fitPart(partAt(wx, wy));
      else fitAll();
      return;
    }
    hooks.onBlank?.();
  }
  function onClick(e) {
    const o = e.target.closest?.('.mb-open');
    if (o) { e.stopPropagation(); hooks.onOpen?.(o.dataset.open, null); return; }
    // 键盘 / 读屏触发的「点击」（指针走 onUp 那条路，这里只接 detail === 0 的）
    if (e.detail === 0) { const c = cardOf(e.target); if (c) hooks.onOpen?.(c.dataset.id, c); }
  }
  el.addEventListener('click', onClick);

  // 悬停（鼠标）：告诉外面指着哪张卡
  let hoverId = '';
  el.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' || drag) return;
    const c = cardOf(e.target), id = c ? c.dataset.id : '';
    if (id !== hoverId) { hoverId = id; hooks.onHover?.(id, c); }
  });
  el.addEventListener('pointerleave', () => { if (hoverId) { hoverId = ''; hooks.onHover?.('', null); } });

  // —— 滚轮：一格一格的滚轮 = 缩放；触控板双指 = 平移；捏合（ctrl + 滚轮）= 缩放 ——
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = local(e);
    hooks.onTouch?.();
    const notch = !e.ctrlKey && e.deltaX === 0 && e.deltaY !== 0 && ((e.wheelDeltaY && Math.abs(e.wheelDeltaY) >= 120 && e.wheelDeltaY % 120 === 0) || e.deltaMode === 1);
    if (e.ctrlKey || e.metaKey || notch) {
      const base = anim && anim.zoom ? anim.tk : cam.k;
      const f = e.ctrlKey || e.metaKey ? Math.exp(-e.deltaY * 0.011) : Math.pow(1.22, -Math.sign(e.deltaY) * Math.min(3, Math.abs(e.deltaMode === 1 ? e.deltaY / 3 : e.deltaY / 100)));
      zoomAt(base * f, p.x, p.y);
      return;
    }
    halt();
    world.classList.add('moving');
    const c = limit(cam.k, cam.x - e.deltaX, cam.y - e.deltaY);
    cam.x = c.x; cam.y = c.y;
    apply();
    settle();
  }, { passive: false });

  // —— 键盘 ——
  function moveFocus(dx, dy) {
    let from = kf && pos.get(kf) ? kf : cur && pos.get(cur) ? cur : '';
    if (!from) {
      // 还没选中：取离视野中心最近的一张
      const wx = (inset.l + availW() / 2 - cam.x) / cam.k, wy = (inset.t + availH() / 2 - cam.y) / cam.k;
      let bd = Infinity;
      for (const [id, p] of pos) { const d = Math.hypot(p.x + p.w / 2 - wx, p.y + p.h / 2 - wy); if (d < bd) { bd = d; from = id; } }
      if (from) focusCard(from);
      return;
    }
    const a = pos.get(from), ax = a.x + a.w / 2, ay = a.y + a.h / 2;
    let best = '', bs = Infinity;
    for (const [id, p] of pos) {
      if (id === from) continue;
      const ox = p.x + p.w / 2 - ax, oy = p.y + p.h / 2 - ay;
      const along = dx ? ox * dx : oy * dy, across = Math.abs(dx ? oy : ox);
      if (along < 8) continue;
      const s = along + across * 2.4;
      if (s < bs) { bs = s; best = id; }
    }
    if (best) focusCard(best);
  }
  function focusCard(id) { setFocus(id); ensureVisible(id); hooks.onFocus?.(id, cards.get(id)); }
  el.addEventListener('keydown', (e) => {
    if (e.target !== el && !cardOf(e.target)) return;
    const k = e.key;
    if (k === 'ArrowRight') moveFocus(1, 0);
    else if (k === 'ArrowLeft') moveFocus(-1, 0);
    else if (k === 'ArrowDown') moveFocus(0, 1);
    else if (k === 'ArrowUp') moveFocus(0, -1);
    else if (k === 'Enter' || k === ' ') { if (kf) hooks.onOpen?.(kf, cards.get(kf)); else return; }
    else if (k === '+' || k === '=') zoomAt((anim && anim.zoom ? anim.tk : cam.k) * 1.3, vw / 2, vh / 2);
    else if (k === '-' || k === '_') zoomAt((anim && anim.zoom ? anim.tk : cam.k) / 1.3, vw / 2, vh / 2);
    else if (k === '0') fitAll();
    else if (k === ']' || k === 'PageDown') hop(1);
    else if (k === '[' || k === 'PageUp') hop(-1);
    else if (k === '/' || ((e.ctrlKey || e.metaKey) && (k === 'f' || k === 'k'))) hooks.onSearch?.();
    else if (k === 'Escape') { if (kf) { setFocus(''); hooks.onFocus?.('', null); } else if (!hooks.onEscape?.()) return; }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // —— 入场：先版面后卡片，机位从略近处拉到全景 ——
  // 卡片还没尺寸（工作台刚展开、在后台标签页里）就等第一次量到尺寸再入场
  let pendingEnter = false;
  function enter() {
    if (!vw || !vh) { pendingEnter = true; return; }
    pendingEnter = false;
    const to = homeCam();
    if (document.hidden || !lay || !slow()) { flyTo(to, { jump: true }); return; }
    const k0 = to.k * 1.16;
    cam.k = k0; cam.x = vw / 2 - (vw / 2 - to.x) / to.k * k0; cam.y = vh / 2 - (vh / 2 - to.y) / to.k * k0;
    apply();
    world.classList.add('enter');
    flyTo(to, { dur: 720, flat: true });
    setTimeout(() => world.classList.remove('enter'), 1100);
  }

  const ro = new ResizeObserver(() => {
    const w = vw, h = vh;
    measure();
    if ((w !== vw || h !== vh) && vw && vh) { hooks.onResize?.(vw, vh); if (pendingEnter) enter(); }
  });
  ro.observe(el);

  return {
    el, cam, inset,
    get layout() { return lay; }, get lod() { return lod; }, get size() { return { w: vw, h: vh }; }, get current() { return cur; }, get focus() { return kf; },
    measure, setModel, setLayout, updateCard, apply, flyTo, fitAll, fitPart, fitAllCam, homeCam, partCam, flyToCard, cardCam, cardRect, cardVisible, ensureVisible,
    zoomAt, zoomBy: (f) => zoomAt((anim && anim.zoom ? anim.tk : cam.k) * f, inset.l + availW() / 2, inset.t + availH() / 2),
    where, hop, isOverview, partAt, setDim, setHit, setFocus, setCurrent, setOrder, pulse, enter, halt,
    setDock(w) { dockR = w; }, card: (id) => cards.get(id), has: (id) => pos.has(id),
    destroy() {
      dead = true;
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      clearTimeout(settleT); clearTimeout(layerT); clearTimeout(flipT); clearTimeout(fxT); clearTimeout(holdT);
      el.remove();
    },
  };
}
