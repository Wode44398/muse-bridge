// 动态壁纸的微调参数：哪张有、各是什么见 ./wallpaperTune/schema.js；这里是值（按壁纸各一份）、存取、送进壁纸页。
// 设置页（手机 WallpaperPages、电脑 PrefsSection）读写 wpTune；主页（Home / DesktopHome）在 $effect 里调 sendTune 实时送过去。
// 只存本机（bridge-wp-tune，和流光参数一样），只存跟默认不一样的键：以后改了默认值，没调过的人自动跟上。
import { storeGet, storeSet } from './store.js';
import { wp, wpDef } from './wallpaper.svelte.js';
import { WP_TUNE, clampTune, normalizeTune, tuneDefaults, tuneItems, wpTunable } from './wallpaperTune/schema.js';
import { t } from './i18n.js';

export { WP_TUNE, wpTunable, tuneItems, fmtTune } from './wallpaperTune/schema.js';

const KEY = 'bridge-wp-tune';
function load() {
  let saved = {};
  try { saved = JSON.parse(storeGet(KEY) || 'null') || {}; } catch {}
  const out = {};
  for (const id in WP_TUNE) out[id] = normalizeTune(id, saved[id]);
  return out;
}
/** { 壁纸 id: { 键: 值 } }，每张都是完整的一组（没调过的是默认值） */
export const wpTune = $state(load());

function save() {
  const out = {};
  for (const id in WP_TUNE) {
    const def = tuneDefaults(id), diff = {};
    for (const k in def) if (wpTune[id][k] !== def[k]) diff[k] = wpTune[id][k];
    if (Object.keys(diff).length) out[id] = diff;
  }
  try { storeSet(KEY, Object.keys(out).length ? JSON.stringify(out) : null); } catch {}
}

/** 改一项（钳进范围、落到步长上）。save = false：拖动中只改值不落盘，松手再存 */
export function setTune(id, key, v, { save: doSave = true } = {}) {
  const it = tuneItems(id).find((x) => x.key === key);
  if (!it) return;
  const c = clampTune(it, v);
  if (c === null) return;
  wpTune[id][key] = c;
  if (doSave) save();
}
export const saveTune = save;
/** 这张壁纸恢复默认 */
export function resetTune(id) {
  if (!wpTunable(id)) return;
  Object.assign(wpTune[id], tuneDefaults(id));
  save();
}
/** 这张壁纸有没有调过 */
export function tuneChanged(id) {
  if (!wpTunable(id)) return false;
  const def = tuneDefaults(id);
  return Object.keys(def).some((k) => wpTune[id][k] !== def[k]);
}
/** 这一刻的值（普通对象，可以送进 iframe）；在 $effect 里调会把每一项都记成依赖 */
export function tuneValues(id) {
  if (!wpTunable(id)) return null;
  const o = {};
  for (const k in wpTune[id]) o[k] = wpTune[id][k];
  return o;
}

/** 两个主题槽里正用着、又有参数的壁纸（去重；设置页据此列出「{名字}参数」） */
export function tunedIds() {
  const ids = [];
  for (const slot of ['light', 'dark']) if (wpTunable(wp[slot]) && !ids.includes(wp[slot])) ids.push(wp[slot]);
  return ids;
}
/** 设置页里那一行 / 那一页的标题 */
export const tuneTitle = (id) => t('{name}参数', { name: wpDef(id).name });

// 壁纸页挂上时来取（public/wallpaper/<id>.js 的 parent.__wpTune(id)），第一帧就是调过的样子
if (typeof window !== 'undefined') window.__wpTune = (id) => tuneValues(id);

/**
 * 把 id 这张壁纸的参数送进 iframe 里的壁纸页（它挂出 dualWallpaper.tune）。
 * 在 $effect 里调：读了每一项，拖滑块时逐帧重送。壁纸页没起来 / 不是这张 / 没有这个接口时什么都不做（它挂上时自己会来取）。
 */
export function sendTune(el, id) {
  const vals = tuneValues(id);
  if (!vals) return false;
  try {
    const w = el?.contentWindow, a = w?.dualWallpaper;
    if (!a || typeof a.tune !== 'function') return false;
    a.tune(vals);
    return true;
  } catch { return false; }
}
