// 记忆板的版面：把「版」排成报纸那样的几栏（纯函数，不碰 DOM；layout.test.js 直接测）。
// 规矩只有三条——
//   1. 每一版等宽：宽度 = 这张卡片此刻放得下几列看得清标题的卡（手机 3 列、侧栏卡 4 列、放大后 4–6 列）；
//   2. 每一版不超过一屏：一版按宽度推满卡片时，高度在一屏之内；装不下就续到下一页（标 2/3），小节尽量不拆；
//      同一版的续页在同一栏里紧贴上一页，底板连成一块；
//   3. 栏数跟着卡片的长宽比走：横宽的排成四五栏往右，全景正好铺满；窄的（手机、竖长的侧栏卡）全景按宽度取景、
//      允许比一屏高（overviewTall），换来更少更宽的栏，远景的版名读得全。
// 所以条目再多也只是多几版、多一栏，不会长成一条。
//
// 世界坐标里一律是固定尺寸（卡 232×116），缩放只换「看多细」，见 board.js。

export const L = Object.freeze({ CW: 232, CH: 116, G: 12, PAD: 22, HEAD: 82, TRAY: 38, COLGAP: 80, ROWGAP: 78, TOP: 84 });
// 浮在画布上下的控件各让出多少（版面按扣掉它们后的那块算一屏）
export const HUD = Object.freeze({ top: 58, bottom: 54 });
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 全景允许比一屏高多少（窄卡片往下拖着看，换来更宽的栏）。 */
export const overviewTall = (vw) => (vw < 520 ? 2.6 : vw < 760 ? 1.6 : 1);

/**
 * spec = { sheets: [{ id, title, kind: 'notes' | 'books' | 'ghost', trays: [{ id, title, ids: [卡 id…] }] }] }（model.arrange 的结果）
 * view = { w, h }（画布的 CSS 尺寸）
 * → { parts, cards: Map<id, { x, y, w, h, part, seg }>, order: 卡 id（阅读顺序）, W, H, SW, innerW, cap, kSheet, maxRows, margin, cols }
 *   parts[i] = 一页：{ sheet, segs, part, parts, count, x, y, w, h, col, joined（紧贴上一页）, joinNext }
 */
export function layoutBoard(spec, view) {
  const { CW, CH, G, PAD, HEAD, TRAY, COLGAP, ROWGAP } = L;
  const vw = Math.max(240, view.w), vh = Math.max(240, view.h);
  const wide = vw >= 880;
  const cap = wide ? clamp(Math.floor((vw - 28) / 212), 4, 6) : clamp(Math.floor((vw - 16) / 114), 3, 4);
  const innerW = cap * (CW + G) - G, SW = innerW + PAD * 2;
  const margin = vw < 520 ? 8 : 14;
  const kSheet = Math.min(1, (vw - margin * 2) / SW);
  const maxRows = clamp(Math.floor(((vh - HUD.top - HUD.bottom) / kSheet - HEAD - TRAY - PAD) / (CH + G)), 4, 14);
  const bc = cap >= 6 ? 3 : 2, BW = (innerW - G * (bc - 1)) / bc, BH = CH * 2 + G;

  // —— 一版拆成几页 ——
  const parts = [];
  for (const s of spec.sheets) {
    const book = s.kind === 'books';
    const cols = book ? bc : cap, unit = book ? 2 : 1;
    const mine = [];
    let cur = null, used = 0;
    const open = () => { cur = { sheet: s, segs: [] }; mine.push(cur); used = 0; };
    open();
    for (const t of s.trays) {
      const rows = [];
      for (let i = 0; i < t.ids.length; i += cols) rows.push(t.ids.slice(i, i + cols));
      let r = 0;
      while (r < rows.length) {
        const left = rows.length - r;
        let roomRows = Math.floor((maxRows - used) / unit);
        // 这一节放不下：前面已经排了小半版、这一节自己一版装得下 → 另起一页，别把它拆开
        if (left > roomRows + 1 && used > 0 && (roomRows < 2 || (left * unit <= maxRows + unit && used >= maxRows * 0.4))) { open(); roomRows = Math.floor(maxRows / unit); }
        const take = Math.max(1, left <= roomRows + 1 ? left : roomRows);   // 只多一行就不另起
        cur.segs.push({ tray: t, title: t.title, cont: r > 0, count: t.ids.length, rows: rows.slice(r, r + take), cw: book ? BW : CW, rh: book ? BH : CH });
        used += take * unit;
        r += take;
        if (r < rows.length) open();
      }
    }
    mine.forEach((p, i) => { p.part = i + 1; p.parts = mine.length; p.count = s.trays.reduce((a, t) => a + t.ids.length, 0); });
    for (const p of mine) {
      let h = HEAD;
      p.segs.forEach((sg) => { if (sg.title) h += TRAY; h += sg.rows.length * (sg.rh + G); });
      p.h = (p.segs.length ? h - G : HEAD + 190) + PAD;
      p.w = SW;
      parts.push(p);
    }
  }

  // —— 排栏：按顺序往下填，填到目标高度换栏；栏数挑长宽比最贴卡片的那个 ——
  const tot = parts.reduce((s, p) => s + p.h + ROWGAP, 0);
  const A = clamp((vw - margin * 2) / Math.max(160, (vh - HUD.top - HUD.bottom - 10) * overviewTall(vw)), 0.3, 2.2);
  let best = null;
  for (let C = 1; C <= Math.min(14, parts.length); C++) {
    const target = tot / C, cols = [[]], hs = [];
    let h = 0;
    for (const p of parts) {
      const col = cols[cols.length - 1], prev = col[col.length - 1];
      const join = !!prev && prev.sheet === p.sheet;
      const ph = p.h + (join ? 0 : ROWGAP);
      // 同一版的续页尽量跟在上一页后面，别从中间劈到下一栏
      if (col.length && h + ph * 0.5 > target * (join ? 1.3 : 1) && cols.length < C) { hs.push(h); cols.push([]); h = 0; }
      cols[cols.length - 1].push(p);
      h += p.h + ROWGAP;
      if (cols[cols.length - 1].length > 1 && join) h -= ROWGAP;
    }
    hs.push(h);
    const W = cols.length * SW + (cols.length - 1) * COLGAP, H = Math.max(...hs) - ROWGAP;
    const score = Math.abs(Math.log(W / H / A)) + 0.25 * (Math.max(...hs) - Math.min(...hs)) / Math.max(...hs);
    if (!best || score < best.score - 1e-9) best = { score, cols, W, H };
  }
  if (!best) best = { cols: [], W: SW, H: 400 };

  const cards = new Map();
  const order = [];
  best.cols.forEach((col, ci) => {
    let y = 0;
    col.forEach((p, pi) => {
      const prev = col[pi - 1];
      p.joined = !!prev && prev.sheet === p.sheet;
      if (p.joined) { y -= ROWGAP; prev.joinNext = true; } else p.joinNext = false;
      p.x = ci * (SW + COLGAP); p.y = y; p.col = ci;
      let cy = y + HEAD;
      for (const sg of p.segs) {
        if (sg.title) { sg.x = p.x + PAD; sg.y = cy; sg.w = innerW; cy += TRAY; }
        sg.y0 = cy;
        for (const row of sg.rows) {
          row.forEach((id, j) => { cards.set(id, { x: p.x + PAD + j * (sg.cw + G), y: cy, w: sg.cw, h: sg.rh, part: p, seg: sg }); order.push(id); });
          cy += sg.rh + G;
        }
        sg.y1 = cy;
      }
      y += p.h + ROWGAP;
    });
  });
  return { parts, cards, order, W: best.W, H: best.H, SW, innerW, cap, kSheet, maxRows, margin, cols: best.cols.length };
}
