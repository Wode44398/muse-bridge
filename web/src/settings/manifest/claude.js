// @ts-check
// 分页 › Claude Code
import { t, tc } from '../../lib/i18n.js';
import { admin, agentCommon, agentSetup, claude as reg, shell, signedIn } from './make.js';

/** 都存在服务器自己的设置文件里，拨测在一次性实例里真改 @type {typeof reg} */
const claude = (key, more) => reg(key, { qa: 'write', ...more });

/** @type {import('./types').Cond} */
const on = { agent: 'claude' };
/** @type {import('./types').Cond} */
const pool = { probe: 'claudePool' };
/** 成员能登录自己的账号：下面几节画的就是他自己的那几个 @type {import('./types').When} */
const own = [{ who: 'member' }, { is: 'claudePool.own' }];
/** 他有自己的账号，或选着用自己的：服主关掉这项功能以后也要改得回来、删得掉 @type {import('./types').When} */
const kept = [{ who: 'member' }, { is: 'claudePool.held' }];
/** @type {import('./types').Cond} */
const held = { any: [[pool], kept] };
/** 有号可换：管理员的号池，或成员自己至少有一个 @type {import('./types').Cond} */
const some = { any: [[pool], [...own, { is: 'claudePool.count' }]] };
/** @type {import('./types').When} */
const routed = [some, { is: 'claudePool.auto' }];

/** @type {import('./types').Page[]} */
const pages = [
  // 未登录也有这一页：只剩「在此设备上」的几项
  { id: 'agents/claude', group: 'agents', title: 'Claude Code', mark: 'claude', hero: 'agent', wet: 'claudePool.quota', owner: 'account', value: 'agents.claude', when: [on],
    sections: [
      { id: 'setup', owner: 'server', rows: [
        { type: 'status', id: 'claude.cli', label: t('Claude Code 运行组件'), bind: 'claudeCli.state', sub: { ref: 'claudeCli.why' }, note: (cx) => String(cx.read('claudeCli.size') || ''), when: [admin, { is: 'claudeCli.show' }], qa: 'skip',
          acts: [{ id: 'retry', label: t('重试'), act: 'claudeCli.retry', when: [{ is: 'claudeCli.retry' }] }] },
        ...agentSetup('claude', { sheet: 'ClaudeAccount', title: t('添加账号') }, [pool]),
      ] },
      { id: 'common', title: t('常用'), when: [signedIn], rows: [
        agentCommon('claude', ['claude.permissionMode', 'claude.replyLanguage', 'claude.enableWorkflows', 'claude.autoContinueOnLimit']),
      ] },
      { id: 'tools', title: t('工具'), when: [admin], rows: [
        { type: 'link', id: 'claude.skills', label: t('技能与连接器'), go: { page: 'shared/skills' } },
        { type: 'link', id: 'claude.routines', label: t('定时任务'), go: { act: 'agents.openRoutines' }, when: [{ is: 'agents.routines' }], qa: 'skip' },
      ] },
      { id: 'all', rows: [{ type: 'panel', id: 'claude.pages', panel: 'AgentPages', uses: ['claudePrompt.count'], props: { page: 'agents/claude', values: { 'agents/claude/accounts': 'claudePool.count', 'agents/claude/prompt': 'claudePrompt.count' } } }] },
    ] },

  // 成员在这里看自己的额度和「限额重置后自动继续」；账号池的几节另要 probe: 'claudePool'
  { id: 'agents/claude/accounts', group: 'agents', parent: 'agents/claude', title: tc('page', '账号'), hero: 'accounts', wet: 'claudePool.quotaWide', owner: 'server',
    when: [on, signedIn],
    sections: [
      { id: 'mine', title: (cx) => (cx.read('claudePool.own') ? t('服务器账号额度') : t('用量')), owner: 'account', when: [{ who: 'member' }], rows: [
        { type: 'status', id: 'claudeMine.day', label: t('今天'), bind: 'claudePool.day', sub: t('每日 0:00 重置') },
        { type: 'status', id: 'claudeMine.week', label: t('最近 7 天'), bind: 'claudePool.week', sub: { ref: 'claudePool.weekBy' } },
      ] },
      { id: 'closed', title: (cx) => (cx.read('claudePool.held') ? '' : t('自己的账号')), when: [{ who: 'member' }, { is: 'claudePool.closed' }], rows: [
        { type: 'status', id: 'claudeOwn.closed', label: t('添加自己的账号'), bind: 'claudePool.shut', sub: { ref: 'claudePool.closed' } },
      ] },
      { id: 'source', title: t('使用的账号'), owner: 'account', when: [...kept, { is: 'claudePool.choose' }], rows: [
        { type: 'choice', id: 'claudeOwn.source', label: 'Claude Code', bind: 'claudePool.source', as: 'segment', sub: { ref: 'claudePool.using' } },
        { type: 'toggle', id: 'claudeOwn.ownToShared', label: t('不可用时改用服务器账号'), bind: 'claudePool.ownToShared', sub: t('额度用尽、登录失效或已冻结时生效，切换时在对话中提示'), indent: true, when: [{ is: 'claudePool.own' }, { is: 'claudePool.source', eq: 'own' }, { is: 'claudePool.sharedOk' }] },
        { type: 'toggle', id: 'claudeOwn.sharedToOwn', label: t('不可用时改用自己的账号'), bind: 'claudePool.sharedToOwn', sub: t('额度用尽或登录失效时生效，切换时在对话中提示'), indent: true, when: [{ is: 'claudePool.own' }, { is: 'claudePool.source', eq: 'shared' }, { is: 'claudePool.count' }] },
      ] },
      { id: 'list', title: (cx) => (cx.who?.includes('member') ? t('自己的账号与剩余额度') : t('账号与剩余额度')), when: [held], note: (cx) => String(cx.read('claudePool.note') || ''),
        acts: [{ id: 'refresh', label: t('刷新用量'), act: 'claudePool.refresh', busy: t('正在刷新…'), done: t('已刷新'), when: [pool] }], rows: [
          { type: 'list', id: 'claudePool.list', label: tc('page', '账号'), items: 'claudePool.list', empty: t('暂无账号') },
          { type: 'link', id: 'claudePool.add', icon: 'plus', label: t('添加账号'), go: { sheet: 'ClaudeAccount', title: t('添加账号') }, when: [pool] },
          { type: 'link', id: 'claudeOwn.add', icon: 'plus', label: t('添加账号'), go: { sheet: 'OwnClaude', title: t('添加自己的账号') }, when: own },
        ] },
      { id: 'limit', title: t('达到用量上限时'), rows: [
        claude('autoContinueOnLimit'),
        { type: 'toggle', id: 'claudePool.auto', label: t('额度用尽时自动切换账号'), bind: 'claudePool.auto', sub: { ref: 'claudePool.few' }, when: [some] },
        { type: 'choice', id: 'claudePool.strategy', label: t('分派方式'), bind: 'claudePool.strategy', indent: true, when: routed },
        { type: 'toggle', id: 'claudePool.seamless', label: t('会话中无缝切换账号'), bind: 'claudePool.seamless', indent: true, when: [pool, { is: 'claudePool.auto' }] },
      ] },
      { id: 'running', title: t('运行中'), when: [pool, { is: 'claudePool.running' }], rows: [
        { type: 'list', id: 'claudePool.running', label: t('运行中'), items: 'claudePool.running' },
      ] },
      { id: 'log', title: (cx) => (cx.read('claudePool.smart') ? t('最近分派') : t('最近自动切换')), when: [pool, { is: 'claudePool.log' }], rows: [
        { type: 'list', id: 'claudePool.log', label: t('最近分派'), items: 'claudePool.log' },
      ] },
    ] },

  { id: 'agents/claude/account', group: 'agents', parent: 'agents/claude/accounts', title: t('账号'), hero: 'account', owner: 'server',
    when: [on, held], arg: { title: 'claudePool.name', exists: 'claudePool.exists' },
    sections: [
      { id: 'main', rows: [
        { type: 'link', id: 'claudeAccount.terms', label: t('需在 claude.ai 同意新版条款'), go: { url: 'claudePool.termsUrl' }, when: [{ is: 'claudePool.terms' }], qa: 'skip' },
        { type: 'action', id: 'claudeAccount.use', label: t('设为当前'), act: 'claudePool.activate', verb: t('切换'), when: [{ is: 'claudePool.idle' }] },
        { type: 'link', id: 'claudeAccount.edit', label: t('编辑账号'), value: 'claudePool.credential', go: { sheet: 'ClaudeAccount', title: t('编辑账号') }, when: [pool] },
        { type: 'link', id: 'claudeOwnAccount.edit', label: t('名称与套餐'), go: { sheet: 'OwnClaudeEdit', title: t('编辑账号') }, when: own },
        { type: 'link', id: 'claudeOwnAccount.login', label: t('重新登录'), go: { sheet: 'OwnClaude', title: t('重新登录') }, when: own },
        { type: 'status', id: 'claudeAccount.order', label: t('顺序'), bind: 'claudePool.order', when: [{ is: 'claudePool.many' }],
          acts: [{ id: 'up', label: t('上移'), act: 'claudePool.moveUp', when: [{ is: 'claudePool.up' }] }, { id: 'down', label: t('下移'), act: 'claudePool.moveDown', when: [{ is: 'claudePool.down' }] }] },
        // 号池里不止一个账号才有意义：总得留一个能用的
        { type: 'panel', id: 'claudeAccount.freeze', panel: 'AgentFreeze', props: { pool: 'claudePool' }, when: [{ any: [[{ is: 'claudePool.many' }], [{ who: 'member' }, { is: 'claudePool.thaw' }]] }] },
      ] },
      { id: 'resets', title: t('重置卡'), when: [{ is: 'claudePool.resets' }], rows: [{ type: 'panel', id: 'claudeAccount.resets', panel: 'ClaudeResetCards' }] },
      { id: 'remove', when: [pool, { is: 'claudePool.spare' }], rows: [
        { type: 'action', id: 'claudeAccount.delete', label: t('删除账号'), act: 'claudePool.delete', busy: t('正在删除…'), danger: true,
          confirm: { title: (cx, at) => t('删除账号「{name}」？', { name: String(cx.read('claudePool.name', at) || '') }), body: t('仅从切换列表中移除；如删除的是当前账号，将自动切换到其他账号。'), yes: t('删除') } },
      ] },
      { id: 'drop', when: kept, rows: [
        { type: 'action', id: 'claudeOwnAccount.remove', label: t('移除账号'), act: 'claudePool.delete', busy: t('正在移除…'), danger: true,
          confirm: { title: (cx, at) => t('移除账号「{name}」？', { name: String(cx.read('claudePool.name', at) || '') }), body: (cx) => String(cx.read('claudePool.dropText') || ''), yes: t('移除') } },
      ] },
    ] },

  { id: 'agents/claude/new', group: 'agents', parent: 'agents/claude', title: t('新对话默认'), owner: 'account', when: [on, signedIn],
    sections: [{ id: 'main', rows: [
      claude('permissionMode'),
      // 自动、绕过权限要先在主机上允许，没允许的不列出来：这里给个去处
      { type: 'link', id: 'claude.moreModes', label: t('更多权限模式'), owner: 'server', indent: true, go: { page: 'agents/claude/safety' }, when: [admin, { not: [{ is: 'claude.allowBypass' }, { is: 'claude.allowAutoMode' }] }] },
      claude('outputStyle'),
      claude('newChatLanding'),
    ] }] },

  { id: 'agents/claude/chat', group: 'agents', parent: 'agents/claude', title: t('对话'), owner: 'account', when: [on, signedIn],
    sections: [
      { id: 'reply', rows: [claude('replyLanguage'), claude('promptSuggestions'), claude('inlineVisualizations')] },
      { id: 'pause', title: t('中断与等待'), rows: [claude('switchModelsOnFlag'), claude('planClearContext'), claude('questionTimeout')] },
      { id: 'context', title: t('上下文'), rows: [claude('cacheExpiry'), claude('compactFrac')] },
    ] },

  { id: 'agents/claude/prompt', group: 'agents', parent: 'agents/claude', title: t('系统提示词'), owner: 'account', admin: true, width: 'split', status: ['claudePrompt.when'], when: [on, admin],
    sections: [{ id: 'main', rows: [
      { type: 'panel', id: 'claudePrompt.presets', panel: 'PromptPresets', find: [
        { row: 'prompt.source', label: t('正文来源') },
        { row: 'prompt.g-base', label: t('Bridge 说明') },
        { row: 'prompt.append', label: t('追加指令') },
        { row: 'prompt.md', label: 'CLAUDE.md' },
        { row: 'prompt.mem', label: t('记忆') },
        { row: 'prompt.files', label: t('附加文件') },
        { row: 'prompt.attach', label: t('展开文本附件') },
        { row: 'prompt.tools', label: t('可用工具') },
        { row: 'prompt.assign', label: t('适用项目') },
      ] },
    ] }] },

  { id: 'agents/claude/subagent', group: 'agents', parent: 'agents/claude', title: t('子 agent'), owner: 'account', when: [on, { any: [[shell], [signedIn, { plugin: 'phone-control' }]] }],
    sections: [{ id: 'main', rows: [
      claude('enableWorkflows', { when: [shell] }),
      { type: 'toggle', id: 'claudeDispatch.on', label: t('子 agent 调用策略'), bind: 'claudeDispatch.on', when: [shell] },
      { type: 'link', id: 'claudeDispatch.open', label: t('当前策略'), value: 'claudeDispatch.line', go: { page: 'agents/claude/dispatch' }, when: [shell] },
      claude('phoneOperatorMaxTurns', { when: [signedIn, { plugin: 'phone-control' }] }),
    ] }] },
  { id: 'agents/claude/dispatch', group: 'agents', parent: 'agents/claude/subagent', title: t('子 agent 调用策略'), owner: 'account', width: 'wide', when: [on, shell],
    sections: [{ id: 'main', rows: [
      { type: 'panel', id: 'claudeDispatch.policy', panel: 'Dispatch', props: { agent: 'claude' }, find: [
        { row: 'claudeDispatch.scope', label: t('生效范围') },
        { row: 'claudeDispatch.strategy', label: t('策略') },
        { row: 'claudeDispatch.tiers', label: t('四档落点') },
        { row: 'claudeDispatch.chart', label: t('性价比图') },
        { row: 'claudeDispatch.note', label: t('口述备注') },
      ] },
    ] }] },

  { id: 'agents/claude/sessions', group: 'agents', parent: 'agents/claude', title: t('会话'), owner: 'account', when: [on, signedIn],
    sections: [
      { id: 'main', rows: [
        claude('autoResumeOnRestart'),
        claude('autoResumeOnNetwork'),
        claude('newSessionPolicy'),
        claude('crossSessionInbound', { note: (cx) => (cx.read('claude.crossSessionInbound') === 'accept' ? t('对方消息将随即开始新一轮，不再经过 Claude 的权限模式检查。') : '') }),
      ] },
      { id: 'project', title: t('项目对话'), rows: [claude('projectAskFirst'), claude('projectMaxLive'), claude('projectDailyThreads')] },
      { id: 'tidy', title: t('整理'), rows: [claude('autoArchiveDays'), claude('quickRetention'), claude('followDesktopArchive')] },
      { id: 'git', title: t('Git 与拉取请求'), rows: [claude('branchPrefix', { placeholder: 'claude' }), claude('worktreeBaseRef'), claude('autoFixPullRequests'), claude('autoArchiveOnPrClose'), claude('attribution')] },
    ] },

  { id: 'agents/claude/safety', group: 'agents', parent: 'agents/claude', title: t('安全'), owner: 'server', admin: true, when: [on, admin],
    sections: [{ id: 'main', rows: [
      claude('allowBypass', { confirm: 'ask' }),
      claude('allowAutoMode'),
      claude('allowMemberAutoMode', { indent: true, when: [{ multiUser: true }, { is: 'claude.allowAutoMode' }] }),
    ] }] },

  { id: 'agents/claude/device', group: 'agents', parent: 'agents/claude', title: t('在此设备上'), owner: 'device', when: [on],
    sections: [{ id: 'main', rows: [
      { type: 'toggle', id: 'claudeLocal.worktree', label: t('使用 worktree'), bind: 'claudeLocal.worktree', when: [shell] },
      { type: 'choice', id: 'claudeLocal.mark', label: t('思考动画'), bind: 'claudeLocal.mark', as: 'cards' },
      { type: 'toggle', id: 'claudeLocal.tokRate', label: t('输出速度'), bind: 'claudeLocal.tokRate' },
      { type: 'toggle', id: 'claudeLocal.clawd', label: t('桌面宠物 Clawd'), bind: 'claudeLocal.clawd' },
      // 在确认框里勾过「不再询问」的人才有：那里勾了，只有这里能恢复
      { type: 'toggle', id: 'claudeLocal.manualAsk', label: t('切换到手动模式前确认'), bind: 'claudeLocal.manualAsk', when: [{ is: 'claudeLocal.manualShow' }] },
    ] }] },

  { id: 'agents/claude/advanced', group: 'agents', parent: 'agents/claude', title: t('高级'), owner: 'server', admin: true, when: [on, admin],
    sections: [
      { id: 'runtime', title: t('运行组件'), rows: [
        { type: 'panel', id: 'claude.runtime', panel: 'AgentRuntime', props: { agent: 'claude' }, find: [{ row: 'claudeRuntime.current', label: t('运行组件版本') }, { row: 'claudeRuntime.latest', label: t('检查更新') }] },
      ] },
      { id: 'debug', title: t('调试'), owner: 'account', rows: [claude('debugMode')] },
    ] },
];
export default pages;
