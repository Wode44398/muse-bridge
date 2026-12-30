// 系统提示词页与换预设的状态：草稿按预设和来源分开存、一次保存全部、预设在别处被删、没存成的字不丢、
// 旧回包不盖新的、连着换预设只发最后一套。真模块用 svelte 编译器编成客户端模块，接口和总线换成桩。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url)), src = join(here, '..', '..', '..'), repo = join(src, '..', '..');
const svelteRoot = dirname(createRequire(join(src, '..', 'package.json')).resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(join(svelteRoot, 'src', ...p)).href;
const SV = { 'svelte': url('index-client.js'), 'svelte/internal/client': url('internal', 'client', 'index.js'), 'svelte/internal/disclose-version': url('internal', 'disclose-version.js'), 'svelte/internal/flags/async': url('internal', 'flags', 'async.js') };
const fix = (code) => code.replace(/(from\s+|import\s+)['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, a, s) => (SV[s] ? `${a}'${SV[s]}'` : m));

const dir = mkdtempSync(join(tmpdir(), 'prompt-desk-test-'));
test.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
const at = (rel) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); return f; };
writeFileSync(at('package.json'), '{"type":"module"}');
for (const [f, code] of Object.entries({
  'api.js': `export const net = { get: null, post: null }; export const api = { get: (u) => net.get(u), post: (u, b, o) => net.post(u, b, o) };`,
  'bus.js': `export const fns = []; export const busOn = (fn) => { fns.push(fn); return () => {}; };`,
  'state.svelte.js': `export const session = { id: '', projectId: '' };`,
  'i18n.js': `export const t = (s, v) => s.replace(/\\{(\\w+)\\}/g, (m, k) => v?.[k] ?? m); export const tr = (s) => s;`,
  'toast.svelte.js': `export const said = []; export const showToast = (s) => { said.push(s); };`,
  'adminUserChange.js': `export const errorText = (e) => e?.message ?? String(e);`,
  'caps.js': `export const loadCaps = async () => ({}); export const claudeDefaultModel = () => 'm';`,
  'codex/api.js': `export const codexApi = { models: async () => ({ merged: [{ id: 'gone', hidden: true }, { id: 'x1', displayName: 'X 1' }, { id: 'x2', isDefault: true }] }), projects: async () => ({ projects: [{ id: 'p', name: 'P', path: 'E:/p' }, { id: 'none', name: '空' }] }) };`,
  'codex/store/state.svelte.js': `export const codex = { sessionId: '', projectId: '' };`,
  'agy/api.js': `export const agyApi = { status: async () => ({}), listProjects: async () => ({ projects: [] }) };`,
  'agy/settings.svelte.js': `export const agyPrefs = { status: null, settings: { defaultModel: 'g2' } }; export const ensureAgySettingsLoaded = async () => {}; export const settingsFallbackCaps = () => ({}); export const settingsModelCatalog = () => [{ models: [{ id: 'g1', name: 'G 1' }] }, { models: [{ id: 'g2', name: 'G 2' }] }];`,
})) writeFileSync(at('web/src/lib/' + f), code);
const P = 'web/src/settings/panels/prompt/';
const EXT = 'web/src/settings/ext/';
for (const rel of [P + 'segs.js', P + 'labels.js', P + 'claude.js', P + 'product.js', EXT + 'codex/prompt-product.js', EXT + 'agy/prompt-product.js', 'src/runtime/claude-prompt/sections.mjs']) writeFileSync(at(rel), readFileSync(join(repo, rel), 'utf8'));
const { compileModule } = await import(url('compiler', 'index.js'));
for (const rel of ['web/src/lib/promptPresets/create.svelte.js', 'web/src/lib/promptPresets.svelte.js', 'web/src/lib/codex/promptPresets.svelte.js', 'web/src/lib/agy/promptPresets.svelte.js', P + 'desk.svelte.js'])
  writeFileSync(at(rel), fix(compileModule(readFileSync(join(repo, rel), 'utf8'), { filename: rel.split('/').pop(), generate: 'client' }).js.code));
const load = (rel) => import(pathToFileURL(join(dir, rel)).href);
const { net } = await load('web/src/lib/api.js'), { session } = await load('web/src/lib/state.svelte.js'), { said } = await load('web/src/lib/toast.svelte.js'), bus = await load('web/src/lib/bus.js');
const lib = await load('web/src/lib/promptPresets.svelte.js'), { createDesk } = await load(P + 'desk.svelte.js');
const { flushSync } = await import(SV.svelte), { effect_root } = await import(SV['svelte/internal/client']);
const { pp } = lib;

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); flushSync(); };
const clone = (x) => JSON.parse(JSON.stringify(x));
const http = (status, error) => Object.assign(new Error(error), { status, body: { error } });
const blank = { body: 'official', text: '', tweak: null, append: '', off: [], tools: 'all', skills: true, md: 'all', mem: 'index', files: [], attach: false };

/** 一台假服务器：save 按 at 拦冲突；gate 里有名字的接口先停住，等测试放行 */
function server(ids = ['a', 'b']) {
  const sv = { rev: 1, list: [{ ...blank, id: 'default', name: '默认', at: 0 }, ...ids.map((id) => ({ ...blank, id, name: '预设' + id, at: 1 }))], posts: [], fail: {}, gate: {}, official: { version: '1', model: 'm', text: '官方正文。' } };
  const wait = (k) => new Promise((go) => { (sv.gate[k] ??= []).push(go); });
  sv.hold = (k) => { sv.gate[k] = []; };
  sv.go = async (k) => { const g = sv.gate[k]; delete sv.gate[k]; g.forEach((f) => f()); await tick(); };
  const all = () => clone({ rev: sv.rev, presets: sv.list, assign: {}, sections: [] });
  sv.edit = (id, patch) => { const p = sv.list.find((x) => x.id === id); Object.assign(p, patch, { at: ++sv.rev }); };
  sv.del = (id) => { sv.list = sv.list.filter((x) => x.id !== id); sv.rev++; };
  net.get = async (u) => {
    if (u.includes('/official')) { const o = clone(sv.official); if (sv.gate.official) await wait('official'); return o; }
    if (u.includes('/pick')) return { applies: true, current: sv.picked ?? 'default', presets: all().presets };
    const r = all(); if (sv.gate.list) await wait('list'); return r;
  };
  net.post = async (u, b) => {
    const k = u.split('/').pop(); b = clone(b); sv.posts.push([k, b]);
    if (sv.gate[k]) await wait(k);
    if (sv.fail[k]) { const e = sv.fail[k]; throw e; }
    if (k === 'preview') return { segs: [], official: null };
    if (k === 'session') { sv.picked = b.preset; return {}; }
    if (k === 'remove') { sv.del(b.id); return { rev: sv.rev, preset: null }; }
    const p = sv.list.find((x) => x.id === b.id); if (!p) throw http(404, '已删除');
    if ((b.baseAt || 0) !== p.at) throw http(409, '别处改过');
    sv.edit(b.id, b.patch); return clone({ rev: sv.rev, preset: p });
  };
  sv.of = (k) => sv.posts.filter(([x]) => x === k).map(([, b]) => b);
  return sv;
}
async function open(ids, cur = 'a') {
  const sv = server(ids); pp.rev = 0; pp.loaded = false; pp.list = []; said.length = 0;
  let desk; const stop = effect_root(() => { desk = createDesk(); desk.watch(); });
  await lib.loadPresets(); flushSync(); desk.pick(cur); await tick();
  return { sv, desk, stop };
}

test('微调和全部重写各有一份草稿；离开时每一套没存的都存', async () => {
  const { sv, desk, stop } = await open();
  sv.edit('a', { body: 'tweak', text: '旧重写', tweak: { base: sv.official, text: '官方正文。' } }); await lib.loadPresets(); flushSync();
  desk.write('微调的字'); assert.equal(desk.dirty, true);
  await desk.setBody('rewrite'); await tick();
  assert.equal(desk.text, '旧重写', '换到重写不带着微调的草稿'); assert.deepEqual(desk.others, ['tweak']);
  desk.write('重写的字');
  desk.pick('b'); await desk.setBody('rewrite'); desk.write('乙的字');
  assert.equal(desk.dirtyAll, true);
  assert.equal(await desk.saveAll(), true); await tick();
  const [a, b] = ['a', 'b'].map((id) => sv.list.find((p) => p.id === id));
  assert.equal(a.tweak.text, '微调的字'); assert.equal(a.text, '重写的字'); assert.equal(b.text, '乙的字');
  assert.equal(desk.dirtyAll, false); stop();
});

test('改回存着的样子就不算没保存；放弃只丢这一档', async () => {
  const { desk, stop } = await open();
  await desk.setBody('rewrite'); desk.write('x'); desk.write(''); assert.equal(desk.draft, null); assert.equal(desk.dirtyAll, false);
  desk.write('y'); desk.forgetAll(); assert.equal(desk.dirtyAll, false); assert.equal(desk.text, ''); stop();
});

test('保存失败：草稿还在，翻到那一套，重试能成', async () => {
  const { sv, desk, stop } = await open();
  await desk.setBody('rewrite'); desk.write('甲'); desk.pick('b');
  sv.fail.save = http(500, '写盘失败');
  assert.equal(await desk.saveAll(), false); assert.equal(desk.cur, 'a'); assert.equal(desk.text, '甲');
  assert.equal(desk.op('draft:rewrite').state, 'failed');
  sv.fail = {}; assert.equal(await desk.op('draft:rewrite').onretry(), true);
  assert.equal(sv.list.find((p) => p.id === 'a').text, '甲'); assert.equal(desk.dirtyAll, false); stop();
});

test('追加指令没存成：字留着、算没保存；重试成功后清掉', async () => {
  const { sv, desk, stop } = await open();
  sv.fail.save = http(500, '写盘失败');
  assert.equal(await desk.put({ append: '写短一点' }), false);
  assert.equal(desk.s.append, '写短一点'); assert.equal(desk.dirtyAll, true);
  sv.fail = {}; assert.equal(await desk.saveAll(), true);
  assert.equal(sv.list.find((p) => p.id === 'a').append, '写短一点'); assert.equal(desk.dirtyAll, false); stop();
});

test('追加指令还在保存就离开、之后才失败：再进来时字还在，能重试', async () => {
  const { sv, desk, stop } = await open();
  sv.hold('save'); sv.fail.save = http(500, '写盘失败');
  const going = desk.put({ append: '写短一点' }); await tick(); stop();
  let again; const stop2 = effect_root(() => { again = createDesk(); again.watch(); }); await tick();
  assert.equal(again.dirtyAll, false);
  await sv.go('save'); assert.equal(await going, false); await tick();
  assert.equal(again.s.append, '写短一点'); assert.equal(again.dirtyAll, true); assert.equal(again.op('append').error, '写盘失败');
  sv.fail = {}; assert.equal(await again.saveAll(), true); await tick();
  assert.equal(sv.list.find((p) => p.id === 'a').append, '写短一点'); assert.equal(again.dirtyAll, false); stop2();
});

test('离开后又回来写了新的：先前那次没存成，不拿旧字盖掉', async () => {
  const { sv, desk, stop } = await open();
  sv.hold('save'); const going = desk.put({ append: '旧' }); await tick(); stop();
  let again; const stop2 = effect_root(() => { again = createDesk(); again.watch(); }); await tick();
  const next = again.put({ append: '新' }); await tick(); await sv.go('save'); await Promise.all([going, next]); await tick();
  assert.equal(again.s.append, '新'); stop2();
});

test('列表类的改动撞上别处的修改：重试在最新那份上再算，不盖掉别处的', async () => {
  const { sv, desk, stop } = await open();
  sv.edit('a', { off: ['media'] });
  assert.equal(await desk.put({ off: (v) => [...v, 'browser'] }), false);
  assert.deepEqual([...desk.s.off], ['media'], '没存成先退回最新内容');
  assert.equal(await desk.op('off').onretry(), true);
  assert.deepEqual(sv.list.find((p) => p.id === 'a').off, ['media', 'browser']); stop();
});

test('预设在别处被删：回到默认并提示，它的草稿不再算没保存；自己删的不提示', async () => {
  const { sv, desk, stop } = await open();
  await desk.setBody('rewrite'); desk.write('甲');
  sv.del('a'); await lib.loadPresets(); await tick();
  assert.equal(desk.cur, 'default'); assert.equal(desk.dirtyAll, false); assert.deepEqual(said, ['该预设已在别处删除']);
  said.length = 0; desk.pick('b'); await tick();
  assert.equal(await desk.drop('b'), true); await tick();
  assert.equal(desk.cur, 'default'); assert.deepEqual(said, []); stop();
});

test('删除途中切到别的预设：留在切过去的那套', async () => {
  const { sv, desk, stop } = await open();
  sv.hold('remove'); const going = desk.drop('a'); await tick();
  desk.pick('b'); await sv.go('remove');
  assert.equal(await going, false); assert.equal(desk.cur, 'b'); stop();
});

test('取官方正文时又选了别的来源：以后选的为准', async () => {
  const { sv, desk, stop } = await open();
  sv.hold('official'); const going = desk.setBody('tweak'); await tick();
  assert.equal(desk.body, 'tweak'); assert.equal(desk.s.body, 'official');
  await desk.setBody('rewrite'); await sv.go('official'); await going;
  assert.equal(desk.body, 'rewrite'); assert.equal(sv.list.find((p) => p.id === 'a').body, 'rewrite');
  assert.equal(sv.list.find((p) => p.id === 'a').tweak, null); stop();
});

test('取官方正文时又写了字：不拿官方的换掉', async () => {
  const { sv, desk, stop } = await open();
  await desk.setBody('rewrite'); sv.hold('official');
  const going = desk.restart(); await tick(); desk.write('自己写的'); await sv.go('official'); await going;
  assert.equal(desk.text, '自己写的'); stop();
});

test('先发的列表回来得晚：不盖掉这边刚存的', async () => {
  const { sv, desk, stop } = await open();
  sv.hold('list'); const going = lib.loadPresets(); await tick();
  assert.equal(await desk.put({ mem: 'off' }), true);
  await sv.go('list'); await going;
  assert.equal(pp.list.find((p) => p.id === 'a').mem, 'off'); assert.equal(pp.rev, sv.rev); stop();
});

test('连着换几套：一次发一个，只补发最后选的；发消息前能等到它落定', async () => {
  const sv = server(['a', 'b', 'c']); session.id = 'S'; pp.picks = {}; pp.moved = {}; await lib.loadPick();
  assert.equal(lib.presetSettled('S'), null);
  sv.hold('session'); const one = lib.choosePreset('a'); lib.choosePreset('b'); const three = lib.choosePreset('c'); await tick();
  assert.equal(lib.currentPreset().id, 'c'); assert.equal(lib.presetMoved(), true);
  // 自己这次换的回声先到：界面不跳回去
  bus.fns.forEach((f) => f({ type: 'claude.prompt-preset', sessionId: 'S', preset: 'a' })); assert.equal(lib.currentPreset().id, 'c');
  let ready = false; const settled = lib.presetSettled('S').then(() => (ready = true)); await tick(); assert.equal(ready, false);
  await sv.go('session'); await Promise.all([one, three, settled]);
  assert.deepEqual(sv.of('session').map((b) => b.preset), ['a', 'c']); assert.equal(lib.presetSettled('S'), null);
});

test('换预设失败：退回服务端认下的那套并说明原因；换回原来那套不算换过', async () => {
  const sv = server(['a']); session.id = 'T'; pp.picks = {}; pp.moved = {}; said.length = 0; await lib.loadPick();
  sv.fail.session = http(409, '工具不同，不能换');
  assert.equal(await lib.choosePreset('a'), false); await tick();
  assert.equal(lib.currentPreset().id, 'default'); assert.equal(lib.presetMoved(), false); assert.deepEqual(said, ['工具不同，不能换']);
  sv.fail = {}; await lib.choosePreset('a'); assert.equal(lib.presetMoved(), true);
  await lib.choosePreset('default'); assert.equal(lib.presetMoved(), false);
});

test('在别的设备上换了预设并发出消息：这边的「下一条消息起生效」跟着消失', async () => {
  server(['a']); session.id = 'U'; pp.picks = {}; pp.moved = {}; await lib.loadPick();
  const say = (ev) => bus.fns.forEach((f) => f(ev));
  say({ type: 'claude.prompt-preset', sessionId: 'U', preset: 'a' });
  assert.equal(lib.currentPreset().id, 'a'); assert.equal(lib.presetMoved(), true);
  say({ type: 'run.start', sessionId: 'V' }); assert.equal(lib.presetMoved(), true);
  say({ type: 'run.start', sessionId: 'U' }); assert.equal(lib.presetMoved(), false); assert.equal(lib.currentPreset().id, 'a');
});

// —— 三家各一份 ——
const { claudeProduct } = await load(P + 'claude.js'), { codexProduct } = await load(EXT + 'codex/prompt-product.js'), { agyProduct } = await load(EXT + 'agy/prompt-product.js');
const { registerAgyPresetChat } = await load('web/src/lib/agy/promptPresets.svelte.js'), { codex } = await load('web/src/lib/codex/store/state.svelte.js');
const say = (ev) => bus.fns.forEach((f) => f(ev));
/** 记下每个请求的地址，回包按这一家给 */
function listen(pick = {}) {
  const urls = [];
  net.get = async (u) => { urls.push(u); return u.includes('/pick') ? { applies: true, current: 'default', presets: [{ ...blank, id: 'default' }, { ...blank, id: 'a' }], ...pick } : { rev: 5, presets: [{ ...blank, id: 'default' }], assign: {}, sections: [] }; };
  net.post = async (u, b) => { urls.push([u, b]); return {}; };
  return urls;
}

test('三家的列表、草稿与总线事件互不相干，各走各的接口', async () => {
  const urls = listen(), all = [claudeProduct, codexProduct, agyProduct].map((p) => p.store);
  for (const { pp: x } of all) { x.loaded = false; x.list = []; x.picks = {}; x.moved = {}; x.draft = null; x.rev = 0; }
  session.id = ''; codex.sessionId = ''; let agyChat = { sessionId: null, projectId: '', cwd: 'E:/x', standalone: false }; registerAgyPresetChat(() => agyChat);
  await codexProduct.store.loadPresets();
  assert.deepEqual(urls, ['/api/codex/prompt-presets']);
  assert.deepEqual(all.map((x) => x.pp.loaded), [false, true, false]);
  for (const x of all) await x.loadPick();
  assert.deepEqual(urls.slice(1), ['/api/claude/prompt-presets/pick', '/api/codex/prompt-presets/pick', '/api/agy/prompt-presets/pick?cwd=E%3A%2Fx']);
  await codexProduct.store.choosePreset('a');
  assert.deepEqual(all.map((x) => x.draftPreset()), [null, 'a', null]);
  urls.length = 0; say({ type: 'agy.prompt-presets', rev: 9 }); await tick();
  assert.deepEqual(urls, ['/api/agy/prompt-presets/pick?cwd=E%3A%2Fx'], '没打开过设置页的只重取眼前这条对话的');
  codex.sessionId = 'S'; session.id = 'S'; await codexProduct.store.loadPick(); await claudeProduct.store.loadPick();
  say({ type: 'codex.prompt-preset', sessionId: 'S', preset: 'a' });
  assert.equal(codexProduct.store.currentPreset().id, 'a'); assert.equal(claudeProduct.store.currentPreset().id, 'default');
  say({ type: 'run.start', sessionId: 'S' }); assert.equal(codexProduct.store.presetMoved(), true, 'Claude 发出一条不算 Codex 发出');
  say({ type: 'codex.run', live: true, sessionId: 'S' }); assert.equal(codexProduct.store.presetMoved(), false);
  codexProduct.store.resetPresetDraft();
});

test('Antigravity 的对话开始后换不了：不改界面，也不去问服务端', async () => {
  const urls = listen({ fixed: true }), { store } = agyProduct;
  store.pp.picks = {}; registerAgyPresetChat(() => ({ sessionId: 'Z', projectId: '', cwd: '', standalone: false }));
  await store.loadPick(); urls.length = 0;
  assert.equal(await store.choosePreset('a'), false);
  assert.deepEqual(urls, []); assert.equal(store.currentPreset().id, 'default'); assert.equal(store.presetMoved(), false);
});

test('首条消息拿到会话 id：草稿转记过去；换不了的那家同时记成不可更改', async () => {
  listen();
  for (const [p, fixed] of [[codexProduct, undefined], [agyProduct, true]]) {
    codex.sessionId = ''; registerAgyPresetChat(() => ({ sessionId: null, projectId: '', cwd: '', standalone: true }));
    p.store.pp.picks = {}; p.store.resetPresetDraft(); await p.store.loadPick(); await p.store.choosePreset('a');
    p.store.adoptPresetDraft('N'); const v = p.store.pickView('N');
    assert.equal(v.current, 'a'); assert.equal(v.fixed, fixed);
    p.store.resetPresetDraft();
  }
});

test('设置页记着的预设、项目与没存成的字按产品分开', async () => {
  const sv = server(['a', 'b']), desks = {}, stops = [];
  for (const p of [claudeProduct, codexProduct, agyProduct]) { p.store.pp.rev = 0; p.store.pp.loaded = false; p.store.pp.list = []; await p.store.loadPresets(); }
  const mount = (p) => { let d; stops.push(effect_root(() => { d = createDesk(p); d.watch(); })); flushSync(); return d; };
  desks.claude = mount(claudeProduct); desks.claude.pick('default'); desks.claude.cwd = 'E:/claude';
  desks.codex = mount(codexProduct); desks.codex.pick('a'); desks.codex.cwd = 'E:/codex'; await tick();
  sv.fail.save = http(500, '写盘失败');
  const saving = desks.codex.put({ append: '只给 Codex 的字' }); stops.pop()(); await saving; await tick();
  const agy = mount(agyProduct); await tick();
  assert.deepEqual([agy.cur, agy.cwd, agy.s.append], ['default', '', '']);
  const claude = mount(claudeProduct); claude.pick('a'); await tick();
  assert.deepEqual([claude.cwd, claude.s.append], ['E:/claude', '']);
  const back = mount(codexProduct); await tick();
  assert.deepEqual([back.cur, back.cwd, back.s.append], ['a', 'E:/codex', '只给 Codex 的字']);
  back.forgetAll(); claude.pick('default'); stops.forEach((f) => f());
});

test('Codex 与 Antigravity 没有记忆、工具、技能、附件这几样，也没有对应的来源', () => {
  assert.ok(Object.values(claudeProduct.can).every(Boolean));
  for (const p of [codexProduct, agyProduct]) { assert.ok(Object.values(p.can).every((x) => !x), p.id); }
  // Antigravity 自己会带规则文件，单算一种来源，名字不能套用 Claude 的
  assert.deepEqual(codexProduct.srcs, ['official', 'bridge', 'custom']);
  assert.deepEqual(agyProduct.srcs.map(agyProduct.srcName), ['官方', 'Bridge', '自定义', '规则文件']);
});

test('两家目录里的每一段都有名字，没有登记的写成通用名', async () => {
  for (const [p, rel] of [[codexProduct, 'codex'], [agyProduct, 'agy']]) {
    const text = readFileSync(join(repo, 'modules', rel, 'server', 'prompt', 'sections.mjs'), 'utf8');
    const ids = [...text.matchAll(/group\('\w+', \[([^\]]+)\]/g)].flatMap((m) => [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1])).concat([...text.matchAll(/^ {2}(cx\w+):/gm)].map((m) => m[1]));
    assert.ok(ids.length > 15, rel);
    for (const id of ids) assert.notEqual(p.noteName(id), '其他说明', `${rel} 的 ${id} 没有名字`);
    assert.equal(p.noteName('nope'), '其他说明');
  }
});

test('型号与项目：藏起来的型号不列，默认型号先选，没有文件夹的项目不列', async () => {
  assert.deepEqual(await codexProduct.models(), { list: [{ value: 'x1', label: 'X 1' }, { value: 'x2', label: 'x2' }], first: 'x2' });
  assert.deepEqual((await codexProduct.projects()).map((p) => p.path), ['E:/p']);
  assert.deepEqual(await agyProduct.models(), { list: [], first: '' }, '官方正文不分型号，不给一个选了没变化的框');
});

test('Claude 的规则与固定添加两章，说明一字不变', () => {
  const p = claudeProduct;
  assert.deepEqual(['user', 'local', 'project'].map((scope) => p.mdName({ scope })), ['CLAUDE.md（全局）', 'CLAUDE.local.md', 'CLAUDE.md（项目）']);
  assert.equal(p.fixTip({ git: 'x' }), '由 Claude Code 固定加入，不可更改。环境信息在发送时生成，未计入合计。');
  assert.equal(p.fixTip({ git: null }), '由 Claude Code 固定加入，不可更改。环境信息在发送时生成，未计入合计。正文已更改，Git 状态不再自动附带。');
  assert.equal(p.localTip({ tools: 'read' }, []), '随系统提示词发送。');
  assert.equal(p.localTip({ tools: 'all', mem: 'all' }, ['mem']), 'CLAUDE.md 与记忆索引由 Claude Code 在对话开始时载入，其余记忆随系统提示词发送。各项目另有自己的记忆，选择预览项目后显示。');
  assert.equal(p.localTip({ tools: 'all', mem: 'index' }, ['md', 'mem']), '由 Claude Code 在对话开始时载入，不属于系统提示词。各项目另有自己的 CLAUDE.md 与记忆，选择预览项目后显示。');
});

test('Antigravity 的规则文件与补充说明：归自己的来源，按发送的先后排，不提 Claude', async () => {
  const p = agyProduct, md = (scope, path, more) => ({ kind: 'md', src: 'local', scope, path, text: 'r', tokens: 2, ...more });
  const { compose } = await load(P + 'segs.js');
  const view = { fixed: { text: '技能与环境', tokens: 9 }, sections: [{ id: 'media', group: 'tools', text: 't', tokens: 5 }], segs: [{ kind: 'body', src: 'custom', text: '我写的', tokens: 3 }, { kind: 'section', src: 'bridge', id: 'cwd', text: 'w', tokens: 1 }, md('user', 'C:/u/GEMINI.md'), md('project', 'E:/p/AGENTS.md'), { kind: 'append', src: 'custom', text: '补', tokens: 1 }] };
  const L = compose(view, { off: [] }, { note: p.noteName, mine: (x) => (x.kind === 'md' ? p.mdName(x) : '追加'), fix: '固定添加', body: '正文', edit: '改动' }, [], { dir: { list: [], usable: () => true }, loose: p.loose, order: p.order, fixSrc: p.fixSrc });
  assert.deepEqual(L.filter((x) => x.on).map((x) => [x.part, x.src, x.label]), [['body', 'custom', '正文'], ['notes', 'bridge', p.noteName('media')], ['notes', 'bridge', '工作目录'], ['fix', 'bridge', '固定添加'], ['local', 'local', 'GEMINI.md（全局）'], ['local', 'local', 'AGENTS.md'], ['mine', 'custom', '追加']]);
  assert.equal(p.localTip({ body: 'official' }, ['md']), '由 Antigravity 自动附带。各项目另有自己的规则文件，选择预览项目后显示。');
  assert.equal(p.localTip({ body: 'rewrite' }, []), '随系统提示词发送。');
  assert.doesNotMatch([p.fixTip({}), p.localTip({ body: 'official' }, ['md']), ...p.srcs.map(p.srcName)].join(), /Claude|CLAUDE/);
});
