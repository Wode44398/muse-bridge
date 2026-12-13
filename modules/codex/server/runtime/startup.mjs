// 扩展启动时的事：登记下载器装的 Codex、找不到就后台下载、预热当前号的 app-server（之后切号、登录完成也跟着预热）。

import { codexInstalled, setExtraCandidate } from './binary.mjs';
import { startCodexAutoUpdate } from './updater.mjs';
import { warmActive, watchActive } from '../pool/warm.mjs';
import { agentEnabled, agentSwitches, refreshAgentStatus } from '@bridge/core/runtime/agent-status.mjs';

// 常驻 app-server 预热：首条消息不用等 CLI 启动、配置加载、技能发现与 MCP 拉起，选择器和额度卡也有得读。
// 预热的是当前号（设置里「使用中」的那个），不再固定是本机账号——见 pool/warm.mjs。
// 只在 Codex 这个 agent 开着（找得到程序、设置里没关）时预热——关着就别白起一个常驻进程。
export function warmIfEnabled() {
  watchActive({ isEnabled: () => agentEnabled('codex') });
  if (agentEnabled('codex')) {
    warmActive().catch(() => {});
  } else {
    console.log('[codex] ChatGPT / Codex 未启用（没装 Codex CLI，或设置里关掉了），不预热');
  }
}

// 核心的 Codex CLI 下载器（runtime/codex-cli.mjs）装好的版本也是候选程序之一。下载器不一定存在（旧核心、精简包），
// 导入失败就当没有。登记前 agent 状态可能已按「没装 Codex」探测并缓存过，登记后让它重探，否则只装了下载版的机器
// 会被当成不可用、也不预热。下载版是独立的 codex-app-server，带自己的启动参数（installedCodexAppServer 的 args）。
export async function registerDownloadedCli() {
  try {
    const cli = await import('@bridge/core/runtime/codex-cli.mjs');
    const pickInstalled = typeof cli.installedCodexAppServer === 'function'
      ? () => cli.installedCodexAppServer()
      : (typeof cli.installedCodexCli === 'function' ? () => cli.installedCodexCli() : null);
    if (!pickInstalled) return;
    setExtraCandidate(pickInstalled);
    refreshAgentStatus();
    // 本机哪儿都找不到 Codex（Linux VPS、没装桌面版的 Windows）：后台下官方包，装好再重探、预热。
    // 设置里关了 Codex 就不下（BRIDGE_CODEX_CLI_DOWNLOAD=0 / codexCliDownload:false 由下载器自己认）
    // 先试官方最新版，查不到最新版（断网、关了跟新版）再下钉死的那版
    if (!codexInstalled() && agentSwitches().codex !== false && typeof cli.ensureCodexCli === 'function') {
      const latest = typeof cli.updateCodexCli === 'function' ? cli.updateCodexCli().catch(() => null) : Promise.resolve(null);
      latest.then((r) => r?.file || cli.ensureCodexCli())
        .then((p) => { if (p) { refreshAgentStatus(); warmIfEnabled(); } })
        .catch((e) => console.warn('[codex] 下载 Codex 运行组件失败：', e?.message || e));
    }
    // 之后定期看官方有没有新版：新模型按客户端版本下发，程序旧了新模型不出现（runtime/updater.mjs）
    startCodexAutoUpdate(cli, { enabled: () => agentEnabled('codex') });
  } catch {}
}
