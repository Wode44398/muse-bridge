// @ts-check
// 各分页共用 › 技能与连接器
import { t } from '../../lib/i18n.js';
import { admin, signedIn } from './make.js';

/** 一类一个标签，正文是同一个面板 @param {string} type @param {import('./types').Find} find @returns {import('./types').Section} */
const kind = (type, find) => ({ id: type, tab: type, rows: [{ type: 'panel', id: `skills.${type}s`, panel: 'Skills', uses: ['skills.list'], props: { type }, find: [find] }] });

/** @type {import('./types').Page[]} */
const pages = [
  { id: 'shared/skills', group: 'shared', title: t('技能与连接器'), icon: 'tiles', owner: 'account', width: 'wide', when: [signedIn, { probe: 'extensions' }],
    // 成员只有技能
    tabs: [{ id: 'skill', title: t('技能') }, { id: 'connector', title: t('连接器'), when: [admin] }, { id: 'plugin', title: t('Claude 插件'), when: [admin] }],
    sections: [kind('skill', { row: 'skills.skill', label: t('上传技能') }), kind('connector', { row: 'skills.connector', label: t('添加连接器') }), kind('plugin', { row: 'skills.plugin', label: t('管理 Claude 插件市场') })] },
  // 地址里写着看的是哪一个：item:<id>、pkg:<包>、mk:<类>:<键>（state/skills.svelte.js）
  { id: 'shared/skill', group: 'shared', parent: 'shared/skills', title: t('技能与连接器'), owner: 'account', width: 'wide', when: [signedIn, { probe: 'extensions' }],
    arg: { title: 'skills.name', exists: 'skills.exists' }, status: ['skills.kind', 'skills.size', 'skills.day'], sections: [
      { id: 'item', rows: [{ type: 'panel', id: 'skills.item', panel: 'SkillItem', uses: ['skills.list', 'skills.name'] }] },
    ] },
];
export default pages;
