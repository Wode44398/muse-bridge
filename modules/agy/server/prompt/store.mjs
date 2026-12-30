// Antigravity 分页的系统提示词预设：存储内核在核心 runtime/prompt-presets/store.mjs，这里只定文件名与出厂内容。
import { createPresetStore } from '@bridge/core/runtime/prompt-presets/store.mjs';
import { SECTION_IDS } from './sections.mjs';

export const {
  PRESET_FIELDS, BUILTIN_IDS, factoryPreset, onPromptPresets, presetsSaved, getPreset, listPresets, draftPreset,
  createPreset, updatePreset, removePreset, assignFolder, assignedPreset, migrated, markMigrated, isPlain,
} = createPresetStore({
  file: 'agy-prompt-presets.json', label: 'agy-prompt', sectionIds: SECTION_IDS,
  factory: Object.freeze({
    default: { name: '默认', body: 'official', text: '', tweak: null, append: '', off: [], files: [] },
    blank: { name: '空白', body: 'rewrite', text: '', tweak: null, append: '', off: [...SECTION_IDS], files: [] },
  }),
});
