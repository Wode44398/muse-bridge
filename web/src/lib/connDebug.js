// 长连接诊断计数（默认关闭）：
// HTTP/1.1 同源连接池上限 6 条，多窗口排查排队/饿死时，在控制台执行
// localStorage.setItem('bridge.debug.conns', '1') 即可按窗口打印每条长连接的开关与实时计数；
// 也可以随时调用 window.__bridgeConns() 查看当前窗口仍占着的长连接快照。

export const CONN_DEBUG_KEY = 'bridge.debug.conns';

function defaultWindowId() {
  const rand = Math.random().toString(36).slice(2, 6);
  if (typeof location === 'undefined') return 'win-' + rand;
  try {
    const q = new URLSearchParams(location.search || '');
    const tag = q.get('page')
      ? 'page:' + q.get('page')
      : q.get('card')
        ? 'card:' + q.get('card')
        : q.get('solo')
          ? (q.get('pane') ? 'pane' : 'solo')
          : 'main';
    return `${tag}#${rand}`;
  } catch {
    return 'win-' + rand;
  }
}

export function isConnDebugEnabled(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return false;
  try { return storage.getItem(CONN_DEBUG_KEY) === '1'; } catch { return false; }
}

/** 按路径归类 dock SSE 连接类型，便于诊断面板区分终端与浏览器。 */
export function classifyDockSseKind(path) {
  const s = String(path || '');
  if (s.includes('/term/stream')) return 'term';
  if (s.includes('/browser/stream')) return 'browser';
  return 'dock-sse';
}

function shortKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  return s.length > 36 ? s.slice(0, 36) + '…' : s;
}

function formatCounts(byKind) {
  const entries = Object.entries(byKind).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? entries.map(([k, n]) => `${k}:${n}`).join(' ') : 'none';
}

/**
 * 创建单窗口长连接追踪器（纯逻辑工厂，便于单测注入假时钟、存储与日志）。
 */
export function createConnTracker({
  winId = defaultWindowId(),
  isEnabled = () => isConnDebugEnabled(),
  log = (...args) => { try { console.info(...args); } catch {} },
  now = () => Date.now(),
} = {}) {
  const active = new Map();
  const byKind = Object.create(null);
  let seq = 0;

  function open(kind, key = '') {
    const id = ++seq;
    const normKind = String(kind || 'stream');
    const normKey = shortKey(key);
    const openedAt = now();
    active.set(id, { id, kind: normKind, key: normKey, openedAt });
    byKind[normKind] = (byKind[normKind] || 0) + 1;

    if (isEnabled()) {
      const label = normKey ? `${normKind}(${normKey})` : normKind;
      log(`[conn:${winId}] +open ${label} active=${active.size} {${formatCounts(byKind)}}`);
    }

    let released = false;
    return function release(reason = '') {
      if (released) return;
      released = true;
      const rec = active.get(id);
      if (!rec) return;
      active.delete(id);
      const next = (byKind[normKind] || 1) - 1;
      if (next <= 0) delete byKind[normKind];
      else byKind[normKind] = next;

      if (isEnabled()) {
        const dur = Math.max(0, now() - rec.openedAt);
        const label = normKey ? `${normKind}(${normKey})` : normKind;
        const why = reason ? ` [${reason}]` : '';
        log(`[conn:${winId}] -close ${label}${why} dur=${dur}ms active=${active.size} {${formatCounts(byKind)}}`);
      }
    };
  }

  function snapshot() {
    const counts = {};
    for (const [k, v] of Object.entries(byKind)) if (v > 0) counts[k] = v;
    const list = [];
    const t = now();
    for (const rec of active.values()) {
      list.push({ id: rec.id, kind: rec.kind, key: rec.key, ageMs: Math.max(0, t - rec.openedAt) });
    }
    return { winId, total: active.size, byKind: counts, active: list };
  }

  return { open, snapshot, winId };
}

const defaultTracker = createConnTracker();

export const trackConn = (kind, key = '') => defaultTracker.open(kind, key);
export const connSnapshot = () => defaultTracker.snapshot();

if (typeof window !== 'undefined') {
  try { window.__bridgeConns = connSnapshot; } catch {}
}
