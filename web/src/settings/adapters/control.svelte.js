// 适配层 · 让 agent 操作此电脑：档位、可操作的程序、急停、浏览器扩展。都问桌面客户端，不经过服务器；档位也由它自己拦。
// 改完一律以客户端回来的状态为准，不先画成新值：升到「可操作」、放开程序限制时客户端会弹系统确认，取消了就什么都没变。
import { getToken } from '../../lib/api.js';
import { forgetThisComputerApp, installBrowserExtension, refreshThisComputer, setThisComputerMode, setThisComputerOptions, stopThisComputer, thisComputer as pc } from '../../lib/devices.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { ready, refused } from './cell.js';
import { TIERS } from './devices.svelte.js';
import { phone } from '../state/phone.svelte.js';

const device = () => { try { return window.BridgeDesktop?.device || null; } catch { return null; } };
const options = (ref) => (pc.canOptions ? ready(ref()) : null);

/** @type {Record<string, () => import('../manifest/types').Cell | null>} */
const CELLS = {
  mode: () => ready(pc.mode),
  /** 根页行尾的值：电脑写档位，手机写开没开 */
  state: () => (pc.supported ? ready(pc.mode, { text: TIERS[pc.mode]?.() || '' }) : ready(phone.on, { text: phone.on ? t('已开启') : t('已关闭') })),
  link: () => {
    const d = pc.device;
    if (pc.mode === 'off') return ready('off', { text: t('离线'), tone: 'off' });
    if (d?.connected) return ready('on', { text: t('已连接'), tone: 'ok' });
    if (d?.error) return ready('bad', { text: t('连接失败'), tone: 'bad' });
    return ready('wait', { text: d ? t('正在连接…') : t('未连接') });   // 客户端还没建起设备通道时不给 device
  },
  linkNote: () => ready('', { text: pc.mode === 'off' ? t('已关闭，此电脑在服务器上显示为离线') : !pc.device?.connected && pc.device?.error ? tr(pc.device.error) : '' }),
  canReconnect: () => ready(typeof device()?.refresh === 'function' && pc.mode !== 'off' && !pc.device?.connected),
  active: () => ready(pc.active),
  doing: () => ready('on', { text: tr(pc.source) || 'agent' }),
  doingNote: () => ready('', { text: tr(pc.lastAction || '') }),
  scope: () => options(() => pc.scope),
  apps: () => (pc.canOptions ? ready(pc.apps.length) : null),
  esc: () => options(() => pc.escStop),
  escNote: () => ready('', { text: pc.escStop && pc.hooks === false ? t('无法在此电脑上启用，可能已被安全软件拦截') : '' }),
  pointer: () => options(() => pc.pointer),
  extension: () => (pc.canInstallExtension ? ready(pc.browsers.length, { text: pc.browsers.length ? t('已连接') : t('未连接'), tone: pc.browsers.length ? 'ok' : undefined }) : null),
  extensionNote: () => ready('', { text: pc.browsers.join(t('、')) }),
  shortcut: () => ready(pc.shortcut),
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'control', local: true,
  load: async () => { refreshThisComputer(); return true; },
  cell: (key) => CELLS[key]?.(),
  items: (key) => (key === 'apps' ? pc.apps.map((a) => ({ id: a.key, title: a.name, sub: a.path || '', acts: [{ id: 'forget', label: t('移除'), act: 'control.forget' }] })) : []),
  async send(key, v) {
    if (key === 'mode') await setThisComputerMode(/** @type {string} */ (v));
    else if (key === 'scope') await setThisComputerOptions({ scope: v });
    else if (key === 'pointer') await setThisComputerOptions({ pointer: v });
    else if (key === 'esc') await setThisComputerOptions({ escStop: v });
    return {};
  },
  async act(key, at) {
    if (key === 'stop') { stopThisComputer(); return; }
    if (key === 'forget' && at?.item) { await forgetThisComputerApp(at.item); return; }
    if (key === 'install') { await installBrowserExtension(); return; }
    if (key !== 'reconnect') return;
    // 和托盘里那一项一样：解除「被吊销后暂停登记」，按当前这次登录再登记一次。只在人点了才做
    const r = await device()?.refresh?.({ token: getToken() || '' });
    refreshThisComputer();
    if (r && r.ok === false) throw refused(r.reason === 'revoked' ? t('此电脑已被吊销，请退出登录后重新登录') : tr(r.message || r.state?.error || '') || t('连接失败，请重试'));
  },
  explain: (e) => (/** @type {any} */ (e)?.message || ''),
};
