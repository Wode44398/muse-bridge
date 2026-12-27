// 适配层 · 注册与默认额度。读写都不经过服务器管理那道门，关着远程管理时也能用。
import { askLend, costNote } from '../../lib/me.js';
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { LIMITS, policyPatch } from '../state/membersView.js';
import { adopt, fetchPolicy, policy, postPolicy } from '../state/policy.svelte.js';
import { access } from '../state/server.svelte.js';
import { reasonOf } from '../state/reason.js';
import { ready } from './cell.js';

const CAPS = ['maxUserTurns', 'maxParallelPerUser', 'maxRoutinesPerUser'], FEATS = ['fast', 'ultracode', 'ctx1m', 'media', 'video', 'ownAccounts', 'ownChatgpt', 'ownGoogle', 'ownKeys', 'hostSubscription', 'hostChatgpt', 'hostAgy'];
/** 浏览器列得出的时区。UTC 不在里面，服务器却常用它 */
const zones = (() => { let list = []; try { list = Intl.supportedValuesOf('timeZone'); } catch {} return [...new Set(['UTC', ...list])]; })();
/** 四百多项按字母排，现在用的、此设备所在的先列，打开就看得见 @param {string | null} now */
const zonesFor = (now) => [...new Set([now, Intl.DateTimeFormat().resolvedOptions().timeZone, ...zones])].filter(Boolean).map((z) => ({ value: z, label: z }));
const isNumber = (key) => LIMITS.includes(key) || CAPS.includes(key);
const valueOf = (p, key) => (LIMITS.includes(key) ? p.quota?.[key] || null : CAPS.includes(key) ? p[key] || null : key === 'timezone' ? p.timezone || null : key === 'register' ? !!p.register : FEATS.includes(key) ? !!p.member?.[key] : undefined);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'policy',
  load: (force) => (me.kind === 'admin' ? Promise.all([policy.read(force), ...(me.features?.multiUser ? [access.read(force)] : [])]).then((all) => all.every(Boolean)) : Promise.resolve(true)),
  cell(key) {
    if (key === 'costNote') return ready(costNote());
    // 登录自己的账号默认就开着，但隔不开成员的服务器上不起作用：他们登录的账号会被有命令行的成员读走
    if (key === 'loginNote') { const st = access.value?.box?.state; return ready(!st || st === 'ready' ? '' : st === 'failed' ? t('成员沙箱当前不可用，成员暂时无法登录自己的账号。') : t('启用成员沙箱后，成员才能登录自己的账号。')); }
    if (key === 'set') return policy.cell((v) => (me.features?.multiUser ? [...LIMITS, ...CAPS] : ['maxUserTurns']).filter((k) => valueOf(v.policy, k)).length, (n) => ({ text: n ? t('已设 {n} 项', { n }) : t('不限') }));
    if (key !== 'timezone' && key !== 'register' && !isNumber(key) && !FEATS.includes(key)) return undefined;
    if (policy.value === undefined) return { value: undefined, state: 'ok', load: policy.load };
    if (policy.value === null) return null;
    if (['ownAccounts', 'ownChatgpt', 'ownGoogle', 'ownKeys', 'hostSubscription', 'hostChatgpt', 'hostAgy'].includes(key) && policy.value.policy.member?.[key] === undefined) return null;   // 旧服务器没有这一项
    // 开着沙箱时成员只能用自己的 Antigravity 账号，这一项不起作用
    if (key === 'hostAgy' && !['off', 'unsupported', undefined].includes(access.value?.box?.state)) return { value: false, state: 'ok', load: policy.load, lock: { by: t('成员沙箱已启用，成员只能使用自己的账号') } };
    const value = valueOf(policy.value.policy, key);
    return { value, state: 'ok', load: policy.load, ...(key === 'timezone' ? { options: zonesFor(/** @type {string} */ (value)) } : {}) };
  },
  same: (key, now, next) => (isNumber(key) ? (Number(now) || 0) === (Number(next) || 0) : now === next),
  send: (key, next) => postPolicy(key === 'register' ? { register: !!next } : FEATS.includes(key) ? { member: { [key]: !!next } } : policyPatch(policy.value?.policy, { [key]: next })),
  // 只交改过的几格。默认额度在服务器上是整份替换，没改的几格以此刻的为底补上；此刻的读不到就不发，免得把别人刚改的盖掉
  async sendAll(patch) {
    let now;
    try { now = await fetchPolicy(); } catch (e) { throw Object.assign(new Error(t('读取当前额度失败，未作更改：{reason}', { reason: reasonOf(e) })), { rejected: true }); }
    return postPolicy(policyPatch(now.policy, patch));
  },
  apply: (_key, _next, reply) => adopt(reply),
  reread: () => policy.read(true),
  explain: (e) => reasonOf(e),
  ask(key, next) {
    const off = t('已登录的账号将停止使用，但不会删除；选用自己账号的成员需改用服务器账号才能继续对话。');
    if (key === 'ownAccounts') return next ? { title: t('允许成员登录自己的 Claude 账号？'), yes: t('允许'), body: t('成员可登录自己的 Claude 订阅账号。凭据加密保存在此服务器，仅在该成员的沙箱中使用；你只能看到其自己账号的总用量。请先确认 Anthropic 的服务条款允许这种使用方式。') }
      : { title: t('不再允许成员登录自己的 Claude 账号？'), yes: t('停用'), body: off };
    if (key === 'ownChatgpt') return next ? { title: t('允许成员登录自己的 ChatGPT 账号？'), yes: t('允许'), body: t('成员可登录自己的 ChatGPT 账号并在 Codex 中使用。凭据加密保存在此服务器，仅在该成员的沙箱中使用；你只能看到其自己账号的总用量。请先确认 OpenAI 的服务条款允许这种使用方式。') }
      : { title: t('不再允许成员登录自己的 ChatGPT 账号？'), yes: t('停用'), body: t('已登录的账号将停止使用，但不会删除；使用该账号的成员需改用自己的 API Key 或服务器账号才能继续对话。') };
    if (key === 'ownGoogle') return next ? { title: t('允许成员登录自己的 Google 账号？'), yes: t('允许'), body: t('成员可登录自己的 Google 账号并在 Antigravity 中使用。凭据加密保存在此服务器，仅由该成员沙箱中的 Antigravity 官方程序使用；你只能看到其自己账号的总用量。') }
      : { title: t('不再允许成员登录自己的 Google 账号？'), yes: t('停用'), body: t('已登录的账号将停止使用，但不会删除；使用该账号的成员需改用自己的 API Key 才能继续对话。') };
    if (key === 'hostSubscription') return askLend(!!next);
    if (key === 'hostChatgpt') return askLend(!!next, 'chatgpt');
    if (key === 'hostAgy') return askLend(!!next, 'agy');
    if (key === 'ownKeys') {
      const n = policy.value?.ownKeyMembers || 0;
      return next ? null : { title: t('不再允许成员使用自己的 API Key？'), yes: t('停用'), body: n ? t('{n} 名成员已填写 API Key。停用后这些 Key 不会删除，但会立即停止使用；重新启用后恢复。', { n }) : t('目前没有成员填写 API Key。') };
    }
    if (key !== 'recommend') return null;
    // 给程序用的账号没标服务账号的话，也会按成员限额
    return { title: t('应用推荐额度？'), yes: t('应用推荐值'), body: t('默认额度、全局与单人并发上限、单人定时任务上限及成员高消耗功能将改为推荐值。已单独为用户设置的额度不受影响。') + ' '
      + t('供程序使用的账号请先在「成员」页面设为服务账号，否则将受成员额度限制。') };
  },
  async act(key) {
    if (key !== 'recommend') return undefined;
    try { const r = await postPolicy({ preset: 'recommended' }); if (r.error) throw Object.assign(new Error(r.error), { rejected: true }); adopt(r); } catch (e) { policy.read(true); throw e; }
    return { toast: t('已应用推荐值') };
  },
};
