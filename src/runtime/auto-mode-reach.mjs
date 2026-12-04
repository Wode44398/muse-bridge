// 自动模式在这一轮够不够得着。
//
// 自动模式的安全检查只在 Anthropic 官方接口上跑。会话换成别家模型（自定义模型服务里不是官方 key 直连的）时，CLI 回
// 「Auto mode is unavailable: its safety check does not run for this session」，所有要检查的动作一律拒——自动模式等于
// 什么都做不了。这种轮改按 AUTO_FALLBACK 跑；会话记忆里照旧记着「自动」，换回官方模型的下一轮自动恢复。
// 一个 CLI 进程不会在官方模型和自定义模型之间切（接力遇到这种换模型会另起进程，agents/claude/controls.mjs），按进程判一次就够。
import { firstPartyProvider } from './claude-providers.mjs';

export const AUTO_FALLBACK = 'acceptEdits';
export const AUTO_BLOCK_THIRD_PARTY = 'third_party_model';

/** custom = resolveCustomModel 的结果（官方模型为 null）→ 自动模式用不了的原因；用得了回 ''。 */
export function autoBlockFor(custom) {
  return custom && custom.provider && !firstPartyProvider(custom.provider) ? AUTO_BLOCK_THIRD_PARTY : '';
}

/** 要的是自动、这一轮又用不了 → 换成这个身份能选的退路；别的原样返回。modes = permissionModesFor(ctx)。 */
export function reachMode(mode, block, modes) {
  if (mode !== 'auto' || !block) return mode;
  if (modes.includes(AUTO_FALLBACK)) return AUTO_FALLBACK;
  return modes.includes('default') ? 'default' : mode;
}
