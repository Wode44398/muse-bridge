// 统一的「打开某家某会话」（lib/collab/open.js）：四家各走各的数据层、先切会话再换页、没开放的提示、
// 从主页通览的一行打开时登记「收回落点」、独立分页窗口转给对应的窗口。
// open.js 用原件；它依赖的全局状态、转场引擎、各家数据层、协作 store 换成桩（记下调用的先后）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const SVELTE = pathToFileURL(join(svelteRoot, 'src', 'index-client.js')).href;

const STUBS = {
  // 全局状态：log 记下各桩被调的先后
  'state.svelte.js': `export const log = [];
export const ui = { screen: 'home', settingsOpen: true, routinesOpen: true, loginOpen: true, hxOpenSession: null };
export const session = { id: 'old-claude' };
export const off = new Set();
export const screenOn = (s) => !off.has(s);`,
  'staleGuard.js': `export const ctl = { stale: false };
export const recoverStaleChunk = () => ctl.stale;`,
  'toast.svelte.js': `import { log } from './state.svelte.js';
export const showToast = (text, kind) => { log.push(['toast', text, kind]); };`,
  'i18n.js': `export const t = (s) => s;`,
  'windowPage.svelte.js': `import { log } from './state.svelte.js';
export const win = { page: '', desktop: false };
export let WINDOW_PAGE = '';
export const setWindowPage = (p) => { WINDOW_PAGE = p; };
export const isPageWindow = () => !!WINDOW_PAGE;
export const hasDesktopPageWindows = () => win.desktop;
export const routeToPageWindow = async (o) => { log.push(['route', o]); };`,
  // 转场引擎：goto 记下那一刻各页开着哪条会话（验证「先切会话再换页」），然后真的换页
  'pageMorph.js': `import { log, ui, session } from './state.svelte.js';
export const returns = new Map();
export const peek = { agy: () => '', codex: () => '' };
export function goto(key, opts = {}) {
  log.push(['goto', key, { from: opts.from || null, radius: opts.radius ?? null }, { claude: session.id, agy: peek.agy(), codex: peek.codex(), hx: ui.hxOpenSession }]);
  returns.delete(key);
  ui.screen = key;
  return Promise.resolve();
}
export function setReturnTo(key, fn) { if (fn) returns.set(key, fn); else returns.delete(key); }`,
  'chat.svelte.js': `import { log, session } from './state.svelte.js';
export const ctl = { delay: 0 };
export async function openSession(id) {
  log.push(['claude.openSession', id]);
  if (ctl.delay) await new Promise((r) => setTimeout(r, ctl.delay));
  session.id = id;
}`,
  'agy/store.svelte.js': `import { log } from '../state.svelte.js';
import { peek } from '../pageMorph.js';
export const agy = { sessionId: 'old-agy' };
peek.agy = () => agy.sessionId;
export async function openAgySession(id) { log.push(['agy.openAgySession', id]); agy.sessionId = id; await new Promise((r) => setTimeout(r, 400)); }`,
  'codex/store.svelte.js': `import { log } from '../state.svelte.js';
import { peek } from '../pageMorph.js';
export const codex = { sessionId: 'old-codex' };
peek.codex = () => codex.sessionId;
export async function openThread(id) { log.push(['codex.openThread', id]); codex.sessionId = id; await new Promise((r) => setTimeout(r, 400)); }`,
  'collab/hub.svelte.js': `import { log } from '../state.svelte.js';
export const ctl = { view: { spaces: [], groups: {}, sess: {}, _alias: {} } };
export const collabView = () => ctl.view;
export const noteViewed = (sid) => { log.push(['noteViewed', sid]); };
let cur = null;
export const openings = [];   // 「正在打开」每次变成了什么
export const opening = () => cur;
export const setOpening = (v) => { cur = v ? { agent: v.agent, sessionId: v.sessionId, sid: v.sid } : null; openings.push(cur); };`,
};

// 起一份桩目录。omit = 不放的文件（模拟那一块分块取不到）；over = 换掉的桩
const dirs = [];
function build({ omit = [], over = {} } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'collab-open-'));
  dirs.push(d);
  writeFileSync(join(d, 'package.json'), '{"type":"module"}');
  for (const x of ['lib/collab', 'lib/agy', 'lib/codex']) mkdirSync(join(d, x), { recursive: true });
  for (const [f, src] of Object.entries({ ...STUBS, ...over })) if (!omit.includes(f)) writeFileSync(join(d, 'lib', f), src);
  for (const f of ['agents.js', 'viewCore.js', 'stepCore.js', 'envelope.js']) writeFileSync(join(d, 'lib', 'collab', f), readFileSync(join(here, f), 'utf8'));
  writeFileSync(join(d, 'lib', 'collab', 'open.js'), readFileSync(join(here, 'open.js'), 'utf8').replace(/from 'svelte'/, `from '${SVELTE}'`));
  return d;
}
const dir = build();
test.after(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} } });

const at = (f, d = dir) => import(pathToFileURL(join(d, 'lib', f)).href);
const O = await at('collab/open.js');
const S = await at('state.svelte.js');
const M = await at('pageMorph.js');
const H = await at('collab/hub.svelte.js');
const WP = await at('windowPage.svelte.js');
const CHAT = await at('chat.svelte.js');

function reset() {
  S.log.length = 0;
  Object.assign(S.ui, { screen: 'home', settingsOpen: true, routinesOpen: true, loginOpen: true, hxOpenSession: null });
  S.session.id = 'old-claude';
  S.off.clear();
  M.returns.clear();
  H.ctl.view = { spaces: [], groups: {}, sess: {}, _alias: {} };
  WP.setWindowPage(''); WP.win.desktop = false;
  CHAT.ctl.delay = 0;
}
const names = () => S.log.map((x) => x[0]);
const gotoCall = () => S.log.find((x) => x[0] === 'goto');

test('Claude：先切到那条会话，再换页；盖在页面上的层先收掉', async () => {
  reset();
  assert.equal(await O.openAgentSession({ agent: 'claude', sessionId: 'c-1' }), true);
  assert.deepEqual(names(), ['claude.openSession', 'goto']);
  assert.deepEqual(gotoCall().slice(1, 3), ['claude', { from: null, radius: null }], '没有起点：照现有行为从 Dock 上的入口长出');
  assert.equal(gotoCall()[3].claude, 'c-1', '换页那一刻 Claude 页已经是这条会话');
  assert.deepEqual([S.ui.settingsOpen, S.ui.routinesOpen, S.ui.loginOpen], [false, false, false]);
  assert.equal(M.returns.size, 0, '不是从通览的一行来的：不登记收回落点');
  // agent 不给或给空串：不猜是哪一家，什么都不做（信封里的 '' 是「和收信的同一家」，由调用方换成本页那一家）
  reset();
  assert.equal(await O.openAgentSession({ agent: '', sessionId: 'c-2' }), false);
  assert.equal(await O.openAgentSession({ sessionId: 'c-2' }), false);
  assert.deepEqual(S.log, []);
});

test('Claude：本机没有缓存、网络慢——最多等 120ms 就换页，不把人晾着', async () => {
  reset();
  CHAT.ctl.delay = 600;
  const t0 = Date.now();
  await O.openAgentSession({ agent: 'claude', sessionId: 'c-slow' });
  const took = Date.now() - t0;
  assert.ok(took >= 100 && took < 400, `等了 ${took}ms`);
  assert.equal(gotoCall()[3].claude, 'old-claude', '那一刻还是上一条（页面自己在显示「正在打开」）');
});

test('Antigravity / Codex：经各自的数据层切会话（懒加载分块），已经是这条就不重开', async () => {
  reset();
  assert.equal(await O.openAgentSession({ agent: 'agy', sessionId: 'a-1' }), true);
  assert.deepEqual(names(), ['agy.openAgySession', 'goto']);
  assert.deepEqual([gotoCall()[1], gotoCall()[3].agy], ['agy', 'a-1']);
  reset();
  await O.openAgentSession({ agent: 'agy', sessionId: 'a-1' });
  assert.deepEqual(names(), ['goto'], '已经开着这条');
  reset();
  assert.equal(await O.openAgentSession({ agent: 'codex', sessionId: 'x-1' }), true);
  assert.deepEqual(names(), ['codex.openThread', 'goto']);
  assert.deepEqual([gotoCall()[1], gotoCall()[3].codex], ['chatgpt', 'x-1'], 'Codex 的页面键是 chatgpt');
  assert.equal(O.pageSessionOf('codex'), 'x-1');
  assert.equal(O.pageSessionOf('agy'), 'a-1');
  assert.equal(O.pageSessionOf('claude'), 'old-claude');
  assert.equal(O.pageSessionOf('dimensio'), null, 'dimensio 页没登记过：不知道');
});

test('dimensio：记下要开的会话再换页（页面懒加载，起好后自己打开）', async () => {
  reset();
  assert.equal(await O.openAgentSession({ agent: 'dimensio', sessionId: 'd-1' }), true);
  assert.deepEqual(names(), ['goto']);
  assert.deepEqual([gotoCall()[1], gotoCall()[3].hx], ['harness', 'd-1']);
});

test('没有会话 id（刚开、还没拿到）：只进分页', async () => {
  reset();
  assert.equal(await O.openAgentSession({ agent: 'codex', sessionId: '' }), true);
  assert.deepEqual(names(), ['goto']);
  assert.equal(gotoCall()[3].codex, 'x-1', '不动那一页开着的会话');
});

test('这个分页没对这个身份开放：提示、不换页；认不出是哪一家：什么都不做', async () => {
  reset();
  S.off.add('chatgpt');
  assert.equal(await O.openAgentSession({ agent: 'codex', sessionId: 'x-9' }), false);
  assert.deepEqual(S.log, [['toast', '此分页未向你开放', 'err']]);
  assert.equal(S.ui.settingsOpen, true, '设置没被收掉');
  reset();
  assert.equal(await O.openAgentSession({ agent: 'gemini', sessionId: 'g-1' }), false);
  assert.deepEqual(S.log, []);
});

// 假 DOM：详情卡里的行（rows）、主页上的块——按规划者的键（blocks）、按组（groups）、按工作空间的一叠（heads）
function fakeDom(found) {
  const el = (kind, key, ws = '') => ({
    kind, key,
    getBoundingClientRect: () => ({ width: 300, height: 56 }),
    closest: (sel) => (sel === '[data-sid]' ? (kind === 'hit' ? { dataset: { sid: key } } : null) : sel === '[data-ws]' ? { dataset: { ws } } : null),
  });
  const has = (k, v) => (found[k] || []).includes(v);
  globalThis.document = {
    querySelector(sel) {
      let m;
      if ((m = /> \.dt \[data-sid="([^"]+)"\] \.hit/.exec(sel))) return has('rows', m[1]) ? el('hit', m[1]) : null;
      // 块只认看得见的（不是叠在后面的、不是正让位给详情卡的）
      const seen = sel.includes('.slot:not(.back):not(.lift) > .nc');
      if ((m = /\.nc\[data-sid="([^"]+)"\] > \.hit/.exec(sel))) return seen && has('blocks', m[1]) ? el('block', m[1]) : null;
      if ((m = /\.nc\[data-g="([^"]+)"\] > \.hit/.exec(sel))) return seen && has('groups', m[1]) ? el('group', m[1]) : null;
      if ((m = /data-ws="([^"]+)"\] .* > \.nc > \.hit/.exec(sel))) return seen && has('heads', m[1]) ? el('stack', m[1]) : null;
      return null;
    },
  };
  return el;
}

test('从主页通览的一行打开：这一行是起点（圆角 16），并登记收回落点；看过排进已读', async () => {
  reset();
  const found = { rows: ['codex:x-2'], blocks: ['codex:x-2'], groups: ['g1'], heads: ['ws-a'] };
  const el = fakeDom(found);
  H.ctl.view = { spaces: [], groups: {}, _alias: {}, sess: { 'codex:x-2': { id: 'codex:x-2', ref: 'codex:x-2', agent: 'codex', sessionId: 'x-2', ws: 'ws-a', group: 'g1' } } };
  const from = el('hit', 'codex:x-2', 'ws-a');
  assert.equal(await O.openAgentSession({ agent: 'codex', sessionId: 'x-2', from }), true);
  assert.deepEqual(names(), ['codex.openThread', 'goto', 'noteViewed']);
  assert.equal(gotoCall()[2].from, from);
  assert.equal(gotoCall()[2].radius, 16);
  assert.deepEqual(S.log.at(-1), ['noteViewed', 'codex:x-2']);
  const back = M.returns.get('chatgpt');
  assert.equal(typeof back, 'function', '登记在换页之后（引擎在 openPage 开头会清掉上一次的登记）');
  // 返回时：这条会话还开着、详情卡也还开着 → 收回到详情里它此刻的那一行
  assert.deepEqual([back().el.kind, back().el.key, back().radius], ['hit', 'codex:x-2', 16]);
  // 详情卡不在了 → 主页上以它为规划者的那一块（块的圆角是 22）
  found.rows = [];
  assert.deepEqual([back().el.kind, back().el.key, back().radius], ['block', 'codex:x-2', 22]);
  // 它没有自己的块（是成员）→ 它所在的组的那一块
  found.blocks = [];
  assert.deepEqual([back().el.kind, back().el.key, back().radius], ['group', 'g1', 22]);
  // 那一块也不在（叠在后面量不到、组已经离开）→ 它所在工作空间那一叠最前的一块
  found.groups = [];
  assert.deepEqual([back().el.kind, back().el.key], ['stack', 'ws-a']);
  // 那一叠也不在 → 回落到 Dock 图标
  found.heads = [];
  assert.equal(back(), null);
  // 分页里已经换成别的会话了：这一页此刻不是那一行，直接回 Dock 图标
  found.rows = ['codex:x-2']; found.heads = ['ws-a'];
  await O.openAgentSession({ agent: 'codex', sessionId: 'x-3' });
  assert.equal(back(), null);
});

test('刚开、还没拿到 id 的那一行也能收回（按行的键找）；从别的分页过来不带起点、不登记', async () => {
  reset();
  const found = { rows: ['claude:new:123'], heads: [] };
  const el = fakeDom(found);
  H.ctl.view = { spaces: [], groups: {}, _alias: {}, sess: { 'claude:new:123': { id: 'claude:new:123', ref: 'claude:new:123', agent: 'claude', sessionId: '', ws: 'ws-a' } } };
  await O.openAgentSession({ agent: 'claude', sessionId: '', from: el('hit', 'claude:new:123', 'ws-a') });
  assert.equal(M.returns.get('claude')().el.key, 'claude:new:123');
  reset();
  S.ui.screen = 'agy';
  await O.openAgentSession({ agent: 'claude', sessionId: 'c-7', from: el('hit', 'x', 'ws-a') });
  assert.deepEqual(gotoCall()[2], { from: null, radius: null }, '分页之间是纵深淡换，没有起点');
  assert.equal(M.returns.size, 0);
});

test('dimensio 页登记了「此刻开着哪条」之后，收回也认它', async () => {
  reset();
  const found = { rows: ['dimensio:d-5'], heads: [] };
  const el = fakeDom(found);
  let cur = 'd-5';
  O.registerPageSession('dimensio', () => cur);
  H.ctl.view = { spaces: [], groups: {}, _alias: {}, sess: { 'dimensio:d-5': { id: 'dimensio:d-5', ref: 'dimensio:d-5', agent: 'dimensio', sessionId: 'd-5', ws: 'ws-a' } } };
  await O.openAgentSession({ agent: 'dimensio', sessionId: 'd-5', from: el('hit', 'dimensio:d-5', 'ws-a') });
  const back = M.returns.get('harness');
  assert.equal(back().el.key, 'dimensio:d-5');
  cur = 'd-6';
  assert.equal(back(), null);
  O.registerPageSession('dimensio', null);
});

test('dimensio 页离开即卸载：注销登记时记下那一刻开着的那条，卸载之后来问的「收回到这一行」照样答得上', async () => {
  reset();
  const found = { rows: ['dimensio:d-7'], heads: [] };
  const el = fakeDom(found);
  let cur = '';
  const off = O.registerPageSession('dimensio', () => cur);          // 页面挂上
  H.ctl.view = { spaces: [], groups: {}, _alias: {}, sess: { 'dimensio:d-7': { id: 'dimensio:d-7', ref: 'dimensio:d-7', agent: 'dimensio', sessionId: 'd-7', ws: 'ws-a' } } };
  await O.openAgentSession({ agent: 'dimensio', sessionId: 'd-7', from: el('hit', 'dimensio:d-7', 'ws-a') });
  const back = M.returns.get('harness');
  cur = 'd-7';                                                         // 页面起好后打开了它
  off();                                                               // 返回主页：页面卸载、注销登记（在引擎问落点之前）
  assert.equal(O.pageSessionOf('dimensio'), 'd-7', '答的是它关掉前开着的那条');
  assert.equal(back().el.key, 'dimensio:d-7');
  cur = 'd-8';
  assert.equal(O.pageSessionOf('dimensio'), 'd-7', '注销之后不再问那个函数');
  // 关掉前已经换成别的会话了：照旧回 Dock 图标
  const off2 = O.registerPageSession('dimensio', () => 'd-9');
  assert.equal(O.pageSessionOf('dimensio'), 'd-9');
  off2();
  assert.equal(back(), null);
  // 后挂的那一份还在时，先前那份的注销函数不误伤它
  const offA = O.registerPageSession('dimensio', () => 'a');
  const offB = O.registerPageSession('dimensio', () => 'b');
  offA();
  assert.equal(O.pageSessionOf('dimensio'), 'b');
  offB();
});

test('桌面壳的独立分页窗口：不是这一家的窗口就转给对应的窗口，不在本窗换页', async () => {
  reset();
  WP.setWindowPage('claude'); WP.win.desktop = true;
  assert.equal(await O.openAgentSession({ agent: 'dimensio', sessionId: 'd-1' }), true);
  assert.deepEqual(S.log, [['route', { key: 'harness', action: 'open-session', func: 'dimensio', sessionId: 'd-1' }]]);
  // 就是这一家的窗口：照常在本窗打开
  reset();
  WP.setWindowPage('claude'); WP.win.desktop = true;
  S.ui.screen = 'claude';
  await O.openAgentSession({ agent: 'claude', sessionId: 'c-8' });
  assert.deepEqual(names(), ['claude.openSession', 'goto']);
});

test('转给独立分页窗口时 IPC 挂住：到点按失败复位，不把「正在打开」一直挂着', async (t) => {
  const d = build({ over: { 'windowPage.svelte.js': STUBS['windowPage.svelte.js'].replace("async (o) => { log.push(['route', o]); }", "(o) => { log.push(['route', o]); return new Promise(() => {}); }") } });
  const [O2, S2, WP2] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d), at('windowPage.svelte.js', d)]);
  WP2.setWindowPage('claude'); WP2.win.desktop = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(O2.openBusy(), true);
  t.mock.timers.tick(5000);
  assert.equal(await p, false);
  assert.equal(O2.openBusy(), false);
  assert.equal(O2.opening(), null);
  assert.deepEqual(S2.log.map((x) => x[0]), ['route']);
  t.mock.timers.reset();
});

// —— 以下是按代码审查补的：首次点 Antigravity / Codex 的行要先取它的数据层分块，这期间也得挡住第二下、给得出「哪一行正在打开」——

test('平时：打开的那一小段 openBusy 为真、opening() 给出是哪一行，转场起步就放开', async () => {
  reset();
  const found = { rows: ['codex:x-2'], heads: ['ws-a'] };
  const el = fakeDom(found);
  H.ctl.view = { spaces: [], groups: {}, _alias: {}, sess: { 'codex:x-2': { id: 'codex:x-2', ref: 'codex:x-2', agent: 'codex', sessionId: 'x-2', ws: 'ws-a' } } };
  H.openings.length = 0;
  assert.equal(O.openBusy(), false);
  assert.equal(O.opening(), null);
  const p = O.openAgentSession({ agent: 'codex', sessionId: 'x-2', from: el('hit', 'codex:x-2', 'ws-a') });
  assert.equal(O.openBusy(), true, '调用的那一刻就置位（这时还没开始取分块）');
  assert.deepEqual(O.opening(), { agent: 'codex', sessionId: 'x-2', sid: 'codex:x-2' });
  assert.equal(await p, true);
  assert.equal(O.openBusy(), false);
  assert.equal(O.opening(), null);
  assert.deepEqual(H.openings, [{ agent: 'codex', sessionId: 'x-2', sid: 'codex:x-2' }, null], '只置一次、清一次');
  // 没开放 / 认不出哪一家：不置位
  reset(); H.openings.length = 0;
  S.off.add('agy');
  await O.openAgentSession({ agent: 'agy', sessionId: 'a-9' });
  await O.openAgentSession({ agent: 'gemini', sessionId: 'g-1' });
  assert.deepEqual(H.openings, []);
});

test('分块还在路上时：同一行连点被挡回；点了别的会话则新的顶替旧的，旧的取到分块后放弃、不跳也不提示', async () => {
  // 这一份里 Antigravity 的数据层要等测试放行才加载完（模拟首次点它的行：分块还在下载）
  let open = null;
  globalThis.__collabOpenGate = new Promise((r) => { open = r; });
  const d = build({ over: { 'agy/store.svelte.js': `await globalThis.__collabOpenGate;\n` + STUBS['agy/store.svelte.js'] } });
  const [O2, S2, H2] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d), at('collab/hub.svelte.js', d)]);
  const first = O2.openAgentSession({ agent: 'agy', sessionId: 'a-1' });       // ① 点了 Antigravity 的一行：分块开始下载
  assert.equal(O2.openBusy(), true);
  assert.deepEqual(O2.opening(), { agent: 'agy', sessionId: 'a-1', sid: '' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await O2.openAgentSession({ agent: 'agy', sessionId: 'a-1' }), false, '② 同一行再点一下：挡回');
  assert.deepEqual(S2.log, [], '什么都还没发生');
  assert.deepEqual(O2.opening(), { agent: 'agy', sessionId: 'a-1', sid: '' }, '正在打开的还是第一下那一行');
  const second = O2.openAgentSession({ agent: 'claude', sessionId: 'c-1' });   // ③ 等不及，点了别的会话（如一条通知）：顶替
  assert.deepEqual(O2.opening(), { agent: 'claude', sessionId: 'c-1', sid: '' }, '正在打开的是最新的那一次');
  assert.equal(await second, true);
  assert.deepEqual(S2.log.map((x) => x[0]), ['claude.openSession', 'goto']);
  assert.equal(S2.ui.screen, 'claude');
  assert.equal(O2.openBusy(), false);
  open();                                                                       // ④ 旧的那一次的分块这才到
  assert.equal(await first, false, '被顶替：放弃');
  assert.deepEqual(S2.log.map((x) => x[0]), ['claude.openSession', 'goto'], '没有切 Antigravity 的会话、没有跳、没有提示');
  assert.equal(S2.ui.screen, 'claude');
  assert.equal(O2.openBusy(), false);
  assert.equal(O2.opening(), null);
  delete globalThis.__collabOpenGate;
});

test('等分块期间调用方叫停（signal 中止）：当场放掉「正在打开」，马上再点同一条照常打开；被叫停的那次不切会话、不跳、不提示', async () => {
  let open = null;
  globalThis.__collabOpenGate5 = new Promise((r) => { open = r; });
  const d = build({ over: { 'codex/store.svelte.js': `await globalThis.__collabOpenGate5;\n` + STUBS['codex/store.svelte.js'] } });
  const [O2, S2] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d)]);
  const ctl = new AbortController();
  const first = O2.openAgentSession({ agent: 'codex', sessionId: 'x-1', signal: ctl.signal });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(O2.openBusy(), true);
  ctl.abort();                                                                  // 面板里等不及，按了返回
  assert.equal(O2.openBusy(), false, '不用等旧的那次回来');
  assert.equal(O2.opening(), null);
  const again = O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' });      // 马上又点了同一条（别的入口，没给 signal）
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(O2.openBusy(), true);
  open();
  assert.equal(await first, false);
  assert.equal(await again, true);
  assert.equal(S2.ui.screen, 'chatgpt');
  assert.equal(S2.log.filter((x) => x[0] === 'goto').length, 1, '只跳一次');
  assert.equal(O2.openBusy(), false);
  S2.ui.screen = 'home';
  assert.equal(await O2.openAgentSession({ agent: 'codex', sessionId: 'x-1', signal: ctl.signal }), false, '已经中止的不开');
  assert.equal(await O2.openAgentSession({ agent: 'codex', sessionId: 'x-1', signal: new AbortController().signal }), true, '没中止的照走');
  delete globalThis.__collabOpenGate5;
});

test('等分块期间用户自己去了别的页面：取到分块后放弃，不把人拽回去；顶替中的旧一次收尾不清掉新一次的「正在打开」', async () => {
  let open = null;
  globalThis.__collabOpenGate2 = new Promise((r) => { open = r; });
  const d = build({ over: { 'codex/store.svelte.js': `await globalThis.__collabOpenGate2;\n` + STUBS['codex/store.svelte.js'] } });
  const [O2, S2] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d)]);
  const first = O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' });
  await new Promise((r) => setTimeout(r, 20));
  S2.ui.screen = 'claude';                                                      // 等不及，从 Dock 进了 Claude 页
  open();
  assert.equal(await first, false);
  assert.deepEqual(S2.log, [], '不切会话、不跳、不提示');
  assert.equal(S2.ui.screen, 'claude');
  assert.equal(O2.openBusy(), false, '复位，之后照常能开');
  assert.equal(await O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' }), true);
  delete globalThis.__collabOpenGate2;
  // 顶替：新的一次还在等分块时，旧的那一次先收尾，不能把新的「正在打开」清掉
  let open3 = null, open4 = null;
  globalThis.__collabOpenGate3 = new Promise((r) => { open3 = r; });
  globalThis.__collabOpenGate4 = new Promise((r) => { open4 = r; });
  const d2 = build({ over: {
    'agy/store.svelte.js': `await globalThis.__collabOpenGate3;\n` + STUBS['agy/store.svelte.js'],
    'codex/store.svelte.js': `await globalThis.__collabOpenGate4;\n` + STUBS['codex/store.svelte.js'],
  } });
  const [O3, S3] = await Promise.all([at('collab/open.js', d2), at('state.svelte.js', d2)]);
  const a = O3.openAgentSession({ agent: 'agy', sessionId: 'a-1' });
  const c = O3.openAgentSession({ agent: 'codex', sessionId: 'x-1' });
  open3();
  assert.equal(await a, false);
  assert.equal(O3.openBusy(), true);
  assert.deepEqual(O3.opening(), { agent: 'codex', sessionId: 'x-1', sid: '' });
  open4();
  assert.equal(await c, true);
  assert.deepEqual(S3.log.map((x) => x[0]), ['codex.openThread', 'goto']);
  assert.equal(O3.openBusy(), false);
  delete globalThis.__collabOpenGate3; delete globalThis.__collabOpenGate4;
});

test('分块取不到（断网）：不进那一页、提示一句、复位；可以再点，取到了就照常打开', async () => {
  const d = build({ omit: ['codex/store.svelte.js'] });
  const [O2, S2, H2] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d), at('collab/hub.svelte.js', d)]);
  assert.equal(await O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' }), false);
  assert.deepEqual(S2.log, [['toast', '打开失败', 'err']], '没有换页');
  assert.equal(S2.ui.screen, 'home');
  assert.equal(O2.openBusy(), false);
  assert.equal(O2.opening(), null);
  assert.deepEqual(H2.openings, [{ agent: 'codex', sessionId: 'x-1', sid: '' }, null]);
  // 再点一下：没被上一次卡住（还是取不到，再提示一次）
  assert.equal(await O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' }), false);
  assert.equal(S2.log.length, 2);
  // 别的家不受影响
  assert.equal(await O2.openAgentSession({ agent: 'claude', sessionId: 'c-1' }), true);
  // 网络回来了（这块分块取得到了）：再点就照常打开
  writeFileSync(join(d, 'lib', 'codex', 'store.svelte.js'), STUBS['codex/store.svelte.js']);
  S2.log.length = 0; S2.ui.screen = 'home';
  assert.equal(await O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' }), true);
  assert.deepEqual(S2.log.map((x) => x[0]), ['codex.openThread', 'goto']);
});

test('分块取不到是因为构建换过（旧页面里的旧分块）：交给整页刷新自愈，不另外提示', async () => {
  const d = build({ omit: ['agy/store.svelte.js'] });
  const [O2, S2, SG] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d), at('staleGuard.js', d)]);
  SG.ctl.stale = true;
  assert.equal(await O2.openAgentSession({ agent: 'agy', sessionId: 'a-1' }), false);
  assert.deepEqual(S2.log, [], '不提示、不换页');
  assert.equal(O2.openBusy(), false);
  assert.equal(O2.opening(), null);
});

test('分块一直悬着（网络半开）：等满 15 秒就放弃、复位，不把后面的点击全挡死', async (t) => {
  const d = build({ over: { 'agy/store.svelte.js': `await new Promise(() => {});\n` + STUBS['agy/store.svelte.js'] } });
  const [O2, S2] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d)]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = O2.openAgentSession({ agent: 'agy', sessionId: 'a-1' });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(14_999);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(O2.openBusy(), true);
  t.mock.timers.tick(1);
  assert.equal(await p, false);
  assert.deepEqual(S2.log, [['toast', '打开失败', 'err']]);
  assert.equal(O2.openBusy(), false);
  assert.equal(O2.opening(), null);
  t.mock.timers.reset();
  assert.equal(await O2.openAgentSession({ agent: 'claude', sessionId: 'c-1' }), true);
});

test('切会话本身出错（接口不通，但数据层在）：照样进分页，页面自己会报；也照常复位', async () => {
  const d = build({ over: { 'codex/store.svelte.js': STUBS['codex/store.svelte.js'].replace("log.push(['codex.openThread', id]);", "log.push(['codex.openThread', id]); throw new Error('HTTP 500');") } });
  const [O2, S2] = await Promise.all([at('collab/open.js', d), at('state.svelte.js', d)]);
  assert.equal(await O2.openAgentSession({ agent: 'codex', sessionId: 'x-1' }), true);
  assert.deepEqual(S2.log.map((x) => x[0]), ['codex.openThread', 'goto']);
  assert.equal(O2.openBusy(), false);
});
