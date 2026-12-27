// 设置的跨组件导航句柄：外部入口（侧栏账户菜单、命令面板、桌面壳窗口 chrome、输入框电脑芯片、安全栅门横条…）
// 写 sec 再开 ui.settingsOpen。哪一套设置外壳在显示就由它消费（读完即清；开着时再写也会被接住），同一时间只有一套在。
// 桌面快速提问小窗也引这个文件：这里只许引轻的，设置的清单和外壳一概不引。
import { ui } from './state.svelte.js';
import { toAddress } from '../settings/core/loc.js';
import { IS_SOLO, IS_PANE, PANE_MSG } from './solo.js';

export const settingsNav = $state({ sec: null });

// 主应用登记的换算：目标可能是新地址，而这一刻用的是旧外壳，或者那一页还没搬（settings/host.svelte.js）。
// 没登记时（小窗、分屏格）照原样写进去。
let route = null;
/** fn(sec) 回真表示它已经处理完了（包括打开设置）。回注销函数 */
export function setSettingsRoute(fn) {
  route = fn;
  return () => { if (route === fn) route = null; };
}

/**
 * 打开设置，可直达某一页。target 是新地址（'device/notify@notify.sound'）、同样意思的对象 { page, arg, tab, row }，或旧分区名：
 *   general | appearance | account | about（关于与更新）| connection（服务器地址 / 线路）| devices（设备与端口转发）
 *   | claude（Claude 设置页；agents 同义）| feedback | phone（安卓手机操控）| shortcuts（桌面快捷键）| wallpaper | agentapi（Agent 接入）
 *   | model-hub（模型中心；modelhub / models / providers / cproviders 同义。管理员与能自定义 API 的成员才有，
 *     两边的数据都还没拉到时两套外壳先停在这一分区等，拉到了确实没有再退回首页）
 */
export function openSettings(target = null) {
  const sec = toAddress(target);
  if (route?.(sec)) return;
  settingsNav.sec = sec;
  ui.settingsOpen = true;
}

// 对话里的「打开设置」入口（安全栅门横条、新会话卡「不再询问 → 设置」等）：主页面直接开；分屏格（iframe）里没挂设置外壳，
// 托宿主页开（ClaudePage onPaneMsg 的 settings，只收字符串）；拖出去的独立窗口没有设置页——canOpenSettingsFromChat 为假，调用方别给链接。
export const canOpenSettingsFromChat = !IS_SOLO || IS_PANE;
export function openSettingsFromChat(target = null) {
  if (IS_PANE) { try { window.parent.postMessage({ [PANE_MSG]: 1, t: 'settings', sec: toAddress(target) }, location.origin); } catch {} return true; }
  if (IS_SOLO) return false;
  openSettings(target);
  return true;
}
