// Codex 的有效设置：按身份的审批 / 沙箱默认档（管理员可改，值夹到那一档允许的范围）、成员并发、目标开关，
// 以及新对话的 Codex 行为（网页搜索、推理摘要、回复详略、联网、提问、自定义指令）。
// 设置存在号池注册表的 settings 里（pool/accounts.mjs）。

import { styleChoices } from './settings/style.mjs';
import * as accounts from './pool/accounts.mjs';
import { policyDefaults } from './approvals/index.mjs';

// 按身份的默认档：管理员可改两档（admin / member），值必须在那一档允许的范围里
export function cleanApproval(patch = {}) {
  const out = {};
  for (const who of ['admin', 'member']) {
    const p = patch[who];
    if (!p || typeof p !== 'object') continue;
    const allowed = policyDefaults(who === 'admin' ? { kind: 'admin' } : { kind: 'user' });
    const v = {};
    if (allowed.approvals.includes(p.approvalPolicy)) v.approvalPolicy = p.approvalPolicy;
    if (allowed.sandboxes.includes(p.sandbox)) v.sandbox = p.sandbox;
    if (Object.keys(v).length) out[who] = v;
  }
  return out;
}

export function effectiveSettings(ctx) {
  const s = accounts.poolSettings();
  const who = ctx?.kind === 'admin' ? 'admin' : 'member';
  const d = policyDefaults(ctx);
  const mine = s.approval?.[who] || {};
  return {
    approvalPolicy: d.approvals.includes(mine.approvalPolicy) ? mine.approvalPolicy : d.approvalPolicy,
    sandbox: d.sandboxes.includes(mine.sandbox) ? mine.sandbox : d.sandbox,
    approvals: d.approvals,
    sandboxes: d.sandboxes,
    maxRuns: ctx?.kind === 'admin' ? null : s.memberMaxRuns,
    goalsEnabled: ctx?.kind === 'admin' && s.goalsEnabled === true,
  };
}

// ── 新对话的 Codex 行为 ──────────────────────────────────────────────────────────
// 建线程时作为线程级 config 覆盖随 thread/start 下发（键名照 Codex 0.171 的 config 结构），所以只对之后新建的对话、
// 以及进程重启后重新载入的对话生效。枚举项留空 = 不覆盖、跟随 Codex 自己的默认。
export const BEHAVIOR_CHOICES = Object.freeze({
  ...styleChoices,
  webSearch: Object.freeze(['live', 'cached', 'indexed', 'disabled']),
  reasoningSummary: Object.freeze(['auto', 'concise', 'detailed', 'none']),
  verbosity: Object.freeze(['low', 'medium', 'high']),
});
export const INSTRUCTIONS_MAX = 8000;
const BEHAVIOR_DEFAULTS = Object.freeze({
  ...Object.fromEntries(Object.keys(styleChoices).map(key => [key, ''])),
  webSearch: '', reasoningSummary: '', verbosity: '',
  askUser: true,         // 默认模式下也允许 Codex 向用户提问（bridge 有提问卡接得住）
  askWait: true,         // 异步提问（request_user_input_async）停下来等回答，见 agents/codex/ask-wait.mjs
  networkAccess: false,  // 「可写工作区」沙箱里的命令能不能联网（Codex 默认不能）
  instructions: '',      // 自定义指令：拼在 developerInstructions 末尾
  compactFrac: null,     // 自动压缩点（占上下文窗口的比例，用量卡的滑块）；null = Codex 的默认，也是能给的最大值
});

/** 只留认识的键与合法值；枚举给空串 / null = 回到「跟随 Codex」。 */
export function cleanBehavior(patch = {}) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const [k, list] of Object.entries(BEHAVIOR_CHOICES)) {
    if (!Object.hasOwn(patch, k)) continue;
    const v = patch[k] == null ? '' : String(patch[k]);
    if (v === '' || list.includes(v)) out[k] = v;
  }
  for (const k of ['askUser', 'askWait', 'networkAccess']) if (Object.hasOwn(patch, k)) out[k] = patch[k] === true;
  if (Object.hasOwn(patch, 'compactFrac')) { const v = patch.compactFrac; out.compactFrac = typeof v === 'number' && v > 0 && v < 1 ? v : null; }
  if (Object.hasOwn(patch, 'instructions')) out.instructions = String(patch.instructions ?? '').replace(/\r\n?/g, '\n').slice(0, INSTRUCTIONS_MAX);
  return out;
}

/** 现在生效的行为设置（缺的键补默认）。 */
export function behaviorSettings() {
  return { ...BEHAVIOR_DEFAULTS, ...cleanBehavior(accounts.poolSettings().behavior || {}) };
}

/**
 * 这一轮要的推理摘要档。设置里的「自动」存成空串，这里真按 auto 下发：
 * Codex 自带的模型目录给每个型号的 default_reasoning_summary 都是 none，「跟随 Codex」= 一个字的思考都不回，
 * 长时间只想不动手时界面一片空白（12-02 维护者报「出完图后过程截断了」，实为三分钟纯思考没有摘要）。
 */
export function reasoningSummaryOf(b = behaviorSettings()) {
  return b.reasoningSummary || 'auto';
}

/**
 * 行为设置 → 建线程的参数：config 覆盖、[features] 开关的入参、要追加的指令（空串 = 没有）。
 * @returns {{ config: object, features: { userInputInDefaultMode: boolean }, instructions: string, compactFrac: number | null }}
 */
export function behaviorThreadParams(b = behaviorSettings()) {
  const config = {};
  if (b.webSearch) config.web_search = b.webSearch;
  config.model_reasoning_summary = reasoningSummaryOf(b);
  if (b.verbosity) config.model_verbosity = b.verbosity;
  if (b.networkAccess) config.sandbox_workspace_write = { network_access: true };
  return { config, features: { userInputInDefaultMode: b.askUser !== false }, instructions: String(b.instructions || '').trim(), compactFrac: b.compactFrac ?? null };
}
