// @ts-check
// 写清单时的几样公用件：引用注册表的行、最常见的出现条件。
// 用法：rows: [claude('keepAwake'), claude('keepAwakeOnBattery', { indent: true }), studio('defaults', { part: 'image' })]

import { t } from '../../lib/i18n.js';

/**
 * @param {import('./types').RegId} from
 * @returns {(key: string, more?: Omit<Partial<import('./types').RegRow>, 'type' | 'from' | 'key'>) => import('./types').RegRow}
 */
const reg = (from) => (key, more = {}) => ({ type: 'reg', from, key, ...more });
export const claude = reg('claude');
export const studio = reg('studio');
export const dimensio = reg('dimensio');

/**
 * 分页首页顶上「差什么才能用」的几行，五家共用：没装的就地安装，没登录、没接服务的给去处。键见 adapters/agents.svelte.js
 * @param {import('./types').AgentId} id @param {import('./types').Go} go 登录或接服务去哪里 @param {import('./types').When} [when] 去处本身的条件
 * @param {string} [label] 不叫「登录」的另写（配置模型服务）
 * @returns {import('./types').Row[]}
 */
export const agentSetup = (id, go, when = [], label = t('登录')) => [
  { type: 'action', id: `${id}Setup.install`, label: t('未安装扩展'), sub: { ref: `agents.size.${id}` }, act: `agents.install.${id}`, verb: t('安装'), busy: t('正在安装…'), when: [{ is: `agents.need.${id}`, eq: 'install' }, { is: `agents.remote.${id}` }], qa: 'skip' },
  { type: 'link', id: `${id}Setup.upload`, label: t('未安装扩展'), sub: t('此服务器无法在线安装，请上传离线包'), go: { page: 'plugins/manage', row: 'pages' }, when: [{ is: `agents.need.${id}`, eq: 'install' }, { not: [{ is: `agents.remote.${id}` }] }] },
  { type: 'link', id: `${id}Setup.login`, label, sub: t('完成后即可使用'), go, when: [{ is: `agents.need.${id}`, eq: 'login' }, ...when] },
];

/**
 * 分页首页的「常用」：别的页里的几行原样再画，最多六行。写那几行的键：行 id 和键相同的才能放进来
 * @param {import('./types').AgentId} id @param {import('./types').Ref[]} refs @returns {import('./types').Row}
 */
export const agentCommon = (id, refs) => ({ type: 'panel', id: `${id}.common`, panel: 'AgentCommon', uses: refs, own: true, props: { rows: refs } });

/**
 * 这一家装好了、开着、这台服务器上跑得了：关着的、没装的只剩页头的开关和安装，别的接口一律拒绝。没登录的照样能先改设置
 * @param {import('./types').AgentId} id @returns {import('./types').Cond}
 */
export const usable = (id) => ({ is: `agents.need.${id}`, in: ['', 'login'] });

/** @type {import('./types').Cond} */
export const signedIn = { not: [{ who: 'guest' }] };
/** @type {import('./types').Cond} */
export const admin = { who: 'admin' };
/** 能跑命令的身份：管理员和完全信任的成员 @type {import('./types').Cond} */
export const shell = { who: 'trusted' };
/** 能进服务器管理：管理员，且从服务器本机来或开着远程管理 @type {import('./types').Cond} */
export const inside = { probe: 'serverAdmin' };
/** 不是平台托管的实例 @type {import('./types').Cond} */
export const selfHosted = { hosted: false };

/**
 * 没搬的页欠着的注册表键：owes('claude', 'replyLanguage promptSuggestions')
 * @param {import('./types').RegId} from
 * @param {string} keys
 * @returns {import('./types').Ref[]}
 */
export const owes = (from, keys) => keys.split(' ').map((k) => /** @type {import('./types').Ref} */ (`${from}.${k}`));
