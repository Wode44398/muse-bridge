// 协作芯片那张卡摆在哪（纯函数，CollabPop 用）。量元素是 CollabPop 的事，这里只算数。

/**
 * 锚点摆着的那个盒子。按下去的那一下芯片自己带着缩小的变换（:active 的 scale），卡恰好在这时挂上来，直接量到的矩形比它摆着的
 * 位置小一圈、偏一两个像素——变换的原点在中心，中心不动，所以按「中心 + 版面尺寸」还原；没带变换时就是量到的矩形
 * （版面尺寸是取整过的，差不到 1px 不算带了变换）。
 * rect：getBoundingClientRect()；w / h：offsetWidth / offsetHeight。回 { left, top, width }。
 */
export function anchorBox(rect, w, h) {
  if (!w || !h || (Math.abs(rect.width - w) < 1 && Math.abs(rect.height - h) < 1)) return { left: rect.left, top: rect.top, width: rect.width };
  return { left: rect.left + (rect.width - w) / 2, top: rect.top + (rect.height - h) / 2, width: w };
}

/**
 * 卡的位置，相对挂载的那一层的内边界（边框以内）：左边对着芯片、左右不出那一层的内边距，底边落在芯片上沿之上 gap，
 * 生长的原点对着芯片的中线（离卡的两边至少 inset）；上面放不下时限高（卡里面自己滚），再矮也留 minH。
 * layer：那一层的 { left, right, bottom, borderL, borderR, borderB, padL, padR }（矩形是视口坐标）；box：anchorBox 的结果。
 * 回 { left, bottom, width, ox, maxH }。
 */
export function placePop(layer, box, { gap = 8, maxW = 336, maxH = 440, margin = 12, minH = 140, inset = 14 } = {}) {
  const edgeL = layer.left + layer.borderL, edgeB = layer.bottom - layer.borderB;
  const minX = edgeL + layer.padL, maxX = layer.right - layer.borderR - layer.padR;
  const width = Math.max(0, Math.min(maxW, maxX - minX));
  const x = Math.max(minX, Math.min(box.left, maxX - width));
  return {
    left: x - edgeL, bottom: edgeB - box.top + gap, width,
    ox: Math.max(inset, Math.min(width - inset, box.left + box.width / 2 - x)),
    maxH: Math.max(minH, Math.min(maxH, box.top - gap - margin)),
  };
}
