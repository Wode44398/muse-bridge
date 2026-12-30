// 同时进行几项、能排几项（设置 › Media Studio › 并发与排队）。上限按账号算：管理员一份、每个成员各一份。
// 每一种另有自己的上限，0 = 不单独限制；种类上限大于总上限时按总上限算。等待队列默认 0：满了直接拒绝。

import { getStudioHostSettings } from '@bridge/core/runtime/studio-settings.mjs';
import { isMemberOwner } from '../providers.mjs';
import { KINDS } from '../presets.mjs';
import { busy, queueFull } from './errors.mjs';

const KIND_KEY = { image: 'maxImage', video: 'maxVideo', speech: 'maxSpeech', music: 'maxMusic' };
export function limitsOf(owner) {
  const v = getStudioHostSettings();
  const total = isMemberOwner(owner) ? v.memberMaxActive : v.maxActive;
  return { total, queue: v.maxQueued, kinds: Object.fromEntries(KINDS.map((k) => [k, Math.min(v[KIND_KEY[k]] || total, total)])) };
}

const countKind = (list, kind) => list.filter((j) => j.kind === kind).length;
/** 还能再开几项。种类的 available 已经把总上限算进去了：它是「现在立刻能开跑的个数」。 */
export function capacityOf({ running, waiting, limits }) {
  const room = Math.max(0, limits.total - running.length);
  return {
    total: { limit: limits.total, running: running.length, available: room },
    queue: { limit: limits.queue, queued: waiting.length, available: Math.max(0, limits.queue - waiting.length) },
    kinds: Object.fromEntries(KINDS.map((k) => {
      const n = countKind(running, k);
      return [k, { limit: limits.kinds[k], running: n, queued: countKind(waiting, k), available: Math.min(room, Math.max(0, limits.kinds[k] - n)) }];
    })),
  };
}

// 最快结束的那项还要多久。只是估计：太短会让调用方空转，太长会让它干等，夹在 5 秒到 5 分钟
function retryAfterOf(list) {
  const etas = list.map((j) => j.eta).filter((n) => Number.isFinite(n));
  return Math.min(300, Math.max(5, Math.ceil(etas.length ? Math.min(...etas) : 15)));
}

/** 来了一个新请求：'run' 立即开跑，'wait' 排队；都不行就抛。同种类已有在等的，不许越过它。 */
export function admission({ running, waiting, limits, kind, queue = true }) {
  const full = running.length >= limits.total;
  const kindFull = countKind(running, kind) >= limits.kinds[kind];
  if (!full && !kindFull && !countKind(waiting, kind)) return 'run';
  const info = { retryAfter: retryAfterOf(full ? running : running.filter((j) => j.kind === kind)), capacity: capacityOf({ running, waiting, limits }) };
  if (!queue || !limits.queue) throw busy({ ...(full ? { limit: limits.total } : { kind, limit: limits.kinds[kind] }), ...info });
  if (waiting.length >= limits.queue) throw queueFull({ limit: limits.queue, ...info });
  return 'wait';
}
