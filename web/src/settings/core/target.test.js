import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLoc, parseLoc } from './loc.js';
import { adminAlias, aliasOf, land, locState, toOld } from './target.js';
import { ADMIN, NAMES } from '../manifest/aliases.js';
import { PAGES } from '../manifest/index.js';
import OLD from '../manifest/old.js';
import { envOf, makeCx, WHO } from '../testkit.js';

const PROBES = ['serverAdmin', 'policy', 'claudePool', 'extensions', 'hub', 'collab'];
// 什么都看得见的人：手机和桌面的能力都给上，条件里要看的数据都有
const CAPS = ['android.phoneControl', 'desktop.localPc', 'desktop.shortcuts'];
const FULL = envOf(makeCx({ on: 'web', probes: PROBES, caps: CAPS, read: (ref) => (ref.startsWith('agents.need.') ? '' : true) }));
const guest = envOf(makeCx({ who: ['guest'], agents: [] , off: ['feedback'] }));
const go = (env, name, nav) => { const r = land(env, aliasOf(env, name, nav)); return r.loc ? formatLoc(r.loc) : ''; };
/** 把某几页藏起来，看退到哪 */
const hide = (env, ...ids) => ({ ...env, page: (id) => { const p = env.page(id); return p && ids.includes(id) ? { ...p, when: [{ cap: 'nope' }] } : p; } });

// 旧名字 | 新位置 | 看不到时。'' 是根页，'—' 是一直看得到
const TABLE = [
  ['', '', '—'], ['root', '', '—'], ['overview', '', '—'],
  ['account', 'me/account', '—'],
  ['page-grants', 'me/grants', 'me/account'], ['grants', 'me/grants', 'me/account'],
  ['devices', 'me/devices', ''],
  ['claude', 'agents/claude', ''], ['agents', 'agents/claude', ''], ['ag-claude', 'agents/claude', ''],
  ['dispatch', 'agents/claude/dispatch', 'agents/claude'], ['cl-dispatch', 'agents/claude/dispatch', 'agents/claude'], ['ag-claude#dispatch', 'agents/claude/dispatch', 'agents/claude'],
  ['ag-codex', 'agents/codex', ''],
  ['agy', 'agents/agy', ''], ['ag-agy', 'agents/agy', ''],
  ['ag-dimensio', 'agents/dimensio', ''],
  ['dm-dispatch', 'agents/dimensio/dispatch', 'agents/dimensio'], ['dimensio-dispatch', 'agents/dimensio/dispatch', 'agents/dimensio'], ['ag-dimensio#dispatch', 'agents/dimensio/dispatch', 'agents/dimensio'],
  ...['studio', 'ag-studio', 'media', 'gemini', 'ag-gemini', 'vertex'].map((k) => [k, 'agents/studio', '']),
  ['plg-hello', 'plugins/panel:hello', ''],
  ['collab', 'shared/collab', ''], ['collab:hints', 'shared/collab', ''],
  ['collab:sp:c# 项目:甲', 'shared/collab-space:c%23%20%E9%A1%B9%E7%9B%AE%3A%E7%94%B2', 'shared/collab'],
  ['collab#sp:c# 项目:甲', 'shared/collab-space:c%23%20%E9%A1%B9%E7%9B%AE%3A%E7%94%B2', 'shared/collab'],
  ['collab:hint:codex', 'shared/collab-hint:codex', 'shared/collab'], ['collab#hint:codex', 'shared/collab-hint:codex', 'shared/collab'],
  ['collab:lim:maxLive:*', 'shared/collab@collab.maxLive', ''],
  ['collab:lim:maxDepth:d:/a:b', 'shared/collab-space:d%3A%2Fa%3Ab@space.maxDepth', 'shared/collab'],
  ...['model-hub', 'modelhub', 'models', 'providers', 'cproviders'].map((k) => [k, 'shared/models', '']),
  ['agentapi', 'shared/access', ''], ['agent-api', 'shared/access', ''],
  ['appearance', 'device/look', '—'], ['wallpaper', 'device/look@wallpaper', '—'],
  ['flux', 'device/flux', 'device/look'],
  ['home', 'device/home', 'device/look'], ['home-layout', 'device/home', 'device/look'],
  ['general', 'device/general', '—'], ['language', 'device/general@general.lang', '—'],
  ['notify', 'device/notify', '—'], ['notifications', 'device/notify', '—'],
  ['shortcuts', 'device/keys', 'device/general'],
  ['connection', 'device/server', '—'], ['connect', 'device/server', '—'],
  ['connect#changelog', 'tail/changelog', 'tail/about'],
  ['localpc', 'device/control', 'me/devices'], ['phone', 'device/control', ''],
  ['about', 'tail/about', '—'],
  ['feedback', 'tail/feedback', ''], ['help', 'tail/feedback', ''],
  ['srv-members', 'server/members', ''], ['members', 'server/members', ''],
  ['policy', 'server/policy', ''],
  ...['srv-folder', 'folder', 'vault', 'workspace'].map((k) => [k, 'server/files', '']),
];

test('每个旧名字落在哪，看不到时退到哪', () => {
  for (const [name, to, miss] of TABLE) {
    assert.equal(go(FULL, name), to, `「${name}」`);
    if (miss !== '—') assert.equal(go(hide(FULL, parseLoc(to).page), name), miss, `「${name}」看不到时`);
  }
  assert.deepEqual(Object.keys(NAMES).filter((k) => !TABLE.some((r) => r[0] === k)), [], '别名表里有、这张对照里没有');
});

test('extensions 看 extensionsNav 里写了什么', () => {
  const T = [
    [{ id: 'a:b', type: 'module' }, 'plugins/detail:a%3Ab', 'plugins/manage'],
    [{ type: 'module' }, 'plugins/manage', 'shared/skills'],
    [{ type: 'module', section: 'pages' }, 'plugins/manage@pages', 'shared/skills'],
    [{ type: 'skill' }, 'shared/skills#skill', ''], [{ type: 'connector' }, 'shared/skills#connector', ''], [{ type: 'plugin' }, 'shared/skills#plugin', ''],
    [{}, 'shared/skills', ''], [undefined, 'shared/skills', ''], [{ type: null, id: null, section: null }, 'shared/skills', ''],
  ];
  for (const [nav, to, miss] of T) {
    assert.equal(go(FULL, 'extensions', nav), to, JSON.stringify(nav));
    assert.equal(go(hide(FULL, parseLoc(to).page), 'extensions', nav), miss, JSON.stringify(nav) + ' 看不到时');
  }
});

test('openServerAdmin(页, 节)', () => {
  const T = [
    [['overview'], 'server/overview', ''], [[], 'server/overview', ''], [['不认识的'], 'server/overview', ''],
    [['active'], 'server/activity#active', 'server/overview'], [['sessions'], 'server/activity#sessions', 'server/overview'],
    [['routines'], 'server/activity#routines', 'server/overview'], [['media'], 'server/activity#media', 'server/overview'],
    [['users'], 'server/members', 'server/overview'], [['policy'], 'server/policy', 'server/overview'],
    [['accounts'], 'agents/claude/accounts', 'agents/claude'],
    [['devices'], 'server/devices', 'server/overview'],
    [['control'], 'server/health', 'server/overview'], [['control', 'public'], 'server/network', 'server/overview'], [['control', 'lines'], 'server/network@lines', 'server/overview'],
    [['control', '没有的节'], 'server/health', 'server/overview'],
  ];
  for (const [args, to, miss] of T) {
    const at = (env) => { const r = land(env, adminAlias(...args)); return r.loc ? formatLoc(r.loc) : ''; };
    assert.equal(at(FULL), to, args.join('/'));
    assert.equal(at(hide(FULL, parseLoc(to).page)), miss, args.join('/') + ' 看不到时');
  }
  assert.deepEqual(Object.keys(ADMIN).filter((k) => !T.some((r) => r[0].join('/') === k)), []);
});

test('同一个旧名字，不同身份去处不同', () => {
  assert.equal(go(guest, 'account'), 'me/login');
  assert.equal(go(guest, 'claude'), '');
  const member = envOf(makeCx({ who: ['member'], probes: [] }));
  assert.equal(go(member, 'folder'), 'me/account', '成员');
  assert.equal(go(guest, 'folder'), '', '没登录的连账户页也没有');
  assert.equal(go(envOf(makeCx({ probes: [] })), 'folder'), '', '管理员进不了服务器管理时到根页');
});

test('新地址直接用；到不了时退到最近一个看得见的上级；不认识的到根页', () => {
  assert.equal(go(FULL, 'device/notify@notify.sound'), 'device/notify@notify.sound');
  assert.equal(go(FULL, 'me/account#usage'), 'me/account#usage');
  const cx = makeCx({ probes: ['policy'] }), noRemote = envOf(cx, PAGES.map(({ legacy, ...p }) => p));
  assert.equal(go(noRemote, 'server/line:x'), 'server/overview');
  assert.equal(go(noRemote, 'server/logs'), 'server/health');
  const unmoved = envOf(cx, PAGES.map((p) => (p.group === 'server' ? { ...p, legacy: /** @type {const} */ (true) } : p)));
  assert.equal(go(unmoved, 'server/health'), '', '没搬时点开是服务器管理：进不去就当没有，不叠一个只会报错的页');
  assert.equal(go(guest, 'server/line:x'), '');
  assert.equal(go(FULL, 'me/device'), 'me/devices', '带参数的页没给参数');
  for (const s of ['device/nothing', '乱写', 'cl-pool', 'acct:1', 'cx:pool', 'collab:sp:', 'plg-', 'constructor', '__proto__']) assert.equal(go(FULL, s), '', s);
});

test('条件还不知道时停在那一页等，知道不成立了再退', () => {
  const env = (probe) => { const cx = makeCx(); return envOf({ ...cx, probe: () => probe }); };
  assert.deepEqual(land(env(undefined), aliasOf(env(undefined), 'model-hub')), { loc: { page: 'shared/models' }, wait: true, failed: false });
  assert.deepEqual(land(env(false), aliasOf(env(false), 'model-hub')), { loc: null, wait: false, failed: false });
  const early = envOf({ ...makeCx(), who: undefined });
  assert.equal(land(early, aliasOf(early, 'account')).wait, true);
});

test('带参数的页要看对象在不在；没搬的页由旧版自己判断', () => {
  const page = { id: 'x/item', group: 'me', parent: 'me/devices', title: 'x', arg: { title: 'x.name', exists: 'x.has' }, sections: [] };
  const env = (has) => envOf(makeCx({ read: (r, at) => (r === 'x.has' && at.arg === '1' ? has : undefined) }), [...PAGES, page], { old: { ...OLD, 'x/item': 'devices' } });
  assert.equal(locState(env(true), { page: 'x/item', arg: '1' }), true);
  assert.equal(locState(env(undefined), { page: 'x/item', arg: '1' }), undefined);
  assert.equal(go(env(false), 'x/item:1'), 'me/devices');
  assert.equal(locState(FULL, { page: 'me/device', arg: '没有的' }), true);
});

test('对象读取失败：停在目标页，不当成对象没了退到上级', () => {
  const page = { id: 'x/item', group: 'me', parent: 'me/devices', title: 'x', arg: { title: 'x.name', exists: 'x.has' }, sections: [] };
  const env = envOf(makeCx({ failed: (what) => what === 'x.has' }), [...PAGES, page], { old: { ...OLD, 'x/item': 'devices' } });
  assert.deepEqual(land(env, aliasOf(env, 'x/item:1')), { loc: { page: 'x/item', arg: '1' }, wait: true, failed: true });
  assert.equal(locState(env, { page: 'x/item', arg: '1' }), undefined);
});

test('没搬、旧版那一端又没有的页先不列', () => {
  // 用造出来的页：真的页搬完就没有 legacy 了
  const page = (id) => ({ id, group: 'device', title: 'x', legacy: true, sections: [] }), all = [...PAGES, page('x/none'), page('x/half')], old = { ...OLD, 'x/none': null, 'x/half': { desktop: null, other: 'x' } };
  const on = (p) => envOf(makeCx({ on: p, probes: PROBES }), all, { old });
  assert.equal(locState(on('web'), { page: 'x/none' }), false);
  assert.equal(locState(on('desktop'), { page: 'x/half' }), false);
  assert.equal(locState(on('android'), { page: 'x/half' }), true);
});

test('只写了行没写标签时补上标签', () => {
  const page = { id: 'x/tabs', group: 'me', title: 'x', tabs: [{ id: 'a', title: 'a' }, { id: 'b', title: 'b' }],
    sections: [{ id: 'one', tab: 'a', rows: [] }, { id: 'two', tab: 'b', rows: [{ type: 'panel', id: 'x.panel', panel: 'P', find: [{ row: 'x.inner', label: 'i' }] }] }] };
  const env = envOf(makeCx(), [page]);
  assert.equal(go(env, 'x/tabs@x.inner'), 'x/tabs#b@x.inner');
  assert.equal(go(env, 'x/tabs@two'), 'x/tabs#b@two');
  assert.equal(go(env, 'x/tabs#a@x.inner'), 'x/tabs#a@x.inner', '写明了的不动');
});

test('新地址换回旧分区名', () => {
  const desk = envOf(makeCx({ on: 'desktop' }));
  const T = [['device/notify@notify.sound', 'notify'], ['shared/collab-space:c%23%3A%E7%94%B2', 'collab:sp:c#:甲'], ['plugins/panel:hello', 'plg-hello'], ['plugins/detail:hello', 'ext:module/hello'],
    ['plugins/detail', 'ext:module'], ['plugins/panel', null], ['shared/collab-space:$&', 'collab:sp:$&'], ['server/activity#media', 'admin:media'], ['server/activity#active', 'admin:active'], ['server/line:x', 'admin:control/lines'],
    ['shared/skills#connector', 'ext:connector'], ['me/shares', null], ['server/data', null], ['device/control', 'phone'], ['tail/get', 'about']];
  for (const [s, old] of T) assert.equal(toOld(FULL, parseLoc(s)), old, s);
  assert.equal(toOld(desk, { page: 'device/control' }), 'devices');
  assert.equal(toOld(desk, { page: 'server/files' }), null);
});

test('新地址换成旧名字，再从旧名字换回来，落在同一页或它的上级', () => {
  for (const [who, cx] of Object.entries(WHO)) {
    const env = envOf(cx);
    for (const p of PAGES) {
      const loc = { page: p.id, ...(p.arg ? { arg: 'x' } : {}) };
      const old = toOld(env, loc);
      if (old === null || locState(env, loc) !== true) continue;
      const [kind, rest] = [old.split(':')[0], old.slice(old.indexOf(':') + 1).split('/')];
      const back = kind === 'admin' ? adminAlias(...rest) : kind === 'ext' ? aliasOf(env, 'extensions', { type: rest[0], id: rest[1] }) : aliasOf(env, old);
      const hit = land(env, back).loc;
      const up = []; for (let q = p; q; q = env.page(q.parent)) up.push(q.id);
      // 旧版里几页挤在一起的，名字只指得到其中一页
      const SHARED = { 'device/update': 'device/server', 'device/local-server': 'device/server', 'device/control': 'me/devices', 'tail/get': cx.on === 'desktop' ? 'device/server' : 'tail/about',
        'server/feedback': 'tail/feedback', 'server/logs': 'server/health', 'server/dist': 'server/health' };
      assert.ok(hit && (up.includes(hit.page) || SHARED[p.id] === hit.page), `${who}：${p.id} → ${old} → ${hit?.page}`);
    }
  }
});
