// Codex 功能扩展入口：Codex 分页（每号一个常驻 codex app-server）。只做导出与编排。
// 钩子约定见核心 src/modules/registry.mjs 顶部。

import { codexInstalled } from './codex.mjs';
import { codexChatEntry } from './agents/codex/chat-entry.mjs';
import { registerCodexHistoryRoutes } from './routes/codex.mjs';
import { registerCodexBrowserRoutes } from './routes/codex-browser.mjs';
import { registerCodexPoolRoutes } from './routes/pool.mjs';
import { registerCodexThreadRoutes } from './routes/threads.mjs';
import { registerCodexSettingsRoutes } from './routes/settings.mjs';
import { registerCodexModelRoutes } from './routes/models.mjs';
import { registerCodexAssetRoutes } from './routes/assets.mjs';
import { registerCodexHubRoutes } from './hub/router.mjs';
import { startPool, registerVirtualAccount } from './pool/index.mjs';
import { listAccounts } from './pool/accounts.mjs';
import { loggedIn } from './pool/router.mjs';
import { HUB_ID, hubThreadRoute, hubAvailable } from './hub/provider.mjs';
import { registerDownloadedCli, warmIfEnabled } from './runtime/startup.mjs';
import { wireAccountLifecycle } from './lifecycle.mjs';
import { codexLive } from './live.mjs';
import { codexAgentOps } from './agent-ops.mjs';
import { setCodexHubProbe } from '@bridge/core/runtime/model-hub/overview.mjs';

// 要找到 Codex CLI（CODEX_BIN / 本机已装的 Codex / 下载器装的）。
export function runnable() { return codexInstalled(); }

// 设置里「已登录 / 未登录」：号池里有一个没停用、登录完成的号就算（本机号看 CODEX_HOME 或 ~/.codex，其余号看各自 home 的 auth.json）
export function codexAuthed() {
  if (process.env.OPENAI_API_KEY) return true;
  return listAccounts().some((a) => !a.disabled && loggedIn(a));
}

export function register(router, { authOk, identify }) {
  registerCodexBrowserRoutes(router);                          // loopback-only Codex MCP → shared workspace browser（老会话）
  registerCodexHistoryRoutes(router, { authOk, identify });    // /api/codex/sessions、session、session/delete、artifact、active、attach、stop、usage
  registerCodexPoolRoutes(router, { identify });               // /api/codex/pool*
  registerCodexThreadRoutes(router, { identify });             // /api/codex/thread/*
  registerCodexSettingsRoutes(router, { identify });           // /api/codex/settings
  registerCodexModelRoutes(router, { identify });              // /api/codex/models
  registerCodexAssetRoutes(router, { identify });              // /api/codex/assets/*：本机桌面版的官方素材
  registerCodexHubRoutes(router);                              // 本机 + 令牌：hub 进程的提供方地址
  registerVirtualAccount(HUB_ID, hubThreadRoute);              // 模型中心的会话：会话操作与删除路由到 hub 进程
  setCodexHubProbe(hubAvailable);                              // 模型中心界面据此给出「Codex」去向
}

export function startup() {
  startPool().catch((e) => console.warn('[codex] 号池启动失败：', e?.message || e));
  wireAccountLifecycle();
  registerDownloadedCli().then(() => warmIfEnabled());
}

// 这个身份在跑的 Codex 轮与在等人的卡（GET /api/active 与总线 hello 的 ext）
export function live(ctx) { return codexLive(ctx); }

// bridge 的 agent 操作（sessions.* / chat.* 带 agent:'codex'）落到这里，见 src/modules/registry.mjs 的 agentOps
export const agentOps = { codex: codexAgentOps };

// POST /api/chat agent:'codex'
export const chat = { codex: codexChatEntry };
// 会话消息通知自己发（一轮收尾 agents/codex/notices.mjs、审批 / 提问的卡带 agent:'codex'）：hello 的 noticeAgents 里有它
export const notices = true;
