// @ts-check
// 各分页共用 › 协作
import { t, tc } from '../../lib/i18n.js';
import { claude } from './make.js';

/** @type {import('./types').When} */
const on = [{ probe: 'collab' }];
/** 设为协作空间在四个分页侧栏的文件夹菜单里，这里只调它们的设置 */
const LIMITS = { maxLive: t('同时运行的会话'), maxChildren: t('单个会话可派出的会话'), maxStreak: t('连续自动轮次'), maxDepth: t('派发层数') };
/** 四项上限，全局与每个协作空间各一份 @param {'collab' | 'space'} from @returns {import('./types').Row[]} */
const limits = (from) => Object.entries(LIMITS).map(([k, label]) => ({ type: 'choice', id: `${from}.${k}`, label, bind: `${from}.${k}` }));

/** @type {import('./types').Page} */
const home = {
  id: 'shared/collab', group: 'shared', title: t('协作'), icon: 'collab', owner: 'account', value: 'collab.count', when: on, sections: [
    { id: 'spaces', title: tc('list', '协作空间'), note: (cx) => (cx.read('collab.spaces') === 0 ? t('在任一分页侧栏中右键点击或长按文件夹，选择「设为协作空间」。') : ''), rows: [{ type: 'panel', id: 'collab.spaces', panel: 'CollabSpaces', uses: ['collab.spaces'] }] },
    { id: 'limits', title: t('全局上限'), acts: [{ id: 'reset', label: t('恢复默认'), act: 'collab.resetLimits', busy: t('正在恢复…'), when: [{ is: 'collab.limitsChanged' }] }], rows: limits('collab') },
    { id: 'cards', title: t('审批'), note: t('包括插件标明须由本人批准的操作，以及删除会话、放宽权限。关闭后，助手可以代为批准。'), rows: [claude('userOnlyCards', { qa: 'write', confirm: 'ask' })] },
    { id: 'sessions', title: t('会话'), note: t('助手与插件可以开启后台会话：不进入最近列表，完成后不发送通知，在侧栏「后台」分组中查看。关闭后，后台会话按普通会话处理。'), rows: [claude('backgroundSessions')] },
    { id: 'hints', title: t('各 agent 专长'), rows: [{ type: 'list', id: 'collab.hints', label: t('各 agent 专长'), items: 'collab.hints' }] },
  ],
};

/** @type {import('./types').Page} */
const space = {
  id: 'shared/collab-space', group: 'shared', parent: 'shared/collab', title: t('协作空间'), owner: 'account', when: on, arg: { title: 'space.name', exists: 'space.exists', list: 'collab.spaces' }, sections: [
    { id: 'main', rows: [
      { type: 'status', id: 'space.folder', label: t('文件夹'), bind: 'space.folder', sub: { ref: 'space.folderText' } },
      { type: 'action', id: 'space.goal', label: t('新建目标'), act: 'space.goal', verb: t('新建'), qa: 'skip' },
    ] },
    { id: 'agents', title: t('参与的 agent'), when: [{ is: 'space.agents' }], rows: [{ type: 'list', id: 'space.agents', label: t('参与的 agent'), items: 'space.agents' }] },
    { id: 'dispatch', title: t('派发与上限'), acts: [{ id: 'follow', label: (cx) => (cx.read('space.followed') === false ? t('恢复默认') : t('全部跟随全局')), act: 'space.resetLimits', busy: t('正在恢复…'), when: [{ is: 'space.limitsChanged' }] }], rows: [
      { type: 'toggle', id: 'space.ask', label: t('派发前确认'), bind: 'space.ask' },
      ...limits('space'),
    ] },
    { id: 'memory', title: t('共用记忆'), rows: [
      { type: 'status', id: 'space.memory', label: t('记忆目录'), bind: 'space.memory', sub: { ref: 'space.memoryText' }, note: (cx, at) => String(cx.read('space.memoryWhy', at) || ''), qa: 'skip',
        acts: [{ id: 'pick', label: t('选择'), act: 'space.memoryPick', busy: t('处理中…') }] },
      { type: 'action', id: 'space.memoryAuto', label: t('恢复自动判定'), act: 'space.memoryAuto', verb: tc('space', '恢复'), busy: t('正在恢复…'), when: [{ is: 'space.pinned' }], qa: 'skip' },
    ] },
    { id: 'more', title: t('高级'), fold: true, rows: [{ type: 'toggle', id: 'space.debug', label: t('协作调试'), bind: 'space.debug' }] },
    { id: 'end', rows: [{ type: 'action', id: 'space.off', label: t('关闭协作'), act: 'space.off', busy: t('正在关闭…'), danger: true, confirm: 'ask', qa: 'skip' }] },
  ],
};

/** @type {import('./types').Page} */
const hint = {
  id: 'shared/collab-hint', group: 'shared', parent: 'shared/collab', title: t('专长'), owner: 'account', when: on, arg: { title: 'collab.hintName', exists: 'collab.hintExists' }, sections: [
    { id: 'hint', rows: [{ type: 'panel', id: 'collab.hint', panel: 'CollabHint', uses: ['collab.hint'] }] },
  ],
};

/** @type {import('./types').Page[]} */
const pages = [home, space, hint];
export default pages;
