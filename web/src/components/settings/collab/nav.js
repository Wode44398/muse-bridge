// 从设置外面直达「协作」这一节（主页通览卡头的长按 / 右键菜单「协作设置…」等）。
// 这个文件只依赖设置的导航句柄，不拉设置页本身的代码：主页那边静态引它不增加主页的包。
import { openSettings } from '../../../lib/settingsNav.svelte.js';
import { PID_LIST, PID_HINTS, pidSpace } from './core.js';

/**
 * 打开设置并落在「协作」：
 *   openCollabSettings()                → 协作空间列表
 *   openCollabSettings('<工作空间键>')   → 直接落在这个协作空间的详情（键 = 总览 workspaces[].key，也就是通览里的 view.spaces[].id；
 *                                         传路径也认）；这个文件夹不在协作空间里时详情页给出「开启协作」的开关
 *   openCollabSettings({ hints: true }) → 各 agent 适合的任务
 * 两套设置外壳都认（手机 / 网页推好页面栈；宽屏与桌面换到这一分区）。设置已经开着时也会跳过去。
 */
export function openCollabSettings(target = '') {
  if (target && typeof target === 'object') { openSettings(target.hints ? PID_HINTS : target.key ? pidSpace(String(target.key)) : PID_LIST); return; }
  openSettings(target ? pidSpace(String(target)) : PID_LIST);
}
