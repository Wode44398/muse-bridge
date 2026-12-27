// 适配层 · Claude Code 运行组件的下载状态。安装包不内嵌它，首次启动由服务器从官方源取；就绪且版本配套时那一行不出现。
// 只给管理员；旧服务器没有这个接口，整行不出。换新版在「高级 › 运行组件」，见 lib/harnessVersion.svelte.js。
import { api } from '../../lib/api.js';
import { me } from '../../lib/state.svelte.js';
import { asked } from '../../lib/latestRead.js';
import { t, tr } from '../../lib/i18n.js';
import { checkLogin } from '../login.js';
import { ready } from './cell.js';

let st = $state.raw(/** @type {any} */ (null)), load = $state(/** @type {'loading' | 'ready' | 'failed'} */ ('loading'));
let watching = 0, timer;
const MB = (n) => Math.round((n || 0) / 1048576);

async function read() {
  if (me.kind !== 'admin') { load = 'ready'; return true; }
  try { st = await asked(api.get('/api/claude-cli')); load = 'ready'; }
  catch (e) { checkLogin(e); if ([401, 403, 404].includes(e?.status)) { st = null; load = 'ready'; } else load = 'failed'; }
  again();
  return load === 'ready';
}
/** 下载、校验中 1.5 秒看一次；没就绪的其余情形 10 秒一次，服务器自己会隔一阵再试 */
function again() {
  clearTimeout(timer);
  if (!watching || !st) return;
  const moving = ['downloading', 'verifying'].includes(st.state) || !!st.progress;
  if (moving || st.state !== 'ready') timer = setTimeout(read, moving ? 1500 : 10_000);
}
const mismatch = () => st?.state === 'ready' && st.source === 'local-mismatch';
const part = () => { const p = st?.progress; return p?.total ? Math.min(1, p.done / p.total) : 0; };
const words = () => (st?.state === 'downloading' ? t('正在下载 · {pct}%', { pct: Math.floor(part() * 100) })
  : st?.state === 'verifying' ? t('正在校验…') : st?.state === 'failed' ? t('安装失败') : st?.state === 'missing' ? t('未检测到')
  : mismatch() ? t('正在使用本机的 {have}', { have: st.version || '?' }) : st?.state === 'ready' ? '' : t('未就绪'));
function why() {
  if (st?.error) return tr(st.error);
  if (mismatch()) return t('需要 {want}，当前使用本机的 {have}，部分功能可能无法正常使用。', { want: st.want || '?', have: st.version || '?' });
  if (st?.state === 'missing') return t('未找到 Claude Code {want}。请在运行 Bridge 服务器的电脑上安装，或在服务器的 config.json 中通过 claudeCliPath 指定路径。', { want: st.want || '' });
  const p = st?.progress;
  if (!p) return '';
  return t('{done} / {total} MB · 来自 {host}', { done: MB(p.done), total: MB(p.total), host: p.host || '' });
}
/** 要下载多大，只在第一次下载时说 */
const size = () => { const p = st?.progress; return p?.packed ? t('首次使用需从官方源下载约 {mb} MB（解压后约 {full} MB），仅需下载一次。', { mb: MB(p.total), full: MB(st.size) }) : ''; };

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'claudeCli',
  load: read,
  open() { watching++; again(); return () => { watching--; if (!watching) clearTimeout(timer); }; },
  cell(key) {
    const has = (v, more) => ready(st || load === 'ready' ? v : undefined, { load: st && load === 'failed' ? 'stale' : load, ...more });
    if (load === 'failed' && !st && key !== 'version') return ready(key === 'show' ? false : null);   // 这一行只在有事时才出，问不到就不出，不让整页都说「读取失败」
    if (key === 'show') return has(!!st && (st.state !== 'ready' || mismatch()));
    if (key === 'state') return st ? has(st.state, { text: words(), tone: ['failed', 'missing'].includes(st.state) ? 'bad' : mismatch() ? 'warn' : undefined, ...(st.progress ? { progress: part() } : {}) }) : has(null);
    if (key === 'why') return has(why());
    if (key === 'size') return has(size());
    if (key === 'retry') return has(!!st?.download && !st.progress && (st.state === 'failed' || mismatch()));
    if (key === 'version') return has(st ? String(st.version || '').replace(/\s.*$/, '') : '');
    return undefined;
  },
  async act(key) { if (key === 'retry') { st = await api.post('/api/claude-cli/retry', {}); again(); } },
};
