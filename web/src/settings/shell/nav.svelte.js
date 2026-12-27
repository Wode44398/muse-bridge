// 外壳的导航：走过的每一层、推入与返回、直达、一步收起、桌面客户端的后退前进。画在 ../SettingsShell.svelte。
// 每一层自己带一根弹簧 s：1 就位，0 走了。手机上是横向推入，宽屏上是内容淡入淡出；手指直接拨它，途中改主意从当前位置掉头。
// 退掉的那一层先记成 out、不再算在轨迹里，走完才真的去掉：返回可以连着按，不用等上一次的动画。
import { untrack } from 'svelte';
import { inAndroidApp } from '../../lib/pluginPanels.svelte.js';
import { extensionsNav } from '../../lib/extensionsNav.svelte.js';
import { pageGrantsNav } from '../../lib/pageGrantsNav.svelte.js';
import { openServerAdmin } from '../../lib/serverAdmin.svelte.js';
import { openExternalUrl } from '../../lib/pluginUi.svelte.js';
import { formatLoc, parseLoc, samePage } from '../core/loc.js';
import { aliasOf, land, locState, pageState, toOld } from '../core/target.js';
import { text } from '../core/resolve.js';
import { chain, newHistory, pop as popTrail, push as pushTrail, record, travel as step } from '../core/trail.js';
import { env } from '../context.svelte.js';
import { cellOf } from '../adapters/index.js';
import { leave } from '../guard.js';
import { openPluginNative } from '../plugin.js';
import { act } from '../write.svelte.js';
import { GONE, INK, LAY, PULL, PUSH, Spring, TEXT } from '../ui.js';

/** @typedef {import('../manifest/types').Loc} Loc */
/** @typedef {import('../manifest/types').At} At */
/** @typedef {{ key: number, loc: Loc, s: any, pick?: { row: any, at?: At }, out?: boolean, late?: boolean, fly?: boolean, hush?: any }} Layer  fly：正从分页扇变过来、变回去（flight.svelte.js），这一段不横着推；hush：变到一半去了别的页，停在原处淡掉的那根弹簧；pick：触屏上推入的选择页，借用它底下那一页的位置；late：直达时补在底下的上级，等上面那层到位了才画，不然会从旁边露出来 */

/**
 * 外面给的名字落到哪里。old 有值：那一页还没搬，写的是它在旧外壳里的位置。
 * @param {string | null | undefined} name
 */
export function place(name) {
  const r = land(env, aliasOf(env, name, extensionsNav));
  const old = r.loc && env.page(r.loc.page)?.legacy ? toOld(env, r.loc) : null;
  return { ...r, old };
}
export const isAdminPlace = (old) => !!old && old.startsWith('admin:');
/** 服务器管理是不透明的整页，自己登记返回层：直接叠在上面，关掉就回到底下原来那一页 @param {string} old */
export function openAdminPlace(old) {
  const [page, section] = old.slice('admin:'.length).split('/');
  openServerAdmin(page, section);
}

/**
 * @param {{ width: () => number, wide: () => boolean, quit: () => void, openOld: (old: string) => void, flyBack?: (loc: Loc) => boolean }} host
 *   flyBack：退掉这一页时能不能变回首页的扇子；quit：根页再退就关设置；openOld：换成旧外壳，未保存的改动由它先问
 */
export function createNav(host) {
  let seq = 0;
  /** @type {Layer[]} */
  let layers = $state.raw([]);
  let held = $state(false);       // 手指正拨着
  let sheet = $state.raw(/** @type {{ name: string, title: string, arg?: string, width?: number } | null} */ (null));
  let hit = $state.raw(/** @type {{ loc: Loc, row: string, n: number } | null} */ (null));
  let landed = 0;                 // 处理过的最后一次高亮：同一次目标只滚、只亮一回，再回到这一页时不动
  let pending = $state.raw(/** @type {{ name: string, loc: Loc } | null} */ (null));
  let landing = false;
  const live = $derived(layers.filter((l) => !l.out));
  const trail = $derived(live.filter((l) => !l.pick).map((l) => l.loc));
  // 正推进来、还没到九成：这时不接新的推入，手快点了两下不会进两层
  const busy = $derived(held || (!host.wide() && live.some((l) => l.s.to === 1 && l.s.v < .9)));
  const moving = $derived(held || layers.some((l) => l.out || l.s.v !== l.s.to));
  let hist = $state.raw(newHistory([]));

  /** 动画不等了，直接到位：正退出去的当场去掉，不能留在原处 */
  const settle = () => { held = false; const last = live.at(-1); for (const l of layers) l.s.jump(l.out || (host.wide() && l !== last) ? 0 : 1); if (layers.some((l) => l.out || l.late || l.fly)) layers = live.map(({ late, fly, ...l }) => l); };
  const left = (/** @type {Layer} */ l) => !!l.out && (l.hush || l.s).v < .004, there = (/** @type {Layer} */ l) => !!l.fly && !l.out && !held && l.s.to === 1 && l.s.v > .9995;
  /** 走完了的去掉，到位了的把底下补的上级放出来、从扇子变过来的收尾 */
  let sweeping = 0;
  function sweep() {
    if (sweeping) return;
    const f = () => {
      sweeping = 0;
      const still = layers.some((l) => !l.out && l.s.to === 1 && l.s.v < .998);
      if (layers.some((l) => left(l) || there(l)) || (!still && layers.some((l) => l.late && !l.out))) layers = layers.filter((l) => !left(l)).map((l) => ((l.late && !still) || there(l) ? { ...l, late: l.late && still, fly: l.fly && !there(l) } : l));
      if (layers.some((l) => l.out || l.late || l.fly)) sweeping = requestAnimationFrame(f);
    };
    sweeping = requestAnimationFrame(f);
  }
  /** 宽屏一次只看得见最上面一层：旧的先淡出，新的晚一步淡入（手机上被盖住的留在原处，由盖它的那层推着走） */
  function aim() {
    if (!host.wide()) return;
    const last = live.at(-1);
    for (const l of live) { if (l === last && l.s.to !== 1) l.s.set(1, l.fly ? { o: LAY } : { o: TEXT, delay: 140 }); else if (l !== last && l.s.to !== 0) l.s.set(0, { o: GONE }); }
  }
  /** 等最上面那层差不多到位再做：高亮在半路上亮，看的人注意不到 @param {Layer | undefined} l */
  function onceThere(l, fn) { const f = () => { if (!l || live.at(-1)?.key !== l.key) return; if (l.s.v > .9) fn(); else requestAnimationFrame(f); }; f(); }
  const top = () => trail.at(-1);
  const bases = () => live.filter((l) => !l.pick);
  /** 换成 next 以后，从第几层起不是原来那一层 @param {Loc[]} next */
  const fork = (next) => { const old = bases(); let i = 0; while (i < next.length && samePage(old[i]?.loc, next[i])) i++; return i; };
  /** 要换成这条轨迹：只问会被退掉的那几层，留着的不问 @param {Loc[]} next */
  const ask = (next) => {
    const old = bases(), n = fork(next), keys = old.slice(n).map((l) => l.key);
    if (n && (next[n - 1].tab || '') !== (old[n - 1].loc.tab || '')) keys.push(old[n - 1].key);   // 后退、前进到同一页的另一个标签
    return leave('page', keys);
  };

  /** 退掉它时变回扇子：正变着的接着变；停稳了的，看首页那边接不接得住 @param {Layer} l */
  const flies = (l) => !l.pick && !l.hush && (!!l.fly || (l.s.v > .98 && !!host.flyBack?.(l.loc)));
  /** 变到一半，宽屏上又点了别的页：停在原处，和扇子一起淡掉 @param {Layer} l @returns {Layer} */
  const hushed = (l) => { if (l.hush) return l; l.s.jump(l.s.v); const hush = new Spring(1, GONE); hush.set(0); return { ...l, out: true, hush }; };

  /**
   * 换成这条轨迹。前面相同的几层留着原来的键，它们的滚动、草稿、焦点都不动。
   * move：要不要动画（宽屏一律淡入淡出，手机只有自己点进去、退出来的才滑）
   * fly：从分页扇点进来的，最上面那一层由扇面变过来
   * @param {Loc[]} next @param {{ quiet?: boolean, move?: boolean, fly?: boolean }} [o]
   */
  function setTrail(next, { quiet = false, move = host.wide(), fly = false } = {}) {
    const old = bases(), n = fork(next), was = live.at(-1), keep = old.slice(0, n).map((l, i) => (l.loc === next[i] ? l : { ...l, loc: next[i] }));
    const add = next.slice(n).map((loc, i, a) => { const last = i === a.length - 1; return { key: ++seq, loc, s: new Spring(move && last ? 0 : 1, PUSH), late: move && !last && !host.wide(), ...(fly && move && last ? { fly } : {}) }; });
    // 被换掉的只有最上面那层看得见，它走着出去；底下的直接去掉
    const drop = move && was && !keep.some((l) => l.key === was.key) ? was : null, home = !next.length && !!drop && old.length === 1 && flies(drop);
    const gone = !drop ? null : drop.fly && !home && host.wide() ? hushed(drop) : { ...drop, out: true, late: false, fly: home };
    const rest = (/** @type {Layer} */ l) => (l.fly && next.length && host.wide() ? hushed(l) : l), stay = (/** @type {Layer} */ l) => { if (!l.fly || !add.length || !host.wide()) return l; l.s.jump(1); return { ...l, fly: false }; };
    layers = [...keep.map(stay), ...layers.filter((l) => l.out).map(rest), ...(gone ? [gone] : []), ...add];
    if (gone && !gone.hush) gone.s.set(0, { o: home ? INK : host.wide() ? GONE : PULL });
    if (host.wide()) { if (move) aim(); else settle(); } else if (move && add.length) add.at(-1)?.s.set(1, { o: fly ? LAY : PUSH });
    if (gone || add.some((l) => l.late || l.fly)) sweep();
    if (!quiet) hist = record(hist, next);
  }
  function light(loc) { if (loc?.row) hit = { loc, row: loc.row, n: (hit?.n || 0) + 1 }; }

  /** 没搬的、只是一行的、要交给原生的，不进轨迹。回真表示已经处理了 @param {Loc} loc @param {At} [at] */
  function elsewhere(loc, at) {
    const page = env.page(loc.page);
    if (loc.page === 'plugins/panel' && loc.arg && openPluginNative(loc.arg)) return true;
    if (page?.legacy) {
      const old = toOld(env, loc);
      if (isAdminPlace(old)) openAdminPlace(/** @type {string} */ (old));
      else if (old) host.openOld(formatLoc(loc));   // 给新地址：带着要停到哪一节
      return true;
    }
    if (page?.go) { follow(page.go, at); return true; }
    return false;
  }

  /** 从行往里走一层 @param {Loc} loc */
  function push(loc) {
    if (busy || elsewhere(loc)) return;
    const was = trail.length, next = pushTrail(trail, loc);
    if (next.length === was && loc.tab && loc.tab !== top()?.tab) { tab(loc.tab).then(() => light(loc)); return; }   // 同一页的另一个标签：换标签要先问
    landing = false;   // 往里走了，返回就该一层层退
    setTrail(next, { move: true });
    if (next.length > was) onceThere(live.at(-1), () => light(loc)); else light(loc);
  }
  /** 从根页、搜索结果、面包屑以外的地方去某一页：照上级补全，换掉整条轨迹。fly：点的是分页扇 @param {Loc} loc @param {{ fly?: boolean }} [o] */
  async function go(loc, { fly = false } = {}) {
    if (busy || elsewhere(loc)) return;
    if (host.wide() && live.length === 1 && samePage(top(), loc) && !loc.row && !loc.tab) return;
    const c = chain(loc, env.page, (p) => pageState(env, p));
    if (!(await ask(c.trail))) return;
    if (c.wait) pending = { name: formatLoc(loc), loc };
    landing = false;
    setTrail(c.trail, { move: true, fly: fly && !live.length && c.trail.length === 1 });
    if (live.length) onceThere(live.at(-1), () => light(loc));
  }
  /** 清单里的去处 @param {import('../manifest/types').Go} to @param {At} [at] @param {{ push?: boolean, how?: import('../write.svelte.js').How }} [o] */
  async function follow(to, at, o = {}) {
    if ('page' in to) { if (o.push === false) go(to); else push(to); }
    else if ('sheet' in to) sheet = { name: to.sheet, title: text(to.title, env.cx, at), arg: to.arg ?? at?.arg, width: to.width };
    else if ('url' in to) { const u = cellOf(to.url, at)?.value; if (u) openExternalUrl(String(u)); }
    else { const r = await act(to.act, at, o.how); if (r?.go) push(r.go); }
  }

  /** 触屏上的选择页 @param {any} row @param {At} [at] */
  function pick(row, at) {
    if (busy) return;
    const l = { key: ++seq, loc: top() || { page: '' }, pick: { row, at }, s: new Spring(0, PUSH) };
    layers = [...layers, l];
    if (host.wide()) aim(); else l.s.set(1, { o: PUSH });
  }

  /** 最上面那层走出去。手势松手时弹簧已经带着手指的速度往外走了，这里不再推它 */
  function leaveTop(pushed = true) {
    const l = live.at(-1);
    if (!l) return;
    const fly = live.length === 1 && flies(l);
    layers = layers.map((x) => (x === l ? { ...l, out: true, fly } : x));
    if (pushed) l.s.set(0, { o: fly ? INK : host.wide() ? GONE : PULL });
    if (!l.pick) hist = record(hist, bases().map((x) => x.loc));
    pending = null;
    aim(); sweep();
  }
  /** 手指从左缘开始往外拨：能变回扇子的，从这一刻起就变着走 @param {Layer} l */
  function lift(l) { held = true; const x = layers.find((y) => y.key === l.key); if (!x || live.length !== 1 || !flies(x)) return; if (!x.fly) { layers = layers.map((y) => (y === x ? { ...x, fly: true } : y)); sweep(); } x.s.o = INK; }
  /** 正变回扇子的那一家又被点了：从当前的样子掉头 @param {Layer} l */
  function turn(l) { if (live.length || !l.fly || l.hush) return; layers = layers.map((x) => (x.key === l.key ? { ...x, out: false } : x)); l.s.set(1, { o: LAY }); hist = record(hist, [l.loc]); sweep(); }
  /** 退一步。推进来的半路上也能退，从当前位置折回去；连着按两下就退两层。landing：从应用页直达进来的，这一下直接关设置，回到发起的地方 */
  async function pop() {
    if (live.at(-1)?.pick) { leaveTop(); return; }
    const r = popTrail(trail, { wide: host.wide(), landing });
    if (r.close) { host.quit(); return; }
    if (!(await ask(r.trail))) return;
    leaveTop();
  }
  /** 回首页（宽屏左栏顶上的「设置」） */
  async function home() { if (live.length && await ask([])) { landing = false; pending = null; setTrail([]); } }
  /** 换标签：原来那个标签里的面板会卸掉，草稿跟着组件走的要先问 */
  async function tab(id) {
    const l = top(), key = bases().at(-1)?.key;
    if (!l || l.tab === id || !(await leave('page', [key]))) return;
    if (bases().at(-1)?.key === key) setTrail([...trail.slice(0, -1), { ...l, tab: id, row: undefined }]);
  }
  async function travel(/** @type {-1 | 1} */ d) {
    const h = step(hist, d);
    if (!h || !(await ask(h.list[h.i]))) return;
    hist = h;
    setTrail(h.list[h.i], { quiet: true });
  }

  /** 从外面来的：直达、开着时又来一次。first 是外壳刚挂上，不演推入 @param {string | null} name @param {boolean} [first] */
  function arrive(name, first = false) {
    const r = place(name);
    const direct = (name === 'extensions' && extensionsNav.landing) || (name === 'page-grants' && pageGrantsNav.landing);
    extensionsNav.landing = false; pageGrantsNav.landing = false;
    if (r.loc?.page === 'plugins/panel' && r.loc.arg && openPluginNative(r.loc.arg)) return;
    if (isAdminPlace(r.old)) { openAdminPlace(/** @type {string} */ (r.old)); return; }
    if (r.old) { host.openOld(name && !parseLoc(name) ? name : formatLoc(/** @type {Loc} */ (r.loc))); return; }
    if (!r.loc) { if (name && !first && trail.length) ask([]).then((ok) => { if (ok) { settle(); setTrail([]); } }); return; }
    if (samePage(top(), r.loc)) { const to = r.loc; Promise.resolve(to.tab ? tab(to.tab) : 0).then(() => light(to)); return; }
    const loc = r.loc, c = chain(loc, env.page, (p) => pageState(env, p));
    const enter = () => {
      settle(); landing = direct; sheet = null;   // 弹层是原来那一页的，不跟着到新的一页
      pending = r.wait || c.wait ? { name: String(name), loc } : null;
      setTrail(c.trail, { move: !first && host.wide() }); light(loc);
    };
    if (first) enter(); else ask(c.trail).then((ok) => { if (ok) enter(); });
  }

  // 条件还不知道时先停在那一页等；定了再算一次：确实没有就退到看得见的上级，上级晚到就补进面包屑
  $effect(() => {
    const p = pending;
    if (!p) return;
    const r = place(p.name), loc = r.loc;
    const c = loc && !r.old ? chain(loc, env.page, (x) => pageState(env, x)) : null;
    untrack(() => {
      if (!samePage(top(), p.loc)) { pending = null; return; }   // 人已经走开了
      if (r.old) { pending = null; if (isAdminPlace(r.old)) { setTrail([]); openAdminPlace(r.old); } else host.openOld(formatLoc(/** @type {Loc} */ (loc))); return; }
      if (!loc || !c) { pending = null; setTrail([]); return; }
      if (c.trail.length !== trail.length || !samePage(loc, p.loc)) setTrail(c.trail);
      if (!r.wait && !c.wait) pending = null;
      else if (!samePage(loc, p.loc)) pending = { name: formatLoc(loc), loc };
    });
  });
  // 开着时没了（退出登录、功能被关、那台设备被移除）：退回看得见的上级
  const gone = $derived.by(() => { const l = trail.at(-1); return !pending && !!l && locState(env, l) === false; });
  $effect(() => {
    if (!gone) return;
    untrack(() => { const l = top(); if (!l) return; settle(); sheet = null; const r = land(env, { to: formatLoc(l) }); setTrail(r.loc && !env.page(r.loc.page)?.legacy ? chain(r.loc, env.page, (p) => pageState(env, p)).trail : []); });
  });

  return {
    get layers() { return layers; }, get trail() { return trail; }, get here() { return trail.at(-1); },
    /** 还在轨迹里的几层；layers 另含正走出去的 */ get live() { return live; }, get busy() { return busy; }, get moving() { return moving; }, set held(v) { held = v; },
    get hit() { return hit; }, /** 这一次的目标还没处理过就领走 @param {number} n */ claim(n) { if (n <= landed) return false; landed = n; return true; },
    get picking() { return !!live.at(-1)?.pick; }, get topKey() { return live.at(-1)?.key; }, get waiting() { return !!pending; },
    get sheet() { return sheet; }, closeSheet() { sheet = null; },
    get canBack() { return hist.i > 0; }, get canForward() { return hist.i < hist.list.length - 1; },
    get native() { return inAndroidApp(); },
    push, go, follow, pick, pop, home, tab, travel, arrive, leaveTop, lift, turn, settle,
  };
}
