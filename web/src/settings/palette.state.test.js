// 命令面板的设置项：由清单生成。用真的清单、注册表和六个适配层，lib/ 换成记账的桩；.svelte.js 用 svelte 编译器编成客户端模块。
// 钉住三件事：要确认的先问，没写成的抛错、值不动；清单里能就地改的一项不少；不牵出适配层登记表和外壳（快速提问小窗也带着它）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { CLAUDE_SETTINGS } from '../../../src/config/claude-settings.mjs';
import { PAGES } from './manifest/index.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..'), REPO = join(SRC, '..', '..');
const svelteRoot = dirname(createRequire(join(SRC, '..', 'package.json')).resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(join(svelteRoot, 'src', ...p)).href;
const SV = { svelte: url('index-client.js'), 'svelte/internal/client': url('internal', 'client', 'index.js'), 'svelte/internal/disclose-version': url('internal', 'disclose-version.js'), 'svelte/internal/flags/async': url('internal', 'flags', 'async.js') };
const { compileModule } = await import(url('compiler', 'index.js'));

const W = globalThis.__w = { me: { kind: 'admin', user: 'a', agents: null, features: { remoteAdmin: true, multiUser: true } }, off: [], sent: [], fail: null, unsaved: false,
  cs: { ok: true, values: {} }, wall: 'flux' };
globalThis.__reg = CLAUDE_SETTINGS;
/** 用得到行为的几份手写；其余的按被引用的名字自动补空壳 */
const STUBS = {
  'state.svelte.js': `const w = globalThis.__w; export const me = w.me, ui = { theme: 'dark' }, prefs = { clawd: { on: true }, claudeMark: 'clay' }; export const savePrefs = () => {}, agentOn = (a) => !w.off.includes(a), pluginOn = () => true, rootScreen = () => 'home';
    export const manualTheme = () => { prefs.followSys = false; }, setTheme = (v) => { ui.theme = v; }, applyFollowSys = () => {}; export const FLUX_COLORMODES = [], FLUX_SLIDERS = [], FLUX_DEFAULTS = {}, fluxParams = {}; export const applyMe = () => {}, resetFlux = () => {}, saveFlux = () => {}, setHomeMode = () => {};`,
  'i18n.js': `export const t = (s, v) => s.replace(/\\{(\\w+)\\}/g, (m, k) => v?.[k] ?? m); export const tr = (s) => s, tc = (_c, s) => s, lang = () => 'zh', setLang = (v) => { globalThis.__w.lang = v; }, locale = () => 'zh-CN'; export const LANGS = [{ value: 'zh', label: '中' }, { value: 'en', label: 'E' }];`,
  'notices.svelte.js': `export const np = { on: true, inApp: true, sound: true, tone: 'system', vibe: 'a' }; export const setNoticePref = (k, v) => { np[k] = v; }; export const TONES = [{ id: 'drop', label: () => '水滴' }], VIBES = [{ id: 'a', label: () => 'A' }, { id: 'b', label: () => 'B' }], browserPerm = { v: 'default' };
    const kinds = {}; export const kindValue = (k) => kinds[k] ?? true, setKind = (k, v) => { kinds[k] = v; }; export const canPickPhoneTone = () => false, canVibrate = () => false, pickPhoneTone = () => {}, previewTone = () => {}, previewVibe = () => {}, requestBrowserPerm = () => {}, testNotice = () => {};`,
  'wallpaper.svelte.js': `const w = globalThis.__w; export const wp = { ready: true, uploads: [], light: 'flux', get dark() { return w.wall; } }; export const WPLIB = {}, LIGHT_IDS = [], DARK_IDS = ['flux'], DUAL_IDS = ['moon'], spatial = { light: { amp: 1 }, dark: { amp: 1 } };
    export const homeSys = () => 'dark', wpDef = (id) => ({ name: id }), setWp = (_s, v) => { w.wall = v; }, wpHasDepth = () => false, spatialActive = () => false, wpDualActive = () => false, refreshUploads = async () => true, removeUpload = async () => {}, setSpatialAmp = () => {}, setSpatialOn = () => {};`,
  'claudeSettings.svelte.js': `const w = globalThis.__w; export const cs = w.cs; export const applyServerClaudeSettings = (s) => { Object.assign(w.cs.values, s); };`,
  'claudeSettingsView.js': `const w = globalThis.__w, S0 = Object.fromEntries(globalThis.__reg.map((s) => [s.key, s])); export const S = S0; export const val = (k) => w.cs.values[k] ?? S0[k].default, label = (k) => S0[k].label, changed = () => false, visible = () => true, errText = (s) => '服务器说：' + s;
    export const options = (k) => (Array.isArray(S0[k].options) ? S0[k].options : ['a', 'b', 'c', 'd']).map((v) => ({ value: v, label: String(v) }));`,
  'api.js': `const w = globalThis.__w; export const api = { get: async () => (w.reread ? w.reread() : {}), auth: async () => {}, post: async (u, b) => { w.sent.push([u, b]); if (w.fail) throw w.fail; return { settings: b.patch }; } };`,
  'settings/common.js': `export const MARKS = [{ value: 'clay', label: () => '陶土' }, { value: 'classic', label: () => '经典' }];`,
  'lastKnown.js': `export const recall = (k) => globalThis.__w.known?.[k]; export const remember = () => {};`,
  'collab/hub.svelte.js': `export const collabOn = () => true, collabDenied = () => false;`,
  'homeLayout.svelte.js': `export const homeView = () => ({ ordered: [], overflow: [], hidden: new Set() }); export const builtinHomeIcon = () => '', moveHomeEntry = () => {}, resetHomeLayout = () => {}, setHomeHidden = () => {};`,
  'wallpaperTune.svelte.js': `export const WP_TUNE = {}, wpTune = {}; export const tunedIds = () => [], tuneItems = () => [], tuneTitle = () => '', tuneChanged = () => false, resetTune = () => {}, saveTune = () => {}, setTune = () => {};`,
};

const dir = mkdtempSync(join(tmpdir(), 'settings-palette-'));
test.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
const put = (rel, code) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, code); };
put('package.json', '{"type":"module"}');
/** 从 palette.js 出发，settings/ 里的搬真的，lib/ 用桩。回走到过的全部文件 */
const seen = new Set(), want = new Map();
const real = new Set(['web/src/lib/adminUserChange.js', 'web/src/lib/latestRead.js', 'web/src/lib/claudeSettingsAsk.js']);
(function walk(rel) {
  if (seen.has(rel)) return;
  seen.add(rel);
  if (rel.endsWith('.svelte')) { put(rel + '.js', 'export default null;'); return; }
  const src = readFileSync(join(REPO, rel), 'utf8');
  for (const m of src.matchAll(/(?:import|export)\s+(?:([^'";]+?)\s+from\s+)?'(\.[^']+)'/g)) {
    const to = posix.normalize(posix.join(posix.dirname(rel), m[2]));
    if (to.startsWith('web/src/lib/') && !real.has(to)) {
      const names = want.get(to) || want.set(to, new Set()).get(to);
      for (const n of (/\{([^}]*)\}/.exec(m[1] || '')?.[1] || '').split(',')) { const x = n.trim().split(/\s+as\s+/)[0]; if (x) names.add(x); }
    } else walk(to);
  }
  let code = src;
  if (/\.svelte\.js$/.test(rel)) code = compileModule(src, { filename: posix.basename(rel), generate: 'client' }).js.code;
  put(rel, code.replace(/(from\s+|import\s+)['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, a, s) => (SV[s] ? `${a}'${SV[s]}'` : m)).replace(/\.svelte'/g, ".svelte.js'"));
})('web/src/settings/palette.js');
for (const [to, names] of want) {
  const own = STUBS[to.slice('web/src/lib/'.length)] || '';
  assert.ok(existsSync(join(REPO, to)), to);
  put(to, own + '\n' + [...names].filter((n) => !new RegExp(`\\b${n}\\b\\s*(=|,|\\()`).test(own)).map((n) => `export const ${n} = () => undefined;`).join('\n'));
}
globalThis.window ??= {};
const P = await import(pathToFileURL(join(dir, 'web/src/settings/palette.js')).href);
const { setAsker, hold } = await import(pathToFileURL(join(dir, 'web/src/settings/guard.js')).href);
const items = () => P.settingItems(), of = (id) => items().find((x) => x.id === id);

test('只牵出六个适配层：不带登记表、外壳、面板的正文', () => {
  const bad = [...seen].filter((f) => /settings\/(adapters\/index|bundle|SettingsShell|host|context|write|shell\/|ext\/|panels\/(?!agent\/))/.test(f));
  assert.deepEqual(bad, []);
  assert.deepEqual([...seen].filter((f) => /settings\/adapters\/.*\.svelte\.js$/.test(f)).map((f) => posix.basename(f)).sort(),
    ['claude.svelte.js', 'claudeLocal.svelte.js', 'general.svelte.js', 'home.svelte.js', 'look.svelte.js', 'notify.svelte.js']);
});

test('id 不重复；每一项都有名字、去处；去处是清单里真有的页', () => {
  const L = items(), ids = L.map((x) => x.id), pages = new Set(PAGES.map((p) => p.id));
  assert.deepEqual(ids.filter((x, i) => ids.indexOf(x) !== i), []);
  for (const it of L) assert.ok(it.label && it.sec && pages.has(it.secId.split(/[:#@]/)[0]), JSON.stringify([it.id, it.sec, it.label, it.secId]));
});

test('旧面板里就地能改的都还在', () => {
  for (const id of ['look.mode', 'look.motion', 'look.wall', 'general.lang', 'general.fullRes', 'notify.on', 'notify.inApp', 'notify.preview', 'notify.sound', 'claudeLocal.mark', 'claudeLocal.tokRate', 'claudeLocal.clawd'])
    assert.ok(['toggle', 'seg', 'pick'].includes(of(id)?.ctl), id);
  // 注册表里的开关和选择：清单里有一行的，管理员都改得到。差条件才出的（号池开着才有的那几项）给跳转
  const inManifest = new Set(PAGES.flatMap((p) => p.sections.flatMap((s) => s.rows.filter((r) => r.type === 'reg' && r.from === 'claude').map((r) => r.key))));
  const lost = CLAUDE_SETTINGS.filter((s) => inManifest.has(s.key) && (s.type === 'bool' || s.options) && !of('claude.' + s.key)).map((s) => s.key);
  assert.deepEqual(lost, []);
  const jump = items().filter((x) => x.id.startsWith('claude.') && x.ctl === 'go').map((x) => x.id);
  assert.ok(jump.length < 12, jump.join());
});

test('改一项：等服务器确认才算，失败抛出原因、值不动', async () => {
  const s = CLAUDE_SETTINGS.find((x) => x.type === 'bool' && !x.confirm && of('claude.' + x.key)?.ctl === 'toggle'), it = of('claude.' + s.key), was = it.get();
  assert.equal(it.ask(!was), null);
  W.fail = Object.assign(new Error('HTTP 500'), { status: 500, body: { error: '满了' } });
  await assert.rejects(it.set(!was), /服务器说：满了/);
  assert.equal(it.get(), was);
  W.fail = null; W.sent.length = 0;
  await it.set(!was);
  assert.deepEqual(W.sent, [['/api/claude/settings', { patch: { [s.key]: !was } }]]);
  assert.equal(it.get(), !was);
});

test('没有回音：重读一次，读到想要的值算存好；没变写「已还原」；读不到说无法确认', async () => {
  const s = CLAUDE_SETTINGS.find((x) => x.type === 'bool' && !x.confirm && of('claude.' + x.key)?.ctl === 'toggle'), it = of('claude.' + s.key), was = it.get();
  W.fail = Object.assign(new Error('timeout'), { code: 'timeout' });
  W.reread = () => ({ settings: { [s.key]: !was } }); await it.set(!was); assert.equal(it.get(), !was);
  W.reread = () => ({ settings: {} }); await assert.rejects(it.set(was), /已还原/);
  W.reread = () => { throw new Error('断了'); }; await assert.rejects(it.set(was), /无法确认/);
  W.fail = W.reread = null;
});

test('注册表写了 confirm 的：往放宽那边拨先问，往回拨不问（confirm 为 off 的，关掉才是放宽）', () => {
  for (const s of CLAUDE_SETTINGS.filter((x) => x.confirm)) {
    const it = of('claude.' + s.key);
    assert.equal(it.ctl, 'toggle', s.key);
    const loosens = s.confirm !== 'off';
    const q = it.ask(loosens);
    assert.ok(q?.title && q.body && q.yes, s.key);
    assert.equal(it.ask(!loosens), null, s.key);
  }
});

test('「转场动画」这类反着存的，开关和存的值对得上', async () => {
  const it = of('look.motion');
  assert.equal(it.get(), true);
  await it.set(false);
  assert.equal(of('look.motion').get(), false);
});

test('切语言会重载：有没保存的改动先问，不答应就不切', async () => {
  const off = hold({ dirty: () => true, save: () => true, discard() {}, until: 'close' }), un = setAsker(async () => 'stay');
  await of('general.lang').set('en');
  assert.equal(W.lang, undefined);
  off(); un();
  await of('general.lang').set('en');
  assert.equal(W.lang, 'en');
});

test('页的条件和设置页同一份：关掉的分页、别的身份看不到的都不列，上次问到没有的也不列', () => {
  const go = () => items().filter((x) => x.id.startsWith('go.')).map((x) => x.secId);
  assert.ok(go().includes('server/members') && go().includes('agents/codex') && go().includes('shared/models'));
  W.off = ['codex']; assert.ok(!go().some((x) => x.startsWith('agents/codex')));
  W.off = []; W.known = { 'probe.srvAdmin': false }; assert.ok(!go().includes('server/members'));
  W.known = {}; W.me.kind = 'user';
  assert.ok(!go().some((x) => /^server\/(members|health|network)/.test(x)) && go().includes('me/account'));
  W.me.kind = 'none'; assert.deepEqual(items(), []);
  W.me.kind = 'admin';
});
