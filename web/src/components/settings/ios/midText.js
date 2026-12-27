/**
 * 地址太长时从中间省略：拆成 [可收缩的前段, 不收缩的末段]，前段放不下时由样式打省略号。
 * 几条线路往往只有子域名不同，公网地址又要靠末尾的域名认，所以两头都得留。
 */
export function splitMiddle(text, tail = 12) {
  const s = String(text || '');
  return s.length <= tail * 2 ? [s, ''] : [s.slice(0, -tail), s.slice(-tail)];
}
