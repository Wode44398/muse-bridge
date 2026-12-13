// Dock 实时流（终端 / 浏览器）按需连接门控（纯逻辑，零框架依赖）：
//   · 只在面板展开、所在分页未休眠且 document 可见时保持连接；
//   · 切走分页 / 窗口最小化或隐藏 / 卡片被同栏放大卡盖住时，保留 ~10 秒宽限（短暂切屏不抖动），
//     超过宽限即主动断流释放 HTTP/1.1 连接槽；
//   · 面板真正关闭或卸载（dispose / immediate）时立刻断流，不空等 10 秒；
//   · 再次可见时立即重连（服务端 term stream 带完整屏幕镜像快照重放，browser stream 带 state/tabs/帧重放）。

export const DEFAULT_IDLE_DISCONNECT_MS = 10_000;

/**
 * 组合判定面板此刻是否应该保持流连接。
 * @param {{ expanded?: boolean, pageActive?: boolean, docHidden?: boolean, hasScope?: boolean }} state
 */
export function shouldHoldDockStream({ expanded = true, pageActive = true, docHidden = false, hasScope = true } = {}) {
  return Boolean(expanded && pageActive && !docHidden && hasScope);
}

/**
 * 创建按需断连门控实例。
 * @param {object} opts
 * @param {number} [opts.idleDisconnectMs=10000] 不可见/休眠后宽限多久再断流
 * @param {() => void} opts.onConnect 需建立或恢复连接时调用
 * @param {() => void} opts.onDisconnect 需断开连接时调用
 * @param {(fn: () => void, ms: number) => any} [opts.setTimer]
 * @param {(id: any) => void} [opts.clearTimer]
 */
export function createDockStreamGate({
  idleDisconnectMs = DEFAULT_IDLE_DISCONNECT_MS,
  onConnect = () => {},
  onDisconnect = () => {},
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  const delay = Math.max(0, Number(idleDisconnectMs) || 0);
  let active = false;
  let connected = false;
  let disposed = false;
  let graceTimer = null;

  function cancelGrace() {
    if (graceTimer != null) {
      clearTimer(graceTimer);
      graceTimer = null;
    }
  }

  function disconnectNow() {
    cancelGrace();
    if (!connected) return;
    connected = false;
    onDisconnect();
  }

  function setActive(next, { immediate = false } = {}) {
    if (disposed) return;
    active = Boolean(next);
    if (active) {
      cancelGrace();
      if (!connected) {
        connected = true;
        onConnect();
      }
      return;
    }
    if (!connected) {
      cancelGrace();
      return;
    }
    if (immediate || delay === 0) {
      disconnectNow();
      return;
    }
    if (graceTimer == null) {
      graceTimer = setTimer(() => {
        graceTimer = null;
        if (!disposed && !active && connected) {
          connected = false;
          onDisconnect();
        }
      }, delay);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    active = false;
    disconnectNow();
  }

  return {
    setActive,
    dispose,
    isActive: () => active,
    isConnected: () => connected,
    hasPendingDisconnect: () => graceTimer != null,
  };
}
