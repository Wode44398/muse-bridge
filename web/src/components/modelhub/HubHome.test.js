// 模型中心首页（HubHome.svelte）的模板逻辑——服务端渲染成 HTML 再看结构，不起浏览器：
//   · 连着老服务端（v1 的总览：没有 v / studio 键，服务不带 counts、模型不带 kind）：顶上一行「服务器版本较旧…」，
//     服务行照常列出、数量按文本算；v2 上没有这一行
//   · Studio 的服务列表读不出（studioErr）：在 Studio 那几行的位置出一行报错 + 重试，不算「空」
//   · 副行：域名单独包一层（窄处让位给数量）；没有数量可说时标 solo（窄处留着）
//   · 行尾的 agent 图标用 18；两套外壳各用各的开关
//   · ChatGPT 订阅的服务：副行写账号邮箱（不是主机名）、不报「缺 Key」，要重新登录的账号给提醒
// 做法：用 svelte 编译器把真的 HubHome.svelte 与 modelHub.svelte.js 编成服务端模块，子组件与其余依赖换成桩。
// 点击、筛选切换、动效这些要 DOM 的不在这里测（见 lib/modelHub.test.js 测状态层的那一半）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const WEB = join(here, '..', '..', '..');
const require = createRequire(join(WEB, 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(join(svelteRoot, ...p)).href;
const SV = {
  'svelte': url('src', 'index-server.js'),
  'svelte/internal/server': url('src', 'internal', 'server', 'index.js'),
  'svelte/internal/disclose-version': url('src', 'internal', 'disclose-version.js'),
  'svelte/internal/flags/legacy': url('src', 'internal', 'flags', 'legacy.js'),
};
// svelte 的包名换成绝对地址（临时目录里没有 node_modules）；import 的 .svelte 换成编译出来的 .svelte.js
const fix = (code) => code
  .replace(/(from|import)\s+['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, kw, s) => (SV[s] ? `${kw} '${SV[s]}'` : m))
  .replace(/(from\s+['"][^'"]+\.svelte)(['"])/g, '$1.js$2');
const { compile, compileModule } = await import(url('src', 'compiler', 'index.js'));
const { render } = await import(url('src', 'server', 'index.js'));

const dir = mkdtempSync(join(tmpdir(), 'hubhome-test-'));
const put = (rel, code) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, code); };
const comp = (rel, src) => put(rel + '.js', fix(compile(src, { filename: rel, generate: 'server' }).js.code));
const mod = (rel, src) => put(rel, fix(compileModule(src, { filename: rel, generate: 'server' }).js.code));
put('package.json', '{"type":"module"}');

// 目录结构照真的摆（HubHome 用相对路径 import）
const MH = 'web/src/components/modelhub/';
comp(MH + 'HubHome.svelte', readFileSync(join(here, 'HubHome.svelte'), 'utf8'));
mod('web/src/lib/modelHub.svelte.js', readFileSync(join(WEB, 'src', 'lib', 'modelHub.svelte.js'), 'utf8'));
mod('web/src/lib/modelHubBalance.svelte.js', readFileSync(join(WEB, 'src', 'lib', 'modelHubBalance.svelte.js'), 'utf8'));
put('web/src/lib/motion.js', readFileSync(join(WEB, 'src', 'lib', 'motion.js'), 'utf8'));
// —— 桩：子组件只把收到的参数印成属性 ——
comp(MH + 'BrandLogo.svelte', '<script>let { logo = "", name = "", size = 36 } = $props();</script><i class="logo" data-logo={logo} data-size={size}>{name}</i>');
comp(MH + 'AgentStack.svelte', '<script>let { agents = [], size = 16 } = $props();</script><i class="stack" data-agents={agents.join(",")} data-size={size}></i>');
put(MH + 'kindIcons.js', 'export const KIND_ICON = { text: "", image: "", video: "", voice: "", music: "" };');
put(MH + 'chatgptKit.js', readFileSync(join(here, 'chatgptKit.js'), 'utf8'));
comp('web/src/desktop/kit/DSwitch.svelte', '<script>let { checked = false } = $props();</script><i class="dsw" data-on={checked}></i>');
comp('web/src/components/ios27/Toggle.svelte', '<script>let { checked = false, label = "" } = $props();</script><i class="tgl" data-on={checked} data-label={label}></i>');
comp('web/src/components/ios27/Segmented.svelte', '<script>let { options = [], value = "" } = $props();</script><i class="iseg" data-val={value} data-opts={options.map((o) => o.label).join(",")}></i>');
comp('web/src/components/ios27/Sym.svelte', '<i class="sym"></i>');
comp(MH + 'HsSeg.svelte', '<script>let { options = [], value = "" } = $props();</script><i class="hseg" data-val={value} data-opts={options.map((o) => o.label).join(",")}></i>');
comp(MH + 'search/HubSearch.svelte', '<script>let { shell = "desk" } = $props();</script><div class="hub-search-stub" data-shell={shell}></div>');
put('web/src/lib/modelHubSearch.svelte.js', 'export const hubSearch = {}; export const loadHubSearch = async () => {};');
// —— 桩：别的状态层（数据由测试经 globalThis 现配）——
put('web/src/lib/claudeProviders.svelte.js', `export const cp = globalThis.__cp;
export const loadProviders = async () => {}; export const updateProvider = async () => {}; export const deleteProvider = async () => {};
export const canUseCustomApi = () => true; export const cpSummaryText = () => '';`);
put('web/src/lib/dimensioSettings.svelte.js', `export const ds = { rev: 0 }; export const loadDimensio = async () => {};
export const dimReady = () => globalThis.__dim.ready; export const keyVendors = () => globalThis.__dim.vendors;
export const canSetKey = () => true; export const openInDimensio = () => {}; export const customSummary = () => '';`);
put('web/src/lib/bus.js', 'export const busOn = () => () => {};');
put('web/src/lib/ownKeys.js', readFileSync(join(WEB, 'src', 'lib', 'ownKeys.js'), 'utf8'));
put('web/src/lib/modelHubAdopt.js', 'export const adoptDimensioService = async () => null;');
put('web/src/lib/agentSettings.svelte.js', 'export const ags = { poolOk: false, accounts: [], usage: {}, localAuthed: null }; export const loadPool = async () => {}; export const loadUsage = async () => {}; export const visibleClaudeAccounts = (a = ags.accounts) => a;');
put('web/src/lib/settingsNav.svelte.js', 'export const openSettings = () => {}; export const openSettingsFromChat = () => true;');
put('web/src/lib/pluginPanels.svelte.js', 'export const pluginPanels = { list: [] }; export const watchPluginPanels = () => {}; export const openPluginStandalone = async () => {}; export const inAndroidApp = () => false; export const panelTitle = (p) => p?.title || "";');
put('web/src/lib/state.svelte.js', 'export const me = { get kind() { return globalThis.__me; } };');
put('web/src/lib/whoChange.svelte.js', 'export const onWhoChange = () => {};');
put('web/src/lib/lastKnown.js', 'export const recall = () => undefined; export const remember = () => {}; export const forget = () => {};');
put('web/src/lib/latestRead.js', readFileSync(join(WEB, 'src', 'lib', 'latestRead.js'), 'utf8'));
put('web/src/lib/api.js', 'export const api = { get: async () => ({}), post: async () => ({}) };');
put('web/src/lib/dialogs.js', 'export const uiConfirm = async () => false; export const uiAlert = async () => {};');
put('web/src/lib/toast.svelte.js', 'export const showToast = () => {};');
// t() 照填占位；tr() 加个记号，看得出运行时文案确实走了 tr
put('web/src/lib/i18n.js', `export const t = (s, p) => s.replace(/\\{(\\w+)\\}/g, (m, k) => (p && k in p ? p[k] : m));
export const tc = (ctx, s, p) => t(s, p);
export const tr = (s) => 'tr:' + s;`);
put('src/model-knowledge/brands.mjs', 'export const providerOf = () => null; export const providerInfo = () => null; export const vendorInfo = () => null;');

globalThis.__me = 'admin';
globalThis.__cp = { ok: false, err: '', providers: [], shared: [], presets: [], canShare: true, member: false, maxProviders: 0 };
globalThis.__dim = { ready: false, vendors: [] };
const H = await import(pathToFileURL(join(dir, 'web', 'src', 'lib', 'modelHub.svelte.js')).href);
const B = await import(pathToFileURL(join(dir, 'web', 'src', 'lib', 'modelHubBalance.svelte.js')).href);
const Home = (await import(pathToFileURL(join(dir, MH + 'HubHome.svelte.js')).href)).default;

const EMPTY = { ok: true, known: true, member: false, own: null, max: 0, v2: true, loading: false, err: '', studioErr: '', vertex: null, services: [], claude: [], dimensio: [], studio: [], plugins: [], builtins: null };
const setHub = (o) => Object.assign(H.hub, EMPTY, o);
// 去掉 svelte 的注释锚点与作用域类名，断言好写
const html = (shell = 'desk') => render(Home, { props: { shell } }).body
  .replace(/<!--.*?-->/g, '').replace(/ svelte-[a-z0-9]+/g, '');
const OLD = '服务器版本较旧，请更新后再添加服务或修改模型';
const names = (h) => [...h.matchAll(/<span class="hh-name">([^<]*)<\/span>/g)].map((m) => m[1]);
const rowOf = (h, name) => {
  const rows = h.split('<div class="hh-row').slice(1).map((s) => '<div class="hh-row' + s);
  return rows.find((r) => r.includes(`<span class="hh-name">${name}</span>`)) || '';
};

const SVC = {
  id: 'h-1', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', host: 'openrouter.ai', enabled: true, authStyle: 'bearer',
  lines: [{ enabled: true, hasKey: true }], models: [{ id: 'a', kind: 'text', agents: ['claude'] }],
  counts: { text: 5, image: 2 }, agents: ['claude', 'dimensio', 'studio'],
};

test('v2：没有「服务器版本较旧」；域名单独包一层、后面跟数量；行尾 agent 图标 18', () => {
  setHub({ services: [SVC] });
  const h = html();
  assert.ok(!h.includes(OLD));
  const row = rowOf(h, 'OpenRouter');
  assert.match(row, /<span class="hh-subt"><span class="hh-host">openrouter\.ai · <\/span>文本 5 · 图像 2<\/span>/);
  assert.match(row, /<i class="stack" data-agents="claude,dimensio,studio" data-size="18">/);
  assert.match(row, /class="hh-hit"[^>]*aria-label="编辑 OpenRouter"/);
});

test('副行：没有数量可说时域名标 solo（窄处不藏，免得副行空掉）；Vertex 的说明不算域名', () => {
  setHub({
    services: [{ ...SVC, models: [], counts: {}, agents: [] }],
    vertex: { configured: true, enabled: true, agents: ['claude'], models: ['gemini-x', 'gemini-y'] },
  });
  const h = html();
  assert.match(rowOf(h, 'OpenRouter'), /<span class="hh-host solo">openrouter\.ai<\/span><\/span>/);
  const vx = rowOf(h, 'Vertex AI');
  assert.ok(!vx.includes('hh-host'), 'Google Cloud 是说明，不是域名');
  assert.match(vx, /<span class="hh-subt">Google Cloud · 文本 2<\/span>/);
});

test('老服务端（v1 的总览）：顶上一行状态；服务照常列出，不带 counts / kind 的按文本数', () => {
  setHub({
    v2: false, studio: null,
    services: [{ id: 'h-9', name: '老服务', baseUrl: 'https://api.example.com/v1', enabled: true, authStyle: 'bearer',
      lines: [{ enabled: true, hasKey: true }], models: [{ id: 'gpt-x' }, { id: 'gpt-y' }], agents: ['claude', 'dimensio'] }],
  });
  assert.equal(H.hubLegacy(), true);
  const h = html();
  assert.match(h, new RegExp(`<div class="hh-note hh-note-plain" role="status"><span class="hh-note-tx">${OLD}</span></div>`));
  const row = rowOf(h, '老服务');
  assert.match(row, /<span class="hh-host">api\.example\.com · <\/span>文本 2<\/span>/, 'v1 的模型没有 kind：按文本算，筛「文本」时这一行还在');
  assert.match(row, /<i class="dsw" data-on="true">/, '启停照常');
  assert.match(row, /class="hh-hit"/, '行还是可点的（点了弹同一句，不进服务浮层）');
  // 状态行在筛选条之上
  assert.ok(h.indexOf(OLD) < h.indexOf('class="hh-strip"'));
});

test('老服务端 + 一个服务都没有：空态上面也有那行状态', () => {
  setHub({ v2: false, studio: null });
  const h = html();
  assert.ok(h.includes(OLD));
  assert.ok(h.includes('hh-empty'));
});

test('studioErr：在 Studio 那几行的位置出一行报错（走 tr）+ 重试；排在 dimensio 之后、插件之前；不算空', () => {
  setHub({
    services: [SVC],
    dimensio: [{ id: 'd-1', name: '自建', protocol: 'openai', host: 'd.example.com', models: 2, shared: false, kinds: { text: 2 } }],
    studio: [], studioErr: '读不出 Media Studio 的服务',
    plugins: [{ id: 'k', name: '插件服务', plugin: '某插件', agents: ['claude'], models: 1 }],
  });
  const h = html();
  assert.deepEqual(names(h), ['OpenRouter', '自建', 'Media Studio', '插件服务']);
  const row = rowOf(h, 'Media Studio');
  assert.match(row, /<span class="hh-subt warn">tr:读不出 Media Studio 的服务<\/span>/);
  assert.match(row, /<button type="button" class="hh-go">重试<\/button>/);
  assert.ok(!row.includes('hh-hit'), '这一行不是服务，点不开');

  // 只有这一行时也不落到空态（空态会让人以为 Studio 里一个服务都没有）
  setHub({ studio: [], studioErr: '读不出 Media Studio 的服务' });
  const only = html();
  assert.ok(!only.includes('hh-empty'));
  assert.deepEqual(names(only), ['Media Studio']);

  // 读得出来就没有这一行；托管给模型中心的 Studio 服务不单列
  setHub({ services: [SVC], studio: [
    { id: 's-1', name: '托管的', managed: true, hubRef: 'h-1', enabled: true, kinds: { image: 1 }, models: 1 },
    { id: 's-2', name: '本机图像模型', dialect: 'local', enabled: true, shared: true, kinds: { image: 1 }, models: 1, adoptable: false },
  ] });
  assert.deepEqual(names(html()), ['OpenRouter', '本机图像模型']);
});

test('「改为共用」只出在能收编的行上；dimensio 的行带着协议（Gemini 接口的确认框措辞不同）', () => {
  setHub({
    claude: [{ id: 'p-1', name: 'C 专用', host: 'c.example.com', enabled: true, shown: true, hasKey: true, models: 2, kinds: { text: 2 } },
      { id: 'p-2', name: 'C 已隐藏', host: 'c2.example.com', enabled: true, shown: false, hasKey: true, models: 2, kinds: { text: 2 } }],
    dimensio: [{ id: 'd-1', name: 'D 自建', protocol: 'gemini', host: 'd.example.com', models: 1, kinds: { text: 1 } }],
    studio: [{ id: 's-1', name: 'S 可收编', host: 's.example.com', enabled: true, hasKey: true, kinds: { image: 2 }, models: 2, adoptable: true },
      { id: 's-2', name: 'S 本机', dialect: 'local', enabled: true, kinds: { image: 1 }, models: 1, adoptable: false }],
  });
  const h = html();
  const has = (name) => rowOf(h, name).includes('class="hh-adopt"');
  assert.equal(has('C 专用'), true);
  // 收编过的原件服务端已经不列了（迁移台账）；还列着的都没并进来，隐藏着的也一样交给模型中心
  assert.equal(has('C 已隐藏'), true);
  assert.equal(has('D 自建'), true);
  assert.equal(has('S 可收编'), true);
  assert.equal(has('S 本机'), false, '老服务端（总览里没有 builtins）的本机服务照旧走 Studio 自己的面板');
  assert.equal(H.adoptReach('dimensio', 'gemini'), 'origin');
});

test('统一入口：新服务端带 builtins 时 Studio 的 Vertex / 本机不单列成 Studio 服务——Vertex 的媒体模型记在 Vertex 那一行，本机是自己一行', () => {
  setHub({
    vertex: { enabled: true, configured: true, agents: ['claude'], models: ['gemini-x'] },
    studio: [{ id: 'p-v', name: 'Google Vertex AI', dialect: 'vertex', builtin: 'vertex', enabled: true, kinds: { image: 2 }, models: 2 },
      { id: 'p-l', name: '本机图像模型', dialect: 'local', builtin: 'local', enabled: true, kinds: { image: 1 }, models: 1 }],
    builtins: [
      { id: 'p-v', name: 'Google Vertex AI', dialect: 'vertex', enabled: true, shared: false, models: [{ id: 'imagen', kind: 'image', enabled: true }, { id: 'veo', kind: 'video', enabled: false }] },
      { id: 'p-l', name: '本机图像模型', dialect: 'local', enabled: true, shared: false, models: [{ id: 'qwen', kind: 'image', enabled: true }] },
    ],
  });
  const h = html();
  assert.deepEqual(names(h), ['Vertex AI', '本机图像模型']);
  const vx = rowOf(h, 'Vertex AI');
  assert.ok(vx.includes('文本 1') && vx.includes('图像 1') && !vx.includes('视频'), '只数打开的媒体模型');
  assert.ok(!rowOf(h, '本机图像模型').includes('class="hh-adopt"'));
});

test('两套外壳：desk 用 DSwitch，ios 用 Toggle（带读屏名字）', () => {
  setHub({ services: [SVC] });
  const d = html('desk');
  assert.match(d, /<div class="hh desk">/);
  assert.ok(d.includes('class="dsw"') && !d.includes('class="tgl"'));
  const i = html('ios');
  assert.match(i, /<div class="hh ios">/);
  assert.match(i, /<i class="tgl" data-on="true" data-label="启用 OpenRouter">/);
  assert.ok(!i.includes('class="dsw"'));
});

test('成员（没有总览、有自己的 Claude 服务）：不出「服务器版本较旧」，自己的服务行同样把域名包一层', () => {
  setHub({ ok: false, v2: false });
  globalThis.__me = 'user';
  Object.assign(globalThis.__cp, { ok: true, providers: [{ id: 'p-1', name: '我的', baseUrl: 'https://api.mine.com/v1', enabled: true, hasKey: true,
    models: [{ id: 'm', enabled: true, kind: 'chat' }] }] });
  try {
    const h = html('ios');
    assert.ok(!h.includes(OLD));
    assert.match(rowOf(h, '我的'), /<span class="hh-host">api\.mine\.com · <\/span>文本 1<\/span>/);
    assert.ok(h.includes('我的服务'));
  } finally {
    globalThis.__me = 'admin';
    Object.assign(globalThis.__cp, { ok: false, providers: [] });
  }
});

// —— 成员自己那一份 ——
const asMember = (cp, fn) => {
  globalThis.__me = 'user';
  Object.assign(globalThis.__cp, { ok: true, member: true, canShare: false, own: null, providers: [], shared: [], ...cp });
  try { return fn(); }
  finally { globalThis.__me = 'admin'; Object.assign(globalThis.__cp, { ok: false, member: false, canShare: true, own: null, providers: [], shared: [] }); }
};
const OPEN = { ok: true, why: '', text: '' };
const CLAUDE = { id: 'p-1', name: '我的 Claude', host: 'c.example.com', enabled: true, shown: true, hasKey: true, models: 2, kinds: { text: 2 } };

test('成员有自己那一份：服务、没交过去的 Claude 与 Studio 服务同一张卡；没有搜索资源那一栏；管理员共享的在下面', () => asMember({
  providers: [{ id: 'p-1', name: '我的 Claude', enabled: true, models: [] }], shared: [{ id: 'p-9', name: '共享的', models: [{ id: 'x' }], enabled: true }],
}, () => {
  setHub({ member: true, own: OPEN, max: 20, dimensio: null, services: [{ ...SVC, agents: ['claude'] }], claude: [CLAUDE],
    studio: [{ id: 's-1', name: '我的 fal', host: 'fal.run', enabled: true, hasKey: true, kinds: { image: 2 }, models: 2 }] });
  const h = html('ios');
  assert.deepEqual(names(h), ['OpenRouter', '我的 Claude', '我的 fal', '共享的']);
  assert.ok(!h.includes('搜索资源'));
  assert.ok(h.includes('class="hh-add"'));
  // 没交过去不是毛病：成员的不自动并（没有沙箱的那天只有这一份还能用），不标警示；照旧能开关、能编辑，也能改为共用
  const c = rowOf(h, '我的 Claude');
  assert.ok(!c.includes('未接入模型中心') && c.includes('data-label="启用 我的 Claude"') && c.includes('class="hh-adopt"') && c.includes('aria-label="编辑 我的 Claude"'));
  assert.ok(!rowOf(h, '共享的').includes('hh-hit'));
  // Media Studio 的同样：点开在它的编辑器里改；Vertex 不是「地址 + Key」，点得开、不能改为共用
  const f = rowOf(h, '我的 fal');
  assert.ok(f.includes('aria-label="编辑 我的 fal"') && f.includes('class="hh-adopt"') && !f.includes('未接入模型中心'));
  setHub({ member: true, own: OPEN, max: 20, services: [], studio: [{ id: 's-2', name: '我的 Vertex', dialect: 'vertex', enabled: true, kinds: { image: 1 }, models: 1 }] });
  const v = rowOf(html('ios'), '我的 Vertex');
  assert.ok(v.includes('aria-label="编辑 我的 Vertex"') && !v.includes('hh-adopt"'));
}));

test('服主停用了自带 Key：两处的服务都列着，只剩删除；顶上写明原因与「重新启用后恢复」；没有添加', () => {
  const own = { ok: false, why: 'disabled', text: '管理员已停用成员自己的 API Key' };
  asMember({ own, providers: [{ id: 'p-1', name: '我的 Claude', enabled: true, models: [] }] }, () => {
    setHub({ member: true, own, services: [SVC], claude: [CLAUDE], studio: [{ id: 's-1', name: '我的 fal', enabled: true, hasKey: true, kinds: { image: 1 }, models: 1 }] });
    const h = html('ios');
    assert.ok(h.includes('tr:管理员已停用成员自己的 API Key。已添加的服务暂停使用，重新启用后恢复。'));
    assert.ok(!h.includes('hh-add"') && !h.includes('class="tgl"') && !h.includes('hh-adopt"') && !h.includes('hh-hit'));
    for (const n of ['OpenRouter', '我的 Claude', '我的 fal']) assert.ok(rowOf(h, n).includes(`aria-label="删除 ${n}">删除<`), n);
    // 没存过模型中心的服务：退回原来那种视图，同样只剩删除
    setHub({ ok: false, member: true, own });
    const b = html('ios');
    assert.ok(b.includes('重新启用后恢复') && !b.includes('hh-add"'));
    assert.ok(rowOf(b, '我的 Claude').includes('aria-label="删除 我的 Claude">删除<'));
  });
});

test('只缺沙箱：模型中心那份停着，Claude 自己的服务照常；没存过时写明共用的服务为什么没有', () => {
  const own = { ok: false, why: 'off', text: '需由管理员先启用成员沙箱' };
  asMember({ own: OPEN, providers: [{ id: 'p-1', name: '我的 Claude', enabled: true, models: [] }] }, () => {
    setHub({ member: true, own, services: [SVC], claude: [CLAUDE] });
    const h = html('ios');
    const said = '此处仅可添加供 Claude 使用的服务。多个 agent 共用的服务暂不可用：tr:需由管理员先启用成员沙箱。';
    assert.ok(h.includes(said) && !h.includes('重新启用后恢复') && h.includes('class="hh-add"'), '他自己的 Claude 服务照常能加');
    assert.ok(rowOf(h, 'OpenRouter').includes('aria-label="删除 OpenRouter">删除<'));
    const c = rowOf(h, '我的 Claude');
    assert.ok(c.includes('data-label="启用 我的 Claude"') && c.includes('hh-hit') && !c.includes('hh-adopt"') && !c.includes('删除'));
    setHub({ ok: false, member: true, own });
    const b = html('ios');
    assert.ok(b.includes(said) && b.includes('class="hh-add"') && rowOf(b, '我的 Claude').includes('data-label="启用 我的 Claude"'));
  });
});

test('ChatGPT 订阅：副行写账号邮箱、不报缺 Key；多个账号写「邮箱 等 N 个账号」；要重新登录的给提醒', () => {
  const acc = (o) => ({ lineId: 'l1', email: 'a@x.com', label: 'a@x.com', enabled: true, status: 'ok', statusText: '', ...o });
  const cg = (accounts) => ({
    ...SVC, id: 'h-cg', name: 'ChatGPT', kind: 'chatgpt', baseUrl: 'https://api.openai.com/v1', host: 'api.openai.com', brand: null,
    lines: accounts.map((a) => ({ id: a.lineId, label: a.label, baseUrl: '', enabled: a.enabled, hasKey: false })),
    chatgpt: { usageUrl: 'https://chatgpt.com/settings/usage', accounts }, counts: { text: 3 }, agents: ['claude', 'codex'],
  });
  setHub({ services: [cg([acc()])] });
  let row = rowOf(html(), 'ChatGPT');
  assert.match(row, /<span class="hh-host">a@x\.com · <\/span>文本 3<\/span>/);
  assert.ok(!row.includes('api.openai.com'));
  assert.ok(!row.includes('缺少 Key'));
  assert.match(row, /data-logo="openai"/);
  setHub({ services: [cg([acc(), acc({ lineId: 'l2', email: 'b@x.com', label: 'b@x.com', status: 'relogin' })])] });
  row = rowOf(html(), 'ChatGPT');
  assert.match(row, /a@x\.com 等 2 个账号/);
  assert.match(row, /hh-tag hh-tin warn">1 个账号需要重新登录</);
  setHub({ services: [cg([acc({ status: 'missing' })])] });
  assert.match(rowOf(html(), 'ChatGPT'), /hh-tag hh-tin warn">需要重新登录</);
});

test('余额：查到了写在副行的域名后面；用完了多一个提醒；查不到的不写', () => {
  setHub({ services: [{ ...SVC, balance: true }, { ...SVC, id: 'h-2', name: 'DeepSeek', host: 'api.deepseek.com', balance: true }, { ...SVC, id: 'h-3', name: '查不到', host: 'x.com', balance: true }] });
  B.bal['h-1'] = { lines: [{ lineId: 'l', enabled: true, ok: true, items: [{ kind: 'balance', amount: 5.37, currency: 'USD' }, { kind: 'keyLimit', amount: 66.98, total: 100, currency: 'USD' }] }] };
  B.bal['h-2'] = { lines: [{ lineId: 'l', enabled: true, ok: true, items: [{ kind: 'balance', amount: 0, currency: 'CNY' }] }] };
  B.bal['h-3'] = { lines: [{ lineId: 'l', enabled: true, ok: false, error: 'HTTP 401' }] };
  try {
    const h = html();
    assert.match(rowOf(h, 'OpenRouter'), /<span class="hh-host">openrouter\.ai · <\/span>余额 \$5\.37 · 文本 5 · 图像 2<\/span>/);
    assert.ok(!rowOf(h, 'OpenRouter').includes('余额已用尽'));
    assert.match(rowOf(h, 'DeepSeek'), /余额 ¥0\.00/);
    assert.ok(rowOf(h, 'DeepSeek').includes('余额已用尽'));
    assert.match(rowOf(h, '查不到'), /<span class="hh-host">x\.com · <\/span>文本 5 · 图像 2<\/span>/);
  } finally { for (const k of Object.keys(B.bal)) delete B.bal[k]; }
});
