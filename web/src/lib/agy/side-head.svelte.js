// agy 侧栏左上角的小件：官方图标原件、页面级快捷键要拉开搜索时的信号、把标对齐字标基线的 action。
// 设计稿：bridge build/bridge前端设计/agy-sidebar-head-demo。
import { BM_FOOT } from './bridge-mark.js';

// Material Symbols Rounded 300 的 SVG 原件（取自 Antigravity 客户端 language_server.exe 内嵌界面包的图标表），viewBox 0 -960 960 960
export const SIDE_ICON = {
  add: 'M450-450H250q-12.75,0-21.37-8.63T220-480.01t8.62-21.37T250-510H450V-710q0-12.75 8.63-21.37T480.01-740t21.37,8.62T510-710v200H710q12.75,0 21.37,8.63T740-479.99t-8.62,21.37T710-450H510v200q0,12.75-8.63,21.37T479.99-220t-21.37-8.62T450-250V-450Z',
  search: 'M380.77-335.39q-102.46,0-173.54-71.08T136.16-580t71.08-173.54t173.54-71.08t173.54,71.08T625.38-580q0,42.85-14.38,81.85t-38.38,67.85L802.77-200.15q8.31,8.31 8.5,20.88T802.77-158t-21.08,8.69T760.62-158L530.46-388.16q-30,24.77-69,38.77t-80.69,14Zm0-60q77.31,0 130.96-53.65T565.39-580T511.73-710.96T380.77-764.62T249.81-710.96T196.15-580t53.65,130.96t130.96,53.65Z',
  close: 'M480-437.85L277.08-234.92q-8.31,8.31-20.88,8.5t-21.27-8.5T226.23-256t8.69-21.08L437.85-480L234.92-682.92q-8.31-8.31-8.5-20.88t8.5-21.27T256-733.77t21.08,8.69L480-522.15L682.92-725.08q8.31-8.31 20.88-8.5t21.27,8.5T733.77-704t-8.69,21.08L522.15-480L725.08-277.08q8.31,8.31 8.5,20.88t-8.5,21.27T704-226.23t-21.08-8.69L480-437.85Z',
};
// 官方单色拱形标（Antigravity 客户端里的 Rz，viewBox 0 0 180 180）
export const AGY_ARCH = 'M144.248 149.062C151.748 154.688 162.998 150.938 152.685 140.625C121.748 110.625 128.31 28.125 89.8727 28.125C51.4352 28.125 57.9977 110.625 27.0602 140.625C15.8102 151.875 27.9977 154.688 35.4977 149.062C64.5602 129.375 62.6852 94.6875 89.8727 94.6875C117.06 94.6875 115.185 129.375 144.248 149.062Z';

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
export const KBD_SEARCH = IS_MAC ? '⌘K' : 'Ctrl K';
export const KBD_SIDE = IS_MAC ? '⌘B' : 'Ctrl B';

// 页面级 Ctrl K：AgyPage 先把侧栏 / 抽屉拉开，再打这个信号；侧栏挂载时 0.8 秒内的信号也认（抽屉是现挂的）
export const sideSearch = $state({ at: 0 });
export const requestSideSearch = () => { sideSearch.at = Date.now(); };

/**
 * 把标对齐字标基线：参数 { mark: 图标元素, word: 字标元素, foot: 图标最低点（0–1，按图标高度）, over: 下探像素 }。
 * 量出差值写到 translate 上；字体载入、尺寸变化时重算。
 */
export function baselineAlign(node, opts) {
  let o = opts;
  const run = () => {
    const mark = o?.mark?.(node), word = o?.word?.(node);
    if (!mark || !word) return;
    mark.style.translate = '';
    const z = document.createElement('span');
    z.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    word.appendChild(z);
    const base = z.getBoundingClientRect().top;
    z.remove();
    const r = mark.getBoundingClientRect();
    if (!r.height) return;
    const css = parseFloat(getComputedStyle(mark).height) || r.height;
    const k = r.height / css;
    const dy = (base + (o.over || 0) * k - (r.top + (o.foot ?? BM_FOOT) * r.height)) / k;
    mark.style.translate = `0 ${dy.toFixed(2)}px`;
  };
  const ro = new ResizeObserver(() => run());
  ro.observe(node);
  run();
  document.fonts?.ready?.then(run).catch(() => {});
  return {
    update(n) { o = n; run(); },
    destroy() { ro.disconnect(); },
  };
}
