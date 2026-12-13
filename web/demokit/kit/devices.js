// 舞台尺寸（CSS 像素）。电脑那档是维护者常用的窗口（150% 缩放下约 1081×704），手机那档是他的手机视口。
export const DEVICES = {
  phone: { id: 'phone', label: '手机', w: 393, h: 852, dpr: 3, mobile: true },
  tablet: { id: 'tablet', label: '平板', w: 820, h: 1180, dpr: 2, mobile: true },
  desktop: { id: 'desktop', label: '电脑', w: 1081, h: 704, dpr: 1.5, mobile: false },
};

export function devicesOf(config) {
  const list = config.devices || ['desktop', 'phone'];
  return list.map((d) => (typeof d === 'string' ? DEVICES[d] : { dpr: 2, mobile: false, ...d })).filter(Boolean);
}

export const variantsOf = (config) => (config.variants?.length ? config.variants : [{ id: 'main', label: '样稿' }]);
export const themesOf = (config) => (config.themes === false ? [] : config.themes || ['dark', 'light']);
export function paramDefaults(config) {
  const out = {};
  for (const p of config.params || []) if (p.id) out[p.id] = p.value;
  return out;
}
