// 起 / 载一个线程要带的参数：发消息与会话操作（压缩、排队、分叉…）用同一份。
// 会话操作以前不带参数地 thread/resume，之后发消息那次带参数的 resume 会被 Codex 当成重新加入、参数全丢
// （扩展中心连接器、老会话的浏览器 / 电脑工具、沙箱档都没生效）。

import { memoryForThread, memoryConfig, syncGeneration } from '../../settings/host-memory.mjs';
import * as tools from '../../tools/index.mjs';
import * as approvals from '../../approvals/index.mjs';
import { effectiveSettings, behaviorThreadParams } from '../../settings.mjs';
import { PROJECTLESS } from '../../projectless.mjs';
import { codexMemorySection } from '../../collab-memory.mjs';
import { codexSearchPolicy } from '@bridge/core/runtime/model-hub/search/index.mjs';

/**
 * tools.threadTooling 的结果，再并进设置里的 Codex 行为：config 覆盖（网页搜索、推理摘要、回复详略、联网）、
 * 审批桥要的特性开关（线程级 features 是认的，不写各号 home 的配置）、自定义指令（拼在 developerInstructions 末尾）。
 */
export async function threadSetup(ctx, { cwd, projectId, server, tooling = null, resume = false, viaHub = false, threadId = null, memoryDraft = null }) {
  const projectless = projectId === PROJECTLESS;
  const t = await tools.threadTooling(projectless ? { ...ctx, projectless } : ctx, { cwd, server, tooling, resume });
  t.memory = await memoryForThread(ctx, server, threadId, viaHub, memoryDraft);
  // 跨账号迁入时，新进程在 resume 后才有这条线程的记录。
  if (threadId && t.memory.managed) t.beforeTurn = () => syncGeneration(server, threadId, t.memory);
  const b = behaviorThreadParams();
  const cfg = t.params.config || {};
  const sp = codexSearchPolicy({ viaHub, callerKind: ctx?.kind || 'admin' });
  const disableNativeSearch = sp.active && sp.mode === 'dynamic';
  // 审批桥按设置打开的实验特性（如提问工具）每开一条线程 Codex 都会报一句「Under-development features enabled」，对用户只是噪音
  t.params.config = {
    ...cfg, ...b.config,
    ...memoryConfig(t.memory),
    ...(disableNativeSearch ? { web_search: 'disabled' } : {}),
    suppress_unstable_features_warning: true,
    features: { ...(cfg.features || {}), ...approvals.homeFeatures(b.features), memories: t.memory.enabled },
  };
  if (disableNativeSearch) {
    t.params.developerInstructions = [
      t.params.developerInstructions,
      '## 联网搜索\n当前会话已启用模型中心统一搜索接管：请直接使用 bridge_search.web_search 执行联网查询。',
    ].filter(Boolean).join('\n\n');
  }
  if (b.instructions) {
    t.params.developerInstructions = [t.params.developerInstructions, '## 用户的自定义指令\n' + b.instructions].filter(Boolean).join('\n\n');
  }
  // 协作空间的共用记忆（规矩 + MEMORY.md 快照）拼在最末：不跟着工具组走（没有任何组时也给）；空间外是 ''，原样不动
  const mem = projectless ? '' : codexMemorySection(ctx, cwd);
  if (mem) t.params.developerInstructions = [t.params.developerInstructions, mem].filter(Boolean).join('\n\n');
  return t;
}

/** 会话操作载线程时用的档位：上一轮实际用的，没有就用设置里这个身份的默认档（都夹到身份允许的范围）。 */
export function threadPolicy(ctx, meta = {}) {
  const eff = effectiveSettings(ctx);
  return approvals.resolvePolicy(ctx, { approval: meta.approvalPolicy || eff.approvalPolicy, sandbox: meta.sandbox || eff.sandbox });
}
