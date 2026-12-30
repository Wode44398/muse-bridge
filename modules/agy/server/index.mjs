// Antigravity 功能扩展入口：只做钩子编排与具名能力导出，具体实现在 acp/、agents/、routes/ 等子模块。

import { agentEnabled } from '@bridge/core/runtime/agent-status.mjs';
import { getLiveGens, listGens } from '@bridge/core/runtime/gen.mjs';
import { setAgyHubProbe } from '@bridge/core/runtime/model-hub/overview.mjs';
import {
  agyAgentsDir, agyInstalled, warmupAgy, restartAgy, shutdownAgy, getAgyDaemonStatus, getAcpClient, allAcpClients,
} from './acp/index.mjs';
import { startByokWatch } from './byok/index.mjs';
import { onSubagentModels } from './subagent-models.mjs';
import { handleAgyChat } from './agents/agy.mjs';
import { registerAgyRoutes } from './routes/agy.mjs';
import { agyLive } from './presence.mjs';
import { agyCollabDriver } from './collab.mjs';
import './collab-memory.mjs';   // 共用记忆（协作第 5 期）：轮末写入回执的钩子在导入时登记；挂载说明经 mcp/config.mjs 接
import { rejectDeletedChat } from './session-purge.mjs';
import { agyAgentOps } from './agent-ops.mjs';
import { agyUsageSource } from './usage.mjs';
import { agyHarness } from './harness.mjs';
import { checkHostLogin, ensureAgyUpstream, hasNonLocalAccounts, hostSignedIn } from './pool/index.mjs';
import { accountEvents } from '@bridge/core/runtime/account-lifecycle.mjs';
import { boxApplies, boxed } from '@bridge/core/runtime/member-box.mjs';
import { FEATURES } from '@bridge/core/config/index.mjs';
import { listUsers } from '@bridge/core/users.mjs';
import { contextFor, userIdentity } from '@bridge/core/runtime/identity.mjs';
import { parseOwnerKey } from '@bridge/core/runtime/principal.mjs';
import { endTenantByKey, tenantStats, allTenantClients } from './tenants.mjs';
import { endMember } from './member/accounts.mjs';
import { sweepLogins } from './member/creds.mjs';
import { keepOf } from './member/launch.mjs';
import { settleData } from './member/records.mjs';
import { agyGenKey } from './presence.mjs';
import { sweepAgentDirs } from './prompt/agent-file.mjs';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { stopAllMonitorsForKey, stopAllSubagentMonitors, countBackgroundBusySessions, hasPlannedTasks } from './subagent-monitor.mjs';
import { agyPluginTurn } from './plugin-turn.mjs';

export { warmupAgy, restartAgy, shutdownAgy, getAgyDaemonStatus };

// 空闲重启要等的「gen 表外的在跑」：这一轮已经说完、后台还在干活的会话（转入后台的命令、子代理 / 团队、没到点的 Timer）。
// 重启会把 agy 进程连同它们一起杀掉（11-23 实遇：v8.76/v8.77 的空闲重启在 01:40 把正在后台跑的 OptiX 测试腰斩了）。
// 在跑的轮本身已在 gen 表里，这里不重复算。
export function busyRuns() {
  return countBackgroundBusySessions();
}

/** 约好了但还没到点的（Cron、Timer）：托管实例据此不休眠。 */
export const pendingWork = () => ({ busy: false, planned: hasPlannedTasks() });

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
  const member = id || parseOwnerKey(key)?.id || '';
  if (boxed(member)) endMember(member);
  return { aborted, ...endTenantByKey(key, { userId: id, purge }) };
}
// 赶在核心收掉他的内存盘目录之前：官方程序刚续过期的登录只在那里
accountEvents.prependListener('ended', (e) => { try { keepOf(parseOwnerKey(e?.key)?.id); } catch {} });
accountEvents.on('ended', (e) => { try { endAgyForAccount(e, { purge: e?.reason === 'deleted' && e?.data !== 'archive' }); } catch (err) { console.error('[agy] 收尾账号失败：', err?.message || err); } });
// 降成普通档：开着沙箱的服务器上普通档也可以有 Antigravity，还给他用的就不收
for (const ev of ['downgraded', 'narrowed']) accountEvents.on(ev, (e) => { const who = userIdentity(parseOwnerKey(e?.key)?.id); if (who && contextFor(who).allowAgy) return; try { endAgyForAccount(e); } catch (err) { console.error('[agy] 收尾账号失败：', err?.message || err); } });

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
  return hostSignedIn();
}

export function register(router, { authOk, identify }) {
  registerAgyRoutes(router, { authOk, identify });
  // 模型中心据此给文本模型多一个「Antigravity」去向（byok/：勾给 agy 的模型塞进它的模型目录，请求在 bridge 里翻译后发出）
  setAgyHubProbe(() => agentEnabled('agy') && agyInstalled());
}

export function startup() {
  sweepAgentDirs(agyAgentsDir(), { root: DATA_ROOT });
  // 外接模型变了让 agy 进程空闲时重拉模型目录（它只在启动时拉一次）
  const clientsOf = (scope) => (scope === 'member' ? allTenantClients().filter((c) => !c.launch) : allAcpClients());
  startByokWatch({ clientsOf });
  onSubagentModels((scope) => { for (const c of clientsOf(scope)) c?.notePromptChanged(); });
  if (FEATURES.multiUser) {
    sweepLogins();
    // 服主关了沙箱（重启才生效）：成员在沙箱里聊的搬回服务端的目录，没进沙箱的进程才看得到
    if (!boxApplies()) for (const { id } of listUsers()) settleData({ kind: 'user', user: id });
  }
  if (process.env.AGY_NO_WARMUP === '1') return;
  if (agentEnabled('agy')) {
    // Windows 的登录在凭据管理器里，早点看一眼：登没登录写在各端的分页名单上
    checkHostLogin({ force: true, look: true }).catch(() => {});
    ensureAgyUpstream().catch(() => {});
    warmupAgy().catch((err) => {
      const m = String(err?.message || err);
      if (/ENOENT/.test(m)) console.log('[agy] 未找到 Antigravity CLI，分页不可用');
      else console.warn('[agy] ACP 预热失败，将在首条对话时重试：', m);
    });
  }
}

export const chat = {
  // 进沙箱的成员花的都是他自己的账号，不占服主给的额度
  agy: Object.assign(rejectDeletedChat(handleAgyChat), { selfPaid: (ctx) => !!boxed(ctx) }),
};

// 这个身份眼下在跑的 agy 轮与在等人的卡（GET /api/active 与总线 hello 的 ext）
export function live(ctx) {
  if (!ctx?.allowAgy) return null;
  return agyLive(ctx);
}

// agy 的「在等你 / 完成 / 出错」由服务端发会话消息通知（presence.mjs），前端不用再自己凑
export const notices = true;

// 跨 agent 协作的驱动：读侧（在跑表与工作空间表据此并进 agy）+ 写侧（开会话、送消息、停；轮边界钩子在 collab.mjs 导入时登记），见核心 src/collab/drivers.mjs。
// ops = bridge 的 agent 操作（sessions.* / chat.* 带 agent:'agy'）落到这里（第 3 期起从顶层 agentOps 收进来，见 src/modules/registry.mjs）
export const collab = { agy: { ...agyCollabDriver, ops: agyAgentOps } };
// 设置 › Antigravity › 子代理调用策略：四档预览，与策略改动后的通知（核心 src/routes/dispatch.mjs）
export { dispatchPreview, dispatchChanged } from './dispatch.mjs';
// 设置 › 用量（核心 src/runtime/usage-stats/）：这个身份的 agy 数据目录与会话侧车里记的模型
export const usage = { agy: agyUsageSource };
// 设置 › Antigravity › 运行组件（核心 src/runtime/harness-version/）：agy 版本、官方最新版、agy update
export const harness = { agy: agyHarness };
// 插件的 ctx.chat.run({ agent:'agy' }) 与归档（核心 src/plugins/chat-engine.mjs）
export const pluginTurn = { agy: agyPluginTurn };
