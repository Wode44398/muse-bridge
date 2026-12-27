// 盯住一个元素：它可能动起来的那段时间里逐帧叫一声（主页的玻璃引擎靠它跟上开机落位、转场、液态按压、淡入淡出——
// 这些走 WAAPI 或祖先的变换，不改元素自己的 DOM，引擎的 MutationObserver 看不见）。
export function animating(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    try { if (n.getAnimations().some((x) => x.playState === 'running' || x.pending)) return true; } catch {}
  }
  return false;
}


/**
 * 不常驻逐帧：只在可能动起来的时刻（样式变了、开机落位 / 转场 / 安全区注入、尺寸变了……）跟一段 rAF，
 * 元素或祖先上有动画在跑就一直跟，停了再补两帧收尾。watch：另外要盯样式的节点（元素自己总在内）。返回停止函数。
 */
export function trackMotion(el, onframe, { watch = [] } = {}) {
  let raf = 0, until = 0, tail = 0, alive = true;
  const step = () => {
    raf = 0;
    if (!alive) return;
    onframe();
    const now = performance.now();
    if (now < until || animating(el)) { tail = 2; raf = requestAnimationFrame(step); }
    else if (tail-- > 0) raf = requestAnimationFrame(step);
  };
  const poke = (ms = 320) => {
    if (!alive) return;
    until = Math.max(until, performance.now() + ms);
    if (!raf) raf = requestAnimationFrame(step);
  };
  poke(600);
  const mo = new MutationObserver(() => poke());
  for (const n of [el, ...watch]) if (n) mo.observe(n, { attributes: true, attributeFilter: ['style', 'class'] });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-boot', 'data-vt', 'class', 'style'] });
  const ro = new ResizeObserver(() => poke());
  ro.observe(el);
  const onEv = () => poke(600);
  const WIN = ['resize', 'bridge-insets'], DOC = ['transitionrun', 'animationstart'];
  const onAnim = (e) => { if (e.target === el || e.target.contains?.(el)) poke(); };
  for (const t of WIN) addEventListener(t, onEv);
  document.addEventListener('visibilitychange', onEv);
  for (const t of DOC) document.addEventListener(t, onAnim, true);
  return () => {
    alive = false; cancelAnimationFrame(raf);
    mo.disconnect(); ro.disconnect();
    for (const t of WIN) removeEventListener(t, onEv);
    document.removeEventListener('visibilitychange', onEv);
    for (const t of DOC) document.removeEventListener(t, onAnim, true);
  };
}
