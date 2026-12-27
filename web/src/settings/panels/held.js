// 断线、手上只有旧数据：面板里没有开关的行也照旧数据画。开关自己停不停由 ops.js 说
import { ui } from '../../lib/state.svelte.js';
import { cellOf } from '../adapters/index.js';
/** @param {string} ref 面板靠哪一项取数 */
export const held = (ref) => ui.offline || cellOf(ref)?.load === 'stale';
