// 卡的形状与画法。形状 = 圆角矩形 + 四条边各自鼓出 / 吸进多少；水珠、胶囊、卡片是同一个函数在不同尺寸下的样子。
// 投影、补厚、边光画在同一张画布上；底是画布下面的圆角矩形（slab.js），鼓出它的那几像素也由画布补，同一帧提交。
const H = Math.PI / 2, ARC = 10, EDGE = 6;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** 一圈点。box = { cx, cy, hw, hh }，r 圆角，bow = [左, 右, 上, 下]（正 = 往外鼓） */
export function outline({ cx, cy, hw, hh }, r, bow) {
  const rr = Math.min(r, hw, hh), ix = hw - rr, iy = hh - rr, pts = [];
  const cap = Math.min(hw, hh) * 0.3, B = bow.map((b) => cap * Math.tanh(b / cap));
  const put = (x, y) => {
    const u = x / hw, w = y / hh;
    pts.push([cx + x + (u > 0 ? B[1] : -B[0]) * (1 - w * w) * Math.abs(u), cy + y + (w > 0 ? B[3] : -B[2]) * (1 - u * u) * Math.abs(w)]);
  };
  const corner = (ox, oy, from) => { for (let i = 0; i <= ARC; i++) { const a = from + (H * i) / ARC; put(ox + rr * Math.cos(a), oy + rr * Math.sin(a)); } };
  const edge = (x0, y0, x1, y1) => { for (let i = 1; i < EDGE; i++) put(x0 + ((x1 - x0) * i) / EDGE, y0 + ((y1 - y0) * i) / EDGE); };
  corner(-ix, -iy, Math.PI); edge(-ix, -hh, ix, -hh);
  corner(ix, -iy, -H); edge(hw, -iy, hw, iy);
  corner(ix, iy, 0); edge(ix, hh, -ix, hh);
  corner(-ix, iy, H); edge(-hw, iy, -hw, -iy);
  return pts;
}

/** 形状里最大的那个圆角矩形：往里吸的边跟着收，往外鼓的边不跟。box = [cx, cy, hw, hh] */
export function innerBox([cx, cy, hw, hh], r, bow) {
  const cap = Math.min(hw, hh) * 0.3, B = bow.map((b) => Math.min(0, cap * Math.tanh(b / cap)));
  const w = hw * 2 + B[0] + B[1], h = hh * 2 + B[2] + B[3];
  return { x: cx - hw - B[0], y: cy - hh - B[2], w, h, r: Math.min(r, w / 2, h / 2) };
}

/** 点连成光滑闭合曲线：过每两点的中点、以点为控制点 */
export function svgPath(pts) {
  const n = pts.length, f = (v) => v.toFixed(2);
  const mid = (i) => [(pts[i % n][0] + pts[(i + 1) % n][0]) / 2, (pts[i % n][1] + pts[(i + 1) % n][1]) / 2];
  const s = mid(n - 1);
  let d = `M${f(s[0])} ${f(s[1])}`;
  for (let i = 0; i < n; i++) { const m = mid(i); d += `Q${f(pts[i][0])} ${f(pts[i][1])} ${f(m[0])} ${f(m[1])}`; }
  return d + 'Z';
}

// 边光亮度跟着边的朝向走。整圈只用一个锥形渐变：四个角各按「从卡心看过去的角度 → 那一点的法线」取几个色标，直边自然是一个亮度。
// 分段描边会在接头处亮一点或暗一道，一个渐变描一整圈就没有接头。
function rimPaint(g, { cx, cy, hw, hh }, r, e, turn, gain) {
  const rr = Math.min(r, hw, hh), ix = hw - rr, iy = hh - rr, L = (e.from * Math.PI) / 180 + turn, T = Math.PI * 2;
  // along：同一条直边上也不一样亮，离光近的那头亮。整圈一样亮的边看着是塑料壳的包边
  const K = e.along || 0, lum = (phi, x = 0, y = 0) => {
    const d = Math.cos(phi - L), at = (x / hw) * Math.cos(L) + (y / hh) * Math.sin(L);
    return clamp((e.base + (e.peak - e.base) * sstep(e.wrap, 1, d) * clamp(1 - K + K * at, 0, 1.1) + (e.back - e.base) * sstep(e.wrap, 1, -d) * clamp(1 - K - K * at, 0, 1.1)) * gain);
  };
  const stops = [];
  for (const [ox, oy, from] of [[ix, iy, 0], [-ix, iy, H], [-ix, -iy, Math.PI], [ix, -iy, -H]]) {
    for (let i = 0; i <= 6; i++) { const a = from + (H * i) / 6, x = ox + rr * Math.cos(a), y = oy + rr * Math.sin(a); stops.push([(Math.atan2(y, x) + T) % T / T, lum(a, x, y)]); }
  }
  stops.sort((a, b) => a[0] - b[0]);
  const gr = g.createConicGradient(0, cx, cy);
  gr.addColorStop(0, `rgba(255,255,255,${lum(0, hw, 0).toFixed(3)})`);
  for (const [t, a] of stops) gr.addColorStop(clamp(t), `rgba(255,255,255,${a.toFixed(3)})`);
  gr.addColorStop(1, `rgba(255,255,255,${lum(0, hw, 0).toFixed(3)})`);
  return gr;
}

/** 一张固定大小的画布（capW × capH 加四周 pad），动的时候只重画、不改尺寸 */
export function painter(canvas, capW, capH, pad) {
  const d = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.ceil((capW + pad * 2) * d); canvas.height = Math.ceil((capH + pad * 2) * d);
  canvas.style.width = canvas.width / d + 'px'; canvas.style.height = canvas.height / d + 'px';
  const g = canvas.getContext('2d'), far = canvas.width * 2;
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(4)})`;
  return {
    d,
    clear() { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); },
    /** 底本身是画布下面那个元素的背景色（画布丢了字也还有底可看），这里画影子、边光、中间补厚的那一层，和形状鼓出那个元素的几像素底。
     *  box / r / pts：形状（画布内的 CSS 像素）；base、solid：底多厚、那个元素的圆角矩形；core：中间再补多厚；ring：靠边多宽一圈不补，[左右, 上下]（透镜的那一圈；没有透镜时用材质的 band 化开）；lift：离底多高（投影大小）；touch：{ x, y, k }；dim：叠在后面时暗多少 */
    draw({ box, r, pts, m, core = 0, base = 0, solid = null, ring = null, lift = 1, turn = 0, gain = 1, touch = null, dim = 0 }) {
      this.clear();
      g.setTransform(d, 0, 0, d, 0, 0);
      const path = new Path2D(svgPath(pts));
      // 只在形状加投影够得到的范围里画：水珠很小，不该按整张卡的面积算模糊
      const x0 = Math.floor(box.cx - box.hw - pad), y0 = Math.floor(box.cy - box.hh - pad);
      g.save(); g.beginPath(); g.rect(x0, y0, Math.ceil(box.hw * 2 + pad * 2) + 1, Math.ceil(box.hh * 2 + pad * 2) + 1); g.clip();
      // 投影：形状画到画布外，只留影子
      const drop = (s, c, a, k) => {
        g.save(); g.shadowColor = rgba(c, a); g.shadowBlur = s.blur * k * d; g.shadowOffsetX = far; g.shadowOffsetY = s.y * k * d;
        g.translate(-far / d, 0); g.fillStyle = '#000'; g.fill(path); g.restore();
      };
      if (lift > 0.01) { drop(m.shadow, m.shadow.c, m.shadow.a * Math.min(1, lift), 0.4 + 0.6 * lift); drop(m.contact, m.shadow.c, m.contact.a * Math.min(1, lift), 1); }
      if (m.hair) { g.strokeStyle = rgba(m.hair, m.hair[3]); g.lineWidth = 1.2; g.stroke(path); }
      // 形状里面先掏干净：底是半透的，影子留在里面会发灰
      g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000'; g.fill(path);
      g.globalCompositeOperation = 'source-over';
      g.save(); g.clip(path);
      if (solid && base > 0.004) {
        const rest = new Path2D(); rest.rect(0, 0, capW + pad * 2, capH + pad * 2); rest.roundRect(solid.x, solid.y, solid.w, solid.h, solid.r);
        g.fillStyle = rgba(m.base, base); g.fill(rest, 'evenodd');
      }
      // 里侧两道一次成形的高斯内阴影，往里连续化开，没有台阶：中间补厚、靠边留薄（玻璃的透），下沿沉一点（一滴的厚）
      const inner = (mode, color, blur, dy) => {
        const inv = new Path2D(); inv.rect(-pad, -pad, capW + pad * 4, capH + pad * 4); inv.addPath(path);
        g.save(); g.globalCompositeOperation = mode; g.shadowColor = color; g.shadowBlur = blur * d; g.shadowOffsetX = far; g.shadowOffsetY = dy * d;
        g.translate(-far / d, 0); g.fillStyle = '#000'; g.fill(inv, 'evenodd'); g.restore();
      };
      if (core > 0.004) { g.fillStyle = rgba(m.base, core); g.fill(path);
        // 有透镜时照透镜那一圈的剖面薄下去（lens.js 的 sstep(0, 0.8)）：两边对不上，黑底上靠边会多出一道灰
        if (ring) {
          const k = ring[1] / ring[0];      // 上下和左右不一样宽：先把形状按比例压扁，再拉回来描
          g.save(); g.globalCompositeOperation = 'destination-out'; g.shadowColor = '#000'; g.shadowBlur = (ring[0] + ring[1]) * 0.213 * d; g.shadowOffsetX = far;
          g.translate(-far / d, 0); g.scale(1, k); g.strokeStyle = '#000'; g.lineWidth = ring[0] * 1.2; g.stroke(new Path2D(svgPath(pts.map(([x, y]) => [x, y / k])))); g.restore();
        }
        else inner('destination-out', '#000', m.band * 2, 0);
      }
      if (m.ink) {      // 墨层：底下那层元素背景已经铺了最淡的那一份（ink 的底），这里补出上浓下淡
        const [top, at, knee, bot] = m.ink, add = (a) => rgba(m.base, 1 - (1 - a) / (1 - bot)), gr = g.createLinearGradient(0, box.cy - box.hh, 0, box.cy + box.hh);
        for (let i = 0; i <= 12; i++) { const t = i / 12, a = t < at ? top + (knee - top) * (t / at) ** 1.5 : knee + (bot - knee) * Math.sin((((t - at) / (1 - at)) * Math.PI) / 2); gr.addColorStop(t, add(a)); }
        g.fillStyle = gr; g.fill(path);
      }
      if (dim > 0.002) { g.fillStyle = `rgba(0,0,0,${dim.toFixed(4)})`; g.fill(path); }
      if (m.thick) inner('source-over', rgba(m.thick, m.thick[3]), 16, -7);
      if (touch && touch.k > 0.004) {
        const gr = g.createRadialGradient(touch.x, touch.y, 0, touch.x, touch.y, 130);
        gr.addColorStop(0, rgba(m.press, m.press[3] * touch.k)); gr.addColorStop(1, rgba(m.press, 0));
        g.fillStyle = gr; g.fillRect(0, 0, capW + pad * 2, capH + pad * 2);
      }
      // 边光：一条细线，里侧跟一层很快化开的柔光
      const rim = rimPaint(g, box, r, m.rim, turn, gain);
      g.strokeStyle = rim;
      for (const [w, a] of [[m.rim.core || 1, 1], [2.4, m.rim.soft * 0.5], [4.2, m.rim.soft * 0.3], [6.4, m.rim.soft * 0.2]]) { g.globalAlpha = a; g.lineWidth = w * 2; g.stroke(path); }
      g.restore(); g.restore(); g.globalAlpha = 1;
    },
  };
}
