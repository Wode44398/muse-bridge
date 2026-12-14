// 手机操控通道 v2：按设备分桶。重点回归 09-25 真机事故——同账号两台手机抢同一条长轮询（互相顶掉、每秒空转），
// 命令随机落到其中一台（读屏在 A、点按在 B）。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 长轮询会把手机记进手机名册（client-origins.mjs，落在 DATA_ROOT）——测试用临时目录，别写进程序根
process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(os.tmpdir(), 'bridge-phonectl-'));
const {
  modelFromUA, deviceIdFromReq, parseReady, resolveDevice, listDevices, requestPhoneControl,
  handleControlNext, handleControlResult, handleControlEvent, isControlOnline, abortAll, __resetForTest,
  releaseLease, __ageForTest, usesIndex, renumbers, pushPhoneEvent, touchedDevices, ownerSeen,
} = await import('./phone-control.mjs');
const { _setReplyDepsForTest } = await import('./phone-reply.mjs');

const FOLD_DALVIK = 'Dalvik/2.1.0 (Linux; U; Android 17; SM-F9760 Build/CP1A.260805.001)';
const S_DALVIK = 'Dalvik/2.1.0 (Linux; U; Android 16; SM-S9370 Build/BP2A.250605.031)';
const S_WEBVIEW = 'Mozilla/5.0 (Linux; Android 16; SM-S9370 Build/BP2A.250605.031; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36';
const identify = () => ({ kind: 'admin' });

function mkReq(url, ua, headers = {}, body) {
  const req = new EventEmitter();
  req.url = url; req.method = body ? 'POST' : 'GET';
  req.headers = { 'user-agent': ua, ...headers };
  if (body !== undefined) {
    // readBody 按 data/end 事件读；下一拍推送
    setImmediate(() => { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  }
  return req;
}
function mkRes() {
  const res = { status: null, body: '', ended: false };
  res.writeHead = (s) => { res.status = s; return res; };
  res.end = (b) => { res.body = b || ''; res.ended = true; };
  return res;
}
const tick = () => new Promise((r) => setImmediate(r));

test('UA 抠机型：Dalvik / WebView 都能拿到，Chrome 精简 UA 的 K 不算', () => {
  assert.equal(modelFromUA(FOLD_DALVIK), 'SM-F9760');
  assert.equal(modelFromUA(S_WEBVIEW), 'SM-S9370');
  assert.equal(modelFromUA('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36'), '');
  assert.equal(modelFromUA(undefined), '');
});

test('设备身份优先级：?device > X-Bridge-Device > UA 里的 BridgeDevice/ > 机型号 > legacy', () => {
  assert.equal(deviceIdFromReq(mkReq('/api/phone-control/next?device=abc123XYZ', FOLD_DALVIK)), 'd:abc123XYZ');
  assert.equal(deviceIdFromReq(mkReq('/api/chat', FOLD_DALVIK, { 'x-bridge-device': 'hdr999aaa' })), 'd:hdr999aaa');
  assert.equal(deviceIdFromReq(mkReq('/api/chat', S_WEBVIEW + ' BridgeDevice/uaTok123')), 'd:uaTok123');
  assert.equal(deviceIdFromReq(mkReq('/api/chat', S_WEBVIEW)), 'm:SM-S9370');
  assert.equal(deviceIdFromReq(mkReq('/api/chat', 'curl/8')), 'legacy');
  // 非法 id（太短/带怪字符）不采信，退回机型号
  assert.equal(deviceIdFromReq(mkReq('/api/phone-control/next?device=a/b', FOLD_DALVIK)), 'm:SM-F9760');
});

test('就绪位解析', () => {
  assert.deepEqual(parseReady('a1s1i0d0w1l0o1'), { a11y: true, screenshot: true, imeEnabled: false, imeDefault: false, screenOn: true, locked: false, overlay: true });
  assert.equal(parseReady(''), null);
});

test('两台旧 apk 各挂各的长轮询，不再互相顶掉；命令只进指定那台', async () => {
  __resetForTest();
  const resA = mkRes(), resB = mkRes();
  await handleControlNext(mkReq('/api/phone-control/next?wait=25000', FOLD_DALVIK), resA, { identify });
  await handleControlNext(mkReq('/api/phone-control/next?wait=25000', S_DALVIK), resB, { identify });
  assert.equal(resA.ended, false, 'Fold 的长轮询不该被 S 顶掉');
  assert.equal(resB.ended, false);
  assert.equal(listDevices('admin').length, 2);

  const p = requestPhoneControl({ genKey: 'admin', deviceId: 'm:SM-S9370', op: 'screen', args: {}, timeoutMs: 2000 });
  await tick();
  assert.equal(resA.ended, false, '命令不能落到 Fold 上');
  assert.equal(resB.status, 200);
  const cmd = JSON.parse(resB.body);
  assert.equal(cmd.op, 'screen');

  // S 回传结果
  const rr = mkRes();
  await handleControlResult(mkReq('/api/phone-control/result', S_DALVIK, {}, { cmdId: cmd.cmdId, ok: true, result: { package: 'x' } }), rr, { identify });
  assert.equal(rr.status, 200);
  assert.deepEqual(await p, { package: 'x' });
  __resetForTest();
});

test('同一台设备重连时才顶掉自己上一个长轮询', async () => {
  __resetForTest();
  const r1 = mkRes(), r2 = mkRes();
  await handleControlNext(mkReq('/api/phone-control/next?device=fold0001', FOLD_DALVIK), r1, { identify });
  await handleControlNext(mkReq('/api/phone-control/next?device=fold0001', FOLD_DALVIK), r2, { identify });
  assert.equal(r1.status, 204);
  assert.equal(r2.ended, false);
  __resetForTest();
});

test('选设备：唯一在线 → 它；两台在线 → 报错列出两台；origin / sticky / want 依次生效', async () => {
  __resetForTest();
  await handleControlNext(mkReq('/api/phone-control/next?device=fold0001&name=' + encodeURIComponent('Z Fold7') + '&model=SM-F9760', FOLD_DALVIK), mkRes(), { identify });
  assert.equal(resolveDevice('admin', {}).device.id, 'd:fold0001');

  await handleControlNext(mkReq('/api/phone-control/next?device=sphone02&name=' + encodeURIComponent('Galaxy S') + '&model=SM-S9370', S_DALVIK), mkRes(), { identify });
  const amb = resolveDevice('admin', {});
  assert.ok(amb.error && /2 台/.test(amb.error) && /Z Fold7/.test(amb.error) && /Galaxy S/.test(amb.error), amb.error);

  assert.equal(resolveDevice('admin', { origin: 'd:sphone02' }).device.id, 'd:sphone02');
  assert.equal(resolveDevice('admin', { origin: 'd:sphone02', sticky: 'd:fold0001' }).device.id, 'd:fold0001', 'sticky 优先于 origin');
  assert.equal(resolveDevice('admin', { want: 'fold', sticky: 'd:sphone02' }).device.id, 'd:fold0001', 'want 最优先（按名字子串）');
  assert.equal(resolveDevice('admin', { want: 'sphone' }).device.id, 'd:sphone02', 'want 按句柄前缀');
  assert.ok(resolveDevice('admin', { want: 'pixel' }).error);
  // origin 离线（不在列表）时不采信，退回歧义报错
  assert.ok(resolveDevice('admin', { origin: 'd:ghost999' }).error);
  // 未指定设备的 requestPhoneControl 在歧义时直接拒绝，不会随便挑一台
  await assert.rejects(requestPhoneControl({ genKey: 'admin', op: 'tap', args: {}, timeoutMs: 500 }), /2 台/);
  __resetForTest();
});

test('急停只停发起急停的那台，另一台的在途命令不受牵连', async () => {
  __resetForTest();
  const resA = mkRes(), resB = mkRes();
  await handleControlNext(mkReq('/api/phone-control/next?device=fold0001', FOLD_DALVIK), resA, { identify });
  await handleControlNext(mkReq('/api/phone-control/next?device=sphone02', S_DALVIK), resB, { identify });
  const pA = requestPhoneControl({ genKey: 'admin', deviceId: 'd:fold0001', op: 'screen', timeoutMs: 3000 });
  const pB = requestPhoneControl({ genKey: 'admin', deviceId: 'd:sphone02', op: 'screen', timeoutMs: 300 });
  await tick();
  await handleControlEvent(mkReq('/api/phone-control/event?device=fold0001', FOLD_DALVIK, {}, { type: 'estop' }), mkRes(), { identify });
  await assert.rejects(pA, /急停/);
  assert.equal(isControlOnline('admin', 'd:fold0001'), false, '急停后那台立即算离线');
  await assert.rejects(pB, /超时/, 'S 的命令没被急停误杀，只是没人回传而超时');
  abortAll('admin');
  __resetForTest();
});

// —— 11-08：同一台手机被几个会话同时驱动（计算器上算出 122、31 的事故）——
// 假手机：挂长轮询，收到命令按 reply(op,args) 回传，再挂下一条。
function fakePhone(devId, ua, reply, log = []) {
  let stopped = false;
  (async () => {
    while (!stopped) {
      const res = mkRes();
      await handleControlNext(mkReq('/api/phone-control/next?wait=200&device=' + devId, ua), res, { identify });
      while (!res.ended) await new Promise((r) => setTimeout(r, 5));
      if (res.status !== 200) continue;
      const cmd = JSON.parse(res.body);
      log.push(cmd.op + (cmd.args && cmd.args.by ? ':' + cmd.args.by : ''));
      await handleControlResult(mkReq('/api/phone-control/result?device=' + devId, ua, {}, { cmdId: cmd.cmdId, ok: true, result: reply(cmd.op, cmd.args) }), mkRes(), { identify });
    }
  })();
  return async () => { stopped = true; await new Promise((r) => setTimeout(r, 250)); };
}
const obsReply = (op) => (op === 'screen' || op === 'tap' ? { package: 'com.calc', sig: 'S' + Math.random(), elements: [] } : { ok: 1 });
const send = (owner, op, args = {}, ownerLabel) => requestPhoneControl({ genKey: 'admin', deviceId: 'd:fold0001', op, args, timeoutMs: 2000, owner, ownerLabel });

test('设备租约：别的会话在用时动作被拒（报出对方），只读放行；90 秒没动静过期、轮次结束释放、急停清掉', async () => {
  __resetForTest();
  const stop = fakePhone('fold0001', FOLD_DALVIK, obsReply);
  await tick(); await tick();
  await send('sessA', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }, '「算一下 12+3」（sessA）');
  await assert.rejects(send('sessB', 'tap', { by: 'coord', x: 0.1, y: 0.1, observe: 'none' }), /正被另一个会话〈「算一下 12\+3」（sessA）〉操控（\d+ 秒前有动作）.*等它做完、换一台，或问用户/);
  await assert.rejects(send('sessB', 'open_app', { app: '设置' }), /正被另一个会话/);
  // 只读：看画面、查状态不抢租约
  assert.ok(await send('sessB', 'screen'));
  assert.ok(await send('sessB', 'status'));
  assert.equal(listDevices('admin')[0].lease.owner, 'sessA', 'phone_devices 能看到谁占着');
  // 同一会话（主线程与子 agent 共用 owner）照常
  assert.ok(await send('sessA', 'key', { key: 'back', observe: 'none' }));
  // 不带 owner 的旧调用方不受影响
  assert.ok(await send(undefined, 'key', { key: 'back', observe: 'none' }));
  // 过期放行
  __ageForTest('admin', 91_000);
  assert.ok(await send('sessB', 'tap', { by: 'coord', x: 0.1, y: 0.1, observe: 'none' }));
  await assert.rejects(send('sessA', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }), /正被另一个会话/, '租约换到 B 手里了');
  // 轮次结束释放
  assert.equal(releaseLease('sessB', 'admin'), 1);
  assert.equal(listDevices('admin')[0].lease, null);
  assert.ok(await send('sessA', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }));
  // 急停清租约
  assert.equal(listDevices('admin')[0].lease.owner, 'sessA');
  await handleControlEvent(mkReq('/api/phone-control/event?device=fold0001', FOLD_DALVIK, {}, { type: 'estop' }), mkRes(), { identify });
  assert.equal(listDevices('admin', { includeOffline: true })[0].lease, null);
  await stop();
  __resetForTest();
});

test('编号归属：编号表被别的会话的读屏刷新后，按编号点被拒；坐标点不受影响；自己再读屏就恢复', async () => {
  __resetForTest();
  const log = [];
  const stop = fakePhone('fold0001', FOLD_DALVIK, obsReply, log);
  await tick(); await tick();
  await send('sessA', 'screen');
  assert.ok(await send('sessA', 'tap', { by: 'index', index: 20, observe: 'none' }), '自己读的编号照常点');
  await send('sessB', 'screen');                       // B 读屏：手机端编号表重编号
  await assert.rejects(send('sessA', 'tap', { by: 'index', index: 20, observe: 'none' }), /编号已被其他会话的读屏刷新.*phone_screen/);
  await assert.rejects(send('sessA', 'input', { by: 'index', index: 3, text: 'x' }), /编号已被其他会话/);
  await assert.rejects(send('sessA', 'scroll', { direction: 'down', index: 2 }), /编号已被其他会话/);
  assert.ok(await send('sessA', 'scroll', { direction: 'down', observe: 'none' }), '不带编号的滚动不受影响');
  assert.ok(await send('sessA', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }), '坐标点不看编号');
  await send('sessA', 'screen');
  assert.ok(await send('sessA', 'tap', { by: 'index', index: 20, observe: 'none' }));
  assert.equal(log.filter((x) => x === 'tap:index').length, 2, '被拒的按编号点一条都没发到手机');
  await stop();
  __resetForTest();
});

test('编号归属：别的会话的读屏还排在前面时，按编号点也被拒（手机按到达顺序执行，会先重编号）', async () => {
  __resetForTest();
  await handleControlNext(mkReq('/api/phone-control/next?device=fold0001', FOLD_DALVIK), mkRes(), { identify });
  const pB = send('sessB', 'screen');                  // 已发给手机、还没回传
  pB.catch(() => {});
  await tick();
  await assert.rejects(send('sessA', 'tap', { by: 'index', index: 4, observe: 'none' }), /对方的读屏正排在你前面/);
  abortAll('admin');
  __resetForTest();
});

test('跨轮记住会话上次用的设备：接口代发（无发起设备）、两台在线时沿用；别的会话仍要指定；过期只提示不替选', async () => {
  __resetForTest();
  await handleControlNext(mkReq('/api/phone-control/next?device=fold0001&name=Fold', FOLD_DALVIK), mkRes(), { identify });
  await handleControlNext(mkReq('/api/phone-control/next?device=sphone02&name=Galaxy', S_DALVIK), mkRes(), { identify });
  // 查状态不算「用过」
  requestPhoneControl({ genKey: 'admin', deviceId: 'd:fold0001', op: 'status', owner: 'sessC', timeoutMs: 300 }).catch(() => {});
  assert.ok(resolveDevice('admin', { owner: 'sessC' }).error);
  requestPhoneControl({ genKey: 'admin', deviceId: 'd:sphone02', op: 'screen', owner: 'sessC', timeoutMs: 300 }).catch(() => {});
  const r = resolveDevice('admin', { owner: 'sessC' });
  assert.equal(r.device && r.device.id, 'd:sphone02');
  assert.equal(r.via, 'last');
  assert.equal(resolveDevice('admin', { owner: 'sessC', origin: 'd:fold0001' }).device.id, 'd:fold0001', '发起设备优先');
  assert.match(resolveDevice('admin', { owner: 'sessD' }).error, /2 台/, '别的会话不沿用');
  __ageForTest('admin', 61 * 60_000);
  const old = resolveDevice('admin', { owner: 'sessC' });
  assert.ok(old.error && /本会话上次操作的是「sphone」Galaxy/.test(old.error), old.error);
  abortAll('admin');
  __resetForTest();
});

test('同一会话跨轮不被自己锁住：轮次结束放租约后，下一轮（同 sessionId）照常动作、上轮读的编号仍算自己的', async () => {
  __resetForTest();
  const stop = fakePhone('fold0001', FOLD_DALVIK, obsReply);
  await tick(); await tick();
  await send('sessA', 'screen');
  await send('sessA', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' });
  releaseLease('sessA', 'admin');                       // 第一轮收尾
  // 第二轮（续跑 / resume 同一 sessionId）：不必重新读屏，租约重新拿到
  assert.ok(await send('sessA', 'tap', { by: 'index', index: 4, observe: 'none' }));
  assert.equal(listDevices('admin')[0].lease.owner, 'sessA');
  // 没释放（进程崩在中途）也只锁 90 秒，且锁不住自己
  assert.ok(await send('sessA', 'key', { key: 'back', observe: 'none' }));
  await stop();
  __resetForTest();
});

// —— 协议第 0、1、4、5 节：api 版本、命令带上是谁、新 op 的租约与编号归属、单向推送、话卡回复 ——
// 记下每条命令完整内容的假手机；api 走长轮询 query。reply(op,args) 抛错 = 手机回 ok:false。
function recPhone(devId, { api = 3, reply = () => ({ ok: 1 }), ua = FOLD_DALVIK } = {}) {
  const cmds = [];
  let stopped = false;
  (async () => {
    while (!stopped) {
      const res = mkRes();
      await handleControlNext(mkReq('/api/phone-control/next?wait=200&device=' + devId + (api ? '&api=' + api : ''), ua), res, { identify });
      while (!res.ended) await new Promise((r) => setTimeout(r, 5));
      if (res.status !== 200) continue;
      const cmd = JSON.parse(res.body);
      cmds.push(cmd);
      let out;
      try { out = { ok: true, result: await reply(cmd.op, cmd.args) }; } catch (e) { out = { ok: false, error: e.message }; }
      await handleControlResult(mkReq('/api/phone-control/result?device=' + devId, ua, {}, { cmdId: cmd.cmdId, ...out }), mkRes(), { identify });
    }
  })();
  return { cmds, stop: async () => { stopped = true; await new Promise((r) => setTimeout(r, 250)); } };
}
const sendTo = (devId, owner, op, args = {}, extra = {}) => requestPhoneControl({ genKey: 'admin', deviceId: 'd:' + devId, op, args, timeoutMs: 2000, owner, ...extra });

test('api：长轮询带 api=3 记到设备上并在清单里带出；没带 = 2，换回旧 apk 立刻退回', async () => {
  __resetForTest();
  await handleControlNext(mkReq('/api/phone-control/next?device=newapk01&api=3', FOLD_DALVIK), mkRes(), { identify });
  await handleControlNext(mkReq('/api/phone-control/next?device=oldapk01', S_DALVIK), mkRes(), { identify });
  const by = Object.fromEntries(listDevices('admin').map((d) => [d.id, d.api]));
  assert.deepEqual(by, { 'd:newapk01': 3, 'd:oldapk01': 2 });
  await handleControlNext(mkReq('/api/phone-control/next?device=newapk01', FOLD_DALVIK), mkRes(), { identify });
  assert.equal(listDevices('admin').find((d) => d.id === 'd:newapk01').api, 2);
  __resetForTest();
});

test('_owner / _agent / _label 并进下发的 args；死循环护栏仍按原始 args 算签名', async () => {
  __resetForTest();
  const p = recPhone('who00001');
  await tick(); await tick();
  const longLabel = '「' + '很长的会话描述'.repeat(10) + '」';
  await sendTo('who00001', 'sessWHO1', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }, { agent: 'codex', ownerLabel: longLabel });
  const a = p.cmds[0].args;
  assert.equal(a._owner, 'sessWHO1');
  assert.equal(a._agent, 'codex');
  assert.equal([...a._label].length, 40, '_label 截到 40 字');
  assert.equal(a.x, 0.5);
  // 不带 owner 的旧调用方：不带 _owner
  await sendTo('who00001', undefined, 'key', { key: 'back', observe: 'none' }, { agent: 'claude' });
  assert.equal(p.cmds[1].args._owner, undefined);
  assert.equal(p.cmds[1].args._agent, 'claude');
  // 标签每次不同（轮次描述会变）也算同一个动作：连续第 16 次被拦
  let blocked = null;
  for (let i = 0; i < 16 && !blocked; i++) {
    try { await sendTo('who00001', 'sessWHO1', 'key', { key: 'home', observe: 'none' }, { agent: 'claude', ownerLabel: 'L' + i }); }
    catch (e) { blocked = e; }
  }
  assert.match(String(blocked && blocked.message), /疑似死循环/);
  await p.stop();
  __resetForTest();
});

test('新 op 的编号与画面归属：batch 里有按编号的步骤就算按编号；batch / wait_for 带回画面算刷新编号', () => {
  assert.equal(usesIndex('batch', { steps: [{ op: 'tap', by: 'coord', x: 1, y: 1 }, { op: 'key', key: 'back' }] }), false);
  assert.equal(usesIndex('batch', { steps: [{ op: 'key', key: 'back' }, { op: 'tap', by: 'index', index: 3 }] }), true);
  assert.equal(usesIndex('batch', { steps: [{ op: 'element_action', index: 2, action: 'expand' }] }), true);
  assert.equal(usesIndex('drag', { by: 'index', from: 1, to: 2 }), true);
  assert.equal(usesIndex('drag', { by: 'coord', x1: 0, y1: 0, x2: 1, y2: 1 }), false);
  assert.equal(usesIndex('pinch', { index: 4, scale: 2 }), true);
  assert.equal(usesIndex('pinch', { scale: 2 }), false);
  assert.equal(usesIndex('element_action', { index: 0, action: 'click' }), true);
  assert.equal(usesIndex('wait_for', { text: 'x' }), false);
  for (const op of ['batch', 'wait_for', 'drag', 'pinch', 'element_action']) {
    assert.equal(renumbers(op, { observe: 'auto' }), true, op);
    assert.equal(renumbers(op, { observe: 'none' }), false, op);
  }
  assert.equal(renumbers('say', { text: 'x' }), false);
});

test('新 op 的租约：wait_for 不抢租约也不算死循环；batch 是动作要拿租约；别人的读屏刷过编号时按编号的 batch 被拒', async () => {
  __resetForTest();
  const p = recPhone('lease0v3', { reply: (op) => (op === 'screen' ? { sig: 'S' + Math.random(), elements: [] } : { ok: 1 }) });
  await tick(); await tick();
  await sendTo('lease0v3', 'sessA', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' });
  // 别的会话在用：wait_for 照样放行（只等画面），batch 被拦
  assert.ok(await sendTo('lease0v3', 'sessB', 'wait_for', { text: '完成', observe: 'none' }));
  await assert.rejects(sendTo('lease0v3', 'sessB', 'batch', { steps: [{ op: 'key', key: 'back' }], observe: 'none' }), /正被另一个会话/);
  // 同一条件反复等不算死循环
  for (let i = 0; i < 17; i++) await sendTo('lease0v3', 'sessA', 'wait_for', { text: '完成', observe: 'none' });
  // 编号归属
  await sendTo('lease0v3', 'sessB', 'screen');
  await assert.rejects(sendTo('lease0v3', 'sessA', 'batch', { steps: [{ op: 'tap', by: 'index', index: 2 }], observe: 'none' }), /编号已被其他会话的读屏刷新/);
  assert.ok(await sendTo('lease0v3', 'sessA', 'batch', { steps: [{ op: 'tap', by: 'coord', x: 0.2, y: 0.2 }], observe: 'none' }), '全是坐标的 batch 不看编号');
  await p.stop();
  __resetForTest();
});

test('这一轮动过哪台：拿租约时记下（带 agent 与标签），只读不算；releaseLease 清掉；ownerSeen 认这个账号发出去过的 owner', async () => {
  __resetForTest();
  const p = recPhone('touch001');
  await tick(); await tick();
  await sendTo('touch001', 'sessT', 'screen');
  assert.deepEqual(touchedDevices('admin', 'sessT'), [], '只读不算动过');
  await sendTo('touch001', 'sessT', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }, { agent: 'agy', ownerLabel: '「查快递」（sessT）' });
  assert.deepEqual(touchedDevices('admin', 'sessT'), [{ deviceId: 'd:touch001', agent: 'agy', label: '「查快递」（sessT）' }]);
  assert.deepEqual(touchedDevices('other', 'sessT'), [], '按账号分开');
  assert.equal(ownerSeen('admin', 'sessT'), true);
  assert.equal(ownerSeen('other', 'sessT'), false);
  releaseLease('sessT', 'admin');
  assert.deepEqual(touchedDevices('admin', 'sessT'), []);
  assert.equal(ownerSeen('admin', 'sessT'), true, '跨轮仍认得（lastUsed）');
  await p.stop();
  __resetForTest();
});

test('单向推送：排在动作后面按序下发、不占租约、不进护栏、带上是谁；旧 apk / 离线 / 手机报错都只回 false 不抛', async () => {
  __resetForTest();
  let release;
  const gate = new Promise((r) => { release = r; });
  const p = recPhone('push0001', { reply: async (op) => { if (op === 'tap') await gate; if (op === 'shell') throw new Error('未知操作：shell'); return op === 'say' ? null : { ok: 1 }; } });
  await tick(); await tick();
  const tap = sendTo('push0001', 'sessP', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' });
  const said = pushPhoneEvent({ genKey: 'admin', deviceId: 'd:push0001', op: 'say', args: { text: '好的', final: false }, owner: 'sessP', agent: 'claude', label: 'L' });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(p.cmds.map((c) => c.op), ['tap'], 'say 排在 tap 后面，tap 没回之前不发');
  release();
  await tap;
  assert.equal(await said, true);
  assert.deepEqual(p.cmds.map((c) => c.op), ['tap', 'say']);
  assert.deepEqual(p.cmds[1].args, { text: '好的', final: false, _owner: 'sessP', _agent: 'claude', _label: 'L' });
  // 不占租约：另一个会话照常动作
  releaseLease('sessP', 'admin');
  await pushPhoneEvent({ genKey: 'admin', deviceId: 'd:push0001', op: 'say', args: { text: 'x', final: true, state: 'done' }, owner: 'sessP' });
  assert.equal(listDevices('admin')[0].lease, null);
  assert.ok(await sendTo('push0001', 'sessQ', 'tap', { by: 'coord', x: 0.1, y: 0.1, observe: 'none' }));
  // 手机报错 → false，不抛
  assert.equal(await pushPhoneEvent({ genKey: 'admin', deviceId: 'd:push0001', op: 'shell', args: { event: 'release' } }), false);
  // 不进护栏：推 100 条也不会把动作挡成「操作过于频繁」
  await Promise.all(Array.from({ length: 100 }, (_, i) => pushPhoneEvent({ genKey: 'admin', deviceId: 'd:push0001', op: 'say', args: { text: 's' + i, final: false } })));
  assert.ok(await sendTo('push0001', 'sessQ', 'key', { key: 'back', observe: 'none' }));
  // 离线、没这台
  assert.equal(await pushPhoneEvent({ genKey: 'admin', deviceId: 'd:ghost0001', op: 'say', args: { text: 'x' } }), false);
  await p.stop();
  // 旧 apk：一条都不发
  const old = recPhone('oldpush1', { api: 0 });
  await tick(); await tick();
  assert.equal(await pushPhoneEvent({ genKey: 'admin', deviceId: 'd:oldpush1', op: 'say', args: { text: 'x' } }), false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(old.cmds.length, 0);
  await old.stop();
  __resetForTest();
});

test('话卡回复：owner 属于这个账号才送进会话（插话 / 起新一轮交给 chat.send）；送不进去回 ok:false 与原因', async () => {
  __resetForTest();
  const sent = [];
  let existsAnswer = false;
  _setReplyDepsForTest({
    send: async (ctx, args) => { sent.push({ key: ctx.key, args }); if (args.message === '炸') throw new Error('会话正被电脑上的 Claude 占着'); return { sessionId: args.sessionId, status: 'steered' }; },
    exists: async () => existsAnswer,
  });
  const post = async (body) => {
    const res = mkRes();
    await handleControlEvent(mkReq('/api/phone-control/event?device=reply001', FOLD_DALVIK, {}, { type: 'reply', ...body }), res, { identify });
    return JSON.parse(res.body);
  };
  try {
    // 这个账号的命令带出去过的 owner：直接送
    const p = recPhone('reply001');
    await tick(); await tick();
    await sendTo('reply001', 'sess-reply-0001', 'tap', { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }, { agent: 'codex' });
    await p.stop();
    assert.deepEqual(await post({ owner: 'sess-reply-0001', agent: 'codex', text: '  换成明天  ' }), { ok: true, sessionId: 'sess-reply-0001', status: 'steered' });
    assert.deepEqual(sent[0], { key: 'admin', args: { agent: 'codex', sessionId: 'sess-reply-0001', message: '换成明天', whenBusy: 'steer' } });
    // Claude 不带 agent 参数（chat.send 缺省就是 Claude）
    await post({ owner: 'sess-reply-0001', agent: 'claude', text: '好' });
    assert.equal(sent[1].args.agent, undefined);
    // 没见过的 owner：问那一家；没有 → 拒，不发
    const n = sent.length;
    const no = await post({ owner: 'someone-elses-01', agent: 'claude', text: '好' });
    assert.equal(no.ok, false);
    assert.match(no.error, /不存在|不属于/);
    assert.equal(sent.length, n);
    existsAnswer = true;
    assert.equal((await post({ owner: 'someone-elses-01', agent: 'claude', text: '好' })).ok, true, '那一家确认有这个会话就送');
    // 连接器、空文字、坏 owner、发送失败
    assert.match((await post({ owner: 'connector-abc', agent: 'connector', text: '好' })).error, /连接器/);
    assert.match((await post({ owner: 'sess-reply-0001', agent: 'claude', text: '   ' })).error, /空/);
    assert.match((await post({ owner: '../x', agent: 'claude', text: '好' })).error, /会话标识/);
    assert.deepEqual(await post({ owner: 'sess-reply-0001', agent: 'claude', text: '炸' }), { ok: false, error: '会话正被电脑上的 Claude 占着' });
  } finally { _setReplyDepsForTest(null); }
  __resetForTest();
});
