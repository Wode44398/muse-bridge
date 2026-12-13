// 命令面板（Ctrl+K）的入口：全站只有这一个面板，任何地方要呼出它都调这里。实现在 ./palette/，界面在 components/palette/。
//   openPalette({ scope, agent })   scope：一呼出就落在哪个范围（'all' 全部 / 'ses' 会话 / 'cmd' / 'file' / 'set' / 'help'）；
//                                   agent：这一页是哪一家（它的会话排前面、一句话任务默认发给它）；不给就按当前页面认
import { PaletteModel } from './palette/model.svelte.js';

export const palette = new PaletteModel();
export function openPalette(opts) { palette.show(opts); }
export function togglePalette(opts) { palette.toggle(opts); }
