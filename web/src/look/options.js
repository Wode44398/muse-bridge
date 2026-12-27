// 选项的统一写法：[{ value, label, desc?, off?, art?, red? }]。只写字符串也行，值和字相同
export const norm = (options) => (options ?? []).map((o) => (o !== null && typeof o === 'object' ? o : { value: o, label: String(o) }));
const wide = (s) => [...String(s)].reduce((n, c) => n + (c > '⺀' ? 1 : .55), 0);
/** 三个以内、每个不超过四个字、合起来不超过九个字的，直接摆成分段，不用点开 */
export const fitsSegment = (options) => { const L = norm(options); return L.length > 1 && L.length <= 3 && L.every((o) => wide(o.label) <= 4.4 && !o.desc && !o.art) && L.reduce((n, o) => n + wide(o.label), 0) <= 9.9; };

// 一组单选只占一个 Tab 位，方向键在里面走（分段、选项列表、卡片、选择页共用）
export function radios(node) {
  const key = (e) => {
    const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!d) return;
    const L = [...node.querySelectorAll(':is([role=radio], [role=tab]):not(:disabled)')], i = L.indexOf(document.activeElement); if (i < 0) return;
    e.preventDefault(); const to = L[(i + d + L.length) % L.length]; to.focus(); to.click();
  };
  node.addEventListener('keydown', key);
  return { destroy: () => node.removeEventListener('keydown', key) };
}
/** 第 i 个单选的 tabindex：选中的那个；都没选中就是第一个 */
export const stop = (list, value, i) => (list[i].value === value || (i === 0 && !list.some((o) => o.value === value)) ? 0 : -1);
