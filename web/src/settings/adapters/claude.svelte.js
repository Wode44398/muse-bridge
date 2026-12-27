// 适配层 · Claude Code 的设置注册表（src/config/claude-settings.mjs）。值按身份存服务器，读写走 /api/claude/settings。
// 不经过 claudeSettingsView.js 的 setVal：它吞掉错误，而且先改本地值，写没写成就看不出来了。
import { withTimeout } from '../../lib/adminUserChange.js';
import { api } from '../../lib/api.js';
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { latestRead } from '../../lib/latestRead.js';
import { applyServerClaudeSettings, cs } from '../../lib/claudeSettings.svelte.js';
import { S, changed, errText, label, options, val, visible } from '../../lib/claudeSettingsView.js';
import { fracToPct, pctToFrac } from '../core/convert.js';
import { checkLogin } from '../login.js';
import { ready } from './cell.js';

const URL = '/api/claude/settings';
let load = $state('idle');
let going = null;

const read = latestRead();
/** force：断线恢复、写完核对，要的是此刻之后的，正在路上的那次不算 */
function fetchAll(force = false) {
  if (going && !force) return going;
  if (load !== 'ready') load = 'loading';
  // 请求自己不会超时，一直没有回音的话页上连重试都不出
  const p = read(() => withTimeout(api.get(URL), 30_000), (r) => { if (r?.settings) applyServerClaudeSettings(r.settings); load = 'ready'; return !!r?.settings; }, (e) => { checkLogin(e); load = 'failed'; return false; })
    .finally(() => { if (going === p) going = null; });
  return (going = p);
}
// 有缓存（上次读到的那份）时：读取失败算旧数据，不算没有
const loadState = () => (cs.ok && load === 'failed' ? 'stale' : cs.ok && load === 'idle' ? 'loading' : load);

const toWire = (key, v) => (S[key].type === 'frac' ? pctToFrac(v) : v);

const TYPE = { bool: 'toggle', string: 'text', frac: 'number', int: 'number', enum: 'choice' };
const OWNER = { host: 'server', device: 'device' };
const choices = (key) => options(key).map((o) => ({ value: o.value, label: o.label, ...(o.desc ? { desc: o.desc } : {}), ...(o.disabled ? { off: o.note || t('不可用') } : {}) }));

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'claude', standalone: true,
  load(force) {
    if (me.kind !== 'none') return fetchAll(force);
    load = 'idle';   // 登录失效那一次的读取失败不留给没登录的人看
    return Promise.resolve(true);
  },
  cell(key) {
    const s = S[key];
    if (!s) return undefined;
    const v = val(key);
    return ready(s.type === 'frac' ? fracToPct(v) : v, { load: loadState(), changed: cs.ok && changed(key), ...(s.options ? { options: choices(key) } : {}) });
  },
  describe(key) {
    const s = S[key];
    if (!s) return undefined;
    if (!cs.ok) return { load: load === 'failed' ? 'failed' : 'idle' };
    const base = { label: label(key), owner: OWNER[s.scope] || 'account', def: s.default, ...(s.confirm ? { confirm: true } : {}) };
    if (s.options) return { type: 'choice', ...base };   // 选项跟着身份和此刻的开关变，由 cell() 给
    return { type: TYPE[s.type], ...base, ...(s.type === 'frac' ? { min: 1, max: 100, unit: '%', empty: t('默认') } : {}) };
  },
  // 还没读到时先放行，由 describe() 说明是在等还是读取失败；在这里回「还不知道」就分不出来了
  visible: (key) => (cs.ok ? visible(key) : true),
  send: (key, next) => api.post(URL, { patch: { [key]: toWire(key, next) } }),
  sendAll: (patch) => api.post(URL, { patch: Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, toWire(k, v)])) }),
  apply: (_key, _next, r) => applyServerClaudeSettings(/** @type {any} */ (r)?.settings),
  reset: (key) => api.post(URL, { patch: { [key]: null } }),
  explain: (e) => errText(/** @type {any} */ (e)?.body?.error || /** @type {any} */ (e)?.message || String(e)),
  // 确认文案跟着这一项走：清单和命令面板读的是同一句
  ask(key, next) {
    if (key !== 'allowBypass' || !next) return null;
    return { title: t('允许绕过权限模式？'), danger: true, yes: t('允许'), body: t('跳过所有权限检查，使 Claude 不间断地工作，适用于修复 lint 错误、生成样板代码等任务。允许 Claude 执行任意命令存在风险，可能导致数据丢失、系统损坏或数据泄露（例如提示注入攻击）。') };
  },
};
