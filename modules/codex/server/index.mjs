// Codex 功能扩展入口：Codex 分页（每号一个常驻 codex app-server）。只做导出与编排。
// 钩子约定见核心 src/modules/registry.mjs 顶部。

import { codexInstalled } from './codex.mjs';
import { codexChatEntry } from './agents/codex/chat-entry.mjs';
import { registerCodexHistoryRoutes } from './routes/codex.mjs';
import { registerCodexBrowserRoutes } from './routes/codex-browser.mjs';
import { registerCodexPoolRoutes } from './routes/pool.mjs';
import { registerCodexThreadRoutes } from './routes/threads.mjs';
import { registerCodexSubagentRoutes } from './routes/subagents.mjs';
import { registerCodexSettingsRoutes } from './routes/settings.mjs';
import { registerCodexModelRoutes } from './routes/models.mjs';
import { registerCodexAssetRoutes } from './routes/assets.mjs';
import { registerCodexPromptRoutes } from './prompt/routes.mjs';
import { registerCodexHubRoutes } from './hub/router.mjs';
import { anySignedIn, startPool, registerVirtualAccount } from './pool/index.mjs';
import { activeAccountId } from './pool/accounts.mjs';
import { homeOfId } from './pool/index.mjs';
import { HUB_ID, hubThreadRoute, hubAvailable } from './hub/provider.mjs';
import { registerDownloadedCli, warmIfEnabled } from './runtime/startup.mjs';
import { watchEgress } from './runtime/updater.mjs';
import { wireAccountLifecycle } from './lifecycle.mjs';
import './member/door.mjs';       // 进沙箱的成员用服主的号：门上代签
import './member/accounts.mjs';   // 成员自己的账号：设置页的接口、停用与移除
import { codexLive } from './live.mjs';
import { codexCollabDriver } from './collab.mjs';
import './collab-memory.mjs';   // 共用记忆：开工建目录、轮末写入回执（登记在轮边界钩子上）
import { codexAgentOps } from './agent-ops.mjs';
import { codexUsageSource } from './usage.mjs';
import { codexHarness } from './runtime/harness.mjs';
import { setCodexHubProbe } from '@bridge/core/runtime/model-hub/overview.mjs';

// 要找到 Codex CLI（CODEX_BIN / 本机已装的 Codex / 下载器装的）。
export function runnable() { return codexInstalled(); }

// 设置里「已登录 / 未登录」：号池里有一个没停用、登录完成的号就算（本机号看 CODEX_HOME 或 ~/.codex，其余号看各自 home 的 auth.json）
export function codexAuthed() {
  if (process.env.OPENAI_API_KEY) return true;
  return anySignedIn();
}

// 记忆板的「常驻上下文」：Codex 用户级 AGENTS.md 在哪个 CODEX_HOME（号池当前激活的那个号；核心经 getModule('codex') 取）
export function handbookHome() {
  try { return homeOfId(activeAccountId()) || null; } catch { return null; }
}

export function register(router, { authOk, identify }) {
  registerCodexBrowserRoutes(router);                          // loopback-only Codex MCP → shared workspace browser（老会话）
  registerCodexHistoryRoutes(router, { authOk, identify });    // /api/codex/sessions、session、session/delete、artifact、active、attach、stop、usage
  registerCodexPoolRoutes(router, { identify });               // /api/codex/pool*
  registerCodexThreadRoutes(router, { identify });             // /api/codex/thread/*
  registerCodexSubagentRoutes(router, { identify });           // /api/codex/subagents*
  registerCodexSettingsRoutes(router, { identify });           // /api/codex/settings
  registerCodexModelRoutes(router, { identify });              // /api/codex/models
  registerCodexAssetRoutes(router, { identify });              // /api/codex/assets/*：本机桌面版的官方素材
  registerCodexPromptRoutes(router, { identify });             // /api/codex/prompt-presets*：系统提示词预设
  registerCodexHubRoutes(router);                              // 本机 + 令牌：hub 进程的提供方地址
  registerVirtualAccount(HUB_ID, hubThreadRoute);              // 模型中心的会话：会话操作与删除路由到 hub 进程
  setCodexHubProbe(hubAvailable);                              // 模型中心界面据此给出「Codex」去向
}

import { startDesktopSync } from './desktop/sync.mjs';

export function startup() {
  watchEgress();
  startDesktopSync();
  startPool().catch((e) => console.warn('[codex] 号池启动失败：', e?.message || e));
  wireAccountLifecycle();
  registerDownloadedCli().then(() => warmIfEnabled());
}

// 这个身份在跑的 Codex 轮与在等人的卡（GET /api/active 与总线 hello 的 ext）
export function live(ctx) { return codexLive(ctx); }

// 跨 agent 协作的驱动（读侧）：在跑表与工作空间表据此并进 Codex，见核心 src/collab/drivers.mjs。
// ops = bridge 的 agent 操作（sessions.* / chat.* 带 agent:'codex'）落到这里（第 3 期起从顶层 agentOps 收进来，见 src/modules/registry.mjs）
export const collab = { codex: { ...codexCollabDriver, ops: codexAgentOps } };
// 设置 › Codex › 子智能体调用策略的四档预览（核心 src/routes/dispatch.mjs）
export { dispatchPreview } from './dispatch.mjs';
// 设置 › 用量（核心 src/runtime/usage-stats/）：各号 CODEX_HOME 里的 rollout
export const usage = { codex: codexUsageSource };
// 设置 › Codex › 运行组件（核心 src/runtime/harness-version/）：在用的 Codex 程序版本、官方最新版、手动更新
export const harness = { codex: codexHarness };

// POST /api/chat agent:'codex'
export const chat = { codex: codexChatEntry };
// 会话消息通知自己发（一轮收尾 agents/codex/notices.mjs、审批 / 提问的卡带 agent:'codex'）：hello 的 noticeAgents 里有它
export const notices = true;
