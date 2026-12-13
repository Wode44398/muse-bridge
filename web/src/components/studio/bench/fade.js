// 横着排的一行（版本印样、手机上的选项条）放不下时：哪一头还有内容，哪一头渐隐（不硬切、不出省略号）。
// use:fadeX；节点要自带 overflow-x:auto。只挂 class（fade-l / fade-r），遮罩写在 bench.css。
export function fadeX(node) {
  let raf = 0;
  const up = () => {
    raf = 0;
    const max = node.scrollWidth - node.clientWidth;
    node.classList.toggle('fade-l', node.scrollLeft > 2);
    node.classList.toggle('fade-r', node.scrollLeft < max - 2);
  };
  const q = () => { if (!raf) raf = requestAnimationFrame(up); };
  node.addEventListener('scroll', q, { passive: true });
  const ro = new ResizeObserver(q); ro.observe(node);
  const mo = new MutationObserver(q); mo.observe(node, { childList: true, subtree: true });
  up();
  return { destroy() { node.removeEventListener('scroll', q); ro.disconnect(); mo.disconnect(); if (raf) cancelAnimationFrame(raf); } };
}
