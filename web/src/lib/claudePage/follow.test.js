// 跟底控制器（follow.js）：用一个只有竖直方向的假排版模型，验「看得见的内容不被往下推」「速度连续」
// 「底下变矮不跳」「人往上滚就放手」。node --test web/src/lib/claudePage/follow.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFollower, springStep, pickAnchor } from './follow.js';

// —— 假排版：滚动容器 > 对话列 > 最后一轮（若干段，竖排）+ 列后余量垫片 ——
function makePage({ clientH = 600, pad = 100, parts }) {
  const cls = (names) => ({ contains: (k) => names.includes(k) });
  const page = { clientH, pad, parts: parts.map((p) => ({ ...p })), connected: true };
  const slackEl = { style: { height: '' } };
  const slackH = () => parseFloat(slackEl.style.height) || 0;
  const threadH = () => page.parts.reduce((s, p) => s + p.h, 0);
  const el = {
    _top: 0,
    get clientHeight() { return page.clientH; },
    get scrollHeight() { return threadH() + slackH() + page.pad; },
    get scrollTop() { return this._top; },
    set scrollTop(v) { this._top = Math.max(0, Math.min(this.scrollHeight - page.clientH, v)); },
    getBoundingClientRect: () => ({ top: 0 }),
    clamp() { this.scrollTop = this._top; },   // 排版变了以后浏览器会做的那一下
  };
  const nodes = page.parts.map((p, i) => ({
    part: p,
    classList: cls(p.cls || []),
    isConnected: true,
    getBoundingClientRect() {
      let y = 0;
      for (const q of page.parts) { if (q === p) break; y += q.h; }
      return { top: y - el._top, height: p.h };
    },
    get previousElementSibling() { return i > 0 ? nodes[i - 1] : null; },
  }));
  const turn = { classList: cls(['turn-assistant']), get lastElementChild() { return nodes[nodes.length - 1]; } };
  const thread = { get lastElementChild() { return turn; }, getBoundingClientRect: () => ({ top: -el._top, height: threadH() }) };
  const byName = (n) => nodes.find((x) => x.part.name === n);
  return { page, el, thread, slackEl, slackH, byName, nodes };
}

function rig(opts = {}) {
  const P = makePage({ parts: opts.parts || [
    { name: 'think', h: 400 },
    { name: 'answer', h: 900 },
    { name: 'foot', h: 40, cls: ['turn-foot'] },
  ] });
  let t = 10000, queue = [], released = 0, following = true;
  const f = createFollower({
    el: () => P.el, thread: () => P.thread, slack: () => P.slackEl,
    can: () => following, release: () => { released++; following = false; },
    raf: (cb) => { queue.push(cb); return queue.length; }, caf: () => { queue = []; },
    now: () => t, actAt: () => 0,
  });
  P.el.scrollTop = 1e9;
  f.sync();
  const frame = (ms = 1000 / 60) => {
    t += ms;
    const q = queue; queue = [];
    for (const cb of q) cb(t);
  };
  return { P, f, frame, get t() { return t; }, get released() { return released; }, setFollowing: (v) => { following = v; } };
}

const screenY = (P, name) => P.byName(name).getBoundingClientRect().top;

test('锚点：最后一轮里最后一个内容段，跳过状态行', () => {
  const { P } = rig();
  assert.equal(pickAnchor(P.thread).part.name, 'answer');
});

test('展开的思考块在上面变高：看得见的正文纹丝不动', () => {
  // 对照：不补偿时（旧版）正文每批都被往下推——测试抓得住这个毛病
  { const { P } = rig(); const y = screenY(P, 'answer'); P.byName('think').part.h += 37; P.el.clamp(); assert.ok(screenY(P, 'answer') - y > 30); }
  const { P, f } = rig();
  const y0 = screenY(P, 'answer');
  for (let i = 0; i < 30; i++) {
    P.byName('think').part.h += 37;   // 一批思考
    P.el.clamp();
    f.settle();                       // ResizeObserver：绘制之前
    assert.ok(Math.abs(screenY(P, 'answer') - y0) < 0.01, `第 ${i} 批后正文移动了 ${screenY(P, 'answer') - y0}`);
  }
});

test('贴底时状态行变矮：不往下跳，余量先停住再平滑收回；又长回来就抵掉', () => {
  const { P, f, frame } = rig();
  const y0 = screenY(P, 'answer');
  P.byName('foot').part.h = 20;       // 两行缩回一行
  P.el.clamp();                       // 浏览器把 scrollTop 夹小
  f.settle();
  assert.ok(Math.abs(screenY(P, 'answer') - y0) < 0.01);
  assert.equal(f.slack, 20);
  P.byName('foot').part.h = 40;       // 很快又换回两行
  P.el.clamp(); f.settle();
  assert.equal(f.slack, 0);
  assert.ok(Math.abs(screenY(P, 'answer') - y0) < 0.01);
  // 再缩一次、不再长回来：余量收回时内容每帧只挪一点
  P.byName('foot').part.h = 20; P.el.clamp(); f.settle(); f.kick();
  let prev = screenY(P, 'answer'), maxStep = 0;
  for (let i = 0; i < 120; i++) { frame(); P.el.clamp(); const y = screenY(P, 'answer'); maxStep = Math.max(maxStep, Math.abs(y - prev)); prev = y; }
  assert.ok(maxStep < 1.6, `余量收回时单帧位移 ${maxStep}`);
  assert.equal(f.slack, 0);
  assert.ok(Math.abs(screenY(P, 'answer') - (y0 + 20)) < 0.6);
});

// 稳定出字：每 100ms 到一批（写头长 36px），60fps。返回稳态段每帧的滚动量。
function stream(useOld) {
  const { P, f, frame } = rig();
  const deltas = [];
  let lastTop = P.el.scrollTop, gotDown = 0;
  // 旧版：一阶缓动 τ=90ms
  let oldT = 0;
  const oldStep = (dt) => { const gap = P.el.scrollHeight - P.el.clientHeight - P.el.scrollTop; P.el.scrollTop += gap * (1 - Math.exp(-dt / 90)); };
  for (let i = 0; i < 180; i++) {
    if (i % 6 === 0) { P.byName('answer').part.h += 36; P.el.clamp(); if (!useOld) { f.settle(); f.kick(); } }
    const before = screenY(P, 'answer');
    if (useOld) { oldT += 1000 / 60; oldStep(1000 / 60); } else frame();
    const after = screenY(P, 'answer');
    if (after - before > 0.01) gotDown++;
    const d = P.el.scrollTop - lastTop; lastTop = P.el.scrollTop;
    if (i >= 60) deltas.push(d);
  }
  return { deltas, gotDown };
}

test('稳定出字：视口只往上走、不回退，速度比一阶缓动匀得多', () => {
  const nu = stream(false), old = stream(true);
  assert.equal(nu.gotDown, 0, '跟底途中正文被往下推过');
  assert.ok(nu.deltas.every((d) => d >= -0.01), '视口回退过');
  // 每 100ms 一个周期里的速度起伏：最快一帧 / 最慢一帧
  const ripple = (ds) => Math.max(...ds) / Math.max(1e-6, Math.min(...ds));
  const rn = ripple(nu.deltas), ro = ripple(old.deltas);
  if (process.env.FOLLOW_DEBUG) console.log({ rn, ro });
  assert.ok(rn < 1.5, `新版速度起伏 ${rn.toFixed(2)}`);
  assert.ok(ro > 2.2, `旧版对照起伏 ${ro.toFixed(2)}（对照组没测出问题，测试本身不可信）`);
});

test('同一帧里上面思考变高、写头也在长：上面的补掉，写头的交给弹簧', () => {
  const { P, f, frame } = rig();
  const y0 = screenY(P, 'answer');
  P.byName('think').part.h += 50;
  P.byName('answer').part.h += 30;
  P.el.clamp(); f.settle();
  assert.ok(Math.abs(screenY(P, 'answer') - y0) < 0.01);
  f.kick();
  for (let i = 0; i < 90; i++) frame();
  const gap = P.el.scrollHeight - P.el.clientHeight - P.el.scrollTop;
  assert.ok(gap < 0.6, `没追到底，还差 ${gap}`);
});

test('人往上滚：下一帧放手，不再往回拽', () => {
  const r = rig();
  const { P, f, frame } = r;
  P.byName('answer').part.h += 200; P.el.clamp(); f.settle(); f.kick();
  frame(); frame();
  P.el.scrollTop = P.el.scrollTop - 120;   // 手指 / 滚轮
  const top = P.el.scrollTop;
  frame();
  assert.equal(r.released, 1);
  frame(); frame();
  assert.equal(P.el.scrollTop, top);
});

test('不跟底时不补偿（交给浏览器原生锚定）', () => {
  const r = rig();
  r.setFollowing(false);
  const top = r.P.el.scrollTop;
  r.P.byName('think').part.h += 80;
  r.f.settle();
  assert.equal(r.P.el.scrollTop, top);
});

test('弹簧解析解：任何帧间隔都收敛、不越过目标', () => {
  for (const dt of [1 / 240, 1 / 60, 1 / 30, 0.064]) {
    let x = 0, v = 0;
    for (let i = 0; i < 200; i++) { [x, v] = springStep(x, v, 100, dt); assert.ok(x <= 100 + 1e-9); }
    assert.ok(Math.abs(x - 100) < 0.5);
  }
});
