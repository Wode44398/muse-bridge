// 明暗通用壁纸（一张管两个主题：月桥、弦渡、月尘）在宿主这边的那一半。Home.svelte 与 DesktopHome.svelte 共用。
// 壁纸页的接口见 public/wallpaper/moonbridge.js / moondust.js / xiandu.js 开头；它和流光一样是一个 iframe，流光那套（取帧、降帧、开机推镜）照旧适用，
// 这里只管它多出来的几件事：挂上时是明是暗、换主题时让它自己演、视差的输入、跟着时间变化时把天色摆到位。
//
// 换主题的编排（两个主题槽都是它时）：
//   点下去 → 全局明暗立刻换（别的分页、存储都按新主题）→ 壁纸开始演黄昏 / 黎明（约 3 秒）
//   → 天色过半的那一刻（约一半处）主页的图标、标题、玻璃才换成另一套（commit）。
//   半路再点一次：壁纸从当前画面带着速度掉头；还没过半就不用换图标。
// 只有一个槽是它时，它就是那个主题下的一张普通动态壁纸，换主题照旧走柔光波换壁纸。
//
// 跟着时间变化（lib/wpClock.js 开着时）：天色不演，直接摆在这会儿该在的地方（壁纸页的 setSky），隔一会儿对一次；
// 过半时主页照旧换图标。刚打开开关、隔了很久才回到主页这种离得远的情况，壁纸页自己演过去。
import { watchTilt } from './tilt.js';

// 壁纸页挂上时来取：这一刻该是明还是暗（第一帧就对）。由挂着壁纸的主页登记。
let themeNow = () => 'light';
if (typeof window !== 'undefined') window.__wpTheme = () => themeNow();
export function wpThemeSource(fn) { themeNow = fn; }
// 同上，跟着时间变化时壁纸页还会来取这会儿的天色（{ t, up }；没开就是 null），第一帧就落在半路上该在的地方。由 lib/wpClock.js 登记。
let skyNow = () => null;
if (typeof window !== 'undefined') window.__wpSky = () => skyNow();
export function wpSkySource(fn) { skyNow = fn; }

// 壁纸页挂出来的接口：通用名 dualWallpaper（弦渡、月尘起），月桥沿用它自己的名字 moonbridge
const apiOf = (el) => { try { const w = el?.contentWindow; return w?.dualWallpaper || w?.moonbridge || null; } catch { return null; } };
/** 这个 iframe 里的壁纸页起来了没有（没起来就别等它演，直接换） */
export const dualReady = (el) => !!apiOf(el);
/** 壁纸页此刻的天色（0 昼 … 1 夜；正演着黄昏时是半路的值）。没起来或没有这一项是 null */
export const dualProgress = (el) => { const v = apiOf(el)?.progress; return typeof v === 'number' ? v : null; };

/**
 * 换场控制器。commit(slot)：把主页的图标、玻璃换到 slot（调用方实现，重复调用同一个 slot 要无害）。
 */
export function createDusk(commit) {
  let timer = 0, target = null, unbind = () => {};
  const done = (slot) => {
    clearTimeout(timer); timer = 0;
    if (target !== slot) return;
    target = null;
    commit(slot);
  };
  return {
    /** 壁纸页（重新）挂上：接住「天色过半」 */
    bind(el) {
      unbind();
      let w; try { w = el?.contentWindow; } catch {}
      if (!w) return;
      const cb = (dark) => done(dark ? 'dark' : 'light');
      w.onthemecross = cb;
      unbind = () => { try { if (w.onthemecross === cb) w.onthemecross = null; } catch {} unbind = () => {}; };
    },
    /** 开演：壁纸朝 slot 走，过半时 commit(slot)。返回 false = 壁纸页没起来，调用方自己直接换 */
    go(el, slot) {
      const m = apiOf(el);
      if (!m) return false;
      target = slot;
      m.setTheme(slot);
      // 已经在那一侧（半路掉头回来、还没过半）：没有「过半」可等，当场落定
      if (m.dark === (slot === 'dark')) { done(slot); return true; }
      // 壁纸页被降帧 / 标签页在后台时过半的回调会迟到：兜底，别把图标晾在旧主题上
      clearTimeout(timer);
      timer = setTimeout(() => done(slot), 2400);
      return true;
    },
    /**
     * 跟着时间：把天色摆到 sky（{ t, up }，lib/dayClock.js 的 skyAt）。离得近壁纸直接落过去，离得远它自己演过去，过半时 commit(slot)；
     * instant = 不演（主页刚露面、壁纸页刚挂上），这时不 commit，调用方自己换。
     * 返回 false = 壁纸页没起来、或这张壁纸没有这个接口：调用方按平常换主题的路走（到点照常演一遍）。
     */
    sky(el, sky, slot, o = {}) {
      const m = apiOf(el);
      if (!m || typeof m.setSky !== 'function') return false;
      clearTimeout(timer); timer = 0; target = null;
      m.setSky(sky.t, { up: sky.up, instant: !!o.instant });
      if (o.instant) return true;
      target = slot;
      if (m.dark === (slot === 'dark')) { done(slot); return true; }
      timer = setTimeout(() => done(slot), 2400);
      return true;
    },
    /** 直接落到位，不演（主页不在眼前时换的主题、壁纸页刚挂上） */
    snap(el, slot) {
      clearTimeout(timer); timer = 0; target = null;
      const m = apiOf(el);
      if (m) m.setTheme(slot, { instant: true });
    },
    /** 正在等「过半」的那个目标（没有就是 null） */
    get pending() { return target; },
    stop() { clearTimeout(timer); timer = 0; target = null; unbind(); },
  };
}

/**
 * 视差：on 时把指针 / 陀螺仪的偏移送进壁纸页，amp 是设置里「景深运动幅度」的 0..1（默认 0.55 = 样稿里的幅度）。
 * 返回停止函数。getEl 每次现取，iframe 重载后不用重挂。
 */
export function dualParallax(getEl, on, amp = 0.55) {
  const m = apiOf(getEl());
  if (m) m.setParallax(on, amp / 0.55);
  if (!on) return () => {};
  return watchTilt((x, y) => { const a = apiOf(getEl()); if (a) a.tilt(x, y); });
}
