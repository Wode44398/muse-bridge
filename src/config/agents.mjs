// agent 的统一 id 与各子系统叫法的对照表——前后端共用的【纯数据】（前端编译期直接 import，
// 同 capabilities.mjs），这里不许 import 任何 node 模块。
//
// 统一 id：claude / studio / codex / dimensio。历史上各处叫法不一：
//   页面 ui.screen      claude / studio / chatgpt / harness
//   聊天 agent 字段      claude / codex
//   扩展中心的勾选列     claude / codex / dimensio
// 新代码一律用统一 id；要落到某个子系统时查这张表，别再各写一份。
// 2026-11-04 Gemini 对话下线（维护者：「不保留gemini对话了」）：gemini 这一项删掉，媒体生成归 Media Studio（studio）；
// 名单 / 开关里残留的 gemini 读的时候就地换成 studio（migrateAgentGrant / agent-status 的 normSwitches）。
//
// multiUser：这个 agent 能不能开给注册用户（多租户隔离做没做完）。false 的只给管理员。
//   dimensio 是每人一个进程、锁在自己文件夹里的租户实例，所以可以。
//   codex 的工具调用在它自己的进程里执行、绕过 bridge 的沙箱守卫（Windows 上批准后的命令不进沙箱），相当于命令行权限；
//   会话按各人的 sidecar 归属隔离、审批卡只给本人、工作目录只能在自己的工作空间里、号池只给共享出来的号——所以只给「完全信任」档。
//   agy 也是每人各有各的进程（自己的一份会话库；没开沙箱时另有工具调用守卫，modules/agy/server/tenants.mjs），但只给「完全信任」档：
// fullTrust：没开成员沙箱时，只能开给完全信任档（有命令行权限）的注册用户。agy 会执行工作目录里 .agents 下的钩子脚本，
//   这相当于命令行权限——不能经它把命令行给了本来没有的人。开着沙箱、又接进了沙箱的，命令行关在他自己的沙箱里，
//   普通档也给用（Codex 与 agy 默认就给，见 BOX_DEFAULT_AGENTS），服主可以逐人关掉。
// tool：工具型页面（Media Studio），不能拿来聊天——凡是列「可以对话的 agent」的地方（模型菜单、新建对话、定时任务引擎、
//   扩展中心的 agent 勾选列）都要按 !a.tool 过滤，用 CHAT_AGENTS / isChatAgent。开关、按人授权、页面门控照常认它。

// 前后端各处按这张表认 agent：表里没有的 id（含名单 / 配置里残留的旧 id）处处不存在。
export const AGENTS = Object.freeze([
  { id: 'claude', label: 'Claude Code', screen: 'claude', chat: 'claude', multiUser: true },
  // Media Studio（2026-11-04）：媒体创作工作室（图像 / 视频 / 配音 / 音乐）。成员能用的服务 = 自己的 Key + 管理员共享的。
  { id: 'studio', label: 'Media Studio', screen: 'studio', chat: null, multiUser: true, tool: true },
  { id: 'codex', label: 'Codex', screen: 'chatgpt', chat: 'codex', multiUser: true, fullTrust: true },
  { id: 'agy', label: 'Antigravity', screen: 'agy', chat: 'agy', multiUser: true, fullTrust: true },
  // dimensio：2026-09-28 起每个注册用户一个 harness 进程（routes/harness.mjs 实例池 + harness 租户模式），可以按人放行。
  { id: 'dimensio', label: 'dimensio', screen: 'harness', chat: null, multiUser: true },
]);

export const AGENT_IDS = Object.freeze(AGENTS.map((a) => a.id));
// 进程（与服务端替它起的程序）已经收进成员沙箱的 agent，新启用沙箱时一并向成员开放（member-box/settings.mjs withBoxEnabled）。开着沙箱的服务器上，不在这里面的不给成员用——
// 只要有一家还在沙箱外面跑，成员就能从它那里绕出去，别的几家关得再严也没有意义。
export const BOXED_AGENTS = Object.freeze(['claude', 'studio', 'codex', 'agy', 'dimensio']);
// 开着沙箱、而且那一家在沙箱里已经放开时，成员默认就有的几家：他能登录自己的账号来用，不用服主逐人勾。
// 服主对某个人关掉过的照旧关着（users.mjs userGrants）；没开沙箱时不起作用。整台服务器放不放开，也只有这几家有开关。
export const BOX_DEFAULT_AGENTS = Object.freeze(['codex', 'agy']);
export const AGENT_BY_ID = Object.freeze(Object.fromEntries(AGENTS.map((a) => [a.id, a])));
// 能拿来对话的 agent（去掉 tool 型页面）
export const CHAT_AGENTS = Object.freeze(AGENTS.filter((a) => !a.tool));
export const isChatAgent = (id) => !!AGENT_BY_ID[id] && !AGENT_BY_ID[id].tool;

// 注册用户没被单独设置过名单时的默认（2026-09-23 维护者定：注册用户只有 Claude 与 Gemini；2026-11-04 Gemini 换成 Media Studio）。
// 现在只管两样：没存过名单的老账号，和服务账号。新建的成员看下面 newAccountAgents。
export const USER_DEFAULT_AGENTS = Object.freeze(['claude', 'studio']);

/**
 * 新建账号的名单。Linux 服务器（含 Docker）全部都给；别的系统一家都不给，由管理员逐人勾：那里没有成员沙箱，隔离只在 bridge 自己的接口上。
 * 名单里有不等于用得上：没开沙箱时 Codex 与 Antigravity 仍只有完全信任档能用（identity.mjs openToTier）。
 * 服务账号是服主自己的程序，不分系统，照旧给两家。
 */
export const newAccountAgents = (platform, service = false) => (service ? [...USER_DEFAULT_AGENTS] : platform === 'linux' ? [...AGENT_IDS] : []);

// 已下线的 agent id → 接替它的（名单、开关里残留的老 id 读的时候就地换掉，落盘时写成新 id）
export const RETIRED_AGENTS = Object.freeze({ gemini: 'studio' });
export function migrateAgentGrant(list) {
  if (!Array.isArray(list)) return list;
  return list.map((x) => { const k = String(x || '').trim().toLowerCase(); return RETIRED_AGENTS[k] || x; });
}

// 名单归一：老 id 换成接替的、只留认识的 id、去重、按表内顺序。
export function normAgentList(list) {
  const want = new Set((Array.isArray(list) ? migrateAgentGrant(list) : []).map((x) => String(x || '').trim().toLowerCase()));
  return AGENT_IDS.filter((id) => want.has(id));
}

// 某个页面（ui.screen）由哪些 agent 撑着：任一可用，这一页就该出现。
export function screenAgents(screen) {
  const s = screen === 'antigravity' ? 'harness' : screen;
  return AGENTS.filter((a) => a.screen === s).map((a) => a.id);
}

// 聊天请求里的 agent 字段 → 统一 id。
export function agentOfChat(chat) {
  const hit = AGENTS.find((a) => a.chat === chat);
  return hit ? hit.id : null;
}
