// @ts-check
// 各分页共用 › Agent 接入
import { t, tc } from '../../lib/i18n.js';
import { signedIn } from './make.js';

/** @type {import('./types').Cond} */
const keys = { plugin: 'agent-api' };
/** @type {import('./types').Cond} */
const mcp = { plugin: 'connector' };
/** 接入规则归服务器，只有管理员改得了；别的人只看得到开没开 @type {import('./types').Cond} */
const rules = { is: 'connector.manage' };

/** @type {import('./types').Page} */
const access = {
  // 密钥和 MCP 接入是两个插件，任一开着就有这一页
  id: 'shared/access', group: 'shared', title: t('Agent 接入'), icon: 'agentapi', owner: 'account', when: [signedIn, { any: [[keys], [mcp]] }], sections: [
    { id: 'address', title: t('地址'), when: [keys], rows: [
      { type: 'status', id: 'access.agent', label: t('Agent 入口'), bind: 'access.agent', sub: { ref: 'access.agentText' }, acts: [{ id: 'copy', label: t('复制'), act: 'access.copyAgent', done: t('已复制') }] },
      { type: 'status', id: 'access.manual', label: t('项目手册'), bind: 'access.manual', sub: { ref: 'access.manualText' }, acts: [{ id: 'open', label: t('打开'), act: 'access.openManual' }, { id: 'copy', label: t('复制'), act: 'access.copyManual', done: t('已复制') }] },
    ] },
    { id: 'keys', title: t('我的密钥'), when: [keys], note: t('密钥拥有与你的账号相同的权限。'), rows: [
      { type: 'list', id: 'access.keys', label: t('我的密钥'), items: 'access.keys', empty: t('暂无密钥') },
      { type: 'panel', id: 'access.new', panel: 'AccessKey', find: [{ row: 'access.create', label: t('生成密钥'), when: [{ not: [{ is: 'access.fresh' }] }] }] },
    ] },
    { id: 'mcp', title: t('MCP 接入'), when: [mcp], note: (cx) => (cx.read('connector.grants') === 0 ? t('在 Claude 的「添加自定义连接器」中填写此地址。') : ''), rows: [
      { type: 'status', id: 'connector.url', label: t('连接地址'), bind: 'connector.url', sub: { ref: 'connector.urlText' }, acts: [{ id: 'copy', label: t('复制'), act: 'connector.copyUrl', done: t('已复制') }] },
      { type: 'status', id: 'connector.state', label: t('状态'), bind: 'connector.state' },
    ] },
    { id: 'grants', title: t('已授权的应用'), when: [mcp, { is: 'connector.url' }], rows: [
      { type: 'panel', id: 'connector.grants', panel: 'AccessGrants', uses: ['connector.grants'] },
      { type: 'link', id: 'connector.log', label: t('调用记录'), go: { page: 'shared/access-log' } },
    ] },
    { id: 'apps', title: t('登记的应用'), when: [mcp, { is: 'connector.url' }], rows: [
      { type: 'list', id: 'connector.apps', label: t('登记的应用'), items: 'connector.apps', empty: t('暂无登记的应用') },
      { type: 'panel', id: 'connector.new', panel: 'AccessApp', find: [{ row: 'connector.register', label: t('登记应用'), when: [{ not: [{ is: 'connector.fresh' }] }] }] },
    ] },
    { id: 'rules', title: t('接入规则'), owner: 'server', admin: true, when: [mcp, rules], rows: [
      { type: 'toggle', id: 'connector.enabled', label: t('启用'), bind: 'connector.enabled' },
      { type: 'toggle', id: 'connector.allowFull', label: t('允许完全访问'), bind: 'connector.allowFull',
        confirm: { on: [true], title: t('允许完全访问？'), body: t('获得完全访问授权的应用可读写服务器上的文件、执行命令，并操作你的电脑与手机。'), yes: t('允许') } },
      { type: 'choice', id: 'connector.confirm', label: t('确认方式'), bind: 'connector.confirm',
        options: [{ value: 'bridge', label: t('在 Bridge 中批准') }, { value: 'client', label: t('仅在应用中确认') }, { value: 'none', label: tc('connector', '完全放行') }],
        confirm: { on: ['none'], title: t('完全放行？'), body: t('工具调用将直接执行，发送短信和拨打电话也不再确认。'), yes: tc('connector', '完全放行') } },
      { type: 'choice', id: 'connector.windowMin', label: t('同类调用免确认时长'), bind: 'connector.windowMin', when: [{ not: [{ is: 'connector.confirm', eq: 'none' }] }] },
      { type: 'choice', id: 'connector.defaultDevice', label: t('默认设备'), bind: 'connector.defaultDevice' },
    ] },
  ],
};

/** 调用记录：全部的一页，某个应用的一页 @param {boolean} one @returns {import('./types').Section[]} */
const log = (one) => [{ id: 'log', title: (cx, at) => { const n = Number(cx.read('connector.log', at)); return n ? t('{n} 次调用', { n }) : t('最近调用'); }, acts: [
  ...(one ? [{ id: 'all', label: t('显示全部'), act: /** @type {const} */ ('connector.allLog') }] : []),
  { id: 'refresh', label: t('刷新'), act: 'connector.refreshLog', busy: t('正在刷新…') },
], rows: [{ type: 'panel', id: one ? 'connector.appLog' : 'connector.allLog', panel: 'AccessLog', uses: ['connector.log'] }] }];

/** @type {import('./types').Page[]} */
const pages = [
  access,
  { id: 'shared/access-log', group: 'shared', parent: 'shared/access', title: t('调用记录'), owner: 'account', width: 'wide', when: [signedIn, mcp], sections: log(false) },
  { id: 'shared/access-app-log', group: 'shared', parent: 'shared/access', title: t('调用记录'), owner: 'account', width: 'wide', when: [signedIn, mcp], arg: { title: 'connector.grantName', exists: 'connector.grantExists' }, sections: log(true) },
];
export default pages;
