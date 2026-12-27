// 共用面板要问人、要说一句话时用的：确认用外壳的弹层，提示用全局的提示条。面板那边收的是 { title, desc, yes, danger }。
import { uiConfirm } from '../../lib/dialogs.js';
import { showToast } from '../../lib/toast.svelte.js';
import { askHere } from '../ask.svelte.js';

/** @param {string} msg @param {boolean} [err] */
export const panelToast = (msg, err = false) => showToast(msg, err ? 'err' : undefined);
/** @param {{ title: string, desc?: string, yes: string, danger?: boolean }} o @returns {Promise<boolean>} */
export const panelConfirm = ({ title, desc = '', yes, danger = false }) => askHere('', { q: title, t: desc, yes, red: danger }) || uiConfirm(title, { detail: desc, okLabel: yes, danger });
