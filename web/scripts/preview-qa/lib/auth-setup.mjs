// 带登录的实例：起后端之前写好它自己的 config.json 与假的外部登录插件，起来之后预建账号。
// 令牌和密码每个实例随机生成，记在实例目录的 auth.json 里，只在本机回环上有效。
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HERE, readJson } from './paths.mjs';

const secret = () => randomBytes(18).toString('base64url');
export const authFile = (dir) => path.join(dir, 'auth.json');

export function prepareAuth({ dir, dataRoot, usersRoot }) {
  mkdirSync(dataRoot, { recursive: true });
  const cfgFile = path.join(dataRoot, 'config.json');
  const old = readJson(cfgFile, {}) || {};
  const config = { ...old, token: old.token || secret(), usersRoot, bindHost: '127.0.0.1', features: { ...old.features, multiUser: true, remoteAdmin: true } };
  writeFileSync(cfgFile, JSON.stringify(config, null, 2));
  cpSync(path.join(HERE, 'auth-plugin'), path.join(dataRoot, 'plugins', 'qa-login'), { recursive: true });
  const known = readJson(authFile(dir), {}) || {};
  const pw = (role) => known[role]?.password || secret();
  const auth = {
    admin: { token: config.token },
    member: { name: 'qa-member', password: pw('member') },
    trusted: { name: 'qa-trusted', password: pw('trusted') },
    provider: 'qa-login.sso',
  };
  writeFileSync(authFile(dir), JSON.stringify(auth, null, 1));
  return auth;
}

/** 后端起来以后走管理接口建账号；已经有的重置成 auth.json 里的密码并恢复启用，这样实例目录可以接着用。 */
export async function seedAccounts(origin, auth) {
  const call = async (p, body) => {
    const r = await fetch(origin + p, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + auth.admin.token, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`${p} 回 ${r.status}：${j.error || ''}`);
    return j;
  };
  const have = new Map((await call('/api/admin/users')).users.map((u) => [u.name, u]));
  for (const [role, tier] of [['member', 'user'], ['trusted', 'pro']]) {
    const { name, password } = auth[role];
    if (!have.has(name)) { await call('/api/admin/user/create', { name, password, tier, agents: ['claude', 'studio'], ...(tier === 'pro' ? { ack: true } : {}) }); continue; }
    await call('/api/admin/user/reset', { name, password });
    await call('/api/admin/user/tier', { name, tier, ack: true });
    await call('/api/admin/user/disable', { name, disabled: false });
  }
}
