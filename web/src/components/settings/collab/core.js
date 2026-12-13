// 设置 ›「协作」的纯函数（无 rune，node --test 直接测）：接口回包的规整、上限的叠加与范围校验、表单到请求体的转换、
// 工作空间表与协作空间登记的对表、记忆目录的状态、服务端拒绝的归类、页面键（两套设置外壳各一种）的拼与拆。
// 接口形状见 lib/collab/api.js 与《全agent协作-前端落地方案》第 11.1 节：
//   GET  /api/collab/spaces → { spaces: [{ path, key, since, askFirst, agents, memoryDir, memorySource, limits }], defaults, range }
//   POST /api/collab/space  { path, on, askFirst?, agents?, limits?, memoryDir? }
//     limits：整份替换（不是逐项合并）——null = 全用默认值；对象里只放「和默认值不同」的那几项
//     agents：null = 这个身份能用的全部；数组 = 只这几家
//     memoryDir：不给 = 不改；'' = 恢复自动判定；绝对路径 = 钉住
//   POST /api/collab/agents { hints: { <agent>: string | null } }（≤120 字，null = 恢复默认）
import { AGENT_ORDER } from '../../../lib/collab/agents.js';

/** 四个上限，界面上的先后顺序。 */
export const LIMIT_KEYS = Object.freeze(['maxLive', 'maxChildren', 'maxStreak', 'maxDepth']);
/** 擅长表一句的字数上限（服务端 collab/strengths.mjs 的 HINT_MAX）。 */
export const HINT_MAX = 120;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = Number.isInteger;

// —— 路径 ——
/** 比较用的路径：分隔符统一成 /、去掉尾部的 /、不分大小写（Windows）。 */
export const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
export const samePath = (a, b) => !!normPath(a) && normPath(a) === normPath(b);
/** 路径的最后一段（没有名字的工作空间用它起名）。 */
export function baseName(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(p || '');
}
/** 行尾放不下整条路径：留最后两级（D:\…\工作\项目）。 */
export function tailPath(p, max = 22) {
  const s = String(p || ''), sep = s.includes('\\') ? '\\' : '/';
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 && s.length > max ? '…' + sep + parts.slice(-2).join(sep) : s;
}

/**
 * 一行放不下整条路径时省略中间、保留首尾（C:\…\a-very-long-workspace-name\sub）：开头一段（盘符 / 根）+ 末尾尽量多的几段；
 * 连「开头 + 最后一段」都放不下时，最后一段自己再从中间省略。不超过 max 个字符。
 */
export function midPath(p, max = 36) {
  const s = String(p || '');
  if (s.length <= max) return s;
  const sep = s.includes('\\') ? '\\' : '/';
  const lead = /^[\\/]/.test(s) ? sep : '';
  const parts = s.split(/[\\/]/).filter(Boolean);
  if (parts.length < 2) return cutMid(s, max);
  const head = lead + parts[0] + sep + '…' + sep;
  const tail = [parts[parts.length - 1]];
  for (let i = parts.length - 2; i >= 1; i--) {
    const next = parts[i] + sep + tail.join(sep);
    if ((head + next).length > max) break;
    tail.unshift(parts[i]);
  }
  const out = head + tail.join(sep);
  if (out.length <= max) return out;
  return head + cutMid(tail[tail.length - 1], Math.max(3, max - head.length));
}
function cutMid(s, max) {
  if (s.length <= max) return s;
  const keep = Math.max(2, max - 1), a = Math.ceil(keep / 2), b = keep - a;
  return s.slice(0, a) + '…' + (b ? s.slice(-b) : '');
}

// —— 上限 ——
/** 一项上限的值在不在范围里（range = [下限, 上限]，都含）。 */
export const inRange = (n, r) => isInt(n) && Array.isArray(r) && n >= r[0] && n <= r[1];
/** 「不限」在存法里是 0（12-13，同服务端 collab/spaces.mjs 的 UNLIMITED）。 */
export const UNLIMITED = 0;
/** 一项上限的值合不合法：0（不限）或范围里的整数。 */
export const okLimit = (n, r) => Array.isArray(r) && (n === UNLIMITED || inRange(n, r));
/** 全局上限在页面键里的位置（工作空间键都是路径，不会是这个）。 */
export const GLOBAL_KEY = '*';

/**
 * 规整 GET /api/collab/spaces 的回包。defaults / range 只留四个认识的键里「默认值是整数、范围是 [整数, 整数] 且默认值落在范围里」的；
 * 缺了的那一项界面上就不画（宁可少一行，不显示一个对不上服务端的数）。没有这份回包（老服务端 404）时调用方传 null。
 */
export function cleanSpaces(r) {
  const d = isObj(r && r.defaults) ? r.defaults : {}, g = isObj(r && r.range) ? r.range : {};
  const defaults = {}, range = {};
  for (const k of LIMIT_KEYS) {
    const lo = Array.isArray(g[k]) ? g[k][0] : null, hi = Array.isArray(g[k]) ? g[k][1] : null;
    if (!isInt(lo) || !isInt(hi) || lo > hi || !okLimit(d[k], [lo, hi])) continue;
    defaults[k] = d[k]; range[k] = [lo, hi];
  }
  // 12-13：内置默认与存着的全局上限（老服务端不给 builtin：全局那一组不画）
  const b = isObj(r && r.builtin) ? r.builtin : null;
  const builtin = {};
  if (b) for (const k of Object.keys(range)) if (okLimit(b[k], range[k])) builtin[k] = b[k];
  const hasGlobal = !!b && Object.keys(builtin).length > 0;
  const gl = {};
  if (hasGlobal && isObj(r.global)) for (const k of Object.keys(builtin)) if (okLimit(r.global[k], range[k])) gl[k] = r.global[k];
  const spaces = (Array.isArray(r && r.spaces) ? r.spaces : []).filter((s) => s && typeof s.path === 'string' && s.path).map((s) => ({
    path: s.path,
    key: typeof s.key === 'string' ? s.key : '',
    since: Number(s.since) || 0,
    askFirst: s.askFirst === true,
    debug: s.debug === true,
    agents: Array.isArray(s.agents) ? s.agents.filter((a) => typeof a === 'string' && a) : null,
    memoryDir: typeof s.memoryDir === 'string' ? s.memoryDir : '',
    memorySource: typeof s.memorySource === 'string' ? s.memorySource : '',
    limits: isObj(s.limits) ? { ...s.limits } : null,
  }));
  return { spaces, defaults, range, builtin, global: Object.keys(gl).length ? gl : null, hasGlobal };
}

/** 界面上要画的上限（defaults 与 range 都有的那几项，按 LIMIT_KEYS 的顺序）。 */
export const limitKeys = (defaults, range) => LIMIT_KEYS.filter((k) => isObj(defaults) && isObj(range) && okLimit(defaults[k], range[k]));

/** 实际生效的上限：存着的、在范围里的那几项叠在默认值上（同服务端 limitsOf：{ ...defaults, ...limits }）。 */
export function effectiveLimits(stored, defaults, range) {
  const out = {};
  for (const k of limitKeys(defaults, range)) out[k] = isObj(stored) && okLimit(stored[k], range[k]) ? stored[k] : defaults[k];
  return out;
}

/** 这一项被改过（存着一个在范围里、又和默认值不同的数）。 */
export const limitChanged = (stored, k, defaults, range) =>
  isObj(stored) && isObj(range) && okLimit(stored[k], range[k]) && isObj(defaults) && stored[k] !== defaults[k];

/** 四项里有没有改过的（「恢复默认」那一行出不出现）。 */
export const anyLimitChanged = (stored, defaults, range) => limitKeys(defaults, range).some((k) => limitChanged(stored, k, defaults, range));

/** 选择页 / 下拉里的选项：第一档「不限」（0），然后下限到上限逐个；标出默认值。 */
export function limitOptions(k, defaults, range) {
  if (!isObj(range) || !Array.isArray(range[k])) return [];
  const [lo, hi] = range[k], out = [{ value: UNLIMITED, isDefault: isObj(defaults) && defaults[k] === UNLIMITED }];
  for (let n = lo; n <= hi && out.length < 200; n++) out.push({ value: n, isDefault: isObj(defaults) && n === defaults[k] });
  return out;
}

/**
 * 把一项上限改成 value 之后的整份 limits（请求体里的 limits 是整份替换）：
 *   · 只保留「在范围里、而且和默认值不同」的项——选回默认值就等于把这一项恢复默认；
 *   · value 为 null / undefined = 这一项恢复默认；
 *   · 一项都不剩回 null（= 全用默认值）。
 * 越界 / 不是整数 → { ok: false, reason: 'range' }，不发请求。
 */
export function limitsWith(stored, k, value, defaults, range) {
  const keys = limitKeys(defaults, range);
  if (!keys.includes(k)) return { ok: false, reason: 'range' };
  const next = {};
  for (const x of keys) if (x !== k && limitChanged(stored, x, defaults, range)) next[x] = stored[x];
  if (value !== null && value !== undefined) {
    if (!okLimit(value, range[k])) return { ok: false, reason: 'range' };
    if (value !== defaults[k]) next[k] = value;
  }
  return { ok: true, limits: Object.keys(next).length ? next : null };
}

// —— 参与的 agent ——
/** 这个身份能用的几家（总览的 agents[]），按四家的固定顺序；不认识的排在后面。 */
export function availableAgents(list) {
  const ids = (Array.isArray(list) ? list : []).map((a) => (a && typeof a === 'object' ? a.id : a)).filter((x) => typeof x === 'string' && x);
  return [...AGENT_ORDER.filter((a) => ids.includes(a)), ...ids.filter((a) => !AGENT_ORDER.includes(a))].filter((a, i, all) => all.indexOf(a) === i);
}
/** 这一家参不参与（agents 为 null = 全部参与）。 */
export const agentOn = (agents, id) => agents == null || (Array.isArray(agents) && agents.includes(id));

/**
 * 拨一家的开关之后的 agents：只在「能用的几家」里算；全开回 null（= 全部，以后多了一家也自动参与）。
 * 关掉最后一家 → { ok: false, reason: 'last' }（一个都不参与的协作空间没有意义，开关置灰、不发请求）。
 */
export function agentsWith(agents, available, id, on) {
  const all = Array.isArray(available) ? available : [];
  if (!all.includes(id)) return { ok: false, reason: 'unknown' };
  const cur = all.filter((a) => agentOn(agents, a));
  const next = all.filter((a) => (a === id ? !!on : cur.includes(a)));
  if (!next.length) return { ok: false, reason: 'last' };
  return { ok: true, agents: next.length === all.length ? null : next };
}
/** 这一家是剩下的唯一一家（它的开关置灰）。 */
export const lastAgent = (agents, available, id) => {
  const all = Array.isArray(available) ? available : [];
  const on = all.filter((a) => agentOn(agents, a));
  return on.length === 1 && on[0] === id;
};

// —— 请求体 ——
/** 改一个协作空间：只带这一次改的那几项（不给的服务端不动）。 */
export function spaceBody(path, patch = {}) {
  const body = { path: String(path || ''), on: true };
  for (const k of ['askFirst', 'debug', 'agents', 'limits', 'memoryDir']) if (patch[k] !== undefined) body[k] = patch[k];
  return body;
}
export const offBody = (path) => ({ path: String(path || ''), on: false });

const cleanHint = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** 擅长表一句：空 = 恢复默认（null）；超长 → { ok: false, reason: 'long' }。 */
export function hintBody(id, text) {
  const s = cleanHint(text);
  if (s.length > HINT_MAX) return { ok: false, reason: 'long' };
  return { ok: true, hints: { [id]: s || null } };
}
/** 输入框里的和存着的是不是一句（空白折叠后比）。 */
export const hintDirty = (draft, saved) => cleanHint(draft) !== cleanHint(saved);
/** 输入框里这一句按存法算的字数（空白折叠后；计数器与 HINT_MAX 比的就是它）。 */
export const hintLen = (draft) => cleanHint(draft).length;
/** 列表页「各 agent 擅长」的行：擅长表按四家的固定顺序排，不认识的排后面（服务端给的顺序不一定是这个）。 */
export function hintRows(hints) {
  const list = Array.isArray(hints) ? hints.filter((a) => a && typeof a.id === 'string' && a.id) : [];
  return availableAgents(list.map((a) => a.id)).map((id) => list.find((a) => a.id === id));
}

// —— 工作空间表 × 协作空间登记 ——
const fromOverview = (w) => {
  const c = w.collab || {}, m = isObj(c.memory) ? c.memory : null;
  return {
    path: w.path, key: w.key, since: Number(c.since) || 0, askFirst: c.askFirst === true, debug: c.debug === true,
    agents: Array.isArray(c.agents) ? c.agents.filter((a) => typeof a === 'string' && a) : null,
    memoryDir: m && typeof m.dir === 'string' ? m.dir : '', memorySource: m && typeof m.source === 'string' ? m.source : '',
    limits: null, partial: true,
  };
};
/**
 * 设置页的两组行：on（已开协作，先后照总览）与 off（其余已知的工作空间）。
 * workspaces = 总览的工作空间表；spaces = GET /api/collab/spaces 规整后的 spaces（还没拿到时传 null：开没开先看总览的 collab）。
 * 临时对话不列；登记里有、总览里还没有的（刚开、总览还没重拉）排在 on 的末尾。
 * 行 = { key, path, name, on, entry（登记里那一条；登记还没拿到时用总览的 collab 顶上、带 partial；没开为 null） }。
 */
export function spaceRows(workspaces, spaces) {
  const ws = (Array.isArray(workspaces) ? workspaces : []).filter((w) => w && w.key && w.path && !w.temp);
  const reg = Array.isArray(spaces) ? spaces : null;
  const find = (w) => (reg ? reg.find((s) => (s.key && s.key === w.key) || samePath(s.path, w.path)) || null : null);
  const on = [], off = [];
  for (const w of ws) {
    // 登记还没拿到（或老服务端没有那条接口）：先用总览里的 collab 顶上（参与名单、派发前确认、记忆目录都有；上限没有，那一组等登记）
    const entry = reg ? find(w) : w.collab ? fromOverview(w) : null;
    const row = { key: w.key, path: w.path, name: w.name || baseName(w.path), on: reg ? !!entry : !!w.collab, entry };
    (row.on ? on : off).push(row);
  }
  if (reg) {
    for (const s of reg) {
      if (ws.some((w) => (s.key && s.key === w.key) || samePath(s.path, w.path))) continue;
      on.push({ key: s.key || normPath(s.path), path: s.path, name: baseName(s.path), on: true, entry: s });
    }
  }
  return { on, off };
}
/** 这个协作空间实际参与的几家（只在能用的几家里算；agents 为 null = 全部），顺序同 available。 */
export const participants = (entry, available) =>
  (Array.isArray(available) ? available : []).filter((id) => agentOn(entry ? entry.agents : null, id));
/**
 * 列表行上的小标签：开着「派发前确认」→ ask、开着「协作调试」→ debug、四项上限里有单独设过的 → limits。
 * entry 为 null（登记还没拿到）时都不标；上限要等登记（总览里没有 limits）。
 */
export function spaceBadges(entry, defaults, range) {
  const e = entry || {};
  return { ask: e.askFirst === true, debug: e.debug === true, limits: !!entry && anyLimitChanged(e.limits, defaults, range) };
}
/** 按工作空间键（或路径）找一行。 */
export function rowOf(rows, key) {
  const all = [...(rows && rows.on || []), ...(rows && rows.off || [])];
  return all.find((r) => r.key === key) || all.find((r) => samePath(r.path, key)) || null;
}

// —— 记忆目录 ——
/** memorySource 的几种（服务端 collab/memory/dir.mjs 的 MEMORY_SOURCES）。 */
export const MEMORY_SOURCES = Object.freeze(['pinned', 'legacy', 'claude-config', 'claude-memory', 'workspace', 'conflict']);

/**
 * 记忆目录这一行的状态：
 *   state = 'ok'（定下来了）| 'pending'（还没判定完）| 'conflict'（自动判定不出来，要用户指定）| 'boundary'（真实落点出了这个身份的边界）
 *   dir、source（定下来时的来源）、pinned（用户钉住的，才有「恢复自动判定」）
 * entry = 登记里那一条；mem = GET /api/collab/memory?ws= 的回包（没拿到传 null）——boundary 只有它说得出来。
 */
export function memoryView(entry, mem = null) {
  const e = entry || {};
  const source = MEMORY_SOURCES.includes(e.memorySource) ? e.memorySource : '';
  const pinned = source === 'pinned' && !!e.memoryDir;
  let dir = e.memoryDir || '', state;
  if (mem && mem.on === false && mem.reason === 'boundary') state = 'boundary';
  else if (source === 'conflict' || (mem && mem.on === false && mem.reason === 'conflict')) state = 'conflict';
  else if (source && dir) state = 'ok';
  else if (mem && mem.on === true && mem.dir) { state = 'ok'; dir = mem.dir; }
  else state = 'pending';
  const src = state === 'ok' ? (source || (mem && MEMORY_SOURCES.includes(mem.source) ? mem.source : '')) : source;
  return { state, dir: state === 'conflict' ? '' : dir, source: src, pinned };
}

// —— 服务端拒绝的归类 ——
// 把接口抛出的错误归成一类：实现在 lib/collab/spaceErrors.js（四个分页文件夹菜单里的协作空间开关也用它），这里照旧转出。
export { errorKind } from '../../../lib/collab/spaceErrors.js';

// —— 页面键 ——
// 手机 / 网页外壳（components/Settings.svelte）一页一个 pid：
//   'collab' 列表 | 'collab:sp:<工作空间键>' 某个协作空间 | 'collab:hint:<agent>' 一家的擅长 | 'collab:lim:<上限>:<工作空间键>' 上限的选择页
// 桌面外壳（desktop/settings/SettingsDesktop.svelte）是「分区#子页」：'collab' | 'collab#sp:<键>' | 'collab#hint:<agent>'。
// 外部直达（openSettings）用手机那一种写法，两边各自换算。工作空间键里可能带冒号，所以键一律放在最后。
// 12-13 起擅长表并进列表页（一家一行，点进去单独改）：原来的整页 'collab:hints' 只当旧链接认，落在列表页。
export const PID_LIST = 'collab';
export const PID_HINTS = 'collab:hints';
export const pidSpace = (key) => 'collab:sp:' + key;
export const pidHint = (id) => 'collab:hint:' + id;
export const pidLimit = (k, key) => 'collab:lim:' + k + ':' + key;

/** pid → { page: 'list' | 'space' | 'hint' | 'limit', key, limit }（hint 页的 key 是 agent id）；不是这一节的回 null。 */
export function parsePid(pid) {
  const s = String(pid || '');
  if (s === PID_LIST || s === PID_HINTS) return { page: 'list', key: '', limit: '' };
  if (s.startsWith('collab:sp:') && s.length > 10) return { page: 'space', key: s.slice(10), limit: '' };
  if (s.startsWith('collab:hint:') && s.length > 12) return { page: 'hint', key: s.slice(12), limit: '' };
  const m = /^collab:lim:([A-Za-z]+):(.+)$/.exec(s);
  if (m && LIMIT_KEYS.includes(m[1])) return { page: 'limit', key: m[2], limit: m[1] };
  return null;
}
export const isCollabPid = (pid) => !!parsePid(pid);

/** 外部直达的分区名 → 手机外壳的页面栈（根页之后、含根页）。不是这一节的回 null。 */
export function touchStack(sec) {
  const p = parsePid(sec);
  if (!p) return null;
  if (p.page === 'list') return ['root', PID_LIST];
  if (p.page === 'hint') return ['root', PID_LIST, pidHint(p.key)];
  if (p.page === 'space') return ['root', PID_LIST, pidSpace(p.key)];
  if (p.key === GLOBAL_KEY) return ['root', PID_LIST, pidLimit(p.limit, p.key)];
  return ['root', PID_LIST, pidSpace(p.key), pidLimit(p.limit, p.key)];
}

/** 外部直达的分区名 → 桌面外壳的位置（'collab' | 'collab#sp:<键>' | 'collab#hint:<agent>'）。不是这一节的回 ''。 */
export function deskLoc(sec) {
  const p = parsePid(sec);
  if (!p) return '';
  if (p.page === 'list') return 'collab';
  if (p.page === 'hint') return 'collab#hint:' + p.key;
  if (p.key === GLOBAL_KEY) return 'collab';
  return 'collab#sp:' + p.key;
}
/** 桌面外壳的子页（clSub）→ { page, key }（原来的 'hints' 落在列表页）。 */
export function parseDeskSub(sub) {
  const s = String(sub || '');
  if (s.startsWith('sp:') && s.length > 3) return { page: 'space', key: s.slice(3) };
  if (s.startsWith('hint:') && s.length > 5) return { page: 'hint', key: s.slice(5) };
  return { page: 'list', key: '' };
}
