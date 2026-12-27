// 适配层 · Codex 的设置（/api/codex/settings，一台服务器一份）、成员看到的「管理员设定」、已归档的对话。
// 数存在 lib/codex/settings.svelte.js 的 cx 里，分页和旧外壳看的是同一份；请求在这里发，那边的写法会先改本地值、吞掉错误。
import { api } from '../../../lib/api.js';
import { me } from '../../../lib/state.svelte.js';
import { t } from '../../../lib/i18n.js';
import { adoptArchived, adoptCodexSettings, approvalOf, behavior, cx, dropCodex } from '../../../lib/codex/settings.svelte.js';
import { approvalLabel, approvalOptions, idleOptions, maxRunsOptions, sandboxLabel, sandboxOptions, summaryOptions, summaryValue, verbosityOptions, webSearchOptions } from '../../../lib/codex/settings-logic.js';
import { customized, styleDefaults, styleFields } from '../../../lib/codex/personalization.js';
import { ready } from '../../adapters/cell.js';
import { createReads } from '../../state/reads.svelte.js';
import { whenText } from '../../state/serverView.js';

const URL = '/api/codex/settings';
const R = createReads(['settings', 'archived']);
const readSettings = () => R.read('settings', () => api.get(URL), adoptCodexSettings, dropCodex);
const readArchived = () => R.read('archived', () => api.get('/api/codex/sessions'), adoptArchived);

const have = () => !!(cx.settings || cx.effective);
const L = () => ({ load: R.load('settings', have()) });
/** 管理员的一项。成员、旧服务器没给的回 null，那一行不出 */
const mine = (value, more) => (cx.settings ? ready(value, { ...L(), ...more }) : R.got.settings === 'ready' || R.got.settings === 'none' || cx.effective ? null : { value: undefined, state: 'ok', ...L() });
/** 成员看的有效值 */
const seen = (text) => (cx.effective ? ready(text, { ...L(), text }) : mine(undefined) && { value: undefined, state: 'ok', ...L() });

const at = (who, key) => (v) => ({ approval: { [who]: { [key]: v } } });
const act = (key) => (v) => ({ behavior: { [key]: v } });
const own = (key) => (v) => ({ [key]: v });
const STYLE = styleFields().map((f) => f.key);

/** 键 → 现在的值与选项、改成某个值该交什么 @type {Record<string, { cell: () => any, body: (v: unknown) => object }>} */
const KEYS = {
  approval: { cell: () => mine(approvalOf('admin').approvalPolicy, { options: approvalOptions(cx.choices?.approvals) }), body: at('admin', 'approvalPolicy') },
  sandbox: { cell: () => mine(approvalOf('admin').sandbox, { options: sandboxOptions(cx.choices?.sandboxes) }), body: at('admin', 'sandbox') },
  network: { cell: () => mine(behavior().networkAccess === true), body: act('networkAccess') },
  webSearch: { cell: () => mine(behavior().webSearch || '', { options: webSearchOptions() }), body: act('webSearch') },
  verbosity: { cell: () => mine(behavior().verbosity || '', { options: verbosityOptions() }), body: act('verbosity') },
  // 「自动」存空串，服务器按 auto 下发
  summary: { cell: () => mine(summaryValue(behavior().reasoningSummary), { options: summaryOptions() }), body: act('reasoningSummary') },
  askUser: { cell: () => mine(behavior().askUser !== false), body: act('askUser') },
  askWait: { cell: () => mine(behavior().askWait !== false), body: act('askWait') },
  goals: { cell: () => mine(!!cx.settings?.goalsEnabled), body: own('goalsEnabled') },
  instructions: { cell: () => mine(String(behavior().instructions ?? '')), body: act('instructions') },
  memberApproval: { cell: () => mine(approvalOf('member').approvalPolicy, { options: approvalOptions(cx.choices?.member?.approvals) }), body: at('member', 'approvalPolicy') },
  memberSandbox: { cell: () => mine(approvalOf('member').sandbox, { options: sandboxOptions(cx.choices?.member?.sandboxes) }), body: at('member', 'sandbox') },
  // 服务器收到 20，界面只列到 5；别处设成更大的照样写得出来
  memberRuns: { cell: () => { const n = cx.settings?.memberMaxRuns ?? 1; return mine(n, { options: maxRunsOptions(), text: t('{n} 轮', { n }) }); }, body: own('memberMaxRuns') },
  idle: { cell: () => mine(cx.settings?.idleStopMinutes ?? 60, { options: idleOptions() }), body: own('idleStopMinutes') },
  ...Object.fromEntries(STYLE.map((key) => [key, { cell: () => mine(behavior()[key] || '', { options: styleFields().find((f) => f.key === key)?.opts }), body: act(key) }])),
};

const titleOf = (id) => cx.archived.find((s) => s.id === id)?.title || t('未命名对话');

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'codex', ext: 'codex',
  load: () => (me.kind === 'none' ? Promise.resolve(true) : Promise.all([readSettings(), readArchived()]).then((r) => r.every(Boolean))),
  cell(key) {
    if (Object.hasOwn(KEYS, key)) return KEYS[key].cell();
    if (key === 'styled') return mine(customized(behavior()));
    if (key === 'version') return ready(cx.cli?.version || '');
    if (key === 'myApproval') return seen(approvalLabel(cx.effective?.approvalPolicy));
    if (key === 'mySandbox') return seen(sandboxLabel(cx.effective?.sandbox));
    if (key === 'myRuns') return cx.effective && !cx.effective.maxRuns ? null : seen(t('{n} 轮', { n: cx.effective?.maxRuns }));
    if (key === 'archived') return ready(cx.archivedLoaded ? cx.archived.length : undefined, { load: R.load('archived', cx.archivedLoaded), text: cx.archived.length ? t('{n} 个', { n: cx.archived.length }) : '' });
    return undefined;
  },
  items: (key) => (key === 'archived' ? cx.archived.map((s) => ({ id: s.id, title: s.title || t('未命名对话'), sub: [s.projectName, s.mtime ? whenText(s.mtime, { day: true }) : ''].filter(Boolean).join(' · '),
    acts: [{ id: 'restore', label: t('恢复'), act: 'codex.restore', busy: t('恢复中…') },
      { id: 'delete', label: t('删除'), act: 'codex.remove', busy: t('正在删除…'), danger: true, confirm: { title: t('删除对话「{name}」？', { name: s.title || t('未命名对话') }), body: t('删除后无法恢复。'), yes: t('删除') } }] })) : []),
  send: (key, next) => api.post(URL, KEYS[key].body(next)),
  apply(_key, _next, reply) { R.outdate('settings'); if (!adoptCodexSettings(reply)) readSettings(); },
  reread: () => { R.outdate('settings'); return readSettings(); },
  async act(key, at) {
    if (key === 'resetStyle') { const r = await api.post(URL, { behavior: styleDefaults() }); R.outdate('settings'); if (!adoptCodexSettings(r)) await readSettings(); return undefined; }
    const id = at?.item;
    if (key !== 'restore' && key !== 'remove') return undefined;
    const name = titleOf(id);
    if (key === 'restore') await api.post('/api/codex/thread/unarchive', { session: id }); else await api.post('/api/codex/session/delete', { id });
    R.outdate('archived'); cx.archived = cx.archived.filter((s) => s.id !== id);
    readArchived();
    return { toast: key === 'restore' ? t('已恢复「{name}」', { name }) : t('已删除「{name}」', { name }) };
  },
};
