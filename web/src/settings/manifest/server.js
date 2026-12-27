// @ts-check
// 服务器：整组只给管理员。多数页要能进服务器管理；平台托管的实例里由平台接管的几类整页不出
import { t, tc } from '../../lib/i18n.js';
import { admin, claude, inside, selfHosted } from './make.js';

/** @type {import('./types').When} */
const own = [inside, selfHosted];

/** @type {import('./types').When} */
const managed = [{ is: 'localServer.managed' }];

/** 这一页没有设置项：三孔桥是头图，下面是待处理、进行中、在线、程序 @type {import('./types').Page} */
const overview = {
  id: 'server/overview', group: 'server', title: t('概况'), icon: 'server', hero: 'overview', wet: 'server.wet', owner: 'server', attention: 'server.todo', when: [admin],
  sections: [
    { id: 'now', when: [inside], rows: [
      { type: 'panel', id: 'overview.body', panel: 'Overview', uses: ['server.parts', 'server.runs', 'server.todo'], find: [
        { row: 'overview.routines', label: t('运行中的定时任务'), when: [selfHosted] },
        { row: 'overview.place', label: t('部署方式'), when: [selfHosted] },
        { row: 'overview.diag', label: t('诊断信息') },
      ] },
    ] },
    // 关着远程管理，又不是从服务器本机连的：只列不经过服务器管理那道门的几页
    { id: 'away', note: t('此服务器仅允许在本机管理。'), when: [{ not: [inside] }], rows: [
      { type: 'link', id: 'overview.policy', label: t('注册与默认额度'), go: { page: 'server/policy' }, palette: false },
      { type: 'link', id: 'overview.health', label: t('运行状况'), go: { page: 'server/health' }, palette: false },
      { type: 'link', id: 'overview.feedback', label: t('反馈'), go: { page: 'server/feedback' }, palette: false },
    ] },
  ],
};

/** 只要管理员：关着远程管理又从远程连着时，别的节都不出，保持唤醒两项仍能改 @type {import('./types').Page} */
const health = {
  id: 'server/health', group: 'server', parent: 'server/overview', title: t('运行状况'), icon: 'health', owner: 'server', when: [admin, selfHosted],
  sections: [
    { id: 'run', title: tc('server', '运行'), when: [inside], rows: [
      // 重新启动的确认全站只有一份，取消等待也在里面。没有可用的手段时不给按钮，第二行写怎么办
      { type: 'status', id: 'health.state', label: t('服务器'), bind: 'service.state', sub: { ref: 'service.note' }, qa: 'skip', acts: [
        { id: 'restart', label: t('重新启动'), act: 'restart.ask', when: [{ is: 'service.canRestart' }] },
      ] },
      { type: 'action', id: 'health.stop', label: t('停止服务器'), act: 'service.stop', verb: t('停止'), busy: t('正在停止…'), confirm: 'ask', qa: 'skip', when: [{ is: 'service.canStop' }] },
    ] },
    { id: 'boot', title: t('启动与电源'), rows: [
      { type: 'toggle', id: 'health.autostart', label: t('开机自动启动'), bind: 'service.autostart', sub: { ref: 'service.autostartNote' }, qa: 'skip', when: [inside] },
      claude('keepAwake', { qa: 'write' }),
      claude('keepAwakeOnBattery', { qa: 'write', indent: true, when: [{ is: 'claude.keepAwake' }] }),
    ] },
    { id: 'deps', title: tc('server', '依赖'), when: [inside], rows: [
      { type: 'status', id: 'health.node', label: 'Node', bind: 'service.node' },
    ] },
    { id: 'log', title: t('日志'), when: [inside], rows: [
      { type: 'link', id: 'health.log', label: t('最近日志'), go: { page: 'server/logs' } },
    ] },
    { id: 'crash', title: t('崩溃记录'), when: [inside], rows: [
      { type: 'list', id: 'health.crashes', label: t('崩溃记录'), items: 'service.crashes', empty: t('近 7 天没有崩溃记录') },
    ] },
    // 装在此电脑上的那一套，读写都经桌面客户端。前几行只有客户端自带服务器的形态才有，连本机工程的形态没有
    { id: 'local', title: tc('server', '本机服务器'), owner: 'device', when: [{ serverHere: true }, { cap: 'desktop.serverProcess' }], rows: [
      { type: 'toggle', id: 'local.confirmQuit', label: t('退出客户端时先确认'), bind: 'localServer.confirmQuit', when: managed, qa: 'skip' },
      { type: 'toggle', id: 'local.keepOnline', label: t('插电时保持在线'), bind: 'localServer.keepOnline', sub: { ref: 'localServer.keepOnlineNote' }, when: managed, qa: 'skip' },
      { type: 'action', id: 'local.access', label: t('访问信息'), act: 'localServer.openAccess', verb: t('打开窗口'), when: [...managed, { cap: 'desktop.serverSetup' }], qa: 'skip' },
      { type: 'action', id: 'local.setup', label: t('端口与可连接范围'), act: 'localServer.openSetup', value: 'localServer.listen', verb: t('更改'), when: [...managed, { cap: 'desktop.serverSetup' }], qa: 'skip' },
      { type: 'toggle', id: 'local.autoOpen', label: t('服务器离线时自动打开「启停与日志」'), bind: 'localServer.autoOpen', qa: 'skip' },
      { type: 'action', id: 'local.console', label: t('启停与日志'), act: 'localServer.openConsole', verb: t('打开窗口'), qa: 'skip' },
    ] },
  ],
};

/** @type {import('./types').Page} */
const logs = {
  id: 'server/logs', group: 'server', parent: 'server/health', title: t('最近日志'), owner: 'server', width: 'wide', when: own,
  sections: [{ id: 'lines', rows: [{ type: 'panel', id: 'logs.lines', panel: 'ServerLogs', uses: ['logs.lines'] }] }],
};

/** @type {import('./types').Page} */
const dist = {
  id: 'server/dist', group: 'server', parent: 'server/overview', title: t('更新与分发'), icon: 'update', owner: 'server', attention: 'server.updateReady', when: [inside, { unless: 'update' }],
  sections: [
    { id: 'server', title: t('服务器'), note: (cx) => String(cx.read('dist.how') || ''), rows: [
      { type: 'status', id: 'dist.version', label: t('服务器版本'), bind: 'dist.version', sub: { ref: 'dist.note' }, qa: 'skip', acts: [
        { id: 'check', label: t('检查更新'), act: 'dist.check', busy: t('正在检查…'), when: [{ is: 'dist.action', eq: 'check' }] },
        { id: 'update', label: (cx) => String(cx.read('dist.label') || t('更新')), act: 'dist.update', busy: t('正在处理…'), confirm: 'ask', when: [{ is: 'dist.action', in: ['update', 'script'] }] },
      ] },
      { type: 'link', id: 'dist.notes', label: t('新版本说明'), go: { url: 'dist.page' }, sub: { ref: 'dist.notes' }, when: [{ is: 'dist.page' }], qa: 'skip' },
      // 服务器随此电脑上的客户端一起装：更新只有一处
      { type: 'link', id: 'dist.client', label: t('随桌面客户端更新'), go: { page: 'device/update' }, when: [{ is: 'dist.bundled' }] },
    ] },
    { id: 'apps', title: tc('server', '安装包'), rows: [
      { type: 'status', id: 'dist.desktop', label: t('桌面客户端'), bind: 'dist.client' },
      { type: 'status', id: 'dist.apk', label: t('安卓 App'), bind: 'dist.apk', sub: { ref: 'dist.apkNote' } },
    ] },
  ],
};

/** 平台托管的实例里，配额与备份都由平台管，这里只读 @type {import('./types').Page} */
const data = {
  id: 'server/data', group: 'server', parent: 'server/overview', title: t('数据与备份'), icon: 'log', owner: 'server', status: ['fleet.asof'], when: [admin, { hosted: true }],
  sections: [
    { id: 'quota', title: t('配额'), rows: [
      { type: 'status', id: 'data.mem', label: t('内存'), bind: 'fleet.mem' },
      { type: 'status', id: 'data.cpu', label: t('处理器'), bind: 'fleet.cpu' },
      { type: 'status', id: 'data.sto', label: t('存储'), bind: 'fleet.sto' },
      { type: 'status', id: 'data.pids', label: t('进程数上限'), bind: 'fleet.pids' },
      { type: 'status', id: 'data.daily', label: t('平台模型单日额度'), bind: 'fleet.daily' },
      { type: 'status', id: 'data.idle', label: t('空闲休眠'), bind: 'fleet.idle' },
      { type: 'status', id: 'data.expires', label: t('有效期至'), bind: 'fleet.expires' },
    ] },
    { id: 'backup', title: t('备份'), rows: [
      { type: 'status', id: 'data.backupAt', label: t('上次备份'), bind: 'fleet.backupAt' },
      { type: 'status', id: 'data.backupSize', label: t('备份大小'), bind: 'fleet.backupSize', when: [{ is: 'fleet.hasBackup' }] },
      { type: 'status', id: 'data.backupCount', label: t('保留份数'), bind: 'fleet.backupCount' },
    ] },
    { id: 'portal', rows: [
      { type: 'action', id: 'data.portal', label: t('成员门户'), act: 'fleet.back', verb: t('返回'), when: [{ is: 'fleet.portal' }], qa: 'skip' },
    ] },
  ],
};

/** 图是几圈线路，下面先是名单，再是公网访问与出站网络 @type {import('./types').Page} */
const network = {
  id: 'server/network', group: 'server', parent: 'server/overview', title: t('网络'), icon: 'connect', hero: 'network', wet: 'network.wet', owner: 'server', attention: 'server.netTodo', when: [inside, { unless: 'network' }],
  sections: [
    { id: 'lines', rows: [{ type: 'panel', id: 'network.lines', panel: 'NetLines', uses: ['network.routes'], find: [{ row: 'network.add', label: t('添加线路'), when: [{ probe: 'lines' }, { is: 'network.canAdd' }] }] }] },
    { id: 'access', title: t('公网访问'), rows: [
      { type: 'status', id: 'access.state', label: t('状态'), bind: 'network.access', sub: { ref: 'network.accessNote' }, acts: [
        { id: 'restart', label: (cx) => (cx.read('network.manual') ? t('重新检查') : t('重新启动')), act: 'network.restart', busy: t('处理中…'), confirm: 'ask', when: [{ is: 'network.canRestart' }] },
      ] },
      { type: 'status', id: 'access.address', label: t('公网地址'), bind: 'network.url', sub: { ref: 'network.urlText' }, acts: [{ id: 'open', label: t('打开'), act: 'network.openUrl' }, { id: 'copy', label: t('复制'), act: 'network.copyUrl', done: t('已复制') }] },
      { type: 'status', id: 'access.probe', label: t('外网连通性'), bind: 'network.probe' },
      { type: 'status', id: 'access.program', label: t('隧道程序'), bind: 'network.program' },
      // 隧道由本机脚本管着时，起停只有脚本那一路；从远处连着的不给停，停了就连不回来
      { type: 'status', id: 'access.tunnel', label: t('Cloudflare 隧道'), bind: 'network.tunnel', sub: { ref: 'network.tunnelAt' }, when: [{ is: 'network.scripted' }], qa: 'skip', acts: [
        { id: 'start', label: t('启动'), act: 'network.tunnelStart', busy: t('正在启动…'), when: [{ is: 'network.tunnelDown' }] },
        { id: 'again', label: t('重新启动'), act: 'network.tunnelRestart', busy: t('正在重启…'), confirm: 'ask', when: [{ is: 'network.tunnelUp' }] },
        { id: 'stop', label: t('停止'), act: 'network.tunnelStop', busy: t('正在停止…'), confirm: 'ask', danger: true, when: [{ is: 'network.canStop' }] },
      ] },
      { type: 'panel', id: 'access.form', panel: 'PublicAccess', uses: ['network.accessOpen'], when: [{ is: 'network.accessOpen' }], find: [{ row: 'access.mode', label: t('访问方式') }] },
    ] },
    { id: 'log', title: t('隧道日志'), fold: true, when: [{ is: 'network.hasLog' }], rows: [{ type: 'panel', id: 'access.log', panel: 'TunnelLog', uses: ['network.hasLog'] }] },
    { id: 'out', title: t('出站网络'), rows: [
      { type: 'status', id: 'network.out', label: t('出站方式'), bind: 'network.out', sub: { ref: 'network.outNote' }, acts: [{ id: 'recheck', label: t('重新检测'), act: 'network.recheck', busy: t('正在检测…'), done: t('已检测') }] },
    ] },
  ],
};

/** 局域网的那几条也有这一页，只有地址与延迟 @type {import('./types').When} */
const publicLine = [{ is: 'network.line.public' }];
/** @type {import('./types').Page} */
const line = {
  id: 'server/line', group: 'server', parent: 'server/network', title: t('线路详情'), owner: 'server', when: [inside, { unless: 'network' }], arg: { title: 'network.lineName', exists: 'network.lineExists' },
  sections: [
    { id: 'info', rows: [
      { type: 'text', id: 'line.label', label: t('名称'), bind: 'network.line.label', placeholder: t('未命名'), max: 40, when: publicLine },
      { type: 'status', id: 'line.address', label: t('地址'), bind: 'network.line.address', sub: { ref: 'network.line.addressText' }, acts: [{ id: 'open', label: t('打开'), act: 'network.line.open' }, { id: 'copy', label: t('复制'), act: 'network.line.copy', done: t('已复制') }] },
      { type: 'status', id: 'line.state', label: t('状态'), bind: 'network.line.state', sub: { ref: 'network.line.why' } },
      { type: 'status', id: 'line.here', label: t('此设备延迟'), bind: 'network.line.here' },
      { type: 'status', id: 'line.server', label: t('服务器实测'), bind: 'network.line.server' },
      { type: 'status', id: 'line.devices', label: t('在用设备'), bind: 'network.line.devices' },
      { type: 'panel', id: 'line.history', panel: 'LineHistory', uses: ['network.line.state'], when: [{ is: 'network.line.tracked' }] },
    ] },
    { id: 'check', title: t('线路检查'), when: publicLine, rows: [
      { type: 'status', id: 'line.cert', label: t('证书'), bind: 'network.line.cert' },
      { type: 'status', id: 'line.check', label: t('反向代理'), bind: 'network.line.check', acts: [
        { id: 'check', label: (cx, at) => (cx.read('network.line.checked', at) ? t('重新检查') : tc('线路', '检查')), act: 'network.line.check', busy: t('正在检查…'), when: [{ is: 'network.line.checkable' }] },
      ] },
      { type: 'panel', id: 'line.steps', panel: 'LineCheck', uses: ['network.line.check'], when: [{ is: 'network.line.checked' }] },
    ] },
    { id: 'use', title: t('用途'), note: (cx, at) => String(cx.read('network.line.exposed', at) || ''), when: publicLine, rows: [
      { type: 'status', id: 'line.share', label: tc('线路', '分享链接'), bind: 'network.line.share', acts: [{ id: 'share', label: t('用于分享链接'), act: 'network.line.share', busy: t('正在保存…'), when: [{ is: 'network.line.canShare' }] }] },
      { type: 'toggle', id: 'line.enabled', label: t('启用'), bind: 'network.line.enabled', confirm: 'ask' },
    ] },
    { id: 'remove', when: [{ is: 'network.line.removable' }], rows: [
      { type: 'action', id: 'line.remove', label: t('删除线路'), act: 'network.line.remove', busy: t('正在删除…'), danger: true, confirm: 'ask', qa: 'skip' },
    ] },
  ],
};

/** @type {import('./types').Page} */
const devices = {
  id: 'server/devices', group: 'server', parent: 'server/overview', title: t('全部成员设备'), icon: 'localpc', owner: 'server', status: ['serverDevices.summary', 'serverDevices.gone'], when: own,
  sections: [
    { id: 'off', note: t('此服务器已关闭设备通道（config.json 中 devices=false）：设备无法连接，Claude 也无法使用设备工具。'), when: [{ is: 'serverDevices.off' }], rows: [
      { type: 'status', id: 'devices.off', label: t('设备通道'), bind: 'serverDevices.offText' },
    ] },
    { id: 'list', rows: [
      { type: 'list', id: 'serverDevices.list', label: t('设备'), items: 'serverDevices.list', empty: t('暂无设备。请在电脑上安装桌面客户端并登录。') },
      { type: 'toggle', id: 'devices.showRevoked', label: t('显示已吊销的设备'), bind: 'serverDevices.showRevoked', when: [{ is: 'serverDevices.anyRevoked' }], qa: 'skip' },
      { type: 'status', id: 'devices.release', label: t('客户端最新版本'), bind: 'serverDevices.release' },
      { type: 'link', id: 'devices.log', label: t('设备记录'), go: { page: 'server/device-log' } },
    ] },
    { id: 'more', title: t('高级'), fold: true, rows: [
      { type: 'link', id: 'devices.relay', label: t('导入旧中继的设备'), go: { sheet: 'RelayImport', title: t('导入旧中继的设备') } },
      { type: 'action', id: 'devices.rotate', label: t('主机密钥'), sub: t('服务器上的 rc.mjs、Codex、dimensio 操作设备时使用'), act: 'serverDevices.rotate', verb: t('轮换'), busy: t('正在轮换…'), confirm: 'ask', qa: 'skip' },
    ] },
  ],
};

/** 没有吊销的才有这些动作 @type {import('./types').When} */
const live = [{ is: 'serverDevices.d.live' }];
/** @type {import('./types').Page} */
const device = {
  id: 'server/device', group: 'server', parent: 'server/devices', title: t('设备'), owner: 'server', when: own, arg: { title: 'serverDevices.name', exists: 'serverDevices.exists' },
  sections: [
    { id: 'base', rows: [
      { type: 'text', id: 'dev.name', label: t('名称'), bind: 'serverDevices.d.name', max: 60 },
      { type: 'status', id: 'dev.state', label: t('状态'), bind: 'serverDevices.d.state', sub: { ref: 'serverDevices.d.since' } },
    ] },
    { id: 'info', title: t('设备信息'), rows: [
      { type: 'status', id: 'dev.owner', label: t('所有者'), bind: 'serverDevices.d.owner' },
      { type: 'status', id: 'dev.os', label: t('系统'), bind: 'serverDevices.d.os' },
      { type: 'status', id: 'dev.host', label: t('主机名'), bind: 'serverDevices.d.host' },
      { type: 'status', id: 'dev.version', label: t('客户端版本'), bind: 'serverDevices.d.version', sub: { ref: 'serverDevices.d.versionNote' }, qa: 'skip', acts: [
        { id: 'update', label: t('远程更新'), act: 'serverDevices.update', busy: t('正在发送…'), confirm: 'ask', when: [{ is: 'serverDevices.d.canUpdate' }] },
      ] },
      { type: 'status', id: 'dev.tier', label: t('允许 agent 操作'), bind: 'serverDevices.d.tier' },
      { type: 'status', id: 'dev.created', label: t('登记时间'), bind: 'serverDevices.d.created' },
      { type: 'status', id: 'dev.seen', label: t('最后请求'), bind: 'serverDevices.d.seen' },
      { type: 'status', id: 'dev.op', label: t('最近操作'), bind: 'serverDevices.d.op' },
    ] },
    { id: 'look', title: t('查看'), when: [{ is: 'serverDevices.d.online' }], rows: [
      { type: 'action', id: 'dev.sysinfo', label: t('系统信息'), act: 'serverDevices.sysinfo', verb: tc('server', '读取'), busy: t('正在读取…'), qa: 'skip' },
      { type: 'panel', id: 'dev.sys', panel: 'DeviceProbe', props: { show: 'sys' }, when: [{ is: 'serverDevices.d.hasSys' }] },
      { type: 'action', id: 'dev.screen', label: t('屏幕'), act: 'serverDevices.screenshot', verb: t('查看'), busy: t('正在截屏…'), qa: 'skip', when: [{ is: 'serverDevices.d.canSee' }] },
      { type: 'panel', id: 'dev.shot', panel: 'DeviceProbe', props: { show: 'shot' }, when: [{ is: 'serverDevices.d.hasShot' }] },
      { type: 'action', id: 'dev.kick', label: t('设备通道'), act: 'serverDevices.kick', verb: t('断开'), busy: t('正在断开…'), qa: 'skip' },
    ] },
    { id: 'log', title: t('最近记录'), rows: [{ type: 'panel', id: 'dev.log', panel: 'DeviceLog', uses: ['serverDevices.log'] }] },
    { id: 'more', title: t('高级'), fold: true, rows: [{ type: 'status', id: 'dev.caps', label: t('能力'), bind: 'serverDevices.d.capCount', sub: { ref: 'serverDevices.d.caps' } }] },
    { id: 'remove', rows: [
      { type: 'action', id: 'dev.revoke', label: t('吊销设备'), act: 'serverDevices.revoke', busy: t('正在吊销…'), danger: true, confirm: 'ask', when: live, qa: 'skip' },
      { type: 'action', id: 'dev.delete', label: t('删除记录'), act: 'serverDevices.delete', busy: t('正在删除…'), danger: true, confirm: 'ask', when: [{ is: 'serverDevices.d.revoked' }], qa: 'skip' },
    ] },
  ],
};

const KINDS = [{ id: 'ops', title: t('操作') }, { id: 'conn', title: t('在线状态') }, { id: 'security', title: t('安全') }, { id: 'update', title: t('更新') }, { id: 'all', title: t('全部') }];
/** @type {import('./types').Page} */
const deviceLog = {
  id: 'server/device-log', group: 'server', parent: 'server/devices', title: t('设备记录'), owner: 'server', width: 'wide', when: own,
  tabs: KINDS,
  sections: KINDS.map(({ id }) => ({ id, tab: id, rows: [{ type: 'panel', id: `devicelog.${id}`, panel: 'DeviceLog', uses: ['serverDevices.log'], props: { kind: id } }] })),
};

/** @type {import('./types').Page} */
const files = {
  id: 'server/files', group: 'server', parent: 'server/overview', title: t('文件与分享'), icon: 'folder', owner: 'server', when: own,
  sections: [
    { id: 'folder', title: t('文件夹'), rows: [
      { type: 'link', id: 'files.folder', label: t('默认文件夹'), sub: { ref: 'files.folderText' }, go: { sheet: 'FolderChange', title: t('默认文件夹') }, when: [{ not: [{ is: 'files.locked' }] }] },
      { type: 'status', id: 'files.folderLocked', label: t('默认文件夹'), bind: 'files.folder', when: [{ is: 'files.locked' }] },
      { type: 'status', id: 'files.members', label: t('成员个人空间'), bind: 'files.members', sub: { ref: 'files.membersText' }, acts: [{ id: 'copy', label: t('复制'), act: 'files.copyMembers', done: t('已复制') }] },
      { type: 'action', id: 'files.workspace', label: t('工作空间'), act: 'files.workspace', verb: t('打开'), qa: 'skip' },
      { type: 'action', id: 'files.explorer', label: t('文件资源管理器'), act: 'files.open', verb: t('打开'), owner: 'device', when: [{ serverHere: true }, { is: 'files.canOpen' }], qa: 'skip' },
    ] },
    { id: 'shares', title: tc('page', '分享链接'), rows: [{ type: 'panel', id: 'files.shares', panel: 'ShareLinks', uses: ['shares.all'], props: { all: true } }] },
  ],
};

/** 只要管理员：关着远程管理又从远程连着时也能改 @type {import('./types').Page} */
const feedback = {
  id: 'server/feedback', group: 'server', parent: 'server/overview', title: t('反馈'), icon: 'feedback', owner: 'server', when: [admin, { unless: 'feedback' }, { plugin: 'feedback' }],
  sections: [
    { id: 'where', title: t('保存位置'), rows: [
      { type: 'status', id: 'fbup.mode', label: t('反馈去向'), bind: 'feedbackUp.mode', sub: { ref: 'feedbackUp.modeNote' } },
      { type: 'status', id: 'fbup.dir', label: t('保存目录'), bind: 'feedbackUp.dir', sub: { ref: 'feedbackUp.dirText' }, acts: [{ id: 'copy', label: t('复制'), act: 'feedbackUp.copyDir', done: t('已复制') }] },
    ] },
    { id: 'push', title: t('转发'), note: (cx) => (cx.read('feedbackUp.public') ? t('此去向为公开渠道，提交的内容任何人均可查看。请提醒成员勿填写隐私信息、账号或密钥。') : ''), when: [{ is: 'feedbackUp.canPush' }], rows: [
      { type: 'toggle', id: 'fbup.push', label: (cx) => t('同时向{to}发送用户反馈', { to: String(cx.read('feedbackUp.toIn') || '') }), bind: 'feedbackUp.push', sub: { ref: 'feedbackUp.pushNote' } },
      { type: 'status', id: 'fbup.waiting', label: t('未发送的反馈'), bind: 'feedbackUp.waiting', sub: { ref: 'feedbackUp.waitingNote' }, when: [{ is: 'feedbackUp.waiting' }] },
    ] },
    { id: 'inbox', title: t('汇总'), note: (cx) => String(cx.read('feedbackUp.syncNote') || ''), when: [{ is: 'feedbackUp.inbox' }], rows: [
      { type: 'status', id: 'fbup.sync', label: t('上次同步'), bind: 'feedbackUp.sync', sub: { ref: 'feedbackUp.syncLast' } },
      { type: 'status', id: 'fbup.pulled', label: t('已收到的外部反馈'), bind: 'feedbackUp.pulled' },
    ] },
  ],
};

/** 能进服务器管理，成员又没有由平台接管 @type {import('./types').When} */
const people = [inside, { unless: 'members' }];
/** 名单、邀请码、开放给其他用户。没开多用户时只剩服务账号 @type {import('./types').Page} */
const members = {
  id: 'server/members', group: 'server', parent: 'server/overview', title: t('成员'), icon: 'users', owner: 'server', value: 'members.summary', status: ['members.count', 'members.reg'], when: people,
  dock: [{ type: 'link', id: 'members.new', icon: 'plus', label: (cx) => (cx.multiUser ? t('新建账号') : t('新建服务账号')), go: { sheet: 'MemberNew', title: (cx) => (cx.multiUser ? t('新建账号') : t('新建服务账号')) } }],
  sections: [
    { id: 'todo', title: tc('server', '待处理'), rows: [
      { type: 'action', id: 'members.trustAll', label: (cx) => t('{n} 个账号的完全信任待确认', { n: Number(cx.read('members.trustN')) || 0 }), sub: { ref: 'members.trustNames' }, act: 'members.trustAll', verb: t('全部确认'), busy: t('处理中…'), confirm: 'ask', when: [{ is: 'members.trustN' }] },
      { type: 'action', id: 'members.revokeOld', label: (cx) => t('{n} 个旧版完全信任邀请码尚未使用', { n: Number(cx.read('members.oldN')) || 0 }), sub: t('永不过期，使用者注册后等同管理员'), act: 'members.revokeOld', verb: t('全部作废'), busy: t('处理中…'), confirm: 'ask', when: [{ is: 'members.oldN' }] },
    ] },
    { id: 'list', rows: [{ type: 'panel', id: 'members.list', panel: 'Members', uses: ['members.list'] }] },
    { id: 'codes', when: [{ multiUser: true }], rows: [{ type: 'panel', id: 'members.codes', panel: 'Invites', uses: ['members.invites'], find: [{ row: 'members.invite', label: t('生成邀请码') }] }] },
    { id: 'reg', title: tc('admin', '注册'), rows: [{ type: 'link', id: 'members.policy', label: t('注册与默认额度'), go: { page: 'server/policy' }, value: 'policy.set' }] },
    { id: 'share', title: t('开放给其他用户'), rows: [
      { type: 'toggle', id: 'members.multi', label: t('轻量共享'), bind: 'members.multi', confirm: 'ask', restart: true },
      { type: 'status', id: 'members.isolation', label: t('隔离等级'), bind: 'members.isolation', sub: { ref: 'members.isolationSub' } },
      { type: 'toggle', id: 'members.box', label: t('成员沙箱'), bind: 'members.box', confirm: 'ask', restart: true, when: [{ multiUser: true }] },
      { type: 'toggle', id: 'members.boxCodex', label: t('向成员开放 Codex'), bind: 'members.boxCodex', confirm: 'ask', restart: true, indent: true, when: [{ multiUser: true }] },
      { type: 'toggle', id: 'members.boxAgy', label: t('向成员开放 Antigravity'), bind: 'members.boxAgy', sub: t('尚未在正式服务器上完成验证'), confirm: 'ask', restart: true, indent: true, when: [{ multiUser: true }] },
      { type: 'status', id: 'members.boxState', label: t('沙箱状态'), bind: 'members.boxState', sub: { ref: 'members.boxWhy' }, indent: true, when: [{ multiUser: true }], acts: [{ id: 'check', label: t('重新检查'), act: 'members.boxCheck', busy: t('正在检查…'), done: t('已检查') }] },
    ] },
  ],
};

/** @type {import('./types').Page} */
const member = {
  id: 'server/member', group: 'server', parent: 'server/members', title: t('成员'), owner: 'server', when: people, status: ['members.u.tierText', 'members.u.stateText', 'members.u.born'],
  arg: { title: 'members.title', exists: 'members.exists' },
  sections: [
    { id: 'base', rows: [
      { type: 'panel', id: 'member.use', panel: 'MemberUse', uses: ['members.list'] },
      { type: 'action', id: 'member.trust', label: t('完全信任待确认'), act: 'members.trust', verb: t('保留完全信任'), busy: t('处理中…'), confirm: 'ask', when: [{ is: 'members.u.pending' }] },
      { type: 'toggle', id: 'member.enabled', label: t('启用账号'), bind: 'members.u.enabled', confirm: 'ask' },
      { type: 'choice', id: 'member.tier', label: t('权限'), bind: 'members.u.tier', confirm: 'ask', options: [{ value: 'user', label: t('普通') }, { value: 'pro', label: t('完全信任') }] },
      { type: 'toggle', id: 'member.service', label: t('服务账号'), bind: 'members.u.service', confirm: 'ask' },
      { type: 'text', id: 'member.name', label: t('用户名'), bind: 'members.u.name', max: 32, confirm: 'ask' },
      { type: 'status', id: 'member.id', label: t('账号 ID'), bind: 'members.u.id' },
      { type: 'link', id: 'member.password', label: t('重置密码'), go: { sheet: 'MemberPassword', title: t('重置密码') } },
    ] },
    { id: 'quota', title: tc('admin', '额度'), rows: [
      { type: 'panel', id: 'member.quota', panel: 'MemberQuota', uses: ['members.list'] },
      { type: 'status', id: 'member.today', label: t('今日用量'), bind: 'members.u.today' },
      { type: 'status', id: 'member.week', label: t('近 7 日用量'), bind: 'members.u.week' },
      { type: 'status', id: 'member.total', label: t('累计用量'), bind: 'members.u.total' },
    ] },
    { id: 'tokens', title: t('token 用量'), when: [{ multiUser: true }], rows: [
      { type: 'status', id: 'member.byServer', label: t('服务器账号'), bind: 'memberUsage.server', sub: { ref: 'memberUsage.serverSub' } },
      { type: 'status', id: 'member.byOwn', label: t('自己的账号'), bind: 'memberUsage.own', sub: { ref: 'memberUsage.ownSub' } },
      { type: 'status', id: 'member.byNone', label: t('来源未记录'), bind: 'memberUsage.unknown', sub: { ref: 'memberUsage.unknownSub' } },
    ] },
    { id: 'pages', title: t('可用分页'), rows: [{ type: 'panel', id: 'member.pages', panel: 'MemberPages', uses: ['members.list'] }] },
    { id: 'seen', rows: [{ type: 'status', id: 'member.consent', label: t('管理员可见性'), bind: 'members.u.consent', sub: t('由成员本人设置，访问均有记录') }] },
    { id: 'end', rows: [{ type: 'panel', id: 'member.end', panel: 'MemberEnd' }] },
  ],
};

const N0 = { min: 0, step: 1 }, USD = { min: 0, step: .01, unit: t('美元') };
/** @type {{ key: string, label: string, min: number, step: number, unit: string }[]} */
const LIMITS = [
  { key: 'dayTurns', label: t('单日轮次上限'), ...N0, unit: tc('admin', '轮') },
  { key: 'weekTurns', label: t('近 7 日轮次上限'), ...N0, unit: tc('admin', '轮') },
  { key: 'dayCostUsd', label: t('单日费用上限'), ...USD },
  { key: 'weekCostUsd', label: t('近 7 日费用上限'), ...USD },
  { key: 'dayMedia', label: t('单日图片、语音与音乐生成上限'), ...N0, unit: t('次') },
  { key: 'dayVideo', label: t('单日视频生成上限'), ...N0, unit: t('条') },
];
/** 一位成员的个人额度：整表保存，草稿离开再回来还在 @type {import('./types').Page} */
const quota = {
  id: 'server/quota', group: 'server', parent: 'server/members', title: t('个人额度'), owner: 'server', when: people, arg: { title: 'members.quotaTitle', exists: 'members.exists' }, save: 'form',
  sections: [
    { id: 'own', note: t('留空沿用默认额度，填写 0 表示不限。'), rows: LIMITS.map(({ key, ...x }) => /** @type {import('./types').Row} */ ({ type: 'number', id: `quota.${key}`, bind: `members.q.${key}`, ...x, empty: (cx, at) => String(cx.read(/** @type {any} */ (`members.d.${key}`), at) || '') })) },
    { id: 'reset', save: 'now', when: [{ is: 'members.u.custom' }], rows: [{ type: 'action', id: 'quota.reset', label: t('恢复默认额度'), act: 'members.resetQuota', verb: tc('defaults', '恢复'), busy: t('处理中…'), confirm: 'ask' }] },
  ],
};

/** @type {import('./types').When} */
const shared = [{ multiUser: true }];
/** 读写不经过服务器管理那道门。没开多用户时服务账号不吃默认额度，只剩对它们也生效的两行 @type {import('./types').Page} */
const policy = {
  id: 'server/policy', group: 'server', parent: 'server/members', title: t('注册与默认额度'), icon: 'policy', owner: 'server', when: [admin, { probe: 'policy' }, { unless: 'members' }],
  sections: [
    { id: 'register', when: shared, rows: [{ type: 'toggle', id: 'policy.register', label: t('邀请码注册'), bind: 'policy.register', qa: 'write' }] },
    { id: 'limits', save: 'form', title: (cx) => (cx.multiUser ? t('注册用户默认额度') : ''), note: (cx) => (cx.multiUser ? String(cx.read('policy.costNote') || '') : ''),
      acts: [{ id: 'recommend', label: t('应用推荐值'), act: 'policy.recommend', busy: t('处理中…'), confirm: 'ask', when: shared }],
      rows: [
        ...LIMITS.map(({ key, ...x }) => /** @type {import('./types').Row} */ ({ type: 'number', id: `policy.${key}`, bind: `policy.${key}`, ...x, empty: t('不限'), when: shared })),
        { type: 'number', id: 'policy.maxUserTurns', label: t('注册用户总并发上限'), bind: 'policy.maxUserTurns', ...N0, unit: tc('admin', '轮'), empty: t('不限') },
        { type: 'number', id: 'policy.maxParallelPerUser', label: t('单人并发轮次上限'), bind: 'policy.maxParallelPerUser', ...N0, unit: tc('admin', '轮'), empty: t('不限'), when: shared },
        { type: 'number', id: 'policy.maxRoutinesPerUser', label: t('单人定时任务上限'), bind: 'policy.maxRoutinesPerUser', ...N0, unit: t('条'), empty: t('不限'), when: shared },
        { type: 'choice', id: 'policy.timezone', label: t('每日重置时区'), bind: 'policy.timezone', search: true },
      ] },
    { id: 'lend', title: t('向成员提供'), when: shared, rows: [
      { type: 'toggle', id: 'policy.hostSubscription', label: t('允许成员使用服务器的 Claude 订阅'), sub: t('根据 Anthropic 服务条款，个人订阅仅限本人使用，不得提供给他人'), bind: 'policy.hostSubscription', confirm: 'ask', qa: 'write' },
      { type: 'toggle', id: 'policy.hostChatgpt', label: t('允许成员使用服务器的 ChatGPT 订阅'), sub: t('用于 Codex；根据 OpenAI 服务条款，ChatGPT 登录不得用于商业或托管服务'), bind: 'policy.hostChatgpt', confirm: 'ask', qa: 'write' },
      { type: 'toggle', id: 'policy.hostAgy', label: t('允许成员使用服务器的 Antigravity 账号'), sub: t('根据 Google 服务条款，个人额度仅限本人使用，不得分给多个用户'), bind: 'policy.hostAgy', confirm: 'ask', qa: 'write' },
    ] },
    { id: 'own', title: t('成员自备'), when: shared, note: (cx) => String(cx.read('policy.loginNote') || ''), rows: [
      { type: 'toggle', id: 'policy.ownKeys', label: t('允许成员使用自己的 API Key'), bind: 'policy.ownKeys', confirm: 'ask', qa: 'write' },
      { type: 'toggle', id: 'policy.ownAccounts', label: t('允许成员登录自己的 Claude 账号'), sub: t('根据 Anthropic 服务条款，第三方不得收集或保存用户的登录凭据'), bind: 'policy.ownAccounts', confirm: 'ask', qa: 'write' },
      { type: 'toggle', id: 'policy.ownChatgpt', label: t('允许成员登录自己的 ChatGPT 账号'), sub: t('用于 Codex；根据 OpenAI 服务条款，ChatGPT 登录不得用于商业或托管服务'), bind: 'policy.ownChatgpt', confirm: 'ask', qa: 'write' },
      { type: 'toggle', id: 'policy.ownGoogle', label: t('允许成员登录自己的 Google 账号'), sub: t('用于 Antigravity'), bind: 'policy.ownGoogle', confirm: 'ask', qa: 'write' },
    ] },
    { id: 'heavy', title: t('成员可用的高消耗功能'), when: shared, rows: [
      { type: 'toggle', id: 'policy.fast', label: t('快速模式'), sub: t('用量按更高价格计算'), bind: 'policy.fast', qa: 'write' },
      { type: 'toggle', id: 'policy.ultracode', label: 'Ultracode', sub: t('每轮派发多个子 agent，用量成倍增加'), bind: 'policy.ultracode', qa: 'write' },
      { type: 'toggle', id: 'policy.ctx1m', label: t('1M 上下文'), sub: t('超过 20 万 token 后，用量按长上下文价格计算'), bind: 'policy.ctx1m', qa: 'write' },
      { type: 'toggle', id: 'policy.media', label: t('生成图片、语音、音乐'), sub: t('计入服务器的 Google Cloud 账单'), bind: 'policy.media', qa: 'write' },
      { type: 'toggle', id: 'policy.video', label: t('生成视频'), sub: t('计入服务器的 Google Cloud 账单，单次费用最高'), bind: 'policy.video', qa: 'write' },
    ] },
  ],
};

/** 看谁的：后三个标签共用一个值，各画一行 @param {string} tab @returns {import('./types').Section} */
const whose = (tab) => ({ id: `${tab}-who`, tab, rows: [{ type: 'choice', id: `${tab}.who`, label: tc('activity', '成员'), bind: 'activity.who', qa: 'skip' }] });
/** @type {import('./types').Page} */
const activity = {
  id: 'server/activity', group: 'server', parent: 'server/overview', title: t('活动'), icon: 'chats', owner: 'server', width: 'wide', when: own,
  tabs: [{ id: 'active', title: t('进行中') }, { id: 'sessions', title: tc('admin', '会话') }, { id: 'routines', title: t('定时任务') }, { id: 'media', title: t('媒体') }],
  sections: [
    { id: 'live', tab: 'active', rows: [{ type: 'list', id: 'activity.live', label: t('进行中的对话'), items: 'activity.live', empty: t('暂无进行中的对话') }] },
    { id: 'agy', tab: 'active', title: 'Antigravity', rows: [
      { type: 'status', id: 'activity.agy', label: t('常驻进程'), bind: 'activity.agy', sub: { ref: 'activity.agyNote' }, qa: 'skip', acts: [{ id: 'kill', label: t('强制终止'), act: 'activity.killAgy', busy: t('正在终止…'), danger: true, confirm: 'ask', when: [{ is: 'activity.agy', eq: 'on' }] }] },
    ] },
    whose('sessions'),
    { id: 'sessions', tab: 'sessions', rows: [{ type: 'panel', id: 'activity.sessions', panel: 'SessionList', uses: ['activity.sessions'] }] },
    { id: 'running', tab: 'routines', title: t('运行中'), when: [{ is: 'activity.running' }], rows: [{ type: 'list', id: 'activity.running', label: t('运行中的定时任务'), items: 'activity.running' }] },
    whose('routines'),
    { id: 'routines', tab: 'routines', rows: [{ type: 'panel', id: 'activity.routines', panel: 'RoutineList', uses: ['activity.routines'] }] },
    { id: 'media-who', tab: 'media', rows: [...whose('media').rows,
      { type: 'choice', id: 'media.kind', label: t('类型'), bind: 'activity.kind', as: 'segment', options: [{ value: 'image', label: t('图片') }, { value: 'video', label: t('视频') }, { value: 'audio', label: t('语音') }, { value: 'music', label: t('音乐') }], qa: 'skip' },
    ] },
    { id: 'media', tab: 'media', rows: [{ type: 'panel', id: 'activity.media', panel: 'MediaGrid', uses: ['activity.media'] }] },
  ],
};
/** 参数是「谁|哪段会话」，后半空着是新会话 @type {import('./types').Page} */
const session = {
  id: 'server/session', group: 'server', parent: 'server/activity', title: tc('admin', '会话'), owner: 'server', width: 'wide', status: ['activity.chatWho', 'activity.chatId'], when: own, arg: { title: 'activity.chatTitle', exists: 'activity.chatExists' },
  sections: [{ id: 'thread', rows: [{ type: 'panel', id: 'session.thread', panel: 'Thread', uses: ['activity.who'] }] }],
};

/** @type {import('./types').Page[]} */
const pages = [
  overview,
  data,
  members,
  member,
  quota,
  policy,
  activity,
  session,
  devices,
  device,
  deviceLog,
  network,
  line,
  health,
  logs,
  dist,
  files,
  feedback,
];
export default pages;
