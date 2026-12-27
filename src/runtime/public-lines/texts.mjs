// 检查与状态用到的界面文字。code 是给程序判断的稳定标识，text 是给人看的（英文版在 web/src/i18n/en/public-lines.js，按整句匹配）。
const fill = (s, p = {}) => s.replace(/\{(\w+)\}/g, (_, k) => (p[k] != null ? String(p[k]) : ''));

export const CHECK_TEXT = {
  ok: '检查通过。',
  unreachable: '服务器无法访问此地址（{error}）。部分路由器不支持从内网访问自身的公网地址，可由当前设备代为检查。',
  certificate: '服务器无法验证此地址的证书（{error}）。请检查证书是否有效、域名是否匹配。',
  redirect: '此地址返回重定向（HTTP {status}）。请填写重定向后的最终地址。',
  upstream: '入口已响应，但无法连接服务器（HTTP {status}）。请检查反向代理的目标地址与端口。',
  'bad-status': '此地址返回 HTTP {status}，请求未到达服务器。请检查反向代理、防火墙或访问验证设置。',
  'not-bridge': '此地址返回的内容不是 Bridge 服务器的响应。请检查反向代理的目标地址与端口。',
  'other-server': '此地址指向另一台 Bridge 服务器。请检查反向代理的目标地址。',
  'host-lost': '反向代理未原样传递 Host 请求头。请按示例修改反向代理配置后重试。',
  'local-direct': '反向代理未写入访客来源头（X-Forwarded-For），外部访问将被视为本机访问。请按示例修改反向代理配置后重试。',
  'client-unreachable': '当前设备也无法访问此地址。请检查域名解析、端口与证书。',
  expired: '本次检查已过期，请重新检查。',
};
export const WARN_TEXT = {
  http: '此地址未使用 https，访问令牌与对话内容将以明文传输。',
  'no-client-ip': '反向代理未提供访客地址（X-Forwarded-For），登录限频将把所有访客视为同一来源。',
  'spoofable-ip': '访客自行填写的来源地址（CF-Connecting-IP、X-Forwarded-For）会被服务器采用，可借此绕过登录限频。请在反向代理中覆盖或清除这些请求头。',
  'no-proto': '反向代理未提供协议信息（X-Forwarded-Proto），登录 Cookie 将缺少 Secure 标记。',
  'cert-expiring': '证书将于 {days} 天后到期。',
};
// 实测没通时那一行只写原因，整句说明另放（CHECK_TEXT）
const SHORT = { redirect: 'HTTP {status}', upstream: 'HTTP {status}', 'bad-status': 'HTTP {status}', 'not-bridge': '响应无效', 'other-server': '服务器身份不符' };
export const shortText = (code, p) => fill(SHORT[code] || '', p);
// 「公网访问」的自有域名模式只有一行提示、旁边没有示例，改成指路
export const IN_USE_TEXT = {
  'host-lost': '反向代理未原样传递 Host 请求头。请修改反向代理配置，写法见 README「从外网访问」。',
  'local-direct': '反向代理未写入访客来源头（X-Forwarded-For），外部访问可能被视为本机访问。请修改反向代理配置，写法见 README「从外网访问」。',
};
export const checkText = (code, p) => fill(CHECK_TEXT[code] || CHECK_TEXT['not-bridge'], p);
export const warning = (code, p) => ({ code, text: fill(WARN_TEXT[code], p) });

// 改反向代理配置能解决的几种：附 Nginx 与 Caddy 的写法。
// CF-Connecting-IP 也要管：服务器优先认它，反代原样放行的话访客可以自己填一个。
const NEEDS_FIX = new Set(['host-lost', 'local-direct', 'no-client-ip', 'spoofable-ip', 'no-proto']);
export const needsFix = (codes) => codes.some((c) => NEEDS_FIX.has(c));
export function proxyFix(origin, port) {
  const host = new URL(origin).host;
  return {
    nginx: [
      'proxy_set_header Host $http_host;',
      'proxy_set_header X-Forwarded-For $remote_addr;',
      'proxy_set_header X-Forwarded-Proto $scheme;',
      'proxy_set_header CF-Connecting-IP "";',
    ].join('\n'),
    caddy: [`${host} {`, `    reverse_proxy 127.0.0.1:${port} {`, '        header_up -CF-Connecting-IP', '    }', '}'].join('\n'),
  };
}
