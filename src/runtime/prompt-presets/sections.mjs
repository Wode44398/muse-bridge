// 说明分段的目录工具（Codex、Antigravity 用；Claude 的分段还要看工具范围，在 claude-prompt/sections.mjs）。
// 目录里一项管一段或几段：{ id, group, parts? }，parts 缺省就是 [id]。没登记进目录的段不给开关，照旧保留。

export function sectionKit(list) {
  const SECTIONS = Object.freeze(list.map((s) => ({ need: 'none', parts: [s.id], ...s })));
  const ofPart = Object.fromEntries(SECTIONS.flatMap((s) => s.parts.map((p) => [p, s.id])));
  return {
    SECTIONS,
    SECTION_IDS: Object.freeze(SECTIONS.map((s) => s.id)),
    /** 段名 → 管它的那一项；没登记的给 undefined */
    sectionOf: (part) => ofPart[part],
    /** [[段名, 文字]…] 里预设留下的 */
    filterParts: (parts, preset) => parts.filter(([name, text]) => text && !(ofPart[name] && preset.off.includes(ofPart[name]))),
    /** 设置页的目录 */
    catalog: () => SECTIONS.map(({ id, group, need }) => ({ id, group, need, skills: false })),
  };
}
