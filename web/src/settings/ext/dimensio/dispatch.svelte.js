// 适配层 · dimensio 的子 agent 调用策略：子 agent 页上那两行。落点要它自己的实例来算，读一次就会把没在运行的 dimensio 拉起来，所以同样只在它自己的页里取。
import { agentById } from '../../../lib/agentSettings.svelte.js';
import { dimDispatch } from '../../../lib/dispatchPolicy.svelte.js';
import { dispatchRow } from '../../state/dispatch-row.svelte.js';

const row = dispatchRow('dimensioDispatch', dimDispatch);
/** 管理员关着它、或这台服务器上跑不了 */
const off = () => { const a = agentById('dimensio'); return !!a && !(a.switch && a.runnable); };
/** @type {import('../../manifest/types').Adapter} */
export default { ...row, ext: 'dimensio', lazy: true, load: (force) => (off() ? Promise.resolve(false) : row.load(force)) };
