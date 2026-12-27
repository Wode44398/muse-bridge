// 适配层 · Claude Code 的子 agent 调用策略：子 agent 页上那两行。策略正文自己读写，见 panels/Dispatch.svelte。
import { claudeDispatch } from '../../lib/dispatchPolicy.svelte.js';
import { dispatchRow } from '../state/dispatch-row.svelte.js';

export default dispatchRow('claudeDispatch', claudeDispatch);
