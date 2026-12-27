// 假的外部身份源：授权地址就是回调地址本身，浏览器跳一下即回来，走的仍是核心那套 state 核对与账号映射。
// ACCOUNT 与 ../lib/auth-setup.mjs 预建的成员同名。
const ACCOUNT = 'qa-member';

export function apply(ctx) {
  ctx.auth.provider({
    id: 'sso',
    label: '测试身份源',
    start: (req, { callbackUrl, state }) => `${callbackUrl}?state=${encodeURIComponent(state)}`,
    callback: () => ({ login: ACCOUNT }),
  });
}
