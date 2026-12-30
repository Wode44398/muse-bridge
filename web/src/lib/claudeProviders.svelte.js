// 设置 › Claude › 模型服务（自定义 API）的前端数据面。后端：src/routes/claude-providers.mjs。
// 主机管理员与成员各有一份（2026-10-27 起成员自带 Key）：成员的接口地址只许是公网、没有「本机模型」预设（cp.member）。
// 模型选择器读 cp.models（custom:<服务>:<模型>）；总线 {type:'claude.providers'} 推来就整份替换，
// 连上总线时的 hello 也带一份（claudeModels，各人自己的）——刷新后芯片不用等打开模型菜单。
//
// 推理强度（2026-10-21）：自定义模型的档位是它自己的表（设置里按模型配，含「不发」），不再套官方六档。
//   effortsFor(model)      该模型的档位表（官方模型 = caps.claude.efforts）
//   effortChoices(model)   给拉条 / 芯片用：自定义模型没有默认档时最前面多一项「默认」（= 什么都不发）
//   defaultEffortFor(model) 没选时用哪档（自定义模型 '' = 不发）
//   effectiveEffort(model, effort) 请求里该带的档：选的不在这个模型的表里（换模型带过来的）就不带
import { api } from './api.js';
import { busOn } from './bus.js';
import { me } from './state.svelte.js';
import { t, tr } from './i18n.js';
import { latestRead } from './latestRead.js';
import { onWhoChange } from './whoChange.svelte.js';
import { modelLabel } from './toolVerbs.js';
import { agentModelMismatch, isClaudeName } from './agentModel.js';

const blank = () => ({
  ok: false,          // 拿到过完整配置（= 当前身份能用自定义 API）：设置入口显不显示看它
  member: false,      // 成员自己的那份（只许公网地址、有个数上限）
  maxProviders: 0,
  canShare: false,    // 多用户服务器上的管理员：编辑器里出「共享给成员」开关
  shared: [],         // 成员：管理员共享给他的服务（只有名字、预设、协议、模型名；只能用，不能改）
  own: null,          // 成员：自己的 Key 现在给不给用 { ok, why, text }；不给用时只能看和删。管理员、老服务端 null
  proxyForced: false, // 部署方强制走出站代理：编辑器不摆「走出站代理」开关（服务端保存时也强制，见 runtime/claude-providers.mjs）
  modelsReady: false, // 模型清单到过（hello / 总线 / 拉取任一）：芯片据此区分「还没到」与「已停用」
  providers: [],
  models: [],         // 选择器用的扁平清单（只有启用的对话模型；hidden = 服务关了「显示在模型列表」）
  presets: [],
  err: '',
});
export const cp = $state(blank());
let loading = null, turn = 0;   // turn：换过几次登录的人，上一个人的请求晚到了不拿来画
onWhoChange(() => cp.ok || !!loading, () => { turn++; loading = null; Object.assign(cp, blank()); }, () => loadProviders());

function adopt(r) {
  if (Array.isArray(r?.providers)) cp.providers = r.providers;
  if (Array.isArray(r?.models)) { cp.models = r.models; cp.modelsReady = true; }
  if (Array.isArray(r?.presets)) cp.presets = r.presets;
  if (typeof r?.member === 'boolean') { cp.member = r.member; cp.maxProviders = r.maxProviders || 0; }
  if (typeof r?.canShare === 'boolean') cp.canShare = r.canShare;   // 只在 GET 里有
  if (Array.isArray(r?.shared)) cp.shared = r.shared;
  if (r?.own && typeof r.own === 'object') cp.own = r.own; else if (typeof r?.member === 'boolean') cp.own = null;
  if (typeof r?.proxyForced === 'boolean') cp.proxyForced = r.proxyForced;   // 只在 GET 里有；总线推送不带，不动
  cp.ok = true;
}

busOn((ev) => {
  if (!ev) return;
  if (ev.type === 'claude.providers') adopt(ev);
  else if (ev.type === 'hello' && Array.isArray(ev.claudeModels)) { cp.models = ev.claudeModels; cp.modelsReady = true; }
});

const msg = (e) => tr((e && e.body && (e.body.error || (typeof e.body === 'string' ? e.body : ''))) || (e && e.message) || String(e));

/** 拉一次（不能用的身份 403 → 静默，cp.ok 保持 false，界面不出入口）。 */
export const canUseCustomApi = () => me.kind === 'admin' || me.kind === 'user';
const read = latestRead();
export function loadProviders(force = false) {
  if (loading && !force) return loading;
  const mine = turn;
  const p = read(() => api.get('/api/claude/providers'), (r) => { if (mine !== turn) return; adopt(r); cp.err = ''; },
    (e) => { if (mine !== turn) return; if (e && (e.status === 403 || e.status === 401)) cp.ok = false; else cp.err = msg(e); }, () => !cp.ok)
    .finally(() => { if (loading === p) loading = null; });
  return (loading = p);
}
/** 这个模型够不着自动模式（自定义服务不是官方接口：安全检查只在官方接口上跑，服务端 runtime/auto-mode-reach.mjs）。 */
export function autoModeBlocked(modelId) {
  if (typeof modelId !== 'string' || !modelId.startsWith('custom:')) return false;
  return !!cp.models.find((m) => m.id === modelId)?.noAuto;
}
/** 模型清单还没到（老服务端的 hello 不带 / 同源跟随页没拿到 hello）：补拉一次。 */
export function ensureCustomModels() {
  if (cp.modelsReady || loading || !canUseCustomApi()) return;
  loadProviders();
}

async function post(path, body) {
  try { return await api.post(path, body); }
  catch (e) { throw new Error(msg(e)); }
}

export async function createProvider(draft) {
  const r = await post('/api/claude/providers/create', draft);
  await loadProviders(true);
  return r.provider;
}
export async function updateProvider(id, patch) {
  const r = await post('/api/claude/providers/update', { id, patch });
  await loadProviders(true);
  return r.provider;
}
export async function deleteProvider(id) {
  await post('/api/claude/providers/delete', { id });
  await loadProviders(true);
}
/** 拉端点的模型列表（每项附能力猜测）：已存的给 id；编辑中的草稿给 draft（可带 apiKey）。 */
export async function fetchRemoteModels({ id, draft }) {
  const r = await post('/api/claude/providers/models', { id, draft });
  return r.models || [];
}
/** 手动添加的型号：按内置型号表 / 名字猜能力（不联网）。 */
export async function guessModels(ids, protocol) {
  const r = await post('/api/claude/providers/guess', { ids, protocol });
  return r.models || [];
}
/** 测试连接：{ id } 测已存的；{ draft } 测编辑中的（没保存也能测）。 */
export async function testProvider({ id, draft, model }) {
  const r = await post('/api/claude/providers/test', { id, draft, model });
  return r.result;
}
/** 一键识别协议与地址。 */
export async function detectProvider({ id, draft }) {
  const r = await post('/api/claude/providers/detect', { id, draft });
  return r.detect;
}
/** 探测一个模型的能力（真打几次）。 */
export async function probeModel({ id, draft, model }) {
  const r = await post('/api/claude/providers/probe-model', { id, draft, model });
  return r.probe;
}
export async function providerLog(id) {
  const r = await api.get('/api/claude/providers/log?id=' + encodeURIComponent(id));
  return r.log || [];
}

export const isCustomModel = (id) => typeof id === 'string' && id.startsWith('custom:');
export const customModelInfo = (id) => cp.models.find((m) => m.id === id) || null;
/** 能选的对话模型：订阅模型 + 启用的自定义模型（[{ id, name }]，同输入框的模型芯片）。 */
export const claudeModelChoices = (capsData) => [...(capsData?.claude?.models || []), ...cp.models];

// —— 子 agent / 工作流 agent 的模型显示名（10-30）——
// 工作流 progress 里的 model 是 Claude 写进 agent() 的原样字符串：custom:<服务>:<型号>、裸型号 id（deepseek-v4-pro）
// 或 Claude 的 id / 别名。自定义模型用设置里的名字（「DeepSeek-V4-Pro」），清单里找不到（服务关了 / 不共享了）
// 只留型号段；Claude 的走 modelLabel（claude-sonnet-5-5 → Sonnet 5.5）。不要把 custom:p-xxxx: 露给用户。
// auto:<档>（按性价比阶梯由 bridge 在请求时换型号，见服务端 model-ratings.mjs）：served = 实际落到的模型
//（服务端按改写记录 / 子 agent 转录补），有就只显示真实模型（档位另由 effort 显示），拿不到才显示档名；档名见 agentAutoTier。
// 短别名（opus）同理：它在自定义服务会话里落到哪个型号由服务的对应表定。
// 点名了具体型号、答话的却是另一个：两个都要写出来，见 agentModelParts（画法在 components/claude/ModelName.svelte）。
const SHORT_ALIAS = /^(?:opus|sonnet|haiku|fable)(?:\[[^\]]+\])?$/i;
const AUTO_TIER = { top: () => t('自动·最难'), hard: () => t('自动·难'), normal: () => t('自动·常规'), light: () => t('自动·机械') };
/** auto:<档> → 「自动·难」；不是 auto 名回 ''。 */
export function agentAutoTier(id) {
  const auto = /^auto:(\w+)$/i.exec(typeof id === 'string' ? id.trim() : '');
  if (!auto) return '';
  const f = AUTO_TIER[auto[1].toLowerCase()];
  return f ? f() : id.trim();
}
export function agentModelName(id, served) {
  const s = typeof id === 'string' ? id.trim() : '';
  if (!s) return '';
  const tier = agentAutoTier(s);
  if (tier) return (served && agentModelName(served)) || tier;
  if (served && SHORT_ALIAS.test(s) && !SHORT_ALIAS.test(served)) return agentModelName(served);
  if (isCustomModel(s)) {
    const hit = customModelInfo(s);
    return (hit && hit.name) || s.split(':').slice(2).join(':') || s;
  }
  if (isClaudeName(s)) return modelLabel(s) || s;
  const low = s.replace(/\[1m\]$/i, '').toLowerCase();
  const hits = cp.models.filter((m) => m.id.split(':').slice(2).join(':').toLowerCase() === low);
  return hits.length === 1 && hits[0].name ? hits[0].name : s;
}
// 实际答话的型号常是裸名：先在点名的那个服务里找，几个服务都有同名型号时才不会认错
function servedModelName(served, requested) {
  const pid = isCustomModel(requested) && !isCustomModel(served) ? requested.split(':')[1] : '';
  const hit = pid ? customModelInfo(`custom:${pid}:${served}`) : null;
  return (hit && hit.name) || agentModelName(served);
}
/** 任务卡上的型号：{ name, actual }。actual 只在点名的与实际答话的不是同一个型号时有（两边重名就写原始型号，否则看不出不同）。 */
export function agentModelParts(id, served) {
  const name = agentModelName(id, served);
  const diff = agentModelMismatch(id, served);
  if (!diff) return { name, actual: '' };
  const actual = servedModelName(diff.served, diff.requested);
  return { name, actual: actual === name ? diff.served.replace(/^custom:[^:]*:/, '') : actual };
}
/** 型号的悬停说明：对得上就是名字本身；对不上、没有实际记录时说清哪个是请求的、哪个是实际的。 */
export function agentModelTip(id, served, { failed = false } = {}) {
  const { name, actual } = agentModelParts(id, served);
  if (!name) return '';
  if (actual) return t('请求的模型：{a}；实际使用的模型：{b}', { a: name, b: actual });
  if (served || isClaudeName(id)) return name;   // 官方会话里点 Claude 名字的不带实际型号：没有记录不等于没完成
  return failed ? t('请求的模型：{a}；请求未完成', { a: name }) : t('请求的模型：{a}', { a: name });
}
const EFFORT_NAME = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
export const agentEffortName = (e) => (typeof e === 'string' && e ? EFFORT_NAME[e] || e : '');
/** 一组 agent 的模型构成（按首次出现排序；点名的与实际的不一致的单独成组、排在最前，免得被行尾截掉）：[{ name, actual, count }]——紧凑卡那一行「DeepSeek-V4-Pro ×2 · Sonnet 5.5 ×2」。 */
export function agentModelMix(agents) {
  const out = new Map();
  for (const a of agents || []) {
    const p = agentModelParts(a && a.model, a && a.servedModel);
    if (!p.name) continue;
    const key = p.name + '\n' + p.actual, hit = out.get(key);
    if (hit) hit.count += 1; else out.set(key, { ...p, count: 1 });
  }
  return [...out.values()].sort((a, b) => !!b.actual - !!a.actual);
}
/** 能不能开 fast mode：官方模型看 caps 支持表；自定义模型看服务端给的 fast（官方 api.anthropic.com + 支持的 Opus 才有）。 */
export const modelSupportsFast = (id, capsData) => (isCustomModel(id) ? !!customModelInfo(id)?.fast : (capsData?.claude?.fast || []).includes(id));
/**
 * 这个模型能选的速度档（不含 Standard，交给 lib/speedTier.js 的 tiersOf / effectiveTier）：
 * 自定义模型看服务端给的 speeds（模型中心的官方 OpenAI：['fast'] / ['fast','ultrafast']；官方 Anthropic 服务能开 fast 的：['fast']），
 * 老服务端没给 speeds 时按 fast 当作只有 Fast；官方 Claude 模型在 caps.claude.fast 里的只有 Fast。
 */
export function modelSpeeds(id, capsData) {
  if (isCustomModel(id)) {
    const info = customModelInfo(id);
    return Array.isArray(info?.speeds) ? info.speeds : info?.fast ? ['fast'] : [];
  }
  return (capsData?.claude?.fast || []).includes(id) ? ['fast'] : [];
}

// —— 推理强度：按模型 ——
/** 该模型的档位表 [{id, name}]。自定义模型取它自己的；官方模型取 capabilities。 */
// Ultracode 不在档位表里：它是拉条面板下面独立的勾选（10-30），自定义模型同样有。
export function effortsFor(modelId, capsData) {
  if (isCustomModel(modelId)) return customModelInfo(modelId)?.efforts || [];
  return capsData?.claude?.efforts || [];
}
/** 没选时用哪档：自定义模型的默认档（'' = 什么都不发，用厂商默认）；官方模型回 null（调用方按 claudeEffortFallback）。 */
export function defaultEffortFor(modelId) {
  if (!isCustomModel(modelId)) return null;
  return customModelInfo(modelId)?.effortDefault || '';
}
/** 拉条 / 芯片的可选项：自定义模型没有默认档时最前面放「默认」（id ''，选它 = 不带档位、什么都不发）。
 *  档位表空的自定义模型也给这一项「默认」：芯片照常显示，面板里还能勾 Ultracode。 */
export function effortChoices(modelId, capsData) {
  const list = effortsFor(modelId, capsData);
  if (isCustomModel(modelId) && customModelInfo(modelId) && !defaultEffortFor(modelId)) return [{ id: '', name: t('默认') }, ...list];
  return list;
}
/** 请求里该带的档位：自定义模型只认它自己表里的（清单还没到时照带，服务端会再校验）；官方模型原样。 */
export function effectiveEffort(modelId, effort) {
  if (!effort) return null;
  if (!isCustomModel(modelId) || !cp.modelsReady) return effort;
  return effortsFor(modelId).some((e) => e.id === effort) ? effort : null;
}

/** 设置入口的摘要：「{p} 个服务 · {m} 个模型（{h} 个已隐藏）」——只数启用服务里启用的对话模型。 */
export function cpSummary() {
  const live = cp.providers.filter((p) => p.enabled);
  const count = (p) => p.models.filter((m) => m.enabled && m.kind !== 'other').length;
  const m = live.reduce((n, p) => n + count(p), 0);
  const h = live.filter((p) => p.showInPicker === false).reduce((n, p) => n + count(p), 0);
  return { p: cp.providers.length, m, h };
}
export function cpSummaryText() {
  const s = cpSummary();
  if (!s.p) return '';
  return t('{p} 个服务 · {m} 个模型', s) + (s.h ? t('（{h} 个已隐藏）', s) : '');
}
