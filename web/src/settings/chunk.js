// 按需加载代码块。没有网络时取不到是必然的，不是构建过期：这时整页刷新只会落到浏览器的断网页，整个应用都没了，
// 所以静默地取，失败交回调用方；有网络时照旧，分块过期由 lib/staleGuard.js 刷新一次。
import { ui } from '../lib/state.svelte.js';
import { quietPreload, recoverStaleChunk } from '../lib/staleGuard.js';

const cutOff = () => ui.offline || (typeof navigator !== 'undefined' && navigator.onLine === false);
/** @template T @param {() => Promise<T>} load @returns {Promise<T>} */
export const chunk = (load) => (cutOff() ? quietPreload(load) : load());
/** 取失败了：是构建过期就刷新并回真，调用方别再画失败 @param {unknown} e */
export const recovered = (e) => !cutOff() && recoverStaleChunk(e);
