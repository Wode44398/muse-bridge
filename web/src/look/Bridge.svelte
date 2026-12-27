<script>
  // 整座桥。两岸之间是一个总量，一孔是一家，跨度是分到的量；石头数得清，水纹是用了几成，点线是还没分出去的。
  // 成员桥、账号桥、概况的三孔都是它：给什么属性画什么，自己不取数、不计时。
  //   · 窄到认不出的几孔并成「其他 N 个」（min），zoom 打开时整座桥放大到那几位；
  //   · 打开一孔是镜头推近（sel + cam 0 到 1），cam 由外面推，手机的返回手势可以直接拨它；
  //   · 待处理的事立在它那一孔的桥面上（notes，宽版）；手机上按住左右滑，指下的小孔放大到看得清。
  // 长度一律存「占两岸之间的几成」：换资源时单位不变，第一帧不会跳。
  import { tick, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { t } from '../lib/i18n.js';
  import Act from './Act.svelte';
  import Arch from './Arch.svelte';
  import Mark, { FIT, FOOT } from './Mark.svelte';
  import { MIN, plan, poles, weave } from './bridge.js';
  import { useLook, usePage } from './context.svelte.js';
  import { CAMBER, CLEAR, GAP, GAP1, HOT, LW, SLIM, THICK, THICK1, fisheye, half, reading, road, vault } from './geom.js';
  import { hover } from './gesture.js';
  import { textWidth } from './measure.js';
  import { DROP, DUR, FOLLOW, HOLD, INK, LAY, NOW, PUSH, SNAP, SOFT, SPRING, Spring, WALK, WATER, clamp, lerp, reduced, settled } from './motion.svelte.js';
  import { STATE, stateText, toneOf } from './states.js';

  /**
   * ── 数据 ──
   * items：[{ id, name, st, w, u, n, laid, bare, foot, tip, from }]，空着的字段不给
   *   w 分到多少，决定跨度；st 十二种状态之一（states.js）；n 几块石头，不给按 w / stone 算；
   *   u 用了几成 0 到 1：0 是没在消耗（月亮外圈照画、写 0%），读不到或没在运行给 null（整轮月亮撤掉），两样不能混；
   *   laid 正在启动时码到几成；bare 没设上限（画成一道没有石缝的细弧）；foot 倒影底下的第二行字（names='under' 时）；
   *   tip 指着小孔时名字下面那行字，不给写 dims(w)；from 接着用哪一孔的弹簧（邀请草稿变成新成员）
   * seq 桥上的先后，[id]，用 camber() 算；不给按 items 的次序
   * total（0）两岸之间一共多少，0＝就是各家之和；each（0）空出来的地方按多少一份画空拱；stone（1）一块石头是多少
   * notes：[{ id, sev 或 tone, short, act, busy }] 待处理的事，id 是那一孔；宽版立引出线，手机上另放 Todo
   * riders：[{ id, agent, at, title }] 桥面上走着的对话，at 用 along(进行了几秒) 算
   * dims(w) => 字：给了就在桥下画尺寸线；capText 各家之和超过总量时，线上那道总量刻度写什么；left：{ n, unit, text } 余量那几个字
   * loading 还没读到：只有水面线（names='under' 时名字照写，所以 items 也要给）；stale 只有旧数据：水退掉、石头变空心
   * ── 版面 ──
   * W、pad、Y、hd：右栏多宽、页边、水面线、页头离顶。放在 Page 里就不用给，和页一样；hd 用来让引出线的字不压到页头，要自己定给 clearTop(左缘) => y
   * cap（[125, 53]，宽版与手机）拱最高画到多少，再宽就改平拱；几孔一样大、要画成半圆的给 null
   * min 窄到多少并进「其他」，默认只在有 total 时并；keep：[id] 不许并的（有 notes 的本来就不并）；rest「其他 N 个」要换成的字
   * names（true）名字写在桥面上；'under' 写在倒影底下，带 foot 那一行；false 不写。label 整张图给读屏念的名字；height（可绑定）整块多高
   * line（true）：水面线由图画；宽屏的设置里水面在外面升降，线由 Shore 画，这里给 false
   * intro 手机上第一次进来，游标自己从左岸走到最大的一孔
   * ── 镜头 ──
   * sel + cam（0 到 1）打开哪一孔、推近了多少；zoom 放大到「其他」那几位
   * focus：{ x, R, h, line } 推近后那一孔的圆心、半径、整块多高；line 在水面下多远画一条尺寸线，中间空出 124 放步进
   * lens：{ ratio, n, u, scale, text, word, tone, size } 推近后那一孔另画成什么（回看某一刻、改配额的草稿）：
   *   ratio 半径乘几、n 几块石头、u 用了几成（不给就是此刻的，再乘 scale）、text 换掉百分数、word 给了就写字不写数、size 字号
   * ── 事件与插槽 ──
   * hot（可绑定）指着哪一孔的 id 或 'rest'，和名单一起亮；hotRider（可绑定）指着哪一轮对话，只淡掉别的对话；match(item) 搜索时，不符合的变淡
   * onopen(id) 打开一孔；onrest() 点「其他」；onact(id) 引出线上的动作；onrider(id) 点对话，不给就不是按钮
   * behind(g)、front(g)：推近后画在拱后面（svg 里）、盖在图上面的东西，g = { x1, Y, R, cx, pad, slip, hi, bay }
   */
  let {
    items, seq = null, total = 0, each = 0, stone = 1, W: wIn = undefined, pad: pad0 = undefined, Y: y0 = undefined, hd: hd0 = undefined, cap = [125, 53], min = undefined, keep = [],
    sel = null, cam = 0, focus = null, lens = null, zoom = false, stale = false, loading = false, hot = $bindable(null), hotRider = $bindable(null), match = null,
    notes = [], clearTop = undefined, riders = [], rest = undefined, names = true, dims = null, capText = '', left = null, line = true, intro: first = false,
    label = '', behind = null, front = null, height = $bindable(0), onopen = undefined, onrest = undefined, onact = undefined, onrider = undefined,
  } = $props();
  const lk = useLook(), pg = usePage(), uid = $props.id();
  const phone = $derived(lk.phone), ph = $derived(phone ? 1 : 0), W = $derived(wIn ?? pg.W), pad = $derived(pad0 ?? pg.pad ?? (phone ? 20 : 40)), Y = $derived(y0 ?? pg.Y ?? (phone ? 292 : 318)), hd = $derived(hd0 ?? pg.hd ?? 28), low = $derived(names === 'under'), S = $derived(Math.max(1, W - pad * 2));
  const clear = $derived(CLEAR[ph]), slim = $derived(SLIM[ph]), CAP = $derived(cap?.[ph] ?? Infinity), CAPR = $derived(phone ? 24 : 46), R1 = $derived(focus?.R ?? (phone ? 76 : 140)), X1 = $derived(focus?.x ?? W - pad - R1);

  // ── 谁单独一孔 ── 有待处理事项的不并。走掉的几位先当成零，收窄到看不见才撤
  let ghosts = $state.raw([]), before = [], order0 = [];
  const all = $derived([...items, ...ghosts]), base0 = $derived(seq ?? items.map((i) => i.id)), order = $derived(ghosts.length ? weave(base0, order0, ghosts.map((g) => g.id)) : base0);
  const kept = $derived(new Set([...keep, ...notes.map((n) => n.id)]));
  const P = $derived(plan(all, order, 'w', total, { S, min: min ?? (total ? MIN[ph] : 0), weight: (i) => i.w, keep: (i) => kept.has(i.id) }));
  const inRest = (id) => !!P.at.get(id)?.rest, byId = $derived(new Map(all.map((i) => [i.id, i])));

  // ── 每一孔的弹簧 ──
  const fine = { ...SOFT, eps: .0001 }, DIM = { ...PUSH, eps: .004 };
  const mk = () => ({ x: new Spring(0, fine), w: new Spring(0, fine), g: new Spring(1, SPRING.crisp), n: new Spring(1, { ...SOFT, eps: .01 }), u: new Spring(0, WATER), m: new Spring(0, SPRING.glide), s: new Spring(0, INK), l: new Spring(0, DROP), k: new Spring(0, DROP), ka: new Spring(0, SPRING.crisp), nm: new Spring(1, SPRING.crisp), dm: new Spring(1, DIM), lay: new Spring(1, LAY), tone: '' });
  const sp = {}, free = { x: new Spring(0, fine), d: new Spring(.1, fine) }, capX = new Spring(1, fine), capA = new Spring(0, SPRING.crisp);
  const RS = { dm: new Spring(1, DIM), r: new Spring(46, { ...SOFT, eps: .05 }), x: new Spring(1, fine), w: new Spring(0, fine), g: new Spring(0, SPRING.crisp), n: new Spring(1, { ...SOFT, eps: .02 }), run: new Spring(0, SOFT), u: new Spring(0, WATER), m: new Spring(0, SPRING.glide) };
  const span = new Spring(1, LAY), intro = new Spring(1, SPRING.glide), note = new Spring(1, SPRING.glide), z = new Spring(0, SOFT), fish = new Spring(0, NOW), aim = new Spring(.5, FOLLOW);
  let booted = false, ver = $state(0), count = $state(false);   // ver：新添了几孔的弹簧，读它们的派生值要重算一次
  // 月亮外圈在不在（弹簧 m）：知道占用才画。0 是「没在消耗」，只有运行中的说得上；null 是不知道
  const wet = (i) => !stale && i.st !== 'unknown' && i.u !== null && i.u !== undefined && (i.u > 0 || !!STATE[i.st]?.solid);
  const usage = (i) => (stale || i.st === 'unknown' ? 0 : clamp(i.u ?? 0));
  const restOf = $derived(P.rest ? items.filter((i) => P.rest.ids.has(i.id)) : []);
  const restUse = () => { let u = 0, w = 0; for (const i of restOf) { w += i.w; u += (i.u ?? 0) * i.w; } return w ? Math.min(1, u / w) : 0; };
  function layout(jump = !booted, wave = 0) {
    let n = 0, x = 0;
    for (const id of order) {
      const it = byId.get(id); if (!it) continue;
      const fresh = !sp[id]; if (fresh && it.from && sp[it.from]) { sp[id] = sp[it.from]; delete sp[it.from]; } const old = !!sp[id], s = (sp[id] ??= mk()), F = STATE[it.st] ?? {}, p = P.at.get(id) ?? { x, w: 0, rest: false };
      if (fresh) ver++;
      if (!old) { s.x.jump(p.x); s.g.jump(p.rest || !p.w ? 0 : 1); if (!jump) { s.lay.jump(0); s.lay.set(1, { delay: 120 + n * 6 }); } }
      const go = (k, to, o) => (jump ? s[k].jump(to) : s[k].to !== to || o?.delay ? s[k].set(to, o) : 0), landing = s.k.v > .5 && !F.lift && !!F.laid;   // 从悬着直接去启动：龙门石先落位，红色再退
      if (F.key) s.tone = F.key;
      go('x', p.x); go('w', p.w); go('g', p.rest || !p.w ? 0 : 1); go('n', it.n ?? Math.max(1, it.w / stone)); go('k', F.lift ? 1 : 0, { o: F.lift ? SPRING.crisp : DROP }); go('ka', F.key ? 1 : 0, { delay: landing ? 260 : 0 });
      const solid = F.solid && !stale && !it.bare;
      if (F.laid) { s.s.jump(0); go('l', it.laid ?? .5, { o: DROP }); }
      else if (s.l.to > 0 && s.l.to < 1 && solid && !jump) s.l.set(1, { o: INK });   // 答复到了：码完剩下的。Arch 在码满那一刻自己换成实心
      else if (!(s.l.to === 1 && solid)) { if (s.l.v >= .999) s.s.jump(1); s.l.jump(0); go('s', solid ? 1 : 0, { delay: wave * n * .5, o: INK }); }
      const u = usage(it); if (s.u.to !== u) s.u.up = u > s.u.v; go('u', u, { delay: wave * n || (s.l.to === 1 ? 300 : 0), o: WATER }); go('m', wet(it) ? 1 : 0, { delay: wave * n || (s.l.to === 1 ? 300 : 0) });
      if (!p.rest) x = p.x + p.w; n++;
    }
    const f = (k, to, o = {}) => (jump ? k.jump(to) : k.set(to, o)), r = P.rest; f(free.x, P.free); f(free.d, each / P.L); f(capA, P.cap ? 1 : 0); if (P.cap) capA.v < .02 ? capX.jump(P.cap) : f(capX, P.cap);
    if (r) {
      if (RS.g.v < .02) { RS.x.jump(r.x); RS.n.jump(r.ids.size); RS.run.jump(stale ? 0 : r.run); } f(RS.x, r.x); f(RS.w, r.w); f(RS.n, r.ids.size); f(RS.run, stale ? 0 : r.run);
      // 高度也按排好之后定：不跟着正在变小的那几孔走，不然中途会顶高一下
      const top = Math.min((r.w * S) / 2, Math.max(CAPR, ...[...P.at.values()].map((p) => (p.rest ? 0 : Math.min(CAP, (p.w * S) / 2))))); if (RS.g.v < .02) RS.r.jump(top); f(RS.r, top);
    } else f(RS.w, 0);
    const u = r && !stale ? restUse() : 0; if (RS.u.to !== u) RS.u.up = u > RS.u.v; f(RS.g, r ? 1 : 0); f(RS.u, u, { o: WATER, delay: wave * n }); f(RS.m, r && restOf.some(wet) ? 1 : 0, { delay: wave * n });
    booted = true;
  }
  untrack(() => layout(true));
  let sig = untrack(() => signature());
  // 排法（谁并进「其他」、总量在哪）也要看：总量晚到、不许并的换了人时，名单本身一个字都没变
  function signature() { return JSON.stringify([order, stale, stone, each, S, all.map((i) => [i.id, i.st, i.w, i.u, i.n, i.laid, i.bare]), P.L, P.free, P.cap, [...P.at].map(([id, p]) => [id, p.x, p.w, p.rest])]); }
  $effect.pre(() => {
    const now = items, s = signature(); untrack(() => {
      const ids = new Set(now.map((i) => i.id)), taken = new Set(now.map((i) => i.from).filter(Boolean)), left0 = before.filter((i) => !ids.has(i.id) && !taken.has(i.id) && i.w > 0 && !reduced());
      if (left0.length) ghosts = [...ghosts.filter((g) => !ids.has(g.id)), ...left0.map((i) => ({ ...i, w: 0, u: 0, ghost: true }))]; else if (ghosts.some((g) => ids.has(g.id))) ghosts = ghosts.filter((g) => !ids.has(g.id));
      before = now; order0 = order; if (s === sig && !left0.length) return; if (sig !== s) count = true; const back = sig && JSON.parse(sig)[1] && !stale; sig = signature(); layout(false, back ? 45 : 0);
    });
  });
  $effect(() => { if (ghosts.length && ghosts.every((g) => (sp[g.id]?.w.v ?? 0) < .0006)) untrack(() => { for (const g of ghosts) delete sp[g.id]; ghosts = []; order0 = base0; }); });
  $effect(() => { const on = zoom && !!P.rest; untrack(() => z.set(on ? 1 : 0, { o: NOW })); });

  // ── 从「占两岸之间的几成」到屏幕 ── 先是放大到「其他」那一段，再是手指下的放大镜，最后是推近一孔的镜头
  // kz 要赶在「桥面」那一段前面定：那里按它的目标算放大后的形状，晚一步就一直按没放大的算，桥面会冲进页头
  const kz = new Spring(1, SOFT); $effect.pre(() => { const r = P.rest; let k = 1; if (phone && r) { let m = 1; for (const id of r.ids) m = Math.min(m, P.at.get(id).w); k = clamp(18 / Math.max(.1, (m / r.w) * S), 1, 8); } untrack(() => (z.v < .02 && !z.to ? kz.jump(k) : kz.set(k))); });
  // 第一次进来游标自己走一趟：放大多少由它走到哪算出来，不另计时
  let touring = $state(false); const fv = $derived(touring ? Math.max(fish.v, 1.9 * clamp(Math.min((aim.v / Math.max(.05, aim.to)) * 6, (1 - aim.v / Math.max(.05, aim.to)) * 4))) : fish.v);
  const gx = $derived(clamp(aim.v) * (1 - 1 / kz.v)), zoomTo = $derived(clamp(RS.w.v / kz.v, 1e-3, .999)), ww = $derived(Math.pow(zoomTo, z.v)), w0 = $derived((RS.x.v + RS.w.v * gx) * (1 - ww) / (1 - zoomTo)), w1 = $derived(w0 + ww);
  const win = (x) => (x - w0) / Math.max(1e-4, w1 - w0), base = (x) => pad + fisheye(win(x), aim.v, fv) * S, zi = $derived(clamp((z.v - .2) / .5)), zo = $derived(clamp(1 - z.v * 2.4));
  const raw = $derived((ver, order).map((id) => {
    const it = byId.get(id), s = sp[id]; if (!it || !s) return null; const rst = inRest(id), al = Math.max(id === sel ? clamp(cam * 3) : 0, rst ? Math.max(clamp(s.g.v), zi) : clamp(s.g.v) * zo); if (al < .01 || s.w.v < .0004) return null;
    const a = base(s.x.v), b = base(s.x.v + s.w.v), h = Math.max(0, (b - a) / 2 - slim); if (b < -4000 || a > W + 4000) return null; return { it, s, a, b, al, rest: rst, h, rise: Math.min(h, CAP) };
  }).filter(Boolean));
  // 推近后那一孔另画成什么。没给 u 就是它此刻的占用（scale：改配额时此刻的量占新配额的几成）
  const qr = new Spring(untrack(() => lens?.ratio ?? 1), PUSH), nd = new Spring(untrack(() => lens?.n ?? 8), { ...SOFT, eps: .01 }), lu = new Spring(0, { ...SNAP, eps: .001 }), ratio = $derived(clamp(qr.v, .16, 1));
  $effect.pre(() => { const q = lens?.ratio ?? 1, n = lens?.n, near = cam > .3; untrack(() => { if (qr.to !== q) near ? qr.set(q) : qr.jump(q); if (n && nd.to !== n) near ? nd.set(n) : nd.jump(n); }); });
  $effect.pre(() => { const u = lens?.u, own = (ver, sel && sp[sel] ? sp[sel].u.v * (lens?.scale ?? 1) : 0); untrack(() => (u === undefined || u === null ? lu.jump(own) : lu.set(u))); });
  const view = $derived.by(() => {
    const me = sel ? raw.find((b) => b.it.id === sel) : null; if (!me || !cam) return (x) => x;
    // 推近一孔很小的，邻孔不跟着放那么大，不然会从屏幕上甩过去
    const c0 = (me.a + me.b) / 2, z1 = (R1 * ratio) / Math.max(2, me.h), k = Math.pow(Math.min(z1, 2.2), cam), c1 = lerp(c0, X1, cam); const v = (x) => c1 + (x - c0) * k; v.k = k; v.me = Math.pow(z1, cam); v.c = c1; v.slip = c1 - me.h * Math.pow(R1 / Math.max(2, me.h), cam) - (X1 - R1); return v;
  });
  const bays = $derived(raw.map((b) => {
    const mine = b.it.id === sel, k = (mine ? view.me : view.k) ?? 1, r = b.h * k, T0 = THICK[ph], a = mine && view.me ? view.c - r - slim : view(b.a), y = mine && view.me ? view.c + r + slim : view(b.b);
    const T = Math.min(r * .42, mine ? lerp(T0, THICK1[ph], cam) : T0 * Math.min(k, 3));
    return { ...b, a, z: y, c: (a + y) / 2, r, rise: mine ? r * lerp(b.rise / Math.max(.01, b.h), 1, clamp(cam)) : b.rise * k, T, mine, w: y - a, n: mine && lens?.n ? lerp(b.s.n.v, nd.v, hi) : b.s.n.v, o: mine ? 1 : clamp(1 - cam * 1.5) * b.al };
  }));
  const more = $derived.by(() => {
    const g = clamp(RS.g.v) * clamp(1 - z.v / .5); if (g < .01 || RS.w.v < .001) return null; const a = view(base(RS.x.v)), b = view(base(RS.x.v + RS.w.v)), h = Math.max(0, (b - a) / 2 - slim);
    return { a, z: b, c: (a + b) / 2, w: b - a, h, rise: Math.min(h, RS.r.v * (view.k ?? 1)), T: Math.min(h * .42, THICK[ph]), o: g * clamp(1 - cam * 1.5), al: g };
  });
  const frees = $derived.by(() => {   // 余量画成一孔一孔默认一份的空拱：能数出还装得下几个。不够一份的不画，只留点线桥面
    const out = [], d = free.d.v; if (d * S < 12 || zo < .01) return out; let e = 1;
    while (e > free.x.v + .0005 && out.length < 40) { const s = Math.max(free.x.v, e - d), a = view(base(s)), b = view(base(e)), h = Math.max(0, (b - a) / 2 - slim); out.push({ c: (a + b) / 2, r: Math.min(h, CAP), h, o: clamp(((e - s) / d - .86) / .12) * zo }); e = s; }
    return out;
  });
  const e0 = $derived(z.v < .001 ? pad : Math.min(pad, base(RS.x.v))), e1 = $derived(z.v < .001 ? W - pad : Math.max(W - pad, base(RS.x.v + RS.w.v))), x0 = $derived(view(e0)), xe = $derived(view(e1)), xb = $derived(view(clamp(base(free.x.v), e0, e1))), xc = $derived(view(clamp(base(capX.v), pad, W - pad)));

  // ── 桥面 ── 形状按排好之后的样子定，自己走弹簧：VA 是整座桥，VB 是放大到「其他」之后
  const sh = () => ({ xp: new Spring(.5, fine), H: new Spring(1, { ...SOFT, eps: .02 }), bl: new Spring(1, { ...SOFT, eps: .002 }), br: new Spring(1, { ...SOFT, eps: .002 }) }), VA = sh(), VB = sh(), rise0 = $derived(CAMBER[ph]);
  let shaped = false;
  $effect.pre(() => {
    if (!(W > 0)) return;   // 没有宽度就没有形状：按宽 0 定下来的桥面有几十万高，再弹回来时两条线直穿页名
    const p = P, d = each / p.L, A = [], B = [], L2 = S * kz.to; let tallest = 0;
    for (const [, v] of p.at) if (v.w > 0) { if (v.rest) { const w = (v.w / p.rest.w) * L2, h = w / 2; B.push({ c: ((v.x - p.rest.x) / p.rest.w) * L2 + h, r: Math.min(CAP, h), h }); } else { const h = (v.w * S) / 2, r = Math.min(CAP, h); A.push({ c: v.x * S + h, r, h }); tallest = Math.max(tallest, r); } }
    if (p.rest) { const h = (p.rest.w * S) / 2; A.push({ c: p.rest.x * S + h, r: Math.min(h, Math.max(CAPR, tallest)) * .995, h }); } if (d * S >= 12) for (let e = 1; e - d > p.free - 1e-6 && A.length < 300; e -= d) A.push({ c: (e - d / 2) * S, r: Math.min(CAP, (d * S) / 2) });
    const a = A.length ? vault(A, clear, rise0, 0, S) : null, b = B.length ? vault(B, clear, rise0, 0, L2) : null;
    untrack(() => { const put = (V, g, L) => { const o = { xp: g.xp / L, H: g.H, bl: g.bl * 1e4, br: g.br * 1e4 }; for (const k in o) shaped ? V[k].set(o[k]) : V[k].jump(o[k]); }; if (a) put(VA, a, S); if (b ?? a) put(VB, b ?? a, b ? L2 : S); if (a || b) shaped = true; });
  });
  const D = $derived.by(() => {
    const L = [...bays.map((b) => ({ c: b.c, r: b.rise * b.al, h: b.r * b.al })), ...(more ? [{ c: more.c, r: more.rise * more.al, h: more.h * more.al }] : []), ...frees.map((r) => ({ c: r.c, r: r.r * r.o, h: r.h * r.o }))].filter((a) => a.r > .05); if (!L.length) return null;
    const k = view.k ?? 1, q = z.v, xp = view(lerp(base(VA.xp.v), base(RS.x.v + RS.w.v * VB.xp.v), q)); return road({ xp, H: lerp(VA.H.v, VB.H.v, q), bl: lerp(VA.bl.v, VB.bl.v, q) / 1e4 / k, br: lerp(VA.br.v, VB.br.v, q) / 1e4 / k }, L.filter((a) => a.c > x0 - 1 && a.c < xe + 1), Y, clear * lerp(.2, 1, clamp(fv * 3)));
  });

  // 三档淡出：字先退，桥面其次，邻孔最后——手指停在半路时桥还在
  const lo = $derived(clamp(1 - cam * 2.3)), mid = $derived(clamp(1 - cam * 1.8)), hi = $derived(clamp((cam - .4) / .5)), txt = $derived(lo * clamp(intro.v)), still = $derived(clamp(1 - z.v * 7) * clamp(1 - Math.abs(cam) * 9));
  const Sb = $derived(bays.find((b) => b.mine)), lit = $derived(hot === 'rest' || (byId.has(hot) && !byId.get(hot).ghost) ? hot : null), away = (id, it) => !sel && (lit ? lit !== id : !!match && !!it && !match(it)), restOff = $derived(!sel && !!more && (lit ? lit !== 'rest' && !inRest(lit) : !!match && !zoom && !restOf.some(match)));
  $effect(() => { const L = raw.map((b) => [b.s.dm, away(b.it.id, b.it) ? .26 : 1]), o = restOff ? .26 : 1; untrack(() => { for (const [s, to] of L) if (s.to !== to) s.set(to); if (RS.dm.to !== o) RS.dm.set(o); }); });

  // ── 引出线 ── 往哪边写、抬不抬高只在收起来之后算一次；桥动的时候只跟着横移，不会一边走一边左右翻。
  // 桥要重排时先收起，等它到位再立；立不下的、和手机上的，桥面上放一块小石头
  const RANK = { critical: 0, err: 0, warning: 1, warn: 1, info: 2 }, geo = $derived(JSON.stringify([W, Y, [...P.at].filter(([, p]) => !p.rest).map(([id, p]) => [id, +p.x.toFixed(4), +p.w.toFixed(4)])]));
  let posts = $state.raw([]), waiting = $state(false), geo0 = '';
  const stand = () => {
    if (phone) { posts = []; return; } const at = (id) => { const q = P.at.get(id); return q && !q.rest && q.w > 0 ? pad + (q.x + q.w / 2) * S : null; }, wide = (id) => (P.at.get(id)?.w ?? 0) * S;
    const yAt = road({ xp: pad + VA.xp.to * S, H: VA.H.to, bl: VA.bl.to / 1e4, br: VA.br.to / 1e4 }, [], Y, clear).yAt, on = new Set(notes.map((n) => n.id));
    posts = poles(notes.filter((n) => at(n.id) !== null).map((n) => { const nm = byId.get(n.id)?.name ?? '', a = 9 + textWidth(nm, 14, 600) + 8 + textWidth(n.short, 13), b = textWidth(n.act ?? '', 13, 500); return { id: n.id, x: at(n.id), rank: RANK[n.tone ?? n.sev] ?? 1, w: Math.max(a, 9 + b), wb: a - 1 + b }; }),
      { yAt, left: pad - 12, right: W - pad + 12, top: clearTop ?? ((l) => hd + (W < 700 ? 128 : l < pad + 250 ? 72 : 52)), others: items.filter((i) => !on.has(i.id) && at(i.id) !== null && wide(i.id) > 36).map((i) => ({ id: i.id, c: at(i.id) })) });
  };
  $effect(() => { const g = geo, ids = notes.map((n) => n.id); phone; untrack(() => { if (!geo0) { geo0 = g; stand(); return; } if (g === geo0 && ids.every((id) => posts.some((p) => p.id === id) || !P.at.get(id) || inRest(id))) return; geo0 = g; if (phone || cam || !ids.length) { stand(); return; } waiting = true; note.set(0, { o: HOLD }); }); });
  $effect(() => { if (waiting && note.v < .01) untrack(() => { waiting = false; stand(); note.set(1, { delay: 320, o: SPRING.glide }); }); });
  const lines = $derived(phone || !D || cam > .5 ? [] : posts.map((p) => { const b = bays.find((x) => x.it.id === p.id), n = notes.find((x) => x.id === p.id); return b && n ? { ...p, n, name: b.it.name, x: b.c, base: D.yAt(b.c) } : null; }).filter(Boolean)), poled = $derived(new Set(phone ? [] : posts.map((p) => p.id)));
  $effect(() => { const L = raw.map((b) => [b.s.nm, poled.has(b.it.id) && notes.some((n) => n.id === b.it.id) ? 0 : 1]); untrack(() => { for (const [s, to] of L) if (s.to !== to) s.set(to); }); });   // 名字写在引出线上的，桥面上不重复
  const noteOf = $derived(new Map(notes.map((n) => [n.id, n])));

  // ── 桥面上走着的 ── 从左岸上桥，结束的走下右岸
  let walk = $state.raw(untrack(() => riders.map((r) => ({ r, x: new Spring(r.at, SOFT), a: new Spring(1, SPRING.glide) }))));
  $effect(() => { const now = riders; untrack(() => {
    const next = [...walk]; for (const w of next) { const r = now.find((x) => x.id === w.r.id); if (r) { w.r = r; if (w.x.to !== r.at) w.x.set(r.at); } else if (!w.gone) { w.gone = true; w.x.set(1.02, { o: SOFT }); w.a.set(0, { delay: 420 }); } }
    for (const r of now) if (!next.some((w) => w.r.id === r.id)) { const w = { r, x: new Spring(-.02, SOFT), a: new Spring(0, SPRING.glide) }; next.push(w); w.x.set(r.at); w.a.set(1); }
    walk = next;
  }); });
  $effect(() => { if (walk.some((w) => w.gone && w.a.v < .01)) untrack(() => (walk = walk.filter((w) => !(w.gone && w.a.v < .01)))); });
  const rs = $derived(phone ? 22 : 28);

  // ── 尺寸线 ──
  const tall = $derived(Math.max(0, ...[...P.at.values()].map((p) => (p.rest ? 0 : Math.min(CAP * 2, p.w * S) / 2)))), dep = new Spring(untrack(() => (phone ? 76 : tall > 70 || !P.rest ? 152 : 92)), { ...SOFT, eps: .05 });
  $effect(() => { const d = tall > 70 || !P.rest ? 152 : 92; untrack(() => (cam ? dep.jump(d) : dep.set(d))); });
  const dimY = $derived(Y + (phone ? 76 : dep.v)), H0 = $derived(dims ? dimY + (phone ? 14 : 18) : Y + Math.min(tall, 400) + (low ? (phone ? 62 : 68) : phone ? 20 : 36));
  $effect(() => { const h = focus?.h && cam ? lerp(H0, focus.h, cam) : H0; untrack(() => (height = h)); });

  // ── 手机：按着桥滑 ── 指下那一处放大，松手打开它；往上下移开就取消。尺寸线上的游标是这个手势的把手
  let gl = null, gliding = $state(false), held = false;
  const under = (x) => (more && x >= more.a && x < more.z ? 'rest' : raw.find((b) => b.al > .5 && x >= b.a && x < b.b)?.it.id ?? null), pick = (id) => { held = !!root?.contains(document.activeElement); if (id === 'rest') onrest?.(); else if (id && !byId.get(id)?.ghost) onopen?.(id); };
  function slide(x, delay = 0) {
    if (x === null) { gliding = false; fish.set(0); hot = null; return; } gliding = true; touring = false; const at = clamp((x - pad) / S), id = under(x); fv < .02 && Math.abs(aim.v - at) > .001 ? aim.jump(at) : aim.set(at, { o: FOLLOW });
    const w = id === 'rest' ? 99 : ((sp[id]?.w.to ?? .2) * S) / Math.max(1e-4, w1 - w0); fish.set(z.to && kz.to > 1 ? .001 : clamp(72 / Math.max(6, w) - 1, .001, 3.6), { delay });   // 只把小孔放大到看得清，本来就大的不再放大
  }
  $effect(() => { if (gliding) { const id = under(pad + aim.v * S); untrack(() => (hot = id)); } });   // 名字、放大、明暗都跟着游标此刻的位置，不跟着手指事件
  const HOLDMS = 70, longer = (e) => gl && e.timeStamp - gl.t > HOLDMS;   // 按住一小会儿才放大：竖着滚页面时桥不会跟着鼓一下，轻点直接打开指下那一孔
  const grab = {
    onpointerdown(e) { gl = { x: e.clientX, y: e.clientY, t: e.timeStamp, l: e.currentTarget.getBoundingClientRect().left }; e.currentTarget.setPointerCapture(e.pointerId); slide(gl.x - gl.l, HOLDMS); },
    onpointermove(e) { if (!gl) return; gl.x = e.clientX; gl.off = Math.abs(e.clientY - gl.y) > 90; if (gl.off) slide(null); else if (longer(e)) slide(gl.x - gl.l); },
    onpointerup(e) { if (!gl) return; const g = gl, x = g.x - g.l, id = g.off ? null : (longer(e) ? hot : under(x)) ?? under(x - 8) ?? under(x + 8); gl = null; slide(null); pick(id); },
    onpointercancel() { gl = null; slide(null); },
  };
  const home = () => { const s = sp[order.reduce((m, id) => ((sp[id]?.w.to ?? 0) > (sp[m]?.w.to ?? 0) && !inRest(id) ? id : m), order[0])]; return s ? s.x.to + s.w.to / 2 : .5; };
  untrack(() => aim.jump(home()));
  $effect(() => { P; untrack(() => { if (!gliding && !touring && phone) aim.set(home(), { o: SOFT }); else if (!phone) aim.jump(home()); }); });
  $effect(() => { if (touring && aim.v === aim.to && !aim.wait) untrack(() => (touring = false)); });

  /** 进场：桥面从左岸画到右岸，石头从两脚往拱顶码，水纹最后沉下 */
  export function enter() {
    count = false; span.jump(0); span.set(1); intro.jump(0); intro.set(1, { delay: 420 }); let n = 0;
    for (const id of order) { const s = sp[id]; if (!s || inRest(id)) continue; const w = Math.min(n, 14) * 46; s.lay.jump(0); s.lay.set(1, { delay: 60 + w }); const u = s.u.to; s.u.jump(0); s.u.set(u, { delay: 460 + w, o: WATER }); const m = s.m.to; s.m.jump(0); s.m.set(m, { delay: 460 + w }); n++; }
    if (P.rest) { const u = RS.u.to; RS.u.jump(0); RS.u.set(u, { delay: 700, o: WATER }); const m = RS.m.to; RS.m.jump(0); RS.m.set(m, { delay: 700 }); }
    walk.forEach((w, i) => { if (w.gone) return; w.x.jump(0); w.a.jump(0); w.x.set(w.r.at, { delay: 420 + i * 110, o: SOFT }); w.a.set(1, { delay: 420 + i * 110 }); });
    if (first && phone && order.length && !reduced()) { touring = true; aim.jump(0); aim.set(home(), { delay: 1250, o: WALK }); }
  }
  let was = untrack(() => loading); $effect(() => { const l = loading; untrack(() => { if (was && !l) enter(); was = l; }); });

  // ── 字 ──
  // 桥面上的名字写不写得下（k 是写出来几分）。手机上写不下全名就不写，待处理的只留那块小石头；宽版右缘渐隐
  const fits = (b) => { const nw = textWidth(b.it.name, phone ? 12 : 13), room = b.w - (phone ? 3 : 8); return { nw, room, k: clamp((b.w - (phone ? 27 : 35)) / 3) * (phone ? clamp((room + 1.5 - nw) / 3) : 1) }; };
  // 名字的基线：桥面陡的地方长名字的一头会压到线上，那时抬高一点
  const seat = (b) => { const { nw, room } = fits(b), h = Math.min(nw, room) / 2; return Math.min(D.yAt(b.c) - (phone ? 8 : 12), Math.min(D.yAt(b.c - h), D.yAt(b.c + h)) - (phone ? 3 : 5)); };
  const pct = (sp1, all1) => (sp1.to > .995 && sp1.to < 1 ? 99 : Math.round(clamp(settled(sp1, all1)) * 100)) + '%', dimText = (w) => (dims ? String(dims(w)) : '');
  const say = $derived(lens?.word ?? ''), so = new Spring(untrack(() => (say ? 0 : 1)), SNAP); let word = $state(untrack(() => say)), num = $state('');
  $effect(() => { const w = say, n = lens?.text ?? Math.round(clamp(lu.v) * 100) + '%', near = cam > .5; untrack(() => { if (w) word = w; else num = n; const to = w ? 0 : 1; if (so.to !== to) (near ? so.set(to) : so.jump(to)); }); });   // 数字与状态字叠着换，不是一帧换掉
  const tip = $derived.by(() => {   // 桥上写不下名字的孔，指到时名字浮在桥面上方
    if (!hot || cam || !D) return null; if (hot === 'rest') return more && phone ? { x: more.c, y: D.yAt(more.c), n: restName, s: dimText(P.rest?.sum ?? 0) } : null;
    const b = bays.find((x) => x.it.id === hot); if (!b || (!phone && (b.w > 36 || poled.has(hot)))) return null; return { x: phone ? pad + aim.v * S : b.c, y: D.yAt(b.c), n: b.it.name, s: b.it.tip ?? dimText(b.it.w) };
  });
  const restName = $derived(P.rest ? rest ?? (P.rest.solo ? t('其他 {n} 个', { n: P.rest.ids.size }) : t('{n} 个', { n: P.rest.ids.size })) : '');
  const hx = $derived(X1 - R1 - (phone ? 10 : 24)), slip = $derived(view.slip ?? 0), part = $derived(!!behind && !!sel && hi > 0), wx = $derived(part ? hx + slip : 0);
  const wl = $derived.by(() => {   // 水面线。读不到状态的那几孔断成点线
    let d = `M${wx} ${Y}`, dot = ''; for (const b of bays) if (b.it.st === 'unknown' && b.al > .5 && b.o > .5 && b.a > wx) { d += `H${b.a}M${b.z} ${Y}`; dot += `M${b.a + 2} ${Y}H${b.z}`; } return { d: d + `H${W}`, dot };
  });
  const g = $derived({ x1: hx, slip, hi, Y, R: R1, cx: X1, pad, bay: Sb });

  // ── 指着的与焦点 ──
  const over = (id) => (on) => { if (on) hot = id; else if (hot === id) hot = null; }, overRider = (id) => (on) => { if (on) hotRider = id; else if (hotRider === id) hotRider = null; };
  // 推近、放大时孔上的按钮会撤掉。收回来、按钮重新出现时，焦点要是落空了就还给那一孔；推近之后放哪里由调用方定（返回钮）
  let root = $state(), from = null, deep = false;
  const refocus = (...ids) => tick().then(() => { const a = document.activeElement; if (a && a !== document.body) return; const L = [...(root?.querySelectorAll('[data-bay]') ?? [])]; for (const id of ids) { const b = L.find((x) => x.dataset.bay === id); if (b) { b.focus({ preventScroll: true }); return; } } });
  $effect(() => { const near = cam > 0, id = sel; untrack(() => { if (near) { if (id) from = id; } else if (from) { const id0 = from; from = null; refocus(id0, 'rest'); } }); });
  $effect(() => { const k = z.v > .9 ? true : z.v < .1 ? false : null; untrack(() => { if (k === null || k === deep) return; deep = k; if (held) k ? refocus(...order.filter(inRest)) : refocus('rest'); }); });
</script>

{#snippet name(b)}
  {@const { nw, room, k } = fits(b)}{@const y = seat(b)}{@const o = txt * k * (phone && hot === b.it.id ? 0 : 1) * (b.it.ghost ? 0 : phone ? 1 : clamp(b.s.nm.v))}
  {#if o > .01}{#if nw <= room}<text x={b.c} {y} class="lk-nm" class:hotn={hot === b.it.id} text-anchor="middle" opacity={o}>{b.it.name}</text>
    {:else if !phone}<!-- 名字比那一孔宽时右缘渐隐，不出省略号 -->{@const x = b.a + 4}<linearGradient id="{uid}-{b.it.id}" gradientUnits="userSpaceOnUse" x1={x} x2={x + room}><stop offset={clamp(1 - 22 / room)} stop-color="var(--lk-ink)" /><stop offset="1" stop-color="var(--lk-ink)" stop-opacity="0" /></linearGradient><text {x} {y} class="lk-nm" style:fill="url(#{uid}-{b.it.id})" opacity={o}>{b.it.name}</text>{/if}{/if}
{/snippet}

<div class="lk-bridge" bind:this={root} style:height="{Math.max(height, H0 * lo)}px">
  <svg class="lk-draw" width={W} height={Math.max(H0, focus?.h ?? 0)} role={label ? 'img' : null} aria-label={label || null} aria-hidden={label ? null : 'true'}>
    {#if loading}{#if line}<path d="M0 {Y}H{W}" class="lk-wl" />{/if}{:else}
    {#if part}{@render behind(g)}{/if}
    {#if D && mid > 0}
      <g opacity={mid}>
        <g opacity={clamp(intro.v)}>{#each bays as b (b.it.id)}{#if b.w > 1}<path d="M{b.a} {D.yAt(b.a)}V{Y}" class="lk-axl" style:opacity={b.al * .13 * clamp((b.w - 5) / 6)} />{/if}{/each}{#if more}<path d="M{more.a} {D.yAt(more.a)}V{Y}" class="lk-axl" style:opacity={more.al * .13} />{/if}{#if bays.length || more}<path d="M{xb} {D.yAt(xb)}V{Y}" class="lk-axl" />{/if}</g>
        {#if bays.length || more}<path d={D.path(x0, lerp(x0, xb, clamp(span.v)))} class="lk-dk" />{/if}
        {#if xe - xb > 2}<path d={D.path(xb, xe)} class="lk-dk dot" opacity={clamp(intro.v)} />{/if}
        {#each frees as r, i (i)}{#if r.r > 2 && r.o > .01}<path d={half(r.c, Y, r.r - (phone ? 1.8 : 3.5))} class="lk-dk dot" opacity={clamp(intro.v) * r.o} />{/if}{/each}
      </g>
    {/if}
    {#if more}
      {@const rd = reading(more.rise, phone)}
      <g opacity={more.o * RS.dm.v}>
        <Arch cx={more.c} y={Y} R={more.h} rise={more.rise} T={more.T} n={RS.n.v} keep={clamp(RS.m.v)} part={clamp(RS.run.v / Math.max(1, RS.n.v))} line={.7} u={RS.u.v} hot={RS.u.v >= HOT} gap={GAP[ph]} lw={LW[ph]} />
        {#if D && P.rest}
          {#if names && !low}<text x={more.c} y={D.yAt(more.c) - (phone ? 8 : 12)} class="lk-nm" class:hotn={hot === 'rest'} text-anchor="middle" opacity={txt * clamp((more.w - 60) / 10) * (phone && hot === 'rest' ? 0 : 1)}>{restName}</text>{/if}
          <text x={more.c} y={Y - rd.up} class="lk-pc" text-anchor="middle" font-size={rd.size} opacity={txt * Math.max(clamp(RS.u.v * 60), clamp(RS.m.v)) * clamp((more.rise - (phone ? 15 : 32)) / 5)}>{pct(RS.u, count)}</text>
        {/if}
      </g>
    {/if}
    {#each bays as b (b.it.id)}{#if b.r > .8 && b.o > .01 && b.z > -20 && b.a < W + 20}
      {@const F = STATE[b.it.st] ?? {}}{@const rd = reading(b.rise, phone)}{@const u = b.mine && lens ? clamp(lu.v) : b.s.u.v}
      <g opacity={b.o * b.s.dm.v}>
        <Arch cx={b.c} y={Y} R={b.r} rise={b.rise} T={b.it.bare ? 0 : b.T} n={b.n} seams={!b.it.bare && !F.lost} solid={b.s.s.v} line={b.it.bare || F.pale ? .4 : .82} dash={F.dash ? (phone ? 2 : 3.2) : 0} laid={b.s.l.v > .0005 || F.laid ? clamp(b.s.l.v) : null} tone={b.s.tone} lift={b.s.k.v} keyA={b.s.ka.v} lay={b.rest ? Math.max(b.s.lay.v * clamp(b.s.g.v), zi, b.mine ? clamp(cam * 2.5) : 0) : b.s.lay.v}
          keep={clamp(b.mine && lens ? lerp(b.s.m.v, F.dash || F.lost ? 0 : so.v, hi) : b.s.m.v)} {u} hot={u >= HOT} gap={b.mine ? lerp(GAP[ph], GAP1[ph], cam) : GAP[ph]} lw={LW[ph]} up={phone ? 4.5 : 9} />
      </g>
      <!-- 名字和占用一直在，够宽了才渐渐显出来：按门槛出没会一下一下地蹦。不和拱一组：它们淡完撤走时，拱的外框不跟着变 -->
      {#if D && txt > .01}<g opacity={b.o * b.s.dm.v}>
          {#if names && !low}{@render name(b)}{/if}
          {#if rd.on > .01 && (b.s.u.v > .002 || b.s.m.v > .01)}<text x={b.c - rd.size * .017} y={Y - rd.up} class="lk-pc" text-anchor="middle" font-size={rd.size} opacity={txt * Math.max(clamp(b.s.u.v * 6), clamp(b.s.m.v)) * rd.on}>{pct(b.s.u, count)}</text>{/if}
          {#if noteOf.has(b.it.id) && !b.s.tone && !poled.has(b.it.id)}<g transform="translate({b.c - 5} {names && !low ? lerp(D.yAt(b.c) - 11, seat(b) - (phone ? 21 : 20), fits(b).k) : D.yAt(b.c) - 11}) scale({phone ? .8 : .9})" opacity={txt}><path d="M.4 2.1A14 14 0 0 1 11.6 2.1L9.4 8.2A8 8 0 0 0 2.6 8.2Z" class="lk-key {toneOf(noteOf.get(b.it.id))}" /></g>{/if}
      </g>{/if}
    {/if}{/each}
    {#if dims && (items.length || ghosts.length)}
      <!-- 尺寸线：每一孔分到多少。各家之和超过总量时，总量标在线上，再往右是超出的 -->
      <g opacity={txt} class="lk-dim">
        <path d="M{Math.max(0, x0)} {dimY}H{Math.max(Math.max(0, x0), Math.min(W, lerp(xe, xc, clamp(capA.v) * zo)))}" class="lk-dl0" />{#if capA.v > .01}<path d="M{xc} {dimY}H{W - pad}" class="lk-dl0 dt" style:opacity={capA.v * zo * .5} />{/if}
        <path d={[x0, ...bays.filter((b) => b.w > 8 && b.al > .5).map((b) => b.a), ...(more ? [more.a] : []), xb, xe].map((x) => { const q = phone ? 3 : 4; return `M${x - q} ${dimY + q}L${x + q} ${dimY - q}`; }).join('')} class="lk-dl1" />
        {#each bays as b (b.it.id)}{@const s = dimText(b.it.w)}{#if s !== '0' && b.w > s.length * (phone ? 5.6 : 6.4) + (phone ? 4 : 2) && b.al > .02 && b.z > 0 && b.a < W}<text x={b.c} y={dimY - (phone ? 10 : 8)} text-anchor="middle" class:on={hot === b.it.id} opacity={b.al}>{s}</text>{/if}{/each}
        {#if more && P.rest}<text x={more.c} y={dimY - (phone ? 10 : 8)} text-anchor="middle" class:on={hot === 'rest'} opacity={more.al}>{dimText(P.rest.sum)}</text>{/if}
        {#if capA.v > .01}<g opacity={capA.v * zo}><path d="M{xc} {dimY - 6}V{dimY + 6}" class="lk-dl1 cap" />{#if !phone && capText}<text x={xc + 7} y={dimY + 15} class="on">{capText}</text>{/if}</g>{/if}
      </g>
      {#if phone && onopen}<g transform="translate({pad + clamp(aim.v) * S} {dimY})" opacity={txt}><circle r={hot ? 8 : 5.5} class="lk-knob" /></g>{/if}
    {/if}
    {#if Sb && lens && hi > 0}
      {@const rd = reading(Sb.r, phone)}
      <g opacity={hi}>
        <text x={Sb.c - rd.size * .017} y={Y - rd.up} class="lk-pc" text-anchor="middle" opacity={clamp(so.v)} font-size={lens.size ?? rd.size}>{num}</text>
        <text x={Sb.c} y={Y - R1 * .25} class="lk-say {lens.tone ?? ''}" style:font-size="{Math.max(18, Math.min(phone ? 20 : 24, (R1 * 1.42) / Math.max(1, word.length)))}px" text-anchor="middle" opacity={clamp(1 - so.v)}>{word}</text>
        {#if focus?.line}{@const ly = Y + focus.line}<path d="M{X1 - R1} {ly}H{X1 - 62}M{X1 + 62} {ly}H{X1 + R1}" class="lk-dl0" /><path d="M{X1 - R1 - 4} {ly + 4}l8 -8M{X1 + R1 - 4} {ly + 4}l8 -8" class="lk-dl1" />{/if}
      </g>
    {/if}
    {#if line}<path d={wl.d} class="lk-wl" />{/if}{#if wl.dot}<path d={wl.dot} class="lk-wl nul" />{/if}
    {#if !phone && lo > 0}{#each lines as p (p.id)}<path d="M{p.x} {p.base}V{lerp(p.base, p.tip, clamp(intro.v))}" class="lk-pole" opacity={txt * .5 * clamp(note.v) * still * (match && !match(byId.get(p.id)) ? .3 : 1)} out:fade={{ duration: DUR.quick }} />{/each}{/if}
    {/if}
  </svg>

  <!-- 还没读到时名字先写着，读到了只添数，不会一起跳出来 -->
  {#if low}{#each bays as b (b.it.id)}<div class="lk-ft lk-ftr" style="left:{b.a}px;width:{b.w}px;top:{Y + b.rise + (phone ? 10 : 15)}px" style:opacity={lo * b.al}><b>{b.it.name}</b>{#if b.it.foot && !loading}<i style:opacity={clamp(intro.v)}>{b.it.foot}</i>{/if}</div>{/each}{/if}
  {#if !loading}
    {#if onopen && !cam}
      {#if phone}{#if items.length}<!-- svelte-ignore a11y_no_static_element_interactions --><div class="lk-grab" style="top:{Y - 80}px;height:{dimY - Y + 92}px" {...grab}></div>{/if}{/if}
      <!-- 手机上这些按钮只给读屏与键盘，手指走上面那一层 -->
      {#each bays as b (b.it.id)}{#if b.w > 4 && !b.it.ghost && b.al > .6}{@const n = noteOf.get(b.it.id)}
        <button type="button" class="lk-hit" class:thru={phone} data-bay={b.it.id} style="left:{b.a}px;width:{b.w}px;top:{(D?.yAt(b.c) ?? Y) - 24}px;height:{dimY - (D?.yAt(b.c) ?? Y) + 28}px" aria-label={[b.it.name, n?.short ?? stateText(b.it.st), wet(b.it) ? t('已用 {n}%', { n: Math.round(b.s.u.to * 100) }) : ''].filter(Boolean).join(t('，'))} onclick={() => pick(b.it.id)} use:hover={phone ? null : { on: over(b.it.id), touch: true }}></button>
      {/if}{/each}
      {#if more && more.al > .6}<button type="button" class="lk-hit" class:thru={phone} data-bay="rest" style="left:{more.a}px;width:{more.w}px;top:{(D?.yAt(more.c) ?? Y) - 26}px;height:{dimY - (D?.yAt(more.c) ?? Y) + 30}px" aria-label={restName} onclick={() => pick('rest')} use:hover={phone ? null : { on: over('rest'), touch: true }}></button>{/if}
    {/if}
    {#each walk as w (w.r.id)}{@const x = lerp(pad + rs, W - pad - rs, w.x.v)}{@const s = rs * (FIT[w.r.agent] ?? 1)}
      {#if D}<svelte:element this={onrider ? 'button' : 'span'} type={onrider ? 'button' : null} role={onrider ? null : 'img'} class="lk-wk" tabindex={onrider ? (w.gone ? -1 : 0) : null} aria-label={w.r.title} title={w.r.title} style:transform="translate({x - s / 2}px,{D.yAt(x) - s * (FOOT[w.r.agent] ?? 1) - (phone ? 1.5 : 2)}px)" style:opacity={clamp(w.a.v) * (stale ? .3 : 1) * lo * (hotRider && hotRider !== w.r.id && walk.some((x) => x.r.id === hotRider) ? .3 : 1)} onclick={onrider ? () => onrider(w.r.id) : null} use:hover={overRider(w.r.id)}><Mark id={w.r.agent} {s} mono alt={false} /></svelte:element>{/if}{/each}
    {#if tip}<div class="lk-tip" style:transform="translateX({clamp(tip.x, 62, W - 62)}px)" style:top="{Math.min(tip.y, Y - 60) - (phone ? 45 : 50)}px"><b>{tip.n}</b><span>{tip.s}</span></div>{/if}
    {#if left && !cam}{@const room = xe - xb}<div class="lk-left" style:right="{W - xe}px" style:min-width="{room}px" style:top="{Y + (phone ? 12 : 26)}px" style:opacity={txt * zo * clamp((room - (phone ? 44 : 70)) / 10)}><b>{left.n}<i>{left.unit}</i></b><span>{left.text ?? t('可分配')}</span></div>{/if}
    {#if lo > 0}{#each lines as p (p.id)}
      <div class="lk-note" class:flip={p.flip} class:brief={p.brief} style:transform="translate({p.x + p.dl}px,{p.top}px)" style:width="{p.w + 2}px" style:opacity={txt * clamp(note.v) * still * (match && !match(byId.get(p.id)) ? .3 : 1)} inert={note.v < .5} out:fade={{ duration: DUR.quick }} role="group" aria-label={p.name} use:hover={over(p.id)}>
        <button type="button" class="lk-nt" onclick={() => pick(p.id)}><b>{p.name}</b><span class={stale ? '' : 'lk-' + toneOf(p.n)}>{p.n.short}</span></button>
        {#if p.n.act && !stale}<Act busy={p.n.busy} onclick={() => onact?.(p.id)}>{p.n.act}</Act>{/if}
      </div>{/each}{/if}
    {@render front?.(g)}
  {/if}
</div>
