// 文本只显示整秒。每次从墙钟对齐下一个跳字点，主线程卡顿或回到前台后不补播漏掉的数字。
export function watchElapsed(start, show) {
  let timer;
  function refresh() {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = Date.now();
    show(now);
    if (start) timer = setTimeout(refresh, 1000 - Math.max(0, now - start) % 1000);
  }
  document.addEventListener('visibilitychange', refresh);
  refresh();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', refresh);
  };
}
