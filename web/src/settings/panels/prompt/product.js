// 系统提示词页里 Claude 以外各家的共同底子：正文、追加内容、附加文件、说明开关、适用项目五样。
// 分段目录由接口给；记忆、CLAUDE.md、工具范围、技能、附件展开这几样没有。各家只补名称、后果、型号与项目。
import { t } from '../../../lib/i18n.js';
import { GROUPS, SRCS, fileName, noteLoss, noteName, srcName, wordsOf } from './labels.js';
import { ORDER } from './segs.js';

/**
 * @param {{ id: string, name: string, store: any, notes: () => Record<string, string>, losses: () => Record<string, string>,
 *   models: () => Promise<{ list: { value: string, label: string }[], first: string }>, projects: () => Promise<{ path: string, name: string }[]>, more?: Record<string, any> }} o
 *   notes 与 Claude 不同名的分段；losses 关掉后的影响，空串 = Claude 那句在这里不成立；more 盖掉下面的缺省（有规则文件、固定添加的那家用）
 */
export const createProduct = ({ id, name, store, notes, losses, models, projects, more = {} }) => ({
  id, name, store, row: id + 'Prompt.',
  can: { md: false, mem: false, tools: false, skills: false, attach: false },
  srcs: SRCS.filter((x) => x !== 'local'), srcName, groups: GROUPS, order: ORDER,
  fixSrc: 'official', fixTip: () => '', mdName: (x) => fileName(x.path), localTip: () => '',
  /** @returns {any[]} */
  sections: () => store.pp.sections, usable: () => true,
  // 工作目录一类没有开关的段照样发给模型，全文与用量里要看得到
  loose: true,
  live: false,
  noteName(key) {
    const own = notes()[key], shared = noteName(key);
    return own ?? (shared === key ? t('其他说明') : shared);
  },
  noteLoss: (key) => losses()[key] ?? noteLoss(key),
  words: wordsOf(name),
  models, projects, ...more,
});
