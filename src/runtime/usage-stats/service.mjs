import { listUsers } from '../../users.mjs';
import { contextFor, userIdentity } from '../identity.mjs';
import { accountEvents } from '../account-lifecycle.mjs';
import { watchUsage } from './watch.mjs';

// 定期核对丢失的文件事件、尚未建好的目录和新账号。每次同步都重新取授权。
export function startUsageService() {
  const active = new Map();
  const forget = ({ id }) => { active.get(id)?.stop(); active.delete(id); };
  function ensure(id) {
    if (active.has(id)) return active.get(id).reconcile();
    active.set(id, watchUsage(() => {
      const who = id ? userIdentity(id) : { kind: 'admin' };
      return who && contextFor(who);
    }));
  }
  function reconcile() {
    ensure(null);
    const ids = new Set(listUsers().filter(u => !u.disabled).map(u => u.id));
    for (const id of active.keys()) if (id && !ids.has(id)) forget({ id });
    for (const id of ids) ensure(id);
  }
  accountEvents.on('ended', forget);
  reconcile();
  const interval = setInterval(reconcile, 60_000);
  interval.unref?.();
  return () => {
    clearInterval(interval);
    accountEvents.off('ended', forget);
    for (const w of active.values()) w.stop();
    active.clear();
  };
}
