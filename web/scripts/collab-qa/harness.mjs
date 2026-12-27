// 在 node 里起真的协作 store（web/src/lib/collab/hub.svelte.js）：svelte 编译器把它编成客户端模块，
// 它依赖的总线、接口、全局状态、通知、首帧缓存换成桩——不起服务、不连网络、不花模型额度。单测与回放台共用。
// 数据层的其余文件（viewCore / stepCore / envelope / agents / api / debug）用的是原件，一个字不改。
//
//   const h = await loadHub({ overview, lastKnown, ui, me });
//   h.emit({ type: 'hello', collabV: 4 });  await h.settle();     // 当作总线事件
//   h.view()                                                       // 当前视图
//   h.api.calls / h.api.ctl                                        // 发出去的请求 / 控制桩怎么答（overview、fail、failPost）
//   h.api.ctl.hold = true; … h.api.ctl.held.shift().resolve()      // 把总览请求挂起，由测试决定谁先回来（竞态用）；
//                                                                  // .resolve(v) 不给 v = 发起那一刻桩的答复，.reject(status) 让它失败
//   h.state.ui.screen = 'claude'                                   // 改全局状态（是真的 $state，effect 会跟）
//   h.notices.ctl.watching = (sid, kind, agent) => …               // 「人是不是正看着这条会话」
//   h.notices.seen(sid, agent)                                     // 「这条会话被看到了」
//   h.fx                                                           // 收到的动效事件（数组，随来随加）
// 页内视图（四个分页里的工作组）与调用台账是另外两个 store，要的时候一起起：loadHub({ pages: true })
//   h.pages / h.calls                                              // lib/collab/pages.svelte.js / calls.svelte.js 的模块（同一份 hub）
//   h.pageFx                                                       // 页内的动效事件（数组）
//   h.acts / h.toasts                                              // lib/collab/groupActs.svelte.js（全组暂停、入组）/ 弹过的提示条 [[文字, 种类]]
//   h.api.ctl.post = (path, body) => 返回值 | Promise              // 写接口怎么答（缺省 { ok: true, changed: 1 }）
//   h.api.ctl.groups = [GroupView…] | () => […]                    // GET /api/collab/groups 怎么答（failGroups：让它失败；
//   h.api.ctl.holdGroups = true; … h.api.ctl.heldGroups.shift().resolve()   //  holdGroups：挂起，由测试决定什么时候回来）
//   h.api.ctl.calls = (session, agent) => [调用…]                  // GET /api/collab/calls?session=&agent= 怎么答（failCalls 同上）
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const LIB = join(here, '..', '..', 'src', 'lib');
const require = createRequire(join(here, '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const SV = {
  'svelte': pathToFileURL(join(svelteRoot, 'src', 'index-client.js')).href,
  'svelte/internal/client': pathToFileURL(join(svelteRoot, 'src', 'internal', 'client', 'index.js')).href,
  'svelte/internal/disclose-version': pathToFileURL(join(svelteRoot, 'src', 'internal', 'disclose-version.js')).href,
  'svelte/internal/flags/legacy': pathToFileURL(join(svelteRoot, 'src', 'internal', 'flags', 'legacy.js')).href,
};
const fixImports = (code) => code.replace(/from\s+['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, s) => (SV[s] ? `from '${SV[s]}'` : m));
let compiler = null;
async function compileRunes(src, filename) {
  compiler ||= await import(pathToFileURL(join(svelteRoot, 'src', 'compiler', 'index.js')).href);
  return fixImports(compiler.compileModule(src, { filename, generate: 'client' }).js.code);
}

const STUBS = {
  // 同真的总线：记着最近一次的 hello（busHello），订阅晚了的可以补认
  'bus.js': `const fns = new Set();
let last = null;
export const busOn = (fn) => { fns.add(fn); return () => fns.delete(fn); };
export const busHello = () => last;
export const emit = (ev) => { if (ev && ev.type === 'hello') last = ev; for (const fn of [...fns]) fn(ev); };`,
  'api.js': `export const calls = [];
export const ctl = { overview: { rev: 1, agents: [], workspaces: [], runs: [], recent: [], groups: [] }, fail: 0, failPost: 0, hold: false, held: [],
  groups: [], failGroups: 0, holdGroups: false, heldGroups: [], calls: null, failCalls: 0, post: null };
const err = (status) => Object.assign(new Error('HTTP ' + status), { status, body: { error: 'stub' } });
const clone = (v) => JSON.parse(JSON.stringify(v));
const answer = () => clone(typeof ctl.overview === 'function' ? ctl.overview() : ctl.overview);
export const api = {
  async get(path) {
    calls.push({ method: 'GET', path });
    if (path === '/api/collab/overview' && ctl.hold) {
      const snap = answer();
      return new Promise((resolve, reject) => ctl.held.push({ resolve: (v) => resolve(v === undefined ? snap : v), reject: (status = 500) => reject(err(status)) }));
    }
    if (ctl.fail) throw err(ctl.fail);
    if (path === '/api/collab/overview') return answer();
    // 完整的组表（含不活动的）：页内视图取它
    if (path.startsWith('/api/collab/groups')) {
      if (ctl.failGroups) throw err(ctl.failGroups);
      const snap = { groups: clone((typeof ctl.groups === 'function' ? ctl.groups() : ctl.groups) || []) };
      if (ctl.holdGroups) return new Promise((resolve, reject) => ctl.heldGroups.push({ resolve: (v) => resolve(v === undefined ? snap : v), reject: (status = 500) => reject(err(status)) }));
      return snap;
    }
    // 调用台账：?session=&agent=
    if (path.startsWith('/api/collab/calls')) {
      if (ctl.failCalls) throw err(ctl.failCalls);
      const q = new URLSearchParams(path.split('?')[1] || '');
      return { calls: clone((typeof ctl.calls === 'function' ? ctl.calls(q.get('session') || '', q.get('agent') || '') : ctl.calls) || []) };
    }
    return {};
  },
  async post(path, body) {
    calls.push({ method: 'POST', path, body });
    if (ctl.failPost) throw err(ctl.failPost);
    if (ctl.post) return ctl.post(path, body);
    return { ok: true, changed: 1 };
  },
};`,
  'i18n.js': `export const t = (s, p) => String(s).replace(/\\{(\\w+)\\}/g, (m, k) => (p && p[k] != null ? String(p[k]) : m));
export const tc = (ctx, s, p) => t(s, p);
export const tr = (s) => s;`,
  'collabFamily.svelte.js': `export const refreshed = [];
export const refreshFamily = () => { refreshed.push(1); };`,
  'toast.svelte.js': `export const shown = [];
export const showToast = (text, kind = 'ok') => { shown.push([text, kind]); };`,
  'notices.svelte.js': `export const ctl = { watching: () => false };
const fns = new Set();
export const watching = (...a) => !!ctl.watching(...a);
export const onSessionSeen = (fn) => { fns.add(fn); return () => fns.delete(fn); };
export const seen = (sid, agent = '') => { for (const fn of [...fns]) fn(sid, agent); };`,
};
const REAL = ['api.js', 'viewCore.js', 'stepCore.js', 'envelope.js', 'agents.js', 'debug.js', 'pagesCore.js'];
const PAGE_STORES = ['pages.svelte.js', 'calls.svelte.js', 'groupActs.svelte.js'];
const PARTS = ['sheetsCore.js', 'groupIcons.js'];   // groupActs 用到的组件侧纯函数（components/collab）

// hub 只在浏览器里起（initCollab 认 window）；node 里垫最少的那几样
function shim() {
  if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
  if (typeof globalThis.document === 'undefined') globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
}

/**
 * 起一份全新的 store（每次一个临时目录，模块实例互不相干）。
 *   overview   桩的总览怎么答（对象，或每次现算的函数）
 *   lastKnown  冷启动时「上次记下的」：{ 'collab.spaces': [{ key, name }] }
 *   ui / me    全局状态的初值（缺省：在主页、管理员）
 *   init       起完要不要立刻 initCollab()（缺省要）
 *   pages      连页内视图与调用台账两个 store 一起起（缺省不起；起了多出 h.pages / h.calls / h.pageFx）
 */
export async function loadHub({ overview = null, lastKnown = {}, ui = {}, me = {}, init = true, pages = false } = {}) {
  shim();
  const dir = mkdtempSync(join(tmpdir(), 'collab-hub-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  mkdirSync(join(dir, 'lib', 'collab'), { recursive: true });
  for (const [f, src] of Object.entries(STUBS)) writeFileSync(join(dir, 'lib', f), src);
  writeFileSync(join(dir, 'lib', 'lastKnown.js'), `export const mem = new Map(Object.entries(${JSON.stringify(lastKnown)}));
export const recall = (k) => mem.get(k);
export const remember = (k, v) => { mem.set(k, JSON.parse(JSON.stringify(v))); };
export const forget = (k) => { mem.delete(k); };`);
  writeFileSync(join(dir, 'lib', 'state.svelte.js'), await compileRunes(
    `export const ui = $state(${JSON.stringify({ screen: 'home', morphing: '', settingsOpen: false, ...ui })});
export const me = $state(${JSON.stringify({ kind: 'admin', user: '', ...me })});`, 'state.svelte.js'));
  for (const f of REAL) writeFileSync(join(dir, 'lib', 'collab', f), readFileSync(join(LIB, 'collab', f), 'utf8'));
  writeFileSync(join(dir, 'lib', 'collab', 'hub.svelte.js'), await compileRunes(readFileSync(join(LIB, 'collab', 'hub.svelte.js'), 'utf8'), 'hub.svelte.js'));
  if (pages) {
    mkdirSync(join(dir, 'components', 'collab'), { recursive: true });
    for (const f of PARTS) writeFileSync(join(dir, 'components', 'collab', f), readFileSync(join(LIB, '..', 'components', 'collab', f), 'utf8'));
  }
  if (pages) for (const f of PAGE_STORES) writeFileSync(join(dir, 'lib', 'collab', f), await compileRunes(readFileSync(join(LIB, 'collab', f), 'utf8'), f));

  const at = (f) => import(pathToFileURL(join(dir, 'lib', f)).href);
  const [m, bus, api, state, notices, lk] = await Promise.all([at('collab/hub.svelte.js'), at('bus.js'), at('api.js'), at('state.svelte.js'), at('notices.svelte.js'), at('lastKnown.js')]);
  if (overview) api.ctl.overview = overview;
  const fx = [];
  m.onCollabFx((e) => fx.push(e));
  // 页内的两个 store 引的是同一份 hub、同一条总线、同一个接口桩
  const [pg, cl, acts] = pages ? await Promise.all(PAGE_STORES.map((f) => at('collab/' + f))) : [null, null, null];
  const pageFx = [];
  if (pg) pg.onPageFx((e) => pageFx.push(e));
  if (init) m.initCollab();
  // 让微任务与已经到点的回调跑完（请求的 then、effect、tick）
  const settle = async (rounds = 6) => { for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r)); };
  // 在同一份 store 旁边再编一个用 rune 的模块（单测里模拟调用方，如在 $effect 里调 initCollab）：放在 lib/ 下，
  // 从 './collab/hub.svelte.js' 引 store；svelte 引用改成和 store 同一个实例
  const runes = async (name, src) => { writeFileSync(join(dir, 'lib', name), await compileRunes(src, name)); return at(name); };
  return {
    m, hub: m.hub, view: () => m.collabView(), emit: bus.emit, api, state, notices, lastKnown: lk.mem, fx, settle, dir, runes,
    pages: pg, calls: cl, acts, toasts: pages ? (await at('toast.svelte.js')).shown : [], pageFx,
    dispose() { try { rmSync(dir, { recursive: true, force: true }); } catch {} },
  };
}
