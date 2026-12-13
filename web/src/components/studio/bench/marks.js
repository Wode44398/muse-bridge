// 裁切标（照样稿 bench.js 的 drawMarks）：作品四角外各一对套准线（离边 7px、长 14px）、上沿正中一个套准圈、
// 左下角等宽的「宽 × 高 · 比例」；手机上这一版的说明写在同一行右端。
// 内容没变就不重建（重建一次，带着 .draw 的线会从头再画一遍）；位置每帧跟着画面走，由画布的那一个驱动调。
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function marksMarkup({ x, y, w, h }, { size = '', op = '' } = {}) {
  const g = 7, L = 14, X1 = x + w, Y1 = y + h, r = 4.5, cx = x + w / 2, cy = y - 18;
  const seg = (x1, y1, x2, y2, d) => `<line class="ln" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" style="--len:${L};--d:${d}ms"/>`;
  const corners = [[x, y, -1, -1], [X1, y, 1, -1], [x, Y1, -1, 1], [X1, Y1, 1, 1]];
  let out = corners.map(([px, py, sx, sy], i) => seg(px + sx * g, py, px + sx * (g + L), py, i * 60) + seg(px, py + sy * g, px, py + sy * (g + L), i * 60 + 30)).join('');
  out += `<circle class="rg" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" style="--len:30;--d:240ms"/>` + seg(cx - 9, cy, cx + 9, cy, 260) + seg(cx, cy - 9, cx, cy + 9, 280);
  const ty = (Y1 + 18).toFixed(1);
  if (size) out += `<text class="sz" x="${(x + 22).toFixed(1)}" y="${ty}">${esc(size)}</text>`;
  if (op) out += `<text class="op" text-anchor="end" x="${(X1 - 22).toFixed(1)}" y="${ty}">${esc(op)}</text>`;
  return out;
}

/** 摆好裁切标：svg 是舞台上铺满的那块；draw = true 时一笔笔画出来（打开、换画框时），之后只跟着挪 */
export function paintMarks(svg, rect, text, draw = false, delay = 0) {
  if (!svg) return;
  const out = marksMarkup(rect, text);
  const changed = svg._last !== out;
  const fresh = changed || draw;
  if (fresh) { svg.innerHTML = out; svg._last = out; }
  // 两段字挤到一起时，右边那段让位
  const sz = svg.querySelector('.sz'), op = svg.querySelector('.op');
  if (sz && op) { try { if (sz.getComputedTextLength() + op.getComputedTextLength() + 60 > rect.w) op.remove(); } catch {} }
  // 尺寸字比两根下竖线之间还宽（竖长的画面、手机上）：字挪到正中，那两根竖线不画，免得从字中间穿过
  if (fresh && sz) {
    try {
      if (sz.getComputedTextLength() + 44 > rect.w) {
        sz.setAttribute('x', (rect.x + rect.w / 2).toFixed(1)); sz.setAttribute('text-anchor', 'middle');
        const ln = svg.querySelectorAll('line.ln');
        ln[7]?.remove(); ln[5]?.remove();
      }
    } catch {}
  }
  if (draw) {
    // delay：画面飞进来的途中先不画（backwards 填充让线在延时里保持没画的样子），落定前后才一笔笔画出来
    clearTimeout(svg._t);
    svg.style.setProperty('--bw-mark-delay', Math.max(0, Math.round(delay)) + 'ms');
    svg.classList.remove('draw'); void svg.getBoundingClientRect(); svg.classList.add('draw');
    svg._t = setTimeout(() => svg.classList.remove('draw'), 1000 + delay);
  } else if (changed && svg.classList.contains('draw')) {
    // 还在画的途中画面挪了（缩放、窗口变了）：直接画完，不然重建出来的线会带着延时从头再画一遍。
    // 内容没变的重排（别处量了一下尺寸）不算，画到一半的线接着画
    clearTimeout(svg._t);
    svg.classList.remove('draw');
  }
}
