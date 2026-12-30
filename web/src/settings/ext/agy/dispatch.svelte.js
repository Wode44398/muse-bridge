// 适配层 · Antigravity 的子 agent 调用策略：首页那一行的状态。策略正文自己读写，见 panels/Dispatch.svelte。
import { agyDispatch } from '../../../lib/dispatchPolicy.svelte.js';
import { dispatchRow } from '../../state/dispatch-row.svelte.js';

/** @type {import('../../manifest/types').Adapter} */
export default { ...dispatchRow('agyDispatch', agyDispatch), ext: 'agy' };
