// 首启那几屏跟系统明暗走：这时还没连上服务器，App 自己的明暗偏好（设置 › 外观）无从谈起。
export const sysTheme = $state({ dark: false });
if (typeof window !== 'undefined' && window.matchMedia) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  sysTheme.dark = mq.matches;
  try { mq.addEventListener('change', () => { sysTheme.dark = mq.matches; }); } catch {}
}
