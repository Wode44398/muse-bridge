// Codex 的 bridge_local_pc（stdio MCP）：真起这个进程，用 MCP 客户端连上，背后是假的 bridge 内部设备接口。
// 钉住：工具名不变（status / inspect / act）且都带 device 参数、动作清单跟上新执行层、请求带 by / frameKey = codex、
// status 列出设备与权限档、截图按新坐标帧排版、uia_action 的形状、档位不够时的提示。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CORE_REGISTER_URL } from '@bridge/core/modules/core-resolve.mjs';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'codex-local-pc-server.mjs');
const SECRET = 'FAKE-host-secret-for-codex-mcp-test';
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

// 整体兜底：子进程或连接挂住也不拖住测试进程
setTimeout(() => { console.error('bridge_local_pc 测试整体超时'); process.exit(1); }, 90_000).unref();

const DEVICES = [
  { id: 'dev-pc', name: '台式机', online: true, sameMachine: true, kind: 'desktop', platform: 'win32', client: { tier: 'control', version: '7.0.0', os: 'Windows 11' } },
  { id: 'dev-lap', name: 'Laptop', online: true, sameMachine: false, kind: 'desktop', platform: 'win32', client: { tier: 'observe', version: '7.0.0', os: 'Windows 10' } },
  { id: 'dev-old', name: '旧电脑', online: false, kind: 'desktop', platform: 'win32', lastOfflineAt: '2026-10-20T13:05:00.000Z', client: null },
];

// 假 bridge：主机密钥不对一律 404（同真接口）；device-op 按设备档位与动作回结果
async function fakeBridge(t) {
  const ops = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== `Bearer ${SECRET}`) return send(404, { error: 'not found' });
    if (req.method === 'GET' && req.url === '/api/internal/devices') return send(200, { enabled: true, devices: DEVICES });
    if (req.method !== 'POST' || req.url !== '/api/internal/device-op') return send(404, { error: 'not found' });
    const body = JSON.parse(raw);
    ops.push(body);
    const dev = DEVICES.find((d) => d.id === body.device || d.name === body.device);
    if (!dev) return send(200, { ok: false, error: `找不到设备「${body.device}」` });
    const who = { id: dev.id, name: dev.name, tier: dev.client.tier };
    const a = body.args.action;
    if (dev.client.tier === 'observe' && a !== 'screenshot') return send(200, { ok: false, error: '当前是只观察模式，不能执行 ' + a });
    if (a === 'screenshot') return send(200, { ok: true, device: who, result: { image: PNG_1PX, mimeType: 'image/png', fw: 1280, fh: 720, w: 2560, h: 1440, ox: 0, oy: 0 } });
    if (a === 'uia_action') {
      return send(200, {
        ok: true, device: who,
        result: { ok: true, action: 'uia_action', ref: body.args.ref, uiaAction: body.args.uiaAction, verify: { changed: true, stable: true, settledMs: 120, opened: [{ title: '另存为', process: 'notepad.exe' }] } },
      });
    }
    if (a === 'batch') {
      return send(200, {
        ok: true, device: who,
        result: { ok: false, completed: 1, total: 2, images: [], steps: [{ step: 1, action: 'key', keys: 'Ctrl+S', ok: true }, { step: 2, action: 'click', error: '坐标超出截图范围' }] },
      });
    }
    if (a === 'launch') {
      // 老客户端只回 {ok,pid,file}；新的带 action / foreground / verify
      if (body.args.file === 'old.exe') return send(200, { ok: true, device: who, result: { ok: true, pid: 42, file: 'old.exe' } });
      return send(200, {
        ok: true, device: who,
        result: { ok: true, action: 'launch', file: 'notepad.exe', pid: 1234, foreground: { hwnd: 7, title: '无标题 - 记事本', process: 'Notepad' }, verify: { changed: true, stable: true, settledMs: 900, opened: [{ hwnd: 7, title: '无标题 - 记事本', process: 'Notepad' }] } },
      });
    }
    if (a === 'type') {
      const w = { hwnd: 7, title: '无标题 - 记事本', process: 'Notepad' };
      return send(200, { ok: true, device: who, result: { ok: true, action: 'type', chars: String(body.args.text).length, sentTo: w, foreground: w } });
    }
    return send(200, { ok: false, error: '未知桌面动作：' + a });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }));
  return { ops, api: `http://127.0.0.1:${server.address().port}` };
}

const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

test('bridge_local_pc：status / inspect / act 经内部设备接口操作用户登记的电脑', { timeout: 60_000 }, async (t) => {
  const bridge = await fakeBridge(t);
  const client = new Client({ name: 'codex-device-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', CORE_REGISTER_URL, SERVER],
    env: { BRIDGE_DEVICE_API: bridge.api, BRIDGE_DEVICE_SECRET: SECRET },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (d) => { stderr += d; });
  try {
    await client.connect(transport);

    // 工具名不变（老 thread 历史里的调用对得上），都带 device 参数，动作清单跟上新执行层
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((x) => x.name).sort(), ['act', 'browser', 'inspect', 'status']);
    // browser：选浏览器（Web Bridge）+ 与服务器浏览器工具同一份参数表
    const bp = tools.find((x) => x.name === 'browser').inputSchema.properties;
    assert.ok(bp.device && bp.browser && bp.modifiers && bp.to_ref);
    assert.ok(bp.action.enum.includes('browsers'));
    const schema = (name) => tools.find((x) => x.name === name).inputSchema.properties;
    assert.ok(schema('inspect').device && schema('act').device);
    for (const a of ['zoom', 'wait_for_window', 'uia_tree', 'screenshot']) assert.ok(schema('inspect').action.enum.includes(a), a);
    for (const a of ['triple_click', 'wait', 'batch', 'uia_action']) assert.ok(schema('act').action.enum.includes(a), a);
    assert.ok(schema('act').actions && schema('act').expect && schema('act').screenshot_after);
    // 12-13 加的：drag（起止点 / 途经点）、横向滚轮、投递方式、弹出层小图、窗口最大化 / 最小化、原分辨率截图
    for (const k of ['to_x', 'to_y', 'to_ref', 'path', 'amount_x', 'delivery', 'shot', 'state']) assert.ok(schema('act')[k], k);
    assert.ok(schema('act').action.enum.includes('drag'));
    assert.ok(schema('act').actions.items.properties.action.enum.includes('drag'));
    assert.deepEqual(schema('act').delivery.enum, ['foreground', 'background']);
    assert.ok(schema('inspect').native && schema('inspect').shot);
    assert.match(tools.find((x) => x.name === 'act').description, /delivery/);

    // status：在线 / 离线、权限档、同机标记
    const status = text(await client.callTool({ name: 'status', arguments: {} }));
    assert.match(status, /● 在线 {2}台式机 {2}\[dev-pc\].*可观察并操作.*与 bridge 同一台机器/);
    assert.match(status, /● 在线 {2}Laptop {2}\[dev-lap\].*只允许观察/);
    assert.match(status, /○ 离线 {2}旧电脑 {2}\[dev-old\].*最后在线 2026-10-20 13:05 UTC/);
    assert.match(status, /有多台在线：inspect \/ act 要用 device 参数指定一台/);

    // 截图：图 + 新坐标帧说明；请求带 by / frameKey = codex
    const shot = await client.callTool({ name: 'inspect', arguments: { action: 'screenshot', device: '台式机' } });
    assert.equal(shot.isError, undefined);
    assert.deepEqual(shot.content[0], { type: 'image', data: PNG_1PX, mimeType: 'image/png' });
    assert.match(text(shot), /截图 1280×720（屏幕实际 2560×1440 像素）/);
    assert.deepEqual(bridge.ops[0], { op: 'desktop', args: { action: 'screenshot', frameKey: 'codex' }, timeoutMs: 45_000, by: 'codex', device: '台式机' });

    // uia_action：子动作放 uiaAction，结果确认照排
    const uia = await client.callTool({ name: 'act', arguments: { action: 'uia_action', uiaAction: 'invoke', ref: 3, device: 'dev-pc' } });
    assert.equal(uia.isError, undefined);
    assert.match(text(uia), /已对 ref3 执行 invoke/);
    assert.match(text(uia), /打开了窗口「另存为」\(notepad\.exe\)/);
    assert.deepEqual(bridge.ops[1].args, { action: 'uia_action', uiaAction: 'invoke', ref: 3, frameKey: 'codex' });

    // batch 中途停下：每一步照排、整体标错（不能吞成一句「未生效」）
    const batch = await client.callTool({ name: 'act', arguments: { action: 'batch', device: '台式机', actions: [{ action: 'key', keys: 'Ctrl+S' }, { action: 'click', x: 9999, y: 1 }] } });
    assert.equal(batch.isError, true);
    assert.match(text(batch), /批处理 1\/2 步完成（遇错停止）/);
    assert.match(text(batch), /第 2 步 click 失败：坐标超出截图范围/);
    assert.equal(bridge.ops[2].timeoutMs, 120_000);

    // launch 走结果确认排版（不再回一段 JSON）；老客户端的 {ok,pid,file} 也照排
    const launched = await client.callTool({ name: 'act', arguments: { action: 'launch', file: 'notepad.exe', device: '台式机' } });
    assert.equal(launched.isError, undefined);
    assert.match(text(launched), /已启动 notepad\.exe（pid 1234）/);
    assert.match(text(launched), /打开了窗口「无标题 - 记事本」\(Notepad\)/);
    const oldLaunch = await client.callTool({ name: 'act', arguments: { action: 'launch', file: 'old.exe', device: '台式机' } });
    assert.equal(text(oldLaunch), '已启动 old.exe（pid 42）');

    // type：报按键发往哪个窗口；长文本按字数放宽等待时间
    const typed = await client.callTool({ name: 'act', arguments: { action: 'type', text: 'x'.repeat(2000), window: 7, device: '台式机' } });
    assert.match(text(typed), /已输入 2000 个字符，按键发往：「无标题 - 记事本」\(Notepad\)$/);
    const typeOp = bridge.ops.find((o) => o.args.action === 'type');
    assert.equal(typeOp.args.window, 7);
    assert.ok(typeOp.timeoutMs > 120_000, String(typeOp.timeoutMs));

    // 只观察档的设备上动手：设备原话 + 怎么改
    const denied = await client.callTool({ name: 'act', arguments: { action: 'click', x: 10, y: 10, device: 'Laptop' } });
    assert.equal(denied.isError, true);
    assert.match(text(denied), /设备操作失败：当前是只观察模式，不能执行 click/);
    assert.match(text(denied), /设备「Laptop」现在是「只观察」档/);
  } catch (e) {
    if (stderr) e.message += '\n[子进程 stderr]\n' + stderr.slice(-2000);
    throw e;
  } finally {
    await client.close().catch(() => {});
  }
});
