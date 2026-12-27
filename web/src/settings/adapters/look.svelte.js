// 适配层 · 外观：明暗、转场、壁纸、空间壁纸、壁纸参数。值全部只存本机；上传的壁纸在账号的工作空间里，这里只读清单和删除。
// 键：mode motion clock native；wall.<主题> depth.<主题> spatial.<主题> amp.<主题>；flux.<参数>；tune.<参数>（at.arg 是壁纸 id）。
// 滑块拖动时先改画面、不存（live），值仍报拖之前的：外壳据此知道松手时变没变，变了才来存。
import { FLUX_COLORMODES, FLUX_DEFAULTS, FLUX_SLIDERS, applyFollowSys, fluxParams, manualTheme, me, prefs, resetFlux, saveFlux, savePrefs, setTheme, ui } from '../../lib/state.svelte.js';
import { DARK_IDS, DUAL_IDS, LIGHT_IDS, homeSys, refreshUploads, removeUpload, setSpatialAmp, setSpatialOn, setWp, spatial, spatialActive, wp, wpDef, wpDualActive, wpHasDepth } from '../../lib/wallpaper.svelte.js';
import { WP_TUNE, resetTune, saveTune, setTune, tuneChanged, tuneItems, tuneTitle, tunedIds, wpTune } from '../../lib/wallpaperTune.svelte.js';
import { clockOn, setWpClock } from '../../lib/wpClock.js';
import { nh, setNativeHome } from '../../lib/nativeHome.svelte.js';
import { t } from '../../lib/i18n.js';
import { enterStage } from '../state/stage.svelte.js';
import { whoKey } from '../who.js';
import { ready, refused } from './cell.js';

/** @typedef {import('../manifest/types').At} At */
/** @typedef {import('../manifest/types').Section} Section */
/** @typedef {import('../manifest/types').Row} Row */
/** @typedef {'light' | 'dark'} Slot */
const SLOTS = ['light', 'dark'];

/* —— 上传的壁纸 —— */

let list = $state(/** @type {import('../manifest/types').Cell['load']} */ (wp.ready ? 'ready' : 'loading'));
let readAt = 0, reader = '';
async function load(force = false) {
  if (me.kind === 'none') { list = 'ready'; return true; }   // 没登录就没有上传的，不必去问
  if (!force && reader === whoKey() && Date.now() - readAt < 30_000) return true;
  const who = whoKey(), ok = await refreshUploads();
  if (ok) { readAt = Date.now(); reader = who; }
  list = ok ? 'ready' : 'failed';
  return ok;
}

/* —— 明暗 —— */

const MODE = { light: () => t('浅色'), dark: () => t('深色'), auto: () => t('跟随系统'), clock: () => t('随时间变化') };
/** 四者只有一个算数：跟随系统和随时间变化都是「自动」，开着时浅色、深色都不算选中 */
const mode = () => (clockOn() ? 'clock' : prefs.followSys ? 'auto' : ui.theme === 'light' ? 'light' : 'dark');
function setMode(v) {
  if (v === 'auto') { prefs.followSys = true; savePrefs(); applyFollowSys(); return; }
  manualTheme(); setTheme(v);
}

/* —— 数值 —— */

const r6 = (n) => +n.toFixed(6);
/** 比例显示成百分数，滑块也按百分数走 */
const scale = (it) => (it?.unit === 'pct' ? 100 : 1);
/** 一个滑块：现在多少、怎么改、怎么存 @param {string} key @param {At} [at] @returns {{ now: number, put(v: number): void, save(): void } | null} */
function dial(key, at) {
  const [kind, name] = key.split('.');
  if (kind === 'amp' && SLOTS.includes(name)) return { now: Math.round(spatial[name].amp * 100), put: (v) => { spatial[name].amp = r6(v / 100); }, save: () => setSpatialAmp(name, spatial[name].amp) };
  if (kind === 'flux' && FLUX_SLIDERS.some((s) => s.key === name)) return { now: r6(fluxParams[name]), put: (v) => { fluxParams[name] = v; }, save: saveFlux };
  const id = at?.arg || '', it = kind === 'tune' ? tuneItems(id).find((x) => x.key === name) : null;
  if (it) return { now: r6(wpTune[id][name] * scale(it)), put: (v) => setTune(id, name, v / scale(it), { save: false }), save: saveTune };
  return null;
}
/** 正拖着的那一个，和拖之前的值 */
let held = $state.raw(/** @type {{ key: string, at?: At, was: number } | null} */ (null));
const holding = (key) => held?.key === key;
function put(key, v, at) {
  const d = dial(key, at);
  if (!d) return;
  if (!holding(key)) held = { key, at, was: d.now };
  d.put(v);
  if (v === held?.was) held = null;   // 拖回原处，或者中途取消
}
/** 拖到一半那一页没了：改回拖之前的，不留一个没存下来的样子 */
function release() { if (held) { const h = held; held = null; dial(h.key, h.at)?.put(h.was); } }

/** 参数表里的一项 → 一行滑块 @param {string} ref @param {string} id @param {any} it @param {string} [unit] @returns {Row} */
const slider = (ref, id, it, unit = '') => ({ type: 'number', id, label: it.label, bind: /** @type {import('../manifest/types').Ref} */ (ref), min: r6(it.min * scale(it)), max: r6(it.max * scale(it)), step: r6((it.step || 1) * scale(it)), slider: true, live: true, unit });
const UNIT = { pct: () => '%', x: () => '×', m: () => t('米'), mps: () => t('米/秒') };

/** @returns {Section[]} */
function fluxSections() {
  const rows = (group) => FLUX_SLIDERS.filter((s) => (s.key !== 'maxfps' && !!s.group) === group).map((s) => slider(`look.flux.${s.key}`, `flux.${s.key}`, s));
  return [
    { id: 'picture', title: t('画面'), rows: [
      { type: 'choice', id: 'flux.colormode', label: t('颜色'), bind: 'look.flux.colormode', options: FLUX_COLORMODES.map((c) => ({ value: c.id, label: c.name })) },
      ...rows(false),
    ] },
    { id: 'waves', title: t('海浪'), rows: rows(true) },
    { id: 'reset', rows: [{ type: 'action', id: 'flux.reset', label: t('恢复默认参数'), act: 'look.resetFlux', when: [{ is: 'look.fluxChanged' }] }] },
  ];
}
/** @param {string} id @returns {Section[]} */
const tuneSections = (id) => [
  ...(WP_TUNE[id] || []).map((g) => ({ id: g.id, title: g.label, ...(g.foot ? { note: g.foot } : {}), rows: g.items.map((it) => slider(`look.tune.${it.key}`, `tune.${it.key}`, it, UNIT[it.unit]?.() || '')) })),
  { id: 'reset', rows: [{ type: 'action', id: 'tune.reset', label: t('恢复默认参数'), act: 'look.resetTune', when: [{ is: 'look.tuneChanged' }] }] },
];

/* —— 键 —— */

/** 哪一格壁纸能选什么：明暗通用的两格都有，后面是只给这个主题的，再后面是上传的 @param {Slot} slot */
const walls = (slot) => [...DUAL_IDS, ...(slot === 'light' ? LIGHT_IDS : DARK_IDS), ...wp.uploads.map((u) => u.id)].map((id) => ({ value: id, label: wpDef(id, slot).name }));

/** @type {Record<string, (at?: At) => import('../manifest/types').Cell>} */
const CELLS = {
  mode: () => ready(mode(), { text: MODE[mode()]() }),
  modeNote: () => ready(clockOn() ? t('随时间变化') : ''),
  motion: () => ready(!prefs.noEnterAnim),
  clock: () => ready(clockOn()),
  dual: () => ready(wpDualActive()),
  native: () => ready(!!nh.pref),
  uploads: () => ready(wp.uploads.length, { load: list }),
  // 实景预览、拖滑块看的都是主页：设置是从某个分页里打开的，底下就不是它
  atHome: () => ready(ui.screen === 'home'),
  fluxOn: () => ready(homeSys() === 'dark' && wp.dark === 'flux'),
  fluxChanged: () => ready(Object.entries(FLUX_DEFAULTS).some(([k, v]) => fluxParams[k] !== v)),
  fluxSections: () => ready(null),
  tunes: () => ready(tunedIds()),
  tunable: (at) => ready(at?.arg ? tunedIds().includes(at.arg) : tunedIds().length > 0),
  tuneTitle: (at) => ready(tuneTitle(at?.arg || '')),
  tuneChanged: (at) => ready(tuneChanged(at?.arg || '')),
  tuneSections: () => ready(null),
};
/** @param {string} key @param {At} [at] */
function cell(key, at) {
  if (Object.hasOwn(CELLS, key)) return CELLS[key](at);
  if (key === 'flux.colormode') return ready(fluxParams.colormode);
  const [kind, slot] = key.split('.');
  if (SLOTS.includes(slot)) {
    if (kind === 'wall') return ready(wp[slot], { text: wpDef(wp[slot], slot).name, options: walls(/** @type {Slot} */ (slot)) });
    if (kind === 'depth') return ready(wpHasDepth(wp[slot]));
    if (kind === 'spatial') return ready(wpHasDepth(wp[slot]) && spatialActive(slot, wp[slot]));
  }
  const d = dial(key, at);
  return d ? ready(holding(key) ? held?.was : d.now) : undefined;
}

const ACTS = {
  stage: () => enterStage(),
  resetFlux: () => resetFlux(),
  resetTune: (at) => resetTune(at?.arg || ''),
  async remove(at) {
    try { await removeUpload(at?.item || ''); }
    catch { throw refused(t('壁纸删除失败，请重试')); }
  },
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'look', local: true, standalone: true,
  load,
  open: () => release,
  cell,
  items: (key) => (key === 'tunes' ? tunedIds().map((id) => ({ id, title: tuneTitle(id), value: tuneChanged(id) ? t('已调整') : '', go: { page: 'device/tune', arg: id } })) : []),
  sections: (key, at) => (key === 'fluxSections' ? fluxSections() : key === 'tuneSections' ? tuneSections(at?.arg || '') : []),
  async send(key, v, at) {
    const [kind, slot] = key.split('.');
    if (key === 'mode') setMode(v);
    else if (key === 'motion') { prefs.noEnterAnim = !v; savePrefs(); }
    else if (key === 'clock') setWpClock(!!v);
    else if (key === 'native') setNativeHome(!!v);
    else if (kind === 'wall') setWp(slot, v);
    else if (kind === 'spatial') setSpatialOn(slot, !!v);
    else if (key === 'flux.colormode') { fluxParams.colormode = v; saveFlux(); }
    else { const d = dial(key, at); held = null; d?.put(v); dial(key, at)?.save(); }
    return {};
  },
  live: put,
  ask(key, _next, at) {
    if (key !== 'remove') return null;
    return { title: t('删除壁纸「{name}」？', { name: wpDef(at?.item || '').name }), body: t('此壁纸保存在工作空间中，删除后其他设备也无法使用。此操作无法撤销。'), yes: t('删除'), danger: true };
  },
  explain: (e) => (/** @type {any} */ (e)?.message || ''),
  async act(key, at) { await ACTS[key]?.(at); },
};
