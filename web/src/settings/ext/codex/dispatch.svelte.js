// 适配层 · Codex 的子 agent 调用策略：首页那一行的状态。策略正文自己读写，见 panels/Dispatch.svelte。
import { codexDispatch } from '../../../lib/dispatchPolicy.svelte.js';
import { dispatchRow } from '../../state/dispatch-row.svelte.js';

/** @type {import('../../manifest/types').Adapter} */
export default { ...dispatchRow('codexDispatch', codexDispatch), ext: 'codex' };
