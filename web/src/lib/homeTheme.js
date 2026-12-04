// 主页明暗换场（点 THE BRIDGE）：暗 A（流光 flux）⇄ 明 B（静态风景）。
//
// 【2026-09-26 重做】旧版是「整屏收成中间一个方块 → 停一拍 → 方块再放开 →（暗→明）粒子显影」，
// 暗→明全程 ~4 秒，且点下去的头一秒在后台建粒子点云、画面纹丝不动；明→暗是一块黑方块
// 收拢再撑开。脚手架比内容还长，这是「粗糙」的根子。
// 现在只做一件事：新主题从标题那一点以柔边圆波铺开，~1 秒，一个焦点（编排见 pageMorph.morphTheme）。
// 粒子显影仍保留在冷启动预载的慢路径里（那里屏幕本来就得空等）。
import { tick } from 'svelte';
import { ui, setHomeMode, toggleTheme } from './state.svelte.js';
import { wp, wpDef, wpDualActive } from './wallpaper.svelte.js';
import { morphTheme, morphPageTheme, homeWallpaperReady } from './pageMorph.js';
import { wallpaperBitmap } from './wallpaperBitmap.js';

// 目标壁纸先解码好：新画面拍快照那一刻图就得在，否则波前后面先是一片底色、图再「啪」地出现。
// 桌面壳的主页（DesktopHome）不用 <img>：壁纸层与 Dock 玻璃都吃 wallpaperBitmap 那份后台线程解好的位图，
// 这里提前把它解出来，点切换时两层直接上传 / 绘制，主线程不再解码。
const decoded = new Set();
function decodeWallpaper(mode) {
  const w = wpDef(wp[mode === 'B' ? 'light' : 'dark']);
  if (!w || w.dyn || !w.url) return Promise.resolve();
  if (document.documentElement.dataset.desktop === '1') return wallpaperBitmap(w.url).then(() => {}, () => {});
  if (decoded.has(w.url)) return Promise.resolve();
  return new Promise((res) => {
    const im = new Image();
    const ok = () => { decoded.add(w.url); res(); };
    im.onload = () => (im.decode ? im.decode().then(ok, ok) : ok());
    im.onerror = res;
    im.src = w.url;
  });
}

export function switchHomeTheme(originEl) {
  if (ui.themeTransition || ui.morphing) return;
  const next = ui.glassMode === 'A' ? 'B' : 'A';
  // 两个主题槽是同一张明暗通用的壁纸（月桥）：不换壁纸、不铺柔光波——主页让壁纸自己把黄昏 / 黎明演一遍，
  // 天色过半时再换图标（Home / DesktopHome 的 dusk，lib/dualWallpaper.js）。半路可以再点，所以不立换场标记。
  if (wpDualActive()) { setHomeMode(next); return; }
  ui.themeTransition = { dir: next === 'B' ? 'AtoB' : 'BtoA', phase: 'reveal' };
  const apply = async () => { setHomeMode(next); await tick(); await homeWallpaperReady(400); };
  morphTheme(originEl, apply, { prepare: () => decodeWallpaper(next), toLight: next === 'B' })
    .catch(() => setHomeMode(next))
    .finally(() => { ui.themeTransition = null; });
}

// 启动空闲后把另一套主题的静态壁纸先解码进缓存：第一次换场也不用等图
export function warmThemeWallpapers() {
  const other = ui.glassMode === 'A' ? 'B' : 'A';
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1200));
  idle(() => {
    decodeWallpaper(other).catch(() => {});
    // 桌面主页：GlassScene 的着色器也先编好（第一次暗→明时它才挂载，冷编译会卡 ~100ms + 上屏堵一帧）。
    // 动态 import：手机端不加载这块
    if (document.documentElement.dataset.desktop === '1') {
      import('../desktop/glass/glassShaders.js').then((m) => m.prewarmGlassShaders()).catch(() => {});
    }
  }, { timeout: 4000 });
}

// 分页里切明暗（Claude / Antigravity 页点标志）：从被点的那颗标志起柔边圆波（pageMorph.morphPageTheme）。
// 连点不拦：每一下都立刻换，上一段波直接落幕、新波从当前画面起。
export function switchPageTheme(originEl, opts = {}) {
  const toLight = ui.theme === 'dark';
  return morphPageTheme(originEl, async () => { toggleTheme(); await tick(); }, { ...opts, toLight }).catch(() => {});
}
