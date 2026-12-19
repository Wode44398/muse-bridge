import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// model/list 没有给出 Ultra 实际选用的基础档。同一型号也可能因账号目录不同而不同。
// 只在刷新目录时读当前账号的元数据，缺失时不猜原生映射。
export async function attachUltraBases(models, home) {
  const targets = models.filter(m => m.supportedReasoningEfforts.some(e => e.effort === 'ultra'));
  if (!targets.length) return;
  try {
    const file = path.join(home || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    const { models: raw } = JSON.parse(await readFile(file, 'utf8'));
    for (const m of targets) {
      const entry = raw.find(x => x.slug === m.model);
      if (!entry) continue;
      const levels = m.supportedReasoningEfforts.map(e => e.effort);
      const base = [entry.multi_agent_reasoning_effort, 'max', ...levels.toReversed()]
        .find(e => e !== 'ultra' && levels.includes(e));
      if (base && base !== 'persistent') m.ultraBase = base;
    }
  } catch { /* 离线目录可能只有 model/list */ }
}

// multiAgentMode 已被 App Server 忽略，线程级 hint 又不能随轮次切换。
// 同档用原生 Ultra；其余组合将用户的显式委派选择作为本轮应用上下文发送，
// 保留真实 effort 和内置子智能体工具，不改用户消息、全局配置或其它线程。
export function ultraTurn({ requested, previous, effort, poolModel, hubEfforts, fallback = false }) {
  const levels = hubEfforts ?? poolModel?.supportedReasoningEfforts.map(e => e.effort);
  const ultra = (requested ?? previous) === true && effort !== 'ultra'
    && (levels ? levels.includes('ultra') && levels.includes(effort) : fallback);
  const native = effort === 'ultra' || (ultra && poolModel?.ultraBase === effort);
  let note;
  // Codex 会对连续相同的上下文去重，必须描述可撤销的选择，不能限定在首次出现它的那轮。
  if (ultra && !native) {
    note = '用户已勾选独立 Ultra，明确要求在有助于节省时间或提高质量时，主动使用 Codex 内置子智能体并行处理可独立完成的工作。由主智能体整合并验证结果。此选择在本对话内持续到用户取消或切换模式，用户的具体要求优先，不授权开启其他 Bridge 会话。';
  } else if (previous && !native) {
    note = '独立 Ultra 的并行请求已结束。请按当前 Codex 档位和用户要求处理委派。';
  }
  return {
    ultra, effort: native ? 'ultra' : effort,
    context: note ? { 'bridge.ultra': { kind: 'application', value: note } } : null,
  };
}
