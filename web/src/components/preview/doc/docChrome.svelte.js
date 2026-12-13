// 文档查看 / 编辑器（DocViewer）的顶部控件收放：md 阅读态往下读时把外框的浮起顶栏收起来（viewer.chrome.hide），
// 往回翻一点、回到页首、鼠标移到顶上就回来；编辑 / 源码态和查找开着时一直在。
// P 是外壳（DocViewer.svelte）交出来的状态与动作视图，见那边的 P。
import { untrack } from 'svelte';

const DOWN = 40;    // 往下连着滚过这么多才收：手指抖一下不算
const UP = 14;      // 往回翻这么多就回来
const HEAD = 56;    // 页首这一段里不收
const EDGE = 56;    // 鼠标移到顶上这一段里：回来

export function createDocChrome(P) {
  $effect(() => {
    const sc = P.docScrollEl, chrome = P.viewer.chrome;
    const on = !!sc && P.isMd && P.mode === 'preview' && !P.fOpen;
    if (!on) { untrack(() => chrome.show()); return; }
    let lastY = sc.scrollTop, acc = 0, userUntil = 0;
    // 只认人滚的：切模式、跟盘刷新后页面自己把进度落回原处（applyScroll），那几下滚动前面没有手势
    const user = (e) => { userUntil = performance.now() + (e.type === 'touchend' ? 2600 : 1400); };   // 抬手后的惯性滑动还要算
    const move = (e) => {
      if (e.buttons) user(e);   // 按着拖滚动条
      if (e.pointerType === 'mouse' && !chrome.visible && e.clientY - sc.getBoundingClientRect().top < EDGE) chrome.show();
    };
    const onScroll = () => {
      const y = sc.scrollTop, d = y - lastY;
      lastY = y;
      if (y < HEAD) { acc = 0; if (!chrome.visible) chrome.show(); return; }
      if (performance.now() > userUntil) { acc = 0; return; }
      if ((d > 0) !== (acc > 0)) acc = 0;
      acc += d;
      if (acc > DOWN && chrome.visible) chrome.hide();
      else if (acc < -UP && !chrome.visible) chrome.show();
    };
    const USER = ['wheel', 'touchstart', 'touchmove', 'touchend', 'keydown', 'pointerdown'];
    for (const n of USER) sc.addEventListener(n, user, { capture: true, passive: true });
    sc.addEventListener('pointermove', move, { passive: true });
    sc.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      for (const n of USER) sc.removeEventListener(n, user, { capture: true });
      sc.removeEventListener('pointermove', move);
      sc.removeEventListener('scroll', onScroll);
      untrack(() => chrome.show());
    };
  });
}
