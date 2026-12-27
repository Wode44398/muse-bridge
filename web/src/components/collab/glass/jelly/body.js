// 一块玻璃的果冻身体：一组欠阻尼的弹簧，推的全是形状（四边弓起、纵向伸缩、跟着手指偏一点），不推位置——
// 停下来以后只有形状在晃，块落在哪不变（一叠收起、详情收回时没有「往下沉一下」）。
// 力从两处来：
//   手指   按下：压扁、两头鼓出去、指下陷一块并亮起来；按着挪：整块朝手指伸过去，越拉越紧；松手：弹回来，晃两下停住
//   惯性   块在动或在变大时：朝前的边鼓、后面的边吸进去、垂直方向收窄；一停，攒着的形变自己晃完
// 弹簧按固定小步积分，帧间隔忽长忽短轨迹也不变。
export const JELLY = { freq: 4.1, zeta: 0.27, squash: 5, bulge: 3.6, dent: 2.4, reach: 8, flow: 1, glow: 1 };

const STEP = 1 / 240, TAU = Math.PI * 2;
const lim = (v, m) => m * Math.tanh(v / m);          // 软限幅：拉得越远越紧
const KEYS = ['e', 'l', 'r', 't', 'b', 'x', 'y', 'p'];

/** give：整块跟着手指变形多少（0 = 只在手指下亮起来；外面已经有自己按压手感的，如账户胶囊） */
export function jellyBody(give = 1) {
  const s = {}, v = {};
  for (const k of KEYS) { s[k] = 0; v[k] = 0; }
  let down = false, dx = 0, dy = 0, fx = 0, fy = 0, tx = 0, ty = 0, glow = 0, hover = 0, last = null, flow = { l: 0, r: 0, t: 0, b: 0 }, awake = false;
  return {
    s,
    get down() { return down; },
    get awake() { return awake; },
    /** 手指按下 / 挪动（坐标是块自己的 CSS 像素） */
    press(x, y) { down = true; tx = fx = x; ty = fy = y; dx = dy = 0; awake = true; },
    move(x, y) { if (!down) return; fx = x; fy = y; dx = x - tx; dy = y - ty; awake = true; },
    release() { if (!down) return; down = false; dx = dy = 0; awake = true; },
    hover(x, y, on) { if (down) return; if (on) { fx = x; fy = y; } hover = on ? 1 : 0; awake = true; },
    /** 惯性：rect 是块此刻在视口里的四条边；gain = 0 不算（页面滚动时块也在动，那不该晃） */
    feel(rect, dt, gain = 1) {
      if (last && dt > 0 && gain > 0) {
        const g = 0.0042 * JELLY.flow * gain;
        // 四条边各自往外走多快（像素 / 秒）
        const o = { l: (last.l - rect.l) / dt, r: (rect.r - last.r) / dt, t: (last.t - rect.t) / dt, b: (rect.b - last.b) / dt };
        const wide = o.l + o.r, tall = o.t + o.b;
        flow = { l: lim(o.l * g - tall * g * 0.38, 7), r: lim(o.r * g - tall * g * 0.38, 7), t: lim(o.t * g - wide * g * 0.3, 9), b: lim(o.b * g - wide * g * 0.3, 9) };
        if (Math.abs(flow.l) + Math.abs(flow.r) + Math.abs(flow.t) + Math.abs(flow.b) > 0.05) awake = true;
      } else flow = { l: 0, r: 0, t: 0, b: 0 };
      last = rect;
    },
    forget() { last = null; flow = { l: 0, r: 0, t: 0, b: 0 }; },
    /** 把另一块此刻的形状与速度接过来（块 → 详情卡、详情卡 → 块：看上去是同一块果冻） */
    adopt(o, k = 1) { for (const q of KEYS) { s[q] = o.s[q] * k; v[q] = o.v[q] * k; } awake = true; },
    v,
    step(dt) {
      if (!awake) return false;
      const w = TAU * JELLY.freq;
      const P = down ? give : 0, ox = lim(dx * 0.42, JELLY.reach) * give, oy = lim(dy * 0.42, JELLY.reach * 0.6) * give;
      // 各量要去哪：压扁（e 是纵向伸长多少像素）、两头鼓、四边的惯性、整块朝手指偏
      const to = {
        e: -JELLY.squash * P + Math.abs(oy) * 0.35, x: ox, y: oy, p: P,
        l: JELLY.bulge * P - ox * 0.3 + flow.l, r: JELLY.bulge * P * (1 - Math.min(1, Math.abs(ox) / 8) * 0.6) + ox * 0.3 + flow.r,
        t: -oy * 0.3 + flow.t, b: oy * 0.3 + flow.b,
      };
      // [频率倍数, 阻尼比]：四边比整体慢半拍、更软，晃起来是一层一层的；按着的时候跟得紧
      const Z = JELLY.zeta, tight = down ? 2.1 : 1;
      const SPR = { e: [1.12 * tight, down ? 0.62 : Z], x: [tight * 0.95, down ? 0.8 : Z * 1.15], y: [tight * 0.95, down ? 0.8 : Z * 1.15], p: [2.4, 1], l: [0.92 * tight, down ? 0.55 : Z], r: [0.92 * tight, down ? 0.55 : Z], t: [0.86 * tight, down ? 0.55 : Z], b: [0.86 * tight, down ? 0.55 : Z] };
      let busy = down;
      for (const k of KEYS) {
        const [f, z] = SPR[k], kk = (w * f) ** 2, c = 2 * z * w * f;
        let a = s[k], b = v[k];
        for (let t = Math.min(dt, 1 / 24); t > 1e-9; t -= STEP) { const h = Math.min(STEP, t); b += (-kk * (a - to[k]) - c * b) * h; a += b * h; }
        if (Math.abs(a - to[k]) < 0.02 && Math.abs(b) < 0.4) { a = to[k]; b = 0; if (to[k] !== 0) busy = true; } else busy = true;
        s[k] = a; v[k] = b;
      }
      // 光：按下很快亮、松手慢慢退；鼠标悬停是淡淡一片，跟着指针
      const gt = down ? 1 : hover * 0.3, tau = gt > glow ? 0.055 : 0.24;
      glow += (gt - glow) * (1 - Math.exp(-dt / tau));
      if (Math.abs(glow - gt) < 0.003) glow = gt; else busy = true;
      awake = busy || hover > 0;
      return busy;
    },
    /** 形状：rest = { x, y, w, h }（画布坐标）→ card 着色器的 box / bow / pull / touch */
    shape(rest) {
      const hw = rest.w / 2, hh = rest.h / 2;
      // 体积大致不变：压扁多少，两头就长出去一截（左右只有十来像素的空，长不满）
      const ex = -s.e * 0.55 + Math.abs(s.x) * 0.28;
      return {
        box: [rest.x + hw + s.x * 0.62, rest.y + hh + s.y * 0.62, Math.max(4, hw + ex / 2), Math.max(4, hh + s.e / 2)],
        bow: [s.l, s.r, s.t, s.b],
        lean: 0,
        dent: JELLY.dent * s.p,
        touch: [rest.x + fx, rest.y + fy, glow * JELLY.glow],
      };
    },
    /** 块里的字跟着动多少 */
    content() { return { x: s.x * 0.7, y: s.y * 0.7, k: 1 - 0.014 * s.p + s.e * 0.0008 }; },
  };
}
