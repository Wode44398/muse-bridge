// @ts-check
// 我：账户与登录、页面权限、我的设备、分享链接
import { t, tc } from '../../lib/i18n.js';
import { inside, signedIn } from './make.js';

/** @type {import('./types').When} */
const member = [{ who: 'member' }];

/** @type {import('./types').Page} */
const account = {
  id: 'me/account', group: 'me', title: t('账户'), icon: 'users', hero: 'profile', owner: 'account', width: 'wide', when: [signedIn],
  tabs: [{ id: 'usage', title: t('用量') }, { id: 'account', title: t('账户') }], sections: [
    { id: 'usage', tab: 'usage', rows: [{ type: 'panel', id: 'account.usage', panel: 'Usage', uses: ['account.quota'] }] },
    { id: 'profile', tab: 'account', title: t('个人信息'), rows: [
      { type: 'status', id: 'account.avatar', label: t('头像'), bind: 'account.avatar', qa: 'skip', acts: [
        { id: 'pick', label: (cx) => (cx.read('account.avatar') ? t('更换') : t('上传')), act: 'account.pickAvatar' },
        { id: 'drop', label: t('移除'), act: 'account.dropAvatar', confirm: 'ask', danger: true, when: [{ is: 'account.avatar' }] },
      ] },
      // 清空就退回用户名
      { type: 'text', id: 'account.name', label: t('显示名'), bind: 'account.name', max: 32, placeholder: (cx) => String(cx.read('account.login') || ''), qa: 'write' },
      { type: 'status', id: 'account.login', label: t('用户名'), bind: 'account.login', when: member },
      { type: 'link', id: 'account.password', label: t('修改密码'), go: { sheet: 'Password', title: t('修改密码') }, when: member },
    ] },
    { id: 'accounts', tab: 'account', title: t('此设备上的账号'), owner: 'device', rows: [
      { type: 'list', id: 'account.saved', label: t('此设备上的账号'), items: 'login.accounts', when: [{ is: 'login.accounts' }] },
      { type: 'action', id: 'account.add', icon: 'plus', label: t('添加账号'), act: 'account.add', qa: 'skip' },
    ] },
    // 用访问令牌、扫码登录成管理员的那些设备。只有吊销得了的人才看得到
    { id: 'sessions', tab: 'account', title: t('已登录的设备'), when: [inside], rows: [
      { type: 'list', id: 'account.sessions', label: t('已登录的设备'), items: 'account.sessions', empty: t('暂无通过访问令牌或扫码登录的设备') },
      { type: 'action', id: 'account.revokeOthers', label: t('吊销其他设备'), act: 'account.revokeOthers', danger: true, confirm: 'ask', when: [{ is: 'account.others' }], qa: 'skip' },
    ] },
    { id: 'visibility', tab: 'account', title: t('管理员可见性'), when: member, note: t('默认情况下，管理员仅能查看你的会话标题、时间与用量。允许后的每次查看和操作都会记录在下方。管理员仍可在技术上读取服务器中的文件。'), rows: [
      { type: 'toggle', id: 'account.view', label: t('允许查看对话内容'), bind: 'account.view', sub: t('对话正文、生成的媒体、定时任务的提示词和结果'), qa: 'write' },
      { type: 'toggle', id: 'account.assist', label: t('允许代发消息与回答'), bind: 'account.assist', sub: t('代为发送消息、回答提问和处理审批。继续你本人的会话，还需允许查看对话内容'), qa: 'write' },
      { type: 'toggle', id: 'account.device', label: t('允许查看你的电脑'), bind: 'account.device', sub: t('截屏、读取系统信息或执行操作'), qa: 'write' },
    ] },
    { id: 'log', tab: 'account', title: t('管理员访问记录'), when: [...member, { is: 'account.log' }], rows: [
      { type: 'list', id: 'account.log', label: t('管理员访问记录'), items: 'account.log' },
      { type: 'action', id: 'account.allLog', label: t('显示全部记录'), act: 'account.allLog', verb: t('显示'), when: [{ is: 'account.moreLog' }] },
    ] },
    { id: 'given', tab: 'account', title: t('授权与分享'), rows: [
      { type: 'link', id: 'account.grants', label: t('页面权限'), go: { page: 'me/grants' }, value: 'grants.count' },
      { type: 'link', id: 'account.shares', label: tc('page', '分享链接'), go: { page: 'me/shares' }, value: 'shares.count' },
    ] },
    { id: 'end', tab: 'account', rows: [{ type: 'action', id: 'account.signOut', label: t('退出登录'), act: 'account.signOut', danger: true, confirm: 'ask', qa: 'skip' }] },
  ],
};

/** @type {import('./types').When} */
const plain = [{ is: 'login.mode', eq: 'login' }];
const MODE = { register: t('注册新账号'), token: t('使用访问令牌登录'), qr: t('扫码登录') };

/** 断线时也要能进，正文随外壳一起下载（panels/index.js 的 PINNED） @type {import('./types').Page} */
const login = {
  id: 'me/login', group: 'me', title: t('登录'), icon: 'users', owner: 'account', when: [{ who: 'guest' }], sections: [
    { id: 'saved', title: t('此设备上的账号'), when: [...plain, { is: 'login.accounts' }], rows: [{ type: 'list', id: 'login.accounts', label: t('此设备上的账号'), items: 'login.accounts' }] },
    { id: 'recents', title: t('最近登录'), when: [...plain, { is: 'login.recents' }], rows: [{ type: 'list', id: 'login.recents', label: t('最近登录'), items: 'login.recents' }] },
    { id: 'form', title: (cx) => MODE[/** @type {keyof typeof MODE} */ (cx.read('login.mode'))] || t('用户名与密码'), rows: [{ type: 'panel', id: 'login.form', panel: 'SignIn' }] },
    { id: 'ways', title: t('其他登录方式'), when: plain, rows: [
      { type: 'list', id: 'login.providers', label: t('其他登录方式'), items: 'login.providers', when: [{ is: 'login.providers' }] },
      { type: 'link', id: 'login.qr', label: t('扫码登录'), go: { act: 'login.qr' }, when: [{ is: 'login.canQr' }] },
      { type: 'link', id: 'login.token', label: t('使用访问令牌登录'), go: { act: 'login.token' } },
      { type: 'link', id: 'login.register', label: t('注册新账号'), go: { act: 'login.register' }, when: [{ is: 'login.canRegister' }] },
    ] },
    { id: 'back', when: [{ not: plain }], rows: [{ type: 'action', id: 'login.back', label: t('返回登录'), act: 'login.reset', verb: t('返回') }] },
  ],
};

/** 设备列表、端口转发要 devices 插件开着；「添加设备」不用 @type {import('./types').When} */
const roster = [{ plugin: 'devices' }];

/** @type {import('./types').Page} */
const devices = {
  id: 'me/devices', group: 'me', title: t('我的设备'), icon: 'localpc', owner: 'account', value: 'devices.online', status: ['devices.online'], when: [signedIn],
  dock: [{ type: 'link', id: 'devices.add', label: t('添加设备'), icon: 'qr', go: { sheet: 'AddDevice', title: t('添加设备'), width: 320 } }],
  sections: [
    { id: 'list', when: roster, rows: [{ type: 'panel', id: 'devices.list', panel: 'Devices', uses: ['devices.list'] }] },
    { id: 'forwards', title: t('端口转发'), when: roster, note: (cx) => (cx.read('devices.forwards') ? t('任何持有转发地址的人均可访问对应端口，不再使用时请及时删除。') : ''), rows: [
      { type: 'panel', id: 'devices.forwards', panel: 'Forwards', uses: ['devices.forwards'], find: [{ row: 'devices.newForward', label: t('新建转发'), when: [{ is: 'devices.canForward' }] }] },
    ] },
  ],
};

/** @type {import('./types').Page} */
const device = {
  id: 'me/device', group: 'me', parent: 'me/devices', title: t('设备'), owner: 'account', when: [signedIn, ...roster], arg: { title: 'devices.name', exists: 'devices.exists' }, sections: [
    { id: 'main', rows: [
      { type: 'text', id: 'devices.name', label: t('名称'), bind: 'devices.name', max: 60 },
      { type: 'status', id: 'devices.tier', label: t('允许 agent 操作'), bind: 'devices.tier' },
    ] },
    { id: 'info', title: t('设备信息'), rows: [
      { type: 'status', id: 'devices.state', label: t('状态'), bind: 'devices.state' },
      { type: 'status', id: 'devices.system', label: t('系统'), bind: 'devices.system' },
      { type: 'status', id: 'devices.host', label: t('主机名'), bind: 'devices.host' },
      { type: 'status', id: 'devices.kind', label: t('类型'), bind: 'devices.kind' },
      { type: 'status', id: 'devices.version', label: t('客户端版本'), bind: 'devices.version' },
      { type: 'status', id: 'devices.same', label: t('与服务器为同一设备'), bind: 'devices.same' },
      { type: 'status', id: 'devices.id', label: t('设备 ID'), bind: 'devices.id', copy: true },
    ] },
    { id: 'end', rows: [{ type: 'panel', id: 'devices.end', panel: 'DeviceEnd', uses: ['devices.isOn', 'devices.revoked'] }] },
  ],
};

/** @type {import('./types').Page[]} */
const pages = [
  account,
  login,
  { id: 'me/grants', group: 'me', parent: 'me/account', title: t('页面权限'), owner: 'account', when: [signedIn, { is: 'grants.any' }], sections: [], more: 'grants.plugins' },
  devices,
  device,
  { id: 'me/forward-new', group: 'me', parent: 'me/devices', title: t('新建转发'), owner: 'account', when: [signedIn, ...roster], sections: [
    { id: 'new', rows: [{ type: 'panel', id: 'devices.forward', panel: 'ForwardNew', uses: ['devices.list'] }] },
  ] },
  { id: 'me/shares', group: 'me', parent: 'me/account', title: tc('page', '分享链接'), owner: 'account',
    when: [signedIn, { is: 'shares.mine' }],
    sections: [{ id: 'links', rows: [{ type: 'panel', id: 'shares.links', panel: 'ShareLinks', uses: ['shares.mine'] }] }] },
];
export default pages;
