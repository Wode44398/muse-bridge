// 桌面设置里哪些行此刻存在。「连接与更新」页与设置搜索共用同一份判断：各写一份的话，搜得到的条目点进去会没有那一行。
// 键 = 搜索条目的 id（也是行的高亮 id）。这里只做判断、不取数，取数在各控制器里。

/**
 * 「连接与更新」页。
 * 「服务器装在这台电脑上」不能看壳的 status()：客户端连着远端服务器时它照样回 mode:'own'。
 * 也不能看服务器在不在跑：停着的时候正要靠「运行状态」这一行去启动它。所以只认 serverLocal（壳按连接配置给的）。
 */
export function connectRows({ hasProcess, serverLocal, hasSetup, prefs, health, adminOk, publicOrigin, signedIn, serverUpdate, silentUpdate }) {
  const local = !!(hasProcess && serverLocal);
  const managed = local && !!prefs?.managed;
  // 管理台整页靠 /api/admin/*：服务器停着时点进去只有加载失败。状态还没读到时先按探针的结果显示
  const adminReady = !!adminOk && (!health || health === 'up');
  return {
    srvproc: local,
    // 老壳没有这两个字段
    quitconfirm: managed && typeof prefs.confirmQuit === 'boolean',
    keeponline: managed && typeof prefs.keepOnline === 'boolean',
    srvaccess: managed && !!hasSetup,
    srvadmin: adminReady,
    lines: adminReady,
    public: !!publicOrigin,
    pairconnect: !!signedIn,
    // 服务器随这台电脑的客户端一起装时，「软件更新」就是它，不重复列
    'server-update': !!serverUpdate && !(silentUpdate && serverLocal),
    'auto-update': !!silentUpdate,
  };
}

/** 「我的设备」页的「此电脑」组。「端口转发」组恒在，不列。 */
export function deviceRows({ supported, canOptions, mode, canInstallExtension }) {
  return {
    'dv-tier': !!supported,
    'dv-scope': !!(supported && canOptions && mode === 'control'),
    'dv-pointer': !!(supported && canOptions && mode !== 'off'),
    'dv-esc': !!(supported && canOptions && mode !== 'off'),
    'dv-web-bridge': !!(supported && canInstallExtension),
  };
}

/**
 * 搜索条目此刻点进去有没有落点。
 * sections：侧栏现有的分区（不在里面的，点进去会被弹回「通用」）；rows：上面两个函数的结果；
 * shortcuts：壳登记着的快捷键 id。
 */
export function findable(entry, { sections, rows, shortcuts }) {
  if (entry.sec !== 'account' && !sections.includes(entry.sec)) return false;
  if (entry.sec === 'shortcuts') return shortcuts.includes(entry.id.replace(/^sc-/, ''));
  return !Object.hasOwn(rows, entry.id) || rows[entry.id];
}
