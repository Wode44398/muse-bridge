// 系统提示词预设能逐段开关的 Bridge 说明。段名由 settings.mjs 的 agyPromptParts 产出；
// 工作目录、附加目录、tool_docs 与调试说明没有登记，一律保留：少了它们模型会找错目录、调不动工具。
import { sectionKit } from '@bridge/core/runtime/prompt-presets/sections.mjs';

const group = (name, ids) => ids.map((id) => ({ id, group: name, ...(id === 'phoneControl' ? { parts: ['phone'] } : {}) }));
export const { SECTIONS, SECTION_IDS, sectionOf, filterParts, catalog } = sectionKit([
  ...group('base', ['custom', 'nativeImage', 'extensions']),
  ...group('tools', ['media', 'browser', 'terminal', 'workspace', 'bridge', 'device', 'phoneControl', 'search', 'remote']),
  ...group('collab', ['sessions', 'collab', 'memory', 'project', 'pr', 'plugins', 'dispatch']),
]);
