// 适配层 · 反馈去向：提交的反馈存在哪、要不要同时发给开发者、同步得怎么样。只要是管理员就能改，不经过服务器管理那道门。
import { api } from '../../lib/api.js';
import { feedbackDest } from '../../lib/distro.js';
import { me } from '../../lib/state.svelte.js';
import { lang, t, tr } from '../../lib/i18n.js';
import { copyOr, reasonOf } from '../state/reason.js';
import { createSource } from '../state/source.svelte.js';
import { whenText } from '../state/serverView.js';
import { ready } from './cell.js';

const up = createSource(() => api.get('/api/feedback/upstream'));
const dest = () => feedbackDest(up.value?.dest, lang());
/** 中文里接西文开头的名字前面空一格 */
const spaced = (s) => (lang() === 'zh' && /^[\x21-\x7e]/.test(s) ? ' ' + s : s);
/** 汇总端没同步成的原因：令牌对不上、中继没部署，都要写明怎么改 */
function pullWhy(v) {
  if (v.reason === 'no-relay' || v.lastPullError === 'no relay') return t('未配置中继地址，无法同步外部反馈。请在 config.json 中设置 feedbackRelay，或设置环境变量 BRIDGE_FEEDBACK_RELAY。');
  if (!v.lastPullError) return '';
  return [v.lastPullError, /^relay 401/.test(v.lastPullError) ? t('收件令牌（config.json 中的 feedbackInbox.token）与中继的 INBOX_TOKEN 不一致。') : /^relay 404/.test(v.lastPullError) ? t('中继尚未部署收件箱，或未配置 INBOX_TOKEN。') : ''].filter(Boolean).join(' · ');
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'feedbackUp',
  load: (force) => (me.kind === 'admin' ? up.read(force) : Promise.resolve(true)),
  cell(key) {
    if (key === 'to') return ready(dest().to);
    if (key === 'toIn') { const s = dest().to; return ready(lang() === 'zh' ? spaced(s) + (/[\x21-\x7e]$/.test(s) ? ' ' : '') : s); }
    if (key === 'public') return ready(dest().public);
    if (key === 'mode') return up.cell((v) => v.mode || 'off', (x) => ({ text: x === 'push' ? t('此服务器与{to}', { to: spaced(dest().to) }) : x === 'inbox' ? t('此服务器 · 汇总端') : t('仅此服务器') }));
    if (key === 'modeNote') return up.cell((v) => (v.mode !== 'inbox' && v.reason === 'no-relay' ? t('未配置中继地址，无法转发') : v.mode !== 'inbox' && v.reason ? t('此实例不转发反馈') : ''));
    if (key === 'push') return up.cell((v) => v.mode === 'push');
    if (key === 'canPush') return up.cell((v) => v.mode !== 'inbox' && !v.reason);
    if (key === 'pushNote') return up.cell((v) => (v.relayHost ? t('发往 {host}', { host: v.relayHost }) : ''));
    if (key === 'inbox') return up.cell((v) => v.mode === 'inbox');
    if (key === 'waiting') return up.cell((v) => (v.mode === 'push' && v.pending ? v.pending : 0), (n) => ({ text: t('{n} 条', { n }), tone: 'warn' }));
    if (key === 'waitingNote') return up.cell((v) => (v.lastError ? t('上次发送失败：{reason}', { reason: tr(v.lastError) }) : t('恢复连接后自动补发')));
    if (key === 'dir') return up.cell((v) => v.libraryDir || null, () => ({ text: '' }));
    if (key === 'dirText') return up.cell((v) => v.libraryDir || null);
    if (key === 'sync') return up.cell((v) => (pullWhy(v) ? 'bad' : v.lastPullOkAt ? 'ok' : 'none'), (x, v) => (x === 'bad' ? { text: t('失败'), tone: 'bad' } : { text: v.lastPullOkAt ? whenText(v.lastPullOkAt) : t('尚未同步') }));
    if (key === 'syncLast') return up.cell((v) => (pullWhy(v) && v.lastPullOkAt ? t('上次成功 {time}', { time: whenText(v.lastPullOkAt) }) : ''));
    if (key === 'syncNote') return up.cell((v) => (v.mode === 'inbox' ? pullWhy(v) : ''));
    if (key === 'pulled') return up.cell((v) => v.pulledTotal || 0, (n) => ({ text: t('{n} 条', { n }) }));
    return undefined;
  },
  send: (_key, next) => api.post('/api/feedback/upstream', { enabled: !!next }),
  apply: (_key, _next, reply) => up.put(reply),
  reread: () => up.read(true),
  explain: (e) => reasonOf(e),
  async act(key) { if (key === 'copyDir') return copyOr(up.value?.libraryDir || ''); },
};
