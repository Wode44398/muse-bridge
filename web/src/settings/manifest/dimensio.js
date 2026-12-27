// @ts-check
// 分页 › dimensio。源码在扩展里，适配层和面板经 settings/ext/dimensio 懒加载；这里只是清单。
// 读它的接口会把没在运行的 dimensio 拉起来：只有进它自己的页才取，条件里的 is 在别处看的是上次的快照。
// 偏好注册表在运行时才读得到；没被这里认领的键由适配层的 sections() 按它的 group 补到对应的节尾
import { t } from '../../lib/i18n.js';
import { admin, agentCommon, agentSetup, dimensio as reg, usable } from './make.js';

/** @type {import('./types').Cond} */
const on = { agent: 'dimensio' };
const use = usable('dimensio');
/** @param {string} id @param {string} title @param {Partial<import('./types').Page>} more @returns {import('./types').Page} */
const sub = (id, title, more) => ({ id: `agents/dimensio/${id}`, group: 'agents', parent: 'agents/dimensio', title, owner: 'account', when: [on, use], sections: [], ...more });
/** 一类权限规则：列出来逐条删，下面添加 @param {'allow' | 'ask' | 'deny'} kind @param {string} title @param {string} note @returns {import('./types').Section} */
const rules = (kind, title, note = '') => ({ id: kind, title, ...(note ? { note } : {}), rows: [
  { type: 'list', id: `dimensio.${kind}`, label: title, items: `dimensio.rules.${kind}`, empty: t('暂无规则') },
  { type: 'panel', id: `dimensio.${kind}New`, panel: 'dimensio/AddRule', props: { kind }, find: [{ row: `dimensio.${kind}Add`, label: `${title} › ${t('添加规则')}` }] },
] });

/** @type {import('./types').Page[]} */
const pages = [
  { id: 'agents/dimensio', group: 'agents', title: 'dimensio', mark: 'dimensio', hero: 'agent', owner: 'account', value: 'agents.dimensio', when: [on],
    sections: [
      { id: 'setup', owner: 'server', when: [admin], rows: agentSetup('dimensio', { page: 'shared/models' }, [{ probe: 'hub' }], t('配置模型服务')) },
      { id: 'common', title: t('常用'), when: [use], rows: [agentCommon('dimensio', ['dimensio.permissionMode', 'dimensio.access', 'dimensio.workspace', 'dimensioLocal.feedDetail'])] },
      { id: 'models', title: t('模型'), when: [use], rows: [
        { type: 'link', id: 'dimensio.hub', label: t('在模型中心管理'), value: 'dimensio.hub', go: { page: 'shared/models' } },
      ] },
      { id: 'all', when: [use], rows: [{ type: 'panel', id: 'dimensio.pages', panel: 'AgentPages', props: { page: 'agents/dimensio' } }] },
    ] },

  sub('new', t('新对话默认'), {
    sections: [{ id: 'main', rows: [
      { type: 'choice', id: 'dimensio.permissionMode', label: t('默认运行档位'), bind: 'dimensio.permissionMode',
        note: (cx) => (cx.read('dimensio.permissionMode') === 'bypass' ? t('所有工具调用直接执行，不请求批准；可读写整台电脑，包括密钥文件。请谨慎使用。') : '') },
      { type: 'choice', id: 'dimensio.access', label: t('访问范围'), bind: 'dimensio.access' },
      { type: 'text', id: 'dimensio.workspace', label: t('工作空间'), bind: 'dimensio.workspace', picker: 'folder' },
    ] }] }),

  sub('chat', t('对话'), { more: 'dimensio.chat',
    sections: [
      { id: 'main', rows: [reg('promptSuggestions'), reg('aiTitles'), reg('inlineVisualizations'), reg('jobNotify')] },
      { id: 'context', title: t('上下文'), rows: [
        reg('cacheExpiry'),
        reg('idleCompactMinTokens', { indent: true, when: [{ is: 'dimensio.cacheExpiry', eq: 'compact' }] }),
        reg('deferTools'),
      ] },
    ] }),

  sub('subagent', t('子 agent'), { more: 'dimensio.subagent',
    sections: [{ id: 'main', rows: [
      { type: 'toggle', id: 'dimensioDispatch.on', label: t('子 agent 调用策略'), bind: 'dimensioDispatch.on', when: [{ is: 'dimensio.ready' }] },
      { type: 'link', id: 'dimensioDispatch.open', label: t('当前策略'), value: 'dimensioDispatch.line', go: { page: 'agents/dimensio/dispatch' } },
    ] }] }),
  sub('dispatch', t('子 agent 调用策略'), { parent: 'agents/dimensio/subagent', width: 'wide', when: [on, use, { is: 'dimensio.ready' }],
    sections: [{ id: 'main', rows: [
      { type: 'panel', id: 'dimensioDispatch.policy', panel: 'Dispatch', props: { agent: 'dimensio' }, find: [
        { row: 'dimensioDispatch.source', label: t('策略来源') },
        { row: 'dimensioDispatch.scope', label: t('生效范围') },
        { row: 'dimensioDispatch.strategy', label: t('策略'), when: [{ not: [{ is: 'dimensioDispatch.follow' }] }] },
        { row: 'dimensioDispatch.tiers', label: t('四档落点') },
        { row: 'dimensioDispatch.chart', label: t('性价比图') },
        { row: 'dimensioDispatch.note', label: t('口述备注') },
      ] },
    ] }] }),

  sub('sessions', t('会话'), { more: 'dimensio.sessions',
    sections: [
      { id: 'main', rows: [reg('collab.newSessionPolicy'), reg('collab.inbound'), reg('collab.maxAutoTurns', { unit: t('轮') })] },
      { id: 'tidy', title: t('整理'), rows: [reg('autoArchiveDays'), reg('quickRetention')] },
      { id: 'git', title: t('Git 与拉取请求'), rows: [reg('autoFixPullRequests'), reg('attribution'), reg('branchPrefix', { lines: 1, placeholder: 'dimensio' })] },
      // 通知归「通知」页管，这三项不列；以前关过的人在这里恢复，恢复以后就没有这一节
      { id: 'notify', title: t('通知'), when: [{ is: 'dimensio.notifyOff' }], rows: [
        { type: 'action', id: 'dimensio.notify', label: t('部分通知已关闭'), sub: { ref: 'dimensio.notifyNames' }, act: 'dimensio.restoreNotify', verb: t('恢复'), busy: t('正在恢复…') },
      ] },
    ] }),

  sub('memory', t('记忆'), { when: [on, use, { is: 'dimensio.memory' }], more: 'dimensio.memory',
    sections: [{ id: 'main', rows: [
      { type: 'link', id: 'dimensio.openMemory', label: t('记忆管理'), value: 'dimensio.memoryLine', sub: { ref: 'dimensio.memoryWaiting' }, go: { act: 'dimensio.openMemory' }, qa: 'skip' },
      reg('memoryDream'),
    ] }] }),

  sub('tools', t('工具'), { more: 'dimensio.tools',
    sections: [
      { id: 'main', rows: [
        { type: 'link', id: 'dimensio.extras', label: t('技能与连接器'), value: 'dimensio.extras', sub: { ref: 'dimensio.extrasBad' }, go: { page: 'shared/skills' } },
      ] },
      { id: 'view', title: t('工作区协同'), rows: [reg('workspace.view'), reg('workspace.draft'), reg('workspace.terminal')] },
    ] }),

  sub('safety', t('安全'), { more: 'dimensio.safety',
    sections: [
      { id: 'away', rows: [reg('awayDecision')] },
      rules('allow', t('总是允许'), t('匹配的调用不再请求确认，包括高风险复核、不可撤销操作的确认与「总是询问」规则；「从不允许」规则与「只读」「先出计划」档位仍优先。')),
      rules('ask', t('总是询问')),
      rules('deny', t('从不允许'), t('规则按命令或路径前缀匹配，用于防止误操作，并非安全沙箱。保存后，所有会话将从下一次调用起应用新规则，重启后仍保留。')),
    ] }),

  sub('device', t('在此设备上'), { owner: 'device',
    sections: [{ id: 'main', rows: [
      { type: 'toggle', id: 'dimensioLocal.feedDetail', label: t('显示全部工作过程'), bind: 'dimensioLocal.feedDetail' },
    ] }] }),

  // 成员也有这一页：运行组件只给管理员，成员看得到版本、能导出自己对话的诊断包
  sub('advanced', t('高级'), { more: 'dimensio.advanced',
    sections: [
      { id: 'runtime', title: t('运行组件'), rows: [
        { type: 'panel', id: 'dimensio.runtime', panel: 'AgentRuntime', owner: 'server', props: { agent: 'dimensio' }, when: [admin], find: [{ row: 'dimensioRuntime.current', label: t('运行组件版本') }, { row: 'dimensioRuntime.latest', label: t('检查更新') }] },
        { type: 'status', id: 'dimensio.build', label: t('版本'), bind: 'dimensio.build' },
      ] },
      { id: 'diagnostics', title: t('导出诊断包'), when: [{ is: 'dimensio.diagnostics' }], rows: [
        { type: 'list', id: 'dimensio.sessions', label: t('导出诊断包'), items: 'dimensio.diagnostics', empty: t('暂无对话') },
      ] },
      { id: 'debug', title: t('调试'), rows: [reg('debugMode')] },
    ] }),
];
export default pages;
