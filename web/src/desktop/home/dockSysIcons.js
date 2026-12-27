// 系统入口的线稿几何：工作空间、设置（桌面主页 Dock 右端、主页账户菜单共用），扫码、成员门户（只在账户菜单里，
// 由 components/login/MenuIcon 逐帧推动作）。样稿：bridge前端设计/已实装/dock-system-icons-demo（12-14 拍板，设置用推子）。
//
// 画法：64 格，按 42px 显示（.dico 的框），1 格 ≈ 0.656px——和 dimensio / Studio 标的 63.15 视窗几乎同比例，
// 所以笔的粗细直接抄月桥（scripts/brand/mark.cjs）：
//   中笔 3.4（≈2.2px，和 Codex 线稿云朵同一档）画主形；细笔 2.2（= 月桥的水面）画次要的线；
//   每枚图标「一层实、一层虚」：虚的那层不透明度 .40，就是月桥倒影在单色场合用的那个值（mark.cjs 的 flat）。
// 颜色只用 currentColor：暗色主页象牙 #F3EEE4、亮色主页墨 #171614，由宿主按 lightIcons 给（和 dimensio / Studio 的两份素材同色）。
//
// 每枚拆成几层，每层一个 <svg>（同一个 42px 框里叠起来）：悬停时的小动作只给整层加 transform，
// 走合成线程，和 Dock 的邻域放大（.ditem 的 scale）是同一只表，主线程卡了也不会撕开。
// 动作所需的原点、位移都在 MOTION 里，单位 px（42px 框内）。

export const U = 42 / 64;          // 1 格多少 px
export const FAINT = 0.4;          // 虚的那层
const SW = 3.4, HAIR = 2.2;

const f = (n) => +n.toFixed(3);
const rrect = (x, y, w, h, r) => `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;

// —— 工作空间：纸夹。后片（带页签）虚、前片实，中间露一道纸边（细笔、实）——
// 后片画整个外形：前片盖住的下半截和前片的线重合，前片张开时它才露出来（后片在后面）。
function folderBack({ x0 = 7, x1 = 57, yT = 13, yB = 18.2, y2 = 52, r = 5, tabEnd = 22.5, slope = 5.4 } = {}) {
  const s0 = tabEnd, s1 = tabEnd + slope, c = 1.6;   // 页签落到夹身顶的一段缓坡，两头各圆顺 c
  return `M${x0 + r} ${yT}H${f(s0 - c)}C${f(s0 + c * 0.2)} ${yT} ${f(s0 + c * 0.9)} ${f(yT + 0.5)} ${f(s0 + c * 1.5)} ${f(yT + 1.3)}`
    + `L${f(s1 - c * 1.5)} ${f(yB - 1.3)}C${f(s1 - c * 0.9)} ${f(yB - 0.5)} ${f(s1 - c * 0.2)} ${yB} ${f(s1 + c)} ${yB}`
    + `H${x1 - r}A${r} ${r} 0 0 1 ${x1} ${yB + r}V${y2 - r}A${r} ${r} 0 0 1 ${x1 - r} ${y2}H${x0 + r}A${r} ${r} 0 0 1 ${x0} ${y2 - r}V${yT + r}A${r} ${r} 0 0 1 ${x0 + r} ${yT}Z`;
}

// —— 设置·推子：两根轨道，各一颗环形钮；上面那根实、下面那根虚（像上面那根在水里的倒影，错开半拍）——
// 轨道在钮两侧断开。为了让钮滑动时断口跟着走、又只动 transform：每段轨道 = 外端一颗圆点（不动）+ 一根平头的条（从外端按 scaleX 伸缩）。
const FD = { x0: 7, x1: 57, r: 6.2, ring: 5, track: SW, pad: 2.2 };   // 轨道 = 中笔 3.4；钮环略粗，钮是这一枚的重心
const GAP = FD.r + FD.ring / 2 + FD.pad;
export const FADERS = [
  { y: 22.5, kx: 41, to: 25, faint: false },   // 悬停：两颗钮换边（停下的样子正好是原来的左右镜像）
  { y: 41.5, kx: 23, to: 39, faint: true },
];

const svg = (inner) => `<svg viewBox="0 0 64 64" width="42" height="42" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

function build(kind) {
  if (kind === 'files') return [
    { id: 'back', faint: true, svg: svg(`<path d="${folderBack()}" stroke-width="${SW}"/>`) },
    { id: 'paper', svg: svg(`<path d="M14 21.2H50" stroke-width="${HAIR}"/>`) },
    { id: 'front', svg: svg(`<path d="${rrect(7, 25, 50, 27, 5)}" stroke-width="${SW}"/>`) },
  ];
  if (kind === 'faders') return FADERS.map((F, i) => {
    const dot = (x) => `<circle cx="${x}" cy="${F.y}" r="${FD.track / 2}" fill="currentColor" stroke="none"/>`;
    return { id: `f${i}`, faint: F.faint, group: [
      { id: `f${i}-caps`, svg: svg(dot(FD.x0) + dot(FD.x1)) },
      { id: `f${i}-l`, svg: svg(`<path d="M${FD.x0} ${F.y}H${f(F.kx - GAP)}" stroke-width="${FD.track}" stroke-linecap="butt"/>`) },
      { id: `f${i}-r`, svg: svg(`<path d="M${f(F.kx + GAP)} ${F.y}H${FD.x1}" stroke-width="${FD.track}" stroke-linecap="butt"/>`) },
      { id: `f${i}-k`, svg: svg(`<circle cx="${F.kx}" cy="${F.y}" r="${FD.r}" stroke-width="${FD.ring}"/>`) },
    ] };
  });
  // 扫码：取景框上半实、下半虚，中间那条线是水面
  if (kind === 'scan') return [
    { id: 'up', svg: svg(`<path d="M10.5 22.5V17.5a7 7 0 0 1 7-7h5M41.5 10.5h5a7 7 0 0 1 7 7v5" stroke-width="${SW}"/>`) },
    { id: 'down', faint: true, svg: svg(`<path d="M53.5 41.5v5a7 7 0 0 1-7 7h-5M22.5 53.5h-5a7 7 0 0 1-7-7v-5" stroke-width="${SW}"/>`) },
    { id: 'line', svg: svg(`<path d="M14 32H50" stroke-width="${SW}"/>`) },
  ];
  // 成员门户：一道拱门立在水面上，里面那道虚
  if (kind === 'portal') return [
    { id: 'inner', faint: true, svg: svg(`<path d="M25 51V34.5a7 7 0 0 1 14 0V51" stroke-width="${SW}"/>`) },
    { id: 'outer', svg: svg(`<path d="M14.5 51V29.5a17.5 17.5 0 0 1 35 0V51" stroke-width="${SW}"/>`) },
    { id: 'ground', svg: svg(`<path d="M7 51H57" stroke-width="${HAIR}"/>`) },
  ];
  return [];
}
const LAYERS = { files: build('files'), faders: build('faders'), scan: build('scan'), portal: build('portal') };

/** 某一枚的分层：[{ id, svg, faint?, group? }]，从下往上叠。kind：'files' | 'faders' | 'scan' | 'portal' */
export const layers = (kind) => LAYERS[kind] || [];

/** 悬停小动作：每层的 transform 原点与「悬停时」的 transform（px，42px 框内）。没列的层不动。 */
export const MOTION = {
  files: {
    // 前片张开：同工作空间页文件夹的「拖放落点 / 进文件夹前那一下」（lib/fileIcons.css 的 .fo-open：skewX(-9deg) scaleY(.84)，原点在底边中点）
    front: { origin: `${f(32 * U)}px ${f(52 * U)}px`, on: 'skewX(-9deg) scaleY(.84)' },
    paper: { origin: 'center', on: `translateY(${f(-1.4 * U)}px)` },
    dur: 320, ease: 'cubic-bezier(.3, 1.3, .5, 1)',   // 同 fileIcons.css 的 --fo-open-e
  },
  faders: (() => {
    const m = { dur: 460, ease: 'cubic-bezier(.3, 1.2, .5, 1)' };
    FADERS.forEach((F, i) => {
      const dx = (F.to - F.kx) * U;
      const lRest = F.kx - GAP - FD.x0, lOn = F.to - GAP - FD.x0;
      const rRest = FD.x1 - (F.kx + GAP), rOn = FD.x1 - (F.to + GAP);
      m[`f${i}-k`] = { origin: 'center', on: `translateX(${f(dx)}px)` };
      m[`f${i}-l`] = { origin: `${f(FD.x0 * U)}px 50%`, on: `scaleX(${f(lOn / lRest)})` };
      m[`f${i}-r`] = { origin: `${f(FD.x1 * U)}px 50%`, on: `scaleX(${f(rOn / rRest)})` };
    });
    return m;
  })(),
  scan: {
    up: { origin: 'center', on: 'scale(.88)' },
    down: { origin: 'center', on: 'scale(.88)' },
    line: { origin: 'center', on: `translateY(${f(-11 * U)}px) scaleX(.8)` },
  },
  portal: { inner: { origin: `50% ${f(51 * U)}px`, on: 'scale(1.32)' } },
};
