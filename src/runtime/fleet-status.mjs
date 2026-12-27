// 平台推来的本实例信息：配额、用量、最近一次备份。只放内存，平台每分钟推一次，重启后很快补上。
// 实例主人能看不能改——真正生效的配额在容器外面，这里只是一份副本。
const FRESH_MS = 5 * 60_000;

/** 由平台决定、实例里改了也不生效的项。界面据此隐藏或改成只读。 */
export const FLEET_CONTROLLED = Object.freeze(['network', 'update', 'members', 'listen', 'feedback']);

let current = null;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : '');

/** 只收认识的字段。结构不对整份不收，保留上一次的。返回收没收下。 */
export function setFleetStatus(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || !raw.quota || !raw.usage || !raw.backup) return false;
  const { instance = {}, quota, usage, backup } = raw;
  current = {
    instance: { id: text(instance.id, 40), name: text(instance.name, 48), username: text(instance.username, 32) },
    quota: {
      cpu: num(quota.cpu), memoryMiB: num(quota.memoryMiB), pids: num(quota.pids),
      storageMiB: num(quota.storageMiB), storageEnforce: quota.storageEnforce === true,
      idleMinutes: num(quota.idleMinutes), expiresAt: num(quota.expiresAt), poolDaily: num(quota.poolDaily),
    },
    usage: {
      cpuPercent: num(usage.cpuPercent), memoryBytes: num(usage.memoryBytes), storageBytes: num(usage.storageBytes),
      storageAt: num(usage.storageAt), at: num(usage.at), poolUsed: num(usage.poolUsed),
    },
    backup: {
      count: num(backup.count), max: num(backup.max),
      last: backup.last && num(backup.last.at) ? { at: backup.last.at, bytes: num(backup.last.bytes) } : null,
    },
    updateAvailable: raw.updateAvailable === true,
    syncedAt: now,
  };
  return true;
}

/** 从没收到过时各组为 null（旧平台，或刚启动），界面显示「尚未核实」而不是 0。 */
export function fleetStatus(now = Date.now()) {
  if (!current) return { instance: null, quota: null, usage: null, backup: null, updateAvailable: false, syncedAt: 0, stale: true };
  return { ...current, stale: now - current.syncedAt > FRESH_MS };
}

export const fleetInstanceName = () => current?.instance.name || '';
export const _resetFleetStatus = () => { current = null; };
