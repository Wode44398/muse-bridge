// Claude 账号切换（failover / 额度池）。
//
// 整个 bridge 的 Claude Agent SDK 用哪个订阅账号，取决于注入子进程的
// CLAUDE_CODE_OAUTH_TOKEN。这里维护一个「账号注册表 + 当前激活账号」，持久化到
// config.json，并提供 claudeEngineEnv(ctx)——每次跑 query() 时按【当前激活账号】现取
// token 注进 env。切换是即时的、全局的（admin 对话 / 用户沙箱 / 定时路由都跟随），
// 因为它们都计费到本机这套订阅池。
//
// 会话【共享】：所有账号仍用 ~/.claude（configDir 保持 null），切账号只换 token——
// 一条对话可在切换后无缝续聊（A 号限流了切到 B 号接着聊同一个会话）。
//
// config.json 形状：
//   claudeAccounts: [{ id, label, token, plan? }]
//   plan：用户手动标的套餐（'pro' | 'max5x' | 'ultra'；缺省 / '' = 自动识别）。setup-token 只有 user:inference 权限，
//   读不到 profile 里的 rate_limit_tier，响应头也分不出 Pro / Max 5x / Ultra（= 原 Max 20x），只能让用户标一下。
//   login?：这个号的「完整登录」凭据（{ accessToken, refreshToken, expiresAt, scopes, email, orgUuid, … }，带 user:profile）。
//   给读账号级信息的功能用：重置卡（limit-resets.mjs）、CLI 自己直连官方的旁路请求（claude-side-login.mjs）；跑对话仍用 token。
//   换了 token 就清掉（可能已不是同一个订阅）。
//   tokenFrom?：'env' = 从只经环境变量给的 CLAUDE_CODE_OAUTH_TOKEN 播种的号，令牌只在内存里，落盘留空（见 persist）。
//   freeze?：{ at, until }——管理员把这个号冻结了（不接新请求、路由不选它，到点自动解冻；口径见 pool-freeze.mjs）。
//   激活号恒不冻结：冻结激活号时当场把激活号换到第一个没冻结的号，切号、删号、启动时都守着这一条——
//   不经路由的那几条路（路由关着、旁路请求）都直接用激活号，靠它保证冻结的号一个请求都不接。
//   claudeActiveAccount: <id>
// 迁移：若无 claudeAccounts 但有旧的 oauthToken，自动播种一个「默认账号」。

import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_PATH, OAUTH, OAUTH_ENV_ONLY, API_KEY_FROM_CONFIG, API_KEY_SOURCE, config } from '../config/index.mjs';
import { memberEngineBase } from './member-boundary.mjs';
import { boxed } from './member-box.mjs';
import { FREEZE_ERR, freezeView, isFrozen, makeFreeze, normFreeze } from './pool-freeze.mjs';
import { getPolicy } from './policy.mjs';
import { getUserById } from '../users.mjs';

let accounts = [];   // [{ id, label, token }]
let activeId = '';

function loadRaw() {
  try { return JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
}

// 只改这两个字段落盘，其余配置原样保留（别覆写 token/port 等）。
// tokenFrom: 'env' 的号（从只经环境变量给的令牌播种）落盘时令牌留空：部署者只把它交给了进程环境，
// 不该因为第一次启动就出现在磁盘上；下次启动从环境变量补回（init）。
function persist() {
  const raw = loadRaw();
  raw.claudeAccounts = accounts.map((a) => (a.tokenFrom === 'env' ? { ...a, token: '' } : a));
  raw.claudeActiveAccount = activeId;
  try { writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2)); } catch (e) { console.error('[claude-account] persist failed:', (e && e.message) || e); }
}

// 手动可标的套餐代号（status.mjs 的 PLAN_LABEL 同一套）。
export const MANUAL_PLANS = ['pro', 'max5x', 'ultra'];
const normPlan = (p) => { const v = String(p || '').trim().toLowerCase(); return MANUAL_PLANS.includes(v) ? v : ''; };

function newId() { return 'a-' + randomBytes(4).toString('hex'); }
function byId(id) { return accounts.find((a) => a.id === id) || null; }

function init() {
  const raw = loadRaw();
  if (Array.isArray(raw.claudeAccounts) && raw.claudeAccounts.length) {
    accounts = raw.claudeAccounts
      .filter((a) => a && typeof a === 'object')
      // 认不出的字段原样留着、落盘时照写回去（开源路线 C14：新版本加的字段，装回旧版本也不丢）。
      // 其中 groups（[组 id]，缺省 = 所有人可用）是给将来「按组分配号」预留的，今天不参与选号（run-as.mjs accountGroups）。
      .map((a) => ({ ...a, id: String(a.id || newId()), label: String(a.label || ''), token: String(a.token || '') }))
      .map((a) => (a.tokenFrom === 'env' && !a.token ? { ...a, token: OAUTH || '' } : a))
      .map((a) => { const f = normFreeze(a.freeze); const { freeze: _f, ...rest } = a; return f ? { ...rest, freeze: f } : rest; });
    activeId = (raw.claudeActiveAccount && accounts.some((a) => a.id === raw.claudeActiveAccount))
      ? raw.claudeActiveAccount : accounts[0].id;
    // 激活号冻结着（手改了配置、旧版本留下的）：换到第一个没冻结的号
    if (isFrozen(byId(activeId))) { const ok = accounts.find((a) => !isFrozen(a)); if (ok) activeId = ok.id; }
  } else {
    // 从旧的 config.oauthToken 播种一个默认账号（token 可能为空——那就代表「用 ~/.claude
    // 里已登录的凭证」，不注入覆盖，行为与迁移前完全一致）。
    accounts = [{ id: newId(), label: '默认账号', token: OAUTH || '', ...(OAUTH_ENV_ONLY ? { tokenFrom: 'env' } : {}) }];
    activeId = accounts[0].id;
    persist();
  }
}
init();

export function getActiveAccount() { return accounts.find((a) => a.id === activeId) || null; }

// 当前激活账号 id——额度快照按号分槽（status.mjs），每轮 query 启动时取一次随事件记账。
export function activeAccountId() { return activeId; }

// 当前激活账号的 token（空串 = 不覆盖，沿用环境/登录态）。
export function activeToken() { const a = getActiveAccount(); return a ? a.token : ''; }

// 给前端的安全视图：不外泄完整 token，只给尾 6 位供辨认。
export function listAccounts() {
  return accounts.map((a) => ({
    id: a.id, label: a.label, active: a.id === activeId,
    hasToken: !!a.token, tokenTail: a.token ? a.token.slice(-6) : '', plan: normPlan(a.plan),
    ...freezeView(a),
  }));
}

// 路由能选的号（没冻结的），列表顺序不变。号池路由（account-router.mjs）算候选只看它。
export function routableAccounts() { return listAccounts().filter((a) => !a.frozen); }
export function accountFrozen(id) { return isFrozen(byId(id)); }

// 这个号的完整登录凭据（见文件头 login 字段）。服务端内部用，绝不回给前端。
export function accountLogin(id) { const a = accounts.find((x) => x.id === id); return a && a.login && typeof a.login === 'object' ? { ...a.login } : null; }
export function setAccountLogin(id, login) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return { error: '未找到该账号' };
  if (login && typeof login === 'object') a.login = { ...login }; else { delete a.login; forgetLoginTokens(id); }
  persist();
  return { ok: true };
}

// 服务端内部用（号池逐号用量，account-usage.mjs；配了 overlay 用量来源时交给它）：带完整 token，绝不直接回给前端。
export function listAccountsWithTokens() { return accounts.map((a) => ({ id: a.id, token: a.token })); }

// 用户手动标的套餐（'' = 自动识别）；status.mjs 解析套餐时最先看它。
export function accountManualPlan(id) { const a = accounts.find((x) => x.id === id); return a ? normPlan(a.plan) : ''; }

// 发给 CLI 带着的完整登录令牌 -> { acct, expiresAt }。登录刷新后令牌就换了，停放的 CLI 手里还是旧的那份，照样要认得出是哪个号。
const loginTokens = new Map();
export function noteLoginToken(token, acct, expiresAt) {
  if (!token) return;
  loginTokens.delete(token);
  loginTokens.set(token, { acct, expiresAt: Number(expiresAt) || 0 });
  // 过期的也留着：放了很久的会话再开口时，要认得出它带的是登录令牌（该换新的），不是推理令牌
  if (loginTokens.size > 100) loginTokens.delete(loginTokens.keys().next().value);
}
function forgetLoginTokens(acct) { for (const [t, v] of loginTokens) if (v.acct === acct) loginTokens.delete(t); }
export function loginTokenInfo(token) { const v = token ? loginTokens.get(token) : null; return v && byId(v.acct) ? { ...v } : null; }

// token 属于哪个号（CLI 直连官方的 OAuth 接口按它自己带的那份凭据算，读数要记到这个号名下）。
export function accountIdForToken(tok) {
  if (!tok) return '';
  const a = accounts.find((x) => x.token === tok || (x.login && x.login.accessToken === tok));
  return a ? a.id : (loginTokenInfo(tok) || {}).acct || '';
}

export function setActive(id) {
  if (!accounts.some((a) => a.id === id)) return { error: '未找到该账号' };
  if (isFrozen(byId(id))) return { error: FREEZE_ERR.frozenActive };
  activeId = id; persist();
  return { ok: true, active: activeId };
}

// 冻结 / 解冻。forMs：冻多久（0 = 直到手动解冻）。冻的正是激活号时，激活号换到列表里第一个没冻结的号（回 switchedTo）。
// 不许把最后一个没冻结的号也冻上：激活号得有地方落。
export function setFreeze(id, { frozen, forMs = 0 } = {}) {
  const a = byId(id);
  if (!a) return { error: '未找到该账号' };
  if (!frozen) {
    delete a.freeze;
    persist();
    return { ok: true, frozen: false };
  }
  const next = accounts.find((x) => x.id !== id && !isFrozen(x));
  if (!next) return { error: FREEZE_ERR.lastOne };
  a.freeze = makeFreeze(forMs);
  let switchedTo = '';
  if (activeId === id) { activeId = next.id; switchedTo = next.id; }
  persist();
  return { ok: true, frozen: true, until: a.freeze.until, ...(switchedTo ? { switchedTo, active: activeId } : {}) };
}

export function addAccount({ label, token, plan } = {}) {
  const t = String(token || '').trim();
  if (!t) return { error: 'token 不能为空。请在该账号下运行 claude setup-token 获取。' };
  const l = String(label || '').trim() || ('账号 ' + (accounts.length + 1));
  const id = newId();
  accounts.push({ id, label: l, token: t, ...(normPlan(plan) ? { plan: normPlan(plan) } : {}) });
  // S4：当前激活的号没有 token（向导里跳过了 Claude、播种出来的空「默认账号」），加了号却不激活，
  // Claude 照样没有认证——这时直接把新号设为激活号。
  // 但留空令牌的号 = 沿用本机登录态（~/.claude 凭据，见文件头的播种与 claudeEngineEnv）：本机真 claude login 过，
  // 空令牌也是在用订阅，加第二个号多半是为了自动换号，别把全局激活号静默切走（计费跟着换号）。
  // 例外：此刻在用 config 里的按量 key（apiKeyMode 'config'）——加订阅号就是要改用订阅，照旧激活。
  const act = getActiveAccount();
  const activated = !act || (!act.token && (!localLoginToken() || apiKeyMode() === 'config'));
  if (activated) activeId = id;
  persist();
  return { ok: true, id, ...(activated ? { active: id } : {}) };
}

export function updateAccount(id, { label, token, plan } = {}) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return { error: '未找到该账号' };
  if (typeof label === 'string' && label.trim()) a.label = label.trim();
  if (typeof token === 'string' && token.trim() && token.trim() !== a.token) { a.token = token.trim(); delete a.login; delete a.tokenFrom; forgetLoginTokens(id); }
  // plan 传了才动（老前端不带这个字段，别把手动标的套餐冲掉）；'' / 'auto' = 改回自动识别。
  if (typeof plan === 'string') { const v = normPlan(plan); if (v) a.plan = v; else delete a.plan; }
  persist();
  return { ok: true };
}

// 列表顺序 = 智能路由「回到首选号」的优先级（account-router.mjs）。delta：-1 上移、1 下移。
export function moveAccount(id, delta) {
  const i = accounts.findIndex((a) => a.id === id);
  if (i < 0) return { error: '未找到该账号' };
  const j = i + (delta < 0 ? -1 : 1);
  if (!delta || j < 0 || j >= accounts.length) return { ok: true };
  [accounts[i], accounts[j]] = [accounts[j], accounts[i]];
  persist();
  return { ok: true };
}

export function deleteAccount(id) {
  const i = accounts.findIndex((a) => a.id === id);
  if (i < 0) return { error: '未找到该账号' };
  if (accounts.length <= 1) return { error: '至少保留一个账号' };
  if (!accounts.some((a, j) => j !== i && !isFrozen(a))) return { error: FREEZE_ERR.deleteLeavesFrozen };
  const wasActive = activeId === id;
  accounts.splice(i, 1);
  if (wasActive) activeId = (accounts.find((a) => !isFrozen(a)) || accounts[0]).id;
  persist();
  return { ok: true, active: activeId };
}

// 本机 claude login 留下的凭据（同 account-usage.loginToken；那边 import 了本模块，这里不反向 import 免得成环）。
// macOS 的凭据在钥匙串里、读不到，按「没登录」算（加号照旧自动激活，同改动前）。
function localLoginToken() {
  const dir = String(process.env.CLAUDE_CONFIG_DIR || '').trim() || path.join(os.homedir(), '.claude');
  try { return JSON.parse(readFileSync(path.join(dir, '.credentials.json'), 'utf8')).claudeAiOauth.accessToken || ''; } catch { return ''; }
}

/** 本机 ~/.claude 是否已登录。macOS 凭据在钥匙串里读不到，回 null 表示未知（前端据此不误隐藏）。 */
export function localAuthed() {
  if (process.platform === 'darwin') return null;
  return !!localLoginToken();
}

// Claude 现在是不是走按量 API Key（给设置「订阅号池」页一句提示、报错卡片挑说法；来源见 config/index.mjs API_KEY_SOURCE）：
//   'env'           环境变量给的 ANTHROPIC_API_KEY——CLI 见到它就不用 OAuth，号池里的令牌都不生效；
//   'desktop'       桌面安装包的本机服务端、向导里选了 API Key——同上，号池令牌不生效；改用订阅号要去托盘「本机服务端 › 重新配置…」；
//   'config'        config.json 的 anthropicApiKey（启动时号池没有令牌才注入）且激活号没有令牌——在用 key，号池里加了令牌就改用订阅号；
//   'config-unused' config.json 里写了 anthropicApiKey 但没在用：号池里有令牌（启动时就有、没注入，或运行中激活号有了令牌）；
//   ''              没走 API Key（用号池 / 本机登录态）。
export function apiKeyMode() {
  if (API_KEY_SOURCE === 'unused') return 'config-unused';
  if (!process.env.ANTHROPIC_API_KEY) return '';
  if (API_KEY_SOURCE === 'config') return activeToken() ? 'config-unused' : 'config';
  return API_KEY_SOURCE === 'desktop' ? 'desktop' : API_KEY_SOURCE === 'env' ? 'env' : '';
}

// Claude 工具子进程的默认环境（铺在最底下，服务进程或部署者自己设了就以他们的为准）。
// PYTHONIOENCODING：Windows 上 Python 往管道写默认走 GBK，Bash 工具按 UTF-8 读，中文全成乱码（11-07 调试反馈：pandas 中文列名）。
// 只管 stdin/stdout/stderr，不碰 open() 的默认编码，读 GBK 文件的老脚本不受影响；PowerShell 工具这边控制台本来就是 UTF-8，照样正常。
export const TOOL_DEFAULT_ENV = Object.freeze({ PYTHONIOENCODING: 'utf-8' });

// 新版 CLI 的两处默认行为和 bridge 的用法相抵，起 CLI 时关掉（旧版不认这两个变量，带着无害）：
//   · 续接「别的账号 / API Key 建的会话」时停下来问人（2.1.341 起放量）——号池按请求换号、官方与自定义 API 互切后续聊都会撞上；
//   · 自动模式检查不了的动作让整轮以 is_error 抛错（2.1.337 起）——第三方模型上安全检查本来就不跑，bridge 已按轮退到接受编辑，
//     这里保留「拒掉这一步、接着跑」的老行为。
// 另开一项：启动就失败的那几种（号没同意新条款、组织策略拒绝等）默认只写 stderr，SDK 只抛一句「进程退出码 1」；
// 开了它 CLI 先写一条带 startup_failure_reason 的 result，错误卡按原因说清楚、号池认得出是哪个号（agents/claude/startup-failure.mjs）。
// 部署方在环境里显式设了的照旧生效（展开在前、会被 process.env 盖掉）。
export const CLI_COMPAT_ENV = Object.freeze({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1', CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR: '1', CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '1' });

// 号池「会话中无缝换号」的上游代理（claude-upstream.mjs 启动时注册；不反向 import，免得成环）。
let upstreamHook = null;
export function setEngineUpstream(fn) { upstreamHook = fn; }

// 进沙箱的成员用谁的账号、环境怎么拼（member-accounts/engine.mjs 启动时注册；不反向 import，免得成环）。
// fn(ctx, { route, pick, base }) → env 对象
let memberEngine = null;
export function setMemberEngine(fn) { memberEngine = fn; }

/** 服主的订阅（号池、本机登录）给不给这个身份用：管理员、服务账号（服主自己的程序）恒给，成员看「允许成员使用服务器的 Claude 订阅」。 */
export const lendsSubscription = (ctx) => ctx?.kind !== 'user' || getPolicy().member.hostSubscription || getUserById(ctx.user)?.service === true;
/** 不给订阅时成员能用的 API Key：环境变量里的；没有，就是 config.json 里写着、平时让位给号池的那一把（配了网关令牌的用网关）。 */
export const hostApiKey = () => String(process.env.ANTHROPIC_API_KEY || (!process.env.ANTHROPIC_AUTH_TOKEN && config.anthropicApiKey) || '').trim();

/** 这个地址是不是官方接口（没配就是）。 */
export const officialBase = (base) => !base || /^https:\/\/api\.anthropic\.com\/?$/i.test(base);

// 每次跑 Claude query() 时构造子进程 env：叠加当前激活账号 token + 沙箱 configDir。
// 返回 null 表示无需覆盖（configDir 为空且激活账号无 token）——此时让子进程直接继承
// process.env（含 boot 时设的默认 token），行为与切换功能上线前一致。
// 无缝换号开着时改让 CLI 的模型请求走本机代理：token 由代理逐请求现换，env 里放一个固定的号。
// 成员身份（ctx.sandbox：注册用户、插件沙箱）不再继承服务进程的全部环境：没有命令行的走白名单（家目录 / 临时目录
// 指到他自己的目录），有命令行的按名字剔掉凭据；CLI 认证要的那一份单独带上（runtime/member-boundary.mjs，开源路线 S2-5）。
// route = providerRouteToken(owner)：这一轮的子 agent 要能派第三方模型，CLI 也走本机代理（地址里带令牌，见 claude-upstream.mjs）。
// pick = 进沙箱的成员这一轮用谁的账号（member-accounts/claude.mjs pickClaude）；不给就按他此刻的选择现算。
export function claudeEngineEnv(ctx, { route, pick } = {}) {
  let touched = false;
  const env = ctx && ctx.sandbox ? memberEngineBase(ctx) : { ...process.env };
  if (ctx && boxed(ctx)) return memberEngine(ctx, { route, pick, base: { ...env, ...(ctx.configDir ? { CLAUDE_CONFIG_DIR: ctx.configDir } : {}) } });
  if (ctx && ctx.sandbox) touched = true;
  if (ctx && ctx.configDir) { env.CLAUDE_CONFIG_DIR = ctx.configDir; touched = true; }
  const lent = lendsSubscription(ctx);
  const up = upstreamHook ? upstreamHook({ route, keep: !lent }) : null;
  const tok = up && up.token !== undefined ? up.token : activeToken();
  if (!lent) {   // 服主不向成员提供订阅：从服务进程带过来的那份订阅令牌也去掉，有 API Key 就用它
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    if (hostApiKey()) env.ANTHROPIC_API_KEY = hostApiKey();
  } else if (tok) { env.CLAUDE_CODE_OAUTH_TOKEN = tok; touched = true; }
  // config.json 的 anthropicApiKey 只在启动时号池没有令牌才注入（config/index.mjs）；之后号池里有了激活号的令牌，
  // 就别再把它带给 CLI——CLI 见到 ANTHROPIC_API_KEY 会关掉 OAuth，订阅号白加、照样按量计费。
  if (lent && tok && API_KEY_FROM_CONFIG && env.ANTHROPIC_API_KEY) { delete env.ANTHROPIC_API_KEY; touched = true; }
  if (up) {
    // 服主接的是自己的网关、代理又不替它换号：带网关凭据的请求转去的就是那个网关，别让 CLI 当成官方地址
    if (up.token !== undefined || officialBase(env.ANTHROPIC_BASE_URL) || !(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)) env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL = '1';
    env.ANTHROPIC_BASE_URL = up.baseUrl;
    // 出站代理（net-proxy.mjs）开着时，CLI 到本机代理这一跳不能再绕去 Clash。
    for (const k of ['NO_PROXY', 'no_proxy']) if (!/(^|,)\s*127\.0\.0\.1\s*(,|$)/.test(env[k] || '')) env[k] = (env[k] ? env[k] + ',' : '') + '127.0.0.1';
    touched = true;
  }
  return touched ? env : null;
}
