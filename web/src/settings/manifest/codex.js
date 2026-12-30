// @ts-check
// 分页 › Codex。源码在扩展里，适配层和面板经 settings/ext/codex 懒加载；这里只是清单，照常随核心走。
// 除「在此设备上」都是一台服务器一份，只有管理员能改；成员看到「管理员设定」、共享给他的账号的用量、自己的归档和本机项，
// 以及他自己登录的账号：键和管理员的账号池相同（ext/codex/pool.svelte.js 分流），所以账号那两页多数行两边共用
import { t, tc } from '../../lib/i18n.js';
import { admin, agentCommon, agentSetup, shell, usable } from './make.js';

/** @type {import('./types').Cond} */
const on = { agent: 'codex' };
const use = usable('codex');
/** @type {import('./types').Cond} */
const member = { who: 'member' };
/** 成员有自己的账号，或选着用自己的：服主关掉这项功能以后也要改得回来、删得掉 @type {import('./types').When} */
const kept = [member, { is: 'codexPool.held' }];
/** 有号可换：管理员的号池，或成员自己至少有一个 @type {import('./types').When} */
const some = [{ any: [[admin], [member, { is: 'codexPool.own' }, { is: 'codexPool.count' }]] }];
/** @param {string} id @param {string} title @param {Partial<import('./types').Page>} more @returns {import('./types').Page} */
const sub = (id, title, more) => ({ id: `agents/codex/${id}`, group: 'agents', parent: 'agents/codex', title, owner: 'server', when: [on, use, admin], sections: [], ...more });
/** @param {string} key @param {string} label @param {Partial<import('./types').ChoiceRow>} [more] @returns {import('./types').ChoiceRow} */
const pick = (key, label, more = {}) => ({ type: 'choice', id: `codex.${key}`, label, bind: `codex.${key}`, ...more });
/** @param {string} key @param {string} label @param {Partial<import('./types').ToggleRow>} [more] @returns {import('./types').ToggleRow} */
const flip = (key, label, more = {}) => ({ type: 'toggle', id: `codex.${key}`, label, bind: `codex.${key}`, ...more });
/** @param {string} key @param {string} label @param {Partial<import('./types').ToggleRow>} [more] @returns {import('./types').ToggleRow} */
const local = (key, label, more = {}) => ({ type: 'toggle', id: `codexLocal.${key}`, label, bind: `codexLocal.${key}`, owner: 'device', ...more });

/** @type {import('./types').Page[]} */
const pages = [
  { id: 'agents/codex', group: 'agents', title: 'Codex', mark: 'codex', hero: 'agent', wet: 'codexPool.quota', owner: 'server', value: 'agents.codex', when: [on],
    sections: [
      { id: 'setup', when: [admin], rows: agentSetup('codex', { page: 'agents/codex/account-new' }, [], t('使用 ChatGPT 登录')) },
      { id: 'common', title: t('常用'), when: [use], rows: [
        agentCommon('codex', ['codex.approval', 'codex.sandbox', 'codex.webSearch', 'codex.summary', 'codexLocal.splitUltra', 'codexLocal.sound']),
      ] },
      { id: 'tools', title: t('工具'), when: [use, admin], rows: [
        { type: 'link', id: 'codex.skills', label: t('技能与连接器'), go: { page: 'shared/skills' } },
      ] },
      // 「会话」一页只有管理员的同步与导入，成员的归档直接从首页进
      { id: 'mine', title: t('会话'), owner: 'account', when: [use, member], rows: [
        { type: 'link', id: 'codex.archivedMine', label: t('已归档的对话'), value: 'codex.archived', go: { page: 'agents/codex/archived' } },
      ] },
      { id: 'all', when: [use], rows: [{ type: 'panel', id: 'codex.pages', panel: 'AgentPages', uses: ['codexPrompt.count', 'codexDispatch.state'], props: { page: 'agents/codex', values: { 'agents/codex/accounts': 'codexPool.count', 'agents/codex/prompt': 'codexPrompt.count', 'agents/codex/dispatch': 'codexDispatch.state' } } }] },
    ] },

  sub('accounts', tc('page', '账号'), { hero: 'accounts', wet: 'codexPool.quotaWide', when: [on, use],
    sections: [
      { id: 'mine', title: (cx) => (cx.read('codexPool.held') ? t('服务器账号') : t('用量')), owner: 'account', when: [member], rows: [
        { type: 'list', id: 'codexPool.shared.list', label: tc('page', '账号'), items: 'codexPool.shared.list', empty: t('暂无共享的账号') },
      ] },
      { id: 'closed', title: (cx) => (cx.read('codexPool.held') ? '' : t('自己的账号')), when: [member, { is: 'codexPool.closed' }], rows: [
        { type: 'status', id: 'codexOwn.closed', label: t('添加自己的账号'), bind: 'codexPool.shut', sub: { ref: 'codexPool.closed' } },
      ] },
      { id: 'source', title: t('使用的账号'), owner: 'account', when: [...kept, { is: 'codexPool.choose' }], rows: [
        { type: 'choice', id: 'codexOwn.source', label: 'Codex', bind: 'codexPool.source', as: 'segment', sub: { ref: 'codexPool.using' } },
        { type: 'toggle', id: 'codexOwn.ownToShared', label: t('不可用时改用服务器账号'), bind: 'codexPool.ownToShared', sub: t('额度用尽、登录失效或已冻结时生效，切换时在对话中提示'), indent: true, when: [{ is: 'codexPool.own' }, { is: 'codexPool.source', eq: 'own' }, { is: 'codexPool.sharedOk' }] },
        { type: 'toggle', id: 'codexOwn.sharedToOwn', label: t('不可用时改用自己的账号'), bind: 'codexPool.sharedToOwn', sub: t('额度用尽或登录失效时生效，切换时在对话中提示'), indent: true, when: [{ is: 'codexPool.own' }, { is: 'codexPool.source', eq: 'shared' }, { is: 'codexPool.count' }] },
      ] },
      { id: 'list', title: (cx) => (cx.who?.includes('member') ? t('自己的账号与剩余额度') : t('账号与剩余额度')), when: [{ any: [[admin], kept, [member, { is: 'codexPool.canAdd' }]] }], note: (cx) => String(cx.read('codexPool.note') || ''),
        acts: [{ id: 'refresh', label: t('刷新用量'), act: 'codexPool.refresh', busy: t('正在刷新…'), done: t('已刷新'), when: [admin] }], rows: [
          { type: 'list', id: 'codexPool.list', label: tc('page', '账号'), items: 'codexPool.list', empty: t('暂无账号') },
          { type: 'link', id: 'codexPool.add', icon: 'plus', label: t('添加账号'), go: { page: 'agents/codex/account-new' }, when: [admin] },
          { type: 'link', id: 'codexOwn.add', icon: 'plus', label: t('添加账号'), go: { sheet: 'codex/OwnCodex', title: t('添加自己的账号') }, when: [member, { is: 'codexPool.canAdd' }] },
        ] },
      { id: 'limit', title: t('达到用量上限时'), when: some, rows: [
        { type: 'toggle', id: 'codexPool.auto', label: t('额度用尽时自动切换账号'), bind: 'codexPool.auto', sub: { ref: 'codexPool.few' } },
        { type: 'choice', id: 'codexPool.strategy', label: t('分派方式'), bind: 'codexPool.strategy', indent: true, when: [{ is: 'codexPool.auto' }] },
        { type: 'toggle', id: 'codexPool.seamless', label: t('会话中无缝切换账号'), bind: 'codexPool.seamless', indent: true, when: [admin, { is: 'codexPool.auto' }] },
      ] },
    ] }),

  sub('account', t('账号'), { parent: 'agents/codex/accounts', hero: 'account', when: [on, use, { any: [[admin], kept] }], arg: { title: 'codexPool.name', exists: 'codexPool.exists' },
    sections: [
      { id: 'state', when: [admin], rows: [
        { type: 'status', id: 'codexAccount.login', label: t('登录'), bind: 'codexPool.login' },
        { type: 'status', id: 'codexAccount.email', label: t('ChatGPT 账号'), bind: 'codexPool.email', when: [{ is: 'codexPool.email' }] },
        { type: 'status', id: 'codexAccount.host', label: t('进程'), bind: 'codexPool.host', sub: { ref: 'codexPool.hostNote' },
          acts: [{ id: 'restart', label: t('重启'), act: 'codexPool.restart', busy: t('正在重启…'), confirm: { title: t('重启此账号的 Codex 进程？'), body: t('此账号有任务运行时不会重启。'), yes: t('重启') } }] },
        { type: 'status', id: 'codexAccount.cooling', label: t('限额'), bind: 'codexPool.cooling' },
        { type: 'link', id: 'codexAccount.relogin', label: t('重新登录'), go: { sheet: 'codex/Login', title: t('重新登录') }, when: [{ is: 'codexPool.chatgpt' }] },
      ] },
      { id: 'own', when: kept, rows: [
        { type: 'status', id: 'codexOwnAccount.email', label: t('ChatGPT 账号'), bind: 'codexPool.email', when: [{ is: 'codexPool.email' }] },
        { type: 'link', id: 'codexOwnAccount.login', label: t('重新登录'), go: { sheet: 'codex/OwnCodex', title: t('重新登录') }, when: [{ is: 'codexPool.relogin' }] },
        { type: 'link', id: 'codexOwnAccount.key', label: t('更换 API Key'), go: { sheet: 'codex/OwnCodex', title: t('更换 API Key') }, when: [{ is: 'codexPool.rekey' }] },
      ] },
      { id: 'set', title: t('设置'), rows: [
        { type: 'action', id: 'codexAccount.use', label: t('设为当前'), act: 'codexPool.activate', verb: t('切换'), when: [{ is: 'codexPool.idle' }] },
        { type: 'text', id: 'codexAccount.label', label: t('备注名'), bind: 'codexPool.label', max: 40, when: [{ is: 'codexPool.editable' }] },
        { type: 'toggle', id: 'codexAccount.shared', label: t('与成员共享'), bind: 'codexPool.shared', when: [admin, { multiUser: true }] },
        { type: 'status', id: 'codexAccount.order', label: t('顺序'), bind: 'codexPool.order', when: [{ is: 'codexPool.many' }],
          acts: [{ id: 'up', label: t('上移'), act: 'codexPool.moveUp', when: [{ is: 'codexPool.up' }] }, { id: 'down', label: t('下移'), act: 'codexPool.moveDown', when: [{ is: 'codexPool.down' }] }] },
        // 冻结是暂时不用，停用是整个不用：停用着的不再问冻多久
        { type: 'panel', id: 'codexAccount.freeze', panel: 'AgentFreeze', props: { pool: 'codexPool' }, when: [{ is: 'codexPool.freezable' }] },
        { type: 'toggle', id: 'codexAccount.disabled', label: t('停用'), bind: 'codexPool.disabled', when: [admin] },
      ] },
      { id: 'resets', title: t('重置卡'), when: [admin, { is: 'codexPool.mayReset' }], acts: [{ id: 'reload', label: t('刷新'), act: 'codexPool.readCards', busy: t('正在刷新…') }], rows: [
        { type: 'list', id: 'codexAccount.resets', label: t('重置卡'), items: 'codexPool.cards', empty: t('此账号暂无可用的重置卡。'), qa: 'skip' },
      ] },
      { id: 'remove', when: [admin], rows: [
        { type: 'action', id: 'codexAccount.delete', label: t('删除账号'), act: 'codexPool.delete', busy: t('正在删除…'), danger: true, when: [{ is: 'codexPool.removable' }],
          confirm: { title: (cx, at) => t('删除账号「{name}」？', { name: String(cx.read('codexPool.name', at) || '') }), yes: t('删除'),
            body: (cx, at) => { const n = Number(cx.read('codexPool.threads', at)) || 0; return n ? t('该账号将退出登录，其在此服务器上的 Codex 目录将被删除。名下 {n} 个会话将保留，下次发送消息时自动切换至其他可用账号。', { n }) : t('该账号将退出登录，其在此服务器上的 Codex 目录将被删除。'); } } },
      ] },
      { id: 'drop', when: kept, rows: [
        { type: 'action', id: 'codexOwnAccount.remove', label: t('移除账号'), act: 'codexPool.delete', busy: t('正在移除…'), danger: true,
          confirm: { title: (cx, at) => t('移除账号「{name}」？', { name: String(cx.read('codexPool.name', at) || '') }), body: (cx) => String(cx.read('codexPool.dropText') || ''), yes: t('移除') } },
      ] },
    ] }),

  sub('account-new', t('添加账号'), { parent: 'agents/codex/accounts',
    sections: [{ id: 'main', rows: [{ type: 'panel', id: 'codexNew.form', panel: 'codex/NewAccount', find: [{ row: 'codexNew.login', label: t('使用 ChatGPT 账号登录') }, { row: 'codexNew.key', label: t('API 密钥') }] }] }] }),

  sub('new', t('新对话默认'), { when: [on, use],
    sections: [
      // 批准策略和沙盒两档分身份存：这里是管理员自己的，成员的在「安全」
      { id: 'main', when: [admin], note: (cx) => (cx.multiUser ? t('批准策略与沙盒设置仅用于管理员的新对话，其余各项对所有人生效。') : ''), rows: [
        pick('approval', t('批准策略')),
        pick('sandbox', t('沙盒设置')),
        flip('network', t('允许网络访问'), { indent: true, when: [{ is: 'codex.sandbox', eq: 'workspace-write' }] }),
        pick('webSearch', t('网页搜索')),
        pick('verbosity', t('输出详细程度')),
        pick('summary', t('推理摘要')),
      ] },
      { id: 'given', title: t('管理员设定'), when: [member], rows: [
        { type: 'status', id: 'codex.myApproval', label: t('批准策略'), bind: 'codex.myApproval' },
        { type: 'status', id: 'codex.mySandbox', label: t('沙盒设置'), bind: 'codex.mySandbox' },
        { type: 'status', id: 'codex.myRuns', label: t('并发轮次上限'), bind: 'codex.myRuns' },
      ] },
    ] }),

  sub('chat', t('对话'), {
    sections: [
      { id: 'main', rows: [
        flip('askUser', t('请求用户输入')),
        flip('askWait', t('提问后等待回答'), { note: t('开启后，Codex 提问时暂停，收到回答后继续。') }),
        flip('goals', t('目标'), { note: t('开启后，Codex 会自动继续未完成的目标并持续消耗额度。') }),
      ] },
      { id: 'style', title: t('个性化'), rows: [
        pick('baseStyle', t('基础风格和语气')),
        pick('warmth', t('亲和力')),
        pick('enthusiasm', t('热情程度')),
        pick('formatting', t('标题和列表')),
        pick('emoji', t('表情符号')),
        { type: 'action', id: 'codex.resetStyle', label: t('恢复默认风格'), act: 'codex.resetStyle', verb: tc('defaults', '恢复'), busy: t('正在恢复…'), when: [{ is: 'codex.styled' }] },
      ] },
      { id: 'words', rows: [
        { type: 'text', id: 'codex.instructions', label: t('自定义指令'), bind: 'codex.instructions', lines: 7, max: 8000, clear: true, confirm: { title: t('清空自定义指令？'), yes: t('清空'), on: [''] } },
      ] },
    ] }),

  sub('prompt', t('系统提示词'), { owner: 'account', admin: true, width: 'split', status: ['codexPrompt.when'], when: [on, use, admin],
    sections: [
      { id: 'main', rows: [
        // 各节由面板画；能搜到、能直达的列在 find 里
        { type: 'panel', id: 'codexPrompt.presets', panel: 'codex/PromptPresets', find: [
          { row: 'codexPrompt.source', label: t('正文来源') }, { row: 'codexPrompt.g-base', label: t('Bridge 说明') }, { row: 'codexPrompt.append', label: t('追加指令') },
          { row: 'codexPrompt.files', label: t('附加文件') }, { row: 'codexPrompt.assign', label: t('适用项目') },
        ] },
      ] },
    ] }),

  sub('dispatch', t('子智能体调用策略'), { owner: 'account', width: 'wide', when: [on, use, shell],
    sections: [{ id: 'main', rows: [
      { type: 'panel', id: 'codexDispatch.policy', panel: 'Dispatch', props: { agent: 'codex' }, find: [
        { row: 'codexDispatch.pool', label: t('可用模型') },
        { row: 'codexDispatch.scope', label: t('生效范围') },
        { row: 'codexDispatch.strategy', label: t('策略') },
        { row: 'codexDispatch.tiers', label: t('四档落点') },
        { row: 'codexDispatch.chart', label: t('性价比图') },
        { row: 'codexDispatch.note', label: t('口述备注') },
      ] },
    ] }] }),

  sub('memory', t('记忆'), {
    sections: [
      { id: 'main', rows: [
        { type: 'toggle', id: 'codexMemory.enabled', label: t('启用 Codex 记忆'), bind: 'codexMemory.enabled', note: t('此服务器上的 Codex 账号共用同一份记忆，Codex 桌面端也使用它。') },
        { type: 'toggle', id: 'codexMemory.allowTools', label: t('从工具对话中生成记忆'), bind: 'codexMemory.allowTools', indent: true, when: [{ is: 'codexMemory.enabled' }] },
        { type: 'status', id: 'codexMemory.why', label: t('Codex 记忆'), bind: 'codexMemory.why', sub: { ref: 'codexMemory.whyText' }, when: [{ is: 'codexMemory.why' }] },
      ] },
      { id: 'text', when: [{ not: [{ is: 'codexMemory.why' }] }], rows: [
        { type: 'panel', id: 'codexMemory.view', panel: 'codex/MemoryText', find: [{ row: 'codexMemory.text', label: t('已生成的记忆') }] },
        { type: 'action', id: 'codexMemory.reset', label: t('删除 Codex 记忆'), act: 'codexMemory.reset', busy: t('正在删除…'), danger: true,
          confirm: { title: t('删除此服务器上的全部 Codex 记忆？'), body: t('将删除 Codex 桌面端与 Bridge 中所有 Codex 账号的记忆及其备份。对话记录和协作空间的记忆保留。此操作无法撤销。'), yes: t('删除') } },
      ] },
    ] }),

  sub('sessions', t('会话'), {
    sections: [
      { id: 'main', owner: 'account', rows: [
        { type: 'link', id: 'codex.archivedOpen', label: t('已归档的对话'), value: 'codex.archived', go: { page: 'agents/codex/archived' } },
      ] },
      { id: 'desktop', title: t('Codex 桌面端'), rows: [
        { type: 'toggle', id: 'codexDesktop.auto', label: t('自动同步'), bind: 'codexDesktop.auto', sub: { ref: 'codexDesktop.last' }, note: t('同步已导入的对话和新增的工作空间、对话。未选择的已有对话不会自动导入。') },
        { type: 'panel', id: 'codexDesktop.pick', panel: 'codex/Import', find: [{ row: 'codexDesktop.scan', label: t('从 Codex 桌面端导入') }] },
      ] },
    ] }),

  sub('archived', t('已归档的对话'), { parent: 'agents/codex/sessions', owner: 'account', when: [on, use],
    sections: [{ id: 'main', rows: [{ type: 'list', id: 'codex.archivedList', label: t('已归档的对话'), items: 'codex.archived', empty: t('暂无已归档的对话') }] }] }),

  sub('safety', t('安全'), { when: [on, use, admin, { multiUser: true }],
    sections: [{ id: 'members', title: t('成员默认设置'), rows: [
      pick('memberApproval', t('批准策略')),
      pick('memberSandbox', t('沙盒设置')),
      pick('memberRuns', t('并发轮次上限')),
    ] }] }),

  sub('device', t('在此设备上'), { owner: 'device', when: [on, use],
    sections: [
      { id: 'main', rows: [
        local('promptSuggestions', t('输入建议')),
        local('splitUltra', t('独立显示 Ultra 开关')),
        local('brief', t('简略信息流')),
        local('tokenUsage', t('本轮 Token 消耗')),
        local('tokenSpeed', t('输出速度')),
      ] },
      { id: 'feel', title: t('提醒与吉祥物'), rows: [
        local('sound', t('完成提示音'), { acts: [{ id: 'hear', label: t('试听'), act: 'codexLocal.hear' }] }),
        local('haptics', t('输出时触感反馈'), { when: [{ cap: 'vibrate' }, { on: ['android', 'web'] }] }),
        local('pet', t('吉祥物'), { when: [{ is: 'codexLocal.pets' }] }),
        { type: 'choice', id: 'codexLocal.petName', label: t('吉祥物角色'), bind: 'codexLocal.petName', as: 'cards', indent: true, when: [{ is: 'codexLocal.pets' }, { is: 'codexLocal.pet' }] },
      ] },
    ] }),

  sub('advanced', t('高级'), {
    sections: [
      { id: 'runtime', title: t('运行组件'), rows: [
        { type: 'panel', id: 'codex.runtime', panel: 'AgentRuntime', props: { agent: 'codex' }, find: [{ row: 'codexRuntime.current', label: t('运行组件版本') }, { row: 'codexRuntime.latest', label: t('检查更新') }] },
      ] },
      { id: 'process', title: t('进程'), rows: [pick('idle', t('进程空闲超时'))] },
    ] }),
];
export default pages;
