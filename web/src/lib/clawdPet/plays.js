// 你碰他时的反应：点（按点在哪、连着点了几下）、按住蓄力、鼠标凑近 / 撞 / 敲 / 绕圈 / 蹭 / 悬在头顶逗他。
// 写法和 scenes.js 的 REACT 一样（并进同一张表）：每拍 yield 一次；cut = 可以顶掉上一个还没演完的反应；low = Claude 干活时不演。
// p.fx 是他身边冒出来的小东西（fx.js）；_show 的 sq = 身子压扁（正数）或者踮脚（负数）几格。
import { ACTS } from './acts.js';
import { clamp } from './util.js';

// 原地起跳。k = 蓄了多少力（0–1）：跳得越高、滞空越久；落地压扁，再回弹一下
function* leap(p, k, o = {}) {
  const pet = p.pet, top = Math.min(Math.round(7 + 13 * k), p.S.ext.u - 19), n = 5 + Math.round(4 * k);
  pet._show('Jumping', 5); p.sfx('jump'); yield;                                   // 蹬地：整个人拉长
  for (let i = 1; i <= n; i++) {
    const t = i / (n + 1), h = Math.round(top * 4 * t * (1 - t));
    const f = t < 0.42 ? ['Jumping', i % 2 ? 6 : 7] : t < 0.62 ? (k > 0.6 || o.happy ? ['JumpingHappy', 8] : ['Jumping', 8]) : ['Jumping', 12];
    pet._show(f[0], f[1], { air: true, dy: -h }); yield;
  }
  pet._show('Jumping', 13); p.sfx('land'); p.fx.dust(); yield 2;                   // 落地：压扁、脚边扬灰
  pet._show('Looking', 0, { sq: -1 }); yield;                                      // 回弹过头一格
  pet._show('Jumping', 15); yield;
}

export const PLAYS = {
  /* ---------- 点 ---------- */
  // 拍头：被按下去、闭眼，弹回来眯眼笑。连着拍到第三下回你一颗心
  pat: { cut: true, run: function* (p, o) {
    const pet = p.pet;
    pet._show('Disappointed', 6, { sq: 1 }); yield;
    pet._show('Disappointed', 6, { sq: 2 }); yield 2;
    pet._show('Excited', 5, { sq: -1 }); p.fx.hearts(1); yield;
    pet._show('Excited', 5); yield 2; pet._show('Excited', 6); yield 2;
    if (o.n && o.n % 3 === 0) { p.fx.hearts(2, true); yield* ACTS.heart.run(p); }
  } },
  // 双击：比心，心一颗颗往上飘
  heartBurst: { cut: true, run: function* (p) { p.fx.hearts(3); yield* ACTS.heart.run(p); p.fx.hearts(2); } },
  // 连点第三下：被挠得直抖，冒音符
  tickle: { cut: true, run: function* (p) {
    const pet = p.pet;
    yield* p.seq('Excited', 3, 4);
    for (let i = 0; i < 12 && !p.stop; i++) { pet._show('Excited', 5 + (i % 2), { dy: i % 2 ? 0 : -1 }); if (i % 4 === 1) p.fx.notes(1); yield; }
    yield* p.seq('Excited', 21, 22);
  } },
  // 第四下：转一整圈
  twirl: { cut: true, run: function* (p) { p.rate = 1.5; yield* ACTS.turn.run(p); } },
  // 第五下：晕了，头顶转星星
  poked: { cut: true, run: function* (p) { p.sfx('hit'); p.fx.stars(30); yield* p.loop('Dizzy', 6, 29, { n: 1, exits: [29] }); yield* p.seq('Dizzy', 30, 36); } },
  // 晕完还戳：不干了，钻进台面，只露半个脑袋盯着你。这时候点他一下就哄好了（见 engine 的 _tap）
  hideAway: { cut: true, run: function* (p) {
    const pet = p.pet;
    p.fx.anger(); pet._show('Disappointed', 10); yield 4;
    yield* p.dive(); yield 6;
    for (const d of [15, 11, 9]) { pet._show('Looking', 0, { dy: d, cg: true }); yield; }
    for (let i = 0; i < 12 && !p.stop; i++) { if (i % 4 === 3) { pet._show('Disappointed', 6, { dy: 9, cg: true }); yield 2; } else { pet._show('Looking', pet._gazeFrame(), { dy: 9, cg: true }); yield 3; } }
    yield* p.rise();
  } },
  popOut: { cut: true, run: function* (p) { yield* p.rise(); p.fx.hearts(1); yield* leap(p, 0.25, { happy: true }); } },
  // 按住蓄力再松手：按得越久跳得越高
  leap: { cut: true, run: function* (p, o) { yield* leap(p, clamp(o.power ?? 0, 0, 1)); } },
  // 干活时被连着点：擦把汗，接着干
  busyPoke: { cut: true, run: function* (p) { p.fx.sweat(1); yield* p.seq('Waving', 4, 8); yield* p.seq('Waving', 7, 4); } },

  /* ---------- 鼠标 ---------- */
  // 鼠标从远处凑过来：踮一下脚，有时冒个感叹号
  notice: { low: true, run: function* (p) {
    const pet = p.pet, f = pet._gazeFrame();
    pet._show('Looking', f, { sq: -2 }); if (Math.random() < 0.4) p.fx.bang(); yield;
    pet._show('Looking', f, { sq: -1 }); yield 2;
    pet._show('Looking', f, { sq: 1 }); yield;
  } },
  // 被从侧面撞：歪过去，踉跄几步，再晃回来看你。o.dir = 被往哪边推
  bump: { cut: true, low: true, run: function* (p, o) {
    const pet = p.pet, d = o.dir > 0 ? 1 : -1, u = pet.u, sp = pet._span();
    pet._show('Swaying', d > 0 ? 19 : 10); p.sfx('hit'); p.fx.sweat(d); yield 2;
    for (let i = 0; i < 5; i++) {
      const nx = pet.pos.x + d * u * (i < 3 ? 2 : 1);
      if (sp && nx >= sp[0] && nx <= sp[1]) pet._moveBy(nx - pet.pos.x);
      pet._show('CrabWalking', 4 + i); yield;
    }
    pet._show('Swaying', d > 0 ? 8 : 17); yield 2;
    yield* p.stand(8);
  } },
  // 撞了三回：瞪你一眼，走开
  huff: { cut: true, low: true, run: function* (p, o) {
    const pet = p.pet, d = o.dir > 0 ? 1 : -1, u = pet.u, sp = pet._span();
    p.fx.anger();
    for (let i = 0; i < 3; i++) { pet._show('Disappointed', 10); yield 2; pet._show('Disappointed', 11); yield 2; }
    if (sp) yield* p.walk(clamp(Math.round((pet.pos.x + d * 22 * u) / u) * u, sp[0], sp[1]));
    yield* p.stand(6);
  } },
  // 从上面被敲了一下：压扁、迸出星星，晕一小会儿
  bonk: { cut: true, low: true, run: function* (p) {
    const pet = p.pet;
    pet._show('Jumping', 13, { sq: 1 }); p.sfx('hit'); p.fx.spark(1); p.fx.spark(-1); yield 2;
    pet._show('Jumping', 14); yield;
    p.fx.stars(12, 2); yield* p.loop('Dizzy', 6, 13, { n: 1 }); yield* p.seq('Dizzy', 30, 36);
  } },
  // 鼠标绕着他转：眼睛跟着转一圈，然后晕了。o.dir = 转的方向
  orbitDizzy: { low: true, run: function* (p, o) {
    const pet = p.pet, G = p.S.gaze, ring = ['1,0', '1,1', '0,2', '-1,1', '-1,0', '-1,-1', '0,-1', '1,-1'];
    if (o.dir < 0) ring.reverse();
    for (const k of ring) { pet._show('Looking', G[k] ?? 0); yield; }
    p.fx.stars(30); yield* p.loop('Dizzy', 6, 29, { n: 1, exits: [29] }); yield* p.seq('Dizzy', 30, 36);
  } },
  // 鼠标悬在头顶：跳起来够。o.h = 离头顶多少像素，o.n = 第几次
  reach: { low: true, run: function* (p, o) {
    const pet = p.pet, up = p.S.gaze['0,-1'] ?? 0;
    pet._show('Looking', up); yield 2;
    pet._show('Jumping', 4); yield 2;
    yield* leap(p, clamp(((o.h ?? 40) / pet.u - 4) / 16, 0.1, 1));
    if (o.n > 1) p.fx.sweat(1);
    pet._show('Looking', up); yield 5;
  } },
  // 够了三次够不着：垂下头，不玩了
  giveUp: { low: true, run: function* (p) { p.rate = 1.5; p.fx.sweat(-1); yield* p.seq('Disappointed', 6, 38, { exit: true }); } },
  // 鼠标停在他旁边：走过去，凑近看看是什么。o.x = 鼠标在哪
  comeLook: { low: true, run: function* (p, o) {
    const pet = p.pet, u = pet.u, sp = pet._span(); if (!sp || !(o.x >= 0)) return;
    const side = o.x > pet.pos.x ? 1 : -1, tx = clamp(Math.round((o.x - side * 18 * u) / u) * u, sp[0], sp[1]);
    if (Math.abs(tx - pet.pos.x) > 3 * u) yield* p.walk(tx);
    if (p.stop) return;
    p.fx.ask();
    yield* p.seq('LookingAround', 11, 14, { flip: side < 0 }); yield 6;
    yield* p.seq('LookingAround', 14, 11, { flip: side < 0 });
    pet.lookAt({ x: o.x, y: pet.pos.y - 6 * u }, 1800); yield* p.stand(14);
  } },
  // 鼠标在他身上来回蹭：眯眼蹭回来，一直蹭一直冒小心心；蹭得够久回你一颗心
  purr: { cut: true, run: function* (p) {
    const pet = p.pet, t0 = p.now;
    yield* p.seq('Excited', 3, 4);
    for (let i = 0; pet.clock.now < pet.purrUntil && !p.stop; i++) { pet._show('Excited', 5 + (i % 2)); if (i % 5 === 2) p.fx.hearts(1); yield; }
    yield* p.seq('Excited', 21, 22);
    if (p.now - t0 > 2200) { p.fx.hearts(2, true); yield* ACTS.heart.run(p); }
  } },
};
