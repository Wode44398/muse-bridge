// 桌宠的动作表。每个动作是一段脚本（生成器）：每 yield 一次 = 演一拍（1/12 秒）。
// p 是脚本能用的工具（见 engine.js 的 _makeP）：p.seq 顺着演一段、p.loop 循环一段、p.stand 站着（会眨眼、眼睛会跟人）……
// 收到「该停了」（p.stop）时，循环在约定的帧上收住，再演收势，不硬切。
// 帧号对的是素材包里各片段的帧；label 是节目单上的名字（函数：打开节目单那一刻才取当前语言）。
import { t } from '../i18n.js';
import { rnd, irnd, clamp, range } from './util.js';

export const ACTS = {};
export const GROUPS = [
  ['hello', () => t('打招呼')], ['mood', () => t('心情')], ['work', () => t('干活')], ['play', () => t('玩耍')],
  ['rest', () => t('休息')], ['out', () => t('户外')], ['go', () => t('出行')],
];
function def(id, label, group, thumb, run, extra) { ACTS[id] = Object.assign({ id, label, group, thumb, run }, extra || {}); }

// 一次演完：从第一个不是站姿的帧演到最后一个不是站姿的帧
const once = (clip, o = {}) => function* (p) {
  const c = p.S.clip(clip);
  yield* p.seq(clip, o.from ?? c.lead, o.to ?? c.n - c.tail - 1, { exit: true, sfx: o.sfx });
};
// 起势 → 循环 → 收势。forever = 一直循环到被叫停（给 Claude 的状态用），否则循环 dur 毫秒
const cyc = (clip, s) => function* (p, o = {}) {
  if (s.intro) {
    const quit = s.quit || (s.outro ? [s.outro[1] - Math.sign(s.outro[1] - s.outro[0]) * Math.min(2, Math.abs(s.outro[1] - s.outro[0])), s.outro[1]] : null);
    const st = yield* p.seq(clip, s.intro[0], s.intro[1], { sfx: s.sfx, bail: true });
    if (st === 'bail') { if (quit) yield* p.seq(clip, quit[0], quit[1]); return; }       // 起势没演完就被叫停：直接把东西收起来
  }
  yield* p.loop(clip, s.loop[0], s.loop[1], { ms: o.forever ? null : rnd(...(s.dur || [3500, 6000])), exits: s.exits, sfx: s.loopSfx });
  if (s.outro) yield* p.seq(clip, s.outro[0], s.outro[1], { sfx: s.outSfx });
};
// 要换行头的片段（街机、草裙、泳圈）：第 0 帧就带着道具，没法从站姿接过去——先钻进台面，换好了再冒出来
const costume = (clip, s = {}) => function* (p, o = {}) {
  const c = p.S.clip(clip);
  yield* p.dive();
  yield* p.rise({ clip, f: 0 });
  if (s.loop) yield* p.loop(clip, 0, c.n - 1, { ms: o.forever ? null : rnd(...(s.dur || [4000, 7000])), exits: s.exits || 'any' });
  else yield* p.seq(clip, 0, c.n - 1, { exit: true });
  yield* p.dive({ clip, f: p.pet.pose.f });
  yield* p.rise();
};

/* ---- 打招呼 ---- */
def('wave', () => t('挥手'), 'hello', ['Waving', 7], function* (p, o = {}) {
  yield* p.seq('Waving', 4, 6, { sfx: { 5: 'wave' } });
  yield* p.loop('Waving', 7, 8, { n: o.n || 4, exits: [8] });
  yield* p.seq('Waving', 6, 4);
});
def('look', () => t('张望'), 'hello', ['Looking', 9], once('Looking', { from: 6, to: 38 }));
def('lookAround', () => t('左顾右盼'), 'hello', ['LookingAround', 9], cyc('LookingAround', { loop: [6, 15], exits: [15], outro: [26, 26], dur: [1600, 2500] }));
def('point', () => t('指给你看'), 'hello', ['Pointing', 20], cyc('Pointing', { intro: [6, 18], loop: [19, 32], exits: [32], outro: [17, 15], quit: [15, 15], dur: [2300, 3500] }));
def('heart', () => t('比心'), 'hello', ['Heart', 7], once('Heart', { sfx: { 6: 'pickup' } }));
def('rose', () => t('送玫瑰'), 'hello', ['Rose', 15], once('Rose'), { side: 22 });
/* ---- 心情 ---- */
def('excited', () => t('兴奋'), 'mood', ['Excited', 5], cyc('Excited', { intro: [3, 4], loop: [5, 6], exits: [6], outro: [21, 22], dur: [1200, 1800] }));
def('hop', () => t('跳一下'), 'mood', ['Jumping', 7], once('Jumping', { sfx: { 5: 'jump', 13: 'land' } }));
def('happyHop', () => t('开心跳'), 'mood', ['JumpingHappy', 8], once('JumpingHappy', { sfx: { 5: 'jump', 13: 'land' } }));
def('confetti', () => t('撒彩带'), 'mood', ['Confetti', 7], once('Confetti', { sfx: { 6: 'confetti' } }));
def('confettiHappy', () => t('开心撒彩带'), 'mood', ['ConfettiHappy', 12], once('ConfettiHappy', { sfx: { 6: 'confetti' } }));
def('sunglasses', () => t('墨镜'), 'mood', ['Sunglasses', 20], once('Sunglasses'));
def('spark', () => t('火花'), 'mood', ['Spark', 9], function* (p, o = {}) {
  if (o.short) { yield* p.seq('Spark', 4, 13); yield* p.seq('Spark', 47, 68, { exit: true }); }      // 短版：只擦一次头顶的火花
  else yield* p.seq('Spark', 4, 68, { exit: 60 });
}, { side: 23 });
def('disappointed', () => t('失望'), 'mood', ['Disappointed', 22], once('Disappointed'));
def('dizzy', () => t('头晕'), 'mood', ['Dizzy', 10], cyc('Dizzy', { loop: [6, 29], exits: [29, 17], outro: [30, 36], dur: [1800, 2200] }));
def('facepalm', () => t('扶额'), 'mood', ['Facepalm', 12], once('Facepalm'));
/* ---- 干活 ---- */
def('think', () => t('思考'), 'work', ['Thinking', 10], function* (p, o = {}) {
  // 两种想法轮着来：侧过身、睁着眼想（5–19）；转回正面、闭上眼想（22–36）
  yield* p.seq('Thinking', 4, 4);
  const t0 = p.now; let rounds = 0;
  for (;;) {
    yield* p.loop('Thinking', 5, 19, { n: irnd(2, 3), exits: 'any' });
    if (p.stop || (!o.forever && p.now - t0 > 4200)) { yield* p.seq('Thinking', 4, 4); return; }
    yield* p.seq('Thinking', 20, 21);
    yield* p.loop('Thinking', 22, 36, { n: irnd(2, 3), exits: 'any' });
    if (p.stop || (!o.forever && p.now - t0 > 4200)) return;                    // 第 36 帧后面本来就接站姿
    yield* p.seq('Thinking', 21, 20);
    if (o.forever && ++rounds % 3 === 0) {                                      // 想了挺久：把泡泡收了，看一眼表，接着想
      yield* p.seq('Thinking', 4, 4);
      yield* ACTS.watch.run(p);
      if (p.stop) return;
      yield* p.seq('Thinking', 4, 4);
    }
  }
});
def('lightbulb', () => t('灵光一闪'), 'work', ['Lightbulb', 10], once('Lightbulb'));
def('laptop', () => t('笔记本电脑'), 'work', ['Laptop', 18], cyc('Laptop', { intro: [4, 16], loop: [17, 19], exits: [19], outro: [33, 40], quit: [38, 40], dur: [4000, 6500], sfx: { 9: 'open' }, outSfx: { 34: 'close' } }), { side: 22 });
def('desktop', () => t('台式机'), 'work', ['Desktop', 30], cyc('Desktop', { intro: [3, 25], loop: [26, 75], exits: range(26, 75).filter((f) => f % 2 === 1), outro: [76, 84], quit: [82, 84], dur: [4200, 8300] }), { side: 24 });
def('notebook', () => t('记笔记'), 'work', ['Notebook', 21], function* (p, o = {}) {
  // 同一个本子，两种用法：写（17–48，写一阵、停下来看一眼）和读（33–46，只看不写）。读和写之间不用把本子收起来
  const st = yield* p.seq('Notebook', 3, 16, { bail: true });
  if (st === 'bail') { yield* p.seq('Notebook', 76, 78); return; }
  const t0 = p.now, dur = rnd(5300, 8000);
  for (;;) {
    if (o.forever && p.pet.doing === 'read') yield* p.loop('Notebook', 33, 46, { n: 1, exits: 'any' });
    else yield* p.loop('Notebook', 17, 48, { n: 1, exits: [32, 38, 42, 46, 48] });
    if (p.stop || (!o.forever && p.now - t0 > dur)) break;
  }
  yield* p.seq('Notebook', 72, 78);
}, { side: 16 });
def('phone', () => t('看手机'), 'work', ['Phone', 45], cyc('Phone', { intro: [11, 20], loop: [21, 56], exits: [28, 33, 42, 56], outro: [85, 87], dur: [3000, 6000] }), { side: 13 });
def('watch', () => t('看表'), 'work', ['Watch', 30], once('Watch'));
def('coffee', () => t('咖啡'), 'work', ['Coffee', 9], cyc('Coffee', { intro: [4, 6], loop: [7, 18], exits: 'any', outro: [25, 29], dur: [3000, 5000] }), { side: 17 });
def('cloud', () => t('驾云搬文件'), 'work', ['CloudCarry', 30], once('CloudCarry'));
/* ---- 玩耍 ---- */
def('dance', () => t('跳舞'), 'play', ['Dancing', 12], cyc('Dancing', { intro: [7, 7], loop: [8, 39], exits: [21, 39], dur: [2600, 5400] }));
def('breakdance', () => t('霹雳舞'), 'play', ['BreakDancing', 34], function* (p) { yield* p.seq('BreakDancing', 0, 148, { exit: 139 }); });
def('hulaSkirt', () => t('草裙舞'), 'play', ['Hula', 20], costume('Hula'));
def('hulahoop', () => t('呼啦圈'), 'play', ['HulaHoop', 25], cyc('HulaHoop', { intro: [3, 22], loop: [23, 30], exits: [29], outro: [54, 71], quit: [68, 71], dur: [2600, 4200], loopSfx: { 23: 'hula' } }));
def('juggle', () => t('抛接杂耍'), 'play', ['Juggling', 14], cyc('Juggling', { intro: [3, 7], loop: [8, 41], exits: [41, 24], outro: [42, 50], quit: [47, 50], dur: [2800, 5600] }));
def('turn', () => t('转身'), 'play', ['Turning', 6], once('Turning'));
def('arcade', () => t('街机'), 'play', ['Arcade', 10], costume('Arcade', { loop: true, dur: [4000, 8000] }), { side: 19 });
def('headphones', () => t('戴耳机'), 'play', ['Headphones', 30], cyc('Headphones', { intro: [6, 20], loop: [21, 56], exits: [26, 56], outro: [61, 69], quit: [66, 69], dur: [3000, 6000] }));
/* ---- 休息 ---- */
def('sway', () => t('摇摆'), 'rest', ['Swaying', 10], function* (p) { yield* p.loop('Swaying', 6, 23, { n: irnd(1, 2), exits: [16, 23] }); if (p.pet.pose.f === 23) yield* p.seq('Swaying', 24, 25); });
def('bubble', () => t('吹泡泡'), 'rest', ['Bubble', 20], once('Bubble'), { side: 25 });
def('meditate', () => t('冥想'), 'rest', ['Meditating', 27], cyc('Meditating', { intro: [6, 13], loop: [14, 34], exits: [23, 34], outro: [45, 53], quit: [51, 53], dur: [3500, 7000] }));
def('nap', () => t('打盹'), 'rest', ['Snooze', 20], function* (p, o = {}) {
  // 先打个哈欠伸伸腰，再趴下。醒的时候倒着爬起来，再伸一个懒腰（官方桌面端也是先伸懒腰）
  yield* p.seq('Stretching', 36, 50, { exit: true });
  if (p.stop) return;
  yield* p.seq('Snooze', 4, 9);
  p.pet.napping = true; p.pet.wakeFlag = false;
  const t0 = p.now, dur = o.forever || o.long ? Infinity : rnd(5000, 8000);
  yield* p.loop('Snooze', 10, 43, { exits: 'any', until: () => p.pet.wakeFlag || p.now - t0 > dur });
  p.pet.napping = false;
  yield* p.seq('Snooze', 9, 4);
  if (!p.stop) yield* p.seq('Stretching', 1, 18, { exit: true });
});
def('stretch', () => t('伸懒腰'), 'rest', ['Stretching', 38], once('Stretching'));
/* ---- 户外 ---- */
def('fish', () => t('钓鱼'), 'out', ['Fishing', 50], cyc('Fishing', { intro: [5, 54], loop: [55, 66], exits: [66], outro: [68, 102], quit: [100, 102], dur: [2000, 3000] }), { side: 24 });
def('berry', () => t('摘莓果'), 'out', ['BerryPicking', 60], once('BerryPicking'));
def('bloom', () => t('花开'), 'out', ['Blooming', 50], once('Blooming'));
def('water', () => t('浇花'), 'out', ['Watering', 90], once('Watering'), { side: 23 });
def('rainbow', () => t('彩虹'), 'out', ['Rainbow', 30], once('Rainbow'));
def('kite', () => t('放风筝'), 'out', ['Kite', 30], once('Kite'), { side: 25 });
def('pool', () => t('泳池浮圈'), 'out', ['Pool', 0], costume('Pool', { loop: true, exits: [43], dur: [5000, 9000] }));
/* ---- 出行 ---- */
def('stroll', () => t('走两步'), 'go', ['Walking', 6], function* (p) { const x = p.pet._strollTarget(); if (x != null) yield* p.walk(x); else yield* ACTS.sway.run(p); });
def('crab', () => t('横着走'), 'go', ['CrabWalking', 6], function* (p) {
  const pet = p.pet, x = pet._strollTarget(), dir = x != null && x < pet.pos.x ? -1 : 1, n = x == null ? 16 : clamp(Math.round(Math.abs(x - pet.pos.x) / pet.u), 1, 40);
  let f = 4;
  for (let i = 0; i < n && !p.stop; i++) { if (x != null) pet._moveBy(dir * pet.u); pet._show('CrabWalking', f); f = f === 11 ? 4 : f + 1; yield; }   // 走到点上就停：不走出脚下那一段
});
def('run', () => t('奔跑'), 'go', ['Running', 8], function* (p) {
  const pet = p.pet, sp = pet._span();
  if (!sp || sp[1] - sp[0] < 60) { yield* p.loop('Running', 4, 19, { n: 2, exits: 'any' }); return; }
  for (const tx of pet.pos.x - sp[0] > sp[1] - pet.pos.x ? [sp[0], sp[1], pet.pos.x] : [sp[1], sp[0], pet.pos.x]) {      // 跑到一头、掉头跑到另一头、再回来
    const dir = tx > pet.pos.x ? 1 : -1; let f = 4;
    while ((tx - pet.pos.x) * dir > pet.u * 1.5 && !p.stop) { pet._moveBy(dir * pet.u * 2); pet._show('Running', f, { flip: dir < 0 }); f = f === 19 ? 4 : f + 1; yield; }
    if (p.stop) break;
    pet._show('Disappointed', 6); yield;                                                                               // 刹住，眨一下眼
  }
});
// go = 从哪一帧开始往前动，cruise = 匀速时循环的帧，out = 从哪一帧开始减速；speed = 每拍几格（来自 claude.dev 自己的数值，走路是 1）
export const RIDES = {
  skate: [() => t('滑板'), 'RideSkate', { go: 11, cruise: [...range(23, 36), ...range(48, 55), ...range(31, 36), ...range(48, 55)], out: 56, speed: 3 }],
  scooter: [() => t('滑板车'), 'RideScooter', { go: 12, cruise: range(26, 40), out: 63, speed: 2 }],
  bike: [() => t('自行车'), 'RideBike', { go: 12, cruise: range(20, 42), out: 43, speed: 2.5 }],
  car: [() => t('赛车'), 'RideCar', { go: 13, cruise: range(29, 34), out: 35, speed: 6 }],
};
for (const [id, [label, clip, spec]] of Object.entries(RIDES)) def(id, label, 'go', [clip, spec.cruise[2]], function* (p) { yield* p.ride(clip, spec); });
def('astronaut', () => t('宇航员'), 'go', ['Astronaut', 24], cyc('Astronaut', { intro: [4, 36], loop: [37, 90], exits: [90, 63], outro: [91, 118], quit: [112, 118], dur: [4000, 6000] }));
