// 动态壁纸的微调参数清单（设置 › 外观 › 壁纸 里的「{名字}参数」）。状态、存取、送进壁纸页在 ../wallpaperTune.svelte.js。
//
// 一张壁纸要有参数面板：在这里加一条（键名 = 壁纸页 dualWallpaper.tune(o) 认的键），壁纸页挂出 tune(o)、挂上时先问 parent.__wpTune(id)。
// 默认值必须和壁纸页自己的默认值一样（月尘是 public/wallpaper/moondust.js 的 TUNE_DEF），schema.test.js 盯着：
// 两边不一样时，没调过的人第一帧用壁纸页的、之后被宿主送来的盖掉，画面会跳一下。
// 流光（flux）的参数是更早的一套（state.svelte.js 的 FLUX_*），没并进来。
//
// 每一项：key、label、min、max、step、def、unit（x 倍数 / m 米 / mps 米每秒 / pct 百分比 / '' 纯数，决定右边读数怎么写）。
// 每组：id、label、foot（组脚注，可省）、items。
import { t } from '../i18n.js';

export const WP_TUNE = {
  // 月尘（12-04 精修，样稿 Vault/bridge前端设计/moondust-diffusion-tyndall-demo）：颗粒怎么往外散、夜里缝光在液体里的样子
  moondust: [
    { id: 'dust', label: t('颗粒'), items: [
      { key: 'diffSpd', label: t('扩散快慢'), min: 0, max: 3, step: 0.05, def: 1, unit: 'x' },
      { key: 'diffLen', label: t('一程走多远'), min: 0, max: 14, step: 0.1, def: 4.2, unit: 'm' },
      { key: 'diffAxial', label: t('顺带朝镜头'), min: 0, max: 1, step: 0.01, def: 0.2, unit: 'pct' },
      { key: 'waterFlow', label: t('水面荡开'), min: 0, max: 0.5, step: 0.005, def: 0.16, unit: 'pct' },
      { key: 'swirl', label: t('旋涡强度'), min: 0, max: 0.6, step: 0.005, def: 0.32, unit: '' },
      { key: 'swirlScale', label: t('旋涡细密'), min: 1, max: 12, step: 0.1, def: 4.6, unit: '' },
      { key: 'swirlSpd', label: t('旋涡快慢'), min: 0, max: 3, step: 0.05, def: 1.3, unit: 'x' },
      { key: 'dustLit', label: t('悬尘受光'), min: 0, max: 3, step: 0.05, def: 1, unit: 'x' },
    ] },
    { id: 'night', label: t('夜里的光'), foot: t('这一组只在深色主题下看得到。'), items: [
      { key: 'tyn', label: t('光的总量'), min: 0, max: 3, step: 0.02, def: 0.4, unit: 'x' },
      { key: 'halo', label: t('拱圈柔光'), min: 0, max: 3, step: 0.02, def: 1, unit: 'x' },
      { key: 'core', label: t('拱洞月白'), min: 0, max: 2, step: 0.02, def: 0.3, unit: 'x' },
      { key: 'beam', label: t('光束'), min: 0, max: 3, step: 0.02, def: 1, unit: 'x' },
      { key: 'beamLen', label: t('光束长度'), min: 1, max: 12, step: 0.1, def: 6, unit: 'm' },
      { key: 'beamSpread', label: t('光束张开'), min: 0.05, max: 0.8, step: 0.01, def: 0.22, unit: '' },
      { key: 'mistFlow', label: t('雾纹流速'), min: 0, max: 3, step: 0.05, def: 0.9, unit: 'mps' },
      { key: 'mistContrast', label: t('雾纹浓淡'), min: 0, max: 1, step: 0.01, def: 0.95, unit: 'pct' },
      { key: 'mistScale', label: t('雾纹粗细'), min: 1.5, max: 15, step: 0.1, def: 3, unit: 'm' },
      { key: 'lightChroma', label: t('光的色散'), min: 0, max: 0.012, step: 0.0002, def: 0.004, unit: '' },
    ] },
  ],
};

/** 这张壁纸有没有参数面板 */
export const wpTunable = (id) => Object.prototype.hasOwnProperty.call(WP_TUNE, id);
/** 这张壁纸的全部参数（摊平） */
export const tuneItems = (id) => (wpTunable(id) ? WP_TUNE[id].flatMap((g) => g.items) : []);
/** 默认值 { key: def } */
export function tuneDefaults(id) {
  const o = {};
  for (const it of tuneItems(id)) o[it.key] = it.def;
  return o;
}

// 小数位数跟着步长走（0.05 → 2 位，0.0002 → 4 位）
const decimals = (step) => Math.max(0, Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
/** 落到步长上并钳进范围；坏值返回 null */
export function clampTune(it, v) {
  const n = Number(v);
  if (v === null || v === '' || !Number.isFinite(n)) return null;
  const s = it.step > 0 ? Math.round((n - it.min) / it.step) * it.step + it.min : n;
  return +Math.min(it.max, Math.max(it.min, s)).toFixed(decimals(it.step || 1));
}
/** 存下来的值 → 这张壁纸的完整参数（认识的键、钳过范围；没存、坏值用默认） */
export function normalizeTune(id, saved) {
  const o = tuneDefaults(id);
  if (saved && typeof saved === 'object') for (const it of tuneItems(id)) {
    const v = clampTune(it, saved[it.key]);
    if (v !== null) o[it.key] = v;
  }
  return o;
}
/** 右边的读数 */
export function fmtTune(it, v) {
  const n = Number(v);
  switch (it.unit) {
    case 'pct': return Math.round(n * 100) + '%';
    case 'x': return n.toFixed(2) + '×';
    case 'm': return t('{n} 米', { n: n.toFixed(1) });
    case 'mps': return t('{n} 米/秒', { n: n.toFixed(2) });
    default: return n.toFixed(decimals(it.step || 1));
  }
}
