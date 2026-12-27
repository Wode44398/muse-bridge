// 一次性实例的名字、环境与核对。纯函数，单测在 instance.test.mjs；起进程、写文件在 ../dev.mjs。
import path from 'node:path';
import { REPO } from './paths.mjs';

const clean = (s) => String(s).replace(/[^\w-]/g, '-').replace(/^-+/, '');

/**
 * 实例名。不写 --name 就用工作树的目录名：几条线都用同一个默认名时，后起的会直接沿用先起的那个，测到别人的代码。
 * 带登录的另加后缀，和免鉴权的那个可以同时开着，数据根也不混。
 */
export function instanceName({ name, auth } = {}, repo = REPO) {
  if (name && name !== true) return clean(name).slice(0, 32) || 'a';
  const base = clean(path.basename(repo)).slice(0, 27) || 'bridge';
  return auth ? base + '-auth' : base;
}

/** pid.json 里的实例是不是这棵工作树起的。Windows 路径不分大小写。 */
export function sameRepo(a, b = REPO) {
  const n = (p) => { const r = path.resolve(String(p || '')); return process.platform === 'win32' ? r.toLowerCase() : r; };
  return !!a && n(a) === n(b);
}

// 会话进程里带着正式服、正式账号和各家服务的变量，漏一个就可能连到正式数据或花掉真实额度
const INHERITED = /^(BRIDGE_|AGY_|_?CLAUDE|ANTHROPIC_|CODEX_|OPENAI_|OPENROUTER_|GEMINI_|VERTEX_|STUDIO_QA_)/i;
const INHERITED_ONE = /^(PORT|VAULT_PATH|PV_PUBLIC_DOMAIN)$/i;

export function cleanEnv(extra, from = process.env) {
  // Windows 的变量名不分大小写：Git Bash 里是 HOME，系统里可能还有 Home，留着旧的那份会和新值并存
  const taken = new Set(Object.keys(extra).map((k) => k.toLowerCase()));
  const env = {};
  for (const [k, v] of Object.entries(from)) if (!INHERITED.test(k) && !INHERITED_ONE.test(k) && !taken.has(k.toLowerCase())) env[k] = v;
  return { ...env, ...extra };
}

/**
 * 用户目录这几个变量一律指进实例自己的目录：启停 MCP 服务器和插件会真的执行 agy 的命令，缺了 AGY_HOME_DIR
 * 改到的就是这台电脑上正在用的 Antigravity 配置；会话登记、快速对话、默认项目文件夹也按 os.homedir() 落盘。
 * agy 的登录在系统凭据管理器里，换目录隔不开：它见到 SSH_CONNECTION 才改读目录里的文件凭据（同 borrow-login.mjs）。
 * 缺了这一项，实例里发消息花的是真实额度，退出登录退掉的是这台电脑正在用的账号。
 * APPDATA / LOCALAPPDATA 不改：agy 的程序、soffice 的配置档、无头 Edge 都从那里找，改了起不来。
 */
export function homeEnv(home) {
  return { USERPROFILE: home, HOME: home, AGY_HOME_DIR: home, SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22',
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') };
}

const inside = (child, parent) => {
  const r = path.relative(path.resolve(parent), path.resolve(child));
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r);
};

/** 后端启动前的核对，回问题列表；有一条就拒绝启动。dir 是实例目录，config 是实例自己的 config.json。 */
export function backendProblems(env, { dir, auth = false, config = null }) {
  const out = [];
  for (const k of ['BRIDGE_DATA_ROOT', 'BRIDGE_USERS_ROOT', 'USERPROFILE', 'HOME', 'AGY_HOME_DIR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'TEMP', 'TMP']) {
    if (!env[k]) out.push('没设 ' + k);
    else if (!inside(env[k], dir)) out.push(k + ' 不在实例目录里：' + env[k]);
  }
  if (!env.VAULT_PATH) out.push('没设 VAULT_PATH');
  if (env.AGY_APP_DATA_DIR) out.push('AGY_APP_DATA_DIR 会盖过 AGY_HOME_DIR，不许设');
  if (!env.SSH_CONNECTION) out.push('没设 SSH_CONNECTION：agy 会去读系统凭据管理器，用上本机的真实登录');
  const skip = String(env.BRIDGE_MODULES_SKIP || '').split(',').map((x) => x.trim());
  for (const id of ['dimensio', 'codex']) if (!skip.includes(id) && !skip.includes('all')) out.push('BRIDGE_MODULES_SKIP 要含 ' + id);
  if (!env.PORT || Number(env.PORT) === 8787) out.push('PORT 要显式给，且不能是 8787');
  if (auth) {
    if (env.BRIDGE_NO_AUTH) out.push('带登录的实例不许设 BRIDGE_NO_AUTH');
    if (env.BRIDGE_TOKEN) out.push('令牌只许写在实例自己的 config.json 里');
    if (env.BRIDGE_HOST !== '127.0.0.1') out.push('带登录的实例要 BRIDGE_HOST=127.0.0.1');
    if (!config?.token || String(config.token).length < 16) out.push('实例的 config.json 里没有令牌');
    if (config?.features?.multiUser !== true) out.push('实例的 config.json 没开多用户');
  } else if (env.BRIDGE_NO_AUTH !== '1') out.push('免鉴权的实例要 BRIDGE_NO_AUTH=1');
  return out;
}
