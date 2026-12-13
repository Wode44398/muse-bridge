// 跨窗口云端工作空间文件变更通知（同源 BroadcastChannel，纯逻辑零框架依赖）：
//   · 连远端服务端（如局域网 LAN）时本地没有原生 fs.watch，右侧文件面板此前只认本窗口直播流里的
//     { type: 'wsx', op: 'fs' }，导致主窗 Agent 写文件或用户在主窗增删改上传后，镜像窗漏收刷新；
//   · 经 bridge-fs-sync 广播给同源其它窗口，触发其文件面板就地静默重列（接收方只回调本地订阅者、
//     不二次转发，零回环）；
//   · 另提供 shouldRefreshCloudFilesOnVisible 判定：窗口从后台回到前台时，若距上次加载超过阈值或
//     上次加载失败，则静默补刷一次云端目录。

export const FS_SYNC_CHANNEL = 'bridge-fs-sync';
export const DEFAULT_FS_POST_GAP_MS = 150;
export const DEFAULT_VISIBLE_REFRESH_GAP_MS = 3_000;

function defaultCreateChannel() {
  if (typeof BroadcastChannel === 'undefined') return null;
  return (name) => new BroadcastChannel(name);
}

/**
 * 判定云端文件面板在切回前台时是否应该静默重列当前目录。
 */
export function shouldRefreshCloudFilesOnVisible({
  hidden = false,
  loading = false,
  lastLoadedAt = 0,
  lastLoadFailed = false,
  now = Date.now(),
  minGapMs = DEFAULT_VISIBLE_REFRESH_GAP_MS,
} = {}) {
  if (hidden || loading) return false;
  if (lastLoadFailed) return true;
  if (!(lastLoadedAt > 0)) return false;
  return (now - lastLoadedAt) >= Math.max(0, Number(minGapMs) || 0);
}

/**
 * 创建跨窗口文件变更广播中枢（单测可注入假 BroadcastChannel 与时钟）。
 */
export function createFsSyncHub({
  channelName = FS_SYNC_CHANNEL,
  createChannel = defaultCreateChannel(),
  now = () => Date.now(),
  minPostGapMs = DEFAULT_FS_POST_GAP_MS,
} = {}) {
  const subs = new Set();
  let chan = null;
  let lastKey = '';
  let lastAt = 0;

  function ensureChan() {
    if (chan || typeof createChannel !== 'function') return chan;
    try {
      chan = createChannel(channelName);
      chan.onmessage = (m) => {
        const d = m && m.data;
        if (!d || d.__fs !== 'changed') return;
        const payload = {
          rel: typeof d.rel === 'string' ? d.rel : '',
          ws: typeof d.ws === 'string' ? d.ws : '',
          source: typeof d.source === 'string' ? d.source : '',
          at: Number(d.at) || now(),
        };
        for (const fn of [...subs]) {
          try { fn(payload); } catch { /* 单个订阅者出错不影响其余面板 */ }
        }
      };
    } catch {
      chan = null;
    }
    return chan;
  }

  function notify({ rel = '', ws = '', source = '' } = {}) {
    const c = ensureChan();
    if (!c) return false;
    const t = now();
    const key = `${ws}\0${rel}`;
    if (key === lastKey && t - lastAt < minPostGapMs) return false;
    lastKey = key;
    lastAt = t;
    try {
      c.postMessage({ __fs: 'changed', rel: String(rel || ''), ws: String(ws || ''), source: String(source || ''), at: t });
      return true;
    } catch {
      return false;
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    ensureChan();
    subs.add(fn);
    return () => { subs.delete(fn); };
  }

  function close() {
    subs.clear();
    try { chan?.close?.(); } catch {}
    chan = null;
  }

  return { notify, subscribe, close };
}

const defaultHub = createFsSyncHub();
export const notifyCrossWindowFs = (info) => defaultHub.notify(info);
export const onCrossWindowFs = (fn) => defaultHub.subscribe(fn);
