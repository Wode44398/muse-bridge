// 主页账户胶囊长成菜单的运动与几何（components/login/AccountMenu.svelte 用）。只算数，不碰 DOM。
//
// 宽、高各一根弹簧：展开时先往左抽开一截再往下坠，收起时先提上来再往右收拢。圆角、材质、名字的位置、每格显出来多少
// 都由这两个进度算，所以途中掉头没有接缝。弹簧按固定小步积分，帧间隔忽长忽短轨迹也不变。
export const PILL = { h: 40, min: 76, max: 240, pad: 15 };
export const MENU = { head: 46, cell: 81, inset: 10, pad: 22, gap: 20, radius: 30, maxW: 340, serverMax: 150 };
export const MENU_H = MENU.head + MENU.cell + MENU.inset;
const CELL_W = [98, 98, 98, 81, 74];                 // 一排几格时每格多宽

const PERIOD = 0.5;                                  // 展开的周期（秒），越大越慢
const STEP = 1 / 240;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (e0, e1, v) => { const t = clamp01((v - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

/** 胶囊与菜单各多大。nameW / serverNameW：两行字的自然宽度；serverExtra：服务器名旁边的色点与箭头；n：几格；room：右上角往左最多能用多宽；vw：视口宽 */
export function sizes({ nameW, serverNameW, serverExtra = 0, n, room, vw }) {
  const sw = Math.min(serverNameW, MENU.serverMax) + serverExtra;
  const pillW = Math.round(Math.min(Math.max(PILL.min, nameW + PILL.pad * 2), PILL.max, vw * 0.5));
  const want = Math.max(n * CELL_W[Math.min(n, 4)] + MENU.inset * 2, MENU.pad * 2 + nameW + MENU.gap + sw);
  return { nameW, serverW: sw, serverCut: serverNameW > MENU.serverMax, pillW, menuW: Math.round(Math.min(want, MENU.maxW, room)) };
}

/** 此刻每样东西在哪。A 宽的进度，B 高的进度（都可能略过冲） */
export function layout(A, B, z) {
  const w = Math.max(PILL.h, lerp(z.pillW, z.menuW, A)), h = Math.max(PILL.h * 0.9, lerp(PILL.h, MENU_H, B));
  const inPill = Math.min(z.nameW, z.pillW - PILL.pad * 2 + 2);
  const nameW = Math.min(z.nameW, lerp(z.pillW - PILL.pad * 2 + 2, z.menuW - MENU.pad * 2 - z.serverW - MENU.gap, clamp01(A)));
  const nameX = lerp((z.pillW - inPill) / 2, MENU.pad, A), nameY = lerp(PILL.h / 2, 26, B) - 10;
  // 服务器名在右边钉着：等名字让开了才显出来
  const clear = w - nameX - nameW - MENU.pad - z.serverW;
  return {
    w, h, r: Math.min(lerp(PILL.h / 2, MENU.radius, clamp01(B * 1.3)), h / 2),
    tone: smooth(0.05, 0.8, A * 0.4 + B * 0.6),      // 玻璃从 Dock 的清档过渡到托字的一档
    nameX, nameY, nameW, cut: z.nameW > nameW + 1,
    server: smooth(4, 26, clear) * smooth(0.6, 0.98, A),
    gate: smooth(0.6, 0.93, B),                      // 格子最多显出来多少：收起时先于玻璃退干净，不会露到外面
    drop: (h - MENU_H) * 0.62,                       // 格子跟着玻璃的下沿走
  };
}

const spring = (x) => ({ x, v: 0, t: x });
function push(s, period, zeta, h) { const w = (2 * Math.PI) / period; s.v += (-w * w * (s.x - s.t) - 2 * zeta * w * s.v) * h; s.x += s.v * h; }
const still = (s, e) => Math.abs(s.x - s.t) < e && Math.abs(s.v) < e * 12;
const land = (s, x) => { s.x = s.t = x; s.v = 0; };
export const HOLD = { none: 0, hover: 1, down: 2 };
const washOf = (hold) => (hold === HOLD.down ? 1 : hold ? 0.6 : 0);

export function accountMotion() {
  const w = spring(0), h = spring(0);
  let open = false;
  const cells = [];                                  // 每格 { show 显出来的进度, act 图标小动作（1 到底、0 静止）, hold 按着 / 悬停, wash 底的浓度 }
  const hideCell = (c) => { land(c.show, 0); land(c.act, 1); };
  const cellBusy = (c) => !still(c.show, 1e-3) || !(still(c.act, 1e-3) || c.show.x < 0.25) || c.wash !== washOf(c.hold);
  return {
    get A() { return w.x; },
    get B() { return h.x; },
    get open() { return open; },
    /** 合着、停稳了：就是一枚胶囊 */
    get resting() { return !open && w.x === 0 && h.x === 0; },
    cells,
    setCount(n) {
      while (cells.length < n) cells.push(open ? { show: spring(1), act: spring(0), hold: 0, wash: 0 } : { show: spring(0), act: spring(1), hold: 0, wash: 0 });
      cells.length = n;
    },
    /** 开合。目标在这一刻就定：第一次回调可能和触发同一时刻、时间差是 0，不能被当成已经停稳 */
    set(v) {
      open = v;
      if (v) w.t = 1; else { h.t = 0; for (const c of cells) c.hold = 0; }
    },
    hold(i, v) { if (!cells[i] || cells[i].hold === v) return false; cells[i].hold = v; return true; },
    /** 不演动效：直接到位 */
    snap() {
      land(w, open ? 1 : 0); land(h, open ? 1 : 0);
      for (const c of cells) { if (open) { land(c.show, 1); land(c.act, 0); } else hideCell(c); c.wash = washOf(c.hold); }
    },
    /** 推进 dt 秒，返回还在不在动 */
    step(dt) {
      for (; dt > 1e-9; dt -= STEP) {
        const d = Math.min(STEP, dt);
        if (open) {
          w.t = 1; if (w.x > 0.1) h.t = 1;
          push(w, PERIOD * 0.86, 0.9, d); push(h, PERIOD, 0.84, d);
        } else {
          h.t = 0; if (h.x < 0.74) w.t = 0;
          push(h, 0.3, 1, d); push(w, 0.3, 1, d);
        }
        cells.forEach((c, i) => {
          if (open && h.x > 0.6 + (cells.length - 1 - i) * 0.11) c.show.t = 1;   // 从胶囊那一侧数过来依次落下
          if (!open && h.x < 0.4) hideCell(c);
          push(c.show, 0.34, 0.86, d);
          if (c.show.t) c.act.t = c.hold ? 1 : 0;
          if (c.show.x > 0.25 || c.hold) push(c.act, 0.46, 0.62, d);
          const to = washOf(c.hold);
          c.wash += (to - c.wash) * (1 - Math.exp(-d / (to > c.wash ? 0.03 : 0.11)));
          if (Math.abs(c.wash - to) < 0.004) c.wash = to;
        });
      }
      if (!still(w, 4e-4) || !still(h, 4e-4) || w.t !== h.t || cells.some(cellBusy)) return true;
      land(w, w.t); land(h, h.t);
      return false;
    },
  };
}
