// 系统提示词预设：存储默认值、分段过滤、代理文件的写入与清理、补给模型的技能与规则、整条对话（跑真的路由 + 假 agent）。
// 官方正文用预先写好的缓存，不去截取。隔离用的环境变量要先于 bridge 的模块设好，所以不能静态 import。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FAKE_AGENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'testing', 'fake-acp-agent.mjs');
const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-preset-test-')));
const at = (...p) => path.join(tmp, ...p);
const gemini = at('home', '.gemini');
const [data, users, vault, project, agyData] = [at('data'), at('users'), at('vault'), at('proj'), path.join(gemini, 'antigravity-cli')];
const agents = path.join(gemini, 'config', 'agents');
const stateFile = at('state.json');
for (const d of [data, users, vault, project, agyData, path.join(project, '.git')]) mkdirSync(d, { recursive: true });
const MASTER = 'agy-test-master-token-0123456789';
writeFileSync(path.join(data, 'config.json'), JSON.stringify({ port: 18993, token: MASTER, vaultPath: vault, usersRoot: users, features: { multiUser: true } }));
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: data, BRIDGE_USERS_ROOT: users, VAULT_PATH: vault, BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_MODULES_SKIP: 'studio,codex,dimensio',
  AGY_BIN: FAKE_AGENT, AGY_NO_WARMUP: '1', AGY_APP_DATA_DIR: agyData, FAKE_ACP_STATE_FILE: stateFile, FAKE_AGY_AGENTS_DIR: agents,
});

const put = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
put(path.join(project, 'AGENTS.md'), '项目规矩甲');
put(path.join(gemini, 'GEMINI.md'), '用户规矩乙');
put(path.join(project, '.agents', 'skills', 'draw', 'SKILL.md'), '---\nname: draw\ndescription: 画图\n---\n正文');
put(path.join(project, 'note.md'), '主角叫阿青');
const OFFICIAL = '<identity>\nYou are Antigravity. Be brief.\n</identity>\n\n<guidelines>\nBe careful.\n</guidelines>';
const TOOLS = ['read_file', 'run_command'];
writeFileSync(path.join(data, 'agy-official-prompts.json'), JSON.stringify({ items: [{ version: '1.5.10', model: 'Antigravity', text: OFFICIAL, tools: TOOLS, builtins: [], at: 1 }] }));

const { loadModules, registerModuleRoutes } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerChatRoutes } = await import('@bridge/core/routes/chat.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { contextFor, makeIdentify } = await import('@bridge/core/runtime/identity.mjs');
const { AcpClient, setAcpClientForTest, shutdownAgy } = await import('../acp/index.mjs');
const { agentFileText, createAgentSlot, sweepAgentDirs } = await import('./agent-file.mjs');
const { mountSigOf } = await import('../acp/client.mjs');
const { agyPromptParts, joinPromptParts, buildEffectiveAgySystemPrompt } = await import('../settings.mjs');
const { getSessionMeta } = await import('../sessions.mjs');
const { SECTION_IDS, filterParts } = await import('./sections.mjs');
const { staticText } = await import('./official.mjs');
const { resolveAgyPrompt } = await import('./turn.mjs');
const { _resetSpareForTest, prewarmAgyNewChat, takeSpareStandaloneDir } = await import('../spare.mjs');
const store = await import('./store.mjs');

const client = new AcpClient({ daemonCwd: at('daemon'), logFile: null, env: { ...process.env }, agentSlot: createAgentSlot(agents, { root: data }) });
setAcpClientForTest(client);
const auth = createAuth(MASTER, false, {});
const identify = makeIdentify(auth);
const router = createRouter();
registerChatRoutes(router, { authOk: auth.authOk, identify });
registerModuleRoutes(router, { authOk: auth.authOk, identify });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
server.unref();
const headers = { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json', connection: 'close' };
const call = async (method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, text: await r.text() };
};
const api = async (method, sub, body) => { const r = await call(method, '/api/agy/prompt-presets' + sub, body); return { status: r.status, ...JSON.parse(r.text) }; };
const admin = contextFor({ kind: 'admin', user: null });
const saved = (sid) => JSON.parse(readFileSync(stateFile, 'utf8')).sessions[sid];
/** 发一句 → 会话 id */
async function chat(body) {
  const r = await call('POST', '/api/chat', { agent: 'agy', message: '你好', cwd: project, ...body });
  const frames = r.text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  const end = frames.find((f) => f.type === 'done');
  assert.ok(end, r.text.slice(0, 600));
  return end.sessionId;
}
const until = async (fn) => { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); } throw new Error('等不到'); };

after(async () => {
  shutdownAgy();
  client.shutdown();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  // usersRoot/_system 被 fs.watch 看着，Windows 上直接删它进程会退不出去：只清别的
  for (const n of readdirSync(tmp)) if (n !== 'users') try { rmSync(at(n), { recursive: true, force: true, maxRetries: 5 }); } catch {}
  setTimeout(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(process.exitCode || 0); }, 300);
});

const PARTS = [['custom', '甲'], ['nativeImage', '乙'], ['phone', '丙'], ['toolDocs', '丁'], ['memory', '戊'], ['cwd', '己'], ['debug', '庚']];

test('出厂两份与分段开关：关掉的段不出现，没有开关的一律保留', () => {
  assert.deepEqual(store.factoryPreset('default'), { name: '默认', body: 'official', text: '', tweak: null, append: '', off: [], files: [] });
  assert.deepEqual(store.factoryPreset('blank'), { name: '空白', body: 'rewrite', text: '', tweak: null, append: '', off: SECTION_IDS, files: [] });
  const names = (off) => filterParts(PARTS, { off }).map(([n]) => n);
  assert.deepEqual(names([]), PARTS.map(([n]) => n));
  assert.deepEqual(names(['phoneControl', 'custom']), ['nativeImage', 'toolDocs', 'memory', 'cwd', 'debug']);
  assert.deepEqual(names(SECTION_IDS), ['toolDocs', 'cwd', 'debug']);
});

test('默认预设：追加段与不用预设时逐字相同，正文不换，会话里不留记录', async () => {
  const o = { hasBridgeTools: true, hubGroups: ['browser', 'phone', 'sessions'], extensionInstructions: [['extensions', '扩展'], ['memory', '记忆']], cwd: project, additionalDirectories: [vault], debug: true };
  const parts = agyPromptParts({}, o);
  const p = await resolveAgyPrompt(admin, { isNew: true, cwd: project });
  assert.equal(p.compose(parts), joinPromptParts(parts));
  assert.equal(p.compose(parts), buildEffectiveAgySystemPrompt({}, { ...o, extensionInstructions: '扩展\n记忆' }));
  assert.equal(p.body, null);
  assert.equal(p.record, null);
  assert.equal(await resolveAgyPrompt({ ...admin, kind: 'user' }, { isNew: true, cwd: project }), null, '成员走原路');
});

test('代理文件：带标签的各段写成一级标题，段内的一级标题不会被切走', () => {
  const t = agentFileText('bridge-x', { text: '<identity>\n甲\n# 小标题\n```\n# 注释\n```\n</identity>\n\n<guidelines>\n乙\n</guidelines>', tools: TOOLS });
  assert.match(t, /^---\nname: bridge-x\n[\s\S]*excludeDefaultComponents: true\ntools: \[read_file, run_command\]\n---\n/);
  assert.deepEqual(t.match(/^# .*$/gm), ['# identity', '# 注释', '# guidelines']);
  assert.ok(agentFileText('x', { text: '开头\n<identity>\n甲\n</identity>' }).includes('<identity>'), '夹着别的文字就整段照写');
  assert.equal(staticText(OFFICIAL + '\n\n<skills>\n- x\n</skills>\n<user_information>\nC:\\tmp\n</user_information>\n'), OFFICIAL);
});

test('代理文件只在建自定义正文的会话时存在：并发时不串、失败也删；清遗留只动自己的', async () => {
  const dir = at('slot');
  const slot = createAgentSlot(dir, { root: 'me' });
  const file = path.join(slot.dir, 'agent.md');
  const seen = [];
  const look = (tag, fail) => async () => {
    const read = () => (existsSync(file) ? /正文\d/.exec(readFileSync(file, 'utf8'))?.[0] : '官方');
    const a = read();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(read(), a);
    seen.push([tag, a]);
    if (fail) throw new Error('建不起来');
  };
  const body = (n) => ({ text: '正文' + n, tools: TOOLS });
  const r = await Promise.allSettled([slot.official(look('a')), slot.custom(body(1), look('b')), slot.official(look('c')), slot.custom(body(2), look('d', true)), slot.custom(body(3), look('e')), slot.official(look('f'))]);
  assert.deepEqual(r.map((x) => x.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  assert.deepEqual(Object.fromEntries(seen), { a: '官方', b: '正文1', c: '官方', d: '正文2', e: '正文3', f: '官方' });
  assert.equal(existsSync(slot.dir), false);

  const leave = (name, mark) => { put(path.join(dir, name, 'agent.md'), 'x'); if (mark) put(path.join(dir, name, 'bridge.json'), JSON.stringify(mark)); };
  leave('bridge-0000000001', { root: 'me', pid: 999999, at: 1 });
  leave('bridge-0000000002', { root: 'other', pid: 999999, at: 1 });
  leave('bridge-0000000003');
  leave('mine', { root: 'me', pid: 999999, at: 1 });
  assert.deepEqual(sweepAgentDirs(dir, { root: 'me' }), ['bridge-0000000001']);
  assert.deepEqual(readdirSync(dir).sort(), ['bridge-0000000002', 'bridge-0000000003', 'mine']);
});

test('挂载指纹：换了正文就不同，官方正文的和以前一样', () => {
  const o = { cwd: project, systemPromptAppend: 'S' };
  assert.equal(mountSigOf(o), mountSigOf({ ...o, promptBody: null }));
  assert.notEqual(mountSigOf(o), mountSigOf({ ...o, promptBody: { text: '甲', tools: TOOLS } }));
  assert.notEqual(mountSigOf({ ...o, promptBody: { text: '乙', tools: TOOLS } }), mountSigOf({ ...o, promptBody: { text: '甲', tools: TOOLS } }));
});

test('整条对话：自写正文建会话时写进代理文件，技能、规则、追加内容与文件随追加段走；续聊用会话记着的那套的最新内容', async () => {
  const made = await api('POST', '/create', { name: '写作' });
  const id = made.preset.id;
  await api('POST', '/save', { id, patch: { body: 'rewrite', text: '只写小说', append: '多用短句', off: ['custom'], files: ['note.md'] } });
  const sid = await chat({ promptPreset: id });
  const s = saved(sid);
  assert.ok(s.agentFile.includes('只写小说') && s.agentFile.includes('tools: [read_file, run_command]'));
  assert.deepEqual(getSessionMeta(admin.agyDir, sid).promptPreset, { id, body: 'custom' });
  const order = ['当前会话工作目录', '- draw (', '<RULE[user_global]>\n用户规矩乙', '项目规矩甲', '<user_information>', '多用短句', '主角叫阿青'].map((t) => s.append.indexOf(t));
  assert.ok(order.every((n) => n >= 0) && order.every((n, i) => !i || n > order[i - 1]), JSON.stringify(order));
  assert.deepEqual(existsSync(agents) ? readdirSync(agents) : [], [], '建完就删');

  // 默认预设的会话不受影响，也不留记录
  const plain = await chat({});
  assert.equal(saved(plain).agentFile, undefined);
  assert.equal(getSessionMeta(admin.agyDir, plain).promptPreset, undefined);
  assert.ok(!saved(plain).append.includes('<user_rules>'));

  // 改了追加内容，正文也改了：老对话下一轮重挂，只有追加段跟着变
  const calls = [];
  const send = client.request;
  client.request = (method, params, ms) => { calls.push([method, params]); return send.call(client, method, params, ms); };
  try {
    await api('POST', '/save', { id, patch: { append: '多用长句', text: '改过的正文' } });
    await chat({ sessionId: sid });
  } finally { client.request = send; }
  const again = calls.find(([m, p]) => m === 'session/resume' && p.sessionId === sid);
  assert.ok(again?.[1]._meta.antigravity.systemPrompt.append.includes('多用长句'), calls.map(([m]) => m).join());
  assert.equal(calls.some(([m]) => m === 'session/new'), false);

  // 老对话选不了别的
  const pick = await api('GET', '/pick?session=' + sid);
  assert.deepEqual([pick.fixed, pick.current, pick.presets.map((p) => p.ok)], [true, id, [false, false, false]]);
  assert.equal((await api('POST', '/session', { session: sid, preset: 'default' })).status, 409);
  const fresh = await api('GET', '/pick?cwd=' + encodeURIComponent(project));
  assert.deepEqual([fresh.fixed, fresh.current, fresh.presets.every((p) => p.ok)], [undefined, 'default', true]);

  // 指派给文件夹：没点名的新对话用它；空白的规则与技能都不补
  await api('POST', '/assign', { path: project, preset: 'blank' });
  const bare = await chat({});
  assert.ok(saved(bare).agentFile);
  assert.deepEqual(getSessionMeta(admin.agyDir, bare).promptPreset, { id: 'blank', body: 'bare' });
  assert.ok(saved(bare).append.includes('当前会话工作目录'));
  assert.ok(!/<skills>|<user_rules>|<user_information>/.test(saved(bare).append));
  await api('POST', '/assign', { path: project, preset: null });
  await api('POST', '/remove', { id });
  assert.equal((await api('GET', '/pick?session=' + sid)).current, 'default', '那套被删了按默认');
});

test('预建会话：按预设建、同一套才接着用；预设一改就作废', async () => {
  const id = (await api('POST', '/create', { name: '预建' })).preset.id;
  await api('POST', '/save', { id, patch: { body: 'rewrite', text: '预建正文' } });
  const spare = () => [...client.spareSessions.keys()][0] || '';
  const warm = async () => { const old = spare(); await call('POST', '/api/agy/prewarm', { cwd: project, promptPreset: id }); return until(() => spare() !== old && spare()); };
  const one = await warm();
  assert.ok(saved(one).agentFile.includes('预建正文'));
  const other = await chat({});
  assert.notEqual(other, one, '别的预设不拿它');
  await api('POST', '/save', { id, patch: { text: '预建正文二' } });
  await until(() => !client.spareSessions.has(one));
  const two = await warm();
  assert.equal(await chat({ promptPreset: id }), two);
  assert.ok(saved(two).agentFile.includes('预建正文二'));
  await api('POST', '/remove', { id });
});

test('预建时取提示词要等：第一句已经领走的目录不再拿来建备用；指向同一处的第一句等它建好', async () => {
  const id = (await api('POST', '/create', { name: '换目标' })).preset.id;
  await api('POST', '/save', { id, patch: { body: 'rewrite', text: '换目标正文' } });
  assert.ok((await prewarmAgyNewChat(admin, { agyStandalone: true })).ok);
  const moving = prewarmAgyNewChat(admin, { agyStandalone: true, promptPreset: id });
  const dir = takeSpareStandaloneDir(admin);
  assert.ok(existsSync(dir));
  assert.equal((await moving).reason, 'superseded');
  await _resetSpareForTest();
  assert.ok(existsSync(dir), '归真对话的目录不随备用收尸');

  const warm = prewarmAgyNewChat(admin, { cwd: project, promptPreset: id });
  const sid = await chat({ promptPreset: id });
  assert.equal(sid, (await warm).sessionId);
  await api('POST', '/remove', { id });
});

test('旧版程序不认 --agent：去掉参数重起，官方正文照常，自写正文说清原因', async () => {
  const old = at('old-agy.mjs');
  writeFileSync(old, `if (process.argv.includes('--agent')) { console.error('flags provided but not defined: -agent\\nUsage: agy acp'); process.exit(1); }\nawait import(${JSON.stringify(pathToFileURL(FAKE_AGENT).href)});\n`);
  process.env.AGY_BIN = old;
  const c = new AcpClient({ daemonCwd: at('daemon'), logFile: null, env: { ...process.env, FAKE_AGY_AGENTS_DIR: at('old-agents') }, agentSlot: createAgentSlot(at('old-agents'), { root: data }) });
  try {
    assert.ok((await c.createSession({ cwd: project })).sessionId);
    await assert.rejects(c.createSession({ cwd: project, promptBody: { text: '甲', tools: TOOLS } }), /不支持替换官方正文/);
    // 升级后换了进程就能用
    writeFileSync(old, `await import(${JSON.stringify(pathToFileURL(FAKE_AGENT).href)});\n`);
    utimesSync(old, new Date(), new Date(Date.now() + 5000));
    c.proc.kill();
    await until(() => !c.ready);
    assert.ok((await c.createSession({ cwd: project, promptBody: { text: '甲', tools: TOOLS } })).sessionId);
  } finally { c.shutdown(); process.env.AGY_BIN = FAKE_AGENT; }
});

test('列表与预览：分段目录、微调的冲突、官方正文、各块来源', async () => {
  const all = await api('GET', '');
  assert.deepEqual(all.sections.map((s) => s.id), SECTION_IDS);
  assert.deepEqual(all.sections.find((s) => s.id === 'phoneControl'), { id: 'phoneControl', group: 'tools', need: 'none', skills: false });

  const base = await api('POST', '/preview', { id: 'default', cwd: project });
  assert.deepEqual([base.official, base.missing, base.fixed.text, base.varies], [{ version: '1.5.10', model: 'Antigravity' }, false, '', []]);
  assert.equal(base.segs[0].text, OFFICIAL);
  assert.deepEqual(base.segs.filter((s) => s.kind === 'md').map((s) => [s.scope, path.basename(s.path)]), [['user', 'GEMINI.md'], ['project', 'AGENTS.md']]);
  assert.equal(base.total, base.fixed.tokens + base.segs.reduce((n, s) => n + s.tokens, 0));

  const tweak = { base: { version: '1.0', model: 'Antigravity', text: OFFICIAL.replace('Be careful.', 'Be slow.') }, text: OFFICIAL.replace('Be careful.', 'Be fast.') };
  const mine = await api('POST', '/preview', { id: 'default', cwd: project, patch: { body: 'tweak', tweak } });
  assert.equal(mine.conflicts.length, 1);
  assert.ok(mine.segs.some((s) => s.kind === 'body' && s.src === 'custom' && s.text.includes('Be fast.')));
  assert.ok(mine.fixed.text.includes('- draw (') && mine.fixed.tokens > 0);

  const blank = await api('POST', '/preview', { id: 'blank' });
  assert.deepEqual([blank.cwd, blank.segs.filter((s) => s.kind !== 'section').length, blank.sections.every((s) => !s.on)], [null, 0, true]);
  assert.deepEqual((await api('POST', '/preview', { id: 'default' })).varies, ['md']);
});
