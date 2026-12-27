// 设置 › 用量的 Codex 来源：rollout 在哪（解析在核心 src/runtime/usage-stats/codex.mjs，同名 rollout 在那边去重）。
// 要看的 CODEX_HOME：本机号（与桌面版共用）、注册表里各号、号池目录下所有 home（含登记丢了的）、hub 的 home、
// 删号时挪进 orphans/<号>/ 的会话记录（stashRollouts）。迁来的成员的旧记录也放在 orphans/moved-<成员>/，那是他们自己的，不算在主机头上。
// 进沙箱的成员看自己名下的几处；没进沙箱的成员和主机共用目录，分不出是谁的，不统计。
import { hostHomes } from './pool/homes.mjs';
import { recordHomes } from './member/records.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';

export function codexUsageSource(ctx) {
  if (ctx?.kind === 'user' && boxed(ctx)) return { roots: recordHomes(ctx) };
  if (!ctx || ctx.kind !== 'admin') return { unavailable: '此服务器不统计成员的 Codex 用量' };
  return { roots: hostHomes() };
}
