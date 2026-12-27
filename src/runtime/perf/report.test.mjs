import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, parse } from './report.mjs';

const T0 = Date.parse('2026-12-26T10:00:00Z');
const BOOT = { k: 'b', b: 'boot1', t: T0, app: 1041, ver: '12.28', model: 'SM-F9760', sdk: 37, cores: 8, webview: '159' };

/** 造记录：每段 10 秒，scene 连续时 age 接着涨 */
function build(list, boot = BOOT) {
  const out = [JSON.stringify(boot)];
  let t = T0, n = 0, prev = '', age = 0;
  for (const x of list) {
    t += 10_000; n++;
    age = x.sc === prev ? age + 10_000 : 10_000; prev = x.sc;
    const { web, bat, ...rest } = x;
    out.push(JSON.stringify({ k: 's', n, t, ms: 10_000, up: 10_000, fg: 1, on: 1, age, px: '1080x2520', br: 100, bat: { ua: -300_000, n: 5, pct: 80, plug: 0, dc: 350, mv: 4000, ...bat }, cpu: { ms: 1000, top: { main: 500 } }, idle: { ms: 2000, n: 20 }, ...rest }));
    if (web) out.push(JSON.stringify({ k: 'w', n, d: web }));
  }
  return out.join('\n') + '\n';
}
const anim = (...names) => ({ raf: { n: 0, picked: 0, by: [] }, anim: { on: names.map((k) => [k, 1, k.startsWith('shine') ? 'backgroundPosition' : '']) } });
const many = (n, x) => Array.from({ length: n }, () => x);

test('找得出让静止画面一直出帧的那个动画，不冤枉旁边的', () => {
  const calm = { sc: 'claude+run', web: anim('spin@i.dot') };
  const hot = { sc: 'claude+run', web: anim('spin@i.dot', 'shine@span.tool'), idle: { ms: 2000, n: 240 }, bat: { ua: -500_000 }, cpu: { ms: 6000, top: { main: 3000, RenderThread: 2500 } } };
  const r = analyze([build([...many(12, calm), ...many(12, hot), ...many(12, calm)])]);
  const top = r.suspects.compared[0];
  assert.equal(top.name, '动画 shine@span.tool');
  assert.equal(top.extraMa, 200);
  assert.equal(top.extraFps, 110);
  assert.equal(top.extraCpuPct, 50);
  assert.equal(top.mainThreadProps, 'backgroundPosition');
  assert.deepEqual(r.suspects.compared.map((x) => x.name), ['动画 shine@span.tool']);
  assert.deepEqual(r.suspects.alwaysOn.map((x) => x.name), ['动画 spin@i.dot'], '一直都在的单列，不下结论');
});

test('不同画面之间不互相比：主页本来就比对话页耗电，不能算在只在主页出现的动画头上', () => {
  const r = analyze([build([...many(20, { sc: 'home', bat: { ua: -600_000 }, web: anim('drift@canvas') }), ...many(20, { sc: 'claude', web: anim() })])]);
  assert.deepEqual(r.suspects.compared, []);
  assert.equal(r.scenes[0].scene, 'home');
  assert.equal(r.scenes[0].mA, 600);
});

test('耗电只算没充电、停稳了的段', () => {
  const r = analyze([build([
    { sc: 'home', bat: { ua: -2_000_000 } }, { sc: 'home', bat: { ua: -2_000_000 } },   // 刚切过来：电量计还是上一个画面的数
    ...many(10, { sc: 'home', bat: { ua: -400_000 } }),
    ...many(5, { sc: 'home', bat: { ua: 1_500_000, plug: 1 } }),
  ])]);
  const s = r.scenes[0];
  assert.equal(s.mA, 400);
  assert.equal(s.powerSampleMinutes, 1.7);
  assert.equal(s.minutes, 2.8);
  assert.equal(s.mAhWhileUnplugged, 13.3, '拔着电的 2 分钟 × 400mA');
  assert.ok(r.notes.some((x) => x.includes('仅供参考')));
});

test('有的手机电流按毫安给', () => {
  assert.equal(analyze([build(many(10, { sc: 'home', bat: { ua: -420 } }))]).overall.mA, 420);
});

test('折叠屏内外屏分开列，也分开比', () => {
  const r = analyze([build([...many(8, { sc: 'home' }), ...many(8, { sc: 'home', px: '2256x2504', bat: { ua: -700_000 } })])]);
  assert.deepEqual(r.scenes.map((s) => [s.scene, s.mA]), [['home @2256x2504', 700], ['home @1080x2520', 300]]);
});

test('卡顿：按脚本累计，给出代码片段；最重的几次带着时刻与画面', () => {
  const long = { n: 2, ms: 300, js: 200, layout: 80, rest: 20, by: [['DIV.ontouchmove|app-main-Q.js:1234|hx', 2, 200, 150]], worst: { ms: 180, js: 150, layout: 20, by: 'x' } };
  const r = analyze([build(many(3, { sc: 'files', web: { ...anim(), long, slow: [['click@button.row', 1, 240, 240]] } }))], { codeAt: (app, w) => (app === 1041 && w === 'app-main-Q.js:1234' ? 'function hx(){}' : '') });
  assert.deepEqual(r.stutters.scripts[0], { invoker: 'DIV.ontouchmove', where: 'app-main-Q.js:1234', fn: 'hx', times: 6, totalMs: 600, worstMs: 150, scenes: ['files'], code: 'function hx(){}' });
  assert.deepEqual(r.stutters.whereTimeGoes, { scriptPct: 66.7, styleLayoutPct: 26.7, restPct: 6.7 });
  assert.equal(r.stutters.slowActions[0].times, 3);
  assert.equal(r.stutters.worst[0].scene, 'files');
});

test('网页渲染进程的 CPU：两次更新之间减去本进程的；充电、换进程都断开', () => {
  const l = many(13, null).map((_, i) => ({ sc: 'claude', uid: 100_000 + (i >= 12 ? 60_000 : 0), own: 5000 + i * 1000 }));
  const s = analyze([build(l)]).scenes[0];
  // 整个应用涨了 60 秒，本进程占 12 秒，剩下 48 秒 ÷ 120 秒
  assert.equal(s.rendererCpuPct, 40);
  const plugged = l.map((x) => ({ ...x, bat: { plug: 1 } }));
  assert.equal(analyze([build(plugged)]).scenes[0].rendererCpuPct, null);
});

test('后台：醒着的占比、每小时花多少 CPU、哪些服务在', () => {
  const r = analyze([build([{ sc: 'home' }, ...many(6, { sc: 'home', fg: 0, on: 0, up: 1000, cpu: { ms: 100, top: { Thread: 80 } }, svc: ['AgentService'] })])]);
  assert.equal(r.background.awakePct, 10);
  assert.equal(r.background.appCpuSecondsPerHour, 36);
  assert.equal(r.background.services[0], 'AgentService（100% 的时间在运行）');
  assert.equal(r.scenes[0].minutes, 0.2, '后台不算进画面');
});

test('写坏的行、半行跳过并数出来；网页那半边对不上段的不算', () => {
  const text = build([{ sc: 'home' }]) + '{"k":"s","n":2,"t"\nnull\n{"k":"w","n":99,"d":{}}\n[1]\n';
  const p = parse([text]);
  assert.equal(p.rows.length, 1);
  assert.equal(p.bad, 3);
  assert.equal(p.rows[0].web, undefined);
});

test('App 重启后段号从头数，网页那半边不会挂到上一次的段上', () => {
  const a = build([{ sc: 'home' }]), b = build([{ sc: 'claude', web: anim('x@i') }], { ...BOOT, b: 'boot2' });
  const p = parse([a, b]);
  assert.equal(p.rows[0].web, undefined);
  assert.equal(p.rows[1].web.anim.on[0][0], 'x@i');
  // 跨天时同一次运行会再写一行说明，段号接着数
  const day2 = JSON.stringify(BOOT) + '\n' + JSON.stringify({ k: 'w', n: 1, d: anim('y@i') }) + '\n';
  assert.equal(parse([a, day2]).rows[0].web.anim.on[0][0], 'y@i');
});

test('没有记录、筛完没有记录', () => {
  assert.equal(analyze([]).empty, true);
  assert.equal(analyze([build([{ sc: 'home' }])], { scene: 'claude' }).empty, true);
  assert.equal(analyze([build([{ sc: 'home' }])], { from: T0 + 9e9 }).empty, true);
});

const hotCalm = (extraHot = {}, extraCalm = {}) => [...many(12, { sc: 'claude', web: anim(), ...extraCalm }), ...many(12, { sc: 'claude', web: anim('x@i'), bat: { ua: -500_000 }, ...extraHot })];

test('亮度不同的不拿来比：调亮了屏幕多出的电流不算在动画头上', () => {
  assert.equal(analyze([build(hotCalm())]).suspects.compared[0].extraMa, 200);
  assert.deepEqual(analyze([build(hotCalm({ br: 250 }, { br: 20 }))]).suspects.compared, []);
});

test('没采到动画的段不算「没有它」', () => {
  const noSnap = { raf: { n: 0, picked: 0, by: [] } }, cut = { ...anim('y@i'), anim: { ...anim('y@i').anim, cut: 3 } };
  for (const web of [noSnap, cut]) assert.equal(analyze([build(hotCalm({}, { web }))]).suspects.compared.some((x) => x.name === '动画 x@i'), false);
});

test('只见过几次的是样本不足，不能说它一直都在', () => {
  const s = analyze([build([...many(4, { sc: 'claude', web: anim('x@i') }), ...many(36, { sc: 'claude', web: { raf: { n: 0, picked: 0, by: [] } } })])]).suspects;
  assert.deepEqual([s.compared, s.alwaysOn, s.tooFewSamples], [[], [], 1]);
});

test('跨版本不比：同一段代码在两版里名字不同', () => {
  const raf = (who) => ({ raf: { n: 1200, picked: 30, by: [[who, 30, 1, 1]] }, anim: { on: [] } });
  const a = build(many(12, { sc: 'home', web: raf('a-1.js:1:1') })), b = build(many(12, { sc: 'home', web: raf('a-2.js:1:9'), bat: { ua: -600_000 } }), { ...BOOT, b: 'boot2', app: 1042 });
  assert.deepEqual(analyze([a, b]).suspects.compared, []);
});

test('后台几毫安的段不会让前台的单位认错', () => {
  const r = analyze([build([...many(6, { sc: 'home' }), ...many(40, { sc: 'home', fg: 0, on: 0, bat: { ua: -8000 } })])]);
  assert.equal(r.overall.mA, 300);
});
