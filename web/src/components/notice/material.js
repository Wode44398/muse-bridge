// 通知卡与提示胶囊的材质，和主页 Dock 同一种玻璃（../collab/glass/jelly/materials.js）：亮色照 CRYSTAL、暗色照 INK。
// 亮色＝水晶白：中间一层乳白托住字，外圈留清、折射背后，靠迎光的边、边上的厚度暗部和贴边的影子立起来。
//   lens.milk / edgeMilk  背后的明暗 0→1 各映到多亮（中间 / 边上那一圈）。中间的暗端抬得比 Dock 高：Dock 只托图标，
//                         这里要托字，乳白不够的话压在黑底上整张发灰
//   lens.hold             这份明暗里有多少由滤镜外面的底来铺：[靠边一圈, 中间]。背景滤镜在手机上可能整个不出、又查不到，
//                         托字的底要是全调在滤镜里，那时卡就是透明的，字和页面的字叠在一起。底铺多少，滤镜就少做多少（throughHold），合起来不变。
//                         暗色铺不厚：滤镜给出的颜色最亮只到 1，再被底压暗，铺得越厚背后鲜艳的颜色越灰
//   （lens 这一份在画不出透镜的内核上也用：两层磨砂叠出同样的层次，见 haze.js）
//   cover / tone / edge / band  机器带不动时的退路：背后抬到浅色区间再透上来，盖一层厚底，靠边一圈底薄一点
export const LIGHT = {
  base: [255, 255, 254], cover: 0.88, blur: 26, tone: 'contrast(.18) brightness(1.74) saturate(5.4)', edge: 0.1, band: 6,
  lens: { band: 16, bend: 24, frost: 9, edgeFrost: 2, sat: 2.3, pass: 1, edgePass: 1, milk: [0.86, 0.875, 0.9, 0.94, 1], edgeMilk: [0.62, 0.71, 0.8, 0.89, 1], hold: [0.62, 0.86] },
  hair: [24, 28, 40, 0.1],
  rim: { from: -118, peak: 1, base: 0.4, back: 0.7, wrap: 0.05, soft: 0.34, core: 0.9, along: 0.36 },
  shadow: { y: 10, blur: 30, a: 0.17, c: [22, 26, 40] }, contact: { y: 1.5, blur: 4, a: 0.12 },
  thick: [44, 54, 84, 0.08],                    // 玻璃的厚度：贴着边往里一道冷色的暗，下沿重
  press: [24, 28, 40, 0.05], peekDim: 0.02,
};
// 暗色＝主页的墨玻璃（../collab/glass/jelly/materials.js 的 INK）：纯黑的墨从上往下化开，背后的光被吸暗、从下半截和边上透出来。
// 不铺灰、不整张提亮：一铺灰，黑的地方就不黑了，看着是塑料不是玻璃
export const DARK = {
  base: [0, 0, 0], cover: 0.5, edge: 0, band: 0,
  ink: [0.85, 0.5, 0.54, 0.1],                  // 墨：顶、拐点位置、拐点、底
  lens: { band: 20, bend: 24, frost: 10, edgeFrost: 3, sat: 1.8, pass: 0.5, edgePass: 0.86, hold: [0, 0.34] },
  blur: 16, tone: 'saturate(1.8)',   // 机器带不动透镜时用这个；吸掉的一半光由 cover 那层底来做
  hair: null,                                   // 暗色不描外沿：贴着深色背景会变成一圈黑环
  rim: { from: -112, peak: 0.62, base: 0.07, back: 0.34, wrap: 0.05, soft: 0.2, core: 0.75, along: 0.42 },
  shadow: { y: 14, blur: 36, a: 0.46, c: [0, 0, 0] }, contact: { y: 1.5, blur: 5, a: 0.3 },
  thick: null, press: [255, 255, 255, 0.1], peekDim: 0,
};
export const materialOf = (dark) => (dark ? DARK : LIGHT);

/** 底已经铺了 hold 那么厚，滤镜还要做多少：亮色是乳白的映射表，暗色是吸光的倍数 */
export function throughHold(L) {
  const [e, c] = L.hold, rest = (t, h) => t?.map((v) => Math.max(0, (v - h) / (1 - h)));
  return { ...L, milk: rest(L.milk, c), edgeMilk: rest(L.edgeMilk, e), pass: L.milk ? L.pass : L.pass / (1 - c), edgePass: L.milk ? L.edgePass : L.edgePass / (1 - e) };
}

/** 背后虚化不了时（手机原生壁纸，WebView 采不到）：拿壁纸图做一张糊好的 1/8 小图垫着。img 按 object-fit: cover 铺满 vw × vh */
export function wallThumb(img, vw, vh, m) {
  const k = 1 / 8, c = document.createElement('canvas'), W = (c.width = Math.ceil(vw * k)), H = (c.height = Math.ceil(vh * k)), g = c.getContext('2d', { willReadFrequently: true });
  const s = Math.max(W / img.naturalWidth, H / img.naturalHeight), w = img.naturalWidth * s, h = img.naturalHeight * s, o = m.blur * k * 2;
  g.filter = `blur(${m.blur * k}px) ${m.tone}`;
  g.drawImage(img, (W - w) / 2 - o, (H - h) / 2 - o, w + o * 2, h + o * 2);      // 四边多画一点，免得糊出透明边
  return c.toDataURL('image/png');
}
