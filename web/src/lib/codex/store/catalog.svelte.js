// 模型、号池、额度、设置：选择器、托盘、上下文环、额度卡读这里。
//   模型：GET /api/codex/models → { accounts, merged:[号池模型], hub:[模型中心按服务] }
//   号池：GET /api/codex/pool（成员只有共享给他的号）；变化经总线 codex.pool 推来（只推管理员）
//   额度：GET /api/codex/usage?account= → { available, buckets:[{ id, name, windows:[{ id, usedPercent, durationMins, resetsAt }] }] }
//   设置：GET /api/codex/settings → effective（这个身份的默认审批 / 沙盒档与允许的范围）

import { me, caps } from '../../state.svelte.js';
import { codexCapabilities } from '../../caps.js';
import { tr } from '../../i18n.js';
import { codexApi } from '../api.js';
import { visibleCodexAccounts } from '../settings-logic.js';
import { normTier, effectiveTier } from '../../speedTier.js';
import { codex, current } from './state.svelte.js';
import { codexPrefs } from '../prefs.svelte.js';

const SEL_KEY = 'bridge-codex-selection';

// 强度档一律用官方英文原名（桌面版 composer.mode.local.reasoning.*.label），中文界面也不译
// persistent：GPT-6.3 Astra 起有的一档，排在 Ultra 之后（2026-12-12 Codex 0.177 的 model/list）
export const EFFORT_LABEL = { none: 'None', minimal: 'Minimal', low: 'Light', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
export const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
export const effortLabel = (e) => EFFORT_LABEL[e] || (e ? e[0].toUpperCase() + e.slice(1) : '');

// 认不出的新档（新模型带来的）排在认得的后面、保持目录给的先后——目录本身就是从低到高排的
const rank = (e) => { const i = EFFORT_ORDER.indexOf(e); return i < 0 ? EFFORT_ORDER.length : i; };
const sortEfforts = (list) => {
  const uniq = [...new Set(list.filter(Boolean))];
  return uniq.map((e, i) => [e, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([e]) => e);
};

/**
 * 选择器的分组：
 *   { key:'pool', name:'ChatGPT 账号', items:[…] }，然后模型中心每个服务一组 { key, name, logo, hub:true, items }
 * 条目：{ id, name, desc, efforts, defEffort, speeds, ctx, accounts, isDefault, hub, service, local?, loaded? }
 *   speeds：这个型号能选的速度档（[] / ['fast'] / ['fast','ultrafast']）。号池 = ChatGPT 订阅，serviceTiers 里有 priority 就只有 Fast；
 *   模型中心 = 服务端随目录带下来的 speeds（只官方 OpenAI 的服务有）。
 */
export function modelGroups() {
  const m = codex.models;
  const groups = [];
  const merged = Array.isArray(m?.merged) ? m.merged.filter((x) => x?.id && !x.hidden) : [];
  const own = merged.map((x) => ({
    id: x.id, name: x.displayName || x.id, desc: x.description || '',
    efforts: sortEfforts((x.supportedReasoningEfforts || []).map((e) => e.effort)),
    defEffort: x.defaultReasoningEffort || '',
    ultraBase: x.ultraBase,
    speeds: (x.serviceTiers || []).some((s) => s.id === 'priority') ? ['fast'] : [],
    ctx: x.contextWindow || null,
    // 能不能直接听语音（Codex 目录里的 inputModalities）：输入栏据此出语音键
    audio: Array.isArray(x.inputModalities) && x.inputModalities.includes('audio'),
    accounts: Array.isArray(x.accounts) ? x.accounts : [],
    isDefault: !!x.isDefault, hub: false, service: '',
  })).filter((x) => x.efforts.length);
  if (own.length) groups.push({ key: 'pool', name: 'ChatGPT', items: own });
  else if (!m) {
    // 还没拉到目录（或拉失败）：用静态能力表兜底，至少能发
    const base = codexCapabilities(caps.data);
    const items = (base?.models || []).map((x) => ({
      id: x.id, name: x.name || x.id, desc: x.description || '', efforts: sortEfforts(x.efforts || []), defEffort: '',
      speeds: (x.serviceTiers || []).includes('priority') ? ['fast'] : [], ctx: null, accounts: [], isDefault: x.id === base?.defaults?.model, hub: false, service: '',
    }));
    if (items.length) groups.push({ key: 'pool', name: 'ChatGPT', items });
  }
  for (const s of Array.isArray(m?.hub) ? m.hub : []) {
    const items = (s.models || []).map((x) => ({
      id: x.id, name: x.label || x.model, desc: '',
      efforts: sortEfforts(Array.isArray(x.efforts) && x.efforts.length ? x.efforts.map((e) => (typeof e === 'string' ? e : e?.id || e?.value)) : ['medium']),
      defEffort: x.effortDefault || '', speeds: hubSpeeds(x.speeds), ctx: x.contextWindow || null, ctxGuess: !!x.contextGuess,
      audio: Array.isArray(x.inputModalities) && x.inputModalities.includes('audio'),
      accounts: [], isDefault: !!x.isDefault, hub: true, service: s.service, shared: !!s.shared,
      // 本机模型（插件标了 local）：此刻加载没有，菜单行小字写「已加载 / 用时加载」
      ...(x.local ? { local: true, loaded: !!x.loaded } : {}),
    }));
    // 每组默认模型排第一
    items.sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
    if (items.length) groups.push({ key: 'hub:' + s.service, name: tr(s.name) || s.service, logo: s.logo || '', hub: true, shared: !!s.shared, items });
  }
  return groups;
}

const hubSpeeds = (list) => (Array.isArray(list) ? ['fast', 'ultrafast'].filter((t) => list.includes(t)) : []);

export function findModel(id) {
  for (const g of modelGroups()) for (const x of g.items) if (x.id === id) return { ...x, group: g };
  return null;
}

/** 强度夹到模型支持的档：不支持就用模型自己的默认，再不行取最接近的那档。 */
export function clampEffort(model, effort) {
  const list = model?.efforts || [];
  if (!list.length) return effort || 'medium';
  if (list.includes(effort)) return effort;
  if (model.defEffort && list.includes(model.defEffort)) return model.defEffort;
  const want = EFFORT_ORDER.indexOf(effort || 'medium');
  return [...list].sort((a, b) => Math.abs(EFFORT_ORDER.indexOf(a) - want) - Math.abs(EFFORT_ORDER.indexOf(b) - want))[0];
}

/** 这个型号上实际生效的速度档（显示与发送都用它；codex.speed 是想要的档，换型号不清）。 */
export function speedOf(m = findModel(codex.model)) {
  return effectiveTier(codex.speed, m?.speeds);
}

// 同一份投影供滑杆、输入栏和发送使用。只切换布局不写回历史，也不抢占下一轮的手动选择。
export function powerOf(m = findModel(codex.model)) {
  const all = m?.efforts || [];
  const split = codexPrefs.splitUltra && all.includes('ultra') && all.some(e => e !== 'ultra' && e !== 'persistent');
  const efforts = split ? all.filter(e => e !== 'ultra') : all;
  const native = codex.effort === 'ultra';
  const effort = split && native
    ? [m.ultraBase, 'xhigh', 'max', m.defEffort, ...efforts].find(e => e !== 'persistent' && efforts.includes(e))
    : codex.effort;
  return { efforts, effort, split, checked: split && (native || codex.ultra) };
}

function saveSelection() {
  try { localStorage.setItem(SEL_KEY, JSON.stringify({ model: codex.model, effort: codex.effort, ultra: codex.ultra, speed: codex.speed })); } catch {}
}

/** 选模型 / 强度 / 速度档（选择器里点的）。会记住，下次新线程默认用它。
 *  speed 记的是想要的档：换到没有这一档的型号不清，换回来照旧（显示与发送走 speedOf）。 */
export function selectModel({ model, effort, speed, ultra } = {}) {
  const prev = powerOf();
  if (model !== undefined) codex.model = model;
  const m = findModel(codex.model);
  codex.effort = clampEffort(m, effort ?? prev.effort);
  codex.ultra = powerOf(m).split && (ultra ?? prev.checked);
  if (speed !== undefined) codex.speed = normTier(speed);
  // picked：在这条线程上亲手点过的那个型号。只拨了强度时，型号可能是目录里找不到原型号的兜底，不能据此把会话迁到另一边（run 的 crossing）
  const th = current();
  th.pendingSelection = { model: codex.model, effort: codex.effort, ultra: codex.ultra, serviceTier: codex.speed, picked: model !== undefined ? codex.model : th.pendingSelection?.picked || '' };
  saveSelection();
}

/** 目录到了 / 换了：没选过就用上次的，上次的不在目录里就用目录默认。 */
export function settleSelection() {
  // 目录有时晚于历史到达，之前找不到型号时在这里再恢复一次。
  if (restoreSelection(current())) return;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SEL_KEY) || '{}'); } catch {}
  const groups = modelGroups();
  const all = groups.flatMap((g) => g.items);
  if (!all.length) return;
  const pick = (id) => all.find((x) => x.id === id);
  let m = pick(codex.model) || pick(saved.model) || all.find((x) => x.isDefault && !x.hub) || all[0];
  if (!codex.model && m.id === saved.model) codex.ultra = saved.ultra === true;
  codex.model = m.id;
  codex.effort = clampEffort(m, codex.effort || saved.effort || m.defEffort);
  if (!m.efforts.includes('ultra')) codex.ultra = false;
  // 想要的档：这次会话里选过就留着；没选过取上次记的（老版本存的 fast: true 当 Fast）
  codex.speed = codex.speed !== 'standard' ? normTier(codex.speed) : normTier(saved.speed, saved.fast === true);
}

/** 选择器全页共用，迟到的后台线程只能更新自己的缓存。 */
export function restoreSelection(th) {
  if (!th || th.id !== codex.sessionId) return;
  const last = th.pendingSelection || th.last;
  if (!last?.model) return;
  const m = findModel(last.model);
  if (!m) return;
  codex.model = m.id;
  codex.effort = clampEffort(m, last.effort || codex.effort);
  codex.ultra = last.ultra === true && m.efforts.includes('ultra');
  // 上一轮记的是生效的档（'fast' / 'ultrafast'；老会话记的是 'priority'）。型号没有速度档时不动想要的档
  if (m.speeds?.length) codex.speed = normTier(last.serviceTier === 'priority' ? 'fast' : last.serviceTier);
  return true;
}

export async function loadModels() {
  try { codex.models = await codexApi.models(); } catch { /* 留着上一份；没有就用兜底表 */ }
  settleSelection();
}

/* ---------------- 权限档 ---------------- */

// 三档写成人话；对应发送参数 codexApproval + codexSandbox，服务端照旧夹到这个身份允许的范围
export const PERMS = {
  ask: { approval: 'untrusted', sandbox: 'read-only' },
  auto: { approval: 'on-request', sandbox: 'workspace-write' },
  full: { approval: 'never', sandbox: 'danger-full-access' },
};

/** 这个身份能选哪几档（设置里管理员给成员限定过范围）。 */
export function allowedPerms() {
  const eff = codex.settings;
  if (!eff) return ['ask', 'auto'];
  const aps = eff.approvals || [], sbs = eff.sandboxes || [];
  return Object.entries(PERMS).filter(([, v]) => (!aps.length || aps.includes(v.approval)) && (!sbs.length || sbs.includes(v.sandbox))).map(([k]) => k);
}

/** 没手动选过时，从设置里的默认档推出来。 */
export function defaultPerm() {
  const eff = codex.settings;
  if (!eff) return 'auto';
  if (eff.sandbox === 'danger-full-access' && eff.approvalPolicy === 'never') return 'full';
  if (eff.sandbox === 'read-only' || eff.approvalPolicy === 'untrusted') return 'ask';
  return 'auto';
}

export const permOf = () => codex.perm || defaultPerm();

export async function loadSettings() {
  try { codex.settings = (await codexApi.settings())?.effective || null; } catch {}
}

/* ---------------- 号池与额度 ---------------- */

export async function loadPool() {
  try { codex.pool = await codexApi.pool(); } catch { codex.pool = null; }
}

export function activeAccount() {
  const list = visibleCodexAccounts(codex.pool?.accounts, codex.pool?.activeId);
  const id = codex.pool?.activeId || '';
  return list.find((a) => a.id === id) || list[0] || null;
}

let usageBusy = false;
/** 拉某个号的额度（不给 = 正在看的线程所属的号，再不然是当前号）。 */
export async function loadUsage(account) {
  if (usageBusy) return;
  usageBusy = true;
  const id = account ?? (codex.threads[codex.sessionId]?.accountId || codex.pool?.activeId || '');
  try {
    codex.usage = await codexApi.usage(id);
    codex.usageAccount = codex.usage?.accountId || id;
  } catch {
    codex.usage = { available: false, buckets: [], stale: true };
  } finally { usageBusy = false; }
}

export async function switchAccount(id) {
  await codexApi.poolActive(id);
  await loadPool();
  await loadUsage(id);
}

export const isAdmin = () => me.kind === 'admin';
