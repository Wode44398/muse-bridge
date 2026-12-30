// Codex 的系统提示词预设（服务端 /api/codex/prompt-presets）。做法三家共用，在 lib/promptPresets/create.svelte.js。
// 只引线程状态那一份小文件：设置页也用这里，不能把整个对话 store 一起带上。
import { createPromptPresets } from '../promptPresets/create.svelte.js';
import { codex } from './store/state.svelte.js';

export const codexPresets = createPromptPresets({
  base: '/api/codex/prompt-presets',
  event: 'codex',
  current: () => ({ id: codex.sessionId, place: codex.projectId }),
  sent: (ev) => ev.type === 'codex.run' && ev.live && ev.sessionId,
});
