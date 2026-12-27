// 全部搜索词，按 id 合成一张表。各份自己的文件由那份清单的主人改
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

/** @type {Record<string, string>} */
export default { ...me, ...claude, ...codex, ...agy, ...dimensio, ...studio, ...plugins, ...models, ...skills, ...collab, ...access, ...device, ...server, ...tail };
