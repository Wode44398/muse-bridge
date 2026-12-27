// 页面和服务器共用这一条规则。只允许门户根地址，登录和返回均不携带当前页面的参数。
export function portalOrigin(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  const local = /^http:\/\/localhost:(\d{1,5})\/?$/i.exec(s);
  if (local) {
    const port = Number(local[1]);
    return port > 0 && port <= 65535 ? 'http://localhost:' + port : '';
  }
  if (!/^https:\/\/[^\s\\/@?#]+\/?$/i.test(s)) return '';
  try { return new URL(s).origin; } catch { return ''; }
}
