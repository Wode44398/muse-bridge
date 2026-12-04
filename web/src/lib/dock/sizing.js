// 侧边工作区（侧列形态）的宽度规则：四个分页（Claude / Codex / Antigravity / dimensio）同一套。
// 外壳 Workbench 自己管宽度时用它；dimensio 的宽度归它自己的 App 管，也照这里的数抄一份
// （harness/web/src/App.svelte 的分栏把手，改这里要同步改那边）。
//
// 「这一行」= 工作区所在的那一横排：对话 + 工作区，外加 aside（这一行里别的常驻列，例如 Codex 的线程列表）。
// 左侧栏不在这一行里的分页（Claude / Antigravity）aside = 0。

// 给对话留的最窄宽度：折叠屏展开 / 竖屏平板（medium）横向本就紧，留 300；桌面留 360
export const chatMin = (mid) => (mid ? 300 : 360);
// 工作区左右内边距（6 + 8，见 Workbench.svelte 的 .wb-wide）、并排时每列最窄（= tiles.js 的 MIN_W）、列间缝
export const DOCK_PAD = 14;
export const COL_MIN = 269;
export const COL_GAP = 8;
// 并排 n 列时工作区最窄多宽：一列 = medium 300 / 桌面 360；两列 560，三列 837……
export const spanNeed = (n, mid = false) => (n <= 1 ? (mid ? 300 : 360) : n * COL_MIN + (n - 1) * COL_GAP + DOCK_PAD);
export const dockMin = (two, mid) => spanNeed(two ? 2 : 1, mid);
// 并排要这一行还剩得下对话 360 + 余量 100：两列 = 这一行扣掉 aside ≥ 1020，三列 ≥ 1297
export const ROW_SPARE = 460;
export const TWO_ROW_MIN = spanNeed(2) + ROW_SPARE;
// 这一行最多并排几列
export function maxSpan(hostW, aside = 0) {
  let n = 1;
  while (n < 6 && spanNeed(n + 1) + ROW_SPARE <= hostW - aside) n++;
  return n;
}
export const twoFits = (hostW, aside = 0) => maxSpan(hostW, aside) >= 2;
// 并排 n 列还差多少宽（放不下时告诉用的人）
export const rowLack = (n, hostW, aside = 0) => Math.max(0, Math.ceil(spanNeed(n) + ROW_SPARE - (hostW - aside)));

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// 并排三列及以上时，默认给每列留的宽度（下限 269 太挤：终端、浏览器要有地方）
export const COL_COMFY = 320;
// 没拖过把手时的默认宽度
export function defaultWidth({ hostW, span = 1, mid = false, overlay = false }) {
  if (overlay) return clamp(hostW * 0.62, 360, 640);
  if (span >= 3) return Math.max(clamp(hostW * 0.62, 640, 1180), span * COL_COMFY + (span - 1) * COL_GAP + DOCK_PAD);
  if (span >= 2) return clamp(hostW * 0.62, 640, 1180);
  return mid ? clamp(hostW * 0.52, 320, 560) : clamp(hostW * 0.44, 400, 760);
}

// 左缘把手拖动时的上下限（px）。reserve = 这一行里要留给别人的宽度（aside + 对话下限）；
// overlay（分屏的窄格里盖在正文上）只给正文露 48px 的边。span = 此刻并排几列（two 是旧叫法）。
export function dragBounds({ hostW, two = false, span = two ? 2 : 1, mid = false, overlay = false, reserve = 0 }) {
  const lo = overlay ? 360 : spanNeed(span, mid);
  const hi = overlay ? hostW - 48 : hostW - reserve;
  return { lo, hi: Math.max(lo, hi) };
}

// 工作区此刻该多宽：拖出来的宽度（没拖过用默认）钳进上下限。盖在正文上时窄格里再窄也给正文留 48px。
export function fitWidth({ want = null, hostW, span = 1, mid = false, overlay = false, reserve = 0 }) {
  const w = want ?? defaultWidth({ hostW, span, mid, overlay });
  if (overlay) { const hi = Math.max(0, hostW - 48); return Math.round(clamp(w, Math.min(360, hi), hi)); }
  const { lo, hi } = dragBounds({ hostW, span, mid, reserve });
  return Math.round(clamp(w, lo, hi));
}
