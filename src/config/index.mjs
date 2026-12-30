// Boot config: load config.json (auto-generating one with a fresh token on first
// run), resolve all env overrides, set up OAUTH for the spawned Claude engine,
// and export the resulting runtime constants. Capability tables (model enums /
// defaults / per-model maps) live in ./capabilities.mjs — keep them separate.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { DATA_ROOT, PROGRAM_ROOT } from '../runtime/paths.mjs';
import { CLAUDE_MODEL_DEFAULT } from './capabilities.mjs';
import { resolveDeployProfile, DEFAULTS_VERSION } from './deploy-profile.mjs';
import { fleetManaged, fleetTokenHash } from './fleet.mjs';
import { parseLineConfig, activeAltOrigins } from './line-config.mjs';
import { resolveSystemDir, systemDirProblem, systemDirMemberName, seedSystemDir } from './system-dir.mjs';

// Mutable data can move out of the program tree in the packaged desktop client.
// ROOT remains the historical public name for the data root; static assets always
// resolve from PROGRAM_ROOT.
export const ROOT = DATA_ROOT;
export const CONFIG_PATH = path.join(ROOT, 'config.json');
export const PUBLIC_DIR = path.join(PROGRAM_ROOT, 'public');
export const UPLOADS = path.join(ROOT, 'uploads');
export const MEDIA = path.join(ROOT, 'media');

mkdirSync(UPLOADS, { recursive: true });
mkdirSync(MEDIA, { recursive: true });

// 默认都落在数据根里（BRIDGE_DATA_ROOT，没设就是程序目录）：任何平台、任何人拿到代码都能直接起。
// 原主机的 E:\ 路径写在它自己的 config.json 里，不再是代码默认值。
const DEFAULT_VAULT = path.join(ROOT, 'workspace');
const DEFAULT_USERS_ROOT = path.join(ROOT, 'users');
const managedHash = fleetTokenHash();

// 这次启动是不是刚生成的 config.json（server.mjs 据此在无界面形态的终端里打印首次接入说明）。
export let CONFIG_CREATED = false;

function loadConfigFile() {
  if (!existsSync(CONFIG_PATH)) {
    const cfg = {
      port: 8787,
      ...(managedHash ? {} : { token: randomBytes(24).toString('base64url') }),
      vaultPath: DEFAULT_VAULT,
      usersRoot: DEFAULT_USERS_ROOT,
      model: '',
      oauthToken: '',
      vertexProject: '',
      vertexLocation: 'global',
      // 新生成的配置按部署形态定默认值（见 deploy-profile.mjs）；没有这个键的老配置照旧按平台，升级不变
      defaultsVersion: DEFAULTS_VERSION,
    };
    writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    CONFIG_CREATED = true;
    if (managedHash) return cfg;
    // 完整令牌不打进日志（S6：stdout 常被重定向落盘）；告诉人去哪取。
    const cli = String(process.env.BRIDGE_CLI || '').trim() || 'node src/cli.mjs';
    console.log('首次启动：已生成 ' + CONFIG_PATH + '（含访问令牌）。');
    console.log('  查看令牌：' + cli + ' show-token　　手机扫码配对：' + cli + ' pair');
    return cfg;
  }
  try { return JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { console.error('Refusing to start: config.json exists but is not valid JSON. Fix it (or delete it to regenerate). ' + ((e && e.message) || e)); process.exit(1); }
}

const config = loadConfigFile();

// 部署形态（开源路线 S1-7）：desktop / server / docker，默认值按它定、不再按 win32 / linux，规则与新老部署的区别
// 见 deploy-profile.mjs。server.mjs 的监听地址、下面的多用户与 Claude in Chrome 默认值都从这里取。
export const DEPLOY = resolveDeployProfile({ env: process.env, platform: process.platform, config, exists: existsSync });

// 只有一个服务端（2026-10-21 起「主机端 / 服务端」两个版本合一）：装在 Linux VPS、Windows VPS、
// 还是自己电脑上，差别只在部署配置与下面这几项功能开关，config.json 的 features.<名> 逐项覆盖。
//   multiUser   注册、邀请码、普通账号登录。关着时只有管理员与「服务账号」（QQ 机器人这类）能登录。
//               默认值 = 「给谁用」（DEPLOY.multiUserDefault）：环境变量 BRIDGE_AUDIENCE=shared|self 是安装时的选择；
//               老配置写过 edition:"server" → 开、"host" → 关；S1-7 之前生成的配置（没有 defaultsVersion）沿用合一前的
//               取值——非 Windows 开、Windows 关，老部署升级后行为不变；新生成的配置一律「只给我自己」，要给别人用就打开它。
//   remoteAdmin 服务端控制台（/api/admin/*）对管理员身份远程开放。默认开：服务端在 VPS 上时根本没有
//               「本机直连」可用；管理员令牌本来就能让 Claude 在服务器上执行任意命令，远程管理没有多给权限。
//               会把自己关在门外的动作（停服务 / 停隧道 / 动开机自启、关掉正经由它连进来的公网隧道）
//               远程一律拒绝，只能在那台机器上做，见 routes/admin.mjs。
const featureOverrides = (config.features && typeof config.features === 'object') ? config.features : {};
export const FEATURES = Object.freeze({
  multiUser: DEPLOY.audience === 'shared',
  remoteAdmin: typeof featureOverrides.remoteAdmin === 'boolean' ? featureOverrides.remoteAdmin : true,
});

export const PORT = Number(process.env.PORT || config.port || 8787);
export const TOKEN = managedHash ? '' : process.env.BRIDGE_TOKEN || config.token || '';
// 服务端形态可以只存主令牌的 SHA-256（config.tokenHash，`npm run gen-token -- --hash` 生成）：
// config.json 被读到也拿不到能登录的东西。有明文 token 时以明文为准。
export const TOKEN_HASH = TOKEN ? '' : managedHash || (/^[0-9a-f]{64}$/i.test(String(config.tokenHash || '')) ? String(config.tokenHash).toLowerCase() : '');
export const VAULT = process.env.VAULT_PATH || config.vaultPath || DEFAULT_VAULT;
// 默认工作空间不存在就建出来（Claude 的 cwd 必须存在）；用户自己指的路径不替他建，缺了照常报错。
if (VAULT === DEFAULT_VAULT) mkdirSync(VAULT, { recursive: true });
// 「客户端没带 model」这一档的回落。config.json 的 model 留空即走 capabilities 的单一
// 真相（CLAUDE_MODEL_DEFAULT）——别再往 config.json 里钉死具体版本号，那正是前端芯片
// 显示 Opus 5、后端却跑 Opus 4.8 的成因。
export const MODEL = process.env.BRIDGE_MODEL || config.model || CLAUDE_MODEL_DEFAULT;

if ((!TOKEN || TOKEN.length < 16) && !TOKEN_HASH) {
  console.error('Refusing to start: access token is missing or too short (config.json token / tokenHash). Fix config.json.');
  process.exit(1);
}

// Auth for the spawned Claude engine: a long-lived subscription token from
// `claude setup-token`. The query subprocess inherits process.env, so setting
// it here is enough. An empty ANTHROPIC_API_KEY in the environment confuses
// auth resolution, so drop it.
// 令牌只经环境变量给（config.json 里没有同一个）：号池播种时只在内存里用、不写进 config.json（runtime/claude-account.mjs）
export const OAUTH_ENV_ONLY = !!process.env.CLAUDE_CODE_OAUTH_TOKEN && process.env.CLAUDE_CODE_OAUTH_TOKEN !== String(config.oauthToken || '');
export const OAUTH = process.env.CLAUDE_CODE_OAUTH_TOKEN || config.oauthToken || '';
if (OAUTH) process.env.CLAUDE_CODE_OAUTH_TOKEN = OAUTH;
if (process.env.ANTHROPIC_API_KEY === '') delete process.env.ANTHROPIC_API_KEY;
// 自动压缩窗口由每个会话自己注（agents/claude/retune.mjs）。它当场换窗口走的就是这个变量，会话里跑的命令会继承到；
// bridge 要是由这样的命令拉起来，变量又会传给它起的每一个 CLI、盖过设置里的压缩点——所以启动时去掉。
delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
// 按量 API Key 也可以写在 config.json 的 anthropicApiKey（安装向导 / 手改；Docker、Linux 不必再另配环境变量）。
// 但 Claude Code 非交互模式下只要有 ANTHROPIC_API_KEY 就整个关掉 OAuth（CLI utils/auth.ts isAnthropicAuthEnabled），
// 注进进程环境后号池里的订阅号全被它顶掉、悄悄改走按量计费。所以只在「没有任何订阅凭据」时注入：
// 环境变量没给 key、没有 CLAUDE_CODE_OAUTH_TOKEN / oauthToken、号池里没有带令牌的号（播种出来的空「默认账号」不算）。
// 运行中往号池加了号（激活号有令牌）：claudeEngineEnv 不再把这个 key 带给 CLI（runtime/claude-account.mjs）。
// 环境变量里显式给的 ANTHROPIC_API_KEY 是部署者自己定的，行为不变（照旧盖过号池）。
const CONFIG_API_KEY = String(config.anthropicApiKey || '').trim();
const ENV_API_KEY = String(process.env.ANTHROPIC_API_KEY || '').trim();
export const API_KEY_FROM_CONFIG = !!CONFIG_API_KEY && !ENV_API_KEY && !OAUTH
  && !(Array.isArray(config.claudeAccounts) && config.claudeAccounts.some((a) => a && String(a.token || '').trim()));
if (API_KEY_FROM_CONFIG) process.env.ANTHROPIC_API_KEY = CONFIG_API_KEY;
// API Key 是从哪来的（runtime/claude-account.mjs apiKeyMode 据此给设置页、报错卡片说对改法）：
//   'env'      部署者给的环境变量（盖过号池）；
//   'desktop'  桌面安装包的本机服务端：client/agent/server-run.mjs 把向导里选的 anthropicApiKey 原样经环境变量交过来
//              （与 config 里的同一个值）。用户在向导里明确选了 API Key，就照环境变量的规矩盖过号池——号池里留着的旧令牌
//              不能让它被静默忽略；改回订阅号在托盘「本机服务端 › 重新配置…」里改选订阅令牌（向导会删掉 anthropicApiKey）。
//              所以 server-run 的这份注入要留着，不能交给上面按号池决定；
//   'config'   上面按条件注入的 config.json anthropicApiKey；
//   'unused'   config.json 写了 anthropicApiKey，但号池里有令牌 / 有 oauthToken，没注入（Docker、Linux 手改配置的常见坑，设置页据此提示）；
//   ''         没有 API Key。
export const API_KEY_SOURCE = API_KEY_FROM_CONFIG ? 'config'
  : ENV_API_KEY ? (ENV_API_KEY === CONFIG_API_KEY && String(process.env.BRIDGE_SUPERVISED || '').trim() === 'desktop' ? 'desktop' : 'env')
  : CONFIG_API_KEY ? 'unused' : '';
// 禁掉 spawn 出的 claude 子进程的自动更新。实测坑（2026-07-12）：自更新中途被打断会把
// node_modules 里 SDK 内置的 claude.exe 改名成 .old.<ts> 且新档没落地 → 之后所有 Claude
// 调用统统 "Native CLI binary not found"。binary 版本升级由我们手动控制（npm update）。
process.env.DISABLE_AUTOUPDATER = '1';

// Codex CLI 程序的显式指定（config.json 的 codexBin 或环境变量）。桌面版的路径带版本哈希，
// 更新后旧目录会被删掉；只有文件还在才写进 process.env，否则留空让 Codex 扩展自己按顺序找，
// 免得一个失效路径传给所有子进程。
const CODEX_BIN_WANTED = process.env.CODEX_BIN || config.codexBin || '';
export const CODEX_BIN = CODEX_BIN_WANTED && existsSync(CODEX_BIN_WANTED) ? CODEX_BIN_WANTED : '';
if (CODEX_BIN) process.env.CODEX_BIN = CODEX_BIN;
else if (CODEX_BIN_WANTED) console.warn(`[config] CODEX_BIN 指向的文件不存在，已忽略：${CODEX_BIN_WANTED}`);

// Gemini-via-Vertex: ADC auth (gcloud auth application-default login). Project +
// location come from config.json / env; the phone picks a model client-side from
// capabilities.mjs. 凭据也可以在设置页上传（runtime/vertex-credentials.mjs）。
// 这四个是 let：设置「Agent › Vertex」里改了即时生效（setVertexConfig）——ESM 导入是活绑定，各处下一次读到的就是新值。
// 环境变量照旧优先：设了的那一项界面上只读（VERTEX_ENV）。
export const VERTEX_ENV = Object.freeze({
  project: !!process.env.VERTEX_PROJECT, location: !!process.env.VERTEX_LOCATION,
  mediaLocation: !!process.env.VERTEX_MEDIA_LOCATION, apiKey: !!process.env.GEMINI_API_KEY,
  openrouterKey: !!process.env.OPENROUTER_API_KEY,
});
export let VERTEX_PROJECT = process.env.VERTEX_PROJECT || config.vertexProject || '';
export let VERTEX_LOCATION = process.env.VERTEX_LOCATION || config.vertexLocation || 'global';
// Media models (Veo/Imagen/Lyria) are NOT on the 'global' endpoint — they live
// on a regional one (us-central1, verified for this project).
export let VERTEX_MEDIA_LOCATION = process.env.VERTEX_MEDIA_LOCATION || config.vertexMediaLocation || 'us-central1';
// Gemini Developer API key (for models not on Vertex, e.g. lyria-3).
export let GEMINI_API_KEY = process.env.GEMINI_API_KEY || config.geminiApiKey || '';
// OpenRouter key：图像页的 GPT Image（caps.image.openrouter）走 OpenRouter /api/v1/images，不经 Google。
export let OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || config.openrouterApiKey || '';

// { project?, location?, mediaLocation?, apiKey? }：只改传了的项，写回 config.json（其余键原样保留）。
// 被环境变量占着的项不写（写了也不生效，免得界面上看着改了其实没变）。
const VERTEX_KEYS = { project: 'vertexProject', location: 'vertexLocation', mediaLocation: 'vertexMediaLocation', apiKey: 'geminiApiKey', openrouterKey: 'openrouterApiKey' };
export function setVertexConfig(v = {}) {
  let raw;
  try { raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^﻿/, '')); } catch (e) { throw new Error('读不了 config.json：' + ((e && e.message) || e)); }
  for (const [k, ck] of Object.entries(VERTEX_KEYS)) {
    if (v[k] === undefined || VERTEX_ENV[k]) continue;
    raw[ck] = config[ck] = String(v[k] ?? '').trim();
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2), { mode: 0o600 });
  if (!VERTEX_ENV.project) VERTEX_PROJECT = config.vertexProject || '';
  if (!VERTEX_ENV.location) VERTEX_LOCATION = config.vertexLocation || 'global';
  if (!VERTEX_ENV.mediaLocation) VERTEX_MEDIA_LOCATION = config.vertexMediaLocation || 'us-central1';
  if (!VERTEX_ENV.apiKey) GEMINI_API_KEY = config.geminiApiKey || '';
  if (!VERTEX_ENV.openrouterKey) OPENROUTER_API_KEY = config.openrouterApiKey || '';
}

// 档 2「手机即远程文件系统」总开关。手机原生侧（SAF 文件桥）就绪前默认【关】——
// 开了 Claude 会多出 mcp__phone__* 工具，老 apk 收到 phone_cmd 无人响应只会超时。
// 测试：config.json 设 "phoneFs": true 或 env BRIDGE_PHONE_FS=1 + mock 手机端。
export const PHONE_FS = process.env.BRIDGE_PHONE_FS === '1' || config.phoneFs === true;

// 「手机操控」（Tier 2 意图 + Tier 3 无障碍）总开关。默认【关】——开了 Claude 会多出
// mcp__phoneControl__* 工具；手机端需装新 apk 并在设置里开启「手机操控」前台服务，否则
// 工具调用会回「未连接」。测试：config.json 设 "phoneControl": true 或 env BRIDGE_PHONE_CONTROL=1。
export const PHONE_CONTROL = process.env.BRIDGE_PHONE_CONTROL === '1' || config.phoneControl === true;


// Claude in Chrome：让 admin 的 Claude 驱动维护者本机已登录的 Edge（装了 Claude 扩展，经账号级
// 云中继连接）。2026-11-02 起所有部署形态默认【关】（DEPLOY.claudeInChromeDefault）：bridge 里的 agent 操作用户自己的
// 浏览器统一走 Web Bridge（扩展连用户电脑上的桌面客户端，设备浏览器工具带 browser 参数选浏览器，见 runtime/web-bridge.mjs）——
// Claude / Codex / dimensio 同一条路、互不抢标签。这里只留给显式打开的人。
// 仅 admin 注入（沙箱用户/Pro/快照一律不给——那是真实登录态）。
// 显式开关：config.json 设 "claudeInChrome": true/false，或 env BRIDGE_CLAUDE_IN_CHROME=1/0。
export const CLAUDE_IN_CHROME = process.env.BRIDGE_CLAUDE_IN_CHROME === '1' || (process.env.BRIDGE_CLAUDE_IN_CHROME !== '0'
  && (config.claudeInChrome === true || (config.claudeInChrome !== false && DEPLOY.claudeInChromeDefault)));
// Edge 扩展所登 claude.ai 账号的专用登录目录（`CLAUDE_CONFIG_DIR=<它> claude` 里 /login 一次）。
// 有凭据时 Chrome 工具单独起子进程用它，推理照走号池激活号——切号不再连带断 Edge。
export const CLAUDE_CHROME_CONFIG_DIR = process.env.BRIDGE_CLAUDE_CHROME_CONFIG_DIR || config.claudeChromeConfigDir
  || path.join(os.homedir(), '.claude-edge');

// wallpaperFolder = 工作空间内存放上传壁纸（及用户随附的深度图）的可见文件夹。
export const WALLPAPER_DIR = config.wallpaperFolder || '壁纸';

// Multi-user (Phase 1). Account/password users are sandboxed to their own folder
// under NATIVE_ROOT/<username>; system data (accounts, invite codes, auth sessions,
// usage — including password hashes) lives in SYSTEM_DIR and must NEVER
// sit inside a user folder. admin (the access token) is unaffected and keeps using
// the host (VAULT + ~/.claude + ROOT) exactly as before.
// SYSTEM_DIR 缺省 <usersRoot>/_system，可用 BRIDGE_SYSTEM_DIR / config.systemDir 单独放（见 system-dir.mjs）；
// 读写账号数据一律经这个常量，别再按 '_system' 拼路径。
export const NATIVE_ROOT = process.env.BRIDGE_USERS_ROOT || config.usersRoot || DEFAULT_USERS_ROOT;
export const SYSTEM_DIR = resolveSystemDir({ env: process.env, config, usersRoot: NATIVE_ROOT });
{
  const bad = systemDirProblem(NATIVE_ROOT, SYSTEM_DIR);
  if (bad) { console.error(`Refusing to start: ${bad}（systemDir=${SYSTEM_DIR}，usersRoot=${NATIVE_ROOT}）。改 config.json 的 systemDir 或环境变量 BRIDGE_SYSTEM_DIR。`); process.exit(1); }
  const seeded = seedSystemDir({ systemDir: SYSTEM_DIR, usersRoot: NATIVE_ROOT });
  // 复制失败、或旧目录已迁出而新目录是空的（被清空 / 盘没挂上）就停下：带着空的新目录起来，所有人都登不上，
  // 第一次写入后新目录不再是空的、也就再不会补复制
  if (seeded.error) { console.error(`Refusing to start: 账号数据目录 ${SYSTEM_DIR} 没能从 ${seeded.from} 准备好：${seeded.error}`); process.exit(1); }
}
try { mkdirSync(SYSTEM_DIR, { recursive: true }); } catch {}
// 账号数据目录在用户根里面时占掉的那层名字：不能当账号目录（users.mjs validName、account-lifecycle accountDir）
export const SYSTEM_DIR_MEMBER_NAME = systemDirMemberName(NATIVE_ROOT, SYSTEM_DIR);
export const userRoot = (name) => path.join(NATIVE_ROOT, name);

// 公网预览子域根域：pv-<token>.<该域> 经隧道 wildcard ingress 打回 bridge，由
// routes/preview-host.mjs 按 Host 反代到本机 dev server（token 即能力凭证）。
// 空 = 功能关闭（Preview 工具就不给公网 URL）。
// 托管卷可能来自另一台服务器，链接、扫码和备用线路都以本次部署的域名为准。
const ingressConfig = fleetManaged() ? {} : config;
export const PV_PUBLIC_DOMAIN = (process.env.PV_PUBLIC_DOMAIN || ingressConfig.pvPublicDomain || '').toLowerCase();

// 稳定公网 origin，用于生成可分享的下载链接（/s/<token>）。cloudflared-bridge.yml
// 的 named ingress `bridge.<域>` 固定指向本机 8787，跟 quick tunnel 不同、重启不变。
// 优先级：显式 env/config > 从 PV_PUBLIC_DOMAIN 推 `bridge.<域>`。空 = 未配公网域名，
// /api/share 只回相对路径 /s/<token>，由调用方（如 qq-bot）自己拼 base。
// 运行态可覆盖（let + 活绑定）：控制台「公网访问」开着时（runtime/public-access.mjs），它拿到的地址
// ——快速隧道的 trycloudflare 地址每起一次都会变——经 setRuntimePublicOrigin 换进来，各处 import 的
// PUBLIC_ORIGIN 读到的就是新值（读的地方都在请求处理时现读，没有在模块加载时抄走）；传 null 恢复配置值。
const CONFIGURED_PUBLIC_ORIGIN = (process.env.BRIDGE_PUBLIC_ORIGIN
  || ingressConfig.publicOrigin
  || (PV_PUBLIC_DOMAIN ? 'https://bridge.' + PV_PUBLIC_DOMAIN : '')).replace(/\/+$/, '');
export let PUBLIC_ORIGIN = CONFIGURED_PUBLIC_ORIGIN;
export function setRuntimePublicOrigin(url) {
  PUBLIC_ORIGIN = url ? String(url).replace(/\/+$/, '') : CONFIGURED_PUBLIC_ORIGIN;
}
export const configuredPublicOrigin = () => CONFIGURED_PUBLIC_ORIGIN;

// 公网线路：主地址之外的备用地址，以及分享链接用哪个地址。config.json 里的形状与环境变量优先级见 line-config.mjs；
// 运行中由 runtime/public-lines.mjs 改（写完 config.json 经 setRuntimeLineConfig 换进来），所以一律用函数现读。
//   publicAltOrigins()  同一台服务器的另外几个固定公网地址（自己的 VPS 反向代理进来的线路等）。只是告诉已登录的设备
//                       「这些地址后面也是我」（地址簿的 alt）：设备换过去之前照样要 hello 验签（签名绑着 Host，反代要原样传 Host）。
//   shareOrigin()       分享出去的链接（/w/ 分享空间、/s/ 直链）用哪个地址，没配就跟 PUBLIC_ORIGIN。和主地址分开，
//                       是为了让访客走另一条线路而不改动设备连接用的主地址。
let lineCfg = parseLineConfig(ingressConfig, process.env);
export const lineConfig = () => lineCfg;
export function setRuntimeLineConfig(next) { lineCfg = next; }
export const publicAltOrigins = () => activeAltOrigins(lineCfg, PUBLIC_ORIGIN);
export const shareOrigin = () => lineCfg.share || PUBLIC_ORIGIN || '';
// 这台服务器登记过的全部公网地址（主地址、备用线路含停用的、分享地址）：经它们进来的请求不算本机直连（runtime/local-direct.mjs），
// 反馈外发前也按它抹掉正文里的域名（runtime/feedback-upstream.mjs）
export const knownPublicOrigins = () => [PUBLIC_ORIGIN, CONFIGURED_PUBLIC_ORIGIN, lineCfg.share, ...lineCfg.known].filter(Boolean);


// Local desktop app sets BRIDGE_NO_AUTH=1: this server instance is bound to
// 127.0.0.1 and is NOT tunnel-exposed, so a token is pointless friction.
// The tunnel server never sets this, so it stays token-protected.
export const NO_AUTH = process.env.BRIDGE_NO_AUTH === '1';

// 服务端实际监听的地址（server.mjs 按它 listen）：NO_AUTH 的本机实例永远只听回环，其余按部署形态（DEPLOY.listenHost：
// BRIDGE_HOST > config.json 的 bindHost > 老配置的 0.0.0.0 / 新配置按形态）。要判断「手机能不能直连局域网地址」的地方
// （配对码、/api/app/server-info 的地址簿）认它，别只看 process.env.BRIDGE_HOST。
export const LISTEN_HOST = NO_AUTH ? '127.0.0.1' : DEPLOY.listenHost;

// Re-export the original loaded config object so callers that need the verbatim
// shape (e.g. admin.ps1's PHONE_PORT) can read it without another fs hit.
export { config };
