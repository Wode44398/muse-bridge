// —— 页面级转场引擎：主页 ⇄ 分页、分页 ⇄ 分页、主页明暗换场 ——
//
// 【2026-09-26 重做】此前五个入口三种说法：Claude / Gemini 是「裁窗从方块展开」、ChatGPT /
// dimensio / 工作空间硬切（ChatGPT 首开还黑→白→黑闪三下），返回又一律「整页往右滑走」——
// 打开像放大、关闭像翻页，空间关系自相矛盾；且裁窗动画跑在主线程上，切页那一帧要渲染整个
// 分页，点完常常先愣一两百毫秒才开始动。粗糙感主要来自这两件事，不在于哪一段不够花哨。
//
// 现在只有一个空间模型：主页是底座，每个分页都是住在自己入口里的一张卡片。
//   打开 = 入口长成这一页，主页同时以入口为原点往后退、压暗（纵深）；
//   关闭 = 这一页收回它自己的入口，主页回到前面——入口在哪，卡片就回哪；
//   分页之间直达（助手 / 命令面板）= 纵深淡换：旧页后退淡出，新页从近处落定。
//
// 实现：View Transitions。浏览器把切页前后两个画面各拍一张快照，动画只在快照（贴图）上做：
// 分页再重（长会话、液态玻璃、iframe）也不参与逐帧重绘，切页那一帧的渲染也藏在快照后面。
// 几何全部由这里用 WAAPI 驱动伪元素（弹簧离线积分成 linear() 缓动，见 motion.springCurve），
// 不用 UA 默认的交叉淡化；伪元素的静态样式（裁切、铺放、原点）在 app.css 的 html[data-vt] 段。
//
// 兜底：内核不支持 / 系统减弱动效 / 用户关了转场 / 页面在后台——直接切，绝不卡住；
// 任何一次转场 1.8s 内没落幕就强制跳到终态。
import { tick } from 'svelte';
import { ui, prefs, rootScreen } from './state.svelte.js';
import { isPageWindow } from './windowPage.svelte.js';
import { springCurve, NAV_SPRING, EASE, reduced, bezier } from './motion.js';
import { nhIsActive, nhMorph } from './nativeHome.svelte.js';

export const PAGE_NAME = 'bridge-page';
const HERO_NAME = 'bridge-hero';
const HOME_PUSH = 1.08;      // 打开分页时主页朝入口推近的倍率（关闭时从这里退回 1）

// 各分页的根盒（必须是真正产生盒子的元素：dimensio 外包同步就位的 .hx-stage，免得首次懒加载分块未归或 300ms 换真应用时断掉伪元素捕获）
const ROOTS = {
  claude: '.claude-slide',
  studio: '.studio-slide',
  chatgpt: '.cx-host',       // Codex 原生页的根（components/codex/theme.css：position:fixed; inset:0）；旧 iframe 版的 .chatgpt-page 早已不在
  agy: '.agy-page',
  harness: '.hx-stage, .hxroot > .shell, .hx-placeholder',
  antigravity: '.hx-stage, .hxroot > .shell, .hx-placeholder',
  files: '.fd-root:not(.embedded), .ws-root:not(.embedded)',
};
// 入口：主页 Dock（桌面与手机 / 网页一样）是 [data-entry=<key>] .dico；桌面 Dock 再按 aria-label 兜底
const DOCK_LABEL = { claude: 'Claude Code', chatgpt: 'Codex', agy: 'Antigravity', harness: 'dimensio', studio: 'Media Studio' };

const html = () => document.documentElement;
const vp = () => ({ W: innerWidth, H: innerHeight });

// 转场变量（--vt-ox / --vt-oy / --vt-dur / --vt-ease / --vt-f）只给 ::view-transition-* 伪元素用（app.css 的 html[data-vt] 段）。
// 以前写在 <html> 的内联样式上：自定义属性会被全文档继承，设一次、撤一次，页面里每个用了 var() 的元素都得整份重算——
// 12-05 真机轨迹（折叠屏内屏）：一次 1.6–1.9 万个元素、70–120ms，开一页两次、收一页三次，全压在转场起步和落地那几帧。
// 现在写进一张只有一条 html::view-transition { … } 的样式表：伪元素树从它往下继承（group → image-pair → old / new），
// 页面里的元素一个都不用重算。
const liveVars = new Map();
let varSheet = null;
function writeVars() {
  if (!varSheet || !varSheet.isConnected) {
    varSheet = document.createElement('style');
    varSheet.id = 'bridge-vt-vars';
    document.head.appendChild(varSheet);
  }
  const body = [...liveVars].map(([k, v]) => `${k}:${v}`).join(';');
  const text = body ? `html::view-transition{${body}}` : '';
  if (varSheet.textContent !== text) varSheet.textContent = text;
}
function setVars(obj) {
  for (const [k, v] of Object.entries(obj)) liveVars.set(k, String(v));
  writeVars();
}
function clearVars() {
  if (!liveVars.size) return;
  liveVars.clear();
  writeVars();
}
let current = null;          // 正在跑的 ViewTransition
let seq = 0;                 // 代次：新转场一起，旧转场的收尾回调全部作废
let morphAt = 0;             // 当前转场发起时刻，供延后挂载重内容的分页扣除分块加载已耗时间
export function morphElapsed() {
  return ui.morphing && morphAt > 0 ? Math.max(0, performance.now() - morphAt) : 0;
}

export function morphSupported() {
  return typeof document !== 'undefined' && typeof document.startViewTransition === 'function';
}
export function canMorph() {
  return morphSupported() && !reduced() && !prefs.noEnterAnim && !document.hidden;
}

function rectOf(src) {
  if (!src) return null;
  if (typeof src.getBoundingClientRect === 'function') {
    const r = src.getBoundingClientRect();
    return r.width > 1 && r.height > 1 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  }
  if (typeof src.x === 'number' && src.w > 1 && src.h > 1) return { x: src.x, y: src.y, w: src.w, h: src.h };
  return null;
}
function onScreen(r) {
  const { W, H } = vp();
  return !!r && r.x + r.w > 0 && r.y + r.h > 0 && r.x < W && r.y < H;
}
export function pageRoot(key) {
  // 插件应用：应用键 'app:<插件>:<应用>' 的根盒是 components/apps/PluginAppPage 的 <section data-app-page>
  const sel = ROOTS[key] || (String(key).startsWith('app:') ? `[data-app-page="${cssEsc(key)}"]` : null);
  if (!sel) return null;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}
const cssEsc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s));
// 方块的圆角：主页图标多了会改成小方块（Home 的 dense 排法），圆角写在 .tile 的 data-r 上
const radiusOf = (el, dflt) => Number(el?.dataset?.r) || dflt;
// 入口方块 { el, rect, radius }；拿不到（入口被隐藏、从助手 / 命令面板进来）返回 null。
// 手机主页是 [data-entry=<key>] .tile，桌面 Dock 是 [data-entry=<key>] .dico（插件应用只有这两条路；内置的再按 aria-label 兜底）
export function entryOf(key) {
  const k = cssEsc(key === 'antigravity' ? 'harness' : key);
  const tile = document.querySelector(`[data-entry="${k}"] .tile`);
  if (tile) { const rect = rectOf(tile); if (onScreen(rect)) return { el: tile, rect, radius: radiusOf(tile, 30) }; }
  const di = document.querySelector(`[data-entry="${k}"] .dico`);
  if (di) { const rect = rectOf(di); if (onScreen(rect)) return { el: di, rect, radius: radiusOf(di, 12) }; }
  const lab = DOCK_LABEL[key === 'antigravity' ? 'harness' : key];
  const dico = lab && document.querySelector(`button.ditem[aria-label="${lab}"] .dico`);
  if (dico) { const rect = rectOf(dico); if (onScreen(rect)) return { el: dico, rect, radius: 12 }; }
  // 收在「更多」里的入口（主页超过 8 格）：没有自己的方块，就收回「更多」那一格（data-more 列着它收着的键）
  const mo = document.querySelector(`[data-more~="${k}"] .tile, [data-more~="${k}"] .dico`);
  if (mo) { const rect = rectOf(mo); if (onScreen(rect)) return { el: mo, rect, radius: radiusOf(mo, mo.classList.contains('dico') ? 12 : 30) }; }
  return null;
}

// —— 收回落点：这一页不是从 Dock 上的入口长出来的（主页通览里的一行，lib/collab/open.js），返回时收回到那里 ——
// resolver() 在主页排好版之后才被调（那一行此刻可能已经换了位置），回 { el, rect?, radius, bump? } 或 null（回落到 Dock 上的入口）。
// rect 缺省现量 el；bump = 落定时「接住」鼓多大（缺省 1.07，是给方块图标的；一整行那么宽的落点给小一点）。
// 只认一次：收回一次、或这一页又从别处被打开（openPage / switchPage），登记即作废——所以要在调 openPage 之后登记。传 null 撤掉。
const returns = new Map();   // key → resolver
export function setReturnTo(key, resolver) {
  if (typeof resolver === 'function') returns.set(key, resolver);
  else returns.delete(key);
}
function returnOf(key) {
  const fn = returns.get(key);
  if (!fn) return null;
  returns.delete(key);
  try {
    const r = fn();
    if (!r) return null;
    const rect = rectOf(r.rect || r.el);
    return onScreen(rect) ? { el: r.el || null, rect, radius: r.radius ?? 16, bump: r.bump } : null;
  } catch { return null; }
}

// 不扫描整份文档的内联样式。长对话有上万个节点，实际只有转场两端的几个元素需要还原。
const named = new Map();
function nameSnapshot(el, name) {
  if (!named.has(el)) named.set(el, el.style.viewTransitionName);
  el.style.viewTransitionName = name;
}
function clearNames() {
  for (const [el, previous] of named) el.style.viewTransitionName = previous;
  named.clear();
}
// 主页那张静态壁纸 <img> 本身解码好了没有：另开 Image 预解码不保证页面里这个元素首帧就画得出来
// （大图按显示尺寸异步解码，头几帧是空的——转场里就是先一片黑、图再冒出来）。在转场的更新回调里
// 等它（此时画面冻结在旧快照上，不算卡），有封顶。
export async function homeWallpaperReady(cap = 300) {
  const img = document.querySelector('.home .wp-img:not(.wp-fx)');
  if (!img?.decode) return;
  try { await Promise.race([img.decode(), new Promise((r) => setTimeout(r, cap))]); } catch {}
}

// 伪元素动画挂在 <html> 上、按名字指向伪元素：转场结束后它们不会自己消失（fill:'both' 停在终值），
// 下一次转场建出同名伪元素时会被旧终值串味（例如上一次「打开」把 new(root) 压成透明的终值）。
// 所以每一段都记账，收场 / 下一段开场时统一撤掉。
let liveAnims = [];
function dropAnims() {
  for (const a of liveAnims.splice(0)) { try { a.cancel(); } catch {} }
}
function anim(pseudo, frames, opts) {
  try {
    const a = html().animate(frames, { fill: 'both', ...opts, pseudoElement: `::view-transition-${pseudo}` });
    liveAnims.push(a);
    return a;
  } catch { return null; }
}

// 开一次转场。
//   before(ctx)：给【旧画面】里的元素命名（旧快照拍下之前）
//   update()：改状态（可 async），随后等 Svelte 把 DOM 刷完
//   afterUpdate(ctx)：给【新画面】里的元素命名、量新几何（新快照拍下之前）
//   play(ctx)：伪元素就绪后编排动画
// 返回的 promise 在转场结束（或被跳过）时 resolve，任何失败路径都不 reject。
function run(kind, { before, update, afterUpdate, play, vars = {}, spring = null, gesture = false }) {
  const my = ++seq;
  if (current) { try { current.skipTransition(); } catch {} }
  dropAnims();
  clearNames();
  const root = html();
  const sp = springCurve(spring || (kind === 'close' ? NAV_SPRING.close : NAV_SPRING.open));
  vars = { '--vt-dur': sp.duration + 'ms', '--vt-ease': sp.easing, ...vars };
  root.dataset.vt = kind;
  liveVars.clear();   // 上一段被打断时没走到 cleanup：它的变量不带进这一段
  setVars(vars);
  ui.morphing = kind;
  morphAt = performance.now();
  const ctx = { W: innerWidth, H: innerHeight, spring: sp };
  try { before?.(ctx); } catch {}
  let vt;
  try {
    vt = document.startViewTransition(async () => {
      await update();
      await tick();
      try { afterUpdate?.(ctx); } catch {}
    });
  } catch {
    cleanup(my, vars);
    return Promise.resolve(update());
  }
  current = vt;
  vt.ready.then(() => {
    if (my !== seq) return;
    try { play?.(ctx); } catch {}
    // 原生壁纸（lib/nativeHome）：快照里没有壁纸，主页那半的推近 / 压暗由原生用同一条弹簧同步做；原点取此刻的 --vt-ox / --vt-oy
    if ((kind === 'open' || kind === 'close') && nhIsActive()) {
      const px = (k) => parseFloat(liveVars.get(k)) || 0;
      const args = [kind === 'close' && gesture ? 'reset' : kind, px('--vt-ox'), px('--vt-oy'), spring || (kind === 'close' ? NAV_SPRING.close : NAV_SPRING.open)];
      // 等伪元素那一帧真画出去再让原生起步：新画面（分页）头一次栅格化慢时，ready 之后还要过几帧才有动画的第一帧
      const first = liveAnims[0];
      const go = () => { if (my === seq) nhMorph(...args); };
      if (first?.ready) first.ready.then(() => requestAnimationFrame(go), go); else requestAnimationFrame(go);
    }
  }).catch(() => {});
  const done = vt.finished.catch(() => {}).then(() => cleanup(my, vars));
  // 保险：动画不落幕（事件丢失、伪元素没建起来）就强制收场——宁可没有动画，也不许把页面晾住
  const guard = setTimeout(() => { if (my === seq && current === vt) { try { vt.skipTransition(); } catch {} } }, 1800);
  done.then(() => clearTimeout(guard));
  return done;
}
function cleanup(my, vars) {
  if (my !== seq) return;
  current = null;
  ui.homeWarm = false;
  dropAnims();
  const root = html();
  delete root.dataset.vt;
  delete root.dataset.vtPage;
  delete root.dataset.vtGoogle;
  delete root.dataset.vtCodex;
  clearVars();
  clearNames();
  ui.morphing = '';
  morphAt = 0;
}

// —— 打开：入口 → 分页 ——
// from：入口方块（元素或 {x,y,w,h}；缺省按 key 自己找）；radius：它的圆角；
// hero + heroTo：入口里要单独飞过去的图标、分页里它的落点选择器（可选）。
export function openPage(key, { from = null, radius = null, hero = null, heroTo = null, onSwitch = null } = {}) {
  const doSwitch = () => { ui.screen = key; onSwitch?.(); };
  if (ui.screen === key) return Promise.resolve();
  returns.delete(key);   // 重新打开 = 新的来处，上一次登记的收回落点作废
  if (!canMorph()) { doSwitch(); return Promise.resolve(); }
  const ent = from ? { rect: rectOf(from), radius: radius ?? 30 } : entryOf(key);
  const src = ent && onScreen(ent.rect) ? ent.rect : null;
  const r0 = ent?.radius ?? radius ?? 30;
  const { W, H } = vp();
  const ox = src ? src.x + src.w / 2 : W / 2, oy = src ? src.y + src.h / 2 : H / 2;
  let heroOk = false;
  return run('open', {
    vars: { '--vt-ox': ox + 'px', '--vt-oy': oy + 'px' },
    before: () => {
      // 共享元素：入口里的图标单独飞到分页里的同款图标上（Gemini 十字星 → 问候语上方那颗）
      if (hero && heroTo && onScreen(rectOf(hero))) { nameSnapshot(hero, HERO_NAME); heroOk = true; }
    },
    update: doSwitch,
    afterUpdate: (ctx) => {
      const root = pageRoot(key);
      if (root) nameSnapshot(root, PAGE_NAME);
      ctx.page = !!root;
      if (heroOk) {
        const land = root && [...root.querySelectorAll(heroTo)].find((el) => onScreen(rectOf(el)));
        // 没有落点（分页停在对话记录里）：图标不单飞，留在主页快照里跟着退后
        if (land) nameSnapshot(land, HERO_NAME);
        else hero.style.viewTransitionName = '';
      }
    },
    play: ({ spring, page }) => {
      const d = spring.duration;
      const s = src || { x: W * 0.07, y: H * 0.07, w: W * 0.86, h: H * 0.86 };
      if (page) {
        anim(`group(${PAGE_NAME})`, [
          { transform: `translate(${s.x}px, ${s.y}px)`, width: s.w + 'px', height: s.h + 'px', borderRadius: r0 + 'px' },
          { transform: 'translate(0px, 0px)', width: W + 'px', height: H + 'px', borderRadius: '0px' },
        ], { duration: d, easing: spring.easing });
        // 内容随卡片一起浮现：前三成就到不透明，读作「方块本身变成了这一页」，而不是一张图渐显
        anim(`new(${PAGE_NAME})`, [{ opacity: 0 }, { opacity: 1 }], { duration: Math.round(d * 0.3), easing: EASE.fade });
        // 新画面除去分页就只剩底色：藏起来，让退后的主页压暗到黑里而不是灰里
        anim('new(root)', [{ opacity: 0 }, { opacity: 0 }], { duration: d });
      } else {
        // 根盒尚未就位（懒加载分块首开未返回、占位页等）：new(root) 在伪元素栈顶，不动画会第 0 帧直接盖死 old(root)。
        // 改用 clip-path 从入口方块张开整屏并同步浮现，保住一致的打开交互。
        anim('new(root)', [
          { clipPath: `inset(${s.y}px ${W - s.x - s.w}px ${H - s.y - s.h}px ${s.x}px round ${r0}px)`, opacity: 0 },
          { clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 },
        ], { duration: d, easing: spring.easing });
      }
      // 主页朝入口推近、压暗（镜头「飞进」这个入口）：以入口为原点放大——入口本身不动，
      // 卡片就是从这一点长出来的；放大而不是缩小，屏幕四周永远不会露出黑边
      anim('old(root)', [
        { transform: 'scale(1)', opacity: 1 },
        { transform: `scale(${HOME_PUSH})`, opacity: 0.4 },
      ], { duration: d, easing: spring.easing });
    },
  });
}

// —— 关闭：分页 → 入口 ——
// fromRect：手势返回时页面此刻的视觉矩形（已经缩小 / 位移），转场从这里接着走；可传函数（等键盘收完再量）；
// fromRadius：那一刻的圆角。onSwitch：切回主页的同一拍里要复位的本地状态（位移、sliding…）。
export async function closePage(key = ui.screen, { fromRect = null, fromRadius = 0, onSwitch = null } = {}) {
  // 独立分页窗口没有主页可回：留在当前分页即可
  if (isPageWindow()) { onSwitch?.(); return; }
  // 单 agent 模式没有主页可回：根页本身关不掉（返回键到底由 nav 交给原生退后台），
  // 别的页（工作空间等）关掉 = 纵深淡换回根页。
  const base = rootScreen();
  if (base !== 'home') {
    if (ui.screen === base) { onSwitch?.(); return; }
    return switchPage(base, { onSwitch });
  }
  const doSwitch = () => { ui.screen = 'home'; onSwitch?.(); };
  if (ui.screen === 'home') { onSwitch?.(); return; }
  if (!canMorph()) { returns.delete(key); doSwitch(); return; }
  await settleKeyboard(pageRoot(key));
  if (ui.screen === 'home') { onSwitch?.(); return; }
  await warmHome();
  if (ui.screen === 'home') { ui.homeWarm = false; onSwitch?.(); return; }
  const root = pageRoot(key);
  const { W, H } = vp();
  if (typeof fromRect === 'function') fromRect = fromRect();
  const start = fromRect || rectOf(root) || { x: 0, y: 0, w: W, h: H };
  let tgt = null;
  return run('close', {
    gesture: !!fromRect,
    vars: { '--vt-ox': W / 2 + 'px', '--vt-oy': H / 2 + 'px' },
    before: () => { if (root) nameSnapshot(root, PAGE_NAME); },
    update: async () => {
      if (root) root.style.viewTransitionName = '';
      doSwitch();
      await tick();
      await homeWallpaperReady(250);
    },
    afterUpdate: (ctx) => {
      // 新画面（主页）已排好版：量入口方块的落点，主页「回到前面」的原点也放在它上面，
      // 这样主页放大的全程入口都钉在原地，卡片落得准。登记过收回落点（主页通览里的那一行）的先认它
      const ent = returnOf(key) || entryOf(key);
      tgt = ent ? { ...ent.rect, r: ent.radius, el: ent.el, bump: ent.bump || 1.07 } : null;
      if (tgt) setVars({ '--vt-ox': tgt.x + tgt.w / 2 + 'px', '--vt-oy': tgt.y + tgt.h / 2 + 'px' });
      ctx.page = !!root;
      // 快照层在转场期间吃掉所有点击：记下主页各入口的落点，下面「落地前就点下一个」时用
      ctx.tiles = [...document.querySelectorAll('[data-entry]')]
        .map((btn) => {
          const el = btn.querySelector('.tile') || btn.querySelector('.dico');
          return { key: btn.dataset.entry, el, r: rectOf(el), radius: radiusOf(el, el?.classList.contains('dico') ? 12 : 30) };
        })
        .filter((t) => t.r && onScreen(t.r));
    },
    play: ({ spring, page, tiles }) => {
      const d = spring.duration;
      tapThrough(tiles, d);
      // 找不到入口（从助手 / 命令面板开的页、入口被隐藏）：收成屏幕中间一张小卡再化开
      const t = tgt || { x: W * 0.3, y: H * 0.34, w: W * 0.4, h: H * 0.32, r: 28 };
      if (page) {
        anim(`group(${PAGE_NAME})`, [
          { transform: `translate(${start.x}px, ${start.y}px)`, width: start.w + 'px', height: start.h + 'px', borderRadius: fromRadius + 'px' },
          { transform: `translate(${t.x}px, ${t.y}px)`, width: t.w + 'px', height: t.h + 'px', borderRadius: t.r + 'px' },
        ], { duration: d, easing: spring.easing });
        // 页面快照在后半程化开，露出主页快照里入口本来的样子——卡片「落进」方块
        anim(`old(${PAGE_NAME})`, tgt
          ? [{ opacity: 1 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }]
          : [{ opacity: 1 }, { opacity: 0 }],
        { duration: Math.round(d * (tgt ? 0.72 : 0.55)), easing: 'linear' });
        // 入口「接住」卡片：落到的那一刻轻轻鼓一下再回原样（真实主页 DOM 上做，透过化开的卡片看得见）
        try {
          tgt?.el?.animate([
            { transform: 'scale(1)' }, { transform: `scale(${tgt.bump})`, offset: 0.35 }, { transform: 'scale(1)' },
          ], { duration: 420, delay: Math.round(d * 0.42), easing: EASE.std, fill: 'none' });
        } catch {}
      }
      // 主页退回原位、提亮（镜头从入口里退出来）：以入口为原点从推近的位置缩回。
      // 手势返回时主页已经原样露在身后，从原样起步，否则松手那一帧主页会突然跳一下
      anim('new(root)', fromRect
        ? [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(1)', opacity: 1 }]
        : [{ transform: `scale(${HOME_PUSH})`, opacity: 0.4 }, { transform: 'scale(1)', opacity: 1 }],
      { duration: d, easing: spring.easing });
    },
  });
}

// 主页平时 display:none：一露面就要整页重排、重建图层、重新光栅化，玻璃与景深壁纸各补画一帧——真机上这些全压在
// 收回转场的头 200ms，帧帧 25–58ms。先让主页在分页底下（分页不透明、整屏盖着，画面不变）渲染两帧再开转场：
// 返回晚一两帧起步，动画本身不再卡。侧滑返回（claudeSliding）本来就提前露着主页，不用等；有封顶，慢机也不拖。
function warmHome() {
  if (ui.claudeSliding || ui.studioSliding) return Promise.resolve();
  ui.homeWarm = true;
  return new Promise((res) => {
    const t = setTimeout(res, 120);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); res(); }));
  });
}

// 焦点还在要离开的分页里的输入框上：先让它失焦；软键盘真开着的话，等它收完、视口复原再开转场。
// 转场进行中视口尺寸一变（键盘收起），浏览器会直接跳过整段转场——页面「啪」地消失。
// 键盘开没开看视口比「这个朝向见过的最高视口」矮了多少（resizes-content 下键盘会把 innerHeight 顶小）；
// 没开就不等，开着最多等 360ms。
const tallest = { p: 0, l: 0 };
const orient = () => (innerWidth > innerHeight ? 'l' : 'p');
if (typeof window !== 'undefined') {
  const note = () => { const o = orient(); tallest[o] = Math.max(tallest[o], innerHeight); };
  note();
  window.addEventListener('resize', note);
}
function settleKeyboard(root) {
  const ae = document.activeElement;
  if (!ae || !root?.contains(ae) || !(ae.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName))) return Promise.resolve();
  try { ae.blur(); } catch {}
  const vv = window.visualViewport;
  const h = Math.min(innerHeight, vv ? vv.height : innerHeight);
  if (!vv || tallest[orient()] - h < 120) return Promise.resolve();
  return new Promise((res) => {
    let t = 0;
    const done = () => { clearTimeout(t); vv.removeEventListener('resize', onR); res(); };
    // 键盘收起会连着来几次 resize：最后一次之后静 80ms 才算落定
    const onR = () => { clearTimeout(t); t = setTimeout(done, 80); };
    vv.addEventListener('resize', onR);
    t = setTimeout(done, 360);
  });
}

// 收回入口的后半程（卡片已经小了）点主页上的某个入口 = 直接打开它：跳过剩下的收尾、从那一格长出新页。
// 没有这一条的话，最后这 ~250ms 里的点击全被快照层吞掉——「回到主页马上点下一个」要点两次。
// 前半程卡片还盖着大半屏，点到的其实是它，不接。
function tapThrough(tiles, d) {
  if (!tiles?.length) return;
  const vt = current, t0 = performance.now();
  const onDown = (e) => {
    if (current !== vt) { off(); return; }
    if (performance.now() - t0 < d * 0.4) return;
    const hit = tiles.find(({ r }) => e.clientX >= r.x - 6 && e.clientX <= r.x + r.w + 6 && e.clientY >= r.y - 6 && e.clientY <= r.y + r.h + 6);
    if (!hit) return;
    off();
    try { e.preventDefault(); } catch {}
    try { vt.skipTransition(); } catch {}
    // 等跳过落地（DOM 已是主页终态）再开下一段，否则新转场拍到的旧画面是半路的快照
    // 插件应用走 openApp（它还要记下打开上下文、校验应用还在）；pluginApps 静态引用了本文件，这里只能动态引入
    vt.finished.catch(() => {}).then(() => (String(hit.key).startsWith('app:')
      ? import('./pluginApps.svelte.js').then((m) => m.openApp(hit.key, { from: hit.el, radius: hit.radius }))
      : openPage(hit.key, { from: hit.el, radius: hit.radius })));
  };
  const off = () => window.removeEventListener('pointerdown', onDown, true);
  window.addEventListener('pointerdown', onDown, true);
  vt?.finished.catch(() => {}).then(off);
}

// —— 分页 ⇄ 分页（不经主页：助手导航、命令面板）：纵深淡换 ——
export function switchPage(key, { onSwitch = null } = {}) {
  const doSwitch = () => { ui.screen = key; onSwitch?.(); };
  if (ui.screen === key) return Promise.resolve();
  returns.delete(key);   // 从别的分页直达：没有主页上的来处
  if (!canMorph()) { doSwitch(); return Promise.resolve(); }
  const { W, H } = vp();
  return run('switch', {
    vars: { '--vt-ox': W / 2 + 'px', '--vt-oy': H / 2 + 'px' },
    update: doSwitch,
    play: ({ spring }) => {
      anim('old(root)', [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.94)', opacity: 0 }],
        { duration: 200, easing: EASE.accel });
      anim('new(root)', [{ transform: 'scale(1.05)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }],
        { duration: spring.duration, delay: 70, easing: spring.easing });
    },
  });
}

// —— 预测式返回：边缘右滑时页面怎么跟手 ——
// 不再整页 1:1 往右平移（那是「翻回上一页」的语言，而这一页的来处是主页上的入口）：
// 页面随手指缩小、只跟一小段位移、四角长出圆角，身后主页露出来——手感像把卡片捏起来。
// 松手判定完成就把此刻的形态交给 closePage 续走（收回入口），判定取消则弹簧回到 0。
export function backPeek(dragX, W = innerWidth) {
  const p = Math.max(0, Math.min(1, dragX / Math.max(1, W)));
  const e = 1 - (1 - p) * (1 - p);      // 先快后慢：头几十像素就给出明显的形变
  const s = 1 - 0.13 * e;
  const tx = W * 0.15 * e;
  const r = Math.min(28, dragX * 0.8);
  return {
    s, tx, r,
    transform: dragX > 0 ? `translateX(${tx.toFixed(2)}px) scale(${s.toFixed(4)})` : null,
    // clip-path 在元素自身坐标里（变换之前），视觉圆角 = r，故除以 s
    clip: dragX > 0 ? `inset(0 round ${(r / s).toFixed(2)}px)` : null,
  };
}

// —— 统一入口：去某个分页 / 回主页，自动选打开、关闭还是直达 ——
export function goto(key, opts = {}) {
  if (!key || key === ui.screen) return Promise.resolve();
  if (key === 'home') return closePage(ui.screen, opts);
  if (ui.screen === 'home') return openPage(key, opts);
  return switchPage(key, opts);
}

// —— 入口图标「浮现」：从虚到实、微微放大落定（主题换场用）——
// items: [{ el, at }]，at = 该图标开始浮现的时刻（ms，相对动画起点）
function bloom(items) {
  const sp = springCurve(NAV_SPRING.settle);
  for (const { el, at } of items) {
    try {
      el.animate([
        { opacity: 0, transform: 'scale(.8)', filter: 'blur(6px)' },
        { opacity: 1, transform: 'scale(1)', filter: 'blur(0px)' },
      ], { duration: sp.duration, delay: Math.max(0, Math.round(at)), easing: sp.easing, fill: 'backwards' });
    } catch {}
  }
}
// —— 分页明暗换场（Claude 页点标志 / 运行标记）——
// 以前分页里切明暗是「直接改 data-theme」，各元素按自己的 CSS 过渡各变各的：主列、侧栏、输入框、
// 渐隐遮罩时长不一，中途整列发灰、输入框上沿一道硬边色带（11-08 维护者录屏）。现在同主页一套柔边圆波，
// 但按文字密集页调过：
//   · 波从被点的标志铺开，~0.9s，起步快收尾慢；
//   · 羽化带收窄（文字页里羽化带就是新旧两层字叠在一起的地方，越宽重影越长）；
//   · 缩放只给 1%（2% 以上柔边里的字会错位重影）；入夜时旧画面压暗，天亮不压；
//   · 换场期间关掉页面里所有 CSS 过渡（app.css html[data-vt-page]）——新画面直接是终态，不再各变各的；
//   · 被点的标志单独成层：它的彩蛋 / 运行动画每帧只重画自己，不拖着整页快照重绘。
// 连点：新一次从当前状态起波，上一段直接落幕（run 自带）。
// style === 'google'：Material 3 Emphasized 曲线（0.2, 0, 0, 1）+ 640ms 干脆收尾 + 零页面缩放（文字零重影）
// + 更收束的 S 形柔光波前，配合 app.css 里的标志 110ms 干净交叠，呈现原生 Google 系的丝滑亮度漫开质感。
const PAGE_REVEAL = { dur: 900, ease: [0.3, 0.55, 0.18, 1] };
const CODEX_REVEAL = { dur: 560, ease: [0.2, 0.65, 0.28, 1] };
const GOOGLE_REVEAL = { dur: 640, ease: [0.2, 0, 0, 1] };
export function morphPageTheme(originEl, apply, { toLight = true, style = 'default' } = {}) {
  if (!canMorph()) { apply(); return Promise.resolve(); }
  const google = style === 'google';
  const codex = style === 'codex';
  const { W, H } = vp();
  const o = rectOf(originEl);
  const ox = o ? o.x + o.w / 2 : W / 2, oy = o ? o.y + o.h / 2 : H / 2;
  const far = Math.max(Math.hypot(ox, oy), Math.hypot(W - ox, oy), Math.hypot(ox, H - oy), Math.hypot(W - ox, H - oy));
  const feather = codex ? Math.round(Math.min(54, Math.max(26, far * 0.07))) : google
    ? Math.round(Math.min(118, Math.max(56, far * 0.095)))
    : Math.round(Math.min(170, Math.max(96, far * 0.14)));
  const R = far + feather;
  const mark = o && originEl instanceof Element ? originEl : null;
  const root = html();
  root.dataset.vtPage = '';
  if (google) root.dataset.vtGoogle = '';
  else delete root.dataset.vtGoogle;
  if (codex) root.dataset.vtCodex = '';
  else delete root.dataset.vtCodex;
  return run('theme', {
    vars: { '--vt-ox': ox + 'px', '--vt-oy': oy + 'px', '--vt-f': feather + 'px' },
    before: () => { if (mark) nameSnapshot(mark, 'bridge-theme-mark'); },
    update: apply,
    play: () => {
      const cfg = codex ? CODEX_REVEAL : google ? GOOGLE_REVEAL : PAGE_REVEAL;
      const D = cfg.dur;
      const easing = `cubic-bezier(${cfg.ease.join(',')})`;
      anim('new(root)', [{ '--vt-r': '0px' }, { '--vt-r': R + 'px' }], { duration: D, easing });
      if (google) {
        // 零缩放锁死像素网格，文字与细线在波前扫过时完全不抖动、不重影
        anim('old(root)', toLight
          ? [{ filter: 'brightness(1)' }, { filter: 'brightness(1.06)' }]
          : [{ filter: 'brightness(1)' }, { filter: 'brightness(0.88)' }],
        { duration: D, easing });
      } else if (!codex) {
        anim('new(root)', [{ transform: 'scale(1.01)' }, { transform: 'scale(1)' }], { duration: D + 200, easing: EASE.decel });
        anim('old(root)', toLight
          ? [{ transform: 'scale(1)' }, { transform: 'scale(1.01)' }]
          : [{ transform: 'scale(1)', filter: 'brightness(1)' }, { transform: 'scale(1.01)', filter: 'brightness(.6)' }],
        { duration: D, easing });
      }
    },
  });
}

const homeIcons = () => [...document.querySelectorAll('.ditem .dico')]
  .map((el) => ({ el, r: rectOf(el) })).filter((o) => o.r && onScreen(o.r));

// —— 切换服务器：整个画面收进中央方块 ——
// 新画面是转场封面（lib/serverSwitch.js：预载同款方块 + 光晕 + 名字），旧画面边缩小边被裁成方块窗、最后在方块里化开，
// 像这台服务器的界面被收回成一块砖；重载后封面化开，露出开机入场的标记，接着照常入场（components/BootGate.svelte）。
// 主页上的「THE BRIDGE」标题作为共享元素从左上飞回方块中央（封面里那一份），接着在封面里化开换成新品牌。
const SERVER_SPRING = { stiffness: 190, damping: 25 };
export function serverCollapse({ apply }) {
  const { W, H } = vp();
  const cx = W / 2, cy = H / 2, R = 34, S = 0.56;
  let brand = null;
  return run('server', {
    spring: SERVER_SPRING,
    vars: { '--vt-ox': cx + 'px', '--vt-oy': cy + 'px' },
    before: () => {
      brand = document.querySelector('.brand.show');
      if (brand) nameSnapshot(brand, 'bridge-brand');
    },
    update: async () => {
      if (brand) brand.style.viewTransitionName = '';
      await apply();
    },
    afterUpdate: () => {
      const nb = brand && document.querySelector('#sw-cover .sw-brand');
      if (nb) nameSnapshot(nb, 'bridge-brand');
    },
    play: ({ spring }) => {
      const d = spring.duration;
      // 裁切在缩放之前生效：快照坐标里取 148/S 见方的窗，缩到 S 倍后屏幕上正好盖住封面方块
      const hw = 74 / S;
      anim('old(root)', [
        { clipPath: 'inset(0px 0px 0px 0px round 0px)', transform: 'scale(1)' },
        { clipPath: `inset(${cy - hw}px ${W - cx - hw}px ${H - cy - hw}px ${cx - hw}px round ${R / S}px)`, transform: `scale(${S})` },
      ], { duration: d, easing: spring.easing });
      anim('old(root)', [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: d * 0.92, easing: EASE.fade });
      // 封面本身（新画面）从微微后退处落定，光晕与名字跟着浮上来
      anim('new(root)', [{ transform: 'scale(1.05)' }, { transform: 'scale(1)' }], { duration: d, easing: EASE.decel });
    },
  });
}

// —— 明暗通用壁纸的换场（月桥，lib/dualWallpaper.js）——
// 壁纸自己在演黄昏 / 黎明（约 3 秒）；天色过半的那一刻主页的图标、标题、玻璃换成另一套。这里只管那一下：
// 新画面在旧快照上淡入 ~380ms。新画面是活的，壁纸在里面照常往下演；旧快照里那一帧壁纸随之淡掉，天色变得慢，看不出叠影。
export function morphDusk(apply) {
  if (!canMorph()) { apply(); return Promise.resolve(); }
  return run('dusk', {
    update: apply,
    play: () => { anim('new(root)', [{ opacity: 0 }, { opacity: 1 }], { duration: 380, easing: EASE.fade }); },
  });
}

// —— 主页明暗换场（点 THE BRIDGE）——
// 新主题从标题那一点以柔边圆波铺开（暗→明像天光漫开，明→暗像夜色合拢）：
//   · 波前起步快、收尾慢——点下去的一瞬间标题周围就换了天色，最远的角落慢慢收完；
//   · 新画面边铺边从 1.045 落定到 1，旧画面同时朝外推远 3%：波前两侧一收一放，纵深出来了；
//   · 入夜时旧画面先暗下去（黄昏），天亮时不压（暗场压了也看不出）；
//   · 入口图标按离标题的远近，在波前扫到自己的那一刻逐个浮现（从虚到实、微微放大落定）。
// 整段 ~1.05s，一个焦点。apply()：同步切换状态的函数（setHomeMode）；prepare()：可选预备
// （解码新壁纸），在拍旧快照之前等完（封顶 900ms，拿不到图也照样换）。
const REVEAL = { dur: 1050, ease: [0.3, 0.55, 0.18, 1] };
export async function morphTheme(originEl, apply, { prepare = null, toLight = true } = {}) {
  if (!canMorph()) { apply(); return; }
  if (prepare) { try { await Promise.race([prepare(), new Promise((r) => setTimeout(r, 900))]); } catch {} }
  const { W, H } = vp();
  const o = rectOf(originEl);
  const ox = o ? o.x + Math.min(o.w, 60) / 2 : 40, oy = o ? o.y + o.h / 2 : 40;
  const far = Math.max(Math.hypot(ox, oy), Math.hypot(W - ox, oy), Math.hypot(ox, H - oy), Math.hypot(W - ox, H - oy));
  const feather = Math.round(Math.min(300, Math.max(150, far * 0.24)));
  const R = far + feather;
  const ease = bezier(...REVEAL.ease);
  await run('theme', {
    vars: { '--vt-ox': ox + 'px', '--vt-oy': oy + 'px', '--vt-f': feather + 'px' },
    update: apply,
    afterUpdate: (ctx) => {
      // 新画面里的入口图标（手机四宫格 / 桌面 Dock），记下各自离标题多远
      ctx.icons = homeIcons().map(({ el, r }) => ({ el, d: Math.hypot(r.x + r.w / 2 - ox, r.y + r.h / 2 - oy) }));
    },
    play: (ctx) => {
      const D = REVEAL.dur;
      const easing = `cubic-bezier(${REVEAL.ease.join(',')})`;
      anim('new(root)', [{ '--vt-r': '0px' }, { '--vt-r': R + 'px' }], { duration: D, easing });
      anim('new(root)', [{ transform: 'scale(1.045)' }, { transform: 'scale(1)' }], { duration: D + 200, easing: EASE.decel });
      // 旧画面朝外推远（以标题为原点放大——缩小会在右下露出黑边）；入夜时先暗下去
      anim('old(root)', toLight
        ? [{ transform: 'scale(1)' }, { transform: 'scale(1.03)' }]
        : [{ transform: 'scale(1)', filter: 'brightness(1)' }, { transform: 'scale(1.03)', filter: 'brightness(.5)' }],
      { duration: D, easing });
      // 图标：波前（实心区外沿）扫到它的时刻浮现
      bloom((ctx.icons || []).map(({ el, d }) => {
        let t = 1;
        for (let i = 0; i <= 80; i++) { const tt = i / 80; if (R * ease(tt) - feather * 0.55 >= d) { t = tt; break; } }
        return { el, at: t * D };
      }));
    },
  });
}
