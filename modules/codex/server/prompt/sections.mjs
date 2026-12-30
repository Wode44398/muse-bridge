// 系统提示词预设能逐段开关的说明，两类：
//  · Codex 自己加在正文之外的几段（official）：没有改文字的办法，只能用配置项整段关掉；
//  · bridge 写进 developerInstructions 的各段：段名见 tools/prompt.mjs 与 agents/codex/thread-setup.mjs。
// 工具清单、多代理说明、项目里的 AGENTS.md 由 Codex 固定附上，没有对应的开关，不进目录。
import { sectionKit } from '@bridge/core/runtime/prompt-presets/sections.mjs';

/** 段 id → 关掉它的配置项。写成点号键：Codex 逐键合并，不会盖掉同一张表里别的设置。 */
export const OFFICIAL_SWITCH = Object.freeze({
  cxPermissions: 'include_permissions_instructions',
  cxEnvironment: 'include_environment_context',
  cxModes: 'include_collaboration_mode_instructions',
  cxApps: 'include_apps_instructions',
  cxSkills: 'skills.include_instructions',
});

const group = (name, ids) => ids.map((id) => ({ id, group: name }));
export const { SECTIONS, SECTION_IDS, sectionOf, filterParts, catalog } = sectionKit([
  ...group('official', Object.keys(OFFICIAL_SWITCH)),
  ...group('base', ['identity', 'custom', 'extensions']),
  ...group('tools', ['media', 'visualize', 'browser', 'terminal', 'workspace', 'bridge', 'device', 'phoneFs', 'phoneControl', 'search']),
  ...group('collab', ['sessions', 'collab', 'memory', 'project', 'pr', 'plugins', 'dispatch']),
]);

/** 说明块 → 一整段文字：块内逐行、块间空一行；preset 给了就按它的开关筛，筛空的块整个不留。 */
export function renderBlocks(blocks, preset = null) {
  return blocks.map((b) => (preset ? filterParts(b, preset) : b).map(([, text]) => text).filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
}
