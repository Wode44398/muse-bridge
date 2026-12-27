// i18n-ignore-file（开发专用的假数据，不翻译）
// 假的桌面客户端桥：让只在 Electron 里出现的设置（快捷键、软件更新、服务器连接、本机服务器、让 agent 操作此电脑）
// 在浏览器里也能看、能点。方法名与回包的形状照客户端 preload.cjs 和它背后的 main.cjs，状态都在内存里，刷新即还原。
// 只造对象，不碰 window；装上去在 ./installBridge.js。

const ok = (v) => Promise.resolve(structuredClone(v));

/**
 * 客户端能力 → 从桥上去掉它。界面按「有没有这项能力」决定出不出那一行，旧客户端就是缺了其中几样；
 * 键名与设置清单里的 cap 一致。
 */
export const CLIENT_CAPS = {
  'desktop.shortcuts': (b) => { delete b.shortcuts; },
  'desktop.autostart': (b) => { delete b.autostart; },
  'desktop.updates': (b) => { delete b.updates; },
  'desktop.localPc': (b) => { delete b.localPc; },
  'desktop.localPcOptions': (b) => { dropState(b.localPc, ['options', 'apps', 'hooks']); del(b.localPc, 'setOptions', 'forgetApp'); },
  'desktop.webBridge': (b) => { dropState(b.localPc, ['webBridge']); del(b.localPc, 'installBrowserExtension'); },
  'desktop.deviceRefresh': (b) => { del(b.device, 'refresh', 'sync'); },
  'desktop.serverProcess': (b) => { delete b.serverProcess; },
  'desktop.serverSetup': (b) => { delete b.serverSetup; },
  'desktop.connection': (b) => { delete b.connection; },
  'desktop.notify': (b) => { del(b.agent, 'setNotify', 'onState'); },
};
const del = (o, ...keys) => { if (o) for (const k of keys) delete o[k]; };
function dropState(o, keys) {
  if (!o?.state) return;
  const read = o.state;
  o.state = () => read().then((s) => { for (const k of keys) delete s[k]; return s; });
}

// 快捷键清单，照客户端仓库 desktop/shortcuts.cjs 的 ACTIONS 与 resolve()：改了哪条、两条撞在一起、被别的程序占着，都由客户端说。
// Ctrl+Alt+A 当作已被占用，看得到那种失败
const KEYS = [
  ['quick-ask', 'ask', '快速提问', 'CommandOrControl+Shift+Space'], ['toggle-window', 'nav', '显示或隐藏主窗口', 'CommandOrControl+Alt+B'],
  ['focus-pending', 'nav', '跳转到待回复的轮次', 'CommandOrControl+Alt+Q'], ['new-session', 'nav', '新建会话', 'CommandOrControl+Alt+N'],
  ['stop-local-pc', 'safety', '本机 Agent 急停', 'CommandOrControl+Alt+Shift+F11'], ['stop-remote-control', 'safety', '远程控制急停', 'CommandOrControl+Alt+Shift+F12'],
];
const plainKey = (a) => String(a).replace('CommandOrControl', 'Control');
function shortcutState(saved) {
  const items = KEYS.map(([id, group, label, def]) => { const a = saved[id] ?? def; return { id, group, label, default: def, accelerator: a, enabled: a !== '', isDefault: plainKey(a) === plainKey(def), invalid: '', failure: plainKey(a) === 'Control+Alt+A' ? '已被其他程序占用' : '' }; });
  const same = (x) => items.filter((y) => y.enabled && plainKey(y.accelerator) === plainKey(x.accelerator)).length > 1;
  return { groups: [{ id: 'ask', label: '呼出' }, { id: 'nav', label: '导航' }, { id: 'safety', label: '急停' }], items: items.map((x) => ({ ...x, duplicate: x.enabled && same(x) })), duplicates: [] };
}

/**
 * @param {string} spec  逗号分开的几个词：
 *   control   「让 agent 操作此电脑」直接在「操作」档，好看那一档才有的行
 *   remote    客户端连着别处的服务器（不写 = 服务器装在这台电脑上）
 *   attach    连着本机工程的形态：没有软件更新与开机自启，启停走脚本
 *   down      本机服务器停着
 *   old       旧客户端：CLIENT_CAPS 里的能力全去掉
 *   -<能力>   只去掉这一项，如 -desktop.updates
 * @returns {{ bridge: object, calls: Array, push: (channel: string, patch: object) => void }}
 *   calls 记下每次写操作；push 模拟客户端自己改了状态（托盘里点的、下载进度）再推给网页
 */
export function createMockBridge(spec = '', { origin = 'http://127.0.0.1:8787' } = {}) {
  const words = new Set(String(spec).split(',').map((s) => s.trim()).filter(Boolean));
  const remote = words.has('remote'), attach = words.has('attach') && !remote, control = words.has('control');
  const calls = [];
  const rec = (name, ...args) => { calls.push([name, ...args]); };
  const S = {
    localPc: {
      mode: control ? 'control' : 'observe', active: false, activeUntil: 0, lastAction: '', source: '', shortcut: 'Ctrl+Alt+Shift+F11',
      options: { scope: control ? 'apps' : 'all', pointer: 'foreground', escStop: true }, hooks: null, webBridge: { browsers: ['Edge'] },
      apps: [
        { key: 'c:\\windows\\system32\\notepad.exe', name: '记事本', path: 'C:\\Windows\\System32\\notepad.exe' },
        { key: 'c:\\program files\\microsoft office\\root\\office16\\excel.exe', name: 'Microsoft Excel', path: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE' },
      ],
    },
    device: { registered: true, deviceId: 'dev-mock', origin, connected: true, since: Date.now() - 3600_000, lastOp: '', lastOpAt: 0, error: '', tier: control ? 'control' : 'observe' },
    control: { allowRemote: true, allowDesktop: false, active: false, connected: true, role: 'client', shortcut: 'Ctrl+Alt+Shift+F12' },
    shortcuts: shortcutState({}),
    autostart: { supported: true, enabled: true },
    updates: { state: 'none' },
    runtime: { state: words.has('down') ? 'error' : 'ready', message: words.has('down') ? '服务已停止' : '就绪', logFile: 'C:\\Mock\\desktop.log' },
    agent: { running: 0, asking: 0, notify: true },
    connection: { kind: remote ? 'remote' : attach ? 'attach' : 'managed', origin, local: !remote, configured: true, initialized: true, serverComponent: !attach, hostname: 'MOCK-PC', version: '9.0.0' },
    prefs: { autoOpen: true, confirmQuit: true, managed: !remote && !attach, ...(!remote && !attach ? { keepOnline: true, onBattery: false } : {}) },
  };
  let up = !words.has('down');
  const keys = {};   // 改过的快捷键
  const subs = {};
  const on = (ch) => (fn) => { (subs[ch] ||= new Set()).add(fn); return () => subs[ch].delete(fn); };
  const emit = (ch) => { for (const fn of subs[ch] || []) fn(structuredClone(ch === 'health' ? procStatus() : S[ch])); };
  const set = (ch, patch) => { Object.assign(S[ch], patch); emit(ch); return ok(S[ch]); };
  const setUpdates = (next) => { S.updates = { ...next, updatedAt: Date.now() }; emit('updates'); };

  const procStatus = () => ({
    mode: attach ? 'attach' : 'own', scriptAvailable: attach, reachable: up, health: up ? 'up' : 'down', url: origin, port: Number(new URL(origin).port) || 0,
    server: { running: up, ...(up ? { pid: 4242 } : {}) }, tunnel: attach ? { running: true, pid: 4243 } : null, watchdog: attach ? { running: true, pid: 4244 } : null,
    autostart: attach ? { installed: true } : null, runtime: { state: S.runtime.state, message: S.runtime.message }, paths: { root: 'C:\\Mock\\data', logFile: 'C:\\Mock\\desktop.log', serverLog: '', adminScript: '' }, adminError: '',
    capabilities: attach ? { server: ['start', 'stop', 'restart'], tunnel: ['start', 'stop', 'restart'], watchdog: ['start', 'stop', 'restart'], both: ['restart'], autostart: ['install', 'remove'] }
      : { server: ['start', 'stop', 'restart'], tunnel: [], watchdog: [], both: [], autostart: [] },
  });

  let dl = 0;
  const bridge = {
    platform: 'win32',
    setLang: () => ok({}),
    app: { version: () => ok({ version: '9.0.0', bridgeCommit: 'mock' }), openExternal: (u) => { rec('app.openExternal', u); return ok({}); }, showInFolder: (p) => { rec('app.showInFolder', p); return ok({}); } },
    connection: {
      state: () => ok(S.connection),
      probe: (o) => { rec('connection.probe', o); return ok(/^https?:\/\/\S+$/.test(o || '') ? { ok: true, origin: o, multiUser: false } : { ok: false, error: '地址无效' }); },
      set: (p) => { rec('connection.set', p); return ok({ ok: true, origin: p?.origin || origin }); },
      back: () => ok({ ok: true }), remember: () => ok({ ok: true }), follow: () => ok({ ok: false }),
      isLocal: () => S.connection.local, origin: () => S.connection.origin,
    },
    updates: {
      state: () => S.updates, refreshState: () => ok(S.updates), onState: on('updates'),
      check: () => { rec('updates.check'); return ok({ available: true, current: { version: '9.0.0' }, latest: { version: '9.1.0', notes: '' } }); },
      download: async () => {
        rec('updates.download');
        clearInterval(dl);
        let pct = 0;
        setUpdates({ state: 'downloading', version: '9.1.0', pct });
        dl = setInterval(() => { pct += 20; if (pct >= 100) { clearInterval(dl); setUpdates({ state: 'ready', version: '9.1.0', pct: 100 }); } else setUpdates({ state: 'downloading', version: '9.1.0', pct }); }, 300);
        return S.updates;
      },
      // 有对话在运行时客户端自己会问；这里当成选了「对话结束后更新」。「立即」停在交接那一步，假桥没有东西可装
      install: (o) => { rec('updates.install', o || {}); const now = o?.mode === 'now'; setUpdates(now ? { state: 'handing-off', version: '9.1.0' } : { state: 'waiting-idle', version: '9.1.0', live: 2 }); return ok(now ? { ok: true, handingOff: true } : { ok: true, waiting: true, live: 2 }); },
      cancelWait: () => { rec('updates.cancelWait'); if (S.updates.state === 'handing-off') return ok({ ok: false, error: '服务端正在退出以安装更新，无法取消。' }); setUpdates({ state: 'ready', version: '9.1.0', pct: 100 }); return ok({ ok: true }); },
    },
    runtime: {
      state: () => ok(S.runtime), onState: on('runtime'),
      restart: () => { rec('runtime.restart'); up = true; emit('health'); return set('runtime', { state: 'ready', message: '就绪' }); },
    },
    serverProcess: {
      status: () => ok(procStatus()), onHealth: on('health'), logs: () => ok({ tabs: [] }),
      open: () => { rec('serverProcess.open'); return ok({ ok: true }); }, close: () => ok({ ok: true }), focusApp: () => ok({ ok: true }), openPath: (p) => { rec('serverProcess.openPath', p); return ok({ ok: true }); },
      prefs: () => ok(S.prefs),
      setPrefs: (p) => { rec('serverProcess.setPrefs', p); for (const k of ['autoOpen', 'confirmQuit', 'keepOnline']) if (typeof p?.[k] === 'boolean' && k in S.prefs) S.prefs[k] = p[k]; return ok(S.prefs); },
      action: (target, op) => {
        rec('serverProcess.action', target, op);
        if (!(procStatus().capabilities[target] || []).includes(op)) return ok({ ok: false, error: '本机不支持此操作' });
        if (target === 'server' || target === 'both') { up = op !== 'stop'; emit('health'); }
        return ok({ ok: true });
      },
    },
    serverSetup: {
      state: () => ok({ initialized: true }), open: (mode) => { rec('serverSetup.open', mode); return ok({ ok: true }); },
      // 真客户端只应答自己包里的页面，网页调了一律被拒
      access: () => ok({ ok: false, error: '拒绝访问' }), publicAccess: () => ok({ ok: false, error: '拒绝访问' }),
    },
    device: {
      id: () => S.device.deviceId, state: () => ok(S.device), onState: on('device'),
      refresh: (o) => { rec('device.refresh'); return set('device', { registered: true, connected: true, error: '' }).then((state) => ({ ok: true, state })); },
      sync: () => ok({ ok: true }),
    },
    localPc: {
      state: () => ok({ ...S.localPc, device: S.device }), onState: on('localPc'),
      setMode: (m) => { rec('localPc.setMode', m); S.device.tier = m; return set('localPc', { mode: m }); },
      stop: () => { rec('localPc.stop'); return set('localPc', { active: false }); },
      setOptions: (p) => { rec('localPc.setOptions', p); return set('localPc', { options: { ...S.localPc.options, ...p } }); },
      forgetApp: (key) => { rec('localPc.forgetApp', key); return set('localPc', { apps: S.localPc.apps.filter((a) => a.key !== key) }); },
      installBrowserExtension: () => { rec('localPc.installBrowserExtension'); return ok({ ok: true }); },
    },
    control: {
      state: () => ok(S.control), setAllow: (v) => { rec('control.setAllow', v); return set('control', { allowRemote: v }); },
      setDesktop: (v) => { rec('control.setDesktop', v); return set('control', { allowDesktop: v }); }, stop: () => ok(S.control),
    },
    shortcuts: {
      state: () => ok(S.shortcuts), onState: on('shortcuts'), onAction: () => () => {},
      set: (id, acc) => {
        rec('shortcuts.set', id, acc);
        // 和客户端一样：没有修饰键的不收；null 是恢复默认，空串是停用
        if (acc && !/\+/.test(acc)) return ok({ ok: false, error: '无法识别该快捷键，需包含 Ctrl、Alt 或 Shift', state: S.shortcuts });
        if (acc == null) delete keys[id]; else keys[id] = acc;
        return set('shortcuts', shortcutState(keys)).then((state) => ({ ok: true, state }));
      },
      reset: () => { rec('shortcuts.reset'); for (const k of Object.keys(keys)) delete keys[k]; return set('shortcuts', shortcutState(keys)); },
    },
    autostart: { state: () => ok(S.autostart), set: (v) => { rec('autostart.set', v); return set('autostart', { enabled: !!v }).then((s) => ({ ok: true, ...s })); } },
    agent: { state: () => ok(S.agent), onState: on('agent'), onOpenSession: () => () => {}, setNotify: (v) => { rec('agent.setNotify', v); return set('agent', { notify: !!v }); } },
  };
  if (attach) { delete bridge.updates; delete bridge.autostart; }

  for (const [cap, drop] of Object.entries(CLIENT_CAPS)) if (words.has('old') || words.has('-' + cap)) drop(bridge);
  return { bridge, calls, push: (ch, patch) => { if (ch === 'updates') setUpdates({ ...S.updates, ...patch }); else if (ch === 'health') { up = !!patch.up; emit('health'); } else set(ch, patch); } };
}
