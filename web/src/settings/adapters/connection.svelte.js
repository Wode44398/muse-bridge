// 适配层 · 服务器连接：连着哪台、走哪条线路、公网地址，以及安卓 App 里存着的其他服务器。
// 除公网地址外都不经过服务器，断线时照样看得到、换得了。
import { me, ui } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { currentServer, otherServers } from '../../lib/accountServer.js';
import { copyText } from '../../lib/clipboard.js';
import { fmtLineMs } from '../../lib/lines.js';
import { getServerBase, lineState, onLinesChange, onServerBaseChange, raceLines, serverBook } from '../../lib/server.js';
import { canSwitchServers, removeProfile, renameProfile } from '../../lib/serverProfiles.js';
import { switchServer } from '../../lib/serverSwitch.js';
import { leave } from '../guard.js';
import { info as serverInfo } from '../state/server.svelte.js';
import { whoKey } from '../who.js';
import { ready, refused } from './cell.js';

/** @typedef {import('../manifest/types').Cell} Cell */

/* —— 服务器自己说的公网地址 —— */

let info = $state.raw(/** @type {any} */ (null)), load0 = $state(/** @type {Cell['load']} */ ('loading'));
let readAt = 0, reader = '';
async function load(force = false) {
  if (me.kind === 'none') { info = null; load0 = 'ready'; return true; }
  const who = whoKey();
  if (reader !== who) { info = null; readAt = 0; load0 = 'loading'; reader = who; }
  if (!force && Date.now() - readAt < 30_000) return true;
  try {
    if (!(await serverInfo.read(force))) throw new Error('unread');
    if (reader !== who) return false;
    info = serverInfo.value; load0 = 'ready'; readAt = Date.now();
    refresh();   // 备用线路是这次才学到的：学到了再测一次
    if (lines.lines.some((l) => l.ok === undefined)) raceLines();
    return true;
  } catch { if (reader === who) load0 = info ? 'stale' : 'failed'; return false; }
}

/* —— 本机知道的 —— */

const host = (o) => String(o || '').replace(/^https?:\/\//, '');
let lines = $state.raw(lineState());
/** 档案、地址都存在本机的键里，不是响应式的：改了就加一，读的地方跟着重算 */
let turn = $state(0);
const refresh = () => { lines = lineState(); turn++; };
const lan = () => ui.connMode === 'lan';
const here = () => { void turn; return currentServer(); };
/** 有自己的名字才单独一行；名字就是地址的，下一行已经写着 */
const named = () => { const s = here(); return s.name && s.name !== s.host && host(getServerBase() || location.origin) !== s.name ? s.name : ''; };
/** 请求此刻真正去的地址 */
const address = () => { void turn; return host((lan() && serverBook().lanBase) || lines.current || getServerBase() || location.origin); };
const active = () => lines.lines.find((l) => l.active);

/** @type {Record<string, () => Cell | null>} */
const CELLS = {
  state: () => ready(!ui.offline, ui.offline ? { text: t('无法连接'), tone: 'bad' } : { text: lan() ? t('局域网直连') : t('已连接'), tone: 'ok' }),
  route: () => {
    const c = /** @type {Cell} */ (CELLS.state()), l = active();
    return ui.offline || lan() || !l?.ok ? c : { ...c, text: `${c.text} · ${fmtLineMs(l.ms)}` };
  },
  address: () => ready(address()),
  name: () => ready(named()),
  rename: () => ready(here().name || ''),
  multi: () => ready(lines.lines.length > 1),
  lines: () => ready(lines.lines.length),
  public: () => (load0 === 'ready' && !info?.publicOrigin ? null
    : ready(info?.publicOrigin, { load: load0, text: info?.address?.kind === 'temporary' ? t('临时地址') : info?.address?.kind ? t('固定地址') : '' })),
  publicAt: () => ready(info?.publicOrigin ? host(info.publicOrigin) + (info.address?.kind === 'temporary' ? ' · ' + t('重启后变更') : '') : ''),
  others: () => { void turn; return ready(otherServers().length); },
  switchable: () => ready(canSwitchServers()),
};

const other = (id) => otherServers().find((s) => s.id === id);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'connection', direct: true, local: (key) => key === 'rename',
  load,
  open() {
    refresh();
    const offs = [onLinesChange(refresh), onServerBaseChange(refresh)];
    raceLines();
    return () => offs.forEach((f) => f());
  },
  cell: (key) => CELLS[key]?.(),
  items(key) {
    if (key === 'lines') return lines.lines.map((l) => ({
      id: l.origin, title: host(l.origin), tags: l.active && !lan() ? [t('使用中')] : [],
      value: l.ok ? fmtLineMs(l.ms) : l.ok === false ? t('无法连接') : t('正在检测…'), ...(l.ok === false ? { tone: 'bad' } : {}),
    }));
    if (key !== 'others') return [];
    void turn;
    return otherServers().map((s) => ({ id: s.id, title: s.name, sub: s.name === s.host ? '' : s.host, acts: [
      { id: 'switch', label: t('切换'), act: 'connection.switch', busy: t('正在切换…') },
      { id: 'remove', label: t('移除'), act: 'connection.remove', confirm: 'ask', danger: true },
    ] }));
  },
  ask(key, _next, at) {
    if (key !== 'remove') return null;
    return { title: t('移除服务器「{name}」？', { name: other(at?.item)?.name || '' }), body: t('此设备将退出该服务器上的登录，并清除缓存的对话。服务器上的数据不受影响。'), yes: t('移除'), danger: true };
  },
  // 清空就退回默认的名字
  async send(key, v) { if (key === 'rename') { renameProfile(here().id, String(v || '')); refresh(); } return {}; },
  async act(key, at) {
    if (key === 'copyPublic') { if (!info?.publicOrigin || !(await copyText(info.publicOrigin))) throw refused(t('复制失败')); return; }
    // 换服务器是整页重载：有没保存的先问
    if (key === 'switch') { if (at?.item && await leave('close')) await switchServer(at.item); return; }
    if (key === 'add') { if (await leave('close')) await switchServer(null); return; }
    if (key === 'remove' && at?.item) { removeProfile(at.item); refresh(); }
  },
  explain: (e) => (/** @type {any} */ (e)?.message || ''),
};
