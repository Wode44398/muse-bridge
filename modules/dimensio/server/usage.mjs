// 设置 › 用量的 dimensio 来源：这个身份的 harness 会话记录目录（每份记录里的 usage 是用量账本，解析在核心
// src/runtime/usage-stats/dimensio.mjs）。管理员 = 管理员实例的会话目录，成员 = 他自己实例的。
import { adminSessionsDir, tenantSessionsDir } from './routes/harness.mjs';

export function dimensioUsageSource(ctx) {
  if (ctx?.kind === 'admin') return { sessionsDir: adminSessionsDir() };
  if (ctx?.kind === 'user' && ctx.user) return { sessionsDir: tenantSessionsDir(ctx.user) };
  return null;
}
