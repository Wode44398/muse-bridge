// 成员自己登录的账号：取数、改动、画成账号池。Claude Code、Codex、Antigravity 各造一份，只换用量窗口的写法。
// 键和服主的账号池相同（panels/agent/README.md），所以页头的额度、账号明细、冻结、顺序都是同一套；另多几个：
//   own 能不能登录自己的账号；closed 不能的原因；source / ownToShared / sharedToOwn 用谁的、不可用时怎么办
//   held 有自己的账号，或选着用自己的。服主关掉这项功能以后，靠它还看得到、改得回服务器账号、删得掉（服务端也只留这几样）
import { api } from '../../lib/api.js';
import { busOn } from '../../lib/bus.js';
import { me } from '../../lib/state.svelte.js';
import { layout } from '../../lib/layout.svelte.js';
import { t, tc, tr } from '../../lib/i18n.js';
import { frozenShort, isFrozenNow } from '../../lib/poolFreeze.svelte.js';
import { ready } from '../adapters/cell.js';
import { drawable, itemOf } from './pool.js';
import { createReads } from './reads.svelte.js';

/** 不开放的原因。服主没开放、沙箱没开或用不了、平台做不到，各说各的 */
export const whyClosed = (why) => (WHY[why] || WHY.off)();
const WHY = {
  disabled: () => t('管理员未开放此功能'),
  off: () => t('此服务器未启用成员沙箱，无法保证各成员的账号互不可见'),
  failed: () => t('成员沙箱当前不可用，请联系管理员'),
  unsupported: () => t('此服务器的系统不支持成员沙箱，无法保证各成员的账号互不可见'),
};
export const ownPrivacy = () => t('账号仅供你本人使用，凭据加密保存。管理员在技术上可读取服务器中的文件，并可查看你使用自己账号的总用量，但看不到账号名称与明细。');

/**
 * @param {string} agent
 * @param {{ page: string, sheet: string, usesOf: (a: any) => import('./pool.js').Use[], planOf: (a: any) => { text: string, times: number }, blockOf: (a: any) => any, again?: (a: any) => any, more?: (own: { one: (at: any, get: (a: any) => any) => any, val: (value: any, more?: object) => any, data: () => any, missing: () => boolean }) => Record<string, (at?: any) => any> }} o
 *   page 某个账号那一页，sheet 添加与重新登录的弹层；again 凭据丢了时叫人做什么（缺省是重新登录）；more 这一家另外要的几格，同名的盖过这里的（missing：服务器没有这个接口）
 */
export function createOwnPool(agent, { page, sheet, usesOf, planOf, blockOf, more = () => ({}), again = (a) => ({ short: t('需重新登录'), tone: 'err', act: t('重新登录'), go: { sheet, title: t('重新登录'), arg: a.id } }) }) {
  const R = createReads(['own']);
  let data = $state.raw(/** @type {any} */ (null));
  const put = (r) => { data = r; };
  const load = (force = false) => { if (force) R.outdate('own'); return me.kind === 'user' ? R.read('own', () => api.get('/api/own-accounts?agent=' + agent), put, () => put(null)) : Promise.resolve(true); };
  /** 改动都回最新的一份：写完直接采用，之前发出的读作废 @param {string} path @param {object} body */
  async function post(path, body) {
    const r = await api.post('/api/own-accounts/' + path, { agent, ...body });
    R.outdate('own'); put(r); R.got.own = 'ready';
    return r;
  }
  const state = () => R.load('own', !!data);

  /** @param {any} a @returns {import('./pool.js').PoolAccount} */
  function view(a) {
    const plan = planOf(a), frozen = isFrozenNow(a);
    const b = frozen ? null : a.broken && !a.closed ? { st: 'error', status: t('需重新登录'), tone: 'bad', todo: again(a) } : blockOf(a);
    const inUse = data?.using?.side === 'own' && data.using.account === a.id;   // 当前这个用尽时，会用到的是下一个
    return {
      id: a.id, name: tr(a.label), plan: plan.text, times: plan.times, st: frozen ? 'suspended' : b?.st || (inUse ? 'running' : 'asleep'),
      status: frozen ? frozenShort(a) : b?.status || (inUse ? t('使用中') : t('备用')), ...(b?.tone ? { tone: b.tone } : {}), uses: usesOf(a), todo: b?.todo || null,
    };
  }
  const raws = $derived(data?.accounts || []), list = $derived(raws.map(view));
  const raw = (id) => raws.find((a) => a.id === id);
  const at0 = (at) => raws.findIndex((a) => a.id === at?.arg);
  const val = (value, more) => ready(data ? value : undefined, { load: state(), ...more });
  const one = (at, get) => { const a = raw(at?.arg); return ready(a ? get(a) : undefined, { load: state() }); };
  const P = () => data?.prefs || {};
  /** 现在用的是谁的，写在选择那一行下面 */
  function using() {
    const u = data?.using;
    if (!u) return '';
    if (u.side === 'none') return t('当前无可用账号');
    const now = u.side === 'own' ? t('当前使用「{name}」', { name: tr(u.label) }) : t('当前使用服务器账号');
    return u.moved && u.reason ? `${now} · ${tr(u.reason)}` : now;
  }
  const source = () => P().source || (data?.using?.side === 'own' ? 'own' : 'shared');
  const open = () => !!data?.gate?.ok;
  /** 移除账号的确认里写后果：最后一个、又正选着用自己的，才影响他接着用 */
  function dropText() {
    const gone = t('服务器中保存的登录凭据将一并删除。');
    if (raws.length > 1 || source() !== 'own') return gone;
    return data?.shared?.available ? t('服务器中保存的登录凭据将一并删除。这是最后一个自己的账号，移除后需改用服务器账号才能继续使用。') : t('服务器中保存的登录凭据将一并删除。这是最后一个自己的账号，移除后需重新添加账号才能继续使用。');
  }

  /** @type {Record<string, (at?: import('../manifest/types').At) => any>} */
  const CELLS = {
    own: () => val(open()),
    held: () => val(open() || raws.length > 0 || P().source === 'own'),
    closed: () => val(data && !open() ? whyClosed(data.gate?.why) : ''),
    shut: () => val(data ? !open() : undefined, { text: t('未开放') }),
    choose: () => val(raws.length > 0 || P().source === 'own'),
    source: () => val(source(), { options: [
      { value: 'shared', label: tc('用量来源', '服务器账号'), ...(data?.shared?.available ? {} : { off: t('管理员未提供') }) },
      { value: 'own', label: tc('用量来源', '自己的账号'), ...(!open() ? { off: t('未开放') } : raws.length ? {} : { off: t('暂无账号') }) },
    ] }),
    using: () => val(using()),
    sharedOk: () => val(!!data?.shared?.available),
    ownToShared: () => val(!!P().ownToShared), sharedToOwn: () => val(!!P().sharedToOwn),

    accounts: () => ({ ...ready(list, { load: state() }), ...(data ? {} : { value: undefined }) }),
    list: () => val(list.length),
    count: () => val(list.length, { text: list.length ? t('{n} 个', { n: list.length }) : '' }),
    size: () => ready(!open() && !list.length ? '' : list.length ? t('{n} 个账号', { n: list.length }) : t('暂无自己的账号')),
    routing: () => ready(''),
    many: () => val(open() && list.length > 1),
    few: () => ready(list.length < 2 ? t('至少需要 2 个账号') : ''),
    quota: () => ready(drawable(list)),
    quotaWide: () => ready(layout.side && drawable(list)),
    note: () => ready(list.some((a) => a.uses.some((u) => u.p !== null)) ? t('用量为上次使用时的读数。') : ''),
    terms: () => ready(false), resets: () => ready(false), running: () => ready(0), log: () => ready(0), seamless: () => ready(false), smart: () => ready(false),

    name: (at) => one(at, (a) => tr(a.label)), label: (at) => one(at, (a) => tr(a.label)),
    exists: (at) => ready(R.got.own === 'ready' || raw(at?.arg) ? !!raw(at?.arg) : undefined, { load: state() }),
    idle: (at) => one(at, (a) => open() && !a.active && !isFrozenNow(a) && !a.broken),
    // 只剩一个而它冻着：也要解得开
    thaw: (at) => one(at, (a) => open() && isFrozenNow(a)),
    order: (at) => ready(at0(at) + 1, { text: `${at0(at) + 1} / ${raws.length}` }),
    up: (at) => ready(at0(at) > 0), down: (at) => ready(at0(at) >= 0 && at0(at) < raws.length - 1),
    spare: (at) => one(at, () => true),
    dropText: () => ready(dropText()),
    freeze: (at) => one(at, (a) => ({ frozen: isFrozenNow(a), at: a.frozenAt || 0, until: a.frozenUntil || 0 })),

    auto: () => val(P().autoNext !== false),
    strategy: () => val(P().strategy || 'fill', { options: [{ value: 'fill', label: t('用尽后切换') }, { value: 'primary', label: t('回到首选账号') }] }),
    ...more({ one, val, data: () => data, missing: () => R.got.own === 'none' }),
  };

  const PREF = { source: 'source', ownToShared: 'ownToShared', sharedToOwn: 'sharedToOwn', auto: 'autoNext', strategy: 'strategy' };
  return {
    load, post,
    get data() { return data; },
    has: (key) => Object.hasOwn(CELLS, key),
    cell: (key, at) => CELLS[key](at),
    items: (key) => (key === 'list' ? list.map((a) => itemOf(a, page)) : []),
    /** 页面在场时：别的设备改了、对话里换了账号，总线会说一声 */
    open: () => busOn((e) => { if (e.type === 'own.accounts' && e.agent === agent) load(true); }, { replay: false }),
    send: (key, next, at) => (key === 'freeze' ? post('freeze', { id: at?.arg, frozen: next.frozen, forMs: next.forMs || 0 }) : key === 'label' ? post('update', { id: at?.arg, label: next }) : post('prefs', { [PREF[key]]: next })),
    async act(key, at) {
      const id = at?.arg;
      if (key === 'refresh') { const r = await api.get('/api/own-accounts?agent=' + agent + '&force=1'); R.outdate('own'); put(r); R.got.own = 'ready'; }   // 各账号都读完才回
      else if (key === 'activate') await post('active', { id });
      else if (key === 'moveUp' || key === 'moveDown') await post('move', { id, delta: key === 'moveUp' ? -1 : 1 });
      else if (key === 'delete') { const name = tr(raw(id)?.label || ''); await post('remove', { id }); return { toast: t('已移除「{name}」', { name }) }; }
      return undefined;
    },
  };
}
