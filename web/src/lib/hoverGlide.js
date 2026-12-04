// 侧栏悬停底色：整列共用一块，跟着指针在行与行之间滑过去，不再每行各亮各的、一步跳到位。
// - 从列表外进来：底色直接出现在那一行（不从上次的位置飞过来），90ms 淡进；
// - 行与行之间：位置、宽高 150ms 衔接，曲线前段快、尾段收得干净；
// - 跨过分组标题、按钮之间的空隙：先等 90ms 再淡出，快速扫过时底色一路连着走、不闪；
// - 落在选中行 / 分屏另一格的行上：底色照样滑过去但同时淡掉，和那一行自己的底合成一块，不叠深一档；
// - 拖拽中、触屏（无悬停）不出现。键盘焦点仍由各行自己的 :focus-visible 底色负责。
// 用法：<div class="glide" use:hoverGlide={{ items: '.a, .b', quiet: '.cur', paused: () => bool }}></div>
// 节点放在滚动容器里第一个，容器需是定位元素（底色跟内容一起滚）。
export function hoverGlide(node, opts = {}) {
  let o = opts;
  const scope = node.parentElement;
  const fine = matchMedia('(hover: hover)');
  if (!scope) return {};
  let cur = null, shown = false, hideT = 0, raf = 0, last = '';

  const place = (el, animate) => {
    const base = scope.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const x = r.left - base.left - scope.clientLeft + scope.scrollLeft;
    const y = r.top - base.top - scope.clientTop + scope.scrollTop;
    const key = `${x}|${y}|${r.width}|${r.height}`;
    if (key === last && animate) return;
    last = key;
    if (!animate) node.dataset.snap = '';
    node.style.transform = `translate(${x}px, ${y}px)`;
    node.style.width = r.width + 'px';
    node.style.height = r.height + 'px';
    node.style.borderRadius = getComputedStyle(el).borderTopLeftRadius;
    if (!animate) { void node.offsetWidth; delete node.dataset.snap; }   // 先瞬移到位，再恢复过渡
  };
  const show = (el) => {
    clearTimeout(hideT);
    const fresh = !shown;
    if (el !== cur || fresh) { cur = el; place(el, !fresh); }
    shown = true;
    node.dataset.on = '';
    if (o.quiet && el.matches(o.quiet)) node.dataset.quiet = ''; else delete node.dataset.quiet;
  };
  const hide = (now) => {
    clearTimeout(hideT);
    const go = () => { shown = false; cur = null; delete node.dataset.on; };
    if (now) go(); else hideT = setTimeout(go, 90);
  };
  const pick = (t) => {
    const el = t instanceof Element ? t.closest(o.items) : null;
    return el && scope.contains(el) && !el.matches(':disabled, [disabled]') ? el : null;
  };
  const over = (e) => {
    if (e.pointerType === 'touch' || !fine.matches) return;
    if (o.paused?.()) { hide(true); return; }
    const el = pick(e.target);
    if (el) show(el); else if (shown) hide();
  };
  const leave = (e) => { if (e.pointerType !== 'touch') hide(); };
  // 指针停在一行上时那一行自己挪了位置（列表刷新、上面一组折起、标题框收窄）：下一帧把底色挪过去
  const move = () => {
    if (!cur || raf) return;
    raf = requestAnimationFrame(() => { raf = 0; if (cur?.isConnected) place(cur, true); else hide(true); });
  };
  const down = () => { if (o.paused?.()) hide(true); };
  const dragOff = () => hide(true);

  scope.addEventListener('pointerover', over);
  scope.addEventListener('pointerleave', leave);
  scope.addEventListener('pointermove', move, { passive: true });
  scope.addEventListener('pointerdown', down);
  scope.addEventListener('dragstart', dragOff);
  return {
    update(n) { o = n || {}; },
    destroy() {
      clearTimeout(hideT); cancelAnimationFrame(raf);
      scope.removeEventListener('pointerover', over);
      scope.removeEventListener('pointerleave', leave);
      scope.removeEventListener('pointermove', move);
      scope.removeEventListener('pointerdown', down);
      scope.removeEventListener('dragstart', dragOff);
    },
  };
}
