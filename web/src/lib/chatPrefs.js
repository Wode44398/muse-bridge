// Claude 分页会话级选择器记忆（model / effort / speed）的本地镜像。
//
// 双源：服务端 sidecar（src/runtime/chat-prefs.mjs，随 /api/session 和 /api/sessions
// 下发，跨设备一致）+ 这里的 localStorage 镜像（杀后台冷启动/离线也能立刻恢复，
// 不用等隧道往返）。合并规则见 absorbServerPrefs：服务端为准，只有本机挑了、服务端还没确认的
// 选择（pend）在比服务端那份新时先留着。
//
// 纯存储模块——不 import 任何 state（state.svelte.js 反过来要 import 它取启动默认，
// 别造环）。快照页（IS_CSNAP）由调用方负责不写不读。
import { normTier } from './speedTier.js';

const KEY = 'bridge-claude-prefs';
const CAP = 300;

let store = null;
function load() {
  if (store) return store;
  try { store = JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch { store = {}; }
  if (!store.sessions || typeof store.sessions !== 'object') store.sessions = {};
  return store;
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(store)); } catch {}
}
// Ultracode 与档位独立（10-30）：旧写法 effort:'ultracode'（它曾是拉条末档）拆成 xhigh + ultracode。
// 速度档（12-12）：fast 布尔升级成 speed（'standard' | 'fast' | 'ultrafast'），老记录的 fast: true 读成 'fast'。
const norm = (p) => {
  if (!p) return null;
  const legacy = p.effort === 'ultracode';
  return { model: p.model || null, effort: legacy ? 'xhigh' : (p.effort || null), ultracode: legacy || p.ultracode === true, speed: normTier(p.speed, p.fast === true), at: p.at || 0 };
};
// 新对话的默认不带 Ultracode：它只对当前会话生效（官方 help 原话）
const normLast = (p) => (p ? { ...norm(p), ultracode: false } : null);

// 该会话上次用的选择（无记录 = null → 选择器回「默认」态）。
export function prefsFor(id) {
  return id ? norm(load().sessions[id]) : null;
}

// 最近一次的选择——新对话的默认。
export function lastPrefs() {
  return normLast(load().last);
}

// 本地记一笔（选择器变更 / 发送时）。id 为空 = 只更新 last（新会话 id 还没回来）。
// 会话条目带 pend：这是本机挑的、服务端还没确认的选择（没发出去，或刚发出去服务端还没记上）。
export function notePrefs(id, p) {
  const s = load();
  const entry = { model: p?.model || null, effort: p?.effort || null, ultracode: !!p?.ultracode, speed: normTier(p?.speed, p?.fast === true), at: Date.now() };
  if (id) s.sessions[id] = { ...entry, pend: true };
  s.last = { ...entry, ultracode: false };
  const ids = Object.keys(s.sessions);
  if (ids.length > CAP) {
    ids.sort((a, b) => (s.sessions[a]?.at || 0) - (s.sessions[b]?.at || 0));
    for (const drop of ids.slice(0, ids.length - CAP)) delete s.sessions[drop];
  }
  save();
}

// 两份选择是不是同一个（只比选择本身，不比时刻）
export function samePrefs(a, b) {
  const x = norm(a), y = norm(b);
  return !!x && !!y && x.model === y.model && x.effort === y.effort && x.ultracode === y.ultracode && x.speed === y.speed;
}

// 服务端下发的该会话偏好并入本地。服务端为准：它记的就是这个会话下一轮真正会用的（每次发送都记，跨设备一致）。
// 只有本机挑的、服务端还没确认的选择（pend）在比服务端那份新时先留着——人刚改完还没发，或刚发出去服务端还没记上；
// 服务端回来的和它一样 = 确认了，pend 清掉。以前一律「谁的 at 新听谁的」：本机任何一次误写（12-13：挂直播途中点了
// 新对话，重放把新对话默认的 Opus 记到了正跑着 Fable 的会话上）都比服务端新，从此永远顶住服务端，芯片一直错。
// 没有 pend 的老条目照服务端的来，这类坏条目下次并入时自己就好了。
// 返回 true = 本地这条的选择真的变了。
export function absorbServerPrefs(id, p) {
  if (!id || !p) return false;
  const s = load();
  const cur = s.sessions[id];
  const next = norm(p);
  if (cur && cur.pend && !samePrefs(cur, next) && (p.at || 0) < (cur.at || 0)) return false;
  const changed = !cur || !samePrefs(cur, next);
  if (changed || cur.pend || (cur.at || 0) !== next.at) { s.sessions[id] = next; save(); }
  return changed;
}

// 服务端下发的 last 并入（别的设备上最近的选择也能当本机新对话默认）。
export function absorbLastPrefs(p) {
  if (!p) return;
  const s = load();
  if (!s.last || (p.at || 0) > (s.last.at || 0)) { s.last = normLast(p); save(); }
}
