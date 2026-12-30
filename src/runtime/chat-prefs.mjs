// Claude 分页会话级模型偏好（sidecar）。
//
// 背景：模型/effort/fast 的选择器一直是纯内存态——杀后台重进全部重置（维护者 08-11
// 点名）。transcript（SDK 的 jsonl）只记 assistant 消息用的 model，不记 effort/fast，
// 也轮不到我们去改写；所以「这个对话上次用什么跑的」单独落一个小 JSON。
//
// 语义：每次 /api/chat 发送时按会话记录（见 agents/claude.mjs 的 recordPrefs 注入点，
// 新会话等 init 拿到 id 再记）；/api/session 把该会话的偏好回给前端恢复选择器；
// /api/sessions 附带 last（最近一次的选择）给「新对话」当默认。按身份数据目录
// （ctx.dataDir）隔离，多用户互不可见；条目上限防无限膨胀。
import path from 'node:path';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { busPublish } from './bus.mjs';
import { normSpeed } from './speed-tier.mjs';

const CAP = 400;           // 只留最近 N 个会话的偏好
const HELD_CAP = 3000;     // 带形态、选了提示词预设的另算：丢了，续聊就会换成普通会话的参数和提示词，所以留得久得多
const cache = new Map();   // file -> data（bridge 单进程，读写都走这份内存，磁盘只是持久化）

const fileFor = (ctx) => path.join(ctx.dataDir, 'claude-chat-prefs.json');

function load(file) {
  if (cache.has(file)) return cache.get(file);
  let data = null;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  if (!data || typeof data !== 'object') data = {};
  // 会话表按会话 id 做键：用无原型对象，键名是 __proto__ / constructor 也只是普通键（10-21 审查）
  data.sessions = Object.assign(Object.create(null), data.sessions && typeof data.sessions === 'object' ? data.sessions : {});
  cache.set(file, data);
  return data;
}

function persist(file, data) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data));
  } catch {}
}

// 速度档（12-12）：想要的档。speed 只在请求显式带了、又不是 Standard 时记（老请求只带 fast: true 的，条目形状和以前一样，读的人按 fast 推出 'fast'）
const speedOf = (p) => normSpeed(p && p.speed, !!(p && p.fast));
const speedField = (p) => (p && typeof p.speed === 'string' && speedOf(p) !== 'standard' ? { speed: speedOf(p) } : {});
// 只存显式选择：model/effort 为 null = 用服务端默认（前端选择器的「默认」态）。
// ultracode 与档位独立（10-30）；旧写法 effort:'ultracode' 记成 xhigh + ultracode。
const norm = (p) => {
  const legacy = !!p && p.effort === 'ultracode';
  return {
    model: p && typeof p.model === 'string' && p.model ? p.model : null,
    effort: legacy ? 'xhigh' : p && typeof p.effort === 'string' && p.effort ? p.effort : null,
    fast: speedOf(p) !== 'standard',
    ...speedField(p),
    ...(legacy || (p && p.ultracode === true) ? { ultracode: true } : {}),
  };
};
// last（新对话的默认）不带 Ultracode：它只对当前会话生效，新会话从关着起步（官方 help 原话）。
const lastOf = (p) => { const { ultracode: _drop, ...rest } = norm(p); return rest; };
// 会话级输出风格覆盖（2026-10-20，官方会话菜单「Output style」同款）：只挂在会话条目上，不进 last——
// 新会话从设置里的默认风格起步（官方语义），不沿用上一个会话单独选的。null = 跟随默认。
const styleOf = (p) => (p && typeof p.outputStyle === 'string' && p.outputStyle ? p.outputStyle : null);

// 会话形态：项目对话，或插件运行模式（格式同 runtime/claude-modes.mjs 的 MODE_SHAPE；这里不 import 它，免得循环依赖）
const shapeOf = (v) => (v === 'project' || (typeof v === 'string' && /^mode:[a-z][a-z0-9-]{0,47}\/[a-z][a-z0-9-]{0,31}$/.test(v)) ? v : null);

// 系统提示词预设（runtime/claude-prompt/turn.mjs）：{ id, tools, skills }，没有 = 默认。规范化在那边，这里只认形状（不 import，免得循环依赖）
const presetOf = (v) => (v && typeof v === 'object' && typeof v.id === 'string' && v.id ? v : null);

/** 两类各留各的最近 N 条（互不占名额），刚写的这条一定留着。 */
function trim(sessions, keep) {
  const ids = Object.keys(sessions);
  if (ids.length <= CAP) return;
  const held = (id) => !!(shapeOf(sessions[id]?.shape) || presetOf(sessions[id]?.promptPreset));
  for (const [list, cap] of [[ids.filter((id) => !held(id)), CAP], [ids.filter(held), HELD_CAP]]) {
    if (list.length <= cap) continue;
    list.sort((a, b) => (a === keep) - (b === keep) || (sessions[a]?.at || 0) - (sessions[b]?.at || 0));
    for (const id of list.slice(0, list.length - cap)) delete sessions[id];
  }
}

export function recordChatPrefs(ctx, sessionId, prefs) {
  if (!ctx?.dataDir || !sessionId) return;
  const file = fileFor(ctx);
  const data = load(file);
  // 会话条目上挂两样会话级覆盖，每轮记选择器时都要保住：
  //  · outputStyle（会话菜单选的输出风格）：请求没带（老客户端 / 没改过）就保留原有的；
  //  · permissionMode（runtime/permissions.mjs 经 setChatPrefsPermissionMode 写）：原样带上。
  // 两者都不进 last——新对话的默认风格 / 模式另有来源（设置默认、按文件夹记忆）。
  const prev = data.sessions[sessionId];
  const style = prefs && prefs.outputStyle !== undefined ? styleOf(prefs) : styleOf(prev);
  const prevMode = prev?.permissionMode;
  //  · computer（会话连接的设备，setDeviceLink 写；新会话的第一轮可由请求带来）：同上，不进 last。
  const link = linkOf(prev?.computer) || linkOf(prefs?.computer);
  //  · shape（项目模式 'project'，runtime/project-mode.mjs；插件运行模式 'mode:<插件>/<模式>'，runtime/claude-modes.mjs）：
  //    只在新会话的第一次记录时由请求带来，之后一直保住；不进 last。
  const shape = shapeOf(prev?.shape) || shapeOf(prefs?.shape);
  //  · promptPreset（系统提示词预设）：新会话的第一次记录时带来，之后只由 setChatPrefsPreset 改；不进 last。
  const preset = prefs && prefs.promptPreset !== undefined ? presetOf(prefs.promptPreset) : presetOf(prev?.promptPreset);
  //  · phoneTools（本会话挂过的手机工具组，notePhoneTools 写）：只增不减，原样带上；不进 last。
  const tools = phoneToolsOf(prev?.phoneTools);
  const entry = { ...norm(prefs), ...(style ? { outputStyle: style } : {}), ...(prevMode ? { permissionMode: prevMode } : {}), ...(link ? { computer: link } : {}), ...(shape ? { shape } : {}), ...(preset ? { promptPreset: preset } : {}), ...(tools ? { phoneTools: tools } : {}), at: Date.now() };
  data.sessions[sessionId] = entry;
  data.last = { ...lastOf(prefs), at: entry.at };
  trim(data.sessions, sessionId);
  persist(file, data);
  // 推给这个身份的所有设备：别的设备正开着这个会话（尤其一直在跑、不会重新加载的会话）时，输入栏芯片跟着换，
  // 不再停在它自己上次记的模型上——人照着旧芯片再发一条，就真把会话换回旧模型了（12-09 手机停在 Fable）。
  if (ctx.key) { try { busPublish(ctx.key, { type: 'chat.prefs', sessionId, prefs: wirePrefs(entry) }); } catch {} }
}

// 发给前端的选择器字段（会话连接的设备、权限模式这些不在这里带）
export function wirePrefs(p) {
  if (!p) return null;
  return { model: p.model || null, effort: p.effort || null, fast: speedOf(p) !== 'standard', ...speedField(p), ...(p.ultracode ? { ultracode: true } : {}), at: p.at || 0 };
}

export function chatPrefsFor(ctx, sessionId) {
  if (!ctx?.dataDir || !sessionId) return null;
  return load(fileFor(ctx)).sessions[sessionId] || null;
}

export function lastChatPrefs(ctx) {
  if (!ctx?.dataDir) return null;
  return load(fileFor(ctx)).last || null;
}

// 模型安全栅门把会话模型切到回退模型（model_refusal_fallback / model_consent_fallback，scope:'session'）：
// 官方语义是「本会话此后都用回退模型，用户手动切回」。bridge 每轮都显式传 --model，CLI 的 latch 不跨
// 进程保持，所以由我们把 sidecar 里记忆的 model 改掉：重开会话时选择器直接落在回退模型上（当轮前端靠
// session{swapped} 事件切）。只改本会话的条目，不动 last——切换是会话级的，新对话的默认不受影响。
export function swapChatPrefsModel(ctx, sessionId, model, from) {
  if (!ctx?.dataDir || !sessionId || !model) return;
  const file = fileFor(ctx);
  const data = load(file);
  const cur = data.sessions[sessionId] || norm(null);
  data.sessions[sessionId] = { ...cur, model, swappedFrom: from || cur.swappedFrom || null, swappedAt: Date.now(), at: Date.now() };
  persist(file, data);
}

// 不发消息、只改一个会话的选择器（12-13，父会话的 configure_session / POST /api/claude/session-config）：
// patch 只带要改的键——model / effort（null = 回到默认）、ultracode（布尔）、speed（'standard' | 'fast' | 'ultrafast'）。
// 和 recordChatPrefs 一样刷新 at 并推 chat.prefs：开着那个会话的设备芯片当场跟上；不动 last（不是用户在输入框里选的，
// 新对话的默认不该跟着变）。会话级覆盖（输出风格、权限模式、设备、形态、手机工具组）原样保住。返回改后的条目。
export function patchChatPrefs(ctx, sessionId, patch = {}) {
  if (!ctx?.dataDir || !sessionId || !patch || typeof patch !== 'object') return null;
  const file = fileFor(ctx);
  const data = load(file);
  const cur = data.sessions[sessionId] || { ...norm(null), at: 0 };
  const next = { ...cur };
  if ('model' in patch) next.model = typeof patch.model === 'string' && patch.model ? patch.model : null;
  if ('effort' in patch) next.effort = typeof patch.effort === 'string' && patch.effort ? patch.effort : null;
  if ('ultracode' in patch) { if (patch.ultracode === true) next.ultracode = true; else delete next.ultracode; }
  if ('speed' in patch) {
    const sp = normSpeed(patch.speed, false);
    next.fast = sp !== 'standard';
    if (sp !== 'standard') next.speed = sp; else delete next.speed;
  }
  next.at = Date.now();
  data.sessions[sessionId] = next;
  persist(file, data);
  if (ctx.key) { try { busPublish(ctx.key, { type: 'chat.prefs', sessionId, prefs: wirePrefs(next) }); } catch {} }
  return next;
}

// 会话菜单里给单个会话选输出风格（null = 回到设置里的默认）。下一轮起生效：风格进了启动参数签名，
// 停放的 CLI 判「options changed」冷起。不动 at——这不是选择器记忆，别让它顶掉别的设备上刚选的模型。
export function setChatPrefsOutputStyle(ctx, sessionId, style) {
  if (!ctx?.dataDir || !sessionId) return;
  const file = fileFor(ctx);
  const data = load(file);
  const cur = data.sessions[sessionId] || { ...norm(null), at: 0 };
  const next = { ...cur };
  if (style) next.outputStyle = style; else delete next.outputStyle;
  data.sessions[sessionId] = next;
  persist(file, data);
}

// 给已有会话换系统提示词预设（null = 默认）。下一轮起生效，同上不动 at。能不能换由调用方先判（canSwitchTo）。
export function setChatPrefsPreset(ctx, sessionId, rec) {
  if (!ctx?.dataDir || !sessionId) return;
  const file = fileFor(ctx);
  const data = load(file);
  const next = { ...(data.sessions[sessionId] || { ...norm(null), at: 0 }) };
  if (presetOf(rec)) next.promptPreset = rec; else delete next.promptPreset;
  if (next.shape === 'mode:blank-mode/blank') delete next.shape;   // 旧「空白」运行模式：预设记录接替它
  data.sessions[sessionId] = next;
  persist(file, data);
}

// 有没有哪个会话的条目满足条件（只读）
export function someChatPrefs(ctx, test) {
  return !!ctx?.dataDir && Object.values(load(fileFor(ctx)).sessions).some(test);
}

// 一次性迁移：把满足条件的条目改写一遍（migrate(entry, id) 返回新条目或 null = 不动）。返回改了几条。
/** 内存里的这份写进磁盘了没有（persist 写不成不报错）。 */
export function chatPrefsSaved(ctx) {
  const file = fileFor(ctx);
  const data = load(file);
  try { return readFileSync(file, 'utf8') === JSON.stringify(data); } catch { return !Object.keys(data.sessions).length; }
}

export function rewriteChatPrefs(ctx, migrate) {
  if (!ctx?.dataDir) return 0;
  const file = fileFor(ctx);
  const data = load(file);
  let n = 0;
  for (const id of Object.keys(data.sessions)) {
    const next = migrate(data.sessions[id], id);
    if (next) { data.sessions[id] = next; n += 1; }
  }
  if (n) persist(file, data);
  return n;
}

// 会话级权限模式（runtime/permissions.mjs）：会话里切模式、CLI 自己报来的模式变化（计划批准 / 模型自行进入计划）
// 都记在该会话的条目上，下一轮 spawn 时按它显式传 permissionMode。只改这一个字段。
export function setChatPrefsPermissionMode(ctx, sessionId, mode) {
  if (!ctx?.dataDir || !sessionId || !mode) return;
  const file = fileFor(ctx);
  const data = load(file);
  // 还没有条目（Desktop / 终端开的会话、被 CAP 淘汰的）：占位条目的 at 记 0——前端按 at 合并选择器记忆，
  // 占位的 null 模型 / effort 不能盖掉本机给这个会话记的选择
  const cur = data.sessions[sessionId] || { ...norm(null), at: 0 };
  if (cur.permissionMode === mode) return;
  // at 不动：它是选择器（model/effort/fast）跨设备合并的时间戳，模式变化不该让服务端那份「更新」盖掉本机刚选的模型
  data.sessions[sessionId] = { ...cur, permissionMode: mode };
  persist(file, data);
}

// 会话连接的设备（mcp/device-tools.mjs）：设备 id，或 'none' = 明确不连接；没有条目 = 还没定（自动）。
// 输入框下方的设备芯片与 agent 的 devices(use=…) 都经这里改，工具每次调用现读——改了立刻生效，不用冷起 CLI。
function linkOf(v) {
  return typeof v === 'string' && (v === 'none' || /^d-[0-9a-f]{6,24}$/.test(v)) ? v : null;
}

export function deviceLinkFor(ctx, sessionId) {
  if (!ctx?.dataDir || !sessionId) return null;
  return linkOf(load(fileFor(ctx)).sessions[sessionId]?.computer);
}

export function setDeviceLink(ctx, sessionId, link) {
  if (!ctx?.dataDir || !sessionId) return false;
  const file = fileFor(ctx);
  const data = load(file);
  // 占位条目的 at 记 0（同 setChatPrefsPermissionMode）：不让它在跨设备合并时盖掉本机的选择器记忆
  const cur = data.sessions[sessionId] || { ...norm(null), at: 0 };
  const next = { ...cur };
  const v = linkOf(link);
  if (v) next.computer = v; else delete next.computer;
  data.sessions[sessionId] = next;
  persist(file, data);
  return true;
}

// 会话粘住的手机工具组（12-04）：手机文件（fs）/ 手机操控（ctl）在这个会话里挂上过一次，之后每轮都照挂，
// 不再按「这条消息是不是从手机 App 发的」逐条判。原因：工具集与系统提示里的手机段都进 warmSig，同一会话在
// 手机和电脑之间换着发，签名就来回变——停放的 CLI 用不上、整段提示缓存重写（日志里约 140 次冷起有一半多是它）。
// 只增不减：插件关了 / 插件沙箱 / 净室这些可用性闸门仍在 plan.mjs 里先判，粘住的只是「这一轮发自哪台设备」。
// 不是手机发的那一轮，手机文件工具调用时直接报清楚（mcp/phone-tools.mjs），不会傻等手机回话。
function phoneToolsOf(v) {
  if (!v || typeof v !== 'object') return null;
  const out = { ...(v.fs === true ? { fs: true } : {}), ...(v.ctl === true ? { ctl: true } : {}) };
  return out.fs || out.ctl ? out : null;
}

export function phoneToolsFor(ctx, sessionId) {
  if (!ctx?.dataDir || !sessionId) return {};
  return phoneToolsOf(load(fileFor(ctx)).sessions[sessionId]?.phoneTools) || {};
}

// 记下这一轮挂上的组；没有新增就不写盘（每轮都会调到）。
export function notePhoneTools(ctx, sessionId, { fs = false, ctl = false } = {}) {
  if (!ctx?.dataDir || !sessionId || (!fs && !ctl)) return;
  const file = fileFor(ctx);
  const data = load(file);
  // 占位条目的 at 记 0（同 setChatPrefsPermissionMode）：不让它在跨设备合并时盖掉本机的选择器记忆
  const cur = data.sessions[sessionId] || { ...norm(null), at: 0 };
  const had = phoneToolsOf(cur.phoneTools) || {};
  if ((!fs || had.fs) && (!ctl || had.ctl)) return;
  data.sessions[sessionId] = { ...cur, phoneTools: phoneToolsOf({ fs: fs || had.fs, ctl: ctl || had.ctl }) };
  persist(file, data);
}

// 会话删除时的卫生清理（留着也只是占条目，但能清就清）。
export function dropChatPrefs(ctx, sessionId) {
  if (!ctx?.dataDir || !sessionId) return;
  const file = fileFor(ctx);
  const data = load(file);
  if (data.sessions[sessionId]) {
    delete data.sessions[sessionId];
    persist(file, data);
  }
}
