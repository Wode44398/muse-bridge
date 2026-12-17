// 模型中心去向（方案第八节）：Codex 跑模型中心里的模型。
// 实测：Codex 开轮时拿线程的提供方和 home 配置里的「当前提供方」比，对不上就拒（线程级 config 覆盖不了），
// 所以一个 home 只能有一个提供方。做法：专用的 hub home（不登录 ChatGPT）只配一个 bridge_hub 提供方，
// 地址指向 bridge 自己的本机内部接口（hub/router.mjs）；模型名写成「<服务>/<模型>」，内部接口拆开、转给那个服务的
// Responses 端点（模型中心的服务 = 网关的 responses 段，按需翻译成 Chat / Anthropic）。地址是 bridge 自己的端口，
// 网关端口与密钥每次重启都变也不用改这份配置。

import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PORT } from '@bridge/core/config/index.mjs';
import { modelServices, serviceHash } from '@bridge/core/runtime/model-services.mjs';
import { registryDir } from '../pool/accounts.mjs';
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

export function hubHome() { return path.join(registryDir(), 'hub-home'); }
let baseOverride = '';
/** 测试用：hub 进程的提供方地址改指测试里起的接口。 */
export function _setHubBaseForTest(url) { baseOverride = url || ''; }
export function hubBaseUrl() { return baseOverride || `http://127.0.0.1:${PORT}/api/internal/codex-hub`; }

export function hubConfig({ catalog = '' } = {}) {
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
    `base_url = "${hubBaseUrl()}"`,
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
  const services = modelServices('codex').filter((s) => s.responsesUrl)
    .map((s) => ({ tag: serviceTag(s), models: s.models, defaultModel: s.defaultModel }));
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
export function hubServer() {
  const { home, changed } = ensureHubHome();
  if (changed || stale) {
    const running = listAppServers().find((s) => s.id === HUB_ID);
    if (running && busy(running)) stale = true;
    else { stale = false; if (running) retireAppServer(HUB_ID); }
  }
  return getAppServer(HUB_ID, { home, inherit: 'pool', env: { [TOKEN_ENV]: token }, label: '模型中心' });
}

// 模型名里的服务标识：插件 + 服务 id 的短哈希（不含 /，模型 id 自己可以含 /，按第一个 / 拆）
export const serviceTag = (s) => 'h' + serviceHash(s.plugin, s.sid, 10);

/** 这个身份能用的模型中心服务（成员只看「共享给成员」的）。 */
export function hubServices(ctx) {
  const admin = ctx?.kind === 'admin';
  return modelServices('codex').filter((s) => s.responsesUrl && (admin || s.members));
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

/** 这一轮走模型中心：夹紧模型（不在服务里就用服务的默认模型），返回 route（同号池的形状）。 */
export function hubRoute(ctx, { model }) {
  const hit = resolveHubModel(model, ctx);
  let name = model;
  if (!hit) {
    const first = hubServices(ctx)[0];
    if (!first) throw Object.assign(new Error('模型中心里没有给 Codex 用的模型（模型中心 › 服务 › 去向勾上 Codex）'), { status: 409, code: 'no-hub-model' });
    name = `${serviceTag(first)}/${first.defaultModel || first.models[0].id}`;
  }
  touch(HUB_ID);
  return { accountId: HUB_ID, server: hubServer(), home: hubHome(), picked: 'hub', model: name };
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
  return { accountId: HUB_ID, server: hubServer(), home: hubHome() };
}

/** 模型中心界面给不给「Codex」去向：这台机器上找得到 Codex 程序（hub 进程起得来）。 */
export function hubAvailable() { return codexInstalled(); }
