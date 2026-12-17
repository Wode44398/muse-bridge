// 插件接口九期：Claude 运行模式（ctx.claude.mode，净室）、ctx.chat.run 的 clean / fresh、ctx.claude.instructionFiles。
// 不真起 Claude：登记表、模式解析、净室参数改写、插件贡献的作用域过滤直接调；ctx.chat 换假执行器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-api9-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_PLUGINS_STATE = path.join(tmp, 'plugins.json');
process.env.BRIDGE_PLUGINS_DIR = path.join(tmp, 'plugins');

const { kernel } = await import('./state.mjs');
const { installMixins } = await import('./host.mjs');
const CT = await import('./claude-tools.mjs');
const { cliCompatArgs } = await import('../runtime/claude-cli.mjs');
const CM = await import('../runtime/claude-modes.mjs');
const chat = await import('./chat.mjs');
const { recordChatPrefs } = await import('../runtime/chat-prefs.mjs');

installMixins();
kernel.provide('router', { on: () => () => {}, use: () => () => {}, prefix: () => () => {}, has: () => false });

let n = 0;
async function addPlugin(apply, extra = {}) {
  const id = 'v9-' + (++n);
  await kernel.register({ id, name: id, source: 'local', dir: tmp, pluginApi: 3, load: async () => ({ apply }), ...extra });
  return id;
}
const dataDir = path.join(tmp, 'host-data');
mkdirSync(dataDir, { recursive: true });
const HOST = { kind: 'admin', sandbox: false, cwd: tmp, key: 'admin', dataDir };
const MEMBER = { kind: 'user', user: 'u1', name: 'alice', sandbox: true, cwd: tmp, key: 'u:u1' };

test.before(async () => { await kernel.start(); });
test.after(async () => { await kernel.stop(); chat._setTestRunner(null); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

test('能力名登记了；登记校验：id、launch、base、label、icon', async () => {
  let c;
  await addPlugin((ctx) => { c = ctx; });
  for (const f of ['claude.mode', 'chat.clean', 'chat.fresh', 'claude.instructions', 'claude.input.drop']) assert.equal(c.has(f), true, f);
  const ok = { label: '空白', launch: () => ({}) };
  assert.throws(() => c.claude.mode('Bad', ok), /小写字母/);
  assert.throws(() => c.claude.mode('x', { label: '空白' }), /launch/);
  assert.throws(() => c.claude.mode('x', { ...ok, base: 'standard' }), /clean/);
  assert.throws(() => c.claude.mode('x', { launch: () => ({}) }), /label/);
  assert.throws(() => c.claude.mode('x', { ...ok, icon: '<script>' }), /icon/);
  assert.throws(() => c.claude.mode('x', { ...ok, who: 'everyone' }), /who/);
});

test('菜单清单按身份过滤；形态 = mode:<插件>/<模式>；插件停了就不在了', async () => {
  const id = await addPlugin((ctx) => {
    ctx.claude.mode('blank', { label: '空白', labelEn: 'Blank', description: '只有记忆', icon: 'M4 2h8v12H4z', launch: () => ({}) });
    ctx.claude.mode('team', { label: '共享', who: 'members', launch: () => ({}) });
  });
  const shape = 'mode:' + id + '/blank';
  const host = CM.runModesFor(HOST).filter((m) => m.plugin === id);
  assert.deepEqual(host.map((m) => m.shape), [shape, 'mode:' + id + '/team']);
  assert.equal(host[0].labelEn, 'Blank');
  assert.equal(host[0].icon, 'M4 2h8v12H4z');
  assert.deepEqual(CM.runModesFor(MEMBER).filter((m) => m.plugin === id).map((m) => m.label), ['共享'], 'who 缺省只给主机本人');
  assert.deepEqual(CM.runModesFor({ ...HOST, snap: { token: 't' } }), [], '快照访客没有');
  assert.ok(CM.modeFor(HOST, shape));
  assert.equal(CM.modeFor(MEMBER, shape), null);
  assert.equal(CM.isModeShape(shape), true);
  assert.equal(CM.isModeShape('project'), false);
  await kernel.setEnabled(id, false);
  assert.equal(CM.modeFor(HOST, shape), null);
});

test('launch：拿到 turn（带 mode / cwd），工具清单只收内置工具名；超长提示词、抛错 → 报错', async () => {
  let seen = null;
  const id = await addPlugin((ctx) => {
    ctx.claude.mode('blank', { label: '空白', launch: (turn) => { seen = turn; return { systemPrompt: '记忆：' + turn.cwd, tools: ['Read', 'Read', 'mcp__x__y', 'bash', 'Grep'], ownTools: true }; } });
    ctx.claude.mode('huge', { label: '太大', launch: () => ({ systemPrompt: 'x'.repeat(600_001) }) });
    ctx.claude.mode('boom', { label: '炸', launch: () => { throw new Error('读不到记忆'); } });
  });
  const shape = 'mode:' + id + '/blank';
  const r = await CM.resolveModeTurn(HOST, { sessionId: null, shape, family: null, message: '你好', source: null });
  assert.deepEqual(r.clean, { shape, owner: id, label: '空白', systemPrompt: '记忆：' + tmp, tools: ['Read', 'Grep'], ownTools: true });
  assert.equal(seen.mode, shape);
  assert.equal(seen.message, '你好');
  assert.equal(seen.owner.kind, 'admin');
  assert.match((await CM.resolveModeTurn(HOST, { shape: 'mode:' + id + '/huge' })).error.message, /超过上限/);
  const boom = await CM.resolveModeTurn(HOST, { shape: 'mode:' + id + '/boom' });
  assert.equal(boom.error.title, '运行模式准备失败');
  assert.match(boom.error.message, /读不到记忆/);
  // 普通请求、项目对话：不是运行模式
  assert.equal(await CM.resolveModeTurn(HOST, { shape: 'project' }), null);
  assert.equal(await CM.resolveModeTurn(HOST, {}), null);
    assert.ok((await CM.resolveModeTurn(HOST, { shape, family: { origin: { kind: 'spawn' } } })).clean, '开子会话时点名的模式（start_session mode）认');
  assert.equal(await CM.resolveModeTurn(HOST, { shape, family: { origin: { kind: 'inbox' } } }), null, '别的服务端轮不认请求里的形态');
  assert.ok((await CM.resolveModeTurn(HOST, { shape, family: { origin: { kind: 'routine' } } })).clean);
  await kernel.setEnabled(id, false);
});

test('续聊按会话记着的形态；插件停了 → 「运行模式不可用」，不按普通会话跑', async () => {
  const id = await addPlugin((ctx) => { ctx.claude.mode('blank', { label: '空白', launch: () => ({ systemPrompt: 'S' }) }); });
  const shape = 'mode:' + id + '/blank';
  recordChatPrefs(HOST, 'sess-a', { model: null, shape });
  recordChatPrefs(HOST, 'sess-a', { model: null });   // 之后的轮不带形态也保住
  assert.equal(CM.sessionModeShape(HOST, 'sess-a'), shape);
  const r = await CM.resolveModeTurn(HOST, { sessionId: 'sess-a', shape: 'project' });   // 续聊不看请求里的
  assert.equal(r.clean.systemPrompt, 'S');
  recordChatPrefs(HOST, 'sess-b', { model: null, shape: 'mode:Bad/x' });
  assert.equal(CM.sessionModeShape(HOST, 'sess-b'), null, '不合格的形态不记');
  await kernel.setEnabled(id, false);
  const gone = await CM.resolveModeTurn(HOST, { sessionId: 'sess-a' });
  assert.equal(gone.error.title, '运行模式不可用');
  assert.match(gone.error.message, new RegExp(id));
});

test('净室作用域：只认模式所属插件；它的提示段不要、钩子照挂；resident:false 连常驻工具也不挂', async () => {
  const calls = [];
  const owner = await addPlugin((ctx) => {
    ctx.claude.tool({ name: 'mine', access: 'read', handler: () => 'm' });
    ctx.claude.prompt('我自己的提示段');
    ctx.claude.hook('UserPromptSubmit', () => { calls.push('owner'); return { context: 'A' }; });
    ctx.claude.input(({ message, attachments }) => ({ message: message + '[owner]', dropAttachments: attachments.filter((a) => a.endsWith('.txt')) }));
  });
  const other = await addPlugin((ctx) => {
    ctx.claude.tool({ name: 'theirs', handler: () => 't' });
    ctx.claude.prompt('别的插件的提示段');
    ctx.claude.hook('UserPromptSubmit', () => { calls.push('other'); return { context: 'B' }; });
    ctx.claude.input(({ message }) => ({ message: message + '[other]' }));
    ctx.claude.permission(() => 'deny');
  });
  const base = { kind: 'chat', ctx: HOST, snap: null, sessionId: 's1' };
  const normal = CT.pluginClaudeTurn(base);
  assert.ok(normal.mcpServers[CT.serverKeyOf(owner)] && normal.mcpServers[CT.serverKeyOf(other)]);

  const scoped = { ...base, mode: 'mode:' + owner + '/x', pluginScope: owner };
  const p = CT.pluginClaudeTurn(scoped, null, { resident: true });
  assert.deepEqual(Object.keys(p.mcpServers), [CT.serverKeyOf(owner)]);
  assert.deepEqual(p.allowedTools, [`mcp__${CT.serverKeyOf(owner)}__mine`]);
  assert.equal(p.prompt, '', '净室里提示段一概不要');
  const out = await p.hooks.UserPromptSubmit[0].hooks[0]({ hook_event_name: 'UserPromptSubmit', session_id: 's1' }, null, {});
  assert.deepEqual(calls, ['owner']);
  assert.equal(out.hookSpecificOutput.additionalContext, 'A');

  const bare = CT.pluginClaudeTurn(scoped, null, { resident: false });
  assert.deepEqual(Object.keys(bare.mcpServers), []);
  assert.ok(bare.hooks.UserPromptSubmit, '钩子还在');

  const pin = await CT.pluginInput(scoped, { message: 'm', attachments: ['/a/b.txt', '/a/c.png'] });
  assert.equal(pin.message, 'm[owner]');
  assert.deepEqual(pin.attachments, ['/a/c.png'], 'dropAttachments 拿掉了文本附件');
  // 审批策略不受作用域影响（主聊天传的是不带作用域的 turn）：别的插件照样能拦
  const pr = await CT.pluginPermission(base, { tool: 'Write', input: {} });
  assert.equal(pr.behavior, 'deny');
  await kernel.setEnabled(owner, false);
  await kernel.setEnabled(other, false);
});

test('cleanQueryOptions：自定义提示词、工具清单、只留给的 MCP、不读本机设置、关掉 CLI 自动注入；其余原样', () => {
  const hook = () => ({});
  const base = {
    cwd: 'X', model: 'm', resume: 'r', permissionMode: 'default', hooks: { PreToolUse: [{ hooks: [hook] }] },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: 'bridge 的一大段' },
    mcpServers: { bridge: {}, media: {} }, plugins: [{ type: 'local', path: 'p' }], agents: { a: {} }, allowedTools: ['mcp__visualize__show_widget'],
    env: { CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: 'p', CLAUDE_CODE_HARBOR_KITE: '1' }, extraArgs: { chrome: null }, settingSources: undefined,
    settings: JSON.stringify({ foo: 1, crossSessionInbound: 'accept' }),
  };
  const o = CM.cleanQueryOptions(base, { systemPrompt: '只有记忆', tools: ['Read', 'nope'] }, { mcpServers: { mine: { x: 1 } }, allowedTools: ['mcp__mine__a'] });
  assert.deepEqual(o.systemPrompt, { type: 'custom', prompt: '只有记忆', snapshot: false });
  assert.deepEqual(o.tools, ['Read']);
  assert.deepEqual(o.mcpServers, { mine: { x: 1 } });
  assert.equal(o.strictMcpConfig, true);
  assert.deepEqual(o.settingSources, []);
  assert.equal('plugins' in o, false);
  assert.equal('agents' in o, false);
  assert.deepEqual(o.allowedTools, ['mcp__mine__a']);
  // 净室同样带续接别的账号会话的兼容参数（只给认得它的 CLI 版本带，见 runtime/claude-cli.mjs cliCompatArgs）
  assert.deepEqual(o.extraArgs, { 'no-chrome': null, ...cliCompatArgs() });
  assert.equal(o.env.CLAUDE_CODE_OAUTH_TOKEN, 't');
  for (const k of ['CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_ATTACHMENTS']) assert.equal(o.env[k], '1', k);
  assert.equal(o.env.CLAUDE_CODE_HARBOR_KITE, '0', 'Claude Code 跨会话通道关掉：别的会话看不到、发不进来');
  assert.deepEqual(JSON.parse(o.settings), { foo: 1, crossSessionInbound: 'refuse' }, '入站闸 refuse，原来的 settings 保留');
  assert.equal(o.hooks, base.hooks);
  assert.equal(o.resume, 'r');
  assert.equal(o.model, 'm');
  assert.equal(base.systemPrompt.type, 'preset', '不改原对象');
  const none = CM.cleanQueryOptions(base, { systemPrompt: '' });
  assert.deepEqual(none.tools, []);
  assert.equal('allowedTools' in none, false);
  // 没给命令行工具：关掉 PowerShell 工具开关，环境信息的 Shell 行不再写「Bash tool also available」
  assert.equal(o.env.CLAUDE_CODE_USE_POWERSHELL_TOOL, '0');
  assert.equal(none.env.CLAUDE_CODE_USE_POWERSHELL_TOOL, '0');
  for (const t of ['Bash', 'PowerShell']) {
    const sh = CM.cleanQueryOptions(base, { systemPrompt: '', tools: [t] });
    assert.equal('CLAUDE_CODE_USE_POWERSHELL_TOOL' in sh.env, false, t + ' 给了就不动 CLI 的默认');
  }
});

test('ctx.chat.run({ clean, fresh })：提示词只有 prompt、工具清单传到执行器、不续写不记会话', async () => {
  const seen = [];
  chat._setTestRunner(async (uctx, o) => { seen.push(o); return { sessionId: 'sx-' + seen.length, text: 'ok', answer: 'ok', isError: false, files: [] }; });
  let c;
  await addPlugin((ctx) => { c = ctx; });
  const ws = c.sandbox('clean1');
  assert.throws(() => c.chat.run({ as: ws, message: 'x', clean: 'yes' }), /clean/);
  const r1 = await c.chat.run({ as: ws, session: 'k', message: '读这段', prompt: '你是读者', clean: { tools: ['Read', 'x'] }, fresh: true }).result;
  assert.equal(r1.ok, true);
  assert.deepEqual(seen[0].clean, { tools: ['Read'] });
  assert.equal(seen[0].append, '你是读者', '不拼核心的运行环境说明');
  assert.equal(seen[0].resume, null);
  await c.chat.run({ as: ws, session: 'k', message: '再来', clean: true, fresh: true }).result;
  assert.equal(seen[1].resume, null, 'fresh 不记会话，下一次也不续写');
  assert.deepEqual(seen[1].clean, { tools: [] });
  assert.equal(seen[1].append, '');
  // 不带 clean：照旧（运行环境说明 + 续写）
  await c.chat.run({ as: ws, session: 'k', message: '普通' }).result;
  await c.chat.run({ as: ws, session: 'k', message: '普通2' }).result;
  assert.equal(seen[2].clean, undefined);
  assert.match(seen[2].append, /运行环境/);
  assert.equal(seen[3].resume, 'sx-3');
});

test('instructionFiles：用户级 → 从盘根往下每层的 CLAUDE.md / .claude/CLAUDE.md / CLAUDE.local.md，只列存在的', async () => {
  let c;
  await addPlugin((ctx) => { c = ctx; });
  const cfg = path.join(tmp, 'cfg');
  const ws = path.join(tmp, 'proj', 'sub');
  mkdirSync(cfg, { recursive: true }); mkdirSync(path.join(ws, '.claude'), { recursive: true });
  writeFileSync(path.join(cfg, 'CLAUDE.md'), 'u');
  writeFileSync(path.join(tmp, 'proj', 'CLAUDE.md'), 'p');
  writeFileSync(path.join(ws, '.claude', 'CLAUDE.md'), 'pc');
  writeFileSync(path.join(ws, 'CLAUDE.local.md'), 'l');
  const list = await c.claude.instructionFiles(ws, { who: { kind: 'user', configDir: cfg } });
  const mine = list.filter((f) => f.path.startsWith(tmp));
  assert.deepEqual(mine.map((f) => [path.relative(tmp, f.path), f.scope]), [
    [path.join('cfg', 'CLAUDE.md'), 'user'],
    [path.join('proj', 'CLAUDE.md'), 'project'],
    [path.join('proj', 'sub', '.claude', 'CLAUDE.md'), 'project'],
    [path.join('proj', 'sub', 'CLAUDE.local.md'), 'local'],
  ]);
  assert.equal(await c.claude.instructionFiles('relative/path'), null);
  // 工作目录在配置目录的上级之下：用户级那份同时是祖先的 .claude/CLAUDE.md，只列一次（按用户级）
  const home = path.join(tmp, 'home');
  mkdirSync(path.join(home, '.claude'), { recursive: true }); mkdirSync(path.join(home, 'w'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'u');
  const dup = (await c.claude.instructionFiles(path.join(home, 'w'), { who: { kind: 'user', configDir: path.join(home, '.claude') } })).filter((f) => f.path.startsWith(home));
  assert.deepEqual(dup.map((f) => f.scope), ['user']);
});
