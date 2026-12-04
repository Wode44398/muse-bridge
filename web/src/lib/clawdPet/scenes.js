// Claude 此刻在做什么 → 他做什么；一次性的反应；没事时的待机节目。
// 状态名由 detect.js 从对话内核的消息状态判出来（think / read / code / write / compose 对齐 workingMark 的 activity，其余是再细分的）。
import { ACTS } from './acts.js';
import { PLAYS } from './plays.js';
import { irnd, pick } from './util.js';
import { kitIn } from '../petTempo.js';

// act = 演动作表里的哪一个（或下面 sceneRun 里的专用脚本）；then = 一次性的动作演完以后接什么；
// urgent = 立刻换，不看节奏（lib/petTempo.js）；
// kit = 算节奏时归哪件道具（缺省 = act）：跑命令和改文件都是「敲电脑」，拿着哪台就接着用哪台，不来回换；
// w = 算节奏时的分量（缺省 1）：工具之间的想和写是过门，分量小，不容易把手上的活儿顶掉；
// dwell = 这件拿出来以后至少用多久（毫秒）才肯换，缺省见 tempo.js 的 TEMPO.dwell。想事情手上没东西，放下得快
export const SCENES = {
  think:   { act: 'think', w: 0.35, dwell: 1200 }, // 托着腮想，头上冒泡泡
  read:    { act: 'notebook' },                    // 掏出本子看
  search:  { act: 'lookAround' },                  // 左顾右盼地找
  web:     { act: 'fish' },                        // 甩竿钓鱼，等鱼上钩
  code:    { act: 'laptop', kit: 'computer' },     // 打开笔记本电脑敲
  write:   { act: 'desktop', kit: 'computer' },    // 搬出台式机敲
  compose: { act: 'notebook', w: 0.6 },            // 在本子上写
  plan:    { act: 'lightbulb', then: 'think' },    // 灵光一闪，接着想
  agents:  { act: 'juggle' },                      // 同时抛接好几个球
  mcp:     { act: 'phone' },                       // 掏出手机联系
  draw:    { act: 'rainbow', then: 'think' },      // 画一道彩虹，等它出图
  listen:  { act: 'headphones' },                  // 戴上耳机听
  upload:  { act: 'cloud', then: 'stand' },        // 叫来一朵云搬文件
  compact: { act: 'meditate' },                    // 闭眼冥想，理一理
  bg:      { act: 'waiting' },                     // 端杯咖啡等，偶尔看表
  blocked: { act: 'blocked', urgent: true },       // 挥手叫你，指给你看
  limit:   { act: 'limit', urgent: true },         // 打盹，等额度恢复
};
export const kitOf = (name) => kitIn(SCENES, name);
export const sceneRun = {
  waiting: function* (p) {
    for (;;) {
      yield* ACTS.coffee.run(p, { forever: false }); if (p.stop) return;
      yield* p.stand(irnd(18, 30)); if (p.stop) return;
      yield* ACTS.watch.run(p); if (p.stop) return;
      yield* p.stand(irnd(12, 24)); if (p.stop) return;
    }
  },
  blocked: function* (p) {
    // 挥手 → 站着看你 → 跳起来指 → 再等。头两轮勤一点，之后隔久一点，不一直闹
    for (let round = 0; ; round++) {
      yield* ACTS.wave.run(p, { n: round ? 3 : 5 }); if (p.stop) return;
      yield* p.stand(irnd(18, 26)); if (p.stop) return;
      if (round < 2 || round % 2 === 0) { p.pet.flipAct = p.pet.pos.x > p.pet.W / 2; yield* ACTS.point.run(p); p.pet.flipAct = false; if (p.stop) return; }
      yield* p.stand(round < 2 ? irnd(24, 36) : irnd(90, 150)); if (p.stop) return;
    }
  },
  limit: function* (p) { yield* ACTS.nap.run(p, { forever: true }); },
};
const STILL = { waiting: 'coffee', blocked: 'wave', limit: 'nap' };      // 减少动态时，专用脚本各用哪个动作的代表帧
export function* runScene(p, o) {
  const name = p.pet.cur.name, sc = SCENES[name], act = ACTS[sc.act];
  if (p.pet.reduced) {                                              // 减少动态：只摆一个代表这件事的姿势，不循环
    const th = (act || ACTS[STILL[sc.act]]).thumb;
    p.pet._autoFlip(act);
    while (!p.stop && p.pet.reduced) { p.pet._show(th[0], th[1]); yield 6; }
    return;
  }
  if (sceneRun[sc.act]) { yield* sceneRun[sc.act](p, o); return; }
  p.pet._autoFlip(act);
  yield* act.run(p, { forever: !sc.then });
  if (p.stop) return;
  if (sc.then === 'think') yield* ACTS.think.run(p, { forever: true });
  else yield* p.stand(Infinity);
}

// 一次性的反应。low = 小事，Claude 正在干活时不为它分心；cut = 可以顶掉上一个还没演完的反应
export const REACT = {
  hop: { run: ACTS.hop.run, cut: true }, happyHop: { run: ACTS.happyHop.run, cut: true }, wave: { run: ACTS.wave.run, cut: true },
  excited: { run: ACTS.excited.run, cut: true }, heart: { run: ACTS.heart.run, cut: true },
  ack: { cut: true, run: function* (p) { yield* p.seq('Waving', 4, 8); yield* p.seq('Waving', 7, 4); } },                   // 干活时被点：抬手挥一下，接着干
  pokedBusy: { cut: true, run: ACTS.facepalm.run },
  spark: { run: function* (p) { yield* ACTS.spark.run(p, { short: true }); } },
  sunglasses: { run: ACTS.sunglasses.run, low: true },
  warmup: { run: function* (p) { yield* p.seq('Stretching', 1, 34, { exit: true }); }, low: true },
  yawn: { run: function* (p) { yield* p.seq('Stretching', 36, 50, { exit: true }); }, low: true },
  sent: { run: function* (p) { p.rate = 1.5; yield* p.seq('Jumping', 4, 15, { sfx: { 5: 'jump', 13: 'land' } }); } },      // 消息发出去：小跳一下接住
  doneSmall: { run: ACTS.happyHop.run }, doneBig: { run: ACTS.confetti.run },
  failed: { run: ACTS.disappointed.run }, toolError: { run: ACTS.facepalm.run },
  contextHigh: { run: function* (p) { yield* p.loop('Dizzy', 6, 29, { n: 1, exits: [29] }); yield* p.seq('Dizzy', 30, 36); } },
  interrupted: { run: function* (p) { yield* p.seq('Turning', 4, 6); yield* p.hold('Turning', 6, 5); yield* p.seq('Turning', 16, 16); } },   // 被叫停：闭眼、扭头看一眼
  welcome: { run: function* (p) { yield* ACTS.wave.run(p, { n: 4 }); }, low: true },
  dance: { run: ACTS.dance.run, low: true }, coffee: { run: ACTS.coffee.run, low: true }, confetti: { run: ACTS.confetti.run, low: true },
};
Object.assign(REACT, PLAYS);        // 你碰他时的那些反应（点、按住、鼠标凑近……）在 plays.js
// 你说的话他听得懂一点：发出去的消息里有这些词，他先回应一下
export const KEYWORDS = [
  [/谢谢|感谢|辛苦了|thank/i, 'heart'], [/^(你好|嗨|哈喽|早上好|早安|早$|hi\b|hello)/i, 'wave'], [/晚安|睡了|good ?night/i, 'yawn'],
  [/太棒|厉害|真牛|完美|漂亮|nice|awesome|great job/i, 'confetti'], [/哈哈|笑死|233/, 'happyHop'], [/跳个舞|跳舞|dance/i, 'dance'], [/咖啡|coffee/i, 'coffee'],
];

// 待机三层：眼神和眨眼一直有；闲一阵自己找事做；闲很久就打盹
export const SMALL = ['stroll', 'stroll', 'stroll', 'lookAround', 'sway', 'turn', 'crab', 'look'];
export const HOBBY = ['coffee', 'headphones', 'phone', 'sunglasses', 'bubble', 'juggle', 'hulahoop', 'watch', 'water', 'fish', 'berry', 'bloom', 'rainbow', 'kite',
  'astronaut', 'arcade', 'dance', 'meditate', 'skate', 'scooter', 'bike', 'car', 'rose', 'hulaSkirt', 'pool', 'stretch', 'breakdance', 'run', 'laptop', 'notebook'];
export function* idleDirector(p) {
  const pet = p.pet;
  for (;;) {
    yield* p.stand(irnd(26, 64));
    pet.nudge = false;
    if (p.stop) return;
    if (pet.typingOn || pet.menuOpen || pet.reduced || pet.over) continue;        // 你在打字、节目单开着、鼠标正停在他身上：他不乱动，只看
    const want = pet.idleWant; pet.idleWant = null;
    const idle = pet.idleMs(), hour = new Date().getHours(), night = hour >= 23 || hour < 6;
    let id;
    if (want === 'nap' || (!want && !pet.quiet && idle > (night ? pet.napAfter / 3 : pet.napAfter))) id = 'nap';
    else if (want === 'hobby' || (!want && !pet.quiet && idle > pet.hobbyAfter && Math.random() < 0.5)) id = pet._nextHobby();
    else if (pet.quiet && want !== 'small' && Math.random() < 0.6) continue;
    else id = pick(SMALL.filter((s) => s !== pet.lastSmall));
    if (!pet._roomy() && ACTS[id].group === 'go' && id !== 'astronaut') id = 'sway';   // 站的地方太窄：不走不骑，原地晃晃
    if (SMALL.includes(id)) pet.lastSmall = id;
    pet._autoFlip(ACTS[id]);
    pet.actNow = id;
    yield* ACTS[id].run(p, id === 'nap' ? { long: true } : {});
    pet.actNow = null; pet.flipAct = false;
    if (p.stop) return;
  }
}
