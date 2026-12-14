// 下一帧，带定时器兜底。通览里逐帧推的东西（一叠背后那层薄材质的进度、换位、详情卡的弹簧、玻璃引擎自己的循环）都经它排下一帧。
// 只用 requestAnimationFrame 的话，页面不出帧的那段时间（手机 App 切到后台、被原生界面盖住、刚回前台 WebView 还没开始画）回调一直不来：
// 弹簧停在半路，状态就留在半路——维护者 12-13 截图：一叠已经收起、只剩一块，背后那层整屏虚化还盖着。
// 定时器不看出不出帧：帧迟迟不来（late 毫秒，正常一帧是 8–16 毫秒，轮不到它）就由它顶上，弹簧照样走到头。
// 返回取消函数。
export function nextFrame(fn, late = 240) {
  let done = false, r = 0, t = 0;
  const run = () => {
    if (done) return;
    done = true;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(r);
    clearTimeout(t);
    fn();
  };
  if (typeof requestAnimationFrame === 'function') r = requestAnimationFrame(run);
  t = setTimeout(run, late);
  return () => { done = true; if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(r); clearTimeout(t); };
}
