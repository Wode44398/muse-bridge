// 这几屏用到的线稿图标（24 网格、1.6 描边，同设置页 settingsIcons 那套画法）。
import { SI } from '../settingsIcons.js';

const PATHS = {
  scan: SI.scan,
  back: '<path d="M15 5.5 8.5 12l6.5 6.5"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
};
export const icon = (name, size = 20) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
