// 液态皮肤穿的贴图：32 高圆钮玻璃（与 visuals/glass.css 的 --ov-ios27-nav32-* 同一组图），每档屏幕缩放一张。
// 按当前 devicePixelRatio 取最接近的那一档（同 image-set 的挑法），解码好再交出去。
import d100 from '../../visuals/ios27/nav32-dark-100.png';
import d125 from '../../visuals/ios27/nav32-dark-125.png';
import d150 from '../../visuals/ios27/nav32-dark-150.png';
import d175 from '../../visuals/ios27/nav32-dark-175.png';
import d200 from '../../visuals/ios27/nav32-dark-200.png';
import d250 from '../../visuals/ios27/nav32-dark-250.png';
import d300 from '../../visuals/ios27/nav32-dark-300.png';
import l100 from '../../visuals/ios27/nav32-light-100.png';
import l125 from '../../visuals/ios27/nav32-light-125.png';
import l150 from '../../visuals/ios27/nav32-light-150.png';
import l175 from '../../visuals/ios27/nav32-light-175.png';
import l200 from '../../visuals/ios27/nav32-light-200.png';
import l250 from '../../visuals/ios27/nav32-light-250.png';
import l300 from '../../visuals/ios27/nav32-light-300.png';

// 32 高圆钮四周外扩 20（wsGlass.css 的 .wg-32.wg-o）：贴图 72 CSS 像素见方，圆钮半高 16
export const NAV32 = { css: 72, half: 16 };
const SETS = {
  dark: [[1, d100], [1.25, d125], [1.5, d150], [1.75, d175], [2, d200], [2.5, d250], [3, d300]],
  light: [[1, l100], [1.25, l125], [1.5, l150], [1.75, l175], [2, l200], [2.5, l250], [3, l300]],
};
const cache = new Map();
export function nav32Tex(dark, dpr = 1) {
  const set = SETS[dark ? 'dark' : 'light'];
  let best = set[0];
  for (const s of set) if (Math.abs(s[0] - dpr) < Math.abs(best[0] - dpr)) best = s;
  const url = best[1];
  if (!cache.has(url)) {
    const img = new Image();
    img.src = url;
    cache.set(url, img.decode().then(() => img, (e) => { cache.delete(url); throw e; }));
  }
  return cache.get(url);
}
