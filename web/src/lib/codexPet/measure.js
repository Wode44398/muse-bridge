// 从精灵图现量吉祥物的几样尺寸（不存表：官方更新素材后自动跟上）。
//   box   第 0 格（待机正脸）不透明部分的包围盒 [x0, y0, x1, y1]（格内像素），用来定身高、身宽、脚底离格子底多远；
//   feet  每格脚底比第 0 格高多少（格内像素，正数 = 这格自己画了离地，比如跳跃和开心那两行）；
//         真跳起来时引擎要扣掉它，不然会「跳两遍」；
//   accent 身上最多的那种饱和色（小心心、星星用它）。
// 精灵图是 blob URL（lib/codex/assets.js 带鉴权取回来的），同源，画布读得了像素。读不了就回 null，引擎用默认值。

import { CELL_W, CELL_H } from './frames.js';

const cache = new Map();   // url -> Promise<meta|null>

const ALPHA = 24;

function cellBottom(data, W, col, row) {
  const x0 = col * CELL_W, y0 = row * CELL_H;
  for (let y = CELL_H - 1; y >= 0; y--) {
    const base = ((y0 + y) * W + x0) * 4 + 3;
    for (let x = 0; x < CELL_W; x++) if (data[base + x * 4] > ALPHA) return y + 1;
  }
  return 0;
}

function cellBox(data, W) {
  let x0 = CELL_W, y0 = CELL_H, x1 = 0, y1 = 0;
  for (let y = 0; y < CELL_H; y++) {
    for (let x = 0; x < CELL_W; x++) {
      if (data[(y * W + x) * 4 + 3] <= ALPHA) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return x1 > x0 ? [x0, y0, x1 + 1, y1 + 1] : null;
}

function accentOf(data, W) {
  const count = new Map();
  for (let y = 0; y < CELL_H; y += 2) {
    for (let x = 0; x < CELL_W; x += 2) {
      const i = (y * W + x) * 4;
      if (data[i + 3] < 200) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx < 77 || (mx - mn) / mx < 0.3) continue;
      const k = ((r / 24) | 0) * 4096 + ((g / 24) | 0) * 64 + ((b / 24) | 0);
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  let best = -1, n = 0;
  for (const [k, c] of count) if (c > n) { n = c; best = k; }
  if (best < 0) return '';
  const q = (v) => Math.min(255, v * 24 + 12).toString(16).padStart(2, '0');
  return '#' + q(best >> 12) + q((best >> 6) & 63) + q(best & 63);
}

function load(url) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = url;
  });
}

/** url → { box, feet[行][列], accent } 或 null。同一张图只量一次。 */
export function measureSheet(url) {
  if (!url) return Promise.resolve(null);
  if (!cache.has(url)) {
    cache.set(url, (async () => {
      const img = await load(url);
      const W = img.naturalWidth, H = img.naturalHeight;
      const cols = Math.round(W / CELL_W), rows = Math.round(H / CELL_H);
      if (cols < 8 || rows < 9) return null;
      const cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, W, H).data;
      const box = cellBox(data, W);
      if (!box) return null;
      const ground = cellBottom(data, W, 0, 0);
      const feet = [];
      for (let r = 0; r < rows; r++) {
        const row = [];
        for (let c = 0; c < cols; c++) {
          const b = cellBottom(data, W, c, r);
          row.push(b ? ground - b : 0);
        }
        feet.push(row);
      }
      return { box, feet, accent: accentOf(data, W) };
    })().catch(() => null));
  }
  return cache.get(url);
}
