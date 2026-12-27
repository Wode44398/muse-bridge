// @ts-check
// i18n-ignore-file
// 只给 tsc 编译，不运行、没人引用：清单里会用到的写法各留一行，类型改窄了这里先报错。写错的也要拦得住，@ts-expect-error 就是查这个。
import { claude, dimensio, studio } from './manifest/make.js';

/** @type {import('./manifest/types').Row[]} */
export const rows = [
  { type: 'link', id: 'x.y', label: 'x', go: { sheet: 'codex/Rename', title: '重命名' } },
  // @ts-expect-error 弹层要有标题
  { type: 'link', id: 'x.z', label: 'x', go: { sheet: 'Rename' } },
  // 引用注册表的行另写外观
  studio('saveDir', { picker: 'folder', placeholder: '工作空间根目录' }),
  studio('defaults', { part: 'image', search: true }),
  claude('questionTimeout', { as: 'segment' }),
  claude('compactFrac', { slider: true, live: true, step: 5, unit: '%', empty: () => '自动' }),
  claude('replyLanguage', { search: true, preview: 'claude.hear' }),
  claude('enableWorkflows', { go: { page: 'agents/claude/dispatch' } }),
  claude('branchPrefix', { clear: true }),
  dimensio('branchPrefix', { lines: 1 }),
  // @ts-expect-error 没有这种外观
  claude('questionTimeout', { as: 'dropdown' }),
  // @ts-expect-error 范围和选项是校验规则，只归注册表
  claude('compactFrac', { max: 90 }),
  // @ts-expect-error id 固定是「注册表.键」
  claude('keepAwake', { id: 'x.y' }),
];

/** @type {import('./manifest/types').Item[]} */
export const items = [
  { id: 'a', title: '账号甲', mark: 'claude', tags: ['使用中'], meters: [{ label: '5 小时', value: 0.4 }, { label: '本周', value: 0.9, text: '90%', tone: 'warn' }], acts: [{ id: 'up', icon: 'up', label: '上移', act: 'x.up' }] },
  // @ts-expect-error 画不出来的字段不许写
  { id: 'b', title: '账号乙', progress: 0.4 },
];
