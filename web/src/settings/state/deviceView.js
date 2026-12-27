// 全部成员设备的换算：设备 → 名单上的一项，审计记录 → 一行字。不取数、不带状态，单测在 deviceView.test.js。
import { t, tc, tr } from '../../lib/i18n.js';
import { whenText } from './serverView.js';

/** 版本比较：2026.09.19.1039 逐段按数字 */
export function cmpVersion(a, b) {
  const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
/** 有没有新版本可装。没上报版本的不知道，不算 @param {any} d @param {any} release */
export const behind = (d, release) => !!d?.client?.version && !!release && cmpVersion(d.client.version, release.version) < 0;
/** 看得见屏幕的：在线，并且档位不是关闭 */
export const canSee = (d) => !!d?.online && ((d.client?.caps || []).includes('desktop') || d.client?.tier === 'control' || d.client?.tier === 'observe');
export const tierName = (x) => ({ control: t('可操作'), observe: t('仅查看'), off: tc('开关', '关闭'), workspace: t('仅工作空间') })[x] || '';
const OS = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };
export const osName = (d) => d?.client?.os || OS[d?.platform] || d?.platform || '';

/** owner 键是 'admin' 或 'u:<账号 id>'：名单读到过就换成登录名 @param {string} owner @param {any[]} users */
export function ownerName(owner, users) {
  if (!owner || owner === 'admin') return t('管理员');
  const id = String(owner).replace(/^u:/, '');
  return users.find((u) => (u.id || u.name) === id)?.name || id;
}
const ms = (v) => (typeof v === 'number' ? v : Date.parse(v || '') || 0);
/** 名单右边写什么：在线、上次在线的时刻、从未连接、已吊销 @returns {{ text: string, on: boolean }} */
export function presence(d, now = Date.now()) {
  if (d.revoked) return { text: t('已吊销'), on: false };
  if (d.online) return { text: t('在线'), on: true };
  const at = ms(d.lastOfflineAt || d.lastOnlineAt);
  return { text: at ? whenText(at, { now }) : t('从未连接'), on: false };
}
/** @param {any[]} list @param {{ users: any[], release: any, revoked: boolean }} o @returns {import('../manifest/types').Item[]} */
export const deviceItems = (list, { users, release, revoked }) => list.filter((d) => revoked || !d.revoked)
  .map((d, i) => ({ d, i })).sort((a, b) => Number(a.d.revoked) - Number(b.d.revoked) || Number(b.d.online) - Number(a.d.online) || a.i - b.i)
  .map(({ d }) => {
    const p = presence(d);
    return { id: d.id, icon: 'laptop', title: d.name || d.hostname || t('未命名的设备'), value: p.text, ...(p.on ? {} : { tone: /** @type {const} */ ('off') }), go: { page: 'server/device', arg: d.id },
      sub: [ownerName(d.owner, users), osName(d), d.kind === 'legacy' ? t('旧版客户端') : '', d.client?.version ? t('客户端 {v}', { v: d.client.version }) : ''].filter(Boolean).join(' · '),
      tags: [d.sameMachine ? t('与服务器同机') : '', !d.revoked && behind(d, release) ? t('可更新') : ''].filter(Boolean) };
  });

/* —— 设备记录 —— */

/** 分类。设备通道的记录按事件名分；配对记录（另一个接口）都算安全 */
export const AUDIT = {
  ops: (e) => /^(op|term_open|forward_)/.test(e.ev),
  conn: (e) => e.ev === 'attach' || e.ev === 'detach',
  security: (e) => !!e.pair || /^(unauthorized|control_unauth|pair_|register|device_|host_secret)/.test(e.ev),
  update: (e) => /^client_update/.test(e.ev),
  all: () => true,
};
const EV = () => ({
  attach: t('设备通道上线'), detach: t('设备通道下线'), op: t('操作'), term_open: t('打开终端'), forward_create: t('创建端口转发'), forward_remove: t('删除端口转发'), register: t('登记设备'),
  pair_mint: t('生成配对码'), pair_ok: t('配对成功'), pair_reject: t('配对码错误'), pair_locked: t('配对已锁定（尝试次数过多）'), client_update_check: tc('admin', '检查更新'), client_update_download: tc('admin', '下载更新包'),
  control_unauth: t('主机密钥无效'), unauthorized: t('未授权访问'), host_secret_rotate: t('轮换主机密钥'), device_rename: t('重命名'), device_revoke: t('吊销'), device_delete: t('删除设备'), device_kick: t('断开通道'), device_stop: t('急停'),
});
const PAIR = () => ({ redeem: t('已连接'), revoke: t('已撤销'), fail: t('配对失败'), lock: t('触发限流') });
const WHY = (e) => ({ 'bad-code': t('配对码错误'), 'bad-qr': t('二维码无效'), 'owner-invalid': t('生成二维码的登录已失效'), ip: t('同一来源失败次数过多，已封禁 15 分钟'), code: t('数字配对码错误次数过多，已暂停 10 分钟'), suppressed: t('另有 {n} 次失败未逐条记录', { n: e.n || 0 }) })[e.why] || e.why || '';

function detail(e, who) {
  switch (e.ev) {
    case 'op': return [e.op, e.by, e.ok ? t('成功') : t('失败'), `${e.ms} ms`, e.err ? tr(e.err) : ''];
    case 'attach': return [e.version ? 'v' + e.version : '', tierName(e.tier) || e.tier, e.ip];
    case 'detach': return [e.ms ? t('在线 {n} 分钟', { n: Math.round(e.ms / 60000) }) : ''];
    case 'client_update_check': return [e.current ? t('v{current}（最新 v{latest}）', { current: e.current, latest: e.version }) : t('最新 v{latest}', { latest: e.version })];
    case 'client_update_download': return ['v' + e.version];
    case 'forward_create': case 'forward_remove': return [t('端口 {port}', { port: e.port }), e.by ? who(e.by) : ''];
    case 'register': case 'pair_ok': return [e.name, e.owner ? who(e.owner) : '', e.ip];
    case 'pair_mint': return [e.name, e.owner ? who(e.owner) : ''];
    case 'unauthorized': case 'control_unauth': case 'pair_reject': case 'pair_locked': return [e.ip];
    default: return [e.by ? who(e.by) : ''];
  }
}
/** 一条记录 → 时刻、事件、哪台设备、细节、要不要标红 @param {any} e @param {{ who: (owner: string) => string, device: (id: string) => string, now?: number }} o */
export function auditLine(e, { who, device, now = Date.now() }) {
  const at = whenText(ms(e.t), { now });
  if (e.pair) return { at, what: PAIR()[e.ev] || e.ev, on: e.device ? tr(e.device) : '', text: [WHY(e), e.ev === 'redeem' || e.ev === 'revoke' ? (e.as === 'admin' || e.by === 'admin' ? t('管理员') : e.as || e.by || '') : '', e.ip].filter(Boolean).join(' · '), bad: e.ev === 'fail' || e.ev === 'lock' };
  const on = e.device ? device(e.device) : '';
  return { at, what: EV()[e.ev] || e.ev, on, text: detail(e, who).filter((x) => x && x !== on).join(' · '), bad: (e.ev === 'op' && !e.ok) || /unauth|reject|locked/.test(e.ev) };
}
/** 两个接口的记录并在一起，新的在前。生成配对码不列：没有用上的没什么可看 */
export const mergeAudit = (devices, pairs) => [...(devices || []), ...(pairs || []).filter((e) => e.ev !== 'mint').map((e) => ({ ...e, pair: true }))].sort((a, b) => ms(b.t) - ms(a.t));

/** 查到的系统信息 → 几行 @param {any} s */
export function sysRows(s) {
  if (!s) return [];
  const gb = (n) => (n / 2 ** 30).toFixed(1);
  return [
    [t('主机名'), [s.hostname, s.user].filter(Boolean).join(' · ')],
    [t('系统'), [s.os || s.platform, s.arch].filter(Boolean).join(' ')],
    [t('处理器'), s.cpus ? t('{n} 核', { n: s.cpus }) : ''],
    [t('内存'), s.memTotal ? `${gb(s.memTotal - (s.memFree || 0))} / ${gb(s.memTotal)} GB` : ''],
    [t('运行时长'), s.uptimeSec ? t('{n} 小时', { n: Math.round(s.uptimeSec / 3600) }) : ''],
    [t('主目录'), s.home || ''],
    [t('终端'), s.terminals != null ? t('{n} 个已打开', { n: s.terminals }) : ''],
  ].filter(([, v]) => v).map(([label, value]) => ({ label, value }));
}
