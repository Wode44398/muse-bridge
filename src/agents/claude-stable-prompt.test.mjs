// 同一会话里启动参数不随「这条从哪台设备发、说了什么」变（12-04）：appendText 与挂载的工具集进 warmSig，
// 以前手机 / 电脑换着发、提到经验库里的 app、换了发起设备都会让停放的 CLI 对不上签名、冷起并重写整段提示缓存。
// 跑真的 runClaudeChat（假 SDK，见 testing/fake-claude-sdk.mjs），钉住：
//   · 手机发起一轮后手机工具组粘在会话上：手机 → 电脑 → 手机三轮同一个 CLI 接着用（没有第二次 query）；
//     电脑发的那一轮调手机文件工具直接回「不是从手机 App 发的」，出图指南按这一轮的发起端现取；
//   · 停放的 CLI 关掉后从电脑接着聊，冷起的 append 与工具集和手机那轮一模一样（粘性落了盘）；
//   · 插件关掉（插件系统启动后没有手机文件 / 手机操控插件）工具组照样下掉——可用性闸门优先于粘性；
//   · 经验库「文字提到」走 UserPromptSubmit 钩子，按用户原话给上下文，不进 appendText；
//   · originDevice 不进签名（同上：换发起设备不冷起）；
//   · 客户端形态在每条换手的路上都跟着这条消息走：挂起接力、预热接管（窄屏网页）、轮中插话（只升不降，含 routes/chat.mjs 的插话入口）、
//     CLI 自己开的后台任务通知轮（沿用上一轮）；项目对话的协调者不挂经验库钩子；钩子按用户原话匹配、同一个 app 不重复附。
//
// 本文件不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-claude-stable-prompt-')));
const dirs = {
  tmp,
  data: path.join(tmp, 'data'),
  vault: path.join(tmp, 'vault'),
  users: path.join(tmp, 'users'),
  claude: path.join(tmp, 'claude'),
  home: path.join(tmp, 'home'),
};
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|_CLAUDE_|CLAUDE|BRIDGE_|VERTEX_|GEMINI_|OPENROUTER_|GIT_)/i.test(k) || ['PORT', 'VAULT_PATH', 'PYTHONIOENCODING', 'CODEX_BIN', 'PV_PUBLIC_DOMAIN'].includes(k)) delete process.env[k];
}
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dirs.data,
  VAULT_PATH: dirs.vault,
  BRIDGE_USERS_ROOT: dirs.users,
  CLAUDE_CONFIG_DIR: dirs.claude,
  USERPROFILE: dirs.home,
  HOME: dirs.home,
  APPDATA: path.join(dirs.home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(dirs.home, 'AppData', 'Local'),
  BRIDGE_MODULES_SKIP: 'all',
  BRIDGE_CLAUDE_IN_CHROME: '0',
  BRIDGE_NO_ROUTINES: '1',
  BRIDGE_DESKTOP_MIRROR: '0',
  BRIDGE_CLAUDE_CLI_DOWNLOAD: '0',
  BRIDGE_PLUGINS_STATE: path.join(dirs.data, 'plugins.json'),
  BRIDGE_PLUGINS_DIR: path.join(dirs.data, 'plugins'),
  // 插件系统没启动时这两组按老开关算（plugins/state.mjs 的 pluginOr）：打开
  BRIDGE_PHONE_FS: '1',
  BRIDGE_PHONE_CONTROL: '1',
});
// 经验库在数据根（runtime/phone-playbook.mjs 的 ROOT = DATA_ROOT）：这里是临时目录里的一份假库，不碰真的那份
writeFileSync(path.join(dirs.data, 'phone-control-playbook.json'), JSON.stringify({
  apps: { 'com.tencent.mm': { names: ['微信', 'com.tencent.mm'], traits: ['底栏四个页签'], tasks: { send: { task: '发消息', steps: '点右上角搜索' } } } },
}));

const { makeChatHarness } = await import('./testing/chat-harness.mjs');
const { frames, closing, CONTROL, chatArgs, startBackground, BG_SHELL, BG_SHELL_INFO } = await import('./testing/chat-kit.mjs');
const { kernel } = await import('../plugins/state.mjs');
const { installMixins } = await import('../plugins/host.mjs');
const { PHONE_NOT_FROM_APP, buildPhoneTools } = await import('../mcp/phone-tools.mjs');
const { makeVisualizeMcp } = await import('../mcp/visualize.mjs');
const { makePlaybookMentionHook } = await import('./claude/hooks.mjs');
const { playbookForMention, playbookMentions } = await import('../runtime/phone-playbook.mjs');
const { handlePhoneResult } = await import('../runtime/phone-bridge.mjs');
const { registerChatRoutes, steerClient } = await import('../routes/chat.mjs');
const { phoneToolsFor, notePhoneTools, recordChatPrefs } = await import('../runtime/chat-prefs.mjs');
const { partsDigest, partsDiff, joinParts } = await import('./claude/append-parts.mjs');

const harness = makeChatHarness({ dirs });

test.after(() => {
  harness.shutdown();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const PHONE = { kind: 'phone', id: 'p1', model: 'Pixel' };
const phoneTurn = (ctx, msg, sid) => chatArgs(ctx, msg, { sessionId: sid, fromPhone: true, narrow: true, originDevice: 'p1', origin: PHONE });
const pcTurn = (ctx, msg, sid) => chatArgs(ctx, msg, { sessionId: sid, originDevice: 'pc-1' });
// 进程内 MCP 服务器的工具直接调（同 mcp/session-tools.test.mjs 的写法）
const callTool = (srv, name, args = {}) => srv.instance._registeredTools[name].handler(args, { _meta: {}, signal: new AbortController().signal });
const textOf = (out) => (out?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const shapeOf = (o) => ({
  append: o.systemPrompt && o.systemPrompt.append,
  servers: Object.keys(o.mcpServers || {}).sort(),
  hooks: Object.keys(o.hooks || {}).sort(),
});

let sid1 = null;
let firstShape = null;
let adminCtx = null;   // 管理员身份的 ctx（粘性记录读它的 dataDir）

test('粘住：手机 → 电脑 → 手机三轮同一个 CLI；电脑那轮手机文件工具直接报错，出图平台按轮现取', async () => {
  const seen = { procs: 0, pcPhoneList: null, viz: [], mention: [] };
  const text = await harness.run('sticky', async (h) => {
    const ctx = h.ctx();
    adminCtx = ctx;
    const sid = h.sid();
    sid1 = sid;
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      seen.procs++;
      firstShape = shapeOf(io.options);
      const srv = io.options.mcpServers;
      const readMe = async () => textOf(await callTool(srv.visualize, 'read_me', { modules: [] }));
      // 第一轮：手机发起
      await io.user();
      yield f.init(io);
      seen.viz.push(await readMe());
      yield* closing(io, f, '一');
      // 第二轮：电脑发起（同一个 CLI 接手）
      await io.user();
      yield f.init(io);
      seen.viz.push(await readMe());
      seen.pcPhoneList = textOf(await callTool(srv.phone, 'phone_list', {}));
      yield* closing(io, f, '二');
      // 第三轮：又回到手机，消息提到经验库里的 app：经验走钩子
      await io.user();
      yield f.init(io);
      seen.viz.push(await readMe());
      seen.mention = await io.hook('UserPromptSubmit', { prompt: '帮我打开微信给老王发消息' });
      yield* closing(io, f, '三');
      await io.user();
    }, CONTROL);
    const call1 = h.chat(phoneTurn(ctx, '看看手机里有什么', sid));
    await h.at(cli, 'user#2');
    const call2 = h.chat(pcTurn(ctx, '换到电脑上接着说', sid));
    await h.done(call2);
    await h.at(cli, 'user#3');
    const call3 = h.chat(phoneTurn(ctx, '帮我打开微信给老王发消息', sid));
    await h.done(call3);
    await h.at(cli, 'user#4');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call1);
  });
  // 三轮只起了一次 CLI：append、工具集、钩子、开关（含 originDevice 换了）都没让签名变
  assert.equal(seen.procs, 1);
  assert.doesNotMatch(text, /options changed/);
  assert.ok(firstShape.servers.includes('phone') && firstShape.servers.includes('phoneControl'), '手机发起的轮挂上两组手机工具：' + firstShape.servers);
  assert.ok(firstShape.hooks.includes('UserPromptSubmit'), '手机操控开着时挂经验库钩子');
  // 电脑发的那一轮：不下发给手机、直接说明
  assert.equal(seen.pcPhoneList, PHONE_NOT_FROM_APP);
  // 出图指南：手机 → 380 宽、电脑 → 680 宽、再回手机 → 380
  assert.match(seen.viz[0], /about 380px/);
  assert.match(seen.viz[1], /about 680px/);
  assert.match(seen.viz[2], /about 380px/);
  // 经验库「文字提到」：钩子按 prompt 给出，appendText 里没有
  const mention = playbookForMention('帮我打开微信给老王发消息');
  assert.ok(mention, '假库里的「微信」应当命中');
  assert.equal(seen.mention.length, 1);
  assert.equal(seen.mention[0].hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.equal(seen.mention[0].hookSpecificOutput.additionalContext, mention.trimStart());
  assert.ok(!firstShape.append.includes('这条消息提到'), 'appendText 不再带按消息变的经验段');
  assert.ok(firstShape.append.includes('【手机文件】') && firstShape.append.includes('【手机经验库】'));
  // 粘性落盘
  assert.deepEqual(phoneToolsFor(adminCtx, sid1), { fs: true, ctl: true });
});

test('停放的 CLI 关掉后从电脑接着聊：冷起的 append 与工具集和手机那轮一致', async () => {
  let shape = null;
  await harness.run('sticky-cold', async (h) => {
    const ctx = h.ctx();
    const f = frames(sid1, { cwd: ctx.cwd });
    h.script(async function* (io) {
      shape = shapeOf(io.options);
      await io.user();
      yield f.init(io);
      yield* closing(io, f, '四');
    }, CONTROL);
    const call = h.chat(pcTurn(ctx, '电脑上又开了一次', sid1));
    await h.done(call);
  });
  assert.deepEqual(shape, firstShape);
});

// ---- 换手路径上的客户端形态 ----
// 判据用「窄屏网页」：它的来源 kind 是 web，setTurnOrigin 按来源兜底推不出 narrow——哪条路漏传了 client，read_me 就会退成 680 宽。
const WEB = { kind: 'web', browser: 'Chrome', os: 'Windows' };
const narrowTurn = (ctx, msg, sid) => chatArgs(ctx, msg, { sessionId: sid, narrow: true });
// 手机文件命令确实下发了（没被「不是从手机 App 发的」拦下）：等它出现在这一轮的事件缓冲里，替手机回一条
async function answerPhone(h, key, sid, result = { entries: [{ name: 'a.txt', isDir: false, size: 2048 }] }) {
  let cmd = null;
  await h.until(() => (cmd = (h.gen(key, sid)?.events || []).find((e) => e && e.type === 'phone_cmd')), '手机文件命令下发到本轮');
  const req = Readable.from([Buffer.from(JSON.stringify({ cmdId: cmd.cmdId, ok: true, result }))]);
  req.headers = {};
  await handlePhoneResult(req, { writeHead() {}, end() {} }, { identify: () => ({ kind: 'admin' }) });
  return cmd;
}

test('挂起接力：手机发起的轮挂起中，窄屏网页来一条 → 新一轮按网页判（手机文件被拒、图表按手机宽度）', async () => {
  const seen = {};
  await harness.run('client-handoff', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      const srv = io.options.mcpServers;
      await io.user();
      yield f.init(io);
      yield* startBackground(io, f);
      const u2 = await io.user();
      yield f.init(io);
      seen.viz = textOf(await callTool(srv.visualize, 'read_me', { modules: [] }));
      seen.list = textOf(await callTool(srv.phone, 'phone_list', {}));
      yield* closing(io, f, '第二条的回答（后台还在跑）。', { bg: [BG_SHELL_INFO], result: { user_message_uuids: [u2.uuid] } });
      await io.pause('held2');
    }, CONTROL);
    const call1 = h.chat(phoneTurn(ctx, '后台下载一下', sid));
    await h.at(cli, 'user#2');
    const call2 = h.chat(narrowTurn(ctx, '手机浏览器上问一句', sid));
    await h.done(call2);
    await h.at(cli, 'held2');
    await h.stopTask(ctx.key, sid, 'bg1');
    h.stop(ctx.key, sid, { release: true });
    await h.done(call1);
  });
  assert.equal(seen.list, PHONE_NOT_FROM_APP);
  assert.match(seen.viz, /about 380px/);
});

test('预热接管：窄屏网页的第一条接走预热进程，签名不因窄屏变，图表按手机宽度', async () => {
  const seen = {};
  const text = await harness.run('client-spare', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const a = chatArgs(ctx, '', { prewarm: true });
    delete a.origin; delete a.limitReplay; delete a.limitResume; delete a.restartResume; delete a.globalMax; delete a.family;
    const cli = h.script(async function* (io) {
      seen.procs = (seen.procs || 0) + 1;
      yield f.init(io);
      await io.user();
      seen.viz = textOf(await callTool(io.options.mcpServers.visualize, 'read_me', { modules: [] }));
      yield* closing(io, f, '新会话的第一条回答。');
      await io.user();
    }, CONTROL);
    const warm = h.chat(a);
    await h.at(cli, 'user#1');
    const call = h.chat(chatArgs(ctx, '新会话第一条', { narrow: true }));
    await h.done(call);
    await h.at(cli, 'user#2');
    await h.releaseWarm(ctx.key, sid);
    await h.done(warm);
  });
  assert.equal(seen.procs, 1);
  assert.doesNotMatch(text, /spare CLI not used/);
  assert.match(seen.viz, /about 380px/);
});

test('轮中插话：手机发起的轮里从电脑插一句，手机文件照常下发、图表仍按手机宽度（只升不降）', async () => {
  const seen = {};
  await harness.run('client-steer-down', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      const srv = io.options.mcpServers;
      await io.user();
      yield f.init(io);
      await io.pause('mid');
      const s = await io.user();
      yield { type: 'command_lifecycle', command_uuid: s.uuid, state: 'started' };
      seen.viz = textOf(await callTool(srv.visualize, 'read_me', { modules: [] }));
      seen.list = textOf(await callTool(srv.phone, 'phone_list', {}));
      yield* f.say('扫完了，.tmp 也列出来了。');
      yield { type: 'command_lifecycle', command_uuid: s.uuid, state: 'completed' };
      await io.hook('Stop', { effort: { level: 'high' }, background_tasks: [] });
      yield f.result({ result: '扫完了，.tmp 也列出来了。', user_message_uuids: [s.uuid] });
      await io.user();
    }, CONTROL);
    const call = h.chat(phoneTurn(ctx, '扫一下 Download 里的大文件', sid));
    await h.at(cli, 'mid');
    assert.ok(h.steer(ctx.key, sid, { message: '.tmp 也删', attachments: [], origin: WEB, client: { phone: false, narrow: false } }));
    h.resume(cli, 'mid');
    await answerPhone(h, ctx.key, sid);
    await h.at(cli, 'user#3');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  assert.match(seen.viz, /about 380px/);
  assert.notEqual(seen.list, PHONE_NOT_FROM_APP);
  assert.match(seen.list, /a\.txt/);
});

test('轮中插话（经 /api/chat priority:next）：电脑发起的轮里窄屏网页插一句，图表升成手机宽度', async () => {
  const routes = {};
  registerChatRoutes({ on: (method, p, fn) => { routes[method + ' ' + p] = fn; } }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
  const post = (body, headers = {}) => new Promise((resolve) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method: 'POST', url: '/api/chat', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140', ...headers } });
    const out = { code: 0, body: '' };
    routes['POST /api/chat'](req, { writeHead(c) { out.code = c; return this; }, setHeader() {}, write() {}, end(b) { out.body = String(b || ''); resolve(out); } });
  });
  const seen = {};
  await harness.run('client-steer-route', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      await io.user();
      yield f.init(io);
      seen.before = textOf(await callTool(io.options.mcpServers.visualize, 'read_me', { modules: [] }));
      await io.pause('mid');
      const s = await io.user();
      yield { type: 'command_lifecycle', command_uuid: s.uuid, state: 'started' };
      seen.after = textOf(await callTool(io.options.mcpServers.visualize, 'read_me', { modules: [] }));
      yield* f.say('好的。');
      yield { type: 'command_lifecycle', command_uuid: s.uuid, state: 'completed' };
      await io.hook('Stop', { effort: { level: 'high' }, background_tasks: [] });
      yield f.result({ result: '好的。', user_message_uuids: [s.uuid] });
      await io.user();
    }, CONTROL);
    const call = h.chat(pcTurn(ctx, '画个图', sid));
    await h.at(cli, 'mid');
    seen.reply = await post({ message: '换成竖版', sessionId: sid, priority: 'next', narrow: true });
    h.resume(cli, 'mid');
    await h.at(cli, 'user#3');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  assert.equal(seen.reply.code, 200, seen.reply.body);
  assert.equal(JSON.parse(seen.reply.body).steered, true);
  assert.match(seen.before, /about 680px/);
  assert.match(seen.after, /about 380px/);
  // 插话入口取客户端形态的那一步：手机 App（client:'apk'）/ 窄屏网页 / 电脑网页
  assert.deepEqual(steerClient({}, { client: 'apk' }), { phone: true, narrow: false });
  assert.deepEqual(steerClient({}, { narrow: true }), { phone: false, narrow: true });
  assert.deepEqual(steerClient(undefined, undefined), { phone: false, narrow: false });
});

test('后台任务通知轮（CLI 停放后自己开的轮）：沿用上一轮的客户端形态，手机文件照常下发', async () => {
  const seen = {};
  await harness.run('client-adopt', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      const srv = io.options.mcpServers;
      await io.user();
      yield f.init(io);
      const input = { command: 'node dl.mjs', run_in_background: true, description: '下载' };
      yield* f.call([{ id: 'toolu_bg1', name: 'Bash', input }]);
      yield f.sys('task_started', { task_id: 'bg1', tool_use_id: 'toolu_bg1', task_type: 'local_bash', description: '下载', is_backgrounded: true });
      yield f.bgChanged([{ ...BG_SHELL, description: '下载' }]);
      yield f.toolResult('toolu_bg1', 'Command running in background with ID: bg1');
      // 本轮收笔前任务就结束：不悬停，CLI 定局后才出队通知、自己开一轮
      yield f.sys('task_notification', { task_id: 'bg1', tool_use_id: 'toolu_bg1', status: 'completed', output_file: 'bg1.output', summary: 'ok' });
      yield f.bgChanged([]);
      yield* closing(io, f, '下载挂好了。');
      yield f.init(io);
      seen.viz = textOf(await callTool(srv.visualize, 'read_me', { modules: [] }));
      seen.list = textOf(await callTool(srv.phone, 'phone_list', {}));
      yield* closing(io, f, '下载完了，已经写到手机上。', { result: { origin: { kind: 'task-notification' } } });
      await io.user();
    }, CONTROL);
    const call = h.chat(phoneTurn(ctx, '后台下载完把文件写到我手机', sid));
    await answerPhone(h, ctx.key, sid);
    await h.at(cli, 'user#2');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  assert.match(seen.viz, /about 380px/);
  assert.match(seen.list, /a\.txt/);
});

test('项目对话的协调者：手机发起也不挂经验库钩子（它调不到手机操控）', async () => {
  let shape = null;
  await harness.run('project-no-playbook', async (h) => {
    const ctx = h.ctx();
    const sid = h.sid();
    const f = frames(sid, { cwd: ctx.cwd });
    const cli = h.script(async function* (io) {
      shape = shapeOf(io.options);
      await io.user();
      yield f.init(io);
      yield* closing(io, f, '我来派活。');
      await io.user();
    }, CONTROL);
    const call = h.chat(chatArgs(ctx, '做个微信小程序', { fromPhone: true, narrow: true, origin: PHONE, shape: 'project', chatPrefs: { model: 'claude-opus-4-8', effort: 'high', ultracode: false, fast: false, shape: 'project' } }));
    await h.at(cli, 'user#2');
    await h.releaseWarm(ctx.key, sid);
    await h.done(call);
  });
  assert.ok(!shape.hooks.includes('UserPromptSubmit'), String(shape.hooks));
  assert.ok(!shape.append.includes('【手机经验库】'));
});

test('插件关掉：粘住了也照样下掉手机工具组与经验库钩子', async () => {
  installMixins();
  await kernel.start();   // 插件系统启动、没装手机文件 / 手机操控插件 → pluginOr 判不可用
  let shape = null;
  await harness.run('plugin-off', async (h) => {
    const ctx = h.ctx();
    const f = frames(sid1, { cwd: ctx.cwd });
    h.script(async function* (io) {
      shape = shapeOf(io.options);
      await io.user();
      yield f.init(io);
      yield* closing(io, f, '五');
    }, CONTROL);
    const call = h.chat(phoneTurn(ctx, '手机上再来一条', sid1));
    await h.done(call);
  });
  assert.ok(!shape.servers.includes('phone') && !shape.servers.includes('phoneControl'), String(shape.servers));
  assert.ok(!shape.hooks.includes('UserPromptSubmit'));
  assert.ok(!shape.append.includes('【手机文件】'));
});

test('手机文件工具：这一轮不是手机 App 发的就立即报错，不下发命令', async () => {
  let phone = false;
  const tools = buildPhoneTools('admin', () => null, () => phone);
  assert.ok(tools.length >= 6);
  for (const t of tools) {
    const out = await t.handler({ path: '@r1', items: [] });
    assert.equal(textOf(out), PHONE_NOT_FROM_APP, t.name);
  }
});

test('出图 read_me：platform 是 getter 时每次调用现取', async () => {
  let pf = 'mobile';
  const srv = makeVisualizeMcp({ platform: () => pf });
  assert.match(textOf(await callTool(srv, 'read_me', { modules: [] })), /about 380px/);
  pf = 'desktop';
  assert.match(textOf(await callTool(srv, 'read_me', { modules: [] })), /about 680px/);
  // 模型自己点名平台时以它为准
  assert.match(textOf(await callTool(srv, 'read_me', { modules: [], platform: 'mobile' })), /about 380px/);
});

test('经验库钩子：按用户原话给附加上下文，没提到就不加；读坏了不挡消息', async () => {
  let body = '点右上角搜索';
  const mentions = (t) => (t.includes('微信') ? [{ title: '微信', body }] : []);
  let said = '打开微信';
  const hook = makePlaybookMentionHook({ text: () => said, mentions });
  const first = await hook({ prompt: '打开微信' });
  assert.equal(first.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(first.hookSpecificOutput.additionalContext, /^【这条消息提到.*快照/);
  assert.match(first.hookSpecificOutput.additionalContext, /· 【微信】\n点右上角搜索/);
  // 同一个 CLI 里再提一次、经验没变：不再叠一份全文；phone_learn 改过之后再提：附上新版
  assert.deepEqual(await hook({ prompt: '再打开微信' }), {});
  body = '点底栏「通讯录」';
  assert.match((await hook({ prompt: '再打开微信' })).hookSpecificOutput.additionalContext, /通讯录/);
  // 匹配的是用户原话，不是拼了附件路径的整段提示（文件名里的「微信图片」不算提到）
  said = '帮我看看这张图';
  body = '又改了';
  assert.deepEqual(await hook({ prompt: '帮我看看这张图\n\n[用户上传了以下附件，绝对路径如下]\n- C:\\uploads\\1733-微信图片_20261204.jpg' }), {});
  said = '';
  assert.deepEqual(await hook({ prompt: '<task-notification>微信 下载完成</task-notification>' }), {}, '后台任务通知轮没有用户原话');
  // 没给 text 时退到 prompt 里附件标注之前的正文
  const bare = makePlaybookMentionHook({ mentions });
  assert.deepEqual(await bare({ prompt: '帮我看看这张图\n\n[用户上传了以下附件，绝对路径如下]\n- C:\\uploads\\1733-微信图片.jpg' }), {});
  assert.ok((await bare({ prompt: '打开微信\n\n[用户上传了以下附件，绝对路径如下]\n- C:\\uploads\\a.jpg' })).hookSpecificOutput);
  assert.deepEqual(await bare({}), {});
  const broken = makePlaybookMentionHook({ mentions: () => { throw new Error('bad json'); } });
  assert.deepEqual(await broken({ prompt: '微信' }), {});
  // 真经验库（临时目录里的假库）的按 app 拆分与拼接
  assert.deepEqual(playbookMentions('打开微信').map((b) => b.title), ['微信']);
  assert.deepEqual(playbookMentions('今天天气'), []);
});

test('手机工具粘性记录：只增不减，偏好写盘时原样带上', () => {
  const ctx = adminCtx;
  const sid = 'sticky-unit-1';
  assert.deepEqual(phoneToolsFor(ctx, sid), {});
  notePhoneTools(ctx, sid, { fs: true });
  assert.deepEqual(phoneToolsFor(ctx, sid), { fs: true });
  notePhoneTools(ctx, sid, { ctl: true });
  notePhoneTools(ctx, sid, {});   // 后来的轮没挂：不减
  assert.deepEqual(phoneToolsFor(ctx, sid), { fs: true, ctl: true });
  recordChatPrefs(ctx, sid, { model: 'claude-opus-4-8', effort: 'high', ultracode: false, fast: false });
  assert.deepEqual(phoneToolsFor(ctx, sid), { fs: true, ctl: true });
  assert.deepEqual(phoneToolsFor(ctx, ''), {});
  assert.deepEqual(phoneToolsFor({}, sid), {});
});

test('append 分段摘要：拼接与原文一致，只报变了的段', () => {
  const a = [['host', 'H'], ['phoneFs', 'P'], ['noPhone', '']];
  const b = [['host', 'H'], ['phoneFs', ''], ['noPhone', 'N']];
  assert.equal(joinParts(a), 'HP');
  assert.deepEqual(Object.keys(partsDigest(a)), ['host', 'phoneFs']);
  assert.deepEqual(partsDiff(partsDigest(a), partsDigest(b)), ['noPhone', 'phoneFs']);
  assert.deepEqual(partsDiff(partsDigest(a), partsDigest(a)), []);
  assert.deepEqual(partsDiff(null, partsDigest(a)), []);
});
