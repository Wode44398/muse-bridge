// 适配层 · 本机服务器：装在此电脑上的那一套，读写都经桌面客户端，不经过 Bridge 服务器，服务器停着时也能用。
import { me, ui } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { clientProcess, service } from '../state/server.svelte.js';
import { loadLocal, localPrefs as P, localStatus as S, setLocalPref } from '../state/local-prefs.svelte.js';
import { ready } from './cell.js';

const from = (o, pick, more) => {
  if (o.value === undefined) return /** @type {any} */ ({ value: undefined, state: 'ok', load: o.failed ? 'failed' : 'loading' });
  const x = o.value === null ? null : pick(o.value);
  return x === null || x === undefined ? null : ready(x, more?.(x));
};
const HEALTH = { up: () => ({ text: t('运行中') }), unresponsive: () => ({ text: t('无响应'), tone: 'warn' }), down: () => ({ text: t('已停止'), tone: 'bad' }) };
const setup = () => (clientProcess() && window.BridgeDesktop?.serverSetup) || null;
/** 端口问客户端，监听范围问服务器自己（停着时只写端口） */
function listen() {
  const port = S.value?.port, host = service.value?.deploy?.listenHost;
  const scope = !host || ui.offline ? '' : /^(127\.|localhost$|::1$)/.test(host) ? t('仅此电脑') : t('同一网络的设备');
  return [port || '', scope].filter(Boolean).join(' · ');
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'localServer', direct: true,
  load: loadLocal,
  cell(key) {
    if (key === 'state') return from(S, (v) => (v.health === 'up' || v.health === 'unresponsive' ? v.health : 'down'), (x) => HEALTH[x]());
    if (key === 'managed') return from(P, (v) => !!v.managed);
    if (key === 'listen') return from(S, listen);
    // 只在开着却用电池供电时说一句
    if (key === 'keepOnlineNote') return ready(P.value?.keepOnline && P.value.onBattery ? t('当前使用电池供电，将照常睡眠') : '');
    if (['confirmQuit', 'keepOnline', 'autoOpen'].includes(key)) return from(P, (v) => (typeof v[key] === 'boolean' ? v[key] : null));
    return undefined;
  },
  send: setLocalPref,
  reread: loadLocal,
  async act(key) {
    const p = clientProcess();
    if (!p) return;
    if (key === 'openAccess') setup()?.open('access');
    else if (key === 'openSetup') setup()?.open('edit');
    // 进得去「运行状况」就去那里的「本机服务器」一节；没登录、不是管理员、服务器停着时开客户端自己的窗口
    else if (key === 'open' && me.kind === 'admin' && !ui.offline && S.value?.health === 'up' && !me.features?.fleet) return { go: { page: 'server/health', row: 'local' } };
    else p.open();
  },
};
