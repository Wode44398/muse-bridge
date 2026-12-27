// @ts-check
// 旧名字 → 新位置。openSettings()、settingsNav.sec、openServerAdmin()、openCollabSettings()、openExtType()、openPluginDetail()
// 这些老入口的调用方不用改，由这里换算。to 都看不见时去 miss（'' 是根页），miss 也看不见再沿它的上级往上找。
// 旧手机外壳内部的子页名（cl-pool、acct:<id>、cx:… 一类）从外面直达不到，不收。

/** @typedef {import('./types').Alias} Alias */

/** @param {string | string[]} to @param {Alias['miss']} [miss] @returns {Alias} */
const at = (to, miss = '') => ({ to, miss });
const enc = encodeURIComponent;

/** openSettings(分区名) 里写死的名字 @type {Record<string, Alias>} */
export const NAMES = {
  root: at(''),
  overview: at(''),
  account: at(['me/account', 'me/login']),
  'page-grants': at('me/grants', 'me/account'),
  grants: at('me/grants', 'me/account'),
  devices: at('me/devices'),

  claude: at('agents/claude'),
  agents: at('agents/claude'),
  'ag-claude': at('agents/claude'),
  dispatch: at('agents/claude/dispatch', 'agents/claude'),
  'cl-dispatch': at('agents/claude/dispatch', 'agents/claude'),
  'ag-claude#dispatch': at('agents/claude/dispatch', 'agents/claude'),
  'ag-codex': at('agents/codex'),
  agy: at('agents/agy'),
  'ag-agy': at('agents/agy'),
  'ag-dimensio': at('agents/dimensio'),
  'dm-dispatch': at('agents/dimensio/dispatch', 'agents/dimensio'),
  'dimensio-dispatch': at('agents/dimensio/dispatch', 'agents/dimensio'),
  'ag-dimensio#dispatch': at('agents/dimensio/dispatch', 'agents/dimensio'),
  studio: at('agents/studio'),
  'ag-studio': at('agents/studio'),
  media: at('agents/studio'),
  gemini: at('agents/studio'),
  'ag-gemini': at('agents/studio'),
  vertex: at('agents/studio'),

  collab: at('shared/collab'),
  'collab:hints': at('shared/collab'),
  'model-hub': at('shared/models'),
  modelhub: at('shared/models'),
  models: at('shared/models'),
  providers: at('shared/models'),
  cproviders: at('shared/models'),
  agentapi: at('shared/access'),
  'agent-api': at('shared/access'),

  appearance: at('device/look'),
  wallpaper: at('device/look@wallpaper'),
  flux: at('device/flux', 'device/look'),
  home: at('device/home', 'device/look'),
  'home-layout': at('device/home', 'device/look'),
  general: at('device/general'),
  language: at('device/general@general.lang'),
  notify: at('device/notify'),
  notifications: at('device/notify'),
  shortcuts: at('device/keys', 'device/general'),
  connection: at('device/server'),
  connect: at('device/server'),
  'connect#changelog': at('tail/changelog', 'tail/about'),
  localpc: at('device/control', 'me/devices'),
  phone: at('device/control'),

  about: at('tail/about'),
  feedback: at('tail/feedback'),
  help: at('tail/feedback'),

  'srv-members': at('server/members'),
  members: at('server/members'),
  policy: at('server/policy'),
  // 成员点到「工作空间」一类的老入口时，落在自己的账户页
  ...Object.fromEntries(['srv-folder', 'folder', 'vault', 'workspace']
    .map((k) => [k, at('server/files', (cx) => (cx.who?.includes('admin') ? '' : 'me/account'))])),
};

/** 带参数的旧名字。工作空间键里可能有冒号和 #，只认第一个 @type {{ re: RegExp, make: (m: RegExpExecArray) => Alias }[]} */
export const PATTERNS = [
  // 安卓 App 里插件面板要交给原生页面打开，由 openPlugin() 判断，这里只给位置
  { re: /^plg-(.+)$/s, make: (m) => at(`plugins/panel:${enc(m[1])}`) },
  { re: /^collab[:#]sp:(.+)$/s, make: (m) => at(`shared/collab-space:${enc(m[1])}`, 'shared/collab') },
  { re: /^collab[:#]hint:(.+)$/s, make: (m) => at(`shared/collab-hint:${enc(m[1])}`, 'shared/collab') },
  // 键是 * 的是全局上限
  { re: /^collab:lim:([A-Za-z]+):\*$/, make: (m) => at(`shared/collab@collab.${m[1]}`) },
  { re: /^collab:lim:([A-Za-z]+):(.+)$/s, make: (m) => at(`shared/collab-space:${enc(m[2])}@space.${m[1]}`, 'shared/collab') },
];

/** 'extensions' 去哪要看 extensionsNav 里写了什么 @param {import('./types').ExtNav} [nav] @returns {Alias} */
export function extensions({ id, type, section } = {}) {
  if (id) return at(`plugins/detail:${enc(id)}`, 'plugins/manage');
  if (type === 'module') return at(section === 'pages' ? 'plugins/manage@pages' : 'plugins/manage', 'shared/skills');
  return at(type && ['skill', 'connector', 'plugin'].includes(type) ? `shared/skills#${type}` : 'shared/skills');
}

/** openServerAdmin(页, 节)：键是「页」或「页/节」 @type {Record<string, Alias>} */
export const ADMIN = {
  overview: at('server/overview'),
  active: at('server/activity#active', 'server/overview'),
  sessions: at('server/activity#sessions', 'server/overview'),
  routines: at('server/activity#routines', 'server/overview'),
  media: at('server/activity#media', 'server/overview'),
  users: at('server/members', 'server/overview'),
  policy: at('server/policy', 'server/overview'),
  accounts: at('agents/claude/accounts', 'agents/claude'),
  devices: at('server/devices', 'server/overview'),
  control: at('server/health', 'server/overview'),
  'control/public': at('server/network', 'server/overview'),
  'control/lines': at('server/network@lines', 'server/overview'),
};
