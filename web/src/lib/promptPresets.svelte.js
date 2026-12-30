// Claude Code 的系统提示词预设（服务端 src/routes/claude-prompt.mjs）。做法三家共用，在 promptPresets/create.svelte.js；
// 这里只给出 Claude 的接口、总线事件和眼前是哪条对话。
import { createPromptPresets } from './promptPresets/create.svelte.js';
import { session } from './state.svelte.js';

export { presetError, presetName } from './promptPresets/create.svelte.js';

export const claudePresets = createPromptPresets({
  base: '/api/claude/prompt-presets',
  event: 'claude',
  current: () => ({ id: session.id, place: session.projectId }),
  sent: (ev) => ev.type === 'run.start' && ev.sessionId,
});
export const {
  pp, loadPresets, createPreset, savePreset, removePreset, assignPreset, settlePreset, officialText, previewPreset,
  pickView, loadPick, currentPreset, choosePreset, presetSettled, presetMoved, notePresetSent, adoptPresetDraft, presetNameOf, draftPreset, resetPresetDraft,
} = claudePresets;

/** 选了工具收窄的预设时不备预热（服务端同样不备）。 */
export function draftNarrow() {
  const p = currentPreset(null);
  return !!p && p.tools !== 'all';
}
