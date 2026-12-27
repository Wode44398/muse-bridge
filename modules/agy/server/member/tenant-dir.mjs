// 没进沙箱的成员的 agy gemini 目录：<数据根>/agy/tenants/<账号>-<哈希>（tenants.mjs 用；进了沙箱以后从这里把旧会话搬走，records.mjs）。
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';

export const TENANT_ROOT = path.join(DATA_ROOT, 'agy', 'tenants');
/** 账号 id 进目录名前先过一遍：只留安全字符，再缀一段哈希防止不同 id 规整后撞名。 */
export function tenantIdOf(userId) {
  const raw = String(userId || '');
  const safe = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'u';
  return `${safe}-${createHash('sha256').update(raw).digest('hex').slice(0, 10)}`;
}
export const tenantRootOf = (userId) => path.join(TENANT_ROOT, tenantIdOf(userId));
