// 网络页的换算：接口字段 → 线路圈、名单、行上的字。不取数、不带状态，单测在 networkView.test.js。
import { t, tc, tr } from '../../lib/i18n.js';
import { fmtUpRatio, historyBar } from '../../lib/publicLinesView.js';

export const hostOf = (origin) => String(origin || '').replace(/^https?:\/\//, '');
/** 本机、内网的地址：请求不经过公网 @param {string} origin */
export function isPrivate(origin) {
  let h = '';
  try { h = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return false; }
  if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.startsWith('127.')) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h), a = m ? +m[1] : 0, b = m ? +m[2] : 0;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || /^f[cd]/.test(h);
}

/* —— 近 24 小时 —— */

const CELLS = 96, STEP = 900_000;
/** 每 15 分钟一格：'up' 通、'down' 断、'mixed' 断过一阵、'' 没有记录或说不准。最后一格是此刻 @param {any[]} history @param {any} monitor @returns {string[]} */
export function quarters(history, monitor) {
  const step = monitor?.bucketMs || STEP, last = Math.floor((monitor?.now || 0) / step) * step, by = new Map((history || []).map((b) => [b.t, b]));
  return Array.from({ length: CELLS }, (_, i) => { const b = by.get(last - (CELLS - 1 - i) * step); return !b ? '' : b.down ? (b.up || b.unknown ? 'mixed' : 'down') : b.up ? 'up' : ''; });
}
/** 并成半小时一块，共 48 块：断过的 gaps，没有记录的 blank @param {string[]} q quarters() 给的 */
export function halves(q) {
  const gaps = new Set(), blank = new Set();
  for (let i = 0; i < q.length / 2; i++) { const p = [q[2 * i], q[2 * i + 1]]; if (p.some((x) => x === 'down' || x === 'mixed')) gaps.add(i); else if (!p.includes('up')) blank.add(i); }
  return { gaps, blank };
}
/** 挨着的断开与时断时续并成一段，新的在前 @param {{ kind: string, from: number, to: number }[]} segments historyBar() 给的 @returns {{ from: number, to: number }[]} */
export function outages(segments) {
  const out = [];
  for (const s of segments) if (s.kind === 'down' || s.kind === 'mixed') { const last = out[0]; if (last?.to === s.from) last.to = s.to; else out.unshift({ from: s.from, to: s.to }); }
  return out;
}
/** 通断条要的：第几格 → err、warn、none（空着） */
export const stripOf = (gaps, blank) => Object.fromEntries([...[...gaps].map((i) => [i, 'err']), ...[...blank].map((i) => [i, 'none'])]);
/** 正常的比例。只数有记录的；一格都没有回 '' */
export function upText(history, monitor) { const r = historyBar(history, monitor).up; return r === null ? '' : t('正常 {pct}', { pct: fmtUpRatio(r) }); }
/** 线路断着时没有此刻的延迟，圈画在断之前量到的那个数上。从来没量到过回 null */
export const lastMs = (history) => { for (let i = (history?.length || 0) - 1; i >= 0; i--) if (history[i].ms) return history[i].ms; return null; };

/* —— 证书 —— */

export const CERT_DAYS = 14;
export function certText(cert) {
  const n = cert?.daysLeft;
  if (typeof n !== 'number') return { text: '', tone: '' };
  return n < 0 ? { text: t('证书已到期'), tone: 'err' } : { text: t('证书 {n} 天', { n }), tone: n < CERT_DAYS ? 'warn' : '' };
}

/* —— 公网访问 —— */

/** 用哪种方式的名字 */
export const modeName = (m) => ({ off: tc('public-access', '关闭'), quick: t('临时地址'), token: t('Cloudflare 隧道'), manual: t('自有域名') })[m] || '';
/** 状态字与色 @param {any} pa GET /api/admin/public-access @returns {{ text: string, tone: '' | 'ok' | 'warn' | 'bad' }} */
export function accessState(pa) {
  // 隧道由别的程序管着、这里是关：机器其实对外开着，不能写成「未开启」
  if (pa?.managedBy && pa.mode === 'off') return { text: t('外部托管'), tone: '' };
  return ({ running: { text: t('已连通'), tone: 'ok' }, starting: { text: t('启动中'), tone: '' }, error: { text: t('异常'), tone: 'bad' } })[pa?.status] || { text: t('未开启'), tone: '' };
}
export const tunnelMode = (m) => m === 'quick' || m === 'token';
export function programText(pa) {
  const c = pa?.cloudflared;
  return !c ? '' : c.downloading ? t('正在下载 {pct}%', { pct: c.progress || 0 }) : c.available ? ['cloudflared', c.version].filter(Boolean).join(' ') : t('未安装，启用隧道时自动下载');
}

/* —— 出站网络 —— */

const WAY = { auto: () => t('自动检测'), pinned: () => t('由 config.json 指定'), off: () => t('由 config.json 指定'), manual: () => t('由环境变量指定') };
/** 代理地址里可能带着用户名和密码，不往屏幕上写 */
const bare = (p) => String(p || '').replace(/^([a-z0-9]+:\/\/)?[^/@]*@/i, '$1').replace(/\/$/, '');
/**
 * 服务器怎么访问外网。手动指定或关掉代理时 verified 恒为假，不写「未验证」
 * @param {any} n GET /api/net @returns {{ text: string, sub: string, tone: '' | 'ok' | 'bad' }}
 */
export function outText(n) {
  if (!n) return { text: '', sub: '', tone: '' };
  const down = n.mode === 'auto' && !!n.checkedAt && !n.verified;
  return { text: down ? t('无法访问外网') : n.proxy ? t('经代理') : n.checkedAt || n.mode === 'off' ? t('直连') : t('尚未检测'), sub: [bare(n.proxy), WAY[n.mode]?.()].filter(Boolean).join(' · '), tone: down ? 'bad' : n.verified ? 'ok' : '' };
}

/* —— 分享链接 —— */

/** 到期了、次数用完了的，打不开 @param {any} x GET /api/share/list 的一条 */
export function shareState(x, now = Date.now()) {
  if (x.expiresAt && x.expiresAt <= now) return 'expired';
  return x.maxDownloads && (x.downloads || 0) >= x.maxDownloads ? 'spent' : '';
}
