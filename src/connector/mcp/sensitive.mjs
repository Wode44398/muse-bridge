// 连接器 · 敏感文件：读它们也要先在 bridge 里批。
// 二次确认挡的是误操作和网页 / 文件里藏的指令；要是读凭据不用批，被带偏的模型可以先读走 bridge 的主令牌，再拿它去调
// /api/connector/decide 自己批自己——所以 bridge 的凭据、各家 CLI 的登录、SSH 与云密钥这几类，读也算高危。
// 搜文件内容时直接跳过这些文件（rg 的排除规则 + JS 退路里同一张名单）。

import path from 'node:path';
import os from 'node:os';
import { ROOT, SYSTEM_DIR } from '../../config/index.mjs';

const fold = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();

// bridge 数据根下的凭据与台账
const ROOT_FILES = new Set(['config.json', 'sessions.json', 'users.json', 'devices.json', 'server-identity.json', 'local-pc-broker.json', 'remote-control.state.json']);
const ROOT_DIRS = ['secrets', 'connector', 'plugin-data', 'claude-providers', 'studio-providers'];

// 不管在哪台机器上都算敏感的（设备上的路径也按这个判）
const ANYWHERE = [
  /\/\.ssh\//, /\/\.aws\//, /\/\.gnupg\//, /\/\.azure\//, /\/\.kube\/config$/, /\/\.docker\/config\.json$/,
  /\/\.claude\/\.credentials\.json$/, /\/\.claude\.json$/, /\/\.codex\/auth\.json$/, /\/\.gemini\/oauth_creds\.json$/,
  /\/\.config\/gh\/hosts\.yml$/, /\/\.git-credentials$/, /\/\.netrc$/, /\/\.npmrc$/, /\/\.pypirc$/,
  /\.(pem|key|p12|pfx|keystore|jks)$/, /\/id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/, /\/\.env(\.[^/]*)?$/,
  /\/config\.json\.bak[^/]*$/,
];

export function isSensitivePath(p) {
  if (!p) return false;
  const f = fold(path.resolve(String(p)));
  if (ANYWHERE.some((re) => re.test(f))) return true;
  const root = fold(path.resolve(ROOT));
  if (f.startsWith(root + '/')) {
    const rel = f.slice(root.length + 1);
    if (ROOT_FILES.has(rel) || /^config\.json/.test(rel)) return true;
    if (ROOT_DIRS.some((d) => rel === d || rel.startsWith(d + '/'))) return true;
  }
  // 账号数据目录（密码哈希、登录会话、邀请码）可以配在数据根以外，单独认
  const sys = fold(path.resolve(SYSTEM_DIR));
  if (f === sys || f.startsWith(sys + '/')) return true;
  return false;
}

/** 设备上的路径（可能是别的系统的写法）：只按通用名单判。 */
export function isSensitiveRemotePath(p) {
  if (!p) return false;
  const f = fold(p);
  return ANYWHERE.some((re) => re.test(f)) || /\/claude-bridge\/(config\.json|sessions\.json|users\.json|secrets\/)/.test(f);
}

// rg 的排除规则：内容搜索直接不看这些
export const RG_EXCLUDES = [
  '!config.json', '!config.json.*', '!sessions.json', '!users.json', '!devices.json', '!server-identity.json',
  '!.credentials.json', '!.claude.json', '!auth.json', '!oauth_creds.json', '!oauth.json', '!hosts.yml', '!.git-credentials', '!.netrc', '!.npmrc', '!.pypirc',
  '!*.pem', '!*.key', '!*.p12', '!*.pfx', '!id_rsa*', '!id_dsa*', '!id_ecdsa*', '!id_ed25519*', '!.env', '!.env.*',
  '!**/.ssh/**', '!**/.aws/**', '!**/.gnupg/**', '!**/secrets/**',
];
const NAME_RE = /^(config\.json.*|sessions\.json|users\.json|devices\.json|server-identity\.json|\.credentials\.json|\.claude\.json|auth\.json|oauth_creds\.json|oauth\.json|hosts\.yml|\.git-credentials|\.netrc|\.npmrc|\.pypirc|.*\.(pem|key|p12|pfx)|id_(rsa|dsa|ecdsa|ed25519).*|\.env(\..*)?)$/i;
export const sensitiveName = (name) => NAME_RE.test(String(name || ''));
export const SENSITIVE_DIRS = new Set(['.ssh', '.aws', '.gnupg', 'secrets']);

export const homeDir = () => os.homedir();
