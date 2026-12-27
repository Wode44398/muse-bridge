// 进沙箱的成员用服主那份 Claude 认证时，手里拿的是占位凭据：不是真密钥，全是 0。官方程序按放在哪个变量、长什么样认出是哪一种，
// 自己带上那一种该带的请求头；真的那份由门在服务端换上（claude-upstream.mjs）。门只换凭据，别的头原样过去，
// 所以服主那份的种类变了，得换个进程重新来，不能拿这一种的头去配另一种的凭据。
const FAKE = Object.freeze({
  oauth: { env: 'CLAUDE_CODE_OAUTH_TOKEN', value: 'sk-ant-oat01-' + '0'.repeat(95) },   // 订阅
  key: { env: 'ANTHROPIC_API_KEY', value: 'sk-ant-api03-' + '0'.repeat(95) },           // API Key
  bearer: { env: 'ANTHROPIC_AUTH_TOKEN', value: 'bridge-' + '0'.repeat(95) },           // 网关令牌
});
export const placeholderEnv = (kind) => ({ [FAKE[kind].env]: FAKE[kind].value });
export const isPlaceholder = (token) => Object.values(FAKE).some((x) => x.value === token);
/** 这个请求带的是哪一种占位凭据；不是占位的（没带、拼的）回 ''。 */
export function placeholderKind(headers) {
  const bearer = String(headers.authorization || '').replace(/^Bearer\s+/i, ''), key = String(headers['x-api-key'] || '');
  return Object.keys(FAKE).find((k) => FAKE[k].value === (k === 'key' ? key : bearer)) || '';
}
