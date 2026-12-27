// 适配层 · 成员：名单、某个成员、邀请码、开放给其他用户。名单用 lib/serverAdmin 那一份（旧外壳、设备页也用），读的先后由它管。
// 按人的键写成 u.*、额度的几格写成 q.*，arg 是账号 id：登录名能改，id 不变。
import { api } from '../../lib/api.js';
import { invalidResponse, isUncertain } from '../../lib/adminUserChange.js';
import { managedHint } from '../../lib/deployFlags.js';
import { loadUsers, sa } from '../../lib/serverAdmin.svelte.js';
import { serverOnThisMachine } from '../../lib/nativeDesktop.js';
import { me, ui } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { access } from '../state/server.svelte.js';
import { LIMITS, consentText, count, grantable, hot, listed, mergeOwn, money, pageWhy, quotaText, shutBy, shutName, tierName, uid, usedText, withPage } from '../state/membersView.js';
import { adopt, fetchPolicy, policy, postPolicy } from '../state/policy.svelte.js';
import { reasonOf } from '../state/reason.js';
import { whenText } from '../state/serverView.js';
import { ready, refused } from './cell.js';

/** 这个身份进得了服务器管理、成员又没有被平台接管：不是的话，这一份什么都不必问 */
const mine = () => me.kind === 'admin' && (serverOnThisMachine() || !!me.features?.remoteAdmin || !!me.features?.fleet) && !(me.features?.fleet?.controlled || []).includes('members');
const load = () => (!sa.usersAt ? (sa.usersErr ? 'failed' : sa.usersLoading ? 'loading' : 'idle') : sa.usersErr || ui.offline ? 'stale' : 'ready');
export const member = (id) => sa.users.find((u) => uid(u) === id);
const multi = () => !!me.features?.multiUser;
const post = async (path, body) => { const r = await api.post(path, body); if (!r || typeof r !== 'object') throw invalidResponse(); if (r.error) throw refused(r.error); return r; };
/** 做完、没做成都重读：断在半路的请求可能已经写进去了 */
const after = async (run) => { try { return await run(); } finally { await loadUsers({ afterWrite: true }); } };

const pending = () => (sa.usersAt ? sa.users.filter((u) => u.trustPending).map((u) => ({ id: uid(u), name: u.name })) : access.value?.trustPending || []);
const legacy = () => sa.invites.filter((i) => i.legacyFull);
/** 注册关着时发出去的码用不了 */
export const closed = () => multi() && sa.registrationOpen === false;

/** 成员沙箱在用：有命令行的成员也只碰得到自己的文件、进程与网络 */
export const boxed = () => access.value?.box?.state === 'ready';
const FULL = () => (boxed() ? t('完全信任的成员可使用命令行、终端和浏览器。相关进程在其独立沙箱中运行，无法访问其他成员的数据和服务器凭据。')
  : t('完全信任的成员可使用命令行、终端和浏览器，能读取服务器上所有成员的对话、文件以及全部凭据，权限等同管理员。请仅授予你完全信任的人。'));

/* —— 某个成员 —— */

const cell = (value, more) => ({ value, state: 'ok', load: load(), ...more });
/** @type {Record<string, (u: any) => any>} */
const U = {
  name: (u) => cell(u.name),
  id: (u) => (u.id && u.id !== u.name ? cell(u.id) : null),
  // 单人模式下，没标服务账号的登录不了：开关照实写停没停用，旁边另有状态说明
  enabled: (u) => cell(!u.disabled),
  tier: (u) => cell(u.tier === 'user' ? 'user' : 'pro'),
  service: (u) => cell(!!u.service),
  pending: (u) => cell(!!u.trustPending),
  tierText: (u) => cell(u.tier, { text: tierName(u) }),
  stateText: (u) => cell(shutBy(u, multi()), { text: shutName(shutBy(u, multi())) || (u.service ? t('服务账号') : '') }),
  born: (u) => (u.created ? cell(u.created, { text: t('{time} 创建', { time: whenText(u.created, { day: true }) }) }) : null),
  today: (u) => (u.quotaNow ? cell(usedText(u, 'today'), hot(u.quotaNow.today?.costUsd, u.quotaNow.limits?.dayCostUsd) ? { tone: 'warn' } : {}) : null),
  week: (u) => (u.quotaNow ? cell(usedText(u, 'week'), hot(u.quotaNow.week?.costUsd, u.quotaNow.limits?.weekCostUsd) ? { tone: 'warn' } : {}) : null),
  total: (u) => cell(`${count(u.usage?.tokens)} tokens · ${money(u.usage?.costUsd)}`),
  quota: (u) => cell(quotaText(u)),
  custom: (u) => cell(!!u.quota),
  consent: (u) => cell(consentText(u)),
};
/** 成员沙箱里能单独放开的两家：开关的键 → 分页 */
const BOX_AGENT = { boxCodex: 'codex', boxAgy: 'agy' }, NAME = { codex: 'Codex', agy: 'Antigravity' };
let warned = 0;   // 停用沙箱的确认框里写过「几名成员的账号与 Key 会被删除」
const PATH = { enabled: 'disable', tier: 'tier', service: 'service', name: 'rename', page: 'agents' };
/** @param {string} key @param {any} next @param {import('../manifest/types').At | undefined} at */
function bodyOf(key, next, at) {
  if (key === 'enabled') return { disabled: !next };
  if (key === 'tier') return { tier: next, ...(next === 'pro' ? { ack: true } : {}) };   // 确认在 ask() 里问过
  if (key === 'name') return { newName: String(next).trim() };
  if (key === 'page') return { agents: withPage(member(at?.arg)?.agents, String(at?.item), !!next) };
  return { [key]: !!next };
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'members',
  async load(force) {
    if (!mine()) return true;
    // 根页也用它的人数：刚读过的不再读
    const users = !force && sa.usersAt && !sa.usersErr && Date.now() - sa.usersAt < 3000 ? true : loadUsers({ afterWrite: !!force });
    return (await Promise.all([users, access.read(force), policy.read(force)])).every(Boolean);
  },
  cell(key, at) {
    if (key.startsWith('u.') || key.startsWith('q.')) {
      const f = key.slice(2), known = key[0] === 'q' ? LIMITS.includes(f) : f === 'page' || Object.hasOwn(U, f);
      if (!known) return undefined;
      const u = member(at?.arg);
      if (!u) return sa.usersAt ? null : { value: undefined, state: 'ok', load: load() };
      if (key[0] === 'q') return cell(u.quota?.[f] ?? null);
      if (f !== 'page') return U[f](u);
      const a = sa.agentStatus.find((x) => x.id === at?.item), why = pageWhy(a, u);
      return cell(!!a && (u.agents || []).includes(a.id) && grantable(a, u), why && !(a && grantable(a, u)) ? { lock: { by: why } } : {});
    }
    // 个人额度留空时跟着走的默认值；服务账号没有默认额度。还没读到时不写，不能写成「默认不限」
    if (key.startsWith('d.')) {
      const f = key.slice(2), u = member(at?.arg);
      if (!LIMITS.includes(f)) return undefined;
      if (!policy.value?.policy || !u) return ready('');
      const v = u.service ? 0 : policy.value.policy.quota?.[f];
      return ready(v ? t('默认 {value}', { value: v }) : t('默认不限'));
    }
    switch (key) {
      case 'exists': return sa.usersAt ? ready(!!member(at?.arg)) : { value: undefined, state: 'ok', load: load() };
      case 'title': return ready(member(at?.arg)?.name || '');
      case 'quotaTitle': { const name = member(at?.arg)?.name; return ready(name ? t('{name} 的额度', { name }) : ''); }
      case 'summary': return !mine() || !sa.usersAt ? { value: undefined, state: 'ok', load: load() } : cell(sa.users.length, { text: sa.users.length ? t('{n} 人', { n: sa.users.length }) : '' });
      case 'list': return { value: sa.usersAt ? sa.users.length : undefined, state: 'ok', load: load() };
      case 'count': return sa.usersAt ? cell(sa.users.length, { text: multi() ? t('{n} 人', { n: sa.users.length }) : t('{n} 个服务账号', { n: sa.users.filter((u) => u.service).length }) }) : ready('');
      case 'reg': return ready('', { text: !multi() ? t('未启用多用户') : sa.registrationOpen === null ? '' : sa.registrationOpen ? t('邀请码注册') : t('注册已关闭') });
      case 'invites': return { value: sa.usersAt ? sa.invites.length : undefined, state: 'ok', load: load() };
      case 'trustN': return ready(pending().length);
      case 'trustNames': return ready(listed(pending().map((u) => u.name)));
      case 'oldN': return ready(legacy().length);
      case 'multi': return access.cell((v) => !!v.next, (_x, v) => (managedHint(v) ? { text: v.multiUser ? t('已开启') : t('已关闭'), lock: { by: tr(managedHint(v)) } } : {}));
      case 'isolation': return access.cell((v) => v.isolation?.level, (x) => ({ text: ({ L2: t('进程隔离'), L3: t('容器隔离') })[x] || t('逻辑隔离') }));
      case 'isolationSub': return ready(boxed() ? t('成员的进程在各自的沙箱中运行，无法访问其他成员的数据和服务器凭据') : t('完全信任的成员可读取服务器上所有成员的数据与全部凭据，权限等同管理员'));
      case 'box': return access.cell((v) => v.box && (v.box.locked ? v.box.state !== 'off' : !!v.box.enabled), (_x, v) => (!v.box.supported ? { lock: { by: t('仅支持 Linux 服务器') } } : v.box.locked ? { lock: { by: t('由部署环境变量指定') } } : {}));
      // 没启用沙箱、或连着的服务器还没有这一项：不出这一行
      case 'boxCodex': case 'boxAgy': return access.cell((v) => (v.box?.supported && (v.box.locked ? v.box.state !== 'off' : v.box.enabled) ? v.box.agents?.find((a) => a.id === BOX_AGENT[key])?.open ?? null : null));
      case 'boxState': return access.cell((v) => (v.box && v.box.state !== 'off' && v.box.supported ? v.box.state : null), (x) => (x === 'ready' ? { text: t('运行正常') } : { text: t('不可用'), tone: 'warn' }));
      case 'boxWhy': return ready(access.value?.box?.state === 'failed' ? t('{reason}。成员的进程已停止启动。', { reason: tr(access.value.box.reason) }) : '');
      default: return undefined;
    }
  },
  same: (key, now, next) => (key === 'u.name' ? String(now) === String(next || '').trim().toLowerCase() : key.startsWith('q.') ? (now ?? null) === (next === '' ? null : next ?? null) : now === next),
  async send(key, next, at) {
    if (key === 'multi') return api.post('/api/admin/access', { multiUser: !!next });
    if (key === 'box') {
      const r = await api.post('/api/admin/access/box', { enabled: !!next, confirm: !next && warned > 0 });
      // 页面开着期间有成员登录了自己的账号、填了 Key，确认框没提到他们：读回最新人数，请他再确认一次
      if (r?.needConfirm) { await access.read(true); throw refused(t('已有 {n} 名成员保存了自己的账号或 API Key，请重新操作并确认。', { n: r.members })); }
      return r;
    }
    if (BOX_AGENT[key]) return api.post('/api/admin/access/box/agent', { agent: BOX_AGENT[key], open: !!next });
    if (key.startsWith('q.')) return this.sendAll({ [key]: next }, at);
    const f = key.slice(2);
    if (f === 'name' && !String(next || '').trim()) throw refused(t('用户名不能为空'));
    return api.post('/api/admin/user/' + PATH[f], { name: at?.arg, ...bodyOf(f, next, at) });
  },
  // 只有改过的几格。接口收的是整份，没改的以此刻服务器上的为底补上；此刻的读不到就不发
  async sendAll(patch, at) {
    let u;
    try { u = (await api.get('/api/admin/users'))?.users?.find((x) => uid(x) === at?.arg); } catch (e) { throw refused(t('读取当前额度失败，未作更改：{reason}', { reason: reasonOf(e) })); }
    if (!u) throw refused(t('未找到该成员'));
    return api.post('/api/admin/user/quota', { name: at?.arg, quota: mergeOwn(u.quota, Object.fromEntries(Object.entries(patch).map(([k, v]) => [k.slice(2), v]))) });
  },
  apply(key, next, r, at) {
    if (key === 'multi' || key === 'box' || BOX_AGENT[key]) { access.put(r); return; }
    const u = member(at?.arg), f = key.slice(2);
    if (!u) return;
    if (key[0] === 'q') { u.quota = r?.quota ?? null; return; }
    if (f === 'enabled') u.disabled = !next;
    else if (f === 'tier') { u.tier = String(next); u.trustPending = false; }
    else if (f === 'name') u.name = r?.name || String(next).trim();
    else if (f === 'page') { if (Array.isArray(r?.agents)) u.agents = r.agents; else u.agents = withPage(u.agents, String(at?.item), !!next); }
    else u[f] = !!next;
  },
  reread: (key) => (key === 'multi' || key === 'box' || BOX_AGENT[key] ? access.read(true) : loadUsers({ afterWrite: true })),
  explain: (e) => reasonOf(e),
  ask(key, next, at) {
    const u = member(at?.arg), name = u?.name || '';
    if (key === 'multi') return next ? { title: t('启用轻量共享？'), yes: t('启用'), body: t('启用后可发放邀请码，每名成员拥有独立的目录与对话。普通成员之间互不可见；完全信任的成员可读取服务器上所有成员的数据与全部凭据。重启服务器后生效。') }
      : { title: t('停用轻量共享？'), yes: t('停用'), body: t('停用后，除服务账号外，其他成员将无法登录；已有账号与数据保留，重新启用后即可恢复。重启服务器后生效。') };
    if (key === 'box') {
      const n = warned = access.value?.box?.own || 0;
      return next ? { title: t('启用成员沙箱？'), yes: t('启用'), body: t('成员的对话、终端、浏览器与转码进程将在各自的沙箱中运行；自检未通过时，成员的进程不会启动。启用后，成员可以登录并使用自己的账号，可在「注册与默认额度」中逐项关闭。Codex 与 Antigravity 默认向成员开放。重启服务器后生效。') }
        : { title: t('停用成员沙箱？'), yes: t('停用'), danger: n > 0, body: (n ? t('{n} 名成员自行登录的账号，以及保存在自己模型中心的 API Key 将立即删除，且无法恢复。', { n }) + ' ' : '') + t('停用后成员无法使用自己的账号和模型中心，完全信任的成员可读取服务器上所有成员的数据与全部凭据。成员在启用期间的 Codex 对话将无法继续，重新启用后恢复。重启服务器后生效。') };
    }
    if (BOX_AGENT[key]) {
      const agent = NAME[BOX_AGENT[key]];
      return next ? { title: t('向成员开放 {agent}？', { agent }), yes: t('开放'), body: t('所有成员将默认获得 {agent} 分页，可在成员详情中逐人关闭。请先确认服务器所在地区支持该服务。重启服务器后生效。', { agent }) }
        : { title: t('停止向成员开放 {agent}？', { agent }), yes: t('停止开放'), body: t('所有成员将无法使用 {agent}；对话与已登录的账号均保留，重新开放后恢复。重启服务器后生效。', { agent }) };
    }
    if (key === 'u.enabled') return next ? null : { title: t('停用「{name}」？', { name }), yes: t('停用'), body: t('该成员将立即退出登录，运行中的对话将中止，已登记的电脑将断开连接。数据均保留，重新启用后可恢复。') };
    if (key === 'u.tier') return next === 'pro' ? { title: t('将「{name}」升级为完全信任？', { name }), yes: t('授予完全信任'), body: FULL() }
      : { title: t('将「{name}」降级为普通？', { name }), yes: t('降级'), body: t('命令行权限将立即收回：该成员运行中的对话将中止，终端和浏览器将关闭。账号、对话和文件均保留。') };
    // 没开多用户时，取消服务账号等于当场登录不了
    if (key === 'u.service') return next || multi() ? null : { title: t('取消「{name}」的服务账号身份？', { name }), yes: t('取消服务账号'), body: t('此服务器未启用多用户，取消后该账号将立即退出登录且无法再次登录。') };
    if (key === 'u.name') return { title: t('修改「{name}」的用户名？', { name }), yes: t('修改'), body: t('下次登录时需使用新用户名。对话、文件、设备与用量不受影响。') };
    if (key === 'trust') return { title: t('保留「{name}」的完全信任？', { name }), yes: t('保留完全信任'), body: FULL() };
    if (key === 'trustAll') return { title: t('全部确认保留完全信任？'), yes: t('全部确认'), body: t('{names} 将继续拥有命令行权限，可读取服务器上所有成员的数据与全部凭据。如有疑虑，请在成员详情中降级为普通。', { names: listed(pending().map((x) => x.name)) }) };
    if (key === 'revokeOld') return { title: t('作废旧版完全信任邀请码？'), yes: t('全部作废'), danger: true, body: t('这 {n} 个邀请码将无法再用于注册；已用其注册的账号不受影响。', { n: legacy().length }) };
    if (key === 'resetQuota') return { title: t('恢复「{name}」的默认额度？', { name }), yes: t('恢复默认'), body: t('单独设置的额度将清除。') };
    if (key === 'dropInvite' && sa.invites.find((i) => i.code === at?.item)?.setupFor) return { title: t('作废此设置码？'), yes: t('作废'), body: t('作废后，该成员将无法用其设置密码，可由你为其重置密码。') };
    if (key === 'dropInvite') return { title: t('作废此邀请码？'), yes: t('作废'), body: t('作废后，持有者将无法用其注册账号。') };
    return null;
  },
  async act(key, at) {
    const id = at?.arg || '', name = member(id)?.name || '';
    if (key === 'boxCheck') { access.put(await post('/api/admin/access/box/check', {})); return undefined; }
    if (key === 'trust') { await after(() => post('/api/admin/user/trust-ack', { name: id })); return { toast: t('已确认') }; }
    if (key === 'trustAll' || key === 'revokeOld') {
      const list = key === 'trustAll' ? pending().map((u) => () => post('/api/admin/user/trust-ack', { name: u.id })) : legacy().map((i) => () => post('/api/admin/invite/revoke', { code: i.code }));
      let bad = 0;
      await after(async () => { for (const run of list) { try { await run(); } catch { bad++; } } });
      access.read(true);
      if (bad) throw refused(key === 'trustAll' ? t('{n} 个账号确认失败', { n: bad }) : t('{n} 个邀请码作废失败', { n: bad }));
      return { toast: key === 'trustAll' ? t('已确认') : t('已作废') };
    }
    if (key === 'dropInvite') { await after(() => post('/api/admin/invite/revoke', { code: at?.item })); return { toast: t('已作废') }; }
    if (key === 'resetQuota') { await after(() => post('/api/admin/user/quota', { name: id, quota: null })); return { toast: t('已恢复默认额度') }; }
    // 接口不写 mode 就是永久删除，两种都明写
    if (key === 'archive' || key === 'purge') return after(() => remove(id, name, key));
    return undefined;
  },
};

/** 要等他的页面断开、停掉在跑的对话再动目录，可能很久。没有明确回答时以名单为准：人还在就是没删成 */
async function remove(id, name, mode) {
  let r = null;
  try { r = await post('/api/admin/user/delete', { name: id, mode }); }
  catch (e) { if (!isUncertain(e) || !(await loadUsers({ afterWrite: true })) || member(id)) throw e; }
  if (!r) return { toast: t('已删除 {name}，但未收到数据处理结果', { name }) };
  if (r.dataError) return { toast: t('已删除 {name}，但数据处理未完成：{reason}', { name, reason: tr(r.dataError) }) };
  if (r.data === 'pending') return { toast: r.want === 'archive' ? t('已删除 {name}。该用户仍有页面处于打开状态，断开连接后数据将自动归档。', { name }) : t('已删除 {name}。该用户仍有页面处于打开状态，断开连接后数据将自动删除。', { name }) };
  return { toast: r.data === 'archived' ? t('已删除 {name}，数据已归档', { name }) : t('已删除 {name}', { name }) };
}

/* —— 弹层里的表单 —— */

/** @param {{ name: string, password: string, tier: string, service: boolean, agents: string[] | null }} f */
export async function createMember(f) {
  const name = f.name.trim(), taken = () => sa.users.some((u) => u.name === name.toLowerCase()), had = taken();   // 本来就有这个名字的，断在半路时不能当成这次建成了
  try { await after(() => post('/api/admin/user/create', { name, password: f.password, tier: f.tier, ...(f.tier === 'pro' ? { ack: true } : {}), service: f.service || !multi(), ...(f.agents ? { agents: f.agents } : {}) })); }
  catch (e) { if (had || !isUncertain(e) || !taken()) throw e; }
}
/** @param {string} id @param {string} password */
export const resetPassword = (id, password) => after(() => post('/api/admin/user/reset', { name: id, password }));
/**
 * 生成一个邀请码。注册关着时先开放：开关可能刚被别处改过，点的时候现查一次；没说过要开放的不替人开。
 * @param {{ tier: string, days: number, open: boolean }} f @returns {Promise<{ code: string, tier: string, expiresAt: number | null }>}
 */
export async function createInvite({ tier, days, open }) {
  let opened = false;
  return after(async () => {
    const p = await fetchPolicy();
    if (p.multiUser !== false && p.registrationOpen === false) {
      if (!open) throw refused(t('注册当前处于关闭状态'));
      let r;
      try { r = await postPolicy({ register: true }); }
      catch (e) {
        // 没有明确回答：可能已经写进去了，重读后再说
        if (!isUncertain(e)) throw e;
        r = await fetchPolicy().catch(() => null);
        if (!r) throw refused(t('邀请码生成失败，且无法确认注册是否已开放，请在「注册与默认额度」中核对'));
      }
      if (r.error) throw refused(r.error);
      adopt(r);
      opened = r.registrationOpen === true;
      if (!opened) throw refused(t('注册仍处于关闭状态'));
    }
    try {
      const r = await post('/api/admin/invite', { tier, days, ...(tier === 'pro' ? { ack: true } : {}) });
      if (!r.code) throw invalidResponse();
      return { code: r.code, tier: r.tier, expiresAt: r.expiresAt || null };
    } catch (e) { throw opened ? refused(t('注册已开放，但邀请码生成失败：{reason}', { reason: reasonOf(e) })) : e; }
  });
}
