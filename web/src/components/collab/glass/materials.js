// 协作通知块（主页通览的块、卡边、详情卡）的玻璃材质。渲染器是主页 Dock 同一个（visuals/modules/figma-glass/renderer.js），
// 这里只定喂给它的场景参数，外加几样不归渲染器管的：盖在玻璃上面的墨层、外投影、圆角。
// 两套数都是维护者 2026-12-09 / 12-10 在样稿（bridge build/bridge前端设计/collab-notify-demo）的调参面板里调好发回来的，别凭感觉改：
//   暗色主页 = 墨玻璃。底子是 iOS 27 Siri 面板的做法（Figma「iOS 27 Siri AI (Community)」组件 Siri AI：玻璃自己不填充、不加内阴影，
//             墨色来自盖在玻璃上面的一张黑色渐变），在它上面磨砂 8、墨层 71% 处 54%（详情卡 68% 处 58.5%）；
//             着色器里的高光维护者当时调的是 0.61 / 57° / 环宽 0.5，12-12 起关掉、换成盖在墨层上面的边光（见下面 edge 的说明）
//   明亮主页 = 浅色水润玻璃：磨砂 4.3、不打高光、提亮 20/255、边缘按背景本身的颜色提亮一圈（COLOR_DODGE 0.16、宽 16），不盖墨层
// 墨层四个数：顶部 / 拐点位置 / 拐点 / 底部的不透明度（CSS 线性渐变，画在 GoalBlock 的 .hit::before、GroupDetail 的 .ink 上）。
// 投影：Figma 的模糊 r → CSS 模糊 = 2·0.4227·r（见 CollabHome 里换算）。
// 边光 edge（2026-12-12 维护者：「边缘那一层细高光看着怪怪的，展开的时候会抽搐」「桌面端锯齿感很明显」）：
//   原来的边缘高光是玻璃着色器里那一圈（light 0.61 / 57° / 环宽 0.5）：贴着最外沿、只有半个像素宽、着色器里不带抗锯齿，
//   又压在墨层底下——卡的上半截被墨盖住看不见，只在下半截露出一条断断续续的白线，弧上一格一格；变形时卡每帧换尺寸，
//   这条不到一个像素的线一会儿采到一会儿采不到，就是「抽搐」。
//   现在暗色这一套把着色器的高光关掉（light 0），边光单独画一层盖在墨层上面（glass/rim.js，2D 画布、带抗锯齿、按亚像素位置画）：
//   from   主光从哪边来（度，屏幕坐标：0 = 右、-90 = 正上）
//   peak / base / back   正对主光的那段边有多亮 / 一整圈都有的底 / 背光一侧的回光（不透明度）
//   wrap   法线与光向夹角的余弦低于它就吃不到光（越小，亮的那一段绕得越远）
//   core   细线宽（设备像素；不细于半个 CSS 像素）；glow：[宽（CSS 像素）, 相对细线的强度]——细线里侧一层往里化开的柔光
//   glint  变形时光跟着动：turn 光向最多偏多少度、gain 最多亮多少（都乘变形速度，停住就回到原样）
export const INK_DARK = {
  frost: 8, refraction: 0.8, depth: 30, dispersion: 0.15, splay: 1,
  light: 0, angle: 57, bevel: 0.5,
  lift: 0, rim: 0, rimR: 8, rimMode: 'COLOR_DODGE',
  inkTop: 1, inkKnee: 0.71, inkKneeA: 0.54, inkBot: 0, inkKneeL: 0.68, inkKneeAL: 0.585,
  dropA: 0.3, dropY: 20, dropR: 50,
  edge: { color: [255, 250, 242], from: -112, peak: 0.42, base: 0.07, back: 0.18, wrap: 0.08, core: 1.25, glow: [3.2, 0.24], glint: { turn: 14, gain: 0.3 } },
};
export const CLEAR_LIGHT = {
  frost: 4.3, refraction: 1, depth: 20, dispersion: 0.3, splay: 0.2,
  light: 0, angle: 0, bevel: 1.35,
  lift: 20 / 255, rim: 0.16, rimR: 16, rimMode: 'COLOR_DODGE',
  inkTop: 0, inkKnee: 0.803, inkKneeA: 0, inkBot: 0, inkKneeL: 0.85, inkKneeAL: 0,
  dropA: 0.16, dropY: 8, dropR: 30,
  edge: null,   // 明亮这一套不打高光（维护者 12-10 调定）：边缘靠着色器里那圈按背景提亮的内阴影
};
export const materialOf = (dark) => (dark ? INK_DARK : CLEAR_LIGHT);

// 卡片与背后（不是玻璃着色器的参数）：
//   barH                   没展开的块有多高：和主页 Dock 同高（手机 / 网页主页的 Dock 是 70，见 components/Home.svelte 的 .mdock）
//   radius / detailRadius  块、详情卡的圆角；smooth 圆角平滑度（Figma corner smoothing）
//                          2026-12-13 维护者：「非展开状态做成和 dock 同款形状轮廓和圆角（最接近 apple 官方消息通知条那样），展开后的圆角同理」——
//                          Dock 是高 70、圆角 30 的普通圆弧（FigmaGlass 里 smoothing 0、CSS border-radius 30px），这里照它：
//                          块高 70、圆角 30、不做平滑；详情卡同一个圆角。原来是高 99 的方卡片、圆角 22、平滑 60%（详情卡 30 / 60%）
//   scrimBlur              详情卡背后把主页虚化多少（样稿自定）；scrimDark / scrimLight 黑色遮罩的透明度
//                          （照 liquid_glass_widgets 的 ios27 默认：0x6D000000 ≈ 0.427、0x2B000000 ≈ 0.169）
//   fanBlur / fanDim       一叠展开时背后那层薄材质（Kavsoft Interactive Toasts 用 .ultraThinMaterial；数值样稿自定）
export const CARD = { barH: 70, radius: 30, detailRadius: 30, smooth: 0, scrimBlur: 16, scrimDark: 0.427, scrimLight: 0.169, fanBlur: 14, fanDim: 0.12 };
// 命令面板（components/palette）借这套引擎画玻璃，形状是它自己的（12-13 维护者定的那版）：圆角 22、平滑 60%。
// 协作卡改形状时别带上它——use:glass 的 radius / smooth 由面板自己给
export const PALETTE_CARD = { radius: 22, smooth: 0.6 };

const g3 = (v) => [v, v, v];

/** 材质 m + 尺寸 → 场景（base = 渲染模块导出的 NOTIFICATION_SCENE，只借 margin 与那道 2% 的投影）。
 *  pad（可选）：瓦片四边各留多少 { l, t, r, b }，缺省四边都是 margin（详情卡变形时用它把瓦片钉在固定大小里，见引擎 paint） */
export function buildScene(base, m, { w, h, radius, smoothing = 0, S, texture, pad = null }) {
  const sc = structuredClone(base);
  sc.node = { w, h, radius: Math.min(radius, w / 2, h / 2), smoothing };
  if (pad) sc.pad = pad;
  sc.scale = S;
  // 同 FigmaGlass.svelte：去掉三道 LINEAR_BURN 细描边
  sc.fillShadow.shadows = sc.fillShadow.shadows.filter((s) => s.blend !== 'LINEAR_BURN');
  sc.fillShadow.fills = m.lift > 0 ? [{ blend: 'LINEAR_DODGE', color: g3(m.lift), opacity: 1 }] : [];
  sc.glass = { frost: m.frost, refraction: m.refraction, depth: m.depth, dispersion: m.dispersion, lightAngle: m.angle, lightIntensity: m.light, splay: m.splay, bevel: m.bevel };
  // 边缘提亮：四周一圈内阴影，按背景本身的颜色提亮（渲染器的 blendTileCustom 支持全部 Figma 混合模式）
  sc.innerShadows = m.rim > 0 ? [{ blend: m.rimMode, radius: m.rimR, x: 0, y: 0, spread: 0, color: [...g3(m.rim), 1] }] : [];
  sc.background = { texture };
  return sc;
}
