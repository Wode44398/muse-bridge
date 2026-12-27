// 「跟着时间变化」：两个主题槽是同一张明暗通用的壁纸（月桥、弦渡、月尘）时，明暗可以不用手动换——
// 白天是白天、夜里是夜里，清晨和傍晚各用两个多小时慢慢过渡（时间表见 lib/dayClock.js）。
//
// 分工：
//   这里        开关（prefs.wpClock，只存本机）、按钟点定全局明暗（天色过半的那一刻换，别的分页也跟着换）；
//   主页        Home / DesktopHome 每 20 秒把这会儿的天色送进壁纸页（lib/dualWallpaper.js 的 dusk.sky），过半时换图标；
//   壁纸页      setSky(t, { up })：把画面摆在昼夜之间的那一处。
//
// 它和「跟随系统明暗」只能开一个；手动换一次明暗（点 THE BRIDGE、外观页选明暗）就关掉，同「跟随系统」（state.svelte.js 的 manualTheme）。
// 壁纸不是明暗通用的那几张时开关不起作用（设置页那时也不显示它），存着的值留着，换回来接着用。
import { prefs, savePrefs, setTheme, ui } from './state.svelte.js';
import { wpDualActive } from './wallpaper.svelte.js';
import { wpSkySource } from './dualWallpaper.js';
import { skyAt } from './dayClock.js';
import { arch, archOnSky, clearArchSky } from './archSky.svelte.js';

/** 这会儿明暗是不是由时间说了算 */
export const clockOn = () => !!prefs.wpClock && wpDualActive();
/** 天色此刻是不是停在某一处、不由明暗说了算：跟着时间，或者在主页上按住桥拱定住的（lib/archSky.svelte.js） */
export const skyHeld = () => archOnSky() || clockOn();
/** 停在哪：{ t, up }；没有就是 null */
/** 天色归谁管、停在哪，变了就不同：主页拿它当依赖，一变就重送（钟点自己走的那一份由主页每 20 秒对一次，不算在里面） */
export const skyKey = () => (arch.dragging ? 'drag' : archOnSky() ? 'arch' + arch.t : clockOn() ? 'clock' : '');
export const heldSky = () => (archOnSky() ? { t: arch.t, up: true } : clockOn() ? skyAt() : null);

// 留一个记号给下次开机：index.html / quick.html / solo.html 开头的早绑定脚本在界面起来之前就要定明暗，
// 它只认这一个键（'1' = 按钟点定），不用知道哪几张壁纸是明暗通用的。过半的钟点在那边抄了一份（6:15、18:18）。
function flag(on) {
  const v = on ? '1' : '';
  try { if ((localStorage.getItem('bridge-wpclock') || '') !== v) localStorage.setItem('bridge-wpclock', v); } catch {}
}

/** 按这会儿的钟点对一次全局明暗（到点了才会真的换）。不关「跟着时间」，所以走 setTheme 而不是 pickTheme */
export function applyClock() {
  const on = clockOn();
  flag(on);
  if (!on) return;
  const want = skyAt().dark ? 'dark' : 'light';
  if (ui.theme !== want) setTheme(want);
}

export function setWpClock(on) {
  prefs.wpClock = !!on;
  if (on) { prefs.followSys = false; clearArchSky(); }
  savePrefs();
  applyClock();
}

// 壁纸页挂上时来取这会儿的天色，第一帧就落在该在的地方
wpSkySource(heldSky);

if (typeof window !== 'undefined') {
  // 主页不在眼前时（人在别的分页里）也要到点换明暗；主页在眼前时它自己对得更勤
  setInterval(applyClock, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) applyClock(); });
  applyClock();
}
