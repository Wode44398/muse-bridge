// Antigravity 的系统提示词预设（服务端 /api/agy/prompt-presets）。做法三家共用，在 lib/promptPresets/create.svelte.js。
// 眼前是哪条对话由对话 store 登记进来：设置页也用这里，直接引 store 会把整个对话页带上。
import { createPromptPresets } from '../promptPresets/create.svelte.js';

const FOLDER = 'cwd:';
/** 新对话开在哪：项目 id；没有项目、只有文件夹的写成 cwd:路径；不进文件夹的「对话」是空串 */
const placeOf = (c) => (c.standalone ? '' : c.projectId || (c.cwd ? FOLDER + c.cwd : ''));

/** @type {null | (() => { sessionId: string | null, projectId: string, cwd: string, standalone: boolean })} */
let chat = null;
export function registerAgyPresetChat(fn) { chat = fn; }

export const agyPresets = createPromptPresets({
  base: '/api/agy/prompt-presets',
  event: 'agy',
  current: () => { const c = chat?.(); return c ? { id: c.sessionId, place: placeOf(c) } : null; },
  // 系统提示词在建会话时定下，开始以后换不了
  fixed: true,
  sent: () => null,
  query: (place) => (!place ? '' : place.startsWith(FOLDER) ? '?cwd=' + encodeURIComponent(place.slice(FOLDER.length)) : '?project=' + encodeURIComponent(place)),
});
