import test from 'node:test';
import assert from 'node:assert/strict';
import { allLines, askWithClient, checkClean, checkSteps, cleanLabel, findLine, fmtUpRatio, historyBar, isRefusal, isState, lineMs, mergeCheck, needsAttention, mixedContent, newerCheck, parseLineInput } from './publicLinesView.js';
import { cleanLineOrigin, cleanLabel as serverLabel } from '../../../src/config/line-config.mjs';
import { CHECK_TEXT, WARN_TEXT } from '../../../src/runtime/public-lines/texts.mjs';

const A = 'https://line.example.com', H = 'http://line.example.com';
const states = (steps) => Object.fromEntries(steps.map((s) => [s.id, s.state]));

test('地址：可省略 https，只留 origin，和服务器登记的写法一致', () => {
  assert.equal(parseLineInput(' line.example.com/abc?x=1 '), A);
  assert.equal(parseLineInput('HTTP://Line.Example.com:8080/'), 'http://line.example.com:8080');
  for (const bad of ['', '   ', 'ftp://line.example.com', 'https://', 'a b']) assert.equal(parseLineInput(bad), '', bad);
  for (const s of ['https://line.example.com.', 'https://line.example.com:443/x', 'http://[2001:db8::1]:80']) assert.equal(parseLineInput(s), cleanLineOrigin(s));
});

test('备注名：和服务器存进去的一样，否则改名永远核实不上', () => {
  for (const s of ['  东京  ', 'a\nb\tc', 'x'.repeat(60), '', null]) assert.equal(cleanLabel(s), serverLabel(s));
});

test('线路清单：主地址在前；没有公网地址时只有备用', () => {
  const p = { origin: 'https://main.example.com' }, l = { origin: A };
  assert.deepEqual(allLines({ primary: p, lines: [l] }), [p, l]);
  assert.deepEqual(allLines({ primary: null, lines: [l] }), [l]);
  assert.deepEqual(allLines(null), []);
  assert.equal(findLine({ primary: p, lines: [l] }, A), l);
  assert.equal(findLine(null, A), null);
});

test('200 但不是状态（登录页、代理页）不能当成「暂无线路」', () => {
  assert.equal(isState({ lines: [], share: {}, monitor: {}, managed: {} }), true);
  for (const x of ['<html>', null, {}, { lines: [] }]) assert.equal(isState(x), false);
});

test('耗时：只报服务器实测到的', () => {
  assert.equal(lineMs({ state: 'up', probe: { ok: true, ms: 80 } }), 80);
  assert.equal(lineMs({ state: 'up', stateBy: 'traffic', probe: { ok: false, ms: 8000 } }), null);
  assert.equal(lineMs({ state: 'off', probe: { ok: true, ms: 80 } }), null);
  assert.equal(lineMs({ state: 'unknown', probe: null }), null);
});

test('明确没改成：4xx 与配置读写失败；网关 5xx 和断线不算', () => {
  assert.equal(isRefusal({ status: 409, body: { code: 'self-cut' } }), true);
  assert.equal(isRefusal({ status: 500, body: { code: 'config-write' } }), true);
  assert.equal(isRefusal({ status: 502, body: '<html>' }), false);
  assert.equal(isRefusal({ status: 500 }), false);
  assert.equal(isRefusal(new TypeError('Failed to fetch')), false);
});

test('检查逐项：停在哪一项，后面的都是「未检查」', () => {
  assert.deepEqual(states(checkSteps({ code: 'ok', text: '', warnings: [] }, A)), { reach: 'ok', secure: 'ok', identity: 'ok', host: 'ok', source: 'ok', proto: 'ok' });
  const s = checkSteps({ code: 'local-direct', text: '没有来源头', warnings: [] }, A);
  assert.deepEqual(states(s), { reach: 'ok', secure: 'ok', identity: 'ok', host: 'ok', source: 'bad', proto: 'none' });
  assert.equal(s.find((x) => x.id === 'source').text, '没有来源头');
  assert.deepEqual(states(checkSteps({ code: 'unreachable', text: 'x' }, A)), { reach: 'bad', secure: 'none', identity: 'none', host: 'none', source: 'none', proto: 'none' });
  assert.equal(states(checkSteps({ code: 'certificate', text: 'x' }, A)).secure, 'bad');
  assert.equal(states(checkSteps({ code: 'host-lost', text: 'x' }, A)).identity, 'ok');
});

test('检查逐项：http 恒为未加密；提醒落到对应的那一项', () => {
  assert.deepEqual(states(checkSteps({ code: 'upstream', text: 'x' }, H)), { reach: 'ok', secure: 'warn', identity: 'bad', host: 'none', source: 'none' });
  const s = checkSteps({ code: 'ok', text: '', warnings: [{ code: 'no-client-ip', text: 'a' }, { code: 'no-proto', text: 'b' }, { code: 'cert-expiring', text: 'c' }] }, A);
  assert.deepEqual(s.filter((x) => x.state === 'warn').map((x) => [x.id, x.text]), [['secure', 'c'], ['source', 'a'], ['proto', 'b']]);
});

test('服务器的每种结论与提醒都有落点；过期的只说一句，不列项', () => {
  for (const code of Object.keys(CHECK_TEXT)) {
    const n = checkSteps({ code, text: 'x', warnings: [] }, A).length;
    if (code === 'expired') assert.equal(n, 0); else assert.ok(n, code);
  }
  for (const code of Object.keys(WARN_TEXT)) {
    const s = checkSteps({ code: 'ok', text: '', warnings: [{ code, text: 'w' }] }, code === 'http' ? H : A);
    assert.ok(s.some((x) => x.state === 'warn' && x.text === 'w'), code);
  }
  assert.deepEqual(checkSteps(null, A), []);
});

test('代查也没成：保留服务器发现的证书问题', () => {
  const m = mergeCheck({ code: 'certificate', text: '证书过期' }, { code: 'client-unreachable', text: '访问不到' });
  const s = checkSteps(m, A);
  assert.deepEqual([s[0].state, s[1].state, s[1].text], ['bad', 'bad', '证书过期']);
  const ok = { code: 'ok', ok: true };
  assert.equal(mergeCheck({ code: 'unreachable' }, ok), ok);
  assert.equal(states(checkSteps(mergeCheck({ code: 'unreachable', text: 'a' }, { code: 'client-unreachable', text: 'b' }), A)).secure, 'none');
});

const refuse = (check) => Object.assign(new Error('HTTP 422'), { status: 422, body: { error: check.text, code: check.code, check } });
test('服务器够不着：由当前设备访问，再带票据用同样的参数问一次', async () => {
  const seen = [], stages = [];
  const r = await askWithClient({
    body: { origin: A, label: '东京' },
    post: async (b) => { seen.push(b); if (!b.checkId) throw refuse({ code: 'unreachable', text: 'x', clientCheck: { id: 'k', url: A + '/c' } }); return { ok: true, check: { ok: true, code: 'ok', by: 'client' } }; },
    visit: async (u) => { seen.push(u); }, onStage: (s) => stages.push(s),
  });
  assert.equal(r.check.by, 'client');
  assert.deepEqual(seen, [{ origin: A, label: '东京' }, A + '/c', { origin: A, label: '东京', checkId: 'k' }]);
  assert.deepEqual(stages, ['server', 'client']);
});
test('不用代查的：成败都原样交回，不多问一次', async () => {
  let n = 0;
  const visit = async () => assert.fail('不该访问');
  assert.deepEqual(await askWithClient({ body: {}, post: async () => { n++; return { ok: true }; }, visit }), { ok: true });
  const e = refuse({ code: 'host-lost', text: 'x' });
  await assert.rejects(askWithClient({ body: {}, post: async () => { n++; throw e; }, visit }), (x) => x === e);
  assert.equal(n, 2);
});
test('检查接口不通过也是 200：同样会代查，并记下服务器那次的原因', async () => {
  const r = await askWithClient({
    body: { origin: A }, visit: async () => {},
    post: async (b) => ({ ok: true, check: b.checkId ? { ok: false, code: 'client-unreachable', text: 'b' } : { ok: false, code: 'certificate', text: 'a', clientCheck: { id: 'k', url: A } } }),
  });
  assert.deepEqual(r.check.prior, { code: 'certificate', text: 'a' });
});

test('两份检查取新的；有提醒的不算干净', () => {
  const a = { at: 1, ok: true, warnings: [] }, b = { at: 2, ok: false, warnings: [] };
  assert.equal(newerCheck(a, b), b); assert.equal(newerCheck(b, a), b);
  assert.equal(newerCheck(null, a), a); assert.equal(newerCheck(a, null), a); assert.equal(newerCheck(null, null), null);
  assert.equal(checkClean(a), true); assert.equal(checkClean(b), false);
  assert.equal(checkClean({ ok: true, warnings: [{ code: 'http' }] }), false);
});

test('列表行的「需处理」：配置有问题才标，访问不到与 http 明文不标', () => {
  const bad = (code) => ({ check: { ok: false, code, warnings: [] } }), warn = (...codes) => ({ check: { ok: true, code: 'ok', warnings: codes.map((code) => ({ code })) } });
  for (const l of [bad('local-direct'), bad('host-lost'), bad('certificate'), warn('spoofable-ip'), warn('http', 'no-client-ip'), warn('cert-expiring')]) assert.equal(needsAttention(l), true, JSON.stringify(l));
  for (const l of [null, { check: null }, bad('unreachable'), bad('client-unreachable'), bad('upstream'), bad('expired'), warn(), warn('http')]) assert.equal(needsAttention(l), false, JSON.stringify(l));
  assert.equal(needsAttention(warn(), bad('local-direct').check), true, '刚在页面上做的检查优先');
});

test('https 页面访问 http 线路会被浏览器拦下', () => {
  assert.equal(mixedContent('https:', H + '/x'), true);
  assert.equal(mixedContent('http:', H), false);
  assert.equal(mixedContent('https:', A), false);
});

test('通断条：同类相连并成一段，没有记录的留空', () => {
  const step = 900_000, now = 1000 * step + 1234, last = 1000 * step;
  const b = (i, o) => ({ t: last - i * step, up: 0, down: 0, unknown: 0, ms: 0, ...o });
  const r = historyBar([b(5, { up: 15 }), b(4, { up: 15 }), b(2, { down: 15 }), b(1, { up: 10, down: 5 }), b(0, { unknown: 3 })], { now, bucketMs: step, since: last - 5 * step + 10 });
  assert.deepEqual(r.segments.map((s) => [s.kind, (s.to - s.from) / step]), [['up', 2], ['down', 1], ['mixed', 1], ['unknown', 1]]);
  const end = r.segments.at(-1);
  assert.ok(Math.abs(end.left + end.width - 100) < 1e-9);
  assert.ok(Math.abs(r.segments[0].width - 200 / 96) < 1e-9);
  assert.equal(r.up, 40 / 60);
  assert.equal(r.partial, last - 5 * step + 10);
  assert.equal(historyBar([], { now, bucketMs: step, since: now - 2 * 86_400_000 }).partial, 0);
  assert.equal(historyBar([b(0, { unknown: 9 })], { now, bucketMs: step }).up, null);
});

test('正常比例：断过就不写 100%', () => {
  assert.equal(fmtUpRatio(1), '100%');
  assert.equal(fmtUpRatio(0.99999), '99.9%');
  assert.equal(fmtUpRatio(0.5), '50%');
});
