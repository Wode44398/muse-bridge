// i18n-ignore-file（开发专用，不翻译）
// 样例页：每种行、写操作的每种结果、读数据的几种情形各摆一份，给画面检查用。?settings-window&sampler 打开，正式构建里没有它。
// 假的服务器端在内存里：键名带 fail 的回 403，lost 的请求发出去没有回应、也重读不到，slow 的一直不回，改数字的停 1.2 秒。演练脚本经 window.__demo 造情形。
import { SvelteMap } from 'svelte/reactivity';
import { api } from '../../lib/api.js';
import { register, registerExt } from '../adapters/index.js';
import { registerPanel } from '../panels/index.js';
import { ready } from '../adapters/cell.js';
import { extendManifest } from '../context.svelte.js';
import { claude } from '../manifest/make.js';

const now = new SvelteMap(Object.entries({ on: true, off: false, fail: false, lost: false, slow: false, tone: 'b', seg: 'zh', cards: 'x', pct: 60, limit: null, name: '工作电脑', memo: '', key: '', 'dev:p': true, 'dev:q': false, 'dev:b': true, 'dev:fail': true, form: 5, formOn: false, formDay: null, live: 60, tz: 'Asia/Example', seg2: '别处填的', 'page:claude': true, 'page:codex': true, 'page:agy': false }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const at2 = (k, at) => (at?.item ? `${k}:${at.item}` : k);
const OPTS = [{ value: 'a', label: '清脆' }, { value: 'b', label: '水滴', desc: '一行说明' }, { value: 'c', label: '嘀嘀', off: '请先在「安全」中允许' }];

const meters = (a, b, c) => [{ label: '5 小时', value: a }, { label: '本周', value: b, tone: b < .2 ? 'warn' : undefined }, { label: 'Fable', value: c, text: '不限' }];
const move = [{ id: 'up', icon: 'up', label: '上移', act: 'demo.move' }, { id: 'down', icon: 'down', label: '下移', act: 'demo.move' }];
const ACCOUNTS = [{ id: 'a', title: '账号甲', mark: 'claude', tags: ['使用中'], sub: 'Max · 2 个会话运行中', meters: meters(.58, .14, .9), go: { page: 'dev/sub' }, acts: move },
  { id: 'b', title: '名字特别长的一个账号用来看折行', mark: 'claude', tags: ['待同意条款', '已冻结'], meters: meters(1, 1, 1), toggle: 'demo.dev', go: { page: 'dev/sub' }, acts: move }];
/** 演练脚本用来造情形、数次数的 */
window.__demo = { refuse: false, extFail: true, loads: 0, opens: 0, closes: 0, tz: 0, live: [] };

// 读取失败、点了重试才读得到的一份
const sad = new SvelteMap([['ok', false]]);
register({ id: 'sad', load: async (force) => { if (force) { sad.set('ok', 'going'); await wait(500); sad.set('ok', true); } return sad.get('ok') === true; },
  cell: () => (sad.get('ok') === true ? ready(true) : { value: undefined, state: 'ok', load: sad.get('ok') ? 'loading' : 'failed' }), send: async () => ({}) });

// 假的一家扩展：第一次取不到，重试才行。一家带两份适配层
const fake = new SvelteMap([['n', 0]]);
registerExt('fake', async () => { window.__demo.loads++; await wait(200); if (window.__demo.extFail) throw new Error('没取到'); return { default: [
  { id: 'fake', ext: 'fake', load: async () => true, open() { window.__demo.opens++; const id = setInterval(() => fake.set('n', fake.get('n') + 1), 200); return () => { window.__demo.closes++; clearInterval(id); }; }, cell: () => ready(fake.get('n')) },
  { id: 'fakePool', ext: 'fake', load: async () => true, cell: () => ready(true), send: async () => ({}) }] }; });

registerPanel('fake/Draft', 'panel', () => import('./DemoDraft.svelte').then((m) => m.default));
registerPanel('fake/Rename', 'sheet', () => import('./DemoSheet.svelte').then((m) => m.default));
registerPanel('fake/Hero', 'hero', () => import('./DemoHero.svelte').then((m) => m.default));

/* —— 拨测脚本的自检页（run.mjs --selftest）：一页全对，一页故意接错 —— */

const KEY = 'qa-demo', box = new SvelteMap(Object.entries({ on: false, both: true, name: 'x', 'dev:p': true, 'dev:q': false, a: false, b: true, half: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') }));
const put = (k, v) => { box.set(k, v); localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(box))); };
const local = (id, read, write = read) => ({ id, local: true, load: async () => true, cell: (k, at) => { const f = read(at?.item ? `${k}:${at.item}` : k); return box.has(f) || k === 'list' ? ready(box.get(f) ?? 0) : undefined; },
  items: () => [{ id: 'p', title: '甲', toggle: `${id}.dev` }, { id: 'q', title: '乙', toggle: `${id}.dev` }], send: async (k, v, at) => { put(write(at?.item ? `${k}:${at.item}` : k), v); return {}; } });
register(local('qa', (k) => k));
// 「甲」读写都接到了「乙」的键上（复制一行忘了改）；「半边」只写错一头；列表里两项都写到同一项
register(local('qab', (k) => (k === 'a' ? 'b' : k), (k) => ({ a: 'b', half: 'other', 'dev:p': 'dev:q' })[k] || k));
const far = new SvelteMap([['on', false], ['dev:p', true], ['dev:q', true]]);
register({ id: 'qar', load: async () => true, items: () => [{ id: 'p', title: '甲', toggle: 'qar.dev' }, { id: 'q', title: '乙', toggle: 'qar.dev' }], cell: (k, at) => ready(far.get(at?.item ? `${k}:${at.item}` : k) ?? 0),
  send: (k, v, at) => api.post('/api/qa-demo', { ...(at?.item ? { id: at.item } : {}), [k]: v }), apply: (k, v, _r, at) => { far.set(at?.item ? `${k}:${at.item}` : k, v); } });

register({
  id: 'demo', load: async () => !now.get('$dead'),
  cell(key, at) {
    if (key === 'stale') return ready('昨天读到的值', { load: 'stale' });
    if (key === 'staleOn') return ready(true, { load: 'stale' });
    if (key === 'loadingList') return { value: undefined, state: 'ok', load: 'loading' };
    if (key === 'failedList') return { value: undefined, state: 'ok', load: 'failed' };
    if (['devices', 'emptyList', 'agents', 'accounts'].includes(key)) return ready(0);
    if (key === 'lock') return ready(true, { lock: { by: '由平台管理', go: { page: 'dev/sub' } } });
    if (key === 'reading') return { value: undefined, state: 'ok', load: 'loading' };
    if (key === 'down') return ready('正在下载', { progress: 0.4 });
    if (key === 'gone') return null;
    if (key === 'state') return ready('运行中', { tone: 'ok' });
    if (key === 'bad') return ready('未运行', { tone: 'bad' });
    const k = at2(key, at);
    if (!now.has(k)) return undefined;
    return ready(now.get(k), { changed: key === 'pct' && now.get(k) !== 60, ...(key === 'tone' ? { options: OPTS } : {}) });
  },
  items: (key) => (key === 'agents' ? ['claude', 'codex', 'agy'].map((id) => ({ id, title: id, mark: id, toggle: 'demo.page' })) : key === 'accounts' ? ACCOUNTS : key === 'devices' ? [{ id: 'p', title: '折叠屏手机', sub: '2 分钟前在线', toggle: 'demo.dev' }, { id: 'q', title: '平板', sub: '昨天', toggle: 'demo.dev' }, { id: 'fail', title: '改了会失败的一台', toggle: 'demo.dev', acts: [{ id: 'rm', label: '移除', act: 'demo.rm', danger: true, confirm: { title: '移除此设备？', body: '该设备将退出登录。', yes: '移除' } }] }] : []),
  async send(key, v, at) {
    const k = at2(key, at);
    await wait(1200);
    if (/fail/.test(k) || (k === 'page:codex' && window.__demo.refuse)) throw Object.assign(new Error('HTTP 403'), { status: 403, body: { error: '你无权修改此设置' } });
    if (k === 'lost') { now.set('$dead', true); throw new TypeError('Failed to fetch'); }
    if (k === 'slow') await wait(90_000);
    return { v };
  },
  sendAll: async (patch) => { await wait(800); return { patch }; },
  apply: (key, v, _r, at) => { now.set(at2(key, at), v); },
  reset: async () => { await wait(600); return {}; },
  describe: (key) => (key === 'pct' ? { type: 'number', label: '', def: 60 } : null),
  live: (_k, v) => { window.__demo.live.push(v); },
  async act(key) { await wait(900); if (key === 'boom') throw new Error('操作失败的原因'); return { toast: '已完成' }; },
});

const as = (dom) => (type, id, label, more = {}) => ({ type, id: `${dom}.${id}`, label, ...(['action', 'list', 'link'].includes(type) ? {} : { bind: `${dom}.${id}` }), ...more });
const row = (type, id, label, more = {}) => ({ type, id: `demo.${id}`, label, ...(['action', 'list', 'link'].includes(type) ? {} : { bind: `demo.${id}` }), ...more });
extendManifest([
  { id: 'dev/rows', group: 'device', title: '样例', icon: 'general', owner: 'server', sections: [
    { id: 'toggles', title: '开关', rows: [row('toggle', 'on', '改了 1.2 秒后生效'), row('toggle', 'off', '开启前先确认', { danger: true, confirm: { title: '开启此项？', body: '后果写在这里。', yes: '开启', on: [true] } }),
      row('toggle', 'fail', '会被拒绝', { sub: '保存失败，已还原' }), row('toggle', 'lost', '没有回应', { sub: '尚未核实' }), row('toggle', 'slow', '一直不回', { sub: '30 秒后写仍在处理' }), row('toggle', 'lock', '由别处接管'), row('toggle', 'gone', '不该出现')] },
    { id: 'unread', title: '没读到的行', rows: [row('toggle', 'reading', '还在读'), row('choice', 'reading2', '还在读的选择', { bind: 'demo.reading', options: OPTS }), row('toggle', 'sad', '读取失败', { bind: 'sad.on' })] },
    { id: 'choices', title: '选择', rows: [row('choice', 'tone', '提示音'), row('choice', 'seg', '语言', { as: 'segment', options: [{ value: 'zh', label: '简体中文' }, { value: 'en', label: 'English' }] }),
      row('choice', 'cards', '外观', { as: 'cards', options: [{ value: 'x', label: '浅色' }, { value: 'y', label: '深色' }, { value: 'z', label: '跟随系统' }] }),
      row('choice', 'tz', '时区', { options: [{ value: 'UTC', label: 'UTC' }, { value: 'Asia/Tokyo', label: '东京' }] }), row('choice', 'seg2', '分段', { as: 'segment', options: [{ value: 'zh', label: '甲' }, { value: 'en', label: '乙' }] })] },
    { id: 'numbers', title: '数字与文本', rows: [row('number', 'pct', '自动压缩点', { slider: true, min: 10, max: 100, step: 5, unit: '%' }), row('number', 'live', '拖动时露出主页', { slider: true, live: true, min: 0, max: 100, unit: '%' }), row('number', 'limit', '单日轮次上限', { min: 1, max: 500, unit: '轮', empty: '不限' }),
      row('text', 'name', '设备名称', { max: 40 }), row('text', 'memo', '备注', { lines: 3, placeholder: '例如：公司笔记本' }), row('text', 'key', '访问令牌', { secret: true, placeholder: '已保存 · 尾号 4a2f' })] },
    { id: 'does', title: '状态与动作', acts: [{ id: 'r', label: '刷新用量', act: 'demo.refresh' }], rows: [row('status', 'state', '服务器', { copy: true }), row('status', 'down', '隧道程序'), row('status', 'bad', '隧道', { acts: [{ id: 'go', label: '启动', act: 'demo.go' }] }), row('action', 'test', '测试通知', { act: 'demo.test', verb: '发送', busy: '正在发送…', done: '已发送' }), row('action', 'boom', '会失败的动作', { act: 'demo.boom', verb: '试一下' }), row('status', 'boot', '重新启动', { bind: 'demo.state', acts: [{ id: 'restart', label: '重新启动', act: 'restart.ask' }] }),
      row('action', 'del', '删除账号', { act: 'demo.del', danger: true, confirm: { title: '删除账号？', body: '数据将归档，可由管理员恢复。', yes: '删除' } }), row('link', 'to', '子页', { go: { page: 'dev/sub', row: 'demo.form' } }), row('link', 'rename', '重命名', { go: { sheet: 'fake/Rename', title: '重命名设备' } })] },
    { id: 'lists', title: '列表', rows: [row('list', 'devices', '设备', { items: 'demo.devices' })] },
    { id: 'whole', title: '可用分页（整份名单一起提交）', rows: [row('list', 'agents', '可用分页', { items: 'demo.agents', whole: true })] },
    { id: 'pool', title: '账号', rows: [row('list', 'accounts', '账号', { items: 'demo.accounts' })] },
    { id: 'empty', title: '确实为空', rows: [row('list', 'none', '', { items: 'demo.emptyList', empty: '近 7 天没有崩溃记录' })] },
    { id: 'loading', title: '加载中', rows: [row('list', 'load', '', { items: 'demo.loadingList' })] },
    { id: 'failed', title: '读取失败', rows: [row('list', 'dead', '', { items: 'demo.failedList' })] },
    { id: 'stale', title: '旧数据', rows: [row('status', 'stale', '版本'), row('toggle', 'staleOn', '断线时不许改')] },
    { id: 'reg', title: 'Claude Code 注册表', rows: [claude('promptSuggestions'), claude('replyLanguage'), claude('permissionMode'), claude('allowBypass'), claude('compactFrac', { slider: true, step: 5 }), claude('branchPrefix')] },
    { id: 'adv', title: '高级', fold: true, note: '整节一句提示，只用于安全、费用、没配好时怎么配。', rows: [row('status', 'state2', '折起的一行', { bind: 'demo.state' })] },
  ] },
  { id: 'dev/sub', group: 'device', parent: 'dev/rows', title: '整表保存的子页', owner: 'server', save: 'form', sections: [{ id: 'main', rows: [row('number', 'form', '单人并发轮次上限', { min: 1, max: 20, unit: '轮' }), row('number', 'formDay', '单日轮次上限', { min: 1, max: 500, unit: '轮', empty: '不限' }), row('toggle', 'formOn', '邀请码注册', { danger: true, confirm: { title: '开放注册？', body: '任何拿到邀请码的人都能建立账号。', yes: '开放', on: [true] } })] }] },
  { id: 'dev/draft', group: 'device', parent: 'dev/rows', title: '草稿跟着组件走', hero: 'fake/Hero', owner: 'server', tabs: [{ id: 'one', title: '草稿' }, { id: 'two', title: '别的' }],
    sections: [{ id: 'a', tab: 'one', rows: [{ type: 'panel', id: 'demo.draft', panel: 'fake/Draft' }] }, { id: 'b', tab: 'two', rows: [row('status', 'state3', '服务器', { bind: 'demo.state' })] }] },
  { id: 'dev/ext', group: 'device', parent: 'dev/rows', title: '扩展的适配层', owner: 'server', sections: [{ id: 'main', rows: [row('status', 'ext', '计数', { bind: 'fake.n' }), row('toggle', 'extOn', '开关', { bind: 'fakePool.on' })] }] },
  { id: 'dev/qa', group: 'device', parent: 'dev/rows', title: '拨测自检', owner: 'device', tabs: [{ id: 'one', title: '一' }, { id: 'two', title: '二' }], sections: [
    { id: 'a', tab: 'one', rows: [as('qa')('toggle', 'on', '开关'), as('qa')('text', 'name', '名称')] },
    { id: 'b', tab: 'two', rows: [as('qa')('toggle', 'both', '两个方向都问', { confirm: { title: '确定更改？', yes: '更改' } }), as('qa')('list', 'list', '名单', { items: 'qa.list' }), as('qar')('toggle', 'on', '存在服务器上的'), as('qar')('list', 'list', '服务器上的名单', { items: 'qar.list' })] }] },
  { id: 'dev/qa-bad', group: 'device', parent: 'dev/rows', title: '拨测自检（接错的）', owner: 'device', sections: [
    { id: 'a', rows: [as('qab')('toggle', 'a', '读写都接错'), as('qab')('toggle', 'b', '被接错的那一项'), as('qab')('toggle', 'half', '半边'), as('qab')('list', 'list', '名单', { items: 'qab.list' })] }] },
], { 'dev/rows': 'sampler 样例' });
