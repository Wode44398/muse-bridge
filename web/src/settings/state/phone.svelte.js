// 手机操控在这台手机上的状态：开没开、几项系统权限、音量键急停、按应用授权、悬浮外壳。全都问安卓 App，改完再读一遍，只写它实际存下的。
// 桥在这一页打开时可能还没有（网页、桌面客户端），所以每次现取。
const A = () => { try { return window.AndroidStore || null; } catch { return null; } };
const yes = (k) => { try { return !!A()?.[k]?.(); } catch { return false; } };
const call = (k, ...args) => { try { A()?.[k]?.(...args); } catch { /* 旧 App 没有这个方法 */ } };

function readPolicy() {
  if (typeof A()?.getPhonePolicy !== 'function') return null;
  try {
    const p = JSON.parse(A().getPhonePolicy() || '{}');
    return { estop: p.estopKey !== false, keyFilter: p.keyFilter !== false, scope: p.appScope === 'ask' ? 'ask' : 'all', allowed: Array.isArray(p.allowed) ? p.allowed.filter((a) => a?.pkg) : [] };
  } catch { return null; }
}
const read = () => ({ on: yes('isPhoneControlRunning'), access: yes('isAccessibilityEnabled'), ime: yes('isBridgeImeEnabled'), battery: yes('isIgnoringBattery'), shell: yes('isFloatingShellRunning'), policy: readPolicy() });
let s = $state.raw(read());
export const refreshPhone = () => { s = read(); };

export const phone = {
  get on() { return s.on; }, get access() { return s.access; }, get ime() { return s.ime; }, get battery() { return s.battery; }, get shell() { return s.shell; }, get policy() { return s.policy; },
  // 服务起停要一小会儿，这时回读还是旧的：先按想要的画，离开再回来以 App 说的为准
  setOn(v) { call(v ? 'startPhoneControl' : 'stopPhoneControl'); s = { ...s, on: v }; },
  setShell(v) { call(v ? 'startFloatingShell' : 'stopFloatingShell'); s = { ...s, shell: v }; },
  setEstop(v) { call('setPhoneEstopKey', !!v); refreshPhone(); },
  setScope(v) { call('setPhoneAppScope', v); refreshPhone(); },
  forget(pkg) { call('removePhoneAllowedApp', pkg); refreshPhone(); },
  openAccess: () => call('openAccessibilitySettings'),
  openDetails: () => call('openAppDetails'),
  /** 没启用先去系统里启用，启用了就选它 */
  openIme: () => call(s.ime ? 'showImePicker' : 'openImeSettings'),
};
/** 从系统设置回来时重读；授予悬浮窗权限以后 App 会自己把外壳挂起来 */
export function watchPhone() {
  refreshPhone();
  const back = () => { if (!document.hidden) refreshPhone(); }, granted = () => { s = { ...s, shell: true }; };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('bridge-overlay-granted', granted);
  return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('bridge-overlay-granted', granted); };
}
