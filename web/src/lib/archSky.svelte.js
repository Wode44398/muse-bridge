// 在主页上按住月尘的桥拱、顺着拱拖，亲手定天色：左拱脚全亮，右拱脚全黑，中间是黄昏的某一刻。松手就停在那里，下次打开还在。
// 手势在 lib/archDrag.js，桥拱在屏幕的哪里由 lib/moondustArch.js 算；Home.svelte 与 DesktopHome.svelte 共用这一份。
//
// 定住的天色和「跟着时间变化」走的是同一条路：lib/wpClock.js 的 skyHeld / heldSky 说此刻天色归谁管，主页照着送。规矩：
//   - 一动手就关掉跟随系统、跟着时间（同手动切明暗）；天色过半，全局明暗跟着换；
//   - 之后从别处换了明暗、在设置里选了外观（哪怕还是这一侧）、又打开那两种自动，定住的天色作废，照常把黄昏 / 黎明演到头；
//   - 拖到两头等于没有定住，就是平常的浅色 / 深色。
// 只存本机（键 bridge-wpsky），同「跟着时间变化」。
import { ui, prefs, setTheme, manualTheme, themePick } from './state.svelte.js';
import { wp, wpDualActive } from './wallpaper.svelte.js';
import { watchArchDrag } from './archDrag.js';

const KEY = 'bridge-wpsky';
const EDGE = 0.01;                  // 离两头这么近就算到头
const HYST = 0.03;                  // 拖着在正中来回晃时，明暗不跟着来回换
const darkNow = () => ui.theme === 'dark';

function read() {
  try { const v = parseFloat(localStorage.getItem(KEY)); return v > 0 && v < 1 ? v : null; } catch { return null; }
}
function write(v) {
  try { if (v == null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, v.toFixed(3)); } catch {}
}

export const arch = $state({ t: read(), dragging: false });

/** 桥拱调天色能不能用：两个主题槽都是月尘（只占一个槽时，天色过半会换成另一张壁纸） */
export const archUsable = () => wpDualActive() && wp.light === 'moondust';
/** 天色此刻是不是定在某一处 */
export const archOnSky = () => arch.t != null && archUsable() && (arch.dragging || (arch.t > 0.5) === darkNow());
export function clearArchSky() { arch.t = null; write(null); }

let picks = themePick.n;          // 已经处理过的「手动选外观」次数；自己动手那一次不算
if (typeof window !== 'undefined') {
  $effect.root(() => {
    $effect(() => {
      const picked = themePick.n !== picks; picks = themePick.n;
      if (arch.t != null && !arch.dragging && (picked || prefs.followSys || prefs.wpClock)) clearArchSky();
    });
    $effect(() => {
      if (arch.t == null || arch.dragging || (arch.t > 0.5) === darkNow()) return;
      // 别处换了明暗：作废。另一扇窗刚拖过的话，明暗先到、天色后到，存档里已经是对得上的新值，接过来而不是删掉
      const v = read();
      if (v != null && (v > 0.5) === darkNow()) arch.t = v; else clearArchSky();
    });
  });
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY || arch.dragging) return;
    arch.t = read();
    if (arch.t != null) setTheme(arch.t > 0.5 ? 'dark' : 'light');
  });
}

/**
 * 挂到主页根元素上。
 * @param {{ enabled: () => boolean, now: () => number, paint: (t: number) => void, side: (slot: 'light' | 'dark') => void }} o
 *   now：壁纸此刻的天色；paint：把天色摆到 arch.t；side：主页的图标、玻璃换到这一侧（重复调用同一侧要无害）
 */
export function bindArchSky(root, { enabled, now, paint, side }) {
  let cur = null;
  return watchArchDrag(root, {
    enabled: () => archUsable() && enabled(),
    start() {
      const t = now();
      cur = null;
      arch.t = t; arch.dragging = true;
      manualTheme(); picks = themePick.n;
      return t;
    },
    move(t) {
      arch.t = t;
      paint(t);
      const was = cur ?? (darkNow() ? 'dark' : 'light');
      const s = t > 0.5 + HYST ? 'dark' : t < 0.5 - HYST ? 'light' : was;
      if (s === cur) return;
      cur = s;
      setTheme(s);
      side(s);
    },
    end(t) {
      // 停在正中那一小段里时，往明暗已经在的那一侧靠一点，存档才对得上
      const v = cur === 'dark' ? Math.max(t, 0.505) : Math.min(t, 0.495);
      arch.dragging = false;
      if (v <= EDGE || v >= 1 - EDGE) { clearArchSky(); return; }
      arch.t = v; write(v);
    },
  });
}
