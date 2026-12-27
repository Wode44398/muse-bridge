// app-server 子进程的环境变量。
//
// local：本机账号，和 Codex 桌面版共用 ~/.codex，原样继承 bridge 的环境（用户在那里配的 key、代理都要照常生效）。
// pool：号池账号，只放行白名单——bridge 进程里的 OPENAI_API_KEY 之类会让 Codex 绕过该号自己的登录凭据。

import { existsSync } from 'node:fs';
import path from 'node:path';
import { BUNDLED_CODEX_DIR, bundledCodex } from './binary.mjs';

const POOL_KEEP = new Set([
  // 系统
  'path', 'pathext', 'systemroot', 'systemdrive', 'windir', 'comspec', 'temp', 'tmp', 'tmpdir',
  'userprofile', 'homedrive', 'homepath', 'home', 'appdata', 'localappdata', 'programdata',
  'programfiles', 'programfiles(x86)', 'programw6432', 'commonprogramfiles', 'commonprogramfiles(x86)',
  'commonprogramw6432', 'username', 'userdomain', 'computername', 'os', 'processor_architecture',
  'number_of_processors', 'user', 'logname', 'shell', 'lang', 'language', 'term', 'tz',
  // 代理
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  // 证书
  'codex_ca_certificate', 'ssl_cert_file', 'ssl_cert_dir', 'node_extra_ca_certs', 'requests_ca_bundle', 'curl_ca_bundle',
]);
const POOL_KEEP_PREFIX = ['lc_', 'xdg_'];
const SECRETS = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN'];

/** 此刻起的子进程会继承到的代理出口（直连为 ''）。 */
export function egressNow() { return process.env.HTTPS_PROXY || process.env.https_proxy || ''; }

function keepForPool(key) {
  const k = key.toLowerCase();
  return POOL_KEEP.has(k) || POOL_KEEP_PREFIX.some((p) => k.startsWith(p));
}

function deleteKey(env, name) {
  for (const key of Object.keys(env)) if (key.toUpperCase() === name) delete env[key];
}

// Windows 的环境变量名不分大小写，PATH 常以 Path 出现：改已有的那个键，不另造一个。
function prependPath(env, dir) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = dir + path.delimiter + (env[key] || '');
}

/**
 * @param {{ home?: string|null, inherit?: 'local'|'pool', extra?: Record<string,string> }} [options]
 *   home 为空时不设 CODEX_HOME（沿用环境里的或默认 ~/.codex）；extra 最后覆盖（测试给假接口的 key 用）。
 */
export function buildChildEnv({ home = null, inherit = 'local', extra = null } = {}) {
  const source = process.env;
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (value == null) continue;
    if (inherit === 'pool' && !keepForPool(key)) continue;
    env[key] = value;
  }
  if (inherit === 'pool') for (const name of SECRETS) deleteKey(env, name);
  // 失效的 CODEX_BIN 传下去没有用处，Codex 的子工具也可能拿它当路径
  const bin = Object.keys(env).find((k) => k.toUpperCase() === 'CODEX_BIN');
  if (bin && !existsSync(env[bin])) delete env[bin];
  if (home) {
    deleteKey(env, 'CODEX_HOME');
    env.CODEX_HOME = home;
  }
  // 用扩展包自带的 Codex 时把 bin/ 放进 PATH 最前：rg.exe 等随包工具从这里找
  if (bundledCodex()) prependPath(env, BUNDLED_CODEX_DIR);
  if (extra) for (const [key, value] of Object.entries(extra)) {
    if (value == null) deleteKey(env, key.toUpperCase());
    else env[key] = String(value);
  }
  return env;
}
