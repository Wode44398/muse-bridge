// 面板里搜得到、改得了的设置项。条目由设置清单生成，写法见 settings/palette.js；这里只管怎么跳过去。
import { openSettings } from '../settingsNav.svelte.js';

export { settingItems, warmSettings } from '../../settings/palette.js';
export const gotoSetting = (item) => openSettings(item.secId);
