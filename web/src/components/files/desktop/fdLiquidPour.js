// 工作空间 · 桌面版工具栏的下拉菜单：从按钮那块玻璃里「倒」出来。只管物理和形状，不碰 DOM（fdLiquid.svelte.js 负责摆放与绘制）。
//   展开：胶囊底下挂出一滴，往下落、往两边铺开（上沿 k520 ζ.85、下沿 k240 ζ.74 过冲约 5px、两侧 k560 ζ.82），中间一段颈子连着；
//         110ms 起 70ms 内颈子收细、断开（时间曲线：软弹簧会拖到三四百毫秒才断），断开时胶囊被反冲往上一弹、菜单上沿起一道小波纹；
//         液面横向铺过 78% 起，内容从上往下一行行浮出来（不缩放、不切字）。菜单停在胶囊下面 8px，谁也不盖。
//   收起（约 0.2s）：底边先往上收、越收越快，宽度过三成才收窄成一股，最后上沿经颈子吸回胶囊；收完 onCatch（胶囊接住、鼓一下）。
//   中途再点：从当前的形状和速度掉头。
// 坐标都是工具栏局部坐标（同液态皮肤的画布）。
import { Spr, clamp, lerp, sstep } from '../../../lib/liquid/spr.js';

export const POUR_GAP = 8;        // 菜单离胶囊底
const NECK = 14, FUSE = 15;       // 颈子粗细、融合半径
const PINCH = .11, PINCH_DUR = .07;
const BODY_G = 1e4;               // 菜单本体所在的组号（和工具栏上各件的组号错开）

/**
 * host：胶囊的框 {x, y, w, h}；btnX：按的那枚钮的中线；w / h：菜单终态宽高；barW：工具栏宽；maxH：菜单最多多高
 */
export function createPour({ host, btnX, w, h, barW, maxH = Infinity, reduce = false }) {
  const Cb = host.y + host.h;
  const right = host.x + host.w / 2 > barW / 2;
  const x = clamp(right ? host.x + host.w - w : host.x, 8, Math.max(8, barW - 8 - w));
  const H = Math.max(Math.min(h, maxH), Math.min(h, 120));
  const Mr = { x, y: Cb + POUR_GAP, w, h: H, tall: H < h };
  const px = clamp(btnX, Mr.x + 18, Mr.x + w - 18);
  const S = {
    T: new Spr(Cb - 13, 520, .85, .02), B: new Spr(Cb - 1, 240, .74, .02),
    L: new Spr(px - 9, 560, .82, .02), R: new Spr(px + 9, 560, .82, .02),
    stemG: new Spr(0, 1200, 1, .02), cf: new Spr(0, 700, 1, .1),
  };
  const st = { phase: 'open', t: 0, broken: false, k: FUSE, stem: 0, cq: 0, c0: null, dur: .2, done: false };
  S.T.to(Mr.y); S.B.to(Mr.y + H); S.L.to(Mr.x); S.R.to(Mr.x + w); S.stemG.to(NECK);
  if (reduce) { for (const s of [S.T, S.B, S.L, S.R]) s.jump(s.t); S.stemG.jump(NECK); S.cf.jump(H + 30); st.k = 0; st.stem = 0; st.broken = true; st.t = 1; }

  function cur() {
    const T = S.T.x, B = Math.max(S.B.x, T + 2), L = S.L.x, R = Math.max(S.R.x, L + 2), ww = R - L, hh = B - T;
    const fit = clamp(Math.min(ww / Mr.w, hh / Mr.h), 0, 1);
    return { T, B, L, R, r: Math.min(ww / 2, hh / 2, 16 + 44 * (1 - fit) * (1 - fit)) };
  }

  return {
    Mr, Cb, px,
    get phase() { return st.phase; },
    get broken() { return st.broken; },
    get done() { return st.done; },
    close(reduce = false) {
      if (st.phase === 'close') return;
      st.phase = 'close'; st.cq = 0;
      st.c0 = { T: S.T.x, B: S.B.x, L: S.L.x, R: S.R.x, k: st.k, st: st.stem };
      st.dur = .2 * clamp((S.B.x - S.T.x) / Mr.h, .55, 1);
      if (reduce) st.cq = st.dur;
    },
    reopen() {
      if (st.phase === 'open') return;
      st.phase = 'open';
      const c = clamp(st.k / FUSE, 0, 1);
      st.t = st.broken ? 1 : c > .99 ? 0 : PINCH + PINCH_DUR * (1 - c);
      S.stemG.jump(Math.max(st.stem, NECK));
      for (const [s, t] of [[S.T, Mr.y], [S.B, Mr.y + Mr.h], [S.L, Mr.x], [S.R, Mr.x + Mr.w]]) s.to(t);
      S.cf.jump(Math.max(0, S.B.x - Mr.y - 40)).to(Mr.h + 30);
    },
    /** 推进一帧。on.onBreak：颈子断开；on.onCatch：收完；on.sweep(L, R, T)：液面此刻扫到哪（调用方让扫到的邻钮沉一下）。返回还在不在动 */
    step(dt, on = {}) {
      if (st.done) return false;
      if (st.phase === 'open') {
        st.t += dt;
        const na = 1 - sstep(PINCH, PINCH + PINCH_DUR, st.t);
        S.stemG.step(dt);
        st.k = FUSE * na; st.stem = S.stemG.x * na;
        if (S.cf.t === 0 && (S.R.x - S.L.x) / Mr.w > .78) S.cf.to(Mr.h + 30);
        for (const s of [S.T, S.B, S.L, S.R, S.cf]) s.step(dt);
        if (!st.broken && st.t > .05 && st.k < 1.6) {
          st.broken = true;
          S.T.kick(70);
          on.onBreak?.();
        }
        on.sweep?.(S.L.x, S.R.x, S.T.x);
        return !(S.T.idle && S.B.idle && S.L.idle && S.R.idle && S.cf.idle && S.cf.t > 0 && st.t > PINCH + PINCH_DUR + .01);
      }
      st.cq += dt;
      const q = clamp(st.cq / st.dur, 0, 1), c = st.c0;
      const set = (s, v) => { s.v = (v - s.x) / Math.max(dt, 1e-4); s.x = v; s.t = v; };
      set(S.B, lerp(c.B, Cb - 1, Math.pow(q, 1.45)));
      set(S.T, lerp(c.T, Cb - 13, Math.pow(sstep(.3, 1, q), 1.5)));
      const wq = sstep(.28, .9, q);
      set(S.L, lerp(c.L, px - 9, wq)); set(S.R, lerp(c.R, px + 9, wq));
      st.k = Math.max(c.k * (1 - sstep(0, .2, q)), FUSE * sstep(.35, .7, q));
      st.stem = Math.max(c.st * (1 - sstep(0, .2, q)), NECK * sstep(.35, .65, q));
      if (st.k > 1.6) st.broken = false;
      if (q >= 1) { st.done = true; on.onCatch?.(); return false; }
      return true;
    },
    /**
     * 形状图元：hostG＝胶囊那块玻璃的组号。
     * 胶囊和菜单只经颈子相连——组 A（胶囊 ∪ 颈子 ∪ 只在液滴离开胶囊口之前才有的本体直连）、组 B（颈子 ∪ 本体），组间硬并集：
     * 让两块平行的边直接平滑并集会在它们之间结出横向的「蹼」。断开之后只剩本体。
     */
    prims(hostG, out = []) {
      if (st.done) return out;
      const { T, B, L, R, r } = cur(), k = Math.max(0, st.k), sw = Math.max(0, st.stem);
      const body = { x: L, y: T, w: R - L, h: B - T, r, body: true };
      if (st.broken) { out.push({ ...body, g: BODY_G }); return out; }
      const stem = sw > 1.5 && T > Cb - 6 ? { x: px - sw / 2, y: Cb - 8, w: sw, h: Math.max(1, T + 8 - (Cb - 8)), r: sw / 2 } : null;
      const kCB = k * (1 - sstep(Cb - 6, Cb + 1, T));
      if (stem) out.push({ ...stem, k, g: hostG });
      out.push({ ...body, k: kCB, g: hostG });
      if (stem) out.push({ ...stem, g: BODY_G });
      out.push({ ...body, k: stem ? k : 0, g: BODY_G });
      return out;
    },
    /** 摆放用：形状此刻的框、圆角、内容显影前沿、内容整体淡出、能不能点 */
    view() {
      const c = cur();
      const fade = st.phase === 'close' ? 1 - sstep(0, .32, st.cq / st.dur) : 1;
      const spread = st.phase === 'open' ? sstep(.86, .95, (c.R - c.L) / Mr.w) : 1;
      return {
        ...c, front: Math.min(c.B - Mr.y, S.cf.x), fade, spread,
        grown: clamp((c.B - c.T) / Mr.h, 0, 1),
        live: st.phase === 'open' && st.broken,
        settled: st.phase === 'open' && st.broken && S.B.idle && S.T.idle,
      };
    },
    /** 一行内容此刻的不透明度（rowBottom：这一行底边离菜单顶多远） */
    rowAlpha(rowBottom, v = this.view()) { return sstep(rowBottom - 22, rowBottom + 2, v.front) * v.fade * v.spread; },
  };
}
