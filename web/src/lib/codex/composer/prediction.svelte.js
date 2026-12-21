import { codexApi } from '../api.js';

// 切线程、开始输入或开启下一轮时，连尚未返回的建议也一起丢弃。
export function createPrediction(target) {
  let reply = $state.raw(null);
  const turn = $derived(target());
  $effect(() => {
    const source = turn;
    reply = null;
    if (!source) return;
    const controller = new AbortController();
    const { signal } = controller;
    // 给继续打字和队列接管留出时间，避免刚结束就发出无用的采样。
    const sample = async () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', sample);
      try {
        const data = await codexApi.prediction(source.sessionId, source.turnId, signal);
        if (!signal.aborted && typeof data?.suggestion === 'string') reply = { source, text: data.suggestion };
      } catch { /* 离线和旧服务端保留正常占位文字 */ }
    };
    const timer = setTimeout(() => {
      if (document.hidden) document.addEventListener('visibilitychange', sample);
      else sample();
    }, 250);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', sample);
      controller.abort();
    };
  });
  return {
    get text() { return reply && reply.source === turn ? reply.text : ''; },
  };
}
