// 外派成员两头互跳、互指（维护者 12-10）。工作组的成员可以住在组的协作空间外面（派活时指定了别的文件夹）：
//   成员住的那个文件夹里，它那一行带 AwayTag（属性 data-co-away="<agent>:<会话 id>"）；
//   组块里它那一行（GroupBlock 的 far）带 data-co-far="<agent>:<会话 id>"，组块的头行带 data-co-head="<组 id>"。
// 从一处点去另一处之后，那一处带进视野并落一下（reveal）；有悬停的设备上悬停其中一处，另一处描一圈（peer）。
// 只认这几个属性、不认各页自己的行结构，四个分页一份。找不到（文件夹收着、在「显示更多」后面、在别的分页）就什么都不做。
// 纯 DOM，不引状态（共用组件的渲染测试把它当纯模块直接引）：「演不演动效」由调用方传进来（still = calm()）。

const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&'));
/** 选择器：成员住的那一行（AwayTag）/ 组块里外住的那一行 / 组块的头行 */
export const awaySel = (agent, sessionId) => `[data-co-away="${esc(`${agent}:${sessionId}`)}"]`;
export const farSel = (agent, sessionId) => `[data-co-far="${esc(`${agent}:${sessionId}`)}"]`;
export const headSel = (gid) => `[data-co-head="${esc(gid)}"]`;

/**
 * 跳过去之后把那一处带进视野、落一下。页面打开会话要重画侧栏（选中、展开），所以等两帧再找，找不到隔一会儿再试几次。
 * pick(el) → 真正要落的元素（缺省是找到的那个；AwayTag 落在它所在的那一行上）。still = 不演动效（只滚到位、不落那一下）。
 */
export function reveal(selector, { pick = (el) => el, still = false } = {}) {
  if (typeof document === 'undefined' || !selector) return;
  let n = 0;
  const go = () => {
    const hit = document.querySelector(selector);
    const el = hit ? pick(hit) || hit : null;
    if (!el || !el.getClientRects().length) { if (++n < 8) setTimeout(go, 80); return; }
    try { el.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' }); } catch { el.scrollIntoView(); }
    if (still) return;
    el.classList.remove('co-flash');
    void el.offsetWidth;
    el.classList.add('co-flash');
    setTimeout(() => el.classList.remove('co-flash'), 1200);
  };
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16);
  raf(() => raf(go));
}

/** 互指：on = 悬停进来 / 出去。selector 指向另一处；那一处描一圈（.co-peer），离开时摘掉。 */
export function peer(selector, on, pick = (el) => el) {
  if (typeof document === 'undefined' || !selector) return;
  for (const hit of document.querySelectorAll(selector)) {
    const el = pick(hit) || hit;
    el.classList.toggle('co-peer', !!on);
  }
}

/** AwayTag 所在的那一行：页面把标记放在行的容器里，往上找最近的、比标记宽的那一层（不认各页的类名）。 */
export function rowOfTag(tag) {
  let el = tag && tag.parentElement;
  const w = tag ? tag.getBoundingClientRect().width : 0;
  for (let i = 0; el && i < 4; i++, el = el.parentElement) {
    if (el.getBoundingClientRect().width > w * 2.5) return el;
  }
  return tag;
}
