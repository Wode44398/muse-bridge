// 工作台「记忆」卡（记忆板，见 lib/memoryBoard/）共用的小工具：类型的叫法、共用记忆的「谁改的」与卡要不要问服务端。
// 协作空间里的共用记忆另有「谁改的」（文件尾那一组：editOf / editSay / latestChange / sharedData / offReason / memoryEventHits）。
import { t, tc } from './i18n.js';
import { isAgent, agentName } from './collab/agents.js';

const TYPES = () => ({ user: tc('memory', '用户'), feedback: tc('memory', '反馈'), project: tc('memory', '项目'), reference: tc('memory', '参考') });
export function typeLabel(type) { return TYPES()[type] || type || ''; }

// —— 共用记忆：谁改的 ——
// 服务端（src/collab/memory/index.mjs）在协作空间里给每一篇带 files[rel].edit = { by, at, session, sure, via, claimed }：
//   by   = claude / agy / codex / dimensio | 'user'（用户在 bridge 里保存的）| null（认不出：外部工具、几家分不清）
//   sure = 只有内容哈希对得上的即时回执才为真；其余（命令行改的、轮末补报的、按谁在跑推断的）一律为假
// 界面：四家画各自的标志（Claude 用 Clawd）、用户画一个人的线稿、认不出的画一个虚线圈；不确定的标志减淡、读屏说「可能是 X」。

/** 一篇的 edit（或卡头的 latest，同样带 by / at / sure）→ { who: 'agent' | 'user' | 'unknown', agent, sure, at, session, via }；没有 → null。 */
export function editOf(edit) {
  if (!edit || typeof edit !== 'object') return null;
  const by = edit.by;
  const who = isAgent(by) ? 'agent' : by === 'user' ? 'user' : 'unknown';
  return {
    who, agent: who === 'agent' ? by : '',
    sure: who !== 'unknown' && edit.sure === true,   // 认不出是谁的谈不上确定
    at: Number(edit.at) || 0, session: edit.session || '', via: edit.via || '',
  };
}

/** 读屏 / 悬停用的一句：「Claude」「可能是 Codex」「用户」「来源不明」。 */
export function editSay(info) {
  if (!info) return '';
  const name = info.who === 'agent' ? agentName(info.agent) : info.who === 'user' ? t('用户') : '';
  if (!name) return t('来源不明');
  return info.sure ? name : t('可能是 {name}', { name });
}

const baseName = (rel) => String(rel || '').split('/').pop() || '';

/**
 * 卡头「最近改动」：latest = { file, op, by, at, sure }（接口原样）+ 图里的篇 →
 * { ...editOf, file, op, label, gone }；gone = 这一篇已经不在图里（删掉了）、点不开。没有 → null。
 */
export function latestChange(latest, files) {
  const info = editOf(latest);
  if (!info || !latest.file) return null;
  const m = files ? files[latest.file] : null;
  return { ...info, file: latest.file, op: latest.op || '', label: (m && m.label) || baseName(latest.file).replace(/\.md$/i, ''), gone: latest.op === 'delete' || !m };
}

/**
 * GET /api/collab/memory 的结果 → 记忆卡的数据（和 /api/claude/memory 在协作空间里回的同一个形状，外加 latest / rev）。
 * on:false → { off: reason, … }（卡上按 offReason 说明是什么情况）。
 */
export function sharedData(m) {
  if (!m || !m.on) return { off: (m && m.reason) || 'none', dir: '', base: '', exists: false, graph: null, collab: m && m.space ? { path: m.space.path || '' } : null };
  const path = (m.space && m.space.path) || '';
  return {
    dir: m.dir || '', source: 'collab', memorySource: m.source || '', base: path, exists: !!m.exists, graph: m.graph || null,
    collab: { path }, latest: m.latest || null, rev: Number(m.rev) || 0,
  };
}

/** on:false 的原因 → 卡上那一句（中性术语）；'none' 也给一句（宿主判断在空间里、服务端说不在时用）。 */
export function offReason(reason) {
  if (reason === 'pending') return t('共用记忆目录尚未确定');
  if (reason === 'conflict') return t('共用记忆目录存在冲突');
  if (reason === 'boundary') return t('共用记忆目录超出当前账号的访问范围');
  return t('当前目录不在协作空间内');
}
/** 这几种原因说明「目录在协作空间里、只是共用记忆此刻用不了」（Claude 卡退回自己的记忆时要说一声）。 */
export const OFF_IN_SPACE = Object.freeze(['pending', 'conflict', 'boundary']);

// —— 要不要问服务端（GET /api/collab/memory）——
// 先信协作总览（lib/collab/hub.svelte.js）：ready = 拿到过总览；on = 这个身份有协作功能；inSpace = 按路径前缀判在某个协作空间里；
// anySpace = 这个身份至少有一个协作空间。总览还没到（冷启动、老服务端、接口被挡回来）就等，不问；
// 总览说不在任何空间的路径下，只有 worktree（主仓库在空间里、worktree 在别处，只有服务端认得出）才问，而且得这个身份有空间。

/**
 * 没有自己记忆库的分页（Antigravity、Codex）摆不摆记忆卡（lib/dock/collabMemory.svelte.js 用）。
 *   worktree = 这个目录是 git worktree（工作区 meta 的 worktree）；probed = 服务端对这个目录的答复（inSharedSpace；没问过 → undefined）。
 * → { show, ask }：ask = 要去问服务端。
 */
export function sharedGate({ ready = false, on = false, inSpace = false, anySpace = false, worktree = false, probed } = {}) {
  if (!ready || !on) return { show: false, ask: false };
  if (inSpace) return { show: true, ask: false };
  if (!worktree || !anySpace) return { show: false, ask: false };
  if (probed !== undefined) return { show: !!probed, ask: false };
  return { show: false, ask: true };
}

/**
 * 记忆卡（Claude / dimensio 来源）要不要旁路问一次共用记忆（拿卡头的最近改动、空间里用不了时的说明、来源切换里的「共用记忆」）。
 *   src = 'claude' | 'dimensio'（'collab' 来源自己就是拉它，不旁路问）；pick = 看的是切换列表里点的别的目录；gone = 接口不存在；
 *   dataSource = 这次回包的 source（Claude 来源在空间里回 'collab'：服务端已经认定在空间里，worktree 也认得）。
 * Claude 来源不为 worktree 多问：它在空间里时回包自己就是 collab；空间外它只发 /api/claude/memory 那一个请求。
 */
export function panelAsk({ src = 'claude', pick = false, gone = false, dataSource = '', ready = false, on = false, inSpace = false, anySpace = false, worktree = false } = {}) {
  if (pick || gone || src === 'collab') return false;
  if (src === 'claude' && dataSource === 'collab') return true;
  if (!ready || !on) return false;
  if (inSpace) return true;
  return src === 'dimensio' && worktree && anySpace;
}

/** 服务端那份答复归成「在不在协作空间里」：on:true，或目录在空间里、只是共用记忆此刻用不了。 */
export const inSharedSpace = (m) => !!(m && (m.on || OFF_IN_SPACE.includes(m.reason)));

const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const underPath = (p, base) => { const a = normPath(p), b = normPath(base); return !!a && !!b && (a === b || a.startsWith(b + '/')); };

/**
 * 门禁缓存（ws → { in, space }：服务端答复的在不在、在的话是哪个空间）遇到 collab.space（{ path, on }）时该丢掉哪几条：
 *   · 目录就在这个空间的路径下；
 *   · 答复说在、而且就是这个空间（worktree 归主仓库那种，路径对不上前缀）；
 *   · 答复说不在、而这次是开了一个空间（可能正是它的主仓库）。
 * 别的结论留着。事件不带 path → 一条都认不出，全丢（老服务端的兜底）。
 */
export function staleProbes(cache, ev) {
  const keys = Object.keys(cache || {});
  const path = ev && ev.path;
  if (!path) return keys;
  return keys.filter((ws) => {
    const e = cache[ws] || {};
    if (underPath(ws, path)) return true;
    if (e.in) return !e.space || normPath(e.space) === normPath(path);
    return !!ev.on;
  });
}
/**
 * 总线的 collab.memory（{ ws: 空间的路径键, dir, rev, changes }）是不是这张卡的：记忆目录对得上、或空间对得上。
 * card = { dir, space, rev }；rev 给了且事件的 rev 不比它新 → 不是新消息（同一次改动已经拉过）。
 */
export function memoryEventHits(ev, { dir = '', space = '', rev = 0 } = {}) {
  if (!ev || ev.type !== 'collab.memory') return false;
  const d = normPath(dir), s = normPath(space);
  const hit = (!!d && normPath(ev.dir) === d) || (!!s && normPath(ev.ws) === s);
  if (!hit) return false;
  const r = Number(ev.rev) || 0;
  return !(r && rev && r <= rev);
}
