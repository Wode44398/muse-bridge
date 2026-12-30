// 插件：bridge 的功能都是插件——内置功能（默认套装）、agent 扩展、第三方插件。这组操作看状态、开关、改配置、
// 登记 / 卸载 / 重新加载第三方插件。业务在 plugins/（内核 kernel/），同设置 › 扩展 › 功能扩展页（routes/plugins.mjs）。
// 只有服务器主机能用。写插件的方法见手册 plugins 章（manual topic=plugins）。

import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { kernel } from '../../plugins/state.mjs';
import { linkLocal, uninstallPlugin, reloadPlugin, PluginError } from '../../plugins/discover.mjs';
import { installFromGithub, checkUpdate } from '../../plugins/github.mjs';
import { marketOverview, installFromMarket, rollbackInstalled, restoreBuiltinVersion, isRevoked } from '../../plugins/market.mjs';
import { accountView, precheck, publishToCommunity, submissionStatus } from '../../plugins/market/publish.mjs';
import { scaffoldPlugin, EXAMPLES, TEMPLATES, APP_TEMPLATE_IDS, ScaffoldError } from '../../plugins/scaffold.mjs';
import { localOrigin } from '../local-origin.mjs';
import path from 'node:path';
import { pluginView, pluginsOverview, riskyGrants } from '../../routes/plugins.mjs';
import { panelView, refreshStatuses, runAction } from '../../plugins/panel.mjs';
import { pluginLogs } from '../../plugins/logs.mjs';
import { busPublishAll } from '../../runtime/bus.mjs';

defineGroup('plugins', '插件', 'bridge 的功能扩展：内置功能逐项开关、改配置；登记 / 重载 / 卸载第三方插件（写法见手册 plugins 章）。');

const changed = () => busPublishAll({ type: 'plugins.changed' });
const wrap = async (fn) => {
  try { return await fn(); }
  catch (e) {
    if (e instanceof OpError) throw e;
    const status = e instanceof PluginError ? e.status : 400;
    throw new OpError(status === 404 ? 'not_found' : status === 409 ? 'conflict' : 'bad_args', String(e?.message || e));
  }
};
const must = (id) => { if (!kernel.has(id)) throw new OpError('not_found', '未找到插件「' + id + '」', { hint: '先 plugins.list 看有哪些' }); };

defineOp({
  name: 'plugins.list', title: '列出插件',
  desc: [
    '每项：id、name、description、category（network / agent-tools / automation / sharing / devices / integration / appearance / system / agent / third-party）、',
    'source（builtin 内置 | module agent 扩展 | installed 装的 | local 本机开发目录）、enabled（该不该开）、active（此刻在不在跑）、',
    'status（active / disabled / blocked 缺依赖 / error）、error、problems（存着的配置哪几项坏了、已退回默认值）、',
    'locked（不能在这里关：核心或 agent 扩展，后者在 Agent 页开关）、restart（改了要重启服务器才生效）、pendingRestart、',
    'requires、schema（配置项：type / default / desc / enum…）、config（当前配置，secret 打码）。restartPending 为 true 表示有改动等重启。',
  ].join(''),
  need: ['server.manage'],
  handler: async () => {
    await refreshStatuses(kernel.list().filter((p) => p.active).map((p) => p.id));
    return pluginsOverview();
  },
});

defineOp({
  name: 'plugins.status', title: '看一个插件的运行状态',
  desc: '插件自报的状态块（status：tone ok / warn / error / idle、text、items）、它托管的子进程（processes：state、pid、restarts、lastExit、health）、'
    + '入站回调地址（hooks）、定时任务（schedules）、用量（usage：用过 ctx.chat 的插件）、可用的动作按钮（actions）、清单体检提示（lint）。'
    + 'logs=plugin 附上插件自己的日志（ctx.log / warn / error，最近 200 条）；logs=子进程名附上该子进程最后 200 行日志。',
  access: 'read', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '插件 id' },
    logs: { type: 'string', desc: "可选：'plugin' = 插件自己的日志；子进程名 = 它的日志尾巴" },
  },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    await refreshStatuses([args.id]);
    const { panelStatus, optionFields, ...rest } = panelView(args.id);
    const ex = kernel.get(args.id)?.extra || {};
    const out = { id: args.id, active: kernel.isActive(args.id), status: panelStatus || null, ...rest, ...(ex.lint && ex.lint.length ? { lint: ex.lint } : {}) };
    if (args.logs === 'plugin') {
      out.log = pluginLogs(args.id, { lines: 200 }).map((l) => `${new Date(l.t).toISOString()} ${l.level} ${l.text}`);
    } else if (args.logs) {
      const h = kernel.contextOf(args.id)?.process?.get(args.logs);
      if (!h) throw new OpError('not_found', '没有子进程「' + args.logs + '」（插件自己的日志用 logs=plugin）');
      out.log = h.tail(200);
    }
    return out;
  }),
});

defineOp({
  name: 'plugins.action', title: '按插件的动作按钮',
  desc: '执行插件用 ctx.action 登记的动作（如「重启连接端」）。先 plugins.status 看 actions；带 confirm 的动作是插件认为要先问用户的，照做。',
  access: 'write', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '插件 id' },
    action: { type: 'string', required: true, desc: '动作 id' },
    args: { type: 'object', desc: '可选：传给动作的参数' },
  },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    if (!kernel.isActive(args.id)) throw new OpError('conflict', '插件未启用');
    try { return await runAction(args.id, args.action, ctx, args.args || {}); }
    catch (e) { throw new OpError(e.status === 404 ? 'not_found' : 'failed', String(e?.message || e)); }
  }),
});

defineOp({
  name: 'plugins.toggle', title: '打开 / 关闭一个插件',
  desc: '热插件当场生效（路由、Claude 工具、后台任务一并挂上 / 摘下）；restart 为 true 的只落盘，重启服务器后生效。'
    + '关掉一个插件会连带停掉依赖它的插件。关掉用户正在用的功能前先问用户。',
  access: 'write', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '插件 id' },
    enabled: { type: 'boolean', required: true, desc: 'true 打开 / false 关闭' },
  },
  example: { id: 'wallpapers', enabled: false },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    const rv = args.enabled ? isRevoked(kernel, args.id) : null;
    if (rv) throw new OpError('conflict', '这个社区插件已被下架' + (rv.reason ? '：' + rv.reason : '') + '，不能再启用', { hint: '卸载它（plugins.uninstall），或用 plugins.market_install 装一个没被下架的版本' });
    const p = await kernel.setEnabled(args.id, args.enabled);
    changed();
    return { plugin: pluginView(p) };
  }),
});

defineOp({
  name: 'plugins.config', title: '改插件的配置',
  desc: '按插件的 schema 校验（错一项整体拒，返回哪一项错在哪）；只传要改的那几项也行——没传的回到默认值，所以一般先 plugins.list 取当前 config 改完整体传回。'
    + 'secret 项传打码串「••••••••」= 沿用旧值。热插件当场重启生效。',
  access: 'write', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '插件 id' },
    config: { type: 'object', required: true, desc: '新配置 { 字段: 值 }' },
    confirmGrant: { type: 'boolean', desc: '授权字段（type user）里 grant chat 新选了服务器主机或 Pro 档账号、grant chat.agy 新选了任何账号时必须带 true——先问过用户再带' },
  },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    const risky = args.confirmGrant ? [] : riskyGrants(args.id, args.config);
    if (risky.length) {
      const named = (grant) => risky.filter((a) => a.grant === grant).map((a) => a.name).join('、');
      const [claude, agy] = [named('chat'), named('chat.agy')];
      const what = [claude && '「' + claude + '」授权给插件以它的身份跑 Claude（有命令行、权限大）', agy && '「' + agy + '」授权给插件以它的身份使用 Antigravity（会话与用量归该账号，能读到工作区以外的文件）'].filter(Boolean).join('，并把');
      throw new OpError('conflict', '这次配置把' + what, { hint: '先问用户同不同意；同意后带 confirmGrant: true 重试' });
    }
    const p = await kernel.setConfig(args.id, args.config, { confirmGrant: args.confirmGrant === true });
    changed();
    return { plugin: pluginView(p) };
  }),
});

defineOp({
  name: 'plugins.link', title: '登记一个本机插件目录',
  desc: '把服务器上的一个插件目录（含 bridge-plugin.json；入口 index.mjs 可选——只有页面的插件可以没有，但清单里要声明页面：ui.apps / ui.panel / ui.settings）'
    + '登记成插件并按清单启用，代码直接从那个目录加载——改完代码调 plugins.reload 即生效，不用打包。给用户写插件时：先在工作空间里写好目录，再用它登记。',
  access: 'write', need: ['server.manage'],
  params: { path: { type: 'string', required: true, desc: '插件目录的绝对路径（服务器上的）' } },
  handler: (ctx, args) => wrap(async () => {
    const p = await linkLocal(kernel, args.path);
    changed();
    return { plugin: pluginView(p) };
  }),
});

defineOp({
  name: 'plugins.install_github', title: '从 GitHub 装一个插件',
  desc: '下载并安装 GitHub 仓库里的插件：没写 ref 用最新 Release（有 .zip 资产用资产），没发过 Release 用默认分支；覆盖安装同 id 的已装插件 = 升级。'
    + '插件和 bridge 同进程、权限相同——只装用户点名要装、信得过的仓库，装之前先跟用户确认。',
  access: 'danger', need: ['server.manage'],
  params: { repo: { type: 'string', required: true, desc: 'owner/repo、owner/repo@ref，或仓库网址' } },
  example: { repo: 'someone/bridge-weather' },
  handler: (ctx, args) => wrap(async () => {
    const p = await installFromGithub(kernel, args.repo);
    changed();
    return { plugin: pluginView(p) };
  }),
});

defineOp({
  name: 'plugins.check_update', title: '检查 GitHub 插件有没有新版',
  desc: '只对从 GitHub 装的插件有效：比最新 Release 的版本号和已装的清单版本。newer 为 true 时用 plugins.install_github 装同一个仓库即升级。',
  access: 'read', need: ['server.manage'],
  params: { id: { type: 'string', required: true, desc: '插件 id' } },
  handler: (ctx, args) => wrap(async () => { must(args.id); return checkUpdate(kernel, args.id); }),
});

defineOp({
  name: 'plugins.market', title: '看插件市场（官方 + 社区）',
  desc: '官方插件市场（签过名的索引，只有 bridge 官方的插件）：每项 id、name、description、builtin（true = 内置功能的市场版，装上盖住内置实现）、'
    + 'state（none 没装 / installed 装了 / builtin 用着内置版 / override 用着市场版 / taken id 被本机目录占了）、current（已装版本）、'
    + 'latest（这台 bridge 能装的最新版：version、notes 更新说明、restart 要不要重启）、update（有没有更新）、versions（全部版本，problem 非空 = 这台装不了）、'
    + 'blocked（latest 为空时这台为什么一版都装不了，多半是 bridge 版本不合）、rollback（回收区里能回退到的版本）。updates 汇总有更新的。'
    + 'market.error 是最近一次拉取的错误（有缓存时照样列出）；market.off=true = 部署方在 config.json 关掉了市场；market.official=false = 换成了自建市场。refresh=true 强制重拉。'
    + 'community 是社区市场（任何 bridge 用户投稿、只有自动检查、没有人工审核）：community.plugins 每项另有 publisher（作者的 GitHub 账号）、'
    + 'latest.kind（page 纯页面，只在沙箱页面里跑 / server 含服务端代码，在这台服务器上以 bridge 全部权限运行）、latest.caps（检测到的能力：process 运行外部程序、network 访问网络、files 读写服务器文件、env 读环境变量、core 调用 bridge 内部模块）、'
    + 'revoked（已装的这一版被下架了，已自动停用）、report（举报链接）。community.market.empty=true = 社区市场还没有插件。updates 里每项的 channel 说明来自哪边。',
  access: 'read', need: ['server.manage'],
  params: { refresh: { type: 'boolean', desc: '可选：不用缓存，马上重新拉索引' } },
  handler: (ctx, args) => wrap(() => marketOverview(kernel, { refresh: !!args.refresh })),
});

defineOp({
  name: 'plugins.market_install', title: '从插件市场（官方 / 社区）装 / 更新插件',
  desc: '下载、校验（签名 + sha256）并安装；已装的就是更新。builtin 条目 = 装内置功能的市场版（盖住内置实现，起不来会自动退回内置版）。'
    + 'version 不填 = 这台 bridge 能装的最新版。更新只提示不自动装：用户没点名要装 / 更新时先跟用户确认。restart 插件装完要重启服务器才换上。'
    + '社区插件用 channel=community：没有人工审核；kind=server 的会在这台服务器上以 bridge 全部权限运行，必须先把作者、检测到的能力原样告诉用户、用户明确同意后才带 ack=true，否则报 needAck。',
  access: 'danger', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '市场里的插件 id' },
    version: { type: 'string', desc: '可选：装指定版本（如 1.2.0），用来降级或钉版本' },
    channel: { type: 'string', enum: ['official', 'community'], desc: '可选：community = 社区市场；缺省官方' },
    ack: { type: 'boolean', desc: '社区里含服务端代码的插件必填 true：表示用户看过风险（作者、能力、没人审过）并同意安装' },
  },
  example: { id: 'qq-onebot' },
  handler: (ctx, args) => wrap(async () => {
    let p;
    try { p = await installFromMarket(kernel, String(args.id || ''), args.version ? String(args.version) : '', { channel: args.channel === 'community' ? 'community' : 'official', ack: args.ack === true }); }
    catch (e) {
      if (e?.needAck) throw new OpError('conflict', e.message, { data: { needAck: e.needAck }, hint: '把作者（publisher）、种类与检测到的能力（capLabels）告诉用户，用户同意后带 ack=true 重试' });
      throw e;
    }
    changed();
    return { plugin: pluginView(kernel.get(args.id) || p), pendingRestart: !!p?.pendingRestart };
  }),
});

defineOp({
  name: 'plugins.rollback', title: '插件回退到上一版',
  desc: '从回收区换回最近一份旧版（离线可用）：装的插件、或内置功能的市场版。当前版本照旧进回收区，可以再回退回来。没有旧版时报 not_found。',
  access: 'write', need: ['server.manage'],
  params: { id: { type: 'string', required: true, desc: '插件 id' } },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    const p = await rollbackInstalled(kernel, args.id);
    changed();
    return { plugin: pluginView(kernel.get(args.id) || p), pendingRestart: !!p?.pendingRestart };
  }),
});

defineOp({
  name: 'plugins.restore_builtin', title: '内置功能恢复内置版',
  desc: '把内置功能的市场版移进回收区、换回随程序发布的内置实现；同一个市场版本之后不再提示更新。restart 插件要重启服务器才换回。',
  access: 'write', need: ['server.manage'],
  params: { id: { type: 'string', required: true, desc: '内置功能的插件 id' } },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    const p = await restoreBuiltinVersion(kernel, args.id);
    changed();
    return { plugin: pluginView(kernel.get(args.id) || p), pendingRestart: !!p?.pendingRestart };
  }),
});

defineOp({
  name: 'plugins.scaffold', title: '新建一个插件骨架（可直接登记）',
  desc: '在服务器上建好插件目录并（缺省）登记启用——给用户写插件的第一步。缺省目录 = 你工作空间下的 plugins-dev/<id>/（已存在且非空就拒）。'
    + 'from 不填：最小骨架（清单 + 接口 + Claude 工具 + agent 操作 + 状态块；panel=true 再带一个控制面板页面）；'
    + 'from 填示例名：把示例整个拷过来当起点（id 换成新的）：' + Object.entries(EXAMPLES).map(([k, v]) => `${k}（${v}）`).join('；') + '。'
    + '要做「应用」（主页图标 + 全屏分页）用 template（与 from 互斥，应用 id 固定为 main、标题用 name）：' + Object.entries(TEMPLATES).map(([k, v]) => `${k}（${v}）`).join('；') + '。'
    + '建好后照手册 plugins 章改：有服务端代码的改 bridge-plugin.json 与入口 index.mjs；纯页面插件（如从 hello-app 起步的）没有 index.mjs，改 bridge-plugin.json 与 web/ 下的页面和图标。'
    + '改完调 plugins.reload；应用做好后用 ui.open 的 app 参数（<插件 id>:main）带用户去看。插件给 Claude 的工具要下一条消息才出现。',
  access: 'write', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '插件 id：小写字母开头，只用小写字母、数字、连字符（≤48 字）' },
    from: { type: 'string', enum: Object.keys(EXAMPLES), desc: '可选：拿哪个示例当起点' },
    template: { type: 'string', enum: [...APP_TEMPLATE_IDS], desc: '可选：骨架模板，缺省 basic（最小骨架）；app-page 页面应用 / app-view 声明式应用 / app-chat 和 Claude 对话的应用。与 from 互斥' },
    panel: { type: 'boolean', desc: '可选：最小骨架再带一个控制面板页面（只给 basic 骨架）' },
    name: { type: 'string', desc: '可选：显示名' },
    description: { type: 'string', desc: '可选：一句话说明' },
    dir: { type: 'string', desc: '可选：插件目录的绝对路径（服务器上的），缺省 <工作空间>/plugins-dev/<id>' },
    link: { type: 'boolean', desc: '可选：建好就登记启用，缺省 true' },
  },
  example: { id: 'weather', panel: true, name: '天气' },
  handler: (ctx, args) => wrap(async () => {
    const dir = args.dir ? String(args.dir) : path.join(ctx.cwd, 'plugins-dev', String(args.id || ''));
    let r;
    const tpl = args.template && args.template !== 'basic' ? String(args.template) : null;
    try { r = scaffoldPlugin({ id: args.id, dir, panel: !!args.panel, from: args.from || null, template: tpl, name: args.name || '', description: args.description || '' }); }
    catch (e) { if (e instanceof ScaffoldError) throw new OpError('bad_args', e.message); throw e; }
    // 应用模板：告诉调用方应用键、本机地址和下一步（改代码 → plugins.reload → 自测 → ui.open 的 app 参数带用户去看）。
    // 地址直接放进返回值：只读「做一个应用」这一路的 agent 不会再去调 whoami，没有它就只能扫本机端口去猜是哪个 bridge
    const app = tpl ? String(args.id) + ':main' : null;
    const local = localOrigin();
    const after = tpl
      ? (tpl === 'app-view' ? '改 index.mjs 里的 view / actions' : '改 web/app.html') + ' → 调 plugins.reload → 自测：在内置浏览器里打开 ' + local
        + '/（这就是本机这台 bridge，别去扫端口找），主页上点这个应用的图标，先 find / read_page 拿 ref 再点 → 用 ui.open 的 app 参数（' + app + '）带用户去看'
      : '改代码 → 调 plugins.reload → 用 curl 或内置浏览器调 ' + local + ' 上的接口自测';
    if (args.link === false) return { dir: r.dir, files: r.files, linked: false, local, ...(app ? { app } : {}), next: '调 plugins.link {path} 登记；之后' + after };
    const p = await linkLocal(kernel, r.dir);
    changed();
    return { dir: r.dir, files: r.files, linked: true, plugin: pluginView(p), local, ...(app ? { app } : {}), next: after };
  }),
});

defineOp({
  name: 'plugins.reload', title: '重新加载第三方插件',
  desc: '重读清单与代码（整个插件目录里的模块都换成新的），按当前配置重新启用。只对装的 / 本机目录的插件有效；内置功能随程序更新。'
    + '启用失败时返回的 plugin.status 是 error、plugin.error 写着原因（语法错、apply 抛错……）。',
  access: 'write', need: ['server.manage'],
  params: { id: { type: 'string', required: true, desc: '插件 id' } },
  handler: (ctx, args) => wrap(async () => {
    const p = await reloadPlugin(kernel, args.id);
    changed();
    return { plugin: pluginView(p) };
  }),
});

defineOp({
  name: 'plugins.uninstall', title: '卸载第三方插件',
  desc: '装的插件：停用后把目录移进回收区（数据根 plugins/.trash，留最近 3 份）；本机目录：只取消登记，不删你的文件。内置功能只能关、不能卸。',
  access: 'danger', need: ['server.manage'],
  params: { id: { type: 'string', required: true, desc: '插件 id' } },
  handler: (ctx, args) => wrap(async () => {
    await uninstallPlugin(kernel, args.id);
    changed();
    return { id: args.id, removed: true };
  }),
});

defineOp({
  name: 'plugins.community_account', title: '看发布到社区用的 GitHub 账号',
  desc: '发布到社区市场要用作者自己的 GitHub 账号。回 { ok, login, via（gh = 这台电脑 gh 登录的账号 / device 设备码登录 / token 粘贴的令牌）, deviceLogin（能不能用设备码登录） }；'
    + 'ok=false 时让用户去 设置 › 管理插件 › 发布到社区 里登录（令牌不经过对话）。',
  access: 'read', need: ['server.manage'],
  params: {},
  handler: () => wrap(() => accountView()),
});

defineOp({
  name: 'plugins.community_check', title: '发布到社区前预检一个插件',
  desc: '用社区市场 CI 的同一份规则检查一个装好的或本机目录里的插件：文件类型与大小、清单、更新说明、服务端代码可读与不许动态执行、插件名归属与版本号。'
    + '回 report { ok, errors[], warnings[], kind, caps, capLabels, version }。errors 非空时照着改插件目录再查；notes 是这一版的更新说明（没写 market.json 时必填）。',
  access: 'read', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '插件 id' },
    notes: { type: 'string', desc: '这一版的更新说明' },
    nameEn: { type: 'string', desc: '可选：英文名' },
    descriptionEn: { type: 'string', desc: '可选：英文说明' },
  },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    const r = await precheck(kernel, args.id, { notes: args.notes || '', nameEn: args.nameEn || '', descriptionEn: args.descriptionEn || '' });
    return { report: r.report, login: r.login };
  }),
});

defineOp({
  name: 'plugins.community_publish', title: '把插件发布到社区市场',
  desc: '以用户自己的 GitHub 账号把插件交成市场仓库的拉取请求（公开可见）；自动检查通过后自动上架，所有 bridge 用户都能看到并安装。'
    + '这是对外公开的动作：用户没亲口要求发布这个插件时先确认。先跑 plugins.community_check 修到通过。回 { pr, number, version, report }，之后用 plugins.community_status 看进度。',
  access: 'danger', need: ['server.manage'],
  params: {
    id: { type: 'string', required: true, desc: '插件 id' },
    notes: { type: 'string', desc: '这一版的更新说明' },
    nameEn: { type: 'string', desc: '可选：英文名' },
    descriptionEn: { type: 'string', desc: '可选：英文说明' },
  },
  handler: (ctx, args) => wrap(async () => {
    must(args.id);
    try { return await publishToCommunity(kernel, args.id, { notes: args.notes || '', nameEn: args.nameEn || '', descriptionEn: args.descriptionEn || '' }); }
    catch (e) { if (e?.report) throw new OpError('bad_args', e.message, { data: { report: e.report }, hint: '照 report.errors 改插件目录，再 plugins.community_check' }); throw e; }
  }),
});

defineOp({
  name: 'plugins.community_status', title: '看社区投稿的进度',
  desc: '回 { status（none 没投过 / checking 自动检查中 / failed 没通过，report 里是原因 / merged 已合并、等索引更新 / live 已上架 / closed 被关掉 / unknown 查不到）, pr, version, report }。',
  access: 'read', need: ['server.manage'],
  params: { id: { type: 'string', required: true, desc: '插件 id' } },
  handler: (ctx, args) => wrap(() => submissionStatus(String(args.id || ''))),
});
