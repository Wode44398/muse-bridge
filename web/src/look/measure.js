// 量一段字有多宽（px）。桥面上的名字、引出线要在画之前就知道放不放得下。没有画布的地方（服务端渲染、测试）按字数估
const seen = new Map();
let cv;
const FACE = '"Anthropic Sans", "PingFang SC", "Microsoft YaHei UI", sans-serif';
export function textWidth(s, size = 13, weight = 400) {
  const k = size + '|' + weight + '|' + s;
  if (seen.has(k)) return seen.get(k);
  if (cv === undefined) cv = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  let w;
  if (cv) { cv.font = `${weight} ${size}px ${FACE}`; w = cv.measureText(s).width; }
  else w = [...String(s)].reduce((n, c) => n + (c > '⺀' ? size : size * .55), 0);
  if (seen.size > 2000) seen.clear();   // 名字和时刻会一直换，不无限攒
  seen.set(k, w);
  return w;
}
// 网页字体晚到时宽度会变
if (typeof document !== 'undefined') document.fonts?.addEventListener?.('loadingdone', () => seen.clear());
