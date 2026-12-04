// Codex 吉祥物的帧：官方精灵图（8 列 × 11 行，一格 192×208）的帧表，和「按脸编排」的常驻三段。
// 帧表原样照官方桌面版（asar 的 FPUb 模块）；行名也用官方的。纯数据 + 纯函数，不碰 DOM。

export const CELL_W = 192;
export const CELL_H = 208;

/** 官方帧表：row 第几行，n 几格，a 普通格时长，b 最后一格时长（ms）。 */
export const PET = {
  idle: { row: 0, n: 6, a: 140, b: 320 },
  'running-right': { row: 1, n: 8, a: 120, b: 220 },
  'running-left': { row: 2, n: 8, a: 120, b: 220 },
  waving: { row: 3, n: 4, a: 140, b: 280 },
  jumping: { row: 4, n: 5, a: 140, b: 280 },
  failed: { row: 5, n: 8, a: 140, b: 240 },
  waiting: { row: 6, n: 6, a: 150, b: 260 },
  running: { row: 7, n: 6, a: 120, b: 220 },
  review: { row: 8, n: 6, a: 150, b: 280 },
};

export const F = (r, c) => ({ r, c });

/** 一整段动作照官方节奏播 reps 遍（slow 放慢倍数）。 */
export function seq(name, reps = 1, slow = 1) {
  const s = PET[name];
  const one = [];
  for (let c = 0; c < s.n; c++) one.push({ r: s.row, c, d: Math.round((c === s.n - 1 ? s.b : s.a) * slow) });
  let out = [];
  for (let i = 0; i < reps; i++) out = out.concat(one);
  return out;
}

// 几张常用的脸
export const NEUTRAL = F(0, 0);
export const HAPPY = F(8, 1);          // 开心那行的 ^^（自带离地，站着用时要扣掉）
export const STARE = F(6, 1);          // 托腮那行的「盯着你」
export const DIZZY = F(5, 2);          // 晕那行的 ×× 眼
export const OUCH = F(5, 1);           // 晕那行的 >< 眼

// 闭眼那一格：各角色画法不同，逐个看过（bsod 是第 2 格的笑眼、hoots 第 2 格、stacky 第 3 格）
const CLOSED = { bsod: F(0, 2), hoots: F(0, 2), stacky: F(0, 3) };
export const closedFrame = (pet) => CLOSED[pet] || F(0, 1);

/** 16 个方向的「看你」帧（第 10、11 行）：0 朝上、4 朝右、8 朝下、12 朝左。连起来就是转身。 */
export const ring = (a) => F(9 + ((a & 15) >> 3), a & 7);

/** 背景定位（精灵图按 800% × 1100% 铺开）。 */
export const framePos = (f) => `${(f.c / 7) * 100}% ${(f.r / 10) * 100}%`;

/* ---------------- 按脸编排 ----------------
   官方「待机 / 托腮 / 敲电脑」这三行，身体几乎不动、每格只换一张脸，官方却 120–150ms 一格连播，
   一秒换好几张脸，看着像在狂眨眼；官方待机还有一格闭眼停近 2 秒。所以按脸来排，逐格对着官方 9 套精灵图标：
   n 中性（停在第 0 格）、b 眨眼（一闪就回）、e 表情（相邻的连成一小段，慢慢演完回中性）、
   m 身体动作（脸不变，和第 0 格一起按官方节奏循环当底子）。同一格在不同角色里意思不一样，换素材要重新看。 */
export const PET_FACES = {
  codex: { idle: 'nbeenb', running: 'nebene', waiting: 'neenne' },
  bsod: { idle: 'nneenn', running: 'mmmmme', waiting: 'neeeee' },
  dewey: { idle: 'nbeeee', running: 'nbeenb', waiting: 'neeene' },
  fireball: { idle: 'nbeenb', running: 'neeeee', waiting: 'neeeee' },
  hoots: { idle: 'nebeee', running: 'meembm', waiting: 'neeeee' },
  'null-signal': { idle: 'neeene', running: 'mmmmmm', waiting: 'neeene' },
  rocky: { idle: 'nbnbnb', running: 'nbeenb', waiting: 'neeene' },
  seedy: { idle: 'nbbnbb', running: 'nmbmmb', waiting: 'neeeee' },
  stacky: { idle: 'nneenn', running: 'nmmenm', waiting: 'neeene' },
};
const FACES_FALLBACK = { idle: 'neeeee', running: 'neeeee', waiting: 'neeeee' };

// 节奏：hold 中性停多久、blink 这一拍是眨眼的概率（否则演表情）、face 表情每格停多久
const PACE = {
  idle: { hold: [2600, 6200], blink: 0.75, face: [520, 900] },
  running: { hold: [1400, 2800], blink: 0.45, face: [420, 760] },
  waiting: { hold: [1400, 2600], blink: 0.25, face: [450, 800] },
};
export const CYCLED = Object.keys(PACE);
const BLINK_MS = 130;   // 一次眨眼闭着的总时长（几格连着的眨眼平分）
const TWICE = 0.2;      // 连眨两下的概率

const between = (rand, [a, b]) => Math.round(a + (b - a) * rand());

/** 'nbeenb' → { b: [[1],[5]], e: [[2,3]], m: [] }：眨眼段、表情段（相邻同类连成一段）和身体动作格。 */
export function petRuns(code) {
  const runs = { b: [], e: [], m: [] };
  for (let c = 1; c < code.length; c++) {
    const k = code[c];
    if (k === 'm') { runs.m.push(c); continue; }
    if (!runs[k]) continue;
    const last = runs[k].at(-1);
    if (last && last.at(-1) === c - 1) last.push(c); else runs[k].push([c]);
  }
  return runs;
}

/** 常驻那一行（idle | running | waiting）的一轮：中性停一会儿（有身体动作的行把底子按官方节奏循环），
    然后眨一下眼或演一小段表情。每轮现编、带随机，播放器演完再要下一轮，不会机械重复。 */
export function petCycle(pet, row, rand = Math.random) {
  const s = PET[row];
  const code = (PET_FACES[pet] || FACES_FALLBACK)[row];
  const pace = PACE[row];
  const r = s.row;
  const { b, e, m } = petRuns(code);
  const out = [];
  const hold = between(rand, pace.hold);
  if (m.length) {
    const base = [0, ...m];
    for (let t = 0; t < hold;) for (const c of base) { out.push({ r, c, d: s.a }); t += s.a; }
  } else out.push({ r, c: 0, d: hold });
  if (b.length && (!e.length || rand() < pace.blink)) {
    const run = b[Math.floor(rand() * b.length)];
    const d = Math.max(60, Math.round(BLINK_MS / run.length));
    const flash = () => run.forEach((c) => out.push({ r, c, d }));
    flash();
    if (rand() < TWICE) { out.push({ r, c: 0, d: 150 }); flash(); }
  } else if (e.length) {
    for (const c of e[Math.floor(rand() * e.length)]) out.push({ r, c, d: between(rand, pace.face) });
  }
  return out;
}
