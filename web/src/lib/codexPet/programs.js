// 吉祥物的节目：Codex 状态的反应（你发出去、等你批准、跑完、出错、停下、你批准了）、
// 闲着的节目（散步、张望、伸懒腰、蹦跶、敲两行、想事情、转圈、跳舞、打盹、陪你打字），出场和收起。
// 以 mixin 挂到 CodexPet 上（engine.js 末尾），this 就是引擎；脚本里的 s 见 engine.js 的 _ctx。

import { F, seq, NEUTRAL, HAPPY, STARE, OUCH, closedFrame } from './frames.js';
import { easeIO, easeOut3 } from './util.js';

// 优先级：2 状态反应、1 闲着（你碰他是 3，见 plays.js）
const PRI = {
  alert: 2, nudge: 2, send: 2, done: 2, bigdone: 2, error: 2, stopped: 2, answered: 2, edited: 2,
  stroll: 1, look: 1, stretch: 1, hop: 1, tinker: 1, ponder: 1, spin: 1, dance: 1, nap: 1, typealong: 1,
};

/** 节目单里能点播的（顺序就是菜单里的顺序）。 */
export const HOBBIES = ['stroll', 'look', 'stretch', 'hop', 'tinker', 'ponder', 'spin', 'dance', 'nap'];

const SCRIPTS = {
  // ---------------------------------------------------------------- 状态反应
  // 等你批准：「!」一声、蹲一下蹦起来看你
  async alert(s, P) {
    s.fx('bang');
    s.squashTo(0.86); await s.sleep(100); P.syT = 1;
    await s.hop(14, 0, { noWindup: true });
    s.squash(0.12);
    await s.frames([{ ...STARE, d: 900 }]);
  },
  // 等太久：挥挥手提醒一下（最多三回，见 engine 的 _startMoodFx）
  async nudge(s, P) {
    s.fx('ask', { dx2: P.bodyW * 0.32 });
    await s.frames(seq('waving', 2));
  },
  // 你按发送：蹲一下，跟着那条消息往上一窜
  async send(s) {
    await s.hop(12, 0, { windup: 90 });
    s.squash(0.1);
    await s.sleep(160);
  },
  // 一轮跑完：开心地蹦两下，冒几颗星
  async done(s, P) {
    const f = seq('review', 1);
    P.after(f[0].d + f[1].d, () => P._fxBurst('spark', 3, { x: P.x, y: P.feetY() + P.headH + 8, spread: 16 }));
    await s.frames(f);
    P.anchor = true;
    await s.frames([{ ...HAPPY, d: 380 }]);
    P.anchor = false;
  },
  // 干完大活（跑了一分钟以上、或者六步以上）：真跳起来，头顶打个勾
  async bigdone(s, P) {
    await s.hop(30, 0, { windup: 140 });
    s.squash(0.16);
    s.fx('check');
    P._fxBurst('spark', 5, { x: P.x, y: P.feetY() + P.headH + 10, spread: 26 });
    await s.sleep(150);
    await s.hop(12, 0, { noWindup: true });
    s.squash(0.1);
    await s.frames(seq('review', 1));
  },
  // 出错：晕两圈、头顶绕星星，垮一下，再甩甩头站好
  async error(s, P) {
    P.dizzyStars(2300);
    await s.frames(seq('failed', 2, 1.15));
    s.pose(OUCH);
    s.squashTo(0.9);
    await s.sleep(600);
    P.syT = 1;
    for (let i = 0; i < 3; i++) { P.vr += (i % 2 ? -1 : 1) * 120; P._kick(); await s.sleep(110); }
    s.pose(NEUTRAL);
    await s.sleep(300);
  },
  // 停下了：「!」往后一跳，左右看看，耸耸肩
  async stopped(s, P) {
    s.fx('bang');
    s.pose(OUCH);
    await s.hop(10, -10, { noWindup: true, keepFrame: true });
    s.squash(0.12);
    await s.sleep(200);
    await s.glance(12, 500);
    await s.glance(4, 500);
    s.squashTo(0.94); await s.sleep(220); P.syT = 1;
    await s.sleep(200);
  },
  // 改了文件（只收到改动统计时）：掏电脑敲一阵，加了几行删了几行就冒几个绿 + 红 −
  async edited(s, P, o = {}) {
    P._faceLoop('running');
    const a = Math.max(0, o.a || 0), d = Math.max(0, o.d || 0);
    const total = Math.min(6, Math.max(2, Math.ceil((a + d) / 4)));
    const adds = a + d ? Math.round((total * a) / (a + d)) : total;
    for (let i = 0; i < total; i++) {
      s.fx('diff', { add: i < adds });
      P.sy = 0.985; P.vsy = 0; P._kick();
      await s.sleep(220 + s.rand() * 140);
    }
    await s.sleep(600);
  },
  // 你回答了 / 批准了：点个头，开心一下
  async answered(s, P) {
    s.squash(0.1);
    P.anchor = true;
    await s.frames([{ ...HAPPY, d: 520 }]);
    P.anchor = false;
    s.fx('heart');
  },

  // ---------------------------------------------------------------- 闲着的节目
  async stroll(s, P) {
    const span = P.maxX - P.minX;
    let to = P.minX + s.rand() * span;
    if (Math.abs(to - P.x) < 70) to = P.x > (P.minX + P.maxX) / 2 ? P.x - 90 - s.rand() * 60 : P.x + 90 + s.rand() * 60;
    await s.walkTo(to);
    await s.sleep(260);
    await s.glance(to > P.x ? 12 : 4, 650);
  },
  async look(s) {
    await s.glance(13, 800);
    await s.glance(3, 800);
    if (s.rand() < 0.5) s.fx('ask', { dx2: 6 });
    await s.sleep(500);
  },
  async stretch(s, P) {
    s.squashTo(0.88); await s.sleep(220);
    s.pose(closedFrame(P.pet));
    P.syT = 1.12; await s.sleep(900);
    P.syT = 1; s.squash(0.06);
    s.pose(NEUTRAL);
    await s.sleep(400);
  },
  async hop(s) {
    await s.hop(14);
    s.squash(0.1);
    await s.hop(22, 0, { windup: 80 });
    s.squash(0.14);
    s.pose(NEUTRAL);
    await s.sleep(300);
  },
  // 掏出电脑写两行，写完满意一下
  async tinker(s, P) {
    const t0 = P.clock;
    P._faceLoop('running');
    while (P.clock - t0 < 3600) { s.fx('chip', { random: true }); await s.sleep(900 + s.rand() * 500); }
    await s.frames([{ r: 7, c: 1, d: 700 }]);
  },
  // 托腮「?」——想通了「!」蹦一下
  async ponder(s, P) {
    P._faceLoop('waiting');
    s.fx('ask', { dx2: P.bodyW * 0.3 });
    await s.sleep(2400);
    s.fx('bang', { dx2: P.bodyW * 0.3 });
    await s.hop(12);
    P.anchor = true;
    await s.frames([{ ...HAPPY, d: 600 }]);
    P.anchor = false;
  },
  // 用 16 个方向的「看你」帧在空中转两圈（官方没有转身动画，这些帧连起来就是转身）
  async spin(s, P) {
    P.lookOK = true;
    const hop = s.hop(16, 0, { keepFrame: true, windup: 90 });
    for (let i = 0; i < 24; i++) { P.lookCur = (8 + i) % 16; P._render(); await s.sleep(34); }
    await hop;
    P.lookCur = 8; P._lookRelease();
    s.squash(0.12);
    await s.sleep(400);
  },
  // 左右脚轮流：借跑步那两行里抬腿的那一格，踩着拍子冒音符
  async dance(s, P) {
    for (let i = 0; i < 8; i++) {
      s.pose(F(i % 2 ? 2 : 1, 2));
      P.sy = 0.94; P.vsy = 0; P._kick();
      if (i % 2 === 0) s.fx('note', { dx2: (i % 4 ? 1 : -1) * 14 });
      await s.sleep(320);
    }
    s.pose(NEUTRAL);
    await s.hop(12);
    s.squash(0.1);
  },
  // 你一直在打字：他也掏出电脑陪你敲，你停下他就收起来
  async typealong(s, P) {
    P._faceLoop('running');
    while (P.clock - P._typeLast < 1600) await s.sleep(300);
    await s.frames([{ r: 7, c: 1, d: 500 }]);
  },
  // 打盹：打个哈欠缩下去，呼吸起伏、冒 z；有动静就醒（额度用完时一直睡）
  async nap(s, P) {
    P.napping = true;
    s.squashTo(1.08); s.pose(closedFrame(P.pet)); await s.sleep(700);
    P.syT = 0.93; await s.sleep(500);
    for (let i = 0; ; i++) {
      P.syT = i % 2 ? 0.95 : 0.91;
      if (i % 2 === 0) s.fx('z');
      await s.sleep(1600);
    }
  },
};

export const programMethods = {
  /** 演一个节目；o.pri 可以压过默认优先级（节目单点播用 2，免得被闲着的计划顶掉）。 */
  program(name, o = {}) {
    const fn = SCRIPTS[name];
    if (!fn) return false;
    const pri = o.pri != null ? o.pri : PRI[name] != null ? PRI[name] : 1;
    if (this.reduced && pri <= 1) return false;
    return this.run(name, pri, async (s) => {
      try { await fn(s, this, o); } finally { if (name === 'nap') this.napping = false; }
    });
  },

  wake() {
    if (!this.napping) return;
    this.napping = false;
    this.run('wake', 2, async (s) => {
      this.syT = 1;
      s.fx('bang');
      s.pose(NEUTRAL);
      await s.hop(10, 0, { noWindup: true });
      s.squash(0.1);
      await s.glance(12, 400);
      await s.glance(4, 400);
    });
  },

  /** 出现：从托盘后面冒出来，挥两下手。 */
  appear() {
    this.hiddenAll = false;
    if (this.reduced) { this.y = 0; this._settle(); return; }
    if (this.cur) this._cancel();
    this.run('appear', 4, async (s) => {
      this.y = -this.h;
      s.pose(NEUTRAL);
      await s.tween({ y: 6, dur: 420, ease: easeOut3 });
      await s.tween({ y: 0, dur: 160, ease: easeIO });
      s.squash(0.12);
      await s.sleep(200);
      await s.frames(seq('waving', 2));
    });
  },

  /** 收起：缩一下、钻回托盘后面。返回演完的 Promise。 */
  disappear() {
    return new Promise((res) => {
      if (this.reduced) { this.hiddenAll = true; this._stopMoodFx(); this._render(); res(); return; }
      const ok = this.run('disappear', 5, async (s) => {
        try {
          s.squashTo(0.86); await s.sleep(110); this.syT = 1;
          await s.tween({ y: 8, dur: 140, ease: (t) => 1 - Math.pow(1 - t, 2) });
          await s.tween({ y: -this.h - 4, dur: 300, ease: (t) => t * t });
        } finally {
          this.hiddenAll = true;
          this._stopMoodFx();
          res();
        }
      });
      if (!ok) res();
    });
  },
};
