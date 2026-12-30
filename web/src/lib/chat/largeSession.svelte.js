// 会话记录过大的提示（LargeSessionBand）：服务端在 /api/session 的完整响应里带 largeBytes，由对话内核记到这里。
//
// 以完整响应为准：带了就记，没带（记录变小、旧服务端没有这个字段）就清。指纹命中的 unchanged 短响应不含这个字段，
// 不代表变小，不动；它只会出现在本页面已拿过一次完整响应之后，所以不会漏记。
const KEY = 'bridge-large-dismissed';   // 关闭过提示的会话 id，最近关闭的在末尾
const MAX = 100;

function readDismissed() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [];
  } catch { return []; }
}

const large = $state({});   // 会话 id → 字节数
let dismissed = $state(readDismissed());

export function noteLarge(sid, data) {
  if (!sid || !data || data.unchanged) return;
  const n = data.largeBytes;
  if (typeof n === 'number' && n > 0) large[sid] = n;
  else delete large[sid];
}

/** 该提示的体积；不大、不知道、或这个会话已关闭过提示时为 0 */
export function largeBytesOf(sid) {
  if (!sid || dismissed.includes(sid)) return 0;
  return large[sid] || 0;
}

export function dismissLarge(sid) {
  if (!sid) return;
  // 先重读再写：另一个窗口刚关闭的也要留住。本机存不了时，至少这个页面里不再出现
  const saved = readDismissed();
  const rest = [...saved, ...dismissed.filter((x) => !saved.includes(x))].filter((x) => x !== sid);
  dismissed = [...rest, sid].slice(-MAX);
  try { localStorage.setItem(KEY, JSON.stringify(dismissed)); } catch {}
}
