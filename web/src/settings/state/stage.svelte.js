// 壁纸实景预览：设置整个收起，底下的主页就是预览。哪个主题在台上存在这里，画在 panels/wallpaper/Stage.svelte。
import { setHomeMode, ui } from '../../lib/state.svelte.js';
import { homeSys } from '../../lib/wallpaper.svelte.js';

/** 在台上的主题，不在台上是空 @type {{ on: '' | 'light' | 'dark' }} */
export const stage = $state({ on: '' });

export const enterStage = () => { stage.on = homeSys(); };
/** 换一个主题看：全局明暗跟着换 @param {'light' | 'dark'} sys */
export function swapStage(sys) { setHomeMode(sys === 'light' ? 'B' : 'A'); stage.on = sys; }
export const leaveStage = () => { stage.on = ''; ui.wpStage = false; };
