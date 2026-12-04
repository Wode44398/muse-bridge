// Antigravity 功能扩展入口：只做钩子编排与具名能力导出，具体实现在 acp/、agents/、routes/ 等子模块。

import { agentEnabled } from '@bridge/core/runtime/agent-status.mjs';
import { getLiveGens, listGens } from '@bridge/core/runtime/gen.mjs';
import { setAgyHubProbe } from '@bridge/core/runtime/model-hub/overview.mjs';
import {
  agyInstalled, agyCredentialsPresent, warmupAgy, restartAgy, shutdownAgy, getAgyDaemonStatus, getAcpClient, allAcpClients,
} from './acp/index.mjs';
import { startByokWatch } from './byok/index.mjs';
import { handleAgyChat } from './agents/agy.mjs';
import { registerAgyRoutes } from './routes/agy.mjs';
import { agyLive } from './presence.mjs';
import { rejectDeletedChat } from './session-purge.mjs';
import { agyAgentOps } from './agent-ops.mjs';
import { ensureAgyUpstream, hasNonLocalAccounts } from './pool/index.mjs';
import { accountEvents } from '@bridge/core/runtime/account-lifecycle.mjs';
import { endTenantByKey, tenantStats, allTenantClients } from './tenants.mjs';
import { agyGenKey } from './presence.mjs';
import { stopAllMonitorsForKey, stopAllSubagentMonitors, countBackgroundBusySessions } from './subagent-monitor.mjs';

export { warmupAgy, restartAgy, shutdownAgy, getAgyDaemonStatus };

// 空闲重启要等的「gen 表外的在跑」：这一轮已经说完、后台还在干活的会话（转入后台的命令、子代理 / 团队、没到点的 Timer）。
// 重启会把 agy 进程连同它们一起杀掉（11-23 实遇：v8.76/v8.77 的空闲重启在 01:40 把正在后台跑的 OptiX 测试腰斩了）。
// 在跑的轮本身已在 gen 表里，这里不重复算。
export function busyRuns() {
  return countBackgroundBusySessions();
}

export function adminStatus() {
  const st = getAgyDaemonStatus();
  return {
    enabled: agentEnabled('agy'),
    installed: Boolean(st.cliInstalled),
    running: Boolean(st.running),
    state: st.state || 'idle',
    pid: st.pid || null,
    uptimeSec: st.uptimeMs ? Math.floor(st.uptimeMs / 1000) : 0,
    activeTurns: Array.isArray(st.activeTurns) ? st.activeTurns.length : 0,
    mountedSessions: Array.isArray(st.mountedSessions) ? st.mountedSessions.length : 0,
    stoppedAfterCrashes: Boolean(st.stoppedAfterCrashes),
    // 注册成员各自的进程（每人一个，闲置自动退出）
    tenants: tenantStats(),
  };
}

// 账号停用 / 删除 / 降成普通档：他在跑的 agy 轮当场中止、他的 agy 进程收掉；删号且选的是「数据一并删除」时连 agy 数据一起清
//（选归档的留在 <数据根>/agy/tenants/ 下原处，不动）。
// 核心的账号生命周期只管 Claude 那一侧的轮（键是 u:<id>），agy 的轮记在 agy:u:<id> 下、进程在这个扩展里，得自己接。
export function endAgyForAccount({ key = '', id = '' } = {}, { purge = false } = {}) {
  if (!key) return { aborted: 0, stopped: false, purged: false };
  stopAllMonitorsForKey(key);
  let aborted = 0;
  for (const live of getLiveGens(agyGenKey(key))) {
    try { live.abort.abort(); aborted++; } catch {}
  }
  return { aborted, ...endTenantByKey(key, { userId: id, purge }) };
}
accountEvents.on('ended', (e) => { try { endAgyForAccount(e, { purge: e?.reason === 'deleted' && e?.data !== 'archive' }); } catch (err) { console.error('[agy] 收尾账号失败：', err?.message || err); } });
accountEvents.on('downgraded', (e) => { try { endAgyForAccount(e); } catch (err) { console.error('[agy] 收尾账号失败：', err?.message || err); } });

export function killDaemon() {
  stopAllSubagentMonitors();
  for (const item of listGens()) {
    if (String(item.key || '').startsWith('agy:')) {
      for (const live of getLiveGens(item.key)) {
        try { live.abort.abort(); } catch {}
      }
    }
  }
  shutdownAgy();
  return adminStatus();
}

export function runnable() {
  return agyInstalled();
}

export function agyAuthed() {
  if (hasNonLocalAccounts()) return true;
  const client = getAcpClient();
  if (client.authState === 'logged_out') return false;
  if (client.authState === 'authed' || client.lastTier) return true;
  return agyCredentialsPresent();
}

export function register(router, { authOk, identify }) {
  registerAgyRoutes(router, { authOk, identify });
  // 模型中心据此给文本模型多一个「Antigravity」去向（byok/：勾给 agy 的模型塞进它的模型目录，请求在 bridge 里翻译后发出）
  setAgyHubProbe(() => agentEnabled('agy') && agyInstalled());
}

export function startup() {
  // 外接模型变了让 agy 进程空闲时重拉模型目录（它只在启动时拉一次）
  startByokWatch({ clientsOf: (scope) => (scope === 'member' ? allTenantClients() : allAcpClients()) });
  if (process.env.AGY_NO_WARMUP === '1') return;
  if (agentEnabled('agy')) {
    ensureAgyUpstream().catch(() => {});
    warmupAgy().catch((err) => {
      const m = String(err?.message || err);
      if (/ENOENT/.test(m)) console.log('[agy] 未找到 Antigravity CLI，分页不可用');
      else console.warn('[agy] ACP 预热失败，将在首条对话时重试：', m);
    });
  }
}

export const chat = {
  agy: rejectDeletedChat(handleAgyChat),
};

// bridge 的 agent 操作（sessions.* / chat.* 带 agent:'agy'）落到这里，见 src/modules/registry.mjs 的 agentOps
export const agentOps = {
  agy: agyAgentOps,
};

// 这个身份眼下在跑的 agy 轮与在等人的卡（GET /api/active 与总线 hello 的 ext）
export function live(ctx) {
  if (!ctx?.allowAgy) return null;
  return agyLive(ctx);
}

// agy 的「在等你 / 完成 / 出错」由服务端发会话消息通知（presence.mjs），前端不用再自己凑
export const notices = true;
