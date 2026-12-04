// 设置外壳（iOS）的两个小动作，外壳只负责在推入 / 跳转时调用：
//
// createFly：推入分页时的共享元素——点的那枚品牌标（卡片 / 分页那一行）飞进新页头图的位置，和页面走同一条弹簧、同时落地。
//   量好起点（点的那枚标）和终点（新页头图里那枚标，减掉页面此刻的平移就是落定后的位置），按弹簧的进度插值；
//   期间两枚真标都藏起来，只留飞着的那一枚。弹簧被打断（又推了一页、开始拖）就当场收掉。
// flashRow：搜索跳过来以后，把那一行滚到视野里、亮两下（.r.hit 的 CSS 动画）。
import { DUR } from '../../../lib/motion.js';

export function createFly(panel, width) {
  let fly = null;
  function end() {
    if (!fly) return;
    const f = fly; fly = null;
    f.el.remove();
    for (const n of f.hidden) n.style.visibility = '';
  }
  // navX：页面此刻的平移（新页刚挂上时在最右边）
  function start(from, navX) {
    end();
    const host = panel();
    const dst = host?.querySelector('.pg.top:last-of-type .hero-mark img, .pg.top:last-of-type .hero-mark svg');
    if (!from || !dst) return;
    const P = host.getBoundingClientRect(), a = from.getBoundingClientRect(), b = dst.getBoundingClientRect();
    if (!a.width || !b.width) return;
    const el = from.cloneNode(true);
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, { position: 'absolute', zIndex: '30', left: a.left - P.left + 'px', top: a.top - P.top + 'px', width: a.width + 'px', height: a.height + 'px',
      margin: '0', transformOrigin: '0 0', pointerEvents: 'none', visibility: 'visible' });
    host.appendChild(el);
    from.style.visibility = 'hidden'; dst.style.visibility = 'hidden';
    fly = { el, hidden: [from, dst], dx: b.left - navX - a.left, dy: b.top - a.top, k: b.width / a.width };
  }
  function to(x) {
    if (!fly) return;
    const p = 1 - x / Math.max(1, width());
    fly.el.style.transform = `translate(${fly.dx * p}px,${fly.dy * p}px) scale(${1 + (fly.k - 1) * p})`;
  }
  return { start, to, end };
}

// 正文是懒加载的页（Codex / Antigravity 的子页）那一行会晚到：隔一会儿再找，最多找一秒多
export function flashRow(panel, split, k) {
  let tries = 0;
  const find = () => {
    const tops = panel()?.querySelectorAll(split() ? '.detail .pg.top' : '.pg.top');
    const pg = tops?.[tops.length - 1];
    const row = pg?.querySelector(`[data-k="${CSS.escape(k)}"]`);
    if (!row) { if (++tries < 12) setTimeout(find, 120); return; }
    const sc = pg.querySelector('.pg-scroll');
    if (sc) {
      const r = row.getBoundingClientRect(), R = sc.getBoundingClientRect();
      sc.scrollTo({ top: sc.scrollTop + r.top - R.top - sc.clientHeight / 2.6, behavior: 'smooth' });
    }
    row.classList.remove('hit'); void row.offsetWidth; row.classList.add('hit');
    setTimeout(() => row.classList.remove('hit'), 1500);
  };
  setTimeout(find, DUR.page * 0.6);
}
