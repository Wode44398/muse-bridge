// 全 agent 协作：四家的 id ↔ 页面键 ↔ Dock 键 ↔ 名称 ↔ 标志（纯数据，无 rune，node:test 直接测）。
//
// 四家的 id 一律用服务端的 claude / agy / codex / dimensio（总览、在跑表、信封、调用台账里都是这四个值）；
// 前端的页面键（ui.screen）与主页 Dock 的入口键是 claude / agy / chatgpt / harness——两套叫法只在这里换算，别处不写死。
// 表与 src/config/agents.mjs 的 screen 对得上（agents.test.js 核对）。

/** 并列展示四家时的顺序（新建目标的规划者选项、设置里的参与名单都照它）。 */
export const AGENT_ORDER = ['claude', 'codex', 'agy', 'dimensio'];

const TABLE = {
  claude: { screen: 'claude', name: 'Claude' },
  codex: { screen: 'chatgpt', name: 'Codex' },
  agy: { screen: 'agy', name: 'Antigravity' },
  dimensio: { screen: 'harness', name: 'dimensio' },
};

export const isAgent = (agent) => Object.prototype.hasOwnProperty.call(TABLE, String(agent || ''));

/** 信封 / 接口里的 agent 值归一：认四家，别的（含空）回 ''。 */
export const normAgent = (agent) => (isAgent(agent) ? String(agent) : '');

/** agent → 页面键（ui.screen，也是主页 Dock 的 data-entry 键）：'claude' | 'chatgpt' | 'agy' | 'harness'；不认识回 ''。 */
export const screenOf = (agent) => (isAgent(agent) ? TABLE[agent].screen : '');

/** 页面键 → agent（'antigravity' 是 dimensio 页的旧键）；不是四家的页面回 ''。 */
export function agentOfScreen(screen) {
  const s = screen === 'antigravity' ? 'harness' : String(screen || '');
  return AGENT_ORDER.find((a) => TABLE[a].screen === s) || '';
}

/** 专名，不翻译、不进词条。不认识的原样返回（服务端哪天多出一家，界面至少写得出它的 id）。 */
export const agentName = (agent) => (isAgent(agent) ? TABLE[agent].name : String(agent || ''));

let BASE = '/';
try { BASE = import.meta.env.BASE_URL || '/'; } catch { /* node 里没有 import.meta.env */ }

/**
 * 标志的图片地址。dark = 标志落在深色底上（要用浅色那一枚）。素材按「图标本身的颜色」命名：-light 是浅色图标。
 * Claude 回 ''：并列展示四家时 Claude 用 Clawd（下面那枚矢量，内联画），不走图片；星芒是模型的标志，不在这里出现。
 */
export function markSrc(agent, dark = false) {
  if (agent === 'agy') return `${BASE}assets/icons/antigravity.svg`;   // 只有一枚，深浅共用
  if (agent === 'codex') return `${BASE}assets/icons/codex-${dark ? 'light' : 'dark'}.svg`;
  if (agent === 'dimensio') return `${BASE}assets/icons/dimensio-${dark ? 'light' : 'dark'}.svg`;
  return '';
}

/** Clawd（Claude Code 的小人）：129×86 的矢量，身体一条路径、眼睛一条路径。通览的 Mark、各分页里新加的「谁开的」「来源」标志共用。 */
export const CLAWD = Object.freeze({
  viewBox: '0 0 129 86',
  body: 'M22 0h85v28h22v23h-22v14H22V51H0V28h22zM22 65h11v21H22zM43 65h11v21H43zM75 65h11v21H75zM96 65h11v21H96z',
  eyes: 'M32 11h11v11H32zM86 11h11v11H86z',
  fill: '#DD775B',
  eyeFill: '#000',
});

// —— 会话引用：'<agent>:<会话 id>'（服务端 collab/seen.mjs 的 REF_RE）；新会话还没拿到 id 时是 '<agent>:new:<startedAt>' ——
const REF_RE = /^([a-z][a-z0-9-]{1,15}):(.+)$/;
export const refOf = (agent, sessionId) => `${agent || 'claude'}:${sessionId}`;
/** 拆引用 → { agent, sessionId, fresh }；fresh = 还没拿到 id 的那种（sessionId 为 ''）。不是引用回 null。 */
export function parseRef(ref) {
  const m = REF_RE.exec(String(ref || ''));
  if (!m) return null;
  const fresh = m[2].startsWith('new:');
  return { agent: m[1], sessionId: fresh ? '' : m[2], fresh };
}
