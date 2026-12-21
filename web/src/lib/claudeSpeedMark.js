// Claude 页的速度记号：官方图标字体 Anthropicons 里的 Lightning——描边、圆角，和这一页别的图标是同一套。
// Fast 一枚；Ultrafast 两枚前后错开叠放，前一枚把后一枚被挡住的部分抠掉。Standard 不画。
// 另外三页（Codex、dimensio、Antigravity）各有自己的图形，仍用 lib/speedTier.js 的 speedSvg。
//
// 用字形的轮廓画（U+E098，opsz 16、wght 430，摆进 20×20），不用字体里的字符：
// 叠放要按前一枚的外形去抠后一枚，字符做不了遮罩；两档用同一种画法，粗细才对得上。
const OUTER = 'M12.13 3.93 11.33 7.63Q11.4 7.35 11.22 7.13Q11.04 6.91 10.76 6.91H15.28Q15.75 6.91 16.13 7.15Q16.51 7.4 16.69 7.78Q16.89 8.17 16.86 8.62Q16.83 9.07 16.55 9.44L10.73 17.36Q10.36 17.85 9.81 17.97Q9.26 18.1 8.79 17.87Q8.3 17.65 8.02 17.16Q7.74 16.68 7.87 16.07L8.67 12.37Q8.6 12.65 8.78 12.87Q8.96 13.09 9.26 13.09H4.74Q4.25 13.09 3.87 12.85Q3.49 12.6 3.31 12.22Q3.11 11.83 3.14 11.38Q3.17 10.93 3.45 10.56L9.27 2.64Q9.64 2.15 10.19 2.03Q10.74 1.9 11.21 2.13Q11.7 2.35 11.98 2.84Q12.26 3.32 12.13 3.93Z';
const INNER = 'M10.97 3.67Q11 3.47 10.91 3.36Q10.82 3.25 10.73 3.21Q10.65 3.18 10.51 3.19Q10.37 3.2 10.25 3.36L4.41 11.26Q4.26 11.46 4.37 11.69Q4.48 11.91 4.74 11.91H9.26Q9.54 11.91 9.72 12.13Q9.9 12.35 9.83 12.63L9.03 16.33Q9 16.53 9.09 16.64Q9.18 16.75 9.27 16.79Q9.35 16.82 9.49 16.81Q9.63 16.8 9.75 16.64L15.59 8.74Q15.74 8.54 15.63 8.31Q15.52 8.09 15.28 8.09H10.76Q10.46 8.09 10.28 7.87Q10.1 7.65 10.17 7.37Z';

// 每一笔都带 class="ln" 和一圈同色描边：放在深底浅字、亮底深字上要的粗细不一样，调用方用 CSS 改 .ln 的 stroke-width 就行
const line = (width, transform = '') => `<path class="ln" d="${OUTER}${INNER}"${transform ? ` transform="${transform}"` : ''} fill="currentColor" fill-rule="evenodd" stroke="currentColor" stroke-width="${width}" stroke-linejoin="round"/>`;

// 两枚各缩到 0.82、沿斜向错开（后一枚左下、前一枚右上）；缩小后线变细，描边补回一枚时的粗细。
// 抠缝 = 前一枚的外形向外扩 1.2。视窗取中间的 17.5：同样的盒子里画得比一枚大一号，两枚才和旁边那一枚差不多高
const SCALE = 0.82, DX = 2.5, DY = 1.5;
const at = (x, y) => `translate(${x} ${y}) scale(${SCALE}) translate(-10 -10)`;
let seq = 0;

/** 这一档的记号（内联 SVG 字符串，{@html} 用；按 currentColor 上色）。Standard 回空串。 */
export function claudeSpeedMark(tier) {
  if (tier === 'fast') return `<svg class="spd" viewBox="0 0 20 20" aria-hidden="true">${line(0)}</svg>`;
  if (tier !== 'ultrafast') return '';
  const id = 'cl-spd-' + ++seq, back = at(10 - DX, 10 + DY), front = at(10 + DX, 10 - DY);
  return `<svg class="spd two" viewBox="1.25 1.25 17.5 17.5" aria-hidden="true"><defs><mask id="${id}" maskUnits="userSpaceOnUse" x="-5" y="-5" width="30" height="30">`
    + `<rect x="-5" y="-5" width="30" height="30" fill="#fff"/><path d="${OUTER}" transform="${front}" fill="#000" stroke="#000" stroke-width="2.4" stroke-linejoin="round"/></mask></defs>`
    + `<g mask="url(#${id})">${line(0.28, back)}</g>${line(0.28, front)}</svg>`;
}
