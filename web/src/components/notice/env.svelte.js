// 通知卡与提示胶囊共用的环境：明暗；背后能不能虚化。
// 手机主页的原生壁纸垫在 WebView 底下（lib/nativeHome，<html class="nh-home">）时网页采不到背后，
// 只有「月尘」走这条路：拿它的定格图垫在玻璃里，图没到之前底补到全实。
import stillLight from '../../visuals/wallpapers/moondust-light.jpg';
import stillDark from '../../visuals/wallpapers/moondust-dark.jpg';

const root = typeof document !== 'undefined' ? document.documentElement : null;
const readDark = () => root?.dataset.theme !== 'light';
const readNative = () => !!root?.classList.contains('nh-home');

// plain：这台机器带不动透镜滤镜，改用普通磨砂（这次打开期间有效，见 meter）
export const env = $state({ dark: readDark(), native: readNative(), still: null, plain: false });

// 动的时候数帧：六十帧里过半慢于 21 毫秒就算带不动。只影响之后新挂上的玻璃，动画途中不换材质
let frames = 0, slow = 0;
export function meter(dt) {
  if (env.plain || document.hidden) return;
  frames++; if (dt > 0.021) slow++;
  if (frames < 60) return;
  if (slow > 30) env.plain = true;
  frames = slow = 0;
}

const loaded = new Map();
function still() {
  if (!env.native) return;
  const url = env.dark ? stillDark : stillLight;
  if (loaded.has(url)) { env.still = loaded.get(url); return; }
  env.still = null;
  const img = new Image();
  img.src = url;
  img.decode().then(() => { loaded.set(url, { url, img }); if ((env.dark ? stillDark : stillLight) === url) env.still = loaded.get(url); }, () => {});
}
if (root && typeof MutationObserver !== 'undefined') {
  new MutationObserver(() => {
    const d = readDark(), n = readNative();
    if (d === env.dark && n === env.native) return;
    env.dark = d; env.native = n; still();
  }).observe(root, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  still();
}
