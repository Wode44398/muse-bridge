// Claude 分页的系统提示词预设：存储内核在 runtime/prompt-presets/store.mjs，这里只定文件名、出厂内容和 Claude 独有的几项。
import { createPresetStore, oneOfField } from '../prompt-presets/store.mjs';
import { SECTION_IDS } from './sections.mjs';

export { BODIES, LIMITS, PresetError } from '../prompt-presets/store.mjs';
export const TOOLS = ['all', 'write', 'read', 'none'];
/** 工具收窄后还剩哪几样内置工具 */
export const TOOLSETS = Object.freeze({
  none: [],
  read: ['Read', 'Glob', 'Grep'],
  write: ['Read', 'Glob', 'Grep', 'Write', 'Edit'],
});
export const MDS = ['all', 'project', 'none'];
export const MEMS = ['index', 'all', 'none'];

const FACTORY = Object.freeze({
  default: { name: '默认', body: 'official', text: '', tweak: null, append: '', off: [], tools: 'all', skills: true, md: 'all', mem: 'index', files: [], attach: false },
  blank: { name: '空白', body: 'rewrite', text: '', tweak: null, append: '', off: [...SECTION_IDS], tools: 'none', skills: false, md: 'none', mem: 'none', files: [], attach: true },
});

export const {
  PRESET_FIELDS, BUILTIN_IDS, factoryPreset, onPromptPresets, presetsSaved, getPreset, listPresets, draftPreset,
  createPreset, updatePreset, removePreset, assignFolder, assignedPreset, migrated, markMigrated, isPlain,
} = createPresetStore({
  file: 'claude-prompt-presets.json', label: 'claude-prompt', sectionIds: SECTION_IDS, factory: FACTORY,
  checks: {
    tools: oneOfField(TOOLS, '工具范围'),
    skills: (v) => v === true,
    md: oneOfField(MDS, 'CLAUDE.md 范围'),
    mem: oneOfField(MEMS, '记忆范围'),
    attach: (v) => v === true,
  },
});
