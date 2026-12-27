// @ts-check
// 插件：各插件自己的面板、管理插件
import { t } from '../../lib/i18n.js';
import { admin, signedIn } from './make.js';

/** @type {import('./types').When} */
const manager = [admin, { probe: 'extensions' }];
/** 清单页的一节：标题归外壳，正文是同一个面板的一段 @param {string} part @param {import('./types').Find[]} [find] @returns {import('./types').Row} */
const list = (part, find) => ({ type: 'panel', id: `plugins.${part}`, panel: 'PluginList', uses: ['pluginAdmin.list'], props: { part }, ...(find ? { find } : {}) });

/** @type {import('./types').Page[]} */
const pages = [
  // 安卓 App 不进这一页：交给原生另起一页（settings/plugin.js）
  { id: 'plugins/panel', group: 'plugins', title: t('插件'), icon: 'extensions', owner: 'account', width: 'full', when: [signedIn],
    arg: { title: 'plugins.panelTitle', exists: 'plugins.hasPanel', list: 'plugins.panels' }, sections: [
      { id: 'page', rows: [{ type: 'panel', id: 'plugins.page', panel: 'PluginPage' }] },
    ] },
  { id: 'plugins/manage', group: 'plugins', title: t('管理插件'), icon: 'extensions', owner: 'server', width: 'wide', attention: 'plugins.updates', when: manager, sections: [
    { id: 'updates', title: t('可更新'), when: [{ is: 'pluginAdmin.updates' }], rows: [list('updates')] },
    { id: 'installed', title: t('已安装'), rows: [list('installed')] },
    { id: 'add', title: t('安装插件'), rows: [
      { type: 'action', id: 'plugins.zip', label: t('上传 ZIP'), act: 'pluginAdmin.upload', value: 'pluginAdmin.zip', verb: t('选择文件'), qa: 'skip' },
      { type: 'link', id: 'plugins.folder', label: t('登记本机目录'), go: { sheet: 'PluginFrom', title: t('登记本机插件目录'), arg: 'folder' } },
      { type: 'link', id: 'plugins.github', label: t('从 GitHub 安装'), go: { sheet: 'PluginFrom', title: t('从 GitHub 安装插件'), arg: 'github' } },
      { type: 'action', id: 'plugins.newApp', label: t('新建应用'), act: 'pluginAdmin.newApp', verb: t('交给 Claude'), qa: 'skip' },
    ] },
    { id: 'pages', title: t('分页'), acts: [{ id: 'upload', label: t('上传离线包'), act: 'pluginAdmin.uploadModule' }], rows: [{ type: 'panel', id: 'plugins.pages', panel: 'PluginModules', uses: ['pluginAdmin.list'] }] },
    { id: 'market', title: t('插件市场'), acts: [{ id: 'check', label: t('检查更新'), act: 'pluginAdmin.check', busy: t('正在检查…'), done: t('已检查') }], rows: [list('market')] },
    { id: 'builtin', rows: [list('builtin', [{ row: 'plugins.builtins', label: t('Bridge 内置') }])] },
    { id: 'more', rows: [
      { type: 'link', id: 'plugins.grants', label: t('页面权限'), go: { page: 'me/grants' }, when: [{ is: 'pluginAdmin.pagePerms' }] },
    ] },
  ] },
  { id: 'plugins/detail', group: 'plugins', parent: 'plugins/manage', title: t('插件详情'), owner: 'server', when: manager,
    arg: { title: 'pluginAdmin.name', exists: 'pluginAdmin.exists' }, status: ['pluginAdmin.from'], sections: [
      { id: 'item', rows: [{ type: 'panel', id: 'plugins.item', panel: 'PluginItem', uses: ['pluginAdmin.list'] }] },
    ] },
  { id: 'plugins/entry', group: 'plugins', parent: 'plugins/manage', title: t('市场中的插件'), owner: 'server', when: manager,
    arg: { title: 'pluginAdmin.entryName', exists: 'pluginAdmin.entryExists' }, status: ['pluginAdmin.entryFrom'], sections: [
      { id: 'item', rows: [{ type: 'panel', id: 'plugins.entry', panel: 'PluginEntry', uses: ['pluginAdmin.list', 'pluginAdmin.entryName'] }] },
    ] },
  { id: 'plugins/publish', group: 'plugins', parent: 'plugins/manage', title: t('发布到社区'), owner: 'server', when: manager,
    arg: { title: 'pluginAdmin.publishTitle', exists: 'pluginAdmin.exists' }, status: ['pluginAdmin.publishFrom'], sections: [
      { id: 'form', rows: [{ type: 'panel', id: 'plugins.publish', panel: 'PluginPublish', uses: ['pluginAdmin.list'] }] },
    ] },
];
export default pages;
