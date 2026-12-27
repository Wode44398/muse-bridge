// @ts-check
// 各分页共用 › 模型中心
import { t, tc } from '../../lib/i18n.js';
import { admin, signedIn } from './make.js';

/** @type {import('./types').Page[]} */
const pages = [
  // 管理员看总览在不在，成员看能不能自定义 API，都由 hub 这一项探
  { id: 'shared/models', group: 'shared', title: t('模型中心'), icon: 'modelhub', owner: 'account', width: 'wide', when: [signedIn, { probe: 'hub' }],
    tabs: [{ id: 'services', title: tc('model-hub', '模型服务') }, { id: 'search', title: t('搜索资源'), when: [admin, { is: 'models.search' }] }], sections: [
      { id: 'services', tab: 'services', title: tc('model-hub', '服务'), acts: [{ id: 'add', label: t('添加服务'), act: 'models.add', when: [{ is: 'models.canAdd' }] }], rows: [
        { type: 'panel', id: 'models.services', panel: 'ModelHub', uses: ['models.list'] },
      ] },
      { id: 'accounts', tab: 'services', when: [admin, { probe: 'claudePool' }], rows: [
        { type: 'link', id: 'models.accounts', label: t('Claude 订阅账号'), go: { page: 'agents/claude/accounts' }, value: 'claudePool.count' },
      ] },
      { id: 'advanced', tab: 'services', title: t('高级'), fold: true, owner: 'server', when: [admin, { is: 'models.hasPrefs' }], rows: [
        { type: 'toggle', id: 'models.agentMediaConfig', label: t('允许 agent 修改模型中心的媒体配置'), bind: 'models.agentMediaConfig' },
      ] },
      { id: 'sources', tab: 'search', title: t('搜索源'), owner: 'server', acts: [{ id: 'add', label: t('添加搜索源'), act: 'modelSearch.add' }], rows: [
        { type: 'panel', id: 'models.sources', panel: 'ModelSearch', uses: ['modelSearch.list'] },
        { type: 'action', id: 'models.probe', label: t('全部测速'), act: 'modelSearch.probe', verb: t('开始'), busy: t('测速中…'), qa: 'skip' },
        { type: 'link', id: 'models.try', label: t('测试搜索'), go: { act: 'modelSearch.try' } },
      ] },
      { id: 'agents', tab: 'search', title: t('各 agent 搜索接管'), owner: 'server', rows: [{ type: 'list', id: 'models.takeover', label: t('各 agent 搜索接管'), items: 'modelSearch.agents' }] },
      { id: 'budget', tab: 'search', title: t('预算与抓取'), owner: 'server', rows: [
        { type: 'number', id: 'models.maxResults', label: t('单次返回结果上限'), bind: 'modelSearch.maxResults', min: 3, max: 15, unit: t('条') },
        { type: 'number', id: 'models.maxChars', label: t('单条摘要字数上限'), bind: 'modelSearch.maxChars', min: 200, max: 1200, step: 100, unit: t('字') },
        { type: 'number', id: 'models.timeoutSec', label: t('搜索总超时'), bind: 'modelSearch.timeoutSec', min: 5, max: 60, step: 5, unit: t('秒') },
        { type: 'status', id: 'models.tokens', label: t('预估单次上下文消耗'), bind: 'modelSearch.tokens' },
        { type: 'choice', id: 'models.cacheMin', label: t('查询结果缓存'), bind: 'modelSearch.cacheMin', options: [{ value: 0, label: tc('开关', '关闭') }, { value: 5, label: t('5 分钟') }, { value: 15, label: t('15 分钟') }, { value: 60, label: t('1 小时') }] },
        { type: 'choice', id: 'models.fetchMode', label: t('网页正文抓取'), bind: 'modelSearch.fetchMode', options: [{ value: 'snippet', label: t('仅用搜索摘要') }, { value: 'short', label: t('摘要过短时抓取正文') }, { value: 'browser', label: t('交由侧边浏览器') }] },
        { type: 'toggle', id: 'models.shareMembers', label: t('与成员共享'), bind: 'modelSearch.shareMembers', when: [{ multiUser: true }] },
      ] },
    ] },
];
export default pages;
