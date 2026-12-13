// 工作台画面上的墨（方案 §13.3「等结果 / 没成」，照样稿 core.js 的 NB.develop 分三段）：
//   晕开（追着任务的进度走）→ 停住呼吸（进度到头了，墨一呼一吸地等）→ 结果到了才显影（ink.js 的 reveal，1.6 秒）；
//   取消 / 失败时墨从当前浓度退回去（620ms），画面原样。蒙版任务的墨只在选区里（选区画成一块软边的区域，逐帧 destination-in）。
// 只有这一个 rAF 推这块画布（画布的不透明度也由它写，CSS 上不挂过渡）；画布尺寸在开始时定好（按「适应」时的画面大小），
// 缩放时由 CSS 跟着拉伸，途中不改尺寸。手机上 30fps、64 格；页面隐藏时 rAF 自己停。
// 画着的蒙版（选区那层墨）的淡出也由这一个循环写（墨晕开时 200ms 淡掉，没成时跟着墨一起回来），不另起一段过渡。
import { create as inkCreate } from '../../../modules/studio/ink.js';
import { regionCanvas } from '../../../modules/studio/bench/mask.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const eOut = (x) => 1 - Math.pow(1 - x, 3);

export function developer(canvas, { compact = false, dark = () => false, quiet = () => false, paused = () => false, overlay = () => null } = {}) {
  let ink = null, raf = 0, last = 0, st = null, nap = 0;

  function paint(now) {
    if (!ink || !st) return;
    let p = st.prog, r = 0, img = null;
    if (st.phase === 'spread') {
      const want = Math.max(0.12, Math.min(0.93, st.target?.() ?? 0.5));
      const dt = st.tPrev ? Math.min(100, now - st.tPrev) : 16;
      st.prog += (want - st.prog) * (1 - Math.exp(-dt / 500));
      // 停住等结果时墨一呼一吸（1.8 秒一个来回，幅度很小，别抢画面）
      const br = 0.5 - 0.5 * Math.cos(((now - st.t0) / 1800) * Math.PI * 2);
      p = st.prog * (1 - 0.06 * br * clamp01((now - st.t0) / 1400));
    } else if (st.phase === 'reveal') {
      r = clamp01((now - st.r0) / 1600);
      img = st.img;
    } else if (st.phase === 'back') {
      const e = eOut(clamp01((now - st.b0) / 620));
      p = st.prog * (1 - e);
      canvas.style.opacity = String(1 - e);
      st.backE = e;
    }
    st.tPrev = now;
    const ov = overlay();
    if (ov) ov.style.opacity = st.phase === 'spread' ? String(1 - clamp01((now - st.t0) / 200)) : st.phase === 'back' ? String(st.backE || 0) : '0';
    ink.draw({ t: now, progress: p, reveal: r, img, dark: dark() });
    if (st.regionCv) {
      const c = canvas.getContext('2d');
      c.save(); c.globalCompositeOperation = 'destination-in'; c.drawImage(st.regionCv, 0, 0, canvas.width, canvas.height); c.restore();
    }
    st.rNow = r;
  }

  function frame(now) {
    raf = 0;
    if (!st) return;
    // 这一页不在前面（切到了别的种类）：不画，隔一会儿再看
    if (paused()) { clearTimeout(nap); nap = setTimeout(kick, 300); return; }
    if (compact && last && now - last < 31) { raf = requestAnimationFrame(frame); return; }
    last = now;
    paint(now);
    if (st.phase === 'reveal' && st.rNow >= 1) { const fn = st.onRevealed; st.onRevealed = null; st.phase = 'held'; fn?.(); return; }
    if (st.phase === 'back' && st.backE >= 1) { const fn = st.onBack; finish(); fn?.(); return; }
    if (st.phase !== 'held') raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };

  function finish() {
    clearTimeout(nap);
    if (raf) cancelAnimationFrame(raf);
    raf = 0; last = 0; st = null;
    ink?.dispose(); ink = null;
    canvas.style.opacity = '';
    const ov = overlay();
    if (ov) ov.style.opacity = '';
  }

  return {
    get active() { return !!st; },
    /** 开始晕：w / h 是画布的 CSS 尺寸；target() 回墨该晕到多少（0–0.93）；region = { strokes, nat } 时只在选区里 */
    start({ w, h, seed = 7, target, region = null }) {
      finish();
      ink = inkCreate(canvas, { w, h, seed, grid: compact ? 64 : 96 });
      canvas.style.opacity = '';
      const now = performance.now();
      st = { phase: 'spread', prog: 0, t0: now, tPrev: 0, target, regionCv: null };
      if (region?.strokes?.length && region.nat?.w) st.regionCv = regionCanvas(region.strokes, region.nat, canvas.width, canvas.height, 10 * Math.min(2, devicePixelRatio || 1));
      if (quiet()) { st.prog = 0.6; paint(now); return; }
      kick();
    },
    /** 结果到了：img 已解码好；显影走完回调 onRevealed（此时最后一帧是整张新图，留在画面上等调用方换图后 stop） */
    reveal(img) {
      return new Promise((resolve) => {
        if (!st || quiet() || !img?.naturalWidth) { resolve(); return; }
        st.phase = 'reveal'; st.r0 = performance.now(); st.img = img; st.onRevealed = resolve;
        kick();
      });
    },
    /** 没成：墨退回去 */
    back() {
      return new Promise((resolve) => {
        if (!st || quiet()) { finish(); resolve(); return; }
        if (st.phase === 'back') { const prev = st.onBack; st.onBack = () => { prev?.(); resolve(); }; return; }
        st.phase = 'back'; st.b0 = performance.now(); st.onBack = resolve;
        kick();
      });
    },
    stop: finish,
  };
}
