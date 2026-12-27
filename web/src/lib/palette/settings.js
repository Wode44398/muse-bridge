// 面板里搜得到、改得了的设置项。每一项：
//   { id, sec（界面上的分区名）, secId（设置页的分区，给「打开所在的设置页」用）, label, keys（搜得到的别名，见 aliases.js）,
//     ctl: 'toggle' 开关 | 'seg' 两三个互斥值（回车轮换）| 'pick' 多个值（回车进下一步选）| 'go' 只能跳过去,
//     options?: [[值, 名字]…], get(), set(v), text()（当前值的名字）, note?（切换时会发生什么，比如重新载入）}
//
// 改之前要先确认的（注册表写了 confirm）在这里只给跳转：面板回车即写，没有地方放确认框，自然语言、撤销那几条路也都经 set()。
//
// 只收有现成读写口的：外观与通用是本机偏好（lib/state、lib/notices、lib/wallpaper），Claude Code 那一大组直接读它的设置注册表
//（src/config/claude-settings.mjs，设置页用的同一张），所以那边加一项这里就多一项。其余分区只给跳转。
import { ui, prefs, savePrefs, pickTheme, applyFollowSys, me, screenOn } from '../state.svelte.js';
import { np, setNoticePref } from '../notices.svelte.js';
import { wp, WPLIB, LIGHT_IDS, DARK_IDS, DUAL_IDS, wpDef, setWp, homeSys, curWpId, wpDualActive } from '../wallpaper.svelte.js';
import { setWpClock } from '../wpClock.js';
import { lang, setLang } from '../i18n.js';
import { cs, loadClaudeSettings } from '../claudeSettings.svelte.js';
import { S as CLAUDE, val, setVal, visible, options as claudeOptions, label as claudeLabel, valueLabel } from '../claudeSettingsView.js';
import { CLAUDE_SETTINGS, CLAUDE_SETTING_GROUPS } from '../../../../src/config/claude-settings.mjs';
import { MARKS } from '../settings/common.js';
import { openSettings } from '../settingsNav.svelte.js';
import { isNativeDesktop } from '../nativeDesktop.js';
import { t, tr } from '../i18n.js';
import { SET_KEYS, SEC_KEYS } from './aliases.js';

const onOff = (v) => (v ? t('开启') : t('关闭'));
const pref = (key) => ({ get: () => !!prefs[key], set: (v) => { prefs[key] = !!v; savePrefs(); } });
const toggle = (o) => ({ ctl: 'toggle', text() { return onOff(this.get()); }, ...o });
const choice = (ctl, o) => ({ ctl, text() { const v = this.get(); return (this.options.find((x) => x[0] === v) || [])[1] || ''; }, ...o });

function local() {
  const L = [];
  const app = { sec: t('外观'), secId: 'appearance' };
  L.push(choice('seg', { ...app, id: 'theme', label: t('外观模式'),
    options: [['light', t('浅色')], ['dark', t('深色')]], get: () => ui.theme, set: (v) => pickTheme(v) }));
  L.push(toggle({ ...app, id: 'followSys', label: t('跟随系统明暗'),
    get: () => !!prefs.followSys, set: (v) => { prefs.followSys = !!v; if (v) prefs.wpClock = false; savePrefs(); if (v) applyFollowSys(); } }));
  const slot = homeSys();
  const ids = [...new Set([...DUAL_IDS, ...(slot === 'light' ? LIGHT_IDS : DARK_IDS), ...wp.uploads.map((u) => u.id)])].filter((id) => WPLIB[id] || wp.uploads.some((u) => u.id === id));
  if (ids.length > 1) L.push(choice('pick', { ...app, id: 'wallpaper', label: t('壁纸'),
    options: ids.map((id) => [id, wpDef(id, slot).name || id]), get: () => curWpId(), set: (v) => setWp(homeSys(), v) }));
  if (wpDualActive()) L.push(toggle({ ...app, id: 'wpClock', label: t('随时间变化'), get: () => !!prefs.wpClock, set: (v) => setWpClock(!!v) }));
  L.push(toggle({ ...app, id: 'noEnterAnim', label: t('禁用系统转场动画'), ...pref('noEnterAnim') }));

  const gen = { sec: t('通用'), secId: 'general' };
  L.push(choice('seg', { ...gen, id: 'lang', label: t('语言'),
    options: [['zh', '简体中文'], ['en', 'English']], get: () => lang(), set: (v) => setLang(v) }));   // i18n-ignore 语言名本身不翻
  L.push(toggle({ ...gen, id: 'fullResMedia', label: t('加载原图'), ...pref('fullResMedia') }));
  L.push(toggle({ ...gen, id: 'sysSelect', label: t('使用系统文本选择'), ...pref('sysSelect') }));

  const nt = { sec: t('通知'), secId: 'general' };
  L.push(toggle({ ...nt, id: 'notify', label: t('接收通知'), get: () => !!np.on, set: (v) => setNoticePref('on', !!v) }));
  for (const [key, label] of [['inApp', t('横幅')], ['preview', t('显示内容详情')], ['sound', t('声音')], ['vibrate', t('振动')]]) {
    if (key === 'vibrate' && isNativeDesktop()) continue;
    L.push(toggle({ ...nt, id: 'np.' + key, label, get: () => !!np[key], set: (v) => setNoticePref(key, !!v) }));
  }
  return L;
}

function claude() {
  if (!screenOn('claude') || me.kind === 'none') return [];
  const L = [];
  const base = { sec: 'Claude Code', secId: 'ag-claude' };
  L.push(choice('pick', { ...base, id: 'claudeMark', label: t('思考动画'),
    options: MARKS.map((m) => [m.value, m.label()]), get: () => prefs.claudeMark, set: (v) => { prefs.claudeMark = v; savePrefs(); } }));
  L.push(toggle({ ...base, id: 'tokRate', label: t('输出速度'), ...pref('tokRate') }));
  L.push(toggle({ ...base, id: 'clawd', label: t('桌面宠物 Clawd'), get: () => prefs.clawd?.on !== false, set: (v) => { prefs.clawd = { ...prefs.clawd, on: !!v }; savePrefs(); } }));
  if (!cs.ok) return L;
  const groupName = new Map(CLAUDE_SETTING_GROUPS.map((g) => [g.id, g.label]));
  for (const s of CLAUDE_SETTINGS) {
    if (!CLAUDE[s.key] || !visible(s.key)) continue;
    const sec = 'Claude Code';
    const keys = [tr(groupName.get(s.group) || ''), s.key].join(' ');
    if (s.confirm) L.push({ ...base, sec, id: 'cl.' + s.key, label: claudeLabel(s.key), keys, ctl: 'go', get: () => null, set: () => {}, text: () => '' });
    else if (s.type === 'bool') {
      L.push(toggle({ ...base, sec, id: 'cl.' + s.key, label: claudeLabel(s.key), keys, get: () => !!val(s.key), set: (v) => setVal(s.key, !!v) }));
    } else if (s.type === 'enum') {
      const opts = claudeOptions(s.key).filter((o) => !o.disabled);
      if (opts.length < 2) continue;
      L.push({ ...base, sec, id: 'cl.' + s.key, ctl: opts.length <= 3 ? 'seg' : 'pick', label: claudeLabel(s.key), keys,
        options: opts.map((o) => [o.value, o.label]), get: () => val(s.key), set: (v) => setVal(s.key, v), text: () => valueLabel(s.key) });
    }
  }
  return L;
}

// 只能跳过去的分区：名字照设置页里的叫法
function sections() {
  const A = [
    ['general', t('通用')], ['appearance', t('外观')], ['home', t('主页')], ['account', t('账户')],
    ...(screenOn('claude') ? [['ag-claude', 'Claude Code']] : []),
    ...(screenOn('chatgpt') ? [['ag-codex', 'Codex']] : []),
    ...(screenOn('agy') ? [['ag-agy', 'Antigravity']] : []),
    ...(screenOn('harness') ? [['ag-dimensio', 'dimensio']] : []),
    ...(screenOn('studio') ? [['studio', 'Media Studio']] : []),
    ['collab', t('协作')], ['model-hub', t('模型中心')], ['extensions', t('功能扩展')], ['devices', t('我的设备')], ['connect', t('连接与更新')], ['help', t('帮助')],
  ];
  return A.map(([sec, label]) => ({ id: 'go.' + sec, sec: t('设置'), secId: sec, label, keys: SEC_KEYS[sec] || '', ctl: 'go', get: () => null, set: () => {}, text: () => '' }));
}

/** 全部设置项（每次现算：可见性、选项、当前值都跟着身份和此刻的状态走）。 */
export function settingItems() {
  if (me.kind === 'none') return [];
  // 别名（lib/palette/aliases.js）按 id 补上；Claude 那一组用它的分组名和键名当别名
  return [...local(), ...claude(), ...sections()].map((it) => (it.keys == null ? { ...it, keys: SET_KEYS[it.id] || '' } : it));
}

/** 呼出面板时调一次：Claude 那一组的值来自服务端，没进过设置页时可能还没拉。 */
export function warmSettings() { if (me.kind !== 'none' && screenOn('claude') && !cs.busy) loadClaudeSettings().catch(() => {}); }

export const gotoSetting = (item) => openSettings(item.secId);
