// i18n-ignore-file 测试里的场景名与假数据，不是界面文字
// 旧设置外壳两个控制器（desktop/settings/connect.svelte.js、components/settings/ios/about.svelte.js）的特征测试。
// 拆成 settings/state/ 下的几份时用：同一份基准，拆分前后的代码都必须通过。
// 只认两个旧入口，拆出来的文件跟着入口一起编译，所以不管实现放在哪里，看到的都是外壳看到的那一面：
// 返回对象上有哪些名字、每一步之后的值、对外调用（请求、客户端桥、定时器、effect 建立与收尾）的先后。
//
//   node --test web/src/settings/state/characterization/legacy-controllers.char.mjs
//   SETTINGS_CHAR_SRC=<另一份 web/src>   拿那一份源码跑同一份基准（反向验证）
//   UPDATE_CHAR_BASELINE=1               有意改了行为时重新生成基准
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWN_SRC = path.resolve(HERE, '../../..');
const SRC = path.resolve(process.env.SETTINGS_CHAR_SRC || OWN_SRC);
const BASELINE = path.join(HERE, 'legacy-controllers.baseline.json');
const UPDATE = process.env.UPDATE_CHAR_BASELINE === '1';

const svelteRoot = path.dirname(createRequire(path.join(OWN_SRC, '..', 'package.json')).resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(path.join(...p)).href;
const SVELTE = {
  svelte: url(svelteRoot, 'src/index-client.js'),
  'svelte/internal/client': url(svelteRoot, 'src/internal/client/index.js'),
  'svelte/internal/disclose-version': url(svelteRoot, 'src/internal/disclose-version.js'),
  'svelte/internal/flags/legacy': url(svelteRoot, 'src/internal/flags/legacy.js'),
};
const { compileModule } = await import(url(svelteRoot, 'src/compiler/index.js'));

const dir = mkdtempSync(path.join(tmpdir(), 'settings-char-'));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');

// —— 假环境 ——
const H = {};
globalThis.__h = H;
globalThis.window = globalThis;
globalThis.document = { hidden: false, activeElement: null };
globalThis.location = { origin: 'https://bridge.test' };
globalThis.fetch = (u) => { H.log('fetch ' + u); return H.answer('fetch', u); };
globalThis.URL.createObjectURL = (f) => 'blob:' + f.name;
const realTimers = { set: globalThis.setInterval, clear: globalThis.clearInterval };

function reset(over = {}) {
  let id = 0;
  const lines = [];
  Object.assign(H, {
    lines, timers: new Map(),
    log: (s) => lines.push(s),
    // 每个对外调用的回答；缺省回 undefined。写成函数的收到调用参数
    answers: { ...over.answers },
    answer(name, ...args) {
      const v = H.answers[name];
      try { return Promise.resolve(typeof v === 'function' ? v(...args) : v); } catch (e) { return Promise.reject(e); }
    },
    updateState: { state: 'none' }, silent: true, latest: null, auto: true, native: { code: 700, name: '7.0' }, blockedReason: '', local: true, base: 'https://bridge.test', ...over.set,
  });
  globalThis.setInterval = (fn, ms) => { id++; H.timers.set(id, { fn, ms }); lines.push('setInterval ' + ms); return id; };
  globalThis.clearInterval = (t) => { if (H.timers.delete(t)) lines.push('clearInterval'); };
  globalThis.window.AndroidStore = over.android || undefined;
}
after(() => { globalThis.setInterval = realTimers.set; globalThis.clearInterval = realTimers.clear; });
const tickTimers = () => { for (const { fn } of [...H.timers.values()]) fn(); };
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };

// —— lib 的桩：只记下被怎么调，回 H 里摆好的答案 ——
const STUBS = {
  'lib/state.svelte.js': `export const me = $state({ kind: 'admin' }); export const ui = $state({ screen: 'claude', serverSwitcherOpen: false });`,
  'lib/api.js': `const H = globalThis.__h; export const getToken = () => 'tok en';
    export const api = { get: (u) => { H.log('GET ' + u); return H.answer('GET ' + u); },
      post: (u, b) => { H.log('POST ' + u + ' ' + JSON.stringify(b)); return H.answer('POST ' + u, b); },
      uploadBlob: (n, f, o) => { H.log('upload ' + n); o?.onProgress?.(0.5); return H.answer('upload', n); } };`,
  'lib/server.js': `const H = globalThis.__h; export const getServerBase = () => H.base; export const apiUrl = (p) => 'https://bridge.test' + p;
    export const onServerBaseChange = (fn) => { H.log('onServerBaseChange'); H.baseChanged = fn; return () => H.log('off onServerBaseChange'); };`,
  'lib/serverProfiles.js': `const H = globalThis.__h; export const canSwitchServers = () => true; export const activeProfile = () => ({ name: '服务器甲' });
    export const listProfiles = () => [{}, {}, { pending: true }];`,
  'lib/appUpdate.js': `const H = globalThis.__h;
    export const updateState = () => H.updateState; export const hasSilentUpdate = () => H.silent; export const autoUpdateEnabled = () => H.auto;
    export const setAutoUpdateEnabled = (v) => { H.auto = v; H.log('autoUpdate ' + v); }; export const nativeInfo = () => H.native;
    export const installPending = (o) => { H.log('install ' + JSON.stringify(o)); return H.answer('install', o); };
    export const checkForUpdate = () => { H.log('check'); return H.answer('check'); };
    export const startUpdate = (l) => { H.log('startUpdate ' + JSON.stringify(l)); return H.answer('startUpdate'); };
    export const cancelPendingInstall = () => { H.log('cancelWait'); return H.answer('cancelWait'); };
    export const cancelUpdate = () => { H.log('cancelUpdate'); return H.canCancel !== false; };
    export const fetchLatest = () => { H.log('fetchLatest'); return H.answer('fetchLatest'); };
    export const waitingLine = (s) => '等待 ' + (s.live || 0);
    export const appDownloadUrls = (i) => ({ lan: i?.lan ? i.lan + '/download/android' : '', pub: i?.publicOrigin ? i.publicOrigin + '/download/android' : '' });`,
  'lib/updateStore.svelte.js': `export const updateInfo = $state({ latest: null, checkedAt: 0, blockedReason: '' });`,
  'lib/pair.js': `const H = globalThis.__h; export const qrSvg = (u) => { H.log('qr ' + u); return H.qrFail ? Promise.reject(new Error('qr')) : Promise.resolve('<svg ' + u + '>'); };`,
  'lib/nativeDesktop.js': `const H = globalThis.__h; export const serverOnThisMachine = () => H.local;`,
  'lib/serverUpdate.svelte.js': `const H = globalThis.__h; export function createServerUpdate() { H.log('createServerUpdate'); let st = $state(null);
    return { load: () => { H.log('srvUpd.load'); st = { newer: true }; }, get st() { return st; }, get view() { return st ? { label: '更新' } : null; } }; }`,
  'lib/changelog/seen.svelte.js': `export const refreshChangelogSeen = () => globalThis.__h.log('changelogSeen');`,
  'lib/distro.js': `export const stripBrand = (s) => s.replace('The Bridge · ', '');`,
  // 真的 filesFromInput / uploadAttachment：反馈附件的先后靠它们
  'lib/settings/common.js': `export const fmtUptime = (n) => 'up ' + n; export const compressImage = async (f) => { globalThis.__h.log('compress ' + f.name); return { ...f, name: f.name.replace(/\\.png$/, '.jpg') }; };`,
  'lib/settings/common.svelte.js': `import { untrack } from 'svelte'; const H = globalThis.__h;
    export function createServerAddress(v) { H.log('createServerAddress ' + v); return { addrInput: v, addrErr: '' }; }
    export function createServerInfo() { H.log('createServerInfo'); let srvInfo = $state(null);
      return { get srvInfo() { return srvInfo; }, pubCopied: false, copyPublic: () => H.log('copyPublic'), load: () => { H.log('srvInfo.load'); srvInfo = H.srvInfo || null; } }; }
    export function createSrvAdminProbe() { H.log('createSrvAdminProbe'); $effect(() => { H.log('effect srvAdmin'); }); return { ok: true }; }
    export function createLines() { H.log('createLines'); return { multi: false, watch: (a) => { H.log('lines.watch'); $effect(() => { H.log('effect lines ' + a()); }); } }; }
    export function createVersionLine() { H.log('createVersionLine'); return { line: 'The Bridge · v7.0（700）' }; }
    export function createFeedbackUpstream() { H.log('createFeedbackUpstream'); let fbUp = $state(null);
      return { get fbUp() { return fbUp; }, fbUpBusy: false, loadFbUp: () => { H.log('loadFbUp'); fbUp = H.fbUp || null; }, setFbUp: (v, onErr) => { H.log('setFbUp ' + v); if (H.fbUpErr) onErr(H.fbUpErr); else fbUp = { ...fbUp, mode: v ? 'push' : 'local' }; },
        fbDest: { to: '开发者' }, fbUpNote: 'note', fbUpAdminSub: 'sub', fbInboxLine: '' }; }`,
};
const REAL = ['lib/i18n.js', 'lib/attachments.js', 'desktop/settings/rowConditions.js'];

// 从入口开始编译：外壳自己的文件（含拆出去的）用真代码，lib 用上面的桩；多出一个没登记的依赖就停下来
const built = new Map();
function build(rel) {
  if (built.has(rel)) return built.get(rel);
  const out = path.join(dir, rel);
  built.set(rel, pathToFileURL(out).href);
  const stub = STUBS[rel];
  if (stub == null && rel.startsWith('lib/')) throw new Error('多了一个没登记的 import：' + rel);
  const code = stub ?? readFileSync(path.join(SRC, rel), 'utf8');
  const js = rel.endsWith('.svelte.js') ? compileModule(code, { filename: rel, generate: 'client' }).js.code : code;
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, js.replace(/((?:from|import)\s*)['"]([^'"]+)['"]/g, (m, kw, s) => {
    if (SVELTE[s]) return `${kw}'${SVELTE[s]}'`;
    if (!s.startsWith('.')) throw new Error(rel + ' 引了 ' + s);
    const to = path.posix.normalize(path.posix.join(path.posix.dirname(rel), s));
    return `${kw}'${REAL.includes(to) ? url(SRC, to) : build(to)}'`;
  }));
  return built.get(rel);
}

const { createDeskConnect } = await import(build('desktop/settings/connect.svelte.js'));
const about = await import(build('components/settings/ios/about.svelte.js'));
const { me, ui } = await import(build('lib/state.svelte.js'));
const { updateInfo } = await import(build('lib/updateStore.svelte.js'));
const { flushSync } = await import(SVELTE.svelte);
writeFileSync(path.join(dir, 'root.svelte.js'), compileModule(`export const root = (fn) => $effect.root(fn); export const box = (v) => { let s = $state(v); return s; };`,
  { filename: 'root.svelte.js', generate: 'client' }).js.code.replace(/from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]/g, (m, a, b) => m.replace(a || b, SVELTE[a || b])));
const { root, box } = await import(url(dir, 'root.svelte.js'));

// 返回对象此刻的样子：函数只记「有」，嵌套的控制器同样展开一层
const snap = (o, deep = 1) => Object.fromEntries(Object.keys(o).sort().map((k) => {
  const v = o[k];
  if (typeof v === 'function') return [k, 'fn'];
  if (v && typeof v === 'object' && deep && !Array.isArray(v)) return [k, snap(v, deep - 1)];
  return [k, v === undefined ? 'undefined' : JSON.parse(JSON.stringify(v))];
}));
const diff = (a, b) => Object.fromEntries(Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => [k, b[k]]));

/** 建一个控制器，跑完各步；第一步记全貌，后面只记变了的名字，每步都带上期间的对外调用。 */
async function drive(make, steps, over) {
  reset(over);
  me.kind = over?.kind || 'admin';
  ui.screen = 'claude'; ui.serverSwitcherOpen = false;
  Object.assign(updateInfo, { latest: null, checkedAt: 0, blockedReason: '' }, over?.info);
  const trace = [];
  let c, last = {};
  const mark = (name) => {
    const now = snap(c);
    trace.push({ step: name, calls: H.lines.splice(0), ...(trace.length ? { changed: diff(last, now) } : { all: now }) });
    last = now;
  };
  const stop = root(() => { c = make(); });
  mark('建立');
  flushSync(); await settle(); flushSync();
  mark('就绪');
  for (const [name, fn] of steps) {
    const r = fn(c);
    flushSync(); mark(name + ' · 当场');
    await r; await settle(); flushSync();
    mark(name + ' · 之后');
  }
  stop(); await settle();
  trace.push({ step: '销毁', calls: H.lines.splice(0), timersLeft: H.timers.size });
  return trace;
}

const cases = {};
const add = (name, make, steps, over) => { cases[name] = () => drive(make, steps, over); };

// —— 桌面：连接与更新 ——
const deskCtx = (over = {}) => {
  const D = box({ sec: 'connect', clSub: '', finding: false });
  const sp = over.sp === undefined ? {
    status: () => { H.log('sp.status'); return H.answer('sp.status'); },
    onHealth: over.noHealth ? undefined : (fn) => { H.log('sp.onHealth'); H.health = fn; return () => H.log('off sp.onHealth'); },
    prefs: over.noPrefs ? undefined : () => { H.log('sp.prefs'); return H.answer('sp.prefs'); },
    setPrefs: (p) => { H.log('sp.setPrefs ' + JSON.stringify(p)); return H.answer('sp.setPrefs', p); },
  } : over.sp;
  return Object.defineProperties(D, { spCtl: { value: sp }, ssCtl: { value: over.ss === undefined ? { open() {} } : over.ss } });
};
let D;
const desk = (over) => () => { D = deskCtx(over); if (over?.sec) D.sec = over.sec; return createDeskConnect(D); };
const UP = { 'sp.status': { health: 'up', server: { pid: 42 } }, 'sp.prefs': { managed: true, confirmQuit: true, keepOnline: true, onBattery: true }, 'sp.setPrefs': (p) => p };
const INFO = { publicOrigin: 'https://pub.test', lan: 'http://192.168.1.2:8787', multiUser: false };
const VERSION = { ok: true, json: async () => ({ available: true, code: 701 }) };

add('桌面 · 进页、离开、搜索时取数', desk(), [
  ['轮询一次', () => tickTimers()],
  ['窗口在后台时轮询', () => { document.hidden = true; tickTimers(); document.hidden = false; }],
  ['客户端推来状态', () => H.health()],
  ['展开扫码连接', (c) => { c.connectOpen = true; }],
  ['离开这一页', () => { D.sec = 'general'; }],
  ['搜索', () => { D.finding = true; }],
  ['回来', () => { D.finding = false; D.sec = 'connect'; }],
  ['看更新日志', () => { D.clSub = 'changelog'; }],
], { answers: { ...UP, fetch: VERSION }, set: { srvInfo: INFO } });
add('桌面 · 从别的页打开', desk({ sec: 'general' }), [['进连接与更新', () => { D.sec = 'connect'; }]], { answers: { ...UP, fetch: VERSION }, set: { srvInfo: INFO } });
add('桌面 · 未登录', desk(), [['登录为成员', () => { me.kind = 'user'; }]], { kind: 'none', answers: UP });
add('桌面 · 没有客户端桥', desk({ sp: null, ss: null }), [], { set: { local: false, silent: false } });
add('桌面 · 旧客户端', desk({ noHealth: true, noPrefs: true }), [], { answers: { 'sp.status': null } });
for (const [n, st] of [['无响应', { health: 'unresponsive' }], ['已停止', { health: 'down' }], ['运行中没有进程号', { health: 'up' }]]) add('桌面 · 本机服务器' + n, desk(), [], { answers: { ...UP, 'sp.status': st } });
add('桌面 · 退出前确认与保持在线', desk(), [
  ['关退出前确认', (c) => c.onConfirmQuit(false)],
  ['关保持在线', (c) => c.onKeepOnline(false)],
  ['写不进去', (c) => { H.answers['sp.setPrefs'] = () => { throw new Error('x'); }; return Promise.all([c.onKeepOnline(true), c.onConfirmQuit(true)]); }],
  ['回空', (c) => { H.answers['sp.setPrefs'] = null; return c.onKeepOnline(true); }],
], { answers: UP });

add('桌面 · 下载二维码', desk(), [
  ['改用局域网', (c) => { c.dlWhich = 'lan'; }],
  ['改用公网', (c) => { c.dlWhich = 'pub'; }],
], { answers: { fetch: VERSION }, set: { srvInfo: INFO } });
add('桌面 · 下载二维码：经局域网打开', desk(), [], { answers: { fetch: VERSION }, set: { srvInfo: INFO, base: 'http://192.168.1.2:8787' } });
add('桌面 · 下载二维码：只有局域网', desk(), [], { answers: { fetch: VERSION }, set: { srvInfo: { ...INFO, publicOrigin: '' } } });
add('桌面 · 下载二维码：多用户不出', desk(), [], { answers: { fetch: VERSION }, set: { srvInfo: { ...INFO, multiUser: true } } });
add('桌面 · 下载二维码：没有包', desk(), [], { answers: { fetch: { ok: true, json: async () => ({ available: false }) } }, set: { srvInfo: INFO } });
add('桌面 · 下载二维码：接口失败', desk(), [], { answers: { fetch: { ok: false } }, set: { srvInfo: INFO } });
add('桌面 · 下载二维码：出码失败', desk(), [], { answers: { fetch: VERSION }, set: { srvInfo: INFO, qrFail: true } });

const note = { note: '安装包不见了', noteAt: Date.now() + 3600_000 };
const STATES = { ready: { state: 'ready' }, 'ready 带说明': { state: 'ready', ...note }, 'ready 说明过期': { state: 'ready', note: '旧', noteAt: 1 },
  downloading: { state: 'downloading', pct: 40 }, 'waiting-idle': { state: 'waiting-idle', live: 2 }, 'handing-off': { state: 'handing-off' }, failed: { state: 'failed', error: '文件被占用' }, installing: { state: 'installing' } };
const poll = (st) => ['轮询到 ' + (st?.state || '空'), () => { H.updateState = st; tickTimers(); }];
for (const [side, make] of [['桌面', desk({ sec: 'connect', sp: null })], ['手机', () => about.createUpdate()]]) {
  for (const [n, st] of Object.entries(STATES)) add(`${side}更新 · 打开时 ${n}`, make, [poll(st), poll({ state: 'downloading', pct: 80 }), poll({ state: 'ready', ...note })], { set: { updateState: st } });
  add(`${side}更新 · 下载途中各种状态`, make, [poll({ state: 'waiting-idle', live: 1 }), poll({ state: 'handing-off' }), poll({ state: 'none' })], { set: { updateState: { state: 'downloading', pct: 1 } } });
  add(`${side}更新 · 交接到安装`, make, [poll({ state: 'handing-off' }), poll({ state: 'installing' })], { set: { updateState: { state: 'waiting-idle' } } });
  const click = ['点按钮', (c) => (c.onUpdate || c.onUpClick)()];
  const CHECKS = {
    有新版: { available: true, latest: { code: 702 } }, 有新版但没带版本: { available: true }, 已是最新: { available: false }, 回空: null,
    查不到上游: { available: false, latest: { feed: { ok: false, checkedAt: 1, error: '超时' } } }, 上游还没查过: { available: false, latest: { feed: { ok: false } } },
    签名不同: { available: false, blocked: true }, 服务器没有包: { available: false, noBuild: true }, 比服务器新: { available: false, appNewer: true },
  };
  for (const [n, r] of Object.entries(CHECKS)) add(`${side}更新 · 检查：${n}`, make, [click, ['再点一次', (c) => (c.onUpdate || c.onUpClick)()]], { answers: { check: r } });
  add(`${side}更新 · 检查：包名不同`, make, [click], { answers: { check: { available: false, blocked: true } }, info: { blockedReason: 'package' } });
  add(`${side}更新 · 检查：抛错`, make, [click, click], { answers: { check: () => { throw new Error("Error invoking remote method 'update:check': Error: 没配对"); } } });
  add(`${side}更新 · 下载：抛错`, make, [click], { answers: { check: CHECKS.有新版, startUpdate: () => { throw new Error('x'); } } });
  add(`${side}更新 · 下载：没有静默下载`, make, [click], { set: { silent: false }, answers: { check: CHECKS.有新版 } });
  const INSTALLS = { 取消: { cancelled: true }, 没装成: { ok: false, error: '服务器没有应答' }, 等空闲: { waiting: true, live: 3 }, 已启动: { ok: true }, 回空: null };
  for (const [n, r] of Object.entries(INSTALLS)) add(`${side}更新 · 安装：${n}`, make, [click, poll({ state: 'waiting-idle', live: 1 })], { set: { updateState: { state: 'ready', ...note } }, answers: { install: r } });
}
for (const [n, r] of [['撤回', { ok: true }], ['撤不回', { ok: false, error: '已在安装' }], ['旧客户端', null]]) add('桌面更新 · 取消等待：' + n, desk({ sp: null }), [['取消等待', (c) => c.onCancelWait()], poll({ state: 'ready' })], { set: { updateState: { state: 'waiting-idle' } }, answers: { cancelWait: r } });
add('桌面更新 · 立即安装', desk({ sp: null }), [['立即安装', (c) => c.installNow('now')]], { set: { updateState: { state: 'waiting-idle' } }, answers: { install: { ok: true } } });
add('桌面更新 · 自动检查开关', desk({ sp: null }), [['关', (c) => c.onAutoUp(false)], ['开', (c) => c.onAutoUp(true)]]);

let pct = 10;
const oldShell = { startUpdate() {}, updateProgress: () => pct };
const oldPoll = (p) => ['进度 ' + p, () => { pct = p; tickTimers(); }];
for (const end of [100, -2]) add('手机更新 · 老壳下载到 ' + end, () => about.createUpdate(), [['点按钮', (c) => c.onUpClick()], oldPoll(30), oldPoll(end)], { set: { silent: false }, android: oldShell, answers: { check: { available: true } } });
add('手机更新 · 老壳下载抛错', () => about.createUpdate(), [['点按钮', (c) => c.onUpClick()]], { set: { silent: false }, android: oldShell, answers: { check: { available: true }, startUpdate: () => { throw new Error('x'); } } });
add('手机更新 · 丢弃与停表', () => about.createUpdate(), [['丢弃', (c) => c.discardUpdate()], ['停表', (c) => c.stopPoll()]], { set: { updateState: { state: 'downloading', pct: 5 } } });
add('手机更新 · 老壳丢不掉', () => about.createUpdate(), [['丢弃', (c) => c.discardUpdate()], ['停表', (c) => c.stopPoll()]], { set: { canCancel: false, updateState: { state: 'downloading', pct: 5 } } });

// —— 手机：关于 ——
let S;
const aboutOf = (plat) => () => { S = { plat, nav: box({ stack: ['root'] }) }; const c = about.createAbout(S); c.watchOpen(); c.watchBase(); return c; };
for (const plat of ['android', 'web']) for (const kind of ['admin', 'user', 'none']) add(`手机关于 · ${plat} · ${kind}`, aboutOf(plat), [
  ['进关于', () => { S.nav.stack = ['root', 'about']; }],
  ['展开扫码', (c) => { c.connectOpen = true; }],
  ['换了地址', () => { H.base = 'http://192.168.1.9:8787'; H.baseChanged(); }],
  ['填地址', (c) => c.openAddr()],
  ['切自动更新', (c) => c.toggleAutoUp()],
  ['开切换面板', () => { ui.serverSwitcherOpen = true; }],
  ['离开', () => { S.nav.stack = ['root']; }],
], { kind, answers: { 'GET /api/app/desktop': { available: true } }, set: { srvInfo: INFO } });
add('手机关于 · 桌面包接口失败', aboutOf('web'), [['进关于', () => { S.nav.stack = ['root', 'about']; }]], { answers: { 'GET /api/app/desktop': () => { throw new Error('x'); } } });
add('手机关于 · 小工具', aboutOf('web'), [['算几样', (c) => { H.log([c.withTok('/x'), c.mb(0), c.mb(5e6), c.mb(5e8), c.fmtDay(0), c.fmtDay(new Date(2026, 0, 2).getTime())].join(' | ')); }]]);

// —— 手机：反馈 ——
const files = (...l) => ({ target: { files: l, value: 'x' } });
const IMG = { name: 'a.png', type: 'image/png' }, VID = { name: 'b.mp4', type: 'video/mp4' }, TXT = { name: 'c.txt', type: 'text/plain' };
const fb = () => about.createFeedback();
const open = ['打开', (c) => c.openFeedback()], submit = ['提交', (c) => c.submitFeedback()];
add('手机反馈 · 写字、附件、勾选、提交、关掉', fb, [open, ['写字', (c) => { c.fbText = ' 你好 '; }], ['加附件', (c) => c.onFbFiles(files(IMG, TXT, VID))],
  ['移除一个', (c) => c.removeFbAtt(c.fbAtts[0])], ['勾选', (c) => { c.fbConsent = true; }], submit, submit, open],
{ answers: { upload: (n) => ({ path: '/up/' + n }), 'POST /api/feedback': { ok: true, upstream: 'queued' } }, set: { fbUp: { mode: 'push' } } });
add('手机反馈 · 没写内容', fb, [open, submit]);
add('手机反馈 · 附件还在传', fb, [open, ['加附件', (c) => { c.onFbFiles(files(VID)); }], submit], { answers: { upload: () => new Promise(() => {}) } });
add('手机反馈 · 附件失败', fb, [open, ['加附件', (c) => c.onFbFiles(files(VID))]], { answers: { upload: () => { throw new Error('x'); } } });
add('手机反馈 · 没开转发时勾选不带出去', fb, [open, ['写字', (c) => { c.fbText = 'x'; c.fbConsent = true; }], submit], { set: { fbUp: { mode: 'local' } } });
for (const [n, r] of [['服务器拒绝', { ok: false, error: '太长' }], ['抛错', () => { throw Object.assign(new Error('boom'), { body: { error: '没有权限' } }); }], ['断线', () => { throw null; }]]) add('手机反馈 · 提交失败：' + n, fb, [open, ['写字', (c) => { c.fbText = 'x'; }], submit], { answers: { 'POST /api/feedback': r } });
add('手机反馈 · 去向开关', fb, [['没读到时点', (c) => c.toggleFbUp()], open, ['关', (c) => c.toggleFbUp()], ['开', (c) => c.toggleFbUp()], ['没改成', (c) => { H.fbUpErr = '修改失败'; return c.toggleFbUp(); }]], { set: { fbUp: { mode: 'push' } } });

// 基准里不许混进当时的时刻
const clean = (v) => JSON.parse(JSON.stringify(v));
const expected = !UPDATE && existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
const got = {};
for (const [name, run] of Object.entries(cases)) {
  test(name, async () => {
    got[name] = clean(await run());
    if (UPDATE) return;
    assert.ok(expected, '没有基准：先用 UPDATE_CHAR_BASELINE=1 生成');
    assert.deepEqual(got[name], expected[name]);
  });
}
test('基准与场景一一对应', () => {
  if (UPDATE) { writeFileSync(BASELINE, '{\n' + Object.entries(got).map(([k, v]) => JSON.stringify(k) + ': [\n' + v.map((x) => ' ' + JSON.stringify(x)).join(',\n') + '\n]').join(',\n') + '\n}\n'); return; }
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(cases).sort());
});
