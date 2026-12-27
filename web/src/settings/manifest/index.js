// @ts-check
// 清单总表。每页写在自己那份里，页的次序就是文件里的次序；这里只管组，加页不用动这个文件。
// 写清单的规则由 core/check.js 查，报到「哪份清单 › 哪页 › 哪节 › 哪行」。
import { t, tc } from '../../lib/i18n.js';
import { admin } from './make.js';
import me from './me.js';
import claude from './claude.js';
import codex from './codex.js';
import agy from './agy.js';
import dimensio from './dimensio.js';
import studio from './studio.js';
import plugins from './plugins.js';
import models from './models.js';
import skills from './skills.js';
import collab from './collab.js';
import access from './access.js';
import device from './device.js';
import server from './server.js';
import tail from './tail.js';

/** 清单名 → 它的页。快照与旧文件指纹按这个名字分文件 @type {Record<string, import('./types').Page[]>} */
export const FILES = { me, claude, codex, agy, dimensio, studio, plugins, models, skills, collab, access, device, server, tail };

export const PAGES = Object.values(FILES).flat();

/** @type {import('./types').Group[]} */
export const GROUPS = [
  { id: 'me', title: t('我') },
  { id: 'agents', title: t('分页'),
    head: [
      { type: 'status', id: 'root.setup', bind: 'agents.setupTodo', when: [admin, { is: 'agents.setupTodo' }], qa: 'skip',
        label: (cx) => t('{n} 个分页尚未完成设置', { n: Number(cx.read('agents.setupTodo')) || 0 }),
        acts: [{ id: 'go', label: t('继续设置'), act: 'agents.nextSetup' }] },
    ],
    foot: [
      { type: 'link', id: 'root.addPage', label: t('添加分页'), go: { page: 'plugins/manage', row: 'pages' } },
    ] },
  { id: 'plugins', title: t('插件') },
  { id: 'shared', title: t('各分页共用') },
  { id: 'device', title: (cx) => (cx.on === 'desktop' ? t('此电脑') : cx.on === 'android' ? tc('page', '此手机') : t('此浏览器')) },
  { id: 'server', collapse: true, title: (cx) => { const name = cx.read('service.name'); return name ? t('服务器 · {name}', { name: String(name) }) : t('服务器'); } },
  { id: 'tail', title: '' },
];
