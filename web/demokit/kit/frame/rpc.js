// 舞台 ↔ 外框的消息通道。舞台常常跑在不透明源里（bridge 预览的沙箱、file://），外框直接摸不到舞台的 window，
// 所以一律走 postMessage：外框发 { __kit:1, id, method, args }，舞台回 { __kit:1, re:id, ok, value|error }；舞台主动发的事件是 { __kit:1, evt, data }。
const top = window.parent !== window ? window.parent : null;

export function serve(api) {
  if (!top) return;
  window.addEventListener('message', async (e) => {
    const m = e.data;
    if (!m || m.__kit !== 1 || m.method == null || e.source !== top) return;
    let res;
    try {
      const fn = api[m.method];
      if (typeof fn !== 'function') throw new Error('舞台没有这个方法：' + m.method);
      res = { __kit: 1, re: m.id, ok: true, value: plain(await fn(...(m.args || []))) };
    } catch (err) {
      res = { __kit: 1, re: m.id, ok: false, error: String((err && err.message) || err) };
    }
    top.postMessage(res, '*');
  });
}

export function emit(evt, data) {
  if (top) top.postMessage({ __kit: 1, evt, data: plain(data) }, '*');
}

function plain(v) {
  if (v == null || typeof v !== 'object') return v;
  try { return JSON.parse(JSON.stringify(v)); } catch { return null; }
}
