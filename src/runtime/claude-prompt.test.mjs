// 系统提示词预设：存储与校验、微调合并、落到一轮上的启动参数（跑真的 runClaudeChat + 假 SDK）、路由、开子会话、旧「空白」模式的搬家。
// 官方正文用预先写好的缓存，不去截取。隔离用的环境变量要先于 bridge 的运行时模块设好，所以不能静态 import。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync, readFileSync, readdirSync, existsSync, truncateSync, chmodSync, promises as fsp } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-claude-prompt-')));
const dirs = Object.fromEntries(['data', 'vault', 'users', 'claude', 'home'].map((k) => [k, path.join(tmp, k)]));
dirs.tmp = tmp;
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|_CLAUDE_|CLAUDE|BRIDGE_|VERTEX_|GEMINI_|OPENROUTER_|GIT_)/i.test(k) || ['PORT', 'VAULT_PATH', 'CODEX_BIN'].includes(k)) delete process.env[k];
}
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dirs.data, VAULT_PATH: dirs.vault, BRIDGE_USERS_ROOT: dirs.users, CLAUDE_CONFIG_DIR: dirs.claude,
  USERPROFILE: dirs.home, HOME: dirs.home, APPDATA: path.join(dirs.home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(dirs.home, 'AppData', 'Local'),
  BRIDGE_MODULES_SKIP: 'all', BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_ROUTINES: '1', BRIDGE_DESKTOP_MIRROR: '0', BRIDGE_CLAUDE_CLI_DOWNLOAD: '0',
  BRIDGE_PLUGINS_STATE: path.join(dirs.data, 'plugins.json'), BRIDGE_PLUGINS_DIR: path.join(dirs.data, 'plugins'), BRIDGE_PHONE_FS: '1',
});

const { makeChatHarness } = await import('../agents/testing/chat-harness.mjs');
const { frames, closing, CONTROL, chatArgs, MODEL } = await import('../agents/testing/chat-kit.mjs');
const { contextFor } = await import('./identity.mjs');
const { folderKeyFor } = await import('./permissions.mjs');
const { claudeCliStatus } = await import('./claude-cli.mjs');
const { chatPrefsFor, setChatPrefsPreset } = await import('./chat-prefs.mjs');
const P = await import('./claude-prompt.mjs');
const { factoryPreset, isPlain } = await import('./claude-prompt/store.mjs');
const { merge } = await import('./prompt-presets/tweak.mjs');
const { splitSystem, officialFor, cachedOfficial } = await import('./claude-prompt/official.mjs');
const { readTextFile } = await import('./prompt-presets/context.mjs');
const { memorySection, composePrompt } = await import('./claude-prompt/turn.mjs');
const { migrateBlankMode } = await import('./claude-prompt/migrate.mjs');
const { previewPrompt } = await import('./claude-prompt/preview.mjs');
const { setChatPrefsPreset: notePreset, recordChatPrefs, rewriteChatPrefs } = await import('./chat-prefs.mjs');
const { resolveStartMode, startModeOk } = await import('../mcp/session-tools/modes.mjs');
const { registerClaudePromptRoutes } = await import('../routes/claude-prompt.mjs');

const admin = contextFor({ kind: 'admin', user: null });
const OFFICIAL = 'You are an agent. Be brief. Be careful.\n\n# Memory\nYou have a memory at `{{MEMORY_DIR}}`. Write to it.\n\n# Context\nKeep going.';
const version = claudeCliStatus().version;
writeFileSync(P.officialFile(admin), JSON.stringify({ items: [{ version, model: MODEL, fixed: 'You are Claude Code.', text: OFFICIAL, at: 1 }] }));
mkdirSync(path.join(dirs.claude), { recursive: true });
writeFileSync(path.join(admin.cwd, 'CLAUDE.md'), '项目规矩甲');
writeFileSync(path.join(admin.cwd, '设定.md'), '主角叫阿青');

const harness = makeChatHarness({ dirs });
test.after(() => {
  harness.shutdown();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

/** 跑一轮，取交给 SDK 的启动参数与发给模型的那句话 */
async function turn(name, extra = {}, { ctx: over } = {}) {
  let options = null, said = '', sid = '';
  await harness.run(name, async (h) => {
    const ctx = over || h.ctx();
    sid = extra.sessionId || h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      options = io.options;
      said = JSON.stringify(await io.user());
      yield f.init(io);
      yield* closing(io, f, '好');
      await io.user();
    }, CONTROL);
    const call = h.chat(chatArgs(ctx, extra.message || '你好', { model: MODEL, ...extra }));
    await h.at(cli, 'user#2');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  return { options, said, sid };
}

test('微调合并：没碰过的跟着官方，改过的留着，撞在同一处列出来且先用自己的', () => {
  const base = 'A one. B two. C three.\nD four.';
  const mine = 'A one. B mine. C three.\nD four.';
  let r = merge(base, mine, 'A one. B two. C new.\nD four.\nE five.');
  assert.equal(r.text, 'A one. B mine. C new.\nD four.\nE five.');
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.segs.filter((s) => s.src === 'custom').map((s) => [s.text.trim(), s.was.trim()]), [['B mine.', 'B two.']]);
  r = merge(base, mine, 'A one. B theirs. C three.\nD four.');
  assert.match(r.text, /B mine\./);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].theirs.trim(), 'B theirs.');
  const tweak = { base: { version: '1', model: 'm', text: base }, text: mine };
  const next = { version: '2', model: 'm', text: 'A one. B theirs. C three.\nD four.' };
  assert.match(P.settleTweak(tweak, next, { 0: 'theirs' }).text, /B theirs\./);
  const kept = P.settleTweak(tweak, next, { 0: 'mine' });
  assert.match(kept.text, /B mine\./);
  assert.deepEqual(P.mergeTweak(kept, next).conflicts, [], '选过就不再提');
  const open = P.settleTweak(tweak, next, {});
  assert.equal(P.mergeTweak(open, next).text, P.mergeTweak(tweak, next).text);
  assert.deepEqual(P.mergeTweak(open, next).conflicts.map((c) => c.theirs.trim()), ['B theirs.'], '没选的下次照样提');
  // 删掉中间一整行：前后没动过的句子仍算官方的，不跟着换行一起标成自己的
  const list = '- A one. A two.\n - Ref code — ok.\n\nWhen you. Next';
  r = merge(list, '- A one. A two.\n\nWhen you. Next', list);
  assert.deepEqual(r.segs.map((s) => [s.src, s.text, s.was ?? '']), [['official', '- A one. A two.', ''], ['custom', '', '\n - Ref code — ok.'], ['official', '\n\nWhen you. Next', '']]);
  // 删掉一句、原样不动
  assert.equal(merge(base, 'A one. C three.\nD four.', base).text, 'A one. C three.\nD four.');
  assert.deepEqual(merge(base, base, 'X').segs, [{ src: 'official', text: 'X' }]);
});

test('拆请求：计费标识丢掉、身份句单列、记忆目录换占位符', () => {
  const r = splitSystem([{ text: 'x-anthropic-billing-header: a' }, { text: 'You are Claude Code, x.' }, { text: 'Body. A persistent file-based memory at `C:\\x\\memory`.' }]);
  assert.equal(r.fixed, 'You are Claude Code, x.');
  assert.equal(r.text, 'Body. A persistent file-based memory at `{{MEMORY_DIR}}`.');
  const [a, b] = memorySection(OFFICIAL);
  assert.match(OFFICIAL.slice(a, b), /^# Memory\n[\s\S]*Write to it\.\n\n$/);
});

test('存储：新建、改、409、内置恢复、删掉带走指派、坏字段挡下', () => {
  const p = P.createPreset(admin, { from: 'blank', name: '写作' });
  assert.equal(p.tools, 'none');
  const q = P.updatePreset(admin, p.id, { append: '第一人称' }, { baseAt: p.at });
  assert.throws(() => P.updatePreset(admin, p.id, { append: 'x' }, { baseAt: p.at }), (e) => e.status === 409);
  assert.equal(P.getPreset(admin, p.id).append, '第一人称');
  assert.ok(q.at > p.at);
  assert.throws(() => P.updatePreset(admin, p.id, { tools: 'bogus' }), /不可用/);
  assert.throws(() => P.updatePreset(admin, p.id, { nope: 1 }), /没有这一项/);
  assert.throws(() => P.updatePreset(admin, p.id, { body: 'tweak' }), /对照/);
  P.assignFolder(admin, 'k1', dirs.vault, p.id);
  assert.equal(P.assignedPreset(admin, 'k1'), p.id);
  P.removePreset(admin, p.id);
  assert.equal(P.getPreset(admin, p.id), null);
  assert.equal(P.assignedPreset(admin, 'k1'), null);
  P.updatePreset(admin, 'default', { append: 'x' });
  assert.equal(P.getPreset(admin, 'default').changed, true);
  P.removePreset(admin, 'default');
  assert.ok(isPlain(P.getPreset(admin, 'default')));
  assert.ok(isPlain(factoryPreset('default')));
});

test('内置的没改过也有 at：两处同时改，后到的 409', () => {
  assert.equal(P.getPreset(admin, 'default').at, 0);
  P.updatePreset(admin, 'default', { append: '甲' }, { baseAt: 0 });
  assert.throws(() => P.updatePreset(admin, 'default', { append: '乙' }, { baseAt: 0 }), (e) => e.status === 409);
  P.removePreset(admin, 'default');
});

test('存储：文件坏了先留一份再重来；微调缺内容的回到官方', () => {
  const dir = path.join(tmp, 'broken'), file = path.join(dir, 'claude-prompt-presets.json');
  mkdirSync(dir);
  writeFileSync(file, '{"presets":{"p-1":{"text":"写了很久');
  P.createPreset({ ...admin, dataDir: dir }, { name: '新的' });
  const kept = readdirSync(dir).filter((f) => f.includes('.corrupt-'));
  assert.equal(kept.length, 1);
  assert.match(readFileSync(path.join(dir, kept[0]), 'utf8'), /写了很久/);
  const dir2 = path.join(tmp, 'half');
  mkdirSync(dir2);
  writeFileSync(path.join(dir2, 'claude-prompt-presets.json'), JSON.stringify({ rev: 1, presets: { 'p-1': { name: '半套', body: 'tweak', tweak: { text: 'x' } } } }));
  assert.equal(P.getPreset({ ...admin, dataDir: dir2 }, 'p-1').body, 'official');
});

test('读附加文件：缺的、文件夹、二进制、太大、被占用都给原因，不抛', async (t) => {
  const bin = path.join(tmp, 'a.dat');
  writeFileSync(bin, Buffer.from([0, 1, 2, 0, 255, 0]));
  assert.equal((await readTextFile(path.join(tmp, '没有.md'))).error, 'missing');
  assert.equal((await readTextFile(tmp)).error, 'dir');
  assert.equal((await readTextFile(bin)).error, 'binary');
  const big = path.join(tmp, 'big.txt');
  writeFileSync(big, '');
  truncateSync(big, 33 * 1024 * 1024);
  assert.equal((await readTextFile(big)).error, 'large');
  t.mock.method(fsp, 'readFile', async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  assert.equal((await readTextFile(bin)).error, 'unreadable');
});

test('截官方正文：失败后歇一会儿，重试不等；[1m] 与不带的是同一份', async () => {
  const file = path.join(tmp, 'official-x.json');
  let n = 0;
  const bad = async () => { n++; return null; };
  assert.equal(await officialFor(file, 'm-x', { capture: bad, version: '9' }), null);
  assert.equal(await officialFor(file, 'm-x', { capture: bad, version: '9' }), null);
  assert.equal(n, 1);
  const good = async () => { n++; return { system: [{ text: 'You are Claude Code, x.' }, { text: 'Body.' }] }; };
  assert.equal((await officialFor(file, 'm-x[1m]', { capture: good, version: '9', retry: true })).text, 'Body.');
  assert.equal(n, 2);
  assert.equal(cachedOfficial(file, 'm-x[1m]', '9'), cachedOfficial(file, 'm-x', '9'));
});

test('微调的冲突：切掉记忆那段后仍指着原来那一处，落在里面的不提', async () => {
  const base = OFFICIAL.replace('Write to it.', 'Read it.').replace('Keep going.', 'Stop here.');
  const mine = OFFICIAL.replace('Write to it.', 'Ignore it.').replace('Keep going.', 'Go slowly.');
  const preset = { ...factoryPreset('default'), id: 'x', body: 'tweak', tweak: { base: { version: '0', model: MODEL, text: base }, text: mine } };
  const all = await composePrompt(admin, { preset, cwd: admin.cwd, model: MODEL });
  assert.deepEqual(all.conflicts.map((c) => c.n), [0, 1]);
  const cut = await composePrompt(admin, { preset: { ...preset, mem: 'none' }, cwd: admin.cwd, model: MODEL });
  assert.deepEqual(cut.conflicts.map((c) => c.n), [1]);
  for (const r of [all, cut]) for (const c of r.conflicts) assert.match(r.segs[c.at].text, c.n ? /Go slowly/ : /Ignore it/);
});

test('自动开出的会话：文件夹指派的收窄预设不套，点名的照给', () => {
  const p = P.createPreset(admin, { from: 'blank', name: '收窄' });
  const wide = P.createPreset(admin, { name: '只追加', append: 'x' });
  P.assignFolder(admin, folderKeyFor(admin, admin.cwd), admin.cwd, p.id);
  assert.equal(P.resolvePresetTurn(admin, {}).preset.id, p.id);
  assert.equal(P.resolvePresetTurn(admin, { auto: true }).preset.id, 'default');
  assert.equal(P.resolvePresetTurn(admin, { auto: true, requested: p.id }).preset.id, p.id);
  P.assignFolder(admin, folderKeyFor(admin, admin.cwd), admin.cwd, wide.id);
  assert.equal(P.resolvePresetTurn(admin, { auto: true }).preset.id, wide.id);
  P.removePreset(admin, p.id); P.removePreset(admin, wide.id);
});

test('会话条目满了：带预设的和普通的各算各的，刚写的一定还在', () => {
  const ctx = { ...admin, dataDir: path.join(tmp, 'many') };
  mkdirSync(ctx.dataDir);
  const sid = (i) => `0c0c0c0c-1111-4222-8333-${String(i).padStart(12, '0')}`;
  const wide = { id: 'p-wide', tools: 'all', skills: true };
  for (let i = 0; i < 401; i++) recordChatPrefs(ctx, sid(i), { model: MODEL, promptPreset: wide });
  for (let i = 1000; i < 1450; i++) {
    recordChatPrefs(ctx, sid(i), { model: MODEL });
    assert.ok(chatPrefsFor(ctx, sid(i)), '刚写的还在');
  }
  assert.equal(chatPrefsFor(ctx, sid(0))?.promptPreset?.id, 'p-wide');
  assert.equal(chatPrefsFor(ctx, sid(1000)), null, '普通的只留最近的');
});

test('接着执行计划：预设的工具范围改过就用默认，没改照旧', () => {
  const p = P.createPreset(admin, { name: '计划' });
  const prefs = { promptPreset: { id: p.id, tools: 'all', skills: true } };
  assert.equal(P.carriedPreset(admin, prefs), p.id);
  P.updatePreset(admin, p.id, { tools: 'none' });
  assert.equal(P.carriedPreset(admin, prefs), 'default');
  P.removePreset(admin, p.id);
  assert.equal(P.carriedPreset(admin, prefs), 'default');
  assert.equal(P.carriedPreset(admin, {}), 'default');
});

test('默认预设：照旧用 CLI 自己的预设，会话上不记', async () => {
  const { options, sid } = await turn('default');
  assert.equal(options.systemPrompt.type, 'preset');
  assert.ok(options.systemPrompt.append.length > 500);
  assert.equal(chatPrefsFor(admin, sid)?.promptPreset, undefined);
});

test('追加内容与说明开关：官方正文不动，关掉的段不带', async () => {
  const p = P.createPreset(admin, { name: '追加', append: '只用文言文', off: ['proc'], files: ['设定.md'] });
  const { options, sid } = await turn('append', { promptPreset: p.id });
  assert.equal(options.systemPrompt.type, 'preset');
  assert.match(options.systemPrompt.append, /只用文言文/);
  assert.match(options.systemPrompt.append, /主角叫阿青/);
  assert.doesNotMatch(options.systemPrompt.append, /进程与端口/);
  assert.equal(chatPrefsFor(admin, sid).promptPreset.id, p.id);
});

test('微调与重写：整段自定义，Bridge 说明还在；记忆不带时教记忆那段也拿掉', async () => {
  const p = P.createPreset(admin, { name: '微调', body: 'tweak', tweak: { base: { version, model: MODEL, text: OFFICIAL }, text: OFFICIAL.replace('Be brief.', 'Be verbose.') } });
  let { options } = await turn('tweak', { promptPreset: p.id });
  assert.equal(options.systemPrompt.type, 'custom');
  assert.match(options.systemPrompt.prompt, /Be verbose\. Be careful\./);
  assert.doesNotMatch(options.systemPrompt.prompt, /MEMORY_DIR|Be brief/);
  assert.match(options.systemPrompt.prompt, /# Memory/);
  assert.match(options.systemPrompt.prompt, /bridge/i);
  assert.equal((options.systemPrompt.prompt.match(/项目规矩甲/g) || []).length, 0, 'CLAUDE.md 由 CLI 自己载入，不重复放');
  P.updatePreset(admin, p.id, { mem: 'none', md: 'none', skills: false });
  ({ options } = await turn('tweak-nomem', { promptPreset: p.id }));
  assert.doesNotMatch(options.systemPrompt.prompt, /# Memory/);
  assert.match(options.systemPrompt.prompt, /# Context/);
  assert.equal(options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  assert.ok(options.disallowedTools.includes('Skill') && options.disallowedTools.includes('Agent'));
  assert.ok(JSON.parse(options.settings).claudeMdExcludes.length);
});

test('空白：净室、没有工具，文本附件展开；续聊还是空白，工具不同的预设换不过去', async () => {
  P.updatePreset(admin, 'blank', { md: 'project', text: '你是编辑。' });
  const file = path.join(admin.cwd, '第一章.txt');
  writeFileSync(file, '开头一句');
  const { options, said, sid } = await turn('blank', { promptPreset: 'blank', attachments: [{ path: file }] });
  const text = typeof options.systemPrompt === 'string' ? options.systemPrompt : options.systemPrompt.prompt;
  assert.match(text, /^你是编辑。/);
  assert.match(text, /项目规矩甲/);
  assert.doesNotMatch(text, /共享终端|进程与端口/);
  assert.deepEqual(options.tools, []);
  assert.match(said, /开头一句/);
  assert.deepEqual(chatPrefsFor(admin, sid).promptPreset, { id: 'blank', tools: 'none', skills: false });
  const again = await turn('blank-again', { sessionId: sid });
  assert.deepEqual(again.options.tools, []);
  assert.equal(P.canSwitchTo(admin, sid, P.getPreset(admin, 'default')), false);
  P.removePreset(admin, 'blank');
});

test('成员不受影响：请求里带了预设也不认', () => {
  const member = { ...admin, kind: 'user', user: 'm', sandbox: true };
  assert.equal(P.resolvePresetTurn(member, { requested: 'blank' }), null);
  assert.equal(P.resolvePresetTurn({ ...admin, snap: {} }, { requested: 'blank' }), null);
  assert.equal(P.resolvePresetTurn(admin, { shape: 'project', requested: 'blank' }), null);
});

// ---- 路由 ----
const routes = new Map();
let who = admin;
registerClaudePromptRoutes({ on: (m, p, fn) => routes.set(m + ' ' + p, fn) }, { identify: () => ({ kind: 'admin', user: null }) });
async function call(method, sub, body, query = '') {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { method, headers: {} });
  let code = 0, out = '';
  const res = { writeHead: (c) => { code = c; }, end: (s) => { out = s; } };
  await routes.get(method + ' /api/claude/prompt-presets' + sub)(req, res, new URL('http://x/' + (query ? '?' + query : '')));
  return { code, ...JSON.parse(out) };
}

test('路由：增改删、选用列表、会话切换限制、冲突处理', async () => {
  void who;
  const made = await call('POST', '/create', { name: '路由' });
  assert.equal(made.code, 200);
  const id = made.preset.id;
  assert.equal((await call('POST', '/save', { id, patch: { append: 'a' }, baseAt: 1 })).code, 409);
  assert.equal((await call('POST', '/save', { id, patch: { append: 'a' }, baseAt: made.preset.at })).code, 200);
  assert.equal((await call('POST', '/save', { id, patch: { tools: 'x' } })).code, 400);
  const as = await call('POST', '/assign', { path: admin.cwd, preset: id });
  assert.equal(Object.values(as.assign)[0].preset, id);
  let pick = await call('GET', '/pick');
  assert.equal(pick.current, id);
  assert.equal(pick.assigned, id);
  await call('POST', '/assign', { path: admin.cwd, preset: null });
  const sid = '0a0a0a0a-1111-4222-8333-444444444444';
  assert.equal((await call('POST', '/session', { session: sid, preset: id })).code, 200);
  assert.equal(chatPrefsFor(admin, sid).promptPreset.id, id);
  assert.equal((await call('POST', '/session', { session: sid, preset: 'blank' })).code, 409);
  pick = await call('GET', '/pick', undefined, 'session=' + sid);
  assert.equal(pick.current, id);
  assert.deepEqual(pick.presets.filter((p) => p.id === 'blank').map((p) => p.ok), [false]);
  const off = await call('GET', '/official', undefined, 'model=' + MODEL);
  assert.equal(off.text, OFFICIAL);
  await call('POST', '/save', { id, patch: { body: 'tweak', tweak: { base: { version: '0', model: MODEL, text: 'You are an agent. Be quick. Be careful.' }, text: 'You are an agent. Be slow. Be careful.' } } });
  const pre = await call('POST', '/preview', { id, model: MODEL });
  assert.equal(pre.conflicts.length, 1);
  assert.equal((await call('POST', '/settle', { id, official: { version: '0', model: MODEL }, picks: { 0: 'theirs' } })).code, 409, '看的不是现在这一版：不替用户做主');
  const done = await call('POST', '/settle', { id, official: pre.official, picks: { [pre.conflicts[0].n]: 'theirs' } });
  assert.match(done.preset.tweak.text, /Be brief\./);
  assert.equal((await call('POST', '/preview', { id, model: MODEL })).conflicts.length, 0);
  await call('POST', '/remove', { id });
  assert.equal((await call('POST', '/preview', { id })).code, 404);
});

test('预览与真正发出去的一致', async () => {
  for (const patch of [{ append: '尾巴' }, { body: 'rewrite', text: '自己写的', off: ['browser'] }, { body: 'rewrite', text: '窄', tools: 'read', md: 'all', mem: 'index' }]) {
    const p = P.createPreset(admin, { name: '比对', ...patch });
    const view = await previewPrompt(admin, { preset: p, cwd: admin.cwd, model: MODEL });
    const { options } = await turn('match-' + p.id, { promptPreset: p.id, fromPhone: true });
    const sp = options.systemPrompt;
    const sent = typeof sp === 'string' ? sp : sp.type === 'custom' ? sp.prompt : sp.append;
    const segs = view.segs.filter((s) => !(sp.type === 'preset' && s.kind === 'body'));
    assert.equal(P.joinText(segs).trim(), sent.trim(), JSON.stringify(patch));
    P.removePreset(admin, p.id);
  }
});

test('没选项目的预览只有各项目共有的部分', async () => {
  const p = P.createPreset(admin, { name: '共有', body: 'rewrite', text: '正文', md: 'all', mem: 'all', files: ['相对.md'] });
  const of = (v, kind) => v.segs.filter((s) => s.kind === kind);
  const all = await previewPrompt(admin, { preset: p, model: MODEL });
  assert.equal(all.cwd, null);
  assert.deepEqual(all.varies, ['md', 'mem']);
  assert.ok(of(all, 'md').every((s) => s.scope === 'user'), '项目自己的 CLAUDE.md 不算');
  assert.deepEqual(of(all, 'mem'), []);
  assert.deepEqual(of(all, 'file').map((s) => [s.path, s.note]), [['相对.md', '相对路径']]);
  const one = await previewPrompt(admin, { preset: p, cwd: admin.cwd, model: MODEL });
  assert.deepEqual(one.varies, []);
  assert.ok(of(one, 'md').some((s) => s.scope === 'project'), '选了项目才有它自己的');
  assert.ok(of(one, 'md').every((s) => s.native && !s.text.includes('<document')), 'CLI 自己载入的不带我们的外壳');
  P.removePreset(admin, p.id);
});

test('开子会话：预设能按名字、id 点名，删掉后不再可用', () => {
  const p = P.createPreset(admin, { name: '续写', from: 'blank' });
  assert.deepEqual([resolveStartMode(admin, '续写').shape, resolveStartMode(admin, p.id).shape, resolveStartMode(admin, 'blank').narrow], ['preset:' + p.id, 'preset:' + p.id, true]);
  assert.match(resolveStartMode(admin, '没有').err, /可选/);
  assert.ok(startModeOk(admin, 'preset:' + p.id));
  P.removePreset(admin, p.id);
  assert.equal(startModeOk(admin, 'preset:' + p.id), false);
});

test('旧的「空白」模式：没搬之前有别名，搬完记到预设上，只搬一次', async () => {
  const sid = '0b0b0b0b-1111-4222-8333-444444444444';
  const file = path.join(admin.dataDir, 'claude-chat-prefs.json');
  setChatPrefsPreset(admin, sid, null);
  rewriteChatPrefs(admin, (e, id) => (id === sid ? { ...e, shape: 'mode:blank-mode/blank' } : null));
  assert.equal(P.resolvePresetTurn(admin, { sessionId: sid }).preset.id, 'blank');
  const stateFile = path.join(tmp, 'old-plugins.json');
  writeFileSync(stateFile, JSON.stringify({ plugins: { 'blank-mode': { config: { systemPrompt: '旧提示', claudeMd: 'project', callParallel: 2 } } } }));
  assert.equal(resolveStartMode(admin, 'mode:blank-mode/blank').shape, 'preset:blank');
  assert.ok(startModeOk(admin, 'mode:blank-mode/blank'));
  const calls = [];
  const kernel = { has: () => true, setConfig: async (...a) => calls.push(['config', ...a]), setEnabled: async (...a) => calls.push(['on', ...a]) };
  // 对话那份写不进盘：不停旧插件，也不记成搬过
  chmodSync(file, 0o444);
  await assert.rejects(migrateBlankMode(admin, { kernel, stateFile }), /写入/);
  assert.deepEqual(calls, []);
  chmodSync(file, 0o644);
  rewriteChatPrefs(admin, (e, id) => (id === sid ? { model: e.model, at: e.at, shape: 'mode:blank-mode/blank' } : null));
  const r = await migrateBlankMode(admin, { kernel, stateFile });
  assert.deepEqual(r, { sessions: 1, preset: false, call: true, retired: true }, '预设头一次已经写好，不再盖一遍');
  assert.equal(P.getPreset(admin, 'blank').text, '旧提示');
  assert.deepEqual(chatPrefsFor(admin, sid).promptPreset, { id: 'blank', tools: 'none', skills: false });
  assert.ok(!readFileSync(file, 'utf8').includes('mode:blank-mode'));
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['config', 'blank-call'], ['on', 'blank-call'], ['on', 'blank-mode']]);
  assert.equal(calls[0][2].callParallel, 2);
  assert.equal(await migrateBlankMode(admin, { kernel, stateFile }), null);
});
