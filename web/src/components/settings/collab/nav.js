// 从设置外面直达「协作」这一节（主页通览卡头的长按 / 右键菜单「协作设置…」等）。
// 这个文件只依赖设置的导航句柄，不拉设置页本身的代码：主页那边静态引它不增加主页的包。
import { openSettings } from '../../../lib/settingsNav.svelte.js';
import { PID_LIST, pidSpace, pidHint } from './core.js';

/**
 * 打开设置并落在「协作」：
 *   openCollabSettings()                → 协作设置的列表页（全局上限、各 agent 擅长、协作空间）
 *   openCollabSettings('<工作空间键>')   → 直接落在这个协作空间的详情（键 = 总览 workspaces[].key，也就是通览里的 view.spaces[].id；
 *                                         传路径也认）；这个文件夹已经不是协作空间时，详情页写明这一点和去哪里重新设
 *   openCollabSettings({ agent: 'codex' }) → 这一家 agent 的擅长
 *   openCollabSettings({ hints: true }) → 列表页（擅长表并进了列表页，旧写法照认）
 * 两套设置外壳都认（手机 / 网页推好页面栈；宽屏与桌面换到这一分区）。设置已经开着时也会跳过去。
 */
export function openCollabSettings(target = '') {
  if (target && typeof target === 'object') {
    openSettings(target.agent ? pidHint(String(target.agent)) : target.key ? pidSpace(String(target.key)) : PID_LIST);
    return;
  }
  openSettings(target ? pidSpace(String(target)) : PID_LIST);
}
