// 手机操控 MCP v2：多设备选择 + 本轮锁定 + 如实回报。用假手机（直接调长轮询/回传 handler）跑工具 handler。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 长轮询会记手机名册、命令会写审计：测试用临时数据目录，别写进程序根
process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(os.tmpdir(), 'bridge-phonetools-'));
const { buildPhoneControlTools, fmtObservation, fmtReadiness, fmtDeviceInfo } = await import('./phone-control-tools.mjs');
const { handleControlNext, handleControlResult, __resetForTest } = await import('../runtime/phone-control.mjs');

const identify = () => ({ kind: 'admin' });
function mkReq(url, body) {
  const req = new EventEmitter();
  req.url = url; req.headers = { 'user-agent': 'Dalvik/2.1.0 (Linux; U; Android 17; SM-F9760 Build/X)' };
  if (body !== undefined) setImmediate(() => { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  return req;
}
function mkRes() { const r = { ended: false }; r.writeHead = (s) => { r.status = s; return r; }; r.end = (b) => { r.body = b || ''; r.ended = true; }; return r; }

// 假手机：挂长轮询，收到命令就用 reply(op,args) 的返回值回传，然后再挂下一条。
function fakePhone(devId, name, reply, log) {
  let stopped = false;
  const loop = async () => {
    while (!stopped) {
      const res = mkRes();
      await handleControlNext(mkReq('/api/phone-control/next?wait=200&device=' + devId + '&name=' + encodeURIComponent(name)), res, { identify });
      while (!res.ended) await new Promise((r) => setTimeout(r, 5));
      if (res.status !== 200) continue;
      const cmd = JSON.parse(res.body);
      log.push(devId + ':' + cmd.op);
      let out;
      try { out = { ok: true, result: await reply(cmd.op, cmd.args) }; } catch (e) { out = { ok: false, error: e.message }; }
      await handleControlResult(mkReq('/api/phone-control/result?device=' + devId, { cmdId: cmd.cmdId, ...out }), mkRes(), { identify });
    }
  };
  loop();
  return () => { stopped = true; };
}
const byName = (tools, n) => tools.find((t) => t.name === n);
const textOf = (out) => out.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const obs = (pkg) => ({ package: pkg, screenW: 1080, screenH: 2400, elements: [{ i: 0, label: '搜索', clickable: true, bounds: [0, 0, 100, 100] }], windows: [{ i: 0, type: 1, pkg, active: true }], screenshot: 'AAAA', som: true });

test('两台在线：不指定设备的动作被拒绝；origin=发起那台时直接操作它，并在本轮锁定', async () => {
  __resetForTest();
  const log = [];
  const stopA = fakePhone('fold0001', 'Z Fold7', async (op) => (op === 'tap' ? { target: '[0]「搜索」', ...obs('com.a') } : obs('com.a')), log);
  const stopB = fakePhone('sphone02', 'Galaxy S', async () => obs('com.b'), log);
  await new Promise((r) => setTimeout(r, 30));

  const noOrigin = buildPhoneControlTools('admin', null, undefined);
  const refused = await byName(noOrigin, 'phone_tap').handler({ by: 'index', index: 0 });
  assert.match(textOf(refused), /2 台手机开着操控/);
  assert.equal(log.length, 0, '歧义时一条命令都不该发出去');

  const fromS = buildPhoneControlTools('admin', null, 'd:sphone02');
  const shot = await byName(fromS, 'phone_screen').handler({});
  assert.match(textOf(shot), /【Galaxy S】/);
  assert.ok(shot.content.some((c) => c.type === 'image' && c.data === 'AAAA'), '截图以扁平 image 块返回');
  // 显式换到 Fold：提示编号作废；之后不传 device 也锁在 Fold
  const t1 = await byName(fromS, 'phone_tap').handler({ index: 0, device: 'fold' });
  assert.match(textOf(t1), /已切换到 Z Fold7/);
  assert.match(textOf(t1), /点了 \[0\]「搜索」/);
  await byName(fromS, 'phone_screen').handler({});
  assert.deepEqual(log, ['sphone02:screen', 'fold0001:tap', 'fold0001:screen']);
  stopA(); stopB();
  await new Promise((r) => setTimeout(r, 250));
  __resetForTest();
});

test('输入如实回报：无障碍路径回读没对上 → 明说没写进去，提交没生效 → 明说', async () => {
  __resetForTest();
  const log = [];
  const stop = fakePhone('fold0001', 'Z Fold7', async () => ({ path: 'a11y', verified: false, submitted: false, submitNote: '输入框不接受回车', imeReason: 'Bridge 输入法没在系统设置里启用', ...obs('com.tencent.mm') }), log);
  await new Promise((r) => setTimeout(r, 30));
  const tools = buildPhoneControlTools('admin', null, undefined);
  const out = await byName(tools, 'phone_input').handler({ text: '文件传输助手', submit: 'search' });
  const t = textOf(out);
  assert.match(t, /经无障碍写入/);
  assert.match(t, /输入框里没有这段文字/);
  assert.match(t, /没在系统设置里启用/);
  assert.match(t, /提交没有生效/);
  stop(); await new Promise((r) => setTimeout(r, 250));
  __resetForTest();
});

test('观察格式：多窗口标 w 编号、画面没变给警告、没元素时说明只能看图', () => {
  const r = {
    package: 'com.taobao.taobao', screenW: 2256, screenH: 2504, changed: false,
    ime: { visible: true, bounds: [0, 1400, 2256, 2504] },
    windows: [{ i: 0, type: 3, pkg: 'com.samsung.android.sm_cn', title: '支付安全' }, { i: 1, type: 1, pkg: 'com.taobao.taobao', active: true }],
    elements: [{ i: 0, w: 0, label: '忽略', clickable: true, bounds: [600, 2312, 1126, 2420] }, { i: 1, w: 1, label: '搜索栏', clickable: true, bounds: [193, 238, 1918, 333] }],
  };
  const s = fmtObservation(r, '【Z Fold7】');
  assert.match(s, /键盘已弹出/);
  assert.match(s, /画面和动作前一样/);
  assert.match(s, /w0 系统 支付安全/);
  assert.match(s, /\[1\] w1 「搜索栏」 可点/);
  assert.match(fmtObservation({ package: 'com.tencent.mm', elements: [] }), /只能看截图/);
  // 旧 apk 的元素（text/desc 字段）也能排
  assert.match(fmtObservation({ package: 'x', elements: [{ i: 3, text: '发送', clickable: true, bounds: [1, 2, 3, 4] }] }), /\[3\] 「发送」 可点/);
});

test('就绪自检文案：输入法没启用、锁屏会明确指出', () => {
  const s = fmtReadiness({ a11y: true, screenshot: true, imeEnabled: false, screenOn: true, locked: true, foreground: 'com.tencent.mm', screenW: 2256, screenH: 2504 });
  assert.match(s, /✓ 无障碍/);
  assert.match(s, /✗ Bridge 输入法没在系统里启用/);
  assert.match(s, /锁屏中/);
  assert.match(fmtReadiness(null), /版本较旧/);
});

test('电量 / 存储 / 网络：新 apk 回包显示一行，旧 apk 缺字段就不显示', () => {
  const s = fmtReadiness({ a11y: true, screenshot: true, screenOn: true,
    battery: { level: 83, charging: true, plugged: 'usb', saver: false, tempC: 31 },
    storage: { totalBytes: 256e9, freeBytes: 112.4e9 },
    network: { type: 'wifi', metered: true, validated: true } });
  assert.match(s, /电量 83%（充电中·USB）/);
  assert.match(s, /存储 剩余 112\/256 GB/);
  assert.match(s, /网络 Wi-Fi（按流量计费）/);
  assert.equal(fmtDeviceInfo({ a11y: true }), '');
  assert.doesNotMatch(fmtReadiness({ a11y: true, screenshot: true }), /电量|存储|网络/);
  assert.match(fmtDeviceInfo({ battery: { level: 100, full: true, tempC: 45 }, network: { type: 'none' } }), /电量 100%（已充满）（电池 45°C 偏热） · 网络 没联网/);
  assert.match(fmtDeviceInfo({ network: { type: 'cellular', validated: false } }), /移动数据（连上了但上不了网）/);
  assert.match(fmtDeviceInfo({ network: { type: 'wifi', vpn: true } }), /网络 Wi-Fi（经 VPN）$/);
  assert.match(fmtDeviceInfo({ network: { type: 'vpn', vpn: true } }), /网络 VPN$/);
});

test('画面没变的措辞：带截图时提醒网页/画布不在清单里；像素变了要说清', () => {
  assert.match(fmtObservation({ package: 'com.android.chrome', changed: false, screenshot: 'AAAA', elements: [] }), /元素清单和动作前一样，可能没生效（网页、画布、视频的内容不在清单里，以截图为准）/);
  assert.match(fmtObservation({ package: 'com.android.chrome', changed: true, changedBy: 'pixels', screenshot: 'AAAA', elements: [] }), /元素清单没变，但截图内容变了/);
});

test('打开类动作：旧 apk 回包还停在原前台 → 补看到新前台为止；新 apk 自己等前台就不再先查', async () => {
  __resetForTest();
  const log = [];
  let screens = 0;
  const stop = fakePhone('open0001', 'Z Fold7', async (op) => {
    if (op === 'status') return { a11y: true, foreground: 'com.bridge' };
    if (op === 'open_url') return obs('com.bridge');
    if (op === 'screen') return obs(++screens >= 2 ? 'com.android.chrome' : 'com.bridge');
    return {};
  }, log);
  await new Promise((r) => setTimeout(r, 30));
  const tools = buildPhoneControlTools('admin', null, undefined, 'sess-open');
  const out = await byName(tools, 'phone_open_url').handler({ url: 'https://example.com' });
  const t = textOf(out);
  assert.deepEqual(log, ['open0001:status', 'open0001:open_url', 'open0001:screen', 'open0001:screen']);
  assert.match(t, /已打开 https:\/\/example\.com/);
  assert.match(t, /com\.android\.chrome/);
  assert.doesNotMatch(t, /尚未到前台/);
  stop(); await new Promise((r) => setTimeout(r, 250));

  // 一直没换前台 → 补看 4 次后如实说明
  __resetForTest(); log.length = 0;
  const stop2 = fakePhone('open0002', 'Z Fold7', async (op) => (op === 'status' ? { foreground: 'com.bridge' } : obs('com.bridge')), log);
  await new Promise((r) => setTimeout(r, 30));
  const t2 = textOf(await byName(buildPhoneControlTools('admin', null, undefined, 'sess-open'), 'phone_open_settings').handler({ page: 'battery' }));
  assert.equal(log.filter((x) => x.endsWith(':screen')).length, 4);
  assert.match(t2, /⚠ 目标页面尚未到前台（前台还是 com\.bridge/);
  assert.match(t2, /以截图为准/);
  stop2(); await new Promise((r) => setTimeout(r, 250));

  // 新 apk：回包带 foreground，第二次起不再先查 status、也不补看
  __resetForTest(); log.length = 0;
  const stop3 = fakePhone('open0003', 'Z Fold7', async (op) => (op === 'status' ? { foreground: 'com.bridge' } : { foreground: op !== 'share', waitMs: 6000, ...obs(op === 'share' ? 'com.bridge' : 'com.android.chrome') }), log);
  await new Promise((r) => setTimeout(r, 30));
  const tools3 = buildPhoneControlTools('admin', null, undefined, 'sess-open');
  await byName(tools3, 'phone_open_url').handler({ url: 'https://a.com' });
  const t3 = textOf(await byName(tools3, 'phone_share').handler({ text: 'hi', target: '微信' }));
  assert.deepEqual(log, ['open0003:status', 'open0003:open_url', 'open0003:share']);
  assert.match(t3, /⚠ 等了 6 秒前台还是 com\.bridge/);
  stop3(); await new Promise((r) => setTimeout(r, 250));
  __resetForTest();
});

test('两个会话抢同一台：后来的被拦并说出对方是谁，phone_devices 标出占用', async () => {
  __resetForTest();
  const log = [];
  const stop = fakePhone('lease001', 'Z Fold7', async (op) => (op === 'status' ? { a11y: true } : obs('com.a')), log);
  await new Promise((r) => setTimeout(r, 30));
  const a = buildPhoneControlTools('admin', null, undefined, () => 'sessAAAA1111');
  const b = buildPhoneControlTools('admin', null, undefined, () => 'sessBBBB2222');
  const ta = await byName(a, 'phone_swipe').handler({ x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.3 });
  assert.doesNotMatch(textOf(ta), /另一个会话/);
  const tb = await byName(b, 'phone_tap').handler({ by: 'coord', x: 0.5, y: 0.5 });
  assert.match(textOf(tb), /正被另一个会话〈sessAAAA〉操控/);
  const dv = textOf(await byName(b, 'phone_devices').handler({}));
  assert.match(dv, /⚠ 正被另一个会话〈sessAAAA〉操控/);
  const dvA = textOf(await byName(a, 'phone_devices').handler({}));
  assert.doesNotMatch(dvA, /另一个会话/);
  assert.equal(log.filter((x) => x.endsWith(':tap')).length, 0, '被拦的点按不该发到手机');
  stop(); await new Promise((r) => setTimeout(r, 250));
  __resetForTest();
});

// —— 协议第 2–4、7 节：observe:auto、expect、新工具、按应用授权、清单新字段、就绪清单 ——
// 带 api 的假手机：记下每条命令；reply 抛错 = 手机回 ok:false
function v3Phone(devId, reply, { api = 3, name = 'Z Fold7' } = {}) {
  const cmds = [];
  let stopped = false;
  (async () => {
    while (!stopped) {
      const res = mkRes();
      await handleControlNext(mkReq('/api/phone-control/next?wait=200&device=' + devId + '&name=' + encodeURIComponent(name) + (api ? '&api=' + api : '')), res, { identify });
      while (!res.ended) await new Promise((r) => setTimeout(r, 5));
      if (res.status !== 200) continue;
      const cmd = JSON.parse(res.body);
      cmds.push(cmd);
      let out;
      try { out = { ok: true, result: await reply(cmd.op, cmd.args, cmds) }; } catch (e) { out = { ok: false, error: e.message }; }
      await handleControlResult(mkReq('/api/phone-control/result?device=' + devId, { cmdId: cmd.cmdId, ...out }), mkRes(), { identify });
    }
  })();
  return { cmds, ops: () => cmds.map((c) => c.op), stop: async () => { stopped = true; await new Promise((r) => setTimeout(r, 250)); } };
}
const wait30 = () => new Promise((r) => setTimeout(r, 30));
const elemsObs = (extra = {}) => ({ package: 'com.a', screenW: 1080, screenH: 2400, elements: [{ i: 120, label: '确定', clickable: true, bounds: [0, 0, 10, 10] }], ...extra });

test('observe 缺省：新 apk 发 auto、旧 apk 发 both；显式 auto 遇到旧 apk 也换成 both；expect 原样下发并写出等没等到', async () => {
  __resetForTest();
  const n = v3Phone('auto0001', () => ({ ...elemsObs({ shot: 'skipped' }), target: '[120]「确定」', expect: { met: true, waitedMs: 1240 } }));
  await wait30();
  const tools = buildPhoneControlTools('admin', null, undefined, 'sessAUTO');
  const out = textOf(await byName(tools, 'phone_tap').handler({ index: 120, expect: { text: '已完成', timeoutMs: 99_000, junk: 1 } }));
  const a = n.cmds[0].args;
  assert.equal(a.observe, 'auto');
  assert.equal(a.withScreen, true);
  assert.deepEqual(a.expect, { text: '已完成', timeoutMs: 15_000 }, 'expect 只留认识的字段、超时夹到 15 秒');
  assert.equal(a._agent, 'claude');
  assert.match(out, /点了 \[120\]「确定」。预期条件已出现（等了 1\.2 秒）/);
  assert.match(out, /元素读得全，没附截图；要看图传 observe:'both'/);
  await n.stop();
  __resetForTest();
  const o = v3Phone('auto0002', () => elemsObs(), { api: 0 });
  await wait30();
  const t2 = buildPhoneControlTools('admin', null, undefined, 'sessAUTO');
  await byName(t2, 'phone_key').handler({ key: 'back' });
  await byName(t2, 'phone_key').handler({ key: 'back', observe: 'auto' });
  await byName(t2, 'phone_key').handler({ key: 'back', observe: 'none' });
  assert.deepEqual(o.cmds.map((c) => c.args.observe), ['both', 'both', 'none']);
  await o.stop();
  __resetForTest();
});

test('新工具在旧 apk 上直接报版本太旧，一条命令都不发', async () => {
  __resetForTest();
  const o = v3Phone('oldtool1', () => elemsObs(), { api: 0 });
  await wait30();
  const tools = buildPhoneControlTools('admin', null, undefined, 'sessOLD');
  const calls = {
    phone_batch: { steps: [{ op: 'key', key: 'back' }] }, phone_wait_for: { text: 'x' }, phone_drag: { x1: 0, y1: 0, x2: 1, y2: 1 },
    phone_pinch: { scale: 2 }, phone_element_action: { index: 1, perform: 'expand' },
  };
  for (const [name, args] of Object.entries(calls)) assert.match(textOf(await byName(tools, name).handler(args)), /这台手机的 app 版本太旧，请更新/, name);
  assert.equal(o.cmds.length, 0);
  await o.stop();
  __resetForTest();
});

test('phone_batch：步骤补齐 by 等缺省值、element_action 认 perform；逐步结果与停在第几步写清楚，最后附画面', async () => {
  __resetForTest();
  const n = v3Phone('batch001', (op) => (op === 'batch'
    ? { steps: [{ op: 'tap', ok: true, target: '[3]「7」', changed: true }, { op: 'tap', ok: true, target: '「+」', changed: false }, { op: 'wait_for', ok: false, met: false, error: '等了 8 秒没出现「=」' }], stoppedAt: 2, ...elemsObs() }
    : elemsObs()));
  await wait30();
  const tools = buildPhoneControlTools('admin', null, undefined, 'sessBATCH');
  const out = textOf(await byName(tools, 'phone_batch').handler({ steps: [
    { op: 'tap', index: 3 }, { op: 'tap', text: '+' }, { op: 'wait_for', text: '=' }, { op: 'element_action', index: 9, perform: 'expand', observe: 'both' }, { op: 'input', text: '12' },
  ] }));
  const sent = n.cmds[0].args;
  assert.equal(n.cmds[0].op, 'batch');
  assert.equal(sent.observe, 'auto');
  assert.deepEqual(sent.steps, [
    { op: 'tap', index: 3, by: 'index' },
    { op: 'tap', text: '+', by: 'text' },
    { op: 'wait_for', text: '=', timeoutMs: 8000 },
    { op: 'element_action', index: 9, action: 'expand' },
    { op: 'input', text: '12', by: 'focused', clear: true, submit: '' },
  ]);
  assert.match(out, /批量执行在第 3 步停下（共 5 步），后面的没有执行/);
  assert.match(out, /1\. ✓ 点按：\[3\]「7」/);
  assert.match(out, /2\. ✓ 点按：「\+」，清单没变/);
  assert.match(out, /3\. ✗ 等条件：没等到条件——等了 8 秒没出现「=」/);
  assert.match(out, /\[120\] 「确定」/);
  // 不认识的 op / 太多步：不发
  assert.match(textOf(await byName(tools, 'phone_batch').handler({ steps: [{ op: 'screen' }] })), /不能放进 phone_batch/);
  assert.match(textOf(await byName(tools, 'phone_batch').handler({ steps: [{ op: 'element_action', index: 1 }] })), /要给 index 和 action/);
  assert.equal(n.cmds.length, 1);
  await n.stop();
  __resetForTest();
});

test('phone_wait_for / phone_drag / phone_pinch / phone_element_action 下发的参数与结果措辞', async () => {
  __resetForTest();
  const n = v3Phone('newops01', (op) => ({
    wait_for: { met: false, waitedMs: 8000, ...elemsObs() },
    drag: { target: '[4]「文件夹」', ...elemsObs() },
    pinch: elemsObs(),
    element_action: { target: '[5]「音量」', performed: true, ...elemsObs() },
  }[op] || elemsObs()));
  await wait30();
  const tools = buildPhoneControlTools('admin', null, undefined, 'sessOPS');
  assert.match(textOf(await byName(tools, 'phone_wait_for').handler({ text: '支付成功', timeoutMs: 60_000 })), /⚠ 等了 8 秒没等到出现「支付成功」/);
  assert.match(textOf(await byName(tools, 'phone_drag').handler({ index: 4, toIndex: 7 })), /拖动了 \[4\]「文件夹」/);
  assert.match(textOf(await byName(tools, 'phone_pinch').handler({ scale: 0.5 })), /已缩小 ×0\.5/);
  assert.match(textOf(await byName(tools, 'phone_element_action').handler({ index: 5, perform: 'set_progress', value: 30 })), /对 \[5\]「音量」 执行了 set_progress/);
  const by = Object.fromEntries(n.cmds.map((c) => [c.op, c.args]));
  assert.equal(by.wait_for.timeoutMs, 15_000);
  assert.equal(by.wait_for.text, '支付成功');
  assert.deepEqual([by.drag.by, by.drag.from, by.drag.to], ['index', 4, 7]);
  assert.equal(by.pinch.scale, 0.5);
  assert.deepEqual([by.element_action.index, by.element_action.action, by.element_action.value], [5, 'set_progress', 30]);
  await n.stop();
  __resetForTest();
});

test('按应用授权：APP_AUTH → authorize_app → 允许后原命令重发一次（带 _appOk）；拒绝如实说；外壳没开改在聊天里问', async () => {
  __resetForTest();
  let allowed = false, authAnswer = { allow: 'session' };
  const n = v3Phone('appauth1', (op, args) => {
    if (op === 'authorize_app') { if (authAnswer instanceof Error) throw authAnswer; if (authAnswer.allow !== 'deny') allowed = true; return authAnswer; }
    // 手机的规矩：自己记过放行、或这条命令带着 _appOk（用户在聊天里点的允许）才放
    if (op === 'tap' && !allowed && args._appOk !== 'com.tencent.mm') throw new Error('APP_AUTH:' + JSON.stringify({ pkg: 'com.tencent.mm', label: '微信', sensitive: true }));
    return { target: '[1]「发送」', ...elemsObs() };
  });
  await wait30();
  const asked = [];
  const confirm = async (p) => { asked.push(p); return p.kind === 'confirm' && /微信/.test(p.question) && p.deviceId === null; };
  const tools = buildPhoneControlTools('admin', null, undefined, 'sessAUTH', { confirm, agent: 'agy' });
  const ok = textOf(await byName(tools, 'phone_tap').handler({ index: 1 }));
  assert.match(ok, /点了 \[1\]「发送」/);
  assert.deepEqual(n.ops(), ['tap', 'authorize_app', 'tap']);
  const auth = n.cmds[1].args;
  assert.deepEqual([auth.pkg, auth.label, auth._agent], ['com.tencent.mm', '微信', 'agy']);
  assert.equal(asked.length, 0, '外壳答了就不在聊天里问');
  // 拒绝
  allowed = false; authAnswer = { allow: 'deny' };
  assert.match(textOf(await byName(tools, 'phone_tap').handler({ index: 1 })), /用户没有允许操作〈微信〉/);
  // 外壳没开（authorize_app 回错误）→ 聊天里问，允许后重发；重发带 _appOk，手机据此放行
  authAnswer = new Error('外壳没开');
  const before = n.cmds.length;
  const t3 = textOf(await byName(tools, 'phone_tap').handler({ index: 1 }));
  assert.equal(asked.length, 1);
  assert.match(asked[0].question, /允许操作〈微信〉？/);
  assert.match(asked[0].detail, /Antigravity 请求操作 微信（com\.tencent\.mm），这是敏感应用，是否允许？/);
  assert.deepEqual(n.ops().slice(before), ['tap', 'authorize_app', 'tap']);
  assert.match(t3, /点了 \[1\]「发送」/);
  assert.equal(n.cmds.at(-1).args._appOk, 'com.tencent.mm');
  assert.equal(n.cmds[before].args._appOk, undefined, '第一次发不带');
  await n.stop();
  __resetForTest();
});

test('phone_confirm：外壳卡片带 title / yes / no / refs，问话由调用方写；send_sms 的问话用「X 请求…，是否允许？」', async () => {
  __resetForTest();
  const n = v3Phone('confirm1', (op) => (op === 'confirm' ? { confirmed: true } : { ok: 1 }));
  await wait30();
  const tools = buildPhoneControlTools('admin', null, undefined, 'sessCONF', { agent: 'codex' });
  assert.match(textOf(await byName(tools, 'phone_confirm').handler({ question: '给 张三 发送“七点见”，是否允许？', refs: [3, 4.5, -1, 9] })), /用户已确认/);
  const c = n.cmds[0].args;
  assert.deepEqual([c.title, c.yes, c.no, c.refs, c._agent], ['确认操作', '允许', '拒绝', [3, 9], 'codex']);
  await byName(tools, 'phone_send_sms').handler({ to: '10086', body: '查话费' });
  assert.match(n.cmds[1].args.question, /^Codex 请求用 Z Fold7（安卓 17） 给 10086 发短信，是否允许？$/);
  assert.deepEqual(n.ops(), ['confirm', 'confirm', 'send_sms']);
  await n.stop();
  __resetForTest();
});

test('清单新字段：置灰、状态、数值、行列、可用动作；用户碰过屏幕；落点被盖住改走元素动作', () => {
  const s = fmtObservation({
    package: 'com.android.settings', userTouch: { agoMs: 4200 },
    elements: [
      { i: 7, label: '提交', clickable: true, enabled: false, bounds: [1, 2, 3, 4] },
      { i: 8, label: '蓝牙', checkable: true, checked: true, state: '已开启', bounds: [1, 2, 3, 4] },
      { i: 9, label: '亮度', range: { min: 0, max: 255, cur: 128 }, actions: ['set_progress', 'scroll_forward', '重置', '更多', '多出来的'], bounds: [1, 2, 3, 4] },
      { i: 10, label: '张三', row: 2, col: 0, bounds: [1, 2, 3, 4] },
    ],
  });
  assert.match(s, /⚠ 用户 4 秒前自己碰过屏幕/);
  assert.match(s, /\[7\] 「提交」 置灰\/可点/);
  assert.match(s, /\[8\] 「蓝牙」 已勾选 状态「已开启」/);
  assert.match(s, /\[9\] 「亮度」 数值 128（0–255） 可用动作 set_progress、scroll_forward、重置、更多 @/);
  assert.match(s, /\[10\] 「张三」 第3行第1列 @/);
  assert.doesNotMatch(fmtObservation({ package: 'x', shot: 'few', screenshot: 'AAAA', elements: [] }), /没附截图/, '附了图的原因不解释');
});

test('就绪清单：悬浮外壳、音量键叫停、按应用授权三行；旧 apk 缺字段不显示', () => {
  const s = fmtReadiness({ a11y: true, screenshot: true, screenOn: true, shell: false, estopKey: true, keyFilter: false, appScope: 'ask' });
  assert.match(s, /△ 悬浮外壳没开/);
  assert.match(s, /音量键叫停开着，但系统还没把按键交给无障碍服务/);
  assert.match(s, /△ 按应用授权开着/);
  const ok = fmtReadiness({ a11y: true, shell: true, estopKey: true, keyFilter: true, appScope: 'all' });
  assert.match(ok, /✓ 悬浮外壳开着/);
  assert.match(ok, /✓ 音量下键可随时叫停/);
  assert.match(ok, /✓ 可操作的 app 不限/);
  assert.doesNotMatch(fmtReadiness({ a11y: true }), /外壳|音量键|按应用授权/);
});
