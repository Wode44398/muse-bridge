// 元素整块看不见时挂 data-unseen，任何一部分回到屏上就摘掉；要停哪些动画由使用方的 CSS 按属性决定。
//
// 为什么要它：手机 WebView 上 Claude 侧栏关着时（visibility:hidden + 移出屏外），里面会话行的脉冲点照样在跑；
// 真机（S25）上把它们停掉，渲染主线程占用从约 38% 降到约 32%（单次采样）。桌面 Edge 上同样的点不额外出主帧，测不出差别。
//
// 判定用 IntersectionObserver：它会算上祖先的 overflow 裁切和 transform。两个细节：
// · 「看得见」以露出比例过一个极小阈值（MIN）为准，不看 isIntersecting：抽屉关着时 translateX(-100%) 正好
//   贴着视口左缘，常驻列收起时被裁成零宽，这两种都算「相交」（贴边 / 零面积）。阈值也不能取 0——观察器只在
//   跨过阈值时回调，抽屉收回那条缓动尾巴很长，最后一次采样常是露着 0.02px（比例约 5e-5），之后落到 0
//   不再跨阈值、不会再来回调，按「> 0」判就会一直当它在屏上。MIN 对 300px 宽的侧栏不到 0.1px，肉眼看不出。
// · visibility:hidden 不影响相交判断，所以以「完全移出 / 被裁到零」为准；开合途中的那几帧由使用方的 CSS
//   按状态类（open / pulling / drag）兜住——回调是异步的，晚一帧才到，不能靠它解冻。
//
// 只挂属性、不碰 Animation 对象：被脚本 pause() 过的 CSS 动画以后不再听 animation-play-state（见 dormancy.js）。

const ATTR = 'data-unseen';
const MIN = 3e-4;

export function unseenMark(el) {
  if (typeof IntersectionObserver === 'undefined') return;
  const io = new IntersectionObserver((entries) => {
    const e = entries[entries.length - 1];
    el.toggleAttribute(ATTR, !(e.isIntersecting && e.intersectionRatio >= MIN));
  }, { threshold: [0, MIN] });
  io.observe(el);
  return { destroy() { io.disconnect(); el.removeAttribute(ATTR); } };
}
