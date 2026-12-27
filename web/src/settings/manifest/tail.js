// @ts-check
// 根页末尾没有组标题的几行：提交反馈、关于
import { t, tc } from '../../lib/i18n.js';
import { signedIn } from './make.js';

/** 有包才给下载；没有就给发布页，发布页也没有就只写状态 @param {string} id @param {string} name @returns {import('./types').Act[]} */
const getting = (id, name) => [
  { id: 'get', label: t('下载'), act: /** @type {import('./types').Ref} */ (`download.get${name}`), done: t('已开始下载'), when: [{ is: /** @type {import('./types').Ref} */ (`download.${id}`) }] },
  { id: 'page', label: t('前往发布页'), act: /** @type {import('./types').Ref} */ (`download.open${name}`), when: [{ not: [{ is: /** @type {import('./types').Ref} */ (`download.${id}`) }] }, { is: /** @type {import('./types').Ref} */ (`download.${id}Page`) }] },
];

/** @type {import('./types').Page[]} */
const pages = [
  { id: 'tail/feedback', group: 'tail', title: t('提交反馈'), icon: 'feedback', owner: 'account', when: [signedIn, { plugin: 'feedback' }], sections: [
    { id: 'form', rows: [{ type: 'panel', id: 'feedback.main', panel: 'Feedback', find: [{ row: 'feedback.files', label: t('添加图片或视频') }] }] },
  ] },
  { id: 'tail/about', group: 'tail', title: t('关于'), icon: 'about', owner: 'device', value: 'about.version', attention: 'about.unread', sections: [
    { id: 'version', rows: [
      { type: 'status', id: 'about.version', label: tc('about', '版本'), bind: 'about.product' },
      { type: 'status', id: 'about.build', label: t('构建'), bind: 'about.build' },
      { type: 'status', id: 'about.client', label: tc('about', '客户端版本'), bind: 'about.client' },
      { type: 'status', id: 'about.server', label: t('服务器版本'), bind: 'about.server', owner: 'server' },
    ] },
    { id: 'more', rows: [
      { type: 'link', id: 'about.changelog', label: t('更新日志'), go: { page: 'tail/changelog' }, value: 'about.news' },
      { type: 'link', id: 'about.get', label: t('获取 App 与桌面客户端'), go: { page: 'tail/get' }, when: [signedIn, { on: ['web', 'desktop'] }, { is: 'download.any' }] },
    ] },
    // 只在新旧两套设置并存时有。不看身份，进得来的人都要能退回去
    { id: 'shell', rows: [
      { type: 'action', id: 'general.oldShell', label: t('旧版设置'), act: 'general.oldShell', verb: t('返回'), palette: false, qa: 'skip' },
    ] },
  ] },
  { id: 'tail/changelog', group: 'tail', parent: 'tail/about', title: t('更新日志'), owner: 'server', width: 'wide', sections: [
    { id: 'list', rows: [{ type: 'panel', id: 'changelog.list', panel: 'Changelog' }] },
  ] },
  // 网页有两个下载和二维码；桌面客户端只有二维码，出不了码时整页不出，由 download.any 回答；安卓 App 没有
  { id: 'tail/get', group: 'tail', parent: 'tail/about', title: t('获取 App 与桌面客户端'), owner: 'server', when: [signedIn, { on: ['web', 'desktop'] }, { is: 'download.any' }], sections: [
    { id: 'files', when: [{ on: 'web' }], rows: [
      { type: 'status', id: 'get.desktop', label: t('桌面客户端'), bind: 'download.desktop', acts: getting('desktop', 'Desktop'), qa: 'skip' },
      { type: 'status', id: 'get.android', label: t('安卓 App'), bind: 'download.android', acts: getting('android', 'Android'), qa: 'skip' },
    ] },
    { id: 'scan', title: t('扫码下载安卓 App'), when: [{ is: 'download.qr' }], rows: [{ type: 'panel', id: 'get.qr', panel: 'AppQr' }] },
  ] },
];
export default pages;
