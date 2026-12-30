// @ts-check
// 分页 › Antigravity。源码在扩展里，适配层和面板经 settings/ext/agy 懒加载；这里只是清单。
// 设置每人一份：能用 Antigravity 的成员改自己的「新对话默认、对话、工具、会话」；服务器的账号、MCP 服务器、插件、进程都是主机上那个 agy 的事，只给管理员。
// 成员在「账号」里只看得到自己登录的：键和管理员的账号池相同（ext/agy/pool.svelte.js 分流），所以那两页多数行两边共用
import { t, tc } from '../../lib/i18n.js';
import { admin, agentCommon, agentSetup, shell, usable } from './make.js';

/** @type {import('./types').Cond} */
const on = { agent: 'agy' };
const use = usable('agy');
/** @param {string} id @param {string} title @param {Partial<import('./types').Page>} more @returns {import('./types').Page} */
const sub = (id, title, more) => ({ id: `agents/agy/${id}`, group: 'agents', parent: 'agents/agy', title, owner: 'account', when: [on, use], sections: [], ...more });
/** 只给主机管理员的几页 @type {Partial<import('./types').Page>} */
const host = { owner: 'server', when: [on, use, admin] };
/** @type {import('./types').Cond} */
const member = { who: 'member' };
/** 成员有自己的账号：服主关掉这项功能以后也要看得到、删得掉 @type {import('./types').When} */
const kept = [member, { is: 'agyPool.held' }];
/** 有号可换：管理员的号池，或成员自己至少有一个 @type {import('./types').When} */
const some = [{ any: [[admin], [member, { is: 'agyPool.own' }, { is: 'agyPool.count' }]] }];
/** 工具中枢的一组。plugin：对应的 Bridge 功能关着时那一组根本不会挂载，整行不出 @param {string} key @param {string} label @param {string} [plugin] @returns {import('./types').ToggleRow} */
const tool = (key, label, plugin) => ({ type: 'toggle', id: `agy.tool.${key}`, label, bind: `agy.tool.${key}`, ...(plugin ? { when: [{ plugin }] } : {}) });

/** @type {import('./types').Page[]} */
const pages = [
  { id: 'agents/agy', group: 'agents', title: 'Antigravity', mark: 'agy', hero: 'agent', wet: 'agyPool.quota', owner: 'account', value: 'agents.agy', when: [on],
    sections: [
      { id: 'setup', owner: 'server', when: [admin], rows: agentSetup('agy', { page: 'agents/agy/account-new' }, [], t('使用 Google 账号登录')) },
      { id: 'common', title: t('常用'), when: [use], rows: [agentCommon('agy', ['agy.defaultMode', 'agy.defaultProjectId', 'agy.theme', 'agy.fontSize'])] },
      { id: 'all', when: [use], rows: [{ type: 'panel', id: 'agy.pages', panel: 'AgentPages', uses: ['agyPrompt.count', 'agyDispatch.state'], props: { page: 'agents/agy', values: { 'agents/agy/accounts': 'agyPool.count', 'agents/agy/prompt': 'agyPrompt.count', 'agents/agy/dispatch': 'agyDispatch.state', 'agents/agy/sessions': 'agy.hidden' } } }] },
    ] },

  sub('accounts', tc('page', '账号'), { owner: 'server', hero: 'accounts', wet: 'agyPool.quotaWide',
    sections: [
      { id: 'closed', title: (cx) => (cx.read('agyPool.held') ? '' : t('自己的账号')), when: [member, { is: 'agyPool.closed' }], rows: [
        { type: 'status', id: 'agyOwn.closed', label: t('添加自己的账号'), bind: 'agyPool.shut', sub: { ref: 'agyPool.closed' } },
      ] },
      { id: 'list', title: (cx) => (cx.who?.includes('member') ? t('自己的账号与剩余额度') : t('账号与剩余额度')), when: [{ any: [[admin], kept, [member, { is: 'agyPool.canAdd' }]] }], note: (cx) => String(cx.read('agyPool.note') || ''),
        acts: [{ id: 'refresh', label: t('刷新用量'), act: 'agyPool.refresh', busy: t('正在刷新…'), done: t('已刷新'), when: [{ any: [[admin], [member, { is: 'agyPool.count' }]] }] }], rows: [
          { type: 'list', id: 'agyPool.list', label: tc('page', '账号'), items: 'agyPool.list', empty: t('暂无账号') },
          { type: 'link', id: 'agyPool.add', icon: 'plus', label: t('添加账号'), go: { page: 'agents/agy/account-new' }, when: [admin] },
          { type: 'link', id: 'agyOwn.add', icon: 'plus', label: t('添加账号'), go: { sheet: 'agy/OwnAgy', title: t('添加自己的账号') }, when: [member, { is: 'agyPool.canAdd' }] },
        ] },
      { id: 'limit', title: t('达到用量上限时'), when: some, rows: [
        { type: 'toggle', id: 'agyPool.auto', label: t('额度用尽时自动切换账号'), bind: 'agyPool.auto', sub: { ref: 'agyPool.few' }, confirm: 'ask' },
        { type: 'choice', id: 'agyPool.strategy', label: t('分派方式'), bind: 'agyPool.strategy', indent: true, when: [{ is: 'agyPool.auto' }] },
        { type: 'toggle', id: 'agyPool.seamless', label: t('会话中无缝切换账号'), bind: 'agyPool.seamless', indent: true, when: [admin, { is: 'agyPool.auto' }] },
      ] },
      { id: 'log', title: (cx) => (cx.read('agyPool.smart') ? t('最近分派') : t('最近自动切换')), when: [admin, { is: 'agyPool.log' }], rows: [
        { type: 'list', id: 'agyPool.log', label: t('最近分派'), items: 'agyPool.log' },
      ] },
    ] }),

  sub('account', t('账号'), { owner: 'server', when: [on, use, { any: [[admin], kept] }], parent: 'agents/agy/accounts', hero: 'account', arg: { title: 'agyPool.name', exists: 'agyPool.exists' },
    sections: [
      { id: 'main', rows: [
        { type: 'status', id: 'agyAccount.trouble', label: t('用量'), bind: 'agyPool.trouble', sub: { ref: 'agyPool.troubleText' }, when: [{ is: 'agyPool.trouble' }] },
        { type: 'status', id: 'agyAccount.email', label: t('邮箱'), bind: 'agyPool.email', when: [{ is: 'agyPool.email' }] },
        { type: 'link', id: 'agyOwnAccount.login', label: t('重新登录'), go: { sheet: 'agy/OwnAgy', title: t('重新登录') }, when: [member, { is: 'agyPool.relogin' }] },
        { type: 'link', id: 'agyOwnAccount.key', label: t('更换 API Key'), go: { sheet: 'agy/OwnAgy', title: t('更换 API Key') }, when: [member, { is: 'agyPool.rekey' }] },
        { type: 'action', id: 'agyAccount.use', label: t('设为当前'), act: 'agyPool.activate', verb: t('切换'), when: [{ is: 'agyPool.idle' }] },
        { type: 'text', id: 'agyAccount.label', label: t('备注名'), bind: 'agyPool.label', max: 60, when: [{ is: 'agyPool.editable' }] },
        { type: 'choice', id: 'agyAccount.plan', label: t('套餐'), bind: 'agyPool.plan', as: 'segment', when: [admin],
          options: [{ value: '', label: t('自动') }, { value: 'free', label: 'Free' }, { value: 'pro', label: 'Pro' }, { value: 'ultra', label: 'Ultra' }] },
        { type: 'status', id: 'agyAccount.order', label: t('顺序'), bind: 'agyPool.order', when: [{ is: 'agyPool.many' }],
          acts: [{ id: 'up', label: t('上移'), act: 'agyPool.moveUp', when: [{ is: 'agyPool.up' }] }, { id: 'down', label: t('下移'), act: 'agyPool.moveDown', when: [{ is: 'agyPool.down' }] }] },
        { type: 'panel', id: 'agyAccount.freeze', panel: 'AgentFreeze', props: { pool: 'agyPool' }, when: [{ is: 'agyPool.freezable' }] },
        { type: 'link', id: 'agyAccount.reauth', label: t('重新授权 Google 账号'), go: { sheet: 'agy/Reauth', title: t('重新授权 Google 账号') }, when: [admin, { is: 'agyPool.remote' }] },
      ] },
      { id: 'more', title: t('高级'), fold: true, when: [admin, { is: 'agyPool.manual' }], rows: [
        { type: 'link', id: 'agyAccount.token', label: t('更换 Refresh Token'), go: { sheet: 'agy/Token', title: t('更换 Refresh Token') } },
      ] },
      { id: 'remove', when: [admin], rows: [
        { type: 'action', id: 'agyAccount.logout', label: t('退出本机登录'), act: 'agyPool.logout', busy: t('正在退出…'), danger: true, when: [{ is: 'agyPool.signedHere' }], qa: 'skip',
          confirm: { title: t('退出当前 Antigravity 账号？'), body: t('退出后需在服务器终端运行 agy 重新登录。进行中的对话将中断。'), yes: t('退出登录') } },
        { type: 'action', id: 'agyAccount.delete', label: t('删除账号'), act: 'agyPool.delete', busy: t('正在删除…'), danger: true, when: [{ is: 'agyPool.spare' }],
          confirm: { title: (cx, at) => t('删除账号「{name}」？', { name: String(cx.read('agyPool.name', at) || '') }),
            body: (cx, at) => (cx.read('agyPool.remote', at) ? t('将移除该账号在 Bridge 账号池中保存的授权令牌，不影响本机其他应用。') : t('仅从账号池中移除该账号，不会退出本机 agy 登录。')), yes: t('删除') } },
      ] },
      { id: 'drop', when: kept, rows: [
        { type: 'action', id: 'agyOwnAccount.remove', label: t('移除账号'), act: 'agyPool.delete', busy: t('正在移除…'), danger: true,
          confirm: { title: (cx, at) => t('移除账号「{name}」？', { name: String(cx.read('agyPool.name', at) || '') }), body: (cx) => String(cx.read('agyPool.dropText') || ''), yes: t('移除') } },
      ] },
    ] }),

  sub('account-new', t('添加账号'), { ...host, parent: 'agents/agy/accounts',
    sections: [{ id: 'main', rows: [{ type: 'panel', id: 'agyNew.form', panel: 'agy/NewAccount', find: [{ row: 'agyNew.login', label: t('使用 Google 账号登录') }] }] }] }),

  sub('new', t('新对话默认'), {
    sections: [
      { id: 'main', rows: [
        { type: 'choice', id: 'agy.defaultMode', label: t('默认运行模式'), bind: 'agy.defaultMode' },
        { type: 'choice', id: 'agy.defaultProjectId', label: t('默认项目工作空间'), bind: 'agy.defaultProjectId' },
      ] },
      { id: 'dirs', title: t('附加工作目录'), rows: [
        { type: 'list', id: 'agy.dirs', label: t('附加工作目录'), items: 'agy.additionalDirectories', empty: t('暂无附加目录') },
        { type: 'panel', id: 'agy.dirAdd', panel: 'agy/AddFolder', find: [{ row: 'agy.addDir', label: t('添加目录') }] },
      ] },
    ] }),

  sub('chat', t('对话'), {
    sections: [
      { id: 'main', rows: [
        { type: 'choice', id: 'agy.theme', label: t('分页主题'), bind: 'agy.theme' },
        { type: 'choice', id: 'agy.fontSize', label: t('对话字号'), bind: 'agy.fontSize', as: 'segment' },
      ] },
      { id: 'words', rows: [
        { type: 'text', id: 'agy.prompt', label: t('追加系统提示词'), bind: 'agy.systemPromptAppend', lines: 9, max: 8000 },
      ] },
    ] }),

  sub('prompt', t('系统提示词'), { owner: 'account', admin: true, width: 'split', status: ['agyPrompt.when'], when: [on, use, admin],
    sections: [
      { id: 'main', rows: [
        // 各节由面板画；能搜到、能直达的列在 find 里
        { type: 'panel', id: 'agyPrompt.presets', panel: 'agy/PromptPresets', find: [
          { row: 'agyPrompt.source', label: t('正文来源') }, { row: 'agyPrompt.g-base', label: t('Bridge 说明') }, { row: 'agyPrompt.append', label: t('追加指令') },
          { row: 'agyPrompt.files', label: t('附加文件') }, { row: 'agyPrompt.assign', label: t('适用项目') },
        ] },
      ] },
    ] }),

  sub('dispatch', t('子代理调用策略'), { owner: 'account', width: 'wide', when: [on, use, shell],
    sections: [{ id: 'main', rows: [
      { type: 'panel', id: 'agyDispatch.policy', panel: 'Dispatch', props: { agent: 'agy' }, find: [
        { row: 'agyDispatch.pool', label: t('可用模型') },
        { row: 'agyDispatch.scope', label: t('生效范围') },
        { row: 'agyDispatch.strategy', label: t('策略') },
        { row: 'agyDispatch.tiers', label: t('四档落点') },
        { row: 'agyDispatch.chart', label: t('性价比图') },
        { row: 'agyDispatch.note', label: t('口述备注') },
      ] },
    ] }] }),

  sub('tools', t('工具'), {
    sections: [
      { id: 'main', rows: [tool('enabled', t('允许 Antigravity 使用 Bridge 工具'))] },
      // 名称与各组对应的 Bridge 功能照 lib/agy/hub-tool-rows.js（在扩展里，这里不能引；对得上由 ext/agy/rows.test.js 查）
      { id: 'kinds', title: t('允许的工具类别'), when: [{ is: 'agy.tool.enabled' }], rows: [
        tool('media', t('媒体生成')),
        tool('ui', t('界面协同')),
        tool('phoneFiles', t('手机文件收发'), 'phone-files'),
        tool('browser', t('侧边浏览器'), 'browser'),
        tool('terminal', t('共享终端'), 'terminal'),
        tool('workspace', t('工作区协同'), 'workspace-tools'),
        tool('bridgeOps', t('Bridge 手册与操作'), 'agent-api'),
        tool('device', t('操作我的电脑')),
        tool('visualize', t('对话内交互图表'), 'visualize'),
        tool('sessions', t('会话协作'), 'session-tools'),
        tool('phoneControl', t('操控我的手机'), 'phone-control'),
        tool('pr', t('拉取请求'), 'pr'),
        tool('projectMemory', t('项目记忆')),
        tool('pluginTools', t('插件工具')),
        tool('remoteConnectors', t('远程连接器')),
      ] },
      { id: 'host', title: t('扩展'), owner: 'server', when: [admin], rows: [
        { type: 'link', id: 'agy.mcp', label: t('MCP 服务器'), go: { page: 'agents/agy/mcp' } },
        { type: 'link', id: 'agy.plugins', label: t('Antigravity 插件'), go: { page: 'agents/agy/plugins' } },
      ] },
    ] }),

  sub('mcp', t('MCP 服务器'), { ...host, parent: 'agents/agy/tools',
    sections: [{ id: 'main', title: t('已配置的服务器'), acts: [{ id: 'refresh', label: t('刷新'), act: 'agyMcp.refresh', busy: t('正在刷新…') }], rows: [
      { type: 'list', id: 'agyMcp.list', label: t('MCP 服务器'), items: 'agyMcp.list', empty: t('暂无 MCP 服务器'), when: [{ not: [{ is: 'agyMcp.raw' }] }] },
      { type: 'panel', id: 'agyMcp.raw', panel: 'agy/RawList', uses: ['agyMcp.raw'], props: { from: 'agyMcp.raw' }, when: [{ is: 'agyMcp.raw' }] },
      { type: 'link', id: 'agyMcp.add', icon: 'plus', label: t('添加 MCP 服务器'), go: { sheet: 'agy/AddMcp', title: t('添加 MCP 服务器') } },
    ] }] }),
  sub('plugins', t('Antigravity 插件'), { ...host, parent: 'agents/agy/tools',
    sections: [
      { id: 'main', title: t('已安装的插件'), acts: [{ id: 'refresh', label: t('刷新'), act: 'agyPlugins.refresh', busy: t('正在刷新…') }], rows: [
        { type: 'list', id: 'agyPlugins.list', label: t('Antigravity 插件'), items: 'agyPlugins.list', empty: t('暂无已安装的插件'), when: [{ not: [{ is: 'agyPlugins.raw' }] }] },
        { type: 'panel', id: 'agyPlugins.raw', panel: 'agy/RawList', uses: ['agyPlugins.raw'], props: { from: 'agyPlugins.raw' }, when: [{ is: 'agyPlugins.raw' }] },
      ] },
      { id: 'install', title: t('从名称或路径安装'), rows: [
        { type: 'panel', id: 'agyPlugins.add', panel: 'agy/InstallPlugin', find: [{ row: 'agyPlugins.install', label: t('从名称或路径安装') }] },
      ] },
    ] }),

  // 只有一件事：把隐藏了的会话找回来。没有隐藏的就没有这一页
  sub('sessions', t('会话'), { when: [on, use, { is: 'agy.hidden' }],
    sections: [{ id: 'main', rows: [
      { type: 'action', id: 'agy.restoreHidden', label: t('已隐藏的会话'), value: 'agy.hidden', act: 'agy.restoreHidden', verb: t('全部恢复'), busy: t('恢复中…') },
    ] }] }),

  sub('advanced', t('高级'), { ...host,
    sections: [
      { id: 'runtime', title: t('运行组件'), rows: [
        { type: 'panel', id: 'agy.runtime', panel: 'AgentRuntime', props: { agent: 'agy' }, find: [{ row: 'agyRuntime.current', label: t('运行组件版本') }, { row: 'agyRuntime.latest', label: t('检查更新') }] },
      ] },
      { id: 'process', title: t('常驻进程'), acts: [{ id: 'refresh', label: t('刷新'), act: 'agy.refresh', busy: t('正在刷新…') }], rows: [
        { type: 'status', id: 'agy.process', label: t('状态'), bind: 'agy.process', sub: { ref: 'agy.processNote' }, qa: 'skip',
          acts: [{ id: 'restart', label: t('重启'), act: 'agy.restart', busy: t('正在重启…'), confirm: 'ask' }] },
        { type: 'status', id: 'agy.up', label: t('运行时长'), bind: 'agy.up', sub: { ref: 'agy.upSince' } },
        { type: 'status', id: 'agy.turns', label: t('运行中轮次'), bind: 'agy.turns' },
        { type: 'status', id: 'agy.mounted', label: t('已加载会话'), bind: 'agy.mounted' },
        { type: 'status', id: 'agy.log', label: t('运行日志文件'), bind: 'agy.log', sub: { ref: 'agy.logPath' }, acts: [{ id: 'open', label: t('打开'), act: 'agy.openLog', when: [{ is: 'agy.logThere' }] }] },
      ] },
      { id: 'debug', title: t('调试'), owner: 'account', rows: [
        { type: 'toggle', id: 'agy.debugMode', label: t('调试模式'), bind: 'agy.debugMode' },
      ] },
    ] }),
];
export default pages;
