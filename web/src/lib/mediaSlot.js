// 前端媒体探测与服务端视频抽帧缩略图并发限流器（纯逻辑，零框架依赖）：
//   · 聊天流里含多张视频卡时，浏览器若同时发起多条 /api/agy/artifact?thumb=grid、
//     /api/vertex/media?thumb=preview 或 <video preload="metadata"> 请求，服务端 ffmpeg 抽帧
//     耗时/超时会把 HTTP/1.1 的 6 条连接槽全部占满，导致文件列表与上传饿死；
//   · 统一限并发为 2（MAX_CONCURRENT = 2），支持排队取消（组件卸载不占槽）与超时自动释放兜底
//     （防止异常 <img> 既不 onload 也不 onerror 导致队列死锁）；
//   · 本会话已成功加载过的缩略图地址记入轻量集合，二次渲染与回滚直接命中浏览器缓存、零排队闪烁。

export const DEFAULT_MAX_MEDIA_SLOTS = 2;
export const DEFAULT_SLOT_HOLD_TIMEOUT_MS = 15_000;
const LOADED_MAX = 500;

const loadedUrls = new Set();

export function isMediaLoaded(url) {
  return Boolean(url) && loadedUrls.has(url);
}

export function markMediaLoaded(url) {
  if (!url) return;
  if (loadedUrls.size >= LOADED_MAX) {
    const oldest = loadedUrls.values().next().value;
    if (oldest !== undefined) loadedUrls.delete(oldest);
  }
  loadedUrls.add(url);
}

/**
 * 创建一个带并发上限、排队取消和最长占槽兜底的异步信号量队列。
 * @param {{ max?: number, holdTimeoutMs?: number, setTimer?: Function, clearTimer?: Function }} [opts]
 */
export function createSlotQueue({
  max = DEFAULT_MAX_MEDIA_SLOTS,
  holdTimeoutMs = DEFAULT_SLOT_HOLD_TIMEOUT_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  const limit = Math.max(1, Number(max) || DEFAULT_MAX_MEDIA_SLOTS);
  const holdMs = Math.max(0, Number(holdTimeoutMs) || 0);
  let active = 0;
  const waiters = [];

  function drain() {
    while (active < limit && waiters.length) {
      const next = waiters.shift();
      if (!next || next.cancelled) continue;
      grant(next);
    }
  }

  function grant(entry) {
    active += 1;
    if (entry.signal && entry.onAbort) {
      try { entry.signal.removeEventListener('abort', entry.onAbort); } catch {}
    }
    let released = false;
    let timer = null;
    const release = () => {
      if (released) return;
      released = true;
      if (timer != null) {
        clearTimer(timer);
        timer = null;
      }
      active = Math.max(0, active - 1);
      drain();
    };
    if (holdMs > 0) {
      timer = setTimer(() => {
        timer = null;
        release();
      }, holdMs);
    }
    entry.resolve(release);
  }

  /**
   * 申请一个并发槽。返回 Promise<() => void | null>：
   *   · 成功拿槽返回幂等的 release() 函数；
   *   · 排队期间被 signal 中止则返回 null（不占槽、不抛错）。
   */
  function acquire(signal = null) {
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const entry = { resolve, cancelled: false, signal, onAbort: null };
      if (active < limit) {
        grant(entry);
        return;
      }
      if (signal) {
        entry.onAbort = () => {
          if (entry.cancelled) return;
          entry.cancelled = true;
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          resolve(null);
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      waiters.push(entry);
    });
  }

  return {
    acquire,
    stats: () => ({ active, queued: waiters.length, max: limit }),
  };
}

// 聊天媒体时长探测队列（<video>/<audio> preload="metadata"）：同时最多 2 个
export const mediaProbeQueue = createSlotQueue({ max: DEFAULT_MAX_MEDIA_SLOTS, holdTimeoutMs: 12_000 });

// 视频缩略图（服务端 ffmpeg 抽帧 thumb=grid / thumb=preview / thumb=1）队列：同时最多 2 个
export const videoThumbQueue = createSlotQueue({ max: DEFAULT_MAX_MEDIA_SLOTS, holdTimeoutMs: DEFAULT_SLOT_HOLD_TIMEOUT_MS });
