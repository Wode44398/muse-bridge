// 系统提示词页里 Claude Code 这一家：接口、分段目录、名称、能力、型号与项目从哪来。
// 别家照这个形状各写一份，放在自己的 settings/ext/<家>/prompt-product.js
import { SECTIONS, sectionUsable } from '../../../../../src/runtime/claude-prompt/sections.mjs';
import { api } from '../../../lib/api.js';
import { claudeDefaultModel, loadCaps } from '../../../lib/caps.js';
import { t } from '../../../lib/i18n.js';
import { claudePresets } from '../../../lib/promptPresets.svelte.js';
import { GROUPS, SRCS, noteLoss, noteName, srcName } from './labels.js';
import { ORDER } from './segs.js';

export const claudeProduct = {
  id: 'claude', name: 'Claude Code', store: claudePresets,
  /** 各行 id 的前缀：设置清单里行 id 全局不能重名，每家各用各的 */
  row: 'prompt.',
  /** 能调的项；没有的整行不出现 */
  can: { md: true, mem: true, tools: true, skills: true, attach: true },
  srcs: SRCS, srcName, groups: GROUPS,
  /** 全文各章的先后 */
  order: ORDER,
  /** 固定添加的那一块是谁加的，与章首的说明 */
  fixSrc: 'official',
  fixTip: (view) => t('由 Claude Code 固定加入，不可更改。环境信息在发送时生成，未计入合计。') + (view?.git ? '' : t('正文已更改，Git 状态不再自动附带。')),
  /** 随项目带上的说明文件叫什么，与那一章的说明；varies 是没选项目时还缺哪几样 */
  mdName: (x) => (x.scope === 'user' ? t('CLAUDE.md（全局）') : x.scope === 'local' ? 'CLAUDE.local.md' : t('CLAUDE.md（项目）')),
  localTip: (s, varies) => (s?.tools !== 'all' ? t('随系统提示词发送。') : s.mem === 'all' ? t('CLAUDE.md 与记忆索引由 Claude Code 在对话开始时载入，其余记忆随系统提示词发送。') : t('由 Claude Code 在对话开始时载入，不属于系统提示词。'))
    + (varies.length ? (varies.includes('md') ? (varies.includes('mem') ? t('各项目另有自己的 CLAUDE.md 与记忆，选择预览项目后显示。') : t('各项目另有自己的 CLAUDE.md，选择预览项目后显示。')) : t('各项目另有自己的记忆，选择预览项目后显示。')) : ''),
  /** 说明的分段目录，与某一段在这套预设里用不用得上 @returns {any[]} */
  sections: () => SECTIONS, usable: sectionUsable,
  /** 目录里没有的 Bridge 段也列进全文 */
  loose: false,
  /** 附加文件改了，对话当场跟着变（提示缓存因此失效）；false = 只在新对话里读 */
  live: true,
  noteName, noteLoss,
  words: {
    official: () => t('随 Claude Code 更新'), tweak: () => t('未改动的部分随 Claude Code 更新'), rewrite: () => t('内容不随 Claude Code 更新'),
    versus: (v) => t('与 Claude Code {v} 对比', { v }), conflict: (n) => t('官方更新了你改过的 {n} 处', { n }), hint: () => t('仅影响 Claude 读到的说明，权限不变。'),
  },
  /** 预览能选的型号，与没选过时用哪个 @returns {Promise<{ list: { value: string, label: string }[], first: string }>} */
  async models() {
    const c = await loadCaps();
    return { list: (c?.claude?.models ?? []).filter((m) => /^claude-/.test(m.id)).map((m) => ({ value: m.id, label: m.label || m.name || m.id })), first: claudeDefaultModel(c) };
  },
  /** 能指派的项目 @returns {Promise<{ path: string, name: string }[]>} */
  projects: async () => ((await api.claudeProjects()).projects || []).filter((p) => !p.quick),
};
