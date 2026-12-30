// 新对话（还没发第一条消息）的预计上下文占用，三家分页共用的取数壳：条件变了重取，旧数留到新数回来再换。
// 服务端先回手上有的（pending = 更准的一份正在算），隔几秒再问，最多问几次。
const RETRY_MS = 2500, RETRIES = 6;

/**
 * params() → 影响占用的条件（文件夹、型号、预设…），null = 眼下不用取；load(params) → { data, pending? }。
 * 返回 { data, refresh }：refresh() 条件没变就不重取，refresh(true) 必取。放进常驻组件的 $effect 里调。
 */
export function createDraftContext({ params, load }) {
  const st = $state({ data: null });
  let key = '', seq = 0, timer = null;

  async function ask(p, k, left) {
    const mine = ++seq;
    clearTimeout(timer);
    let r = null;
    try { r = await load(p); } catch {}
    if (mine !== seq) return;
    if (!r) { key = ''; return; }   // 没取到：下次再问
    st.data = r.data || null;
    if (r.pending && left > 0) timer = setTimeout(() => { if (key === k) ask(p, k, left - 1); }, RETRY_MS);
  }

  function refresh(force = false) {
    const p = params();
    if (!p) { key = ''; return; }   // 进了会话：回到新对话时重取，聊过一次就有实测值了
    const k = JSON.stringify(p);
    if (k === key && !force) return;
    key = k;
    ask(p, k, RETRIES);
  }

  return { get data() { return st.data; }, refresh };
}
