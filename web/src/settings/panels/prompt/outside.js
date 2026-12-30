// 右边那张纸、往里一层、弹层都摆在滚动的那一页外面：不跟着滚，也能盖住浮起的控件。
/** 把节点移到设置页的外层。调用方在外面包一个自己的元素，卸载时连它一起收走 @param {HTMLElement} node */
export function outside(node) {
  const page = node.closest('.lk-page'), host = page?.parentElement;
  if (host) host.append(node);
  return { destroy: () => node.remove() };
}

/**
 * 往里一层时，底下那一页让开：手机往左退、电脑淡出。用独立的 translate / opacity，不碰它们自己的 transform；收起后原样还回去。
 * @param {ParentNode | null} host 它们共同的外层：上面那一层撤走以后已经问不到，得先记着
 * @param {HTMLElement} top 上面那一层 @param {number} p 0 收起，1 盖满 @param {boolean} phone
 */
export function recede(host, top, p, phone) {
  for (const e of /** @type {HTMLElement[]} */ ([...(host?.children ?? [])])) {
    if (e === top || e.dataset.keep !== undefined) continue;
    const s = e.style;
    if (p <= 0) { s.translate = s.opacity = s.visibility = ''; e.inert = false; continue; }
    e.inert = true;
    s.visibility = p > .998 ? 'hidden' : '';
    if (phone) s.translate = (-24 * p).toFixed(3) + '%'; else s.opacity = String(1 - Math.min(1, p / .45));
  }
}
