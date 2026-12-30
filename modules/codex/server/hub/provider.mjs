// 模型中心去向（方案第八节）：Codex 跑模型中心里的模型。
// 实测：Codex 开轮时拿线程的提供方和 home 配置里的「当前提供方」比，对不上就拒（线程级 config 覆盖不了），
// 所以一个 home 只能有一个提供方。做法：专用的 hub home（不登录 ChatGPT）只配一个 bridge_hub 提供方，
// 地址指向 bridge 自己的本机内部接口（hub/router.mjs）；模型名写成「<服务>/<模型>」，内部接口拆开、转给那个服务的
// Responses 端点（模型中心的服务 = 网关的 responses 段，按需翻译成 Chat / Anthropic）。地址是 bridge 自己的端口，
// 网关端口与密钥每次重启都变也不用改这份配置。
// 进沙箱的成员各有自己的一个（hubSeat）：在他的沙箱里起，地址是门（router.mjs 的 codex-hub），看得到服主共享的和他自己模型中心里的。

import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PORT } from '@bridge/core/config/index.mjs';
import { boxed, doorUrl } from '@bridge/core/runtime/member-box.mjs';
import { modelServices, ownModelServices, serviceHash } from '@bridge/core/runtime/model-services.mjs';
import { ownerKey, ranByAdmin } from '@bridge/core/runtime/principal.mjs';
import { authDir } from '../member/creds.mjs';
import { launchSeat } from '../member/launch.mjs';
import { brandNew, seatHome } from '../member/seats.mjs';
import { hubHome } from '../pool/homes.mjs';
import { getAppServer, listAppServers, retireAppServer } from '../runtime/instances.mjs';
import { touch, busy } from '../pool/hosts.mjs';
import { buildHubCatalog, codexEfforts, codexEffortOf, planAliases } from './catalog.mjs';
import { cleanSpeeds, effectiveSpeed, speedSlug } from '../models/speed.mjs';
import { codexInstalled } from '../runtime/binary.mjs';

export const HUB_ID = 'hub';
export const HUB_PROVIDER = 'bridge_hub';
const TOKEN_ENV = 'BRIDGE_CODEX_HUB_TOKEN';
// 进程内令牌：hub 进程经 env_key 带它来调内部接口；bridge 重启就换（hub 进程也随之重起）
const token = randomBytes(24).toString('hex');
export const hubToken = () => token;

export { hubHome };
let baseOverride = '';
/** 测试用：hub 进程的提供方地址改指测试里起的接口。 */
export function _setHubBaseForTest(url) { baseOverride = url || ''; }
export function hubBaseUrl() { return baseOverride || `http://127.0.0.1:${PORT}/api/internal/codex-hub`; }

export function hubConfig({ catalog = '', base = hubBaseUrl() } = {}) {
  return [
    `model_provider = "${HUB_PROVIDER}"`,
    // 模型中心各模型的资料（hub/catalog.mjs）：TOML 单引号字面量，Windows 路径的反斜杠不用转义
    ...(catalog ? [`model_catalog_json = '${catalog}'`] : []),
    'cli_auth_credentials_store = "file"',
    '',
    // 没登录 ChatGPT：关掉应用目录与插件市场（否则会去连 chatgpt.com、往 home 里拉几十 MB 插件仓库）
    '[features]',
    'apps = false',
    'plugins = false',
    'remote_plugin = false',
    'plugin_discovery_prefetch = false',
    '',
    `[model_providers.${HUB_PROVIDER}]`,
    'name = "Bridge 模型中心"',
    `base_url = "${base}"`,
    'wire_api = "responses"',
    `env_key = "${TOKEN_ENV}"`,
    'requires_openai_auth = false',
    'supports_websockets = false',
    '',
  ].join('\n');
}

const writeIfChanged = (file, text) => {
  let have = null;
  try { have = readFileSync(file, 'utf8'); } catch {}
  if (have === text) return false;
  writeFileSync(file, text);
  return true;
};

/** 写 hub home 的配置与模型资料表；返回这两样有没有变（变了要重起进程才生效）。 */
function ensureHubHome() {
  const home = hubHome();
  mkdirSync(home, { recursive: true });
  const services = modelServices('codex').filter((s) => s.responsesUrl).map(forCatalog);
  let catalog = '';
  let changed = false;
  try {
    const data = buildHubCatalog(services);
    if (data) {
      catalog = path.join(home, 'model_catalog.json');
      changed = writeIfChanged(catalog, JSON.stringify(data, null, 1)) || changed;
    }
  } catch (e) { console.warn('[codex-hub] 模型资料表没写成：', e?.message || e); catalog = ''; }
  changed = writeIfChanged(path.join(home, 'config.toml'), hubConfig({ catalog })) || changed;
  return { home, changed };
}

/** 模型中心的那个进程（懒启动，空闲回收同号池）。配置或资料表变了、进程又空着：先停掉，下面按新配置重起。 */
// 资料表 / 配置变了、但当时进程正忙没能重起：记着，等它空下来那次再重起
let stale = false;
export function hubServer(ctx = null) {
  if (boxed(ctx)) return memberHubServer(ctx);
  const { home, changed } = ensureHubHome();
  if (changed || stale) {
    const running = listAppServers().find((s) => s.id === HUB_ID);
    if (running && busy(running)) stale = true;
    else { stale = false; if (running) retireAppServer(HUB_ID); }
  }
  return getAppServer(HUB_ID, { home, inherit: 'pool', env: { [TOKEN_ENV]: token }, label: '模型中心' });
}

const forCatalog = (s) => ({ tag: serviceTag(s), models: s.models, defaultModel: s.defaultModel });
/** 成员沙箱里只跑模型中心的那个进程。 */
export function hubSeat(ctx) {
  const member = boxed(ctx);
  return { member, accountId: HUB_ID, hub: true, own: false, chatgpt: false, key: `${HUB_ID}@${member}`, label: '模型中心', home: seatHome(member, HUB_ID), hostHome: '' };
}
let launcher = launchSeat;
/** 测试用：换掉「在沙箱里起进程」那一步。 */
export function _setHubLauncherForTest(fn) { launcher = fn || launchSeat; }
// 他能用的服务变了（共享、撤掉、自己改了型号）就换个新进程；忙着的等空下来那次再换。资料表放在内存盘上他那一处，只读得到不必落盘
function memberHubServer(ctx) {
  const seat = hubSeat(ctx), services = hubServices(ctx).map(forCatalog), sig = JSON.stringify(services);
  const running = listAppServers().find((s) => s.id === seat.key);
  if (running && running.seat.sig !== sig && !busy(running)) retireAppServer(seat.key);
  seat.sig = sig;
  seat.env = { [TOKEN_ENV]: 'door' };
  seat.config = () => {
    const data = buildHubCatalog(services), file = path.join(authDir(seat), 'model_catalog.json');
    if (data) writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
    return hubConfig({ catalog: data ? file : '', base: doorUrl(seat.member, 'codex-hub') });
  };
  return getAppServer(seat.key, { home: seat.home, inherit: 'pool', label: seat.label, seat, vouch: brandNew, launch: () => launcher(seat) });
}

// 模型名里的服务标识：插件 + 服务 id 的短哈希（不含 /，模型 id 自己可以含 /，按第一个 / 拆）
export const serviceTag = (s) => 'h' + serviceHash(s.plugin, s.sid, 10);

/** 这个身份能用的模型中心服务：成员只看「共享给成员」的，进沙箱的另有他自己模型中心里的（own: true；管理员代发的那一轮没有）。 */
export function hubServices(ctx) {
  const admin = ctx?.kind === 'admin';
  const lent = modelServices('codex').filter((s) => s.responsesUrl && (admin || s.members));
  if (!boxed(ctx) || ranByAdmin(ctx)) return lent;
  return [...lent, ...ownModelServices(ownerKey('user', ctx.user), 'codex').filter((s) => s.responsesUrl).map((s) => ({ ...s, own: true }))];
}

/** 给前端的模型中心目录：[{ service, name, logo, models:[{ id:'<服务>/<模型>', model, label, contextWindow?, efforts?, speeds?, local?, loaded? }] }] */
export function hubCatalog(ctx) {
  return hubServices(ctx).map((s) => ({
    service: serviceTag(s), name: s.name, logo: s.logo || '',
    models: s.models.map((m) => ({
      id: `${serviceTag(s)}/${m.id}`, model: m.id, label: m.label || m.id,
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      ...(m.maxContextWindow ? { maxContextWindow: m.maxContextWindow } : {}),
      ...(m.inputModalities ? { inputModalities: m.inputModalities } : {}),
      ...(codexEffortOf(m.effortDefault) ? { effortDefault: codexEffortOf(m.effortDefault) } : {}),
      // 只给 Codex 认得的强度名（off → none）：前端拿它当 Codex 的 effort 发
      ...(Array.isArray(m.efforts) ? { efforts: codexEfforts(m.efforts) } : {}),
      isDefault: m.id === s.defaultModel,
      // 速度档（只官方 OpenAI 的服务有）：['fast'] / ['fast','ultrafast']，选择器据此出速度胶囊
      ...(cleanSpeeds(m.speeds).length ? { speeds: cleanSpeeds(m.speeds) } : {}),
      // 本机模型（插件标了 local）：带上此刻加载没有，菜单行小字写「已加载 / 用时加载」
      ...(m.local ? { local: true, loaded: !!m.loaded } : {}),
    })),
  }));
}

/** 「<服务>/<模型>」→ { service, model }；不认识返回 null。ctx 给了就按身份筛（成员只认共享的）。 */
export function resolveHubModel(name, ctx = null) {
  const str = String(name || '');
  const at = str.indexOf('/');
  if (at <= 0) return null;
  const tag = str.slice(0, at);
  const model = str.slice(at + 1);
  const list = ctx ? hubServices(ctx) : modelServices('codex').filter((s) => s.responsesUrl);
  const service = list.find((s) => serviceTag(s) === tag);
  if (!service) return null;
  const spec = service.models.find((m) => m.id === model);
  return spec ? { service, model, spec } : null;
}

/** 走模型中心的一轮实际用哪个型号：不在服务里就用第一个服务的默认型号；一个服务都没有回 null。 */
export function hubModelFor(ctx, model) {
  if (resolveHubModel(model, ctx)) return model;
  const first = hubServices(ctx)[0];
  return first ? `${serviceTag(first)}/${first.defaultModel || first.models[0].id}` : null;
}
/** 像模型中心的模型名（「<服务标识>/<模型>」），不管这个服务现在还在不在。 */
export const hubNamed = (name) => /^h[0-9a-f]{10}\/./.test(String(name || ''));
/** 点名的模型中心模型已经没有了（服务删了、撤了共享、型号下架）：迁到哪边都没用，和 model-side 分开。 */
export const modelGone = (name) => Object.assign(new Error(`模型中心中已没有模型「${String(name).slice(String(name).indexOf('/') + 1)}」，请在模型列表中重新选择模型。`), { status: 409, code: 'model-gone' });
/** 会话所在的一边不认要用的模型。界面见到这个 code 会按 accountId 更正会话所在的账号，迁过去再发。 */
export const wrongSide = (accountId, message) => Object.assign(new Error(message), { status: 409, code: 'model-side', accountId });
/**
 * 这一轮走模型中心：返回 route（同号池的形状）。没指定模型才用第一个服务的默认模型；指定了却不在服务里就报错，
 * 换成别的模型跑等于把对话发给了用户没选的那一家。
 */
export function hubRoute(ctx, { model }) {
  const name = hubModelFor(ctx, model);
  if (name && model && name !== model) throw hubNamed(model) ? modelGone(model) : wrongSide(HUB_ID, `当前对话使用模型中心的模型，其中没有「${model}」。请在模型列表中重新选择模型。`);
  if (!name) throw Object.assign(new Error('模型中心里没有给 Codex 用的模型（模型中心 › 服务 › 去向勾上 Codex）'), { status: 409, code: 'no-hub-model' });
  return { ...hubThread(ctx), picked: 'hub', model: name };
}
function hubThread(ctx) {
  const server = hubServer(ctx), key = server.id;
  touch(key);
  return { accountId: HUB_ID, server, home: server.seat ? server.seat.home : hubHome(), key, ...(server.seat ? { seat: server.seat } : {}) };
}

/**
 * 这一轮交给 hub 进程的型号名与生效的速度档：name = 「<服务>/<模型>」（已夹好的本体），want = 想要的档（任意写法）。
 * 型号的 speeds 里没有这一档就往下就近（Ultrafast → Fast），一档都没有 = Standard。
 * @returns {{ turnModel: string, tier: null|'fast'|'ultrafast' }}  turnModel = 本体或「本体@档」（hub/catalog.mjs 登记的隐藏别名）
 */
export function hubTurnModel(ctx, name, want, effort) {
  const spec = resolveHubModel(name, ctx)?.spec;
  if (planAliases(spec).includes(effort)) name = `${name}@effort-${effort}`;
  const tier = effectiveSpeed(want, spec?.speeds);
  return { turnModel: speedSlug(name, tier), tier };
}

export function hubEffort(spec, requested, fallback) {
  if (!spec?.reasoningLevels) return requested || fallback;
  const levels = codexEfforts(spec.efforts);
  return [requested, spec.effortDefault, fallback].find((e) => levels.includes(e)) || levels[0] || fallback;
}

/** 模型中心会话的进程（会话操作、删除用）：成员还得有能用的模型中心服务，否则够不着。 */
export function hubThreadRoute(ctx) {
  if (ctx?.kind !== 'admin' && !hubServices(ctx).length) return null;
  return hubThread(ctx);
}

/** 模型中心界面给不给「Codex」去向：这台机器上找得到 Codex 程序（hub 进程起得来）。 */
export function hubAvailable() { return codexInstalled(); }
