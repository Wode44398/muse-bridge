// Bridge 说明的分段目录：planTurn 拼追加提示时每段有个名字，预设按这里的 id 逐段开关。
// parts = 这一项管住的段名（agents/claude/plan.mjs 的 appendParts）；need = 要哪些工具才说得通，预设把工具收窄后自动不带。
// 没列进来的段（联网搜索、深度研究、插件每轮追加、会话来历、调试）跟着那一轮的具体情况走，不给开关。
export const SECTIONS = Object.freeze([
  { id: 'identity', group: 'base', parts: ['identity'], need: 'none' },
  { id: 'host', group: 'base', parts: ['host'], need: 'none' },
  { id: 'hostTools', group: 'base', parts: ['hostTools'], need: 'all' },
  { id: 'proc', group: 'base', parts: ['proc'], need: 'all' },
  { id: 'autoMode', group: 'base', parts: ['autoMode'], need: 'all' },
  { id: 'deliver', group: 'base', parts: ['deliver'], need: 'write' },
  { id: 'media', group: 'tools', parts: ['media'], need: 'all' },
  { id: 'browser', group: 'tools', parts: ['browser', 'chrome'], need: 'all' },
  { id: 'terminal', group: 'tools', parts: ['terminal'], need: 'all' },
  { id: 'workspace', group: 'tools', parts: ['workspace'], need: 'all' },
  { id: 'bridge', group: 'tools', parts: ['bridge'], need: 'all' },
  { id: 'device', group: 'tools', parts: ['device'], need: 'all' },
  { id: 'phoneFs', group: 'tools', parts: ['phoneFs'], need: 'all' },
  { id: 'phoneControl', group: 'tools', parts: ['phoneControl', 'noPhone'], need: 'all' },
  { id: 'sessions', group: 'collab', parts: ['sessions'], need: 'all' },
  { id: 'collab', group: 'collab', parts: ['collab'], need: 'all' },
  { id: 'memory', group: 'collab', parts: ['collabMemory'], need: 'all' },
  { id: 'pr', group: 'collab', parts: ['pr'], need: 'all' },
  { id: 'plugins', group: 'collab', parts: ['plugins'], need: 'all' },
  { id: 'dispatch', group: 'collab', parts: ['dispatch'], need: 'all', skills: true },
]);
export const SECTION_IDS = Object.freeze(SECTIONS.map((s) => s.id));
export const SECTION_OF_PART = Object.freeze(Object.fromEntries(SECTIONS.flatMap((s) => s.parts.map((p) => [p, s.id]))));

const RANK = { none: 0, read: 1, write: 2, all: 3 };
/** 这一段在预设的工具范围下说不说得通（与开关无关）。 */
export const sectionUsable = (s, preset) => RANK[preset.tools] >= RANK[s.need] && !(s.skills && !preset.skills) && !(s.id === 'memory' && preset.mem === 'none');

/** 预设留下的分段：没有开关的段照旧（工具收窄时一并去掉，它们讲的都是工具）。 */
export function filterParts(parts, preset) {
  const by = Object.fromEntries(SECTIONS.map((s) => [s.id, s]));
  return parts.filter(([name]) => {
    const s = by[SECTION_OF_PART[name]];
    if (!s) return preset.tools === 'all' || name === 'family';
    return !preset.off.includes(s.id) && sectionUsable(s, preset);
  });
}
