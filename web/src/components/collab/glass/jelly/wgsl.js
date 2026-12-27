// i18n-ignore-file（着色器源码，没有界面文字）
// 果冻玻璃的着色器（WGSL）。三段：
//   down   壁纸 → 按视口铺好的模糊金字塔（每级减半；暗角画在第 0 级里），所有块共用
//   card   一块玻璃一步画完：形状（圆角矩形的距离场 + 四边弓起 + 手指压出的坑）、边缘透镜折射与色散、乳白 / 墨层、
//          受光的边、背光回光、投影。形状带自己的抗锯齿，外面不再裁切、不再叠别的画布
//   drop   整屏虚化（一叠展开、详情卡背后）
// 长度一律用 CSS 像素；颜色在伽马空间里算（和页面其余部分一致）。
//
// 手机 App 的原生壁纸垫在 WebView 底下时，同一份着色器由原生跑（android/.../nh/JellyShaders.java）：
// 那边的 GLSL 由 glsl.mjs 从这里逐句转写，glsl.test.js 核对没有落后。所以这里只用能逐句对应的写法——
// 局部变量一律写明类型（let x: f32 = …），取样只用 textureSampleLevel，选择只用标量条件的 select。
const VS = `@vertex fn tri(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const DOWN_BODY = /* wgsl */`
fn at(uv: vec2f) -> vec3f { return textureSampleLevel(bg, samp, uv, 0.0).rgb; }
// map：视口 0..1 → 来源 uv 的缩放与平移；veil：暗角起点、浓度、是否第 0 级；size：目标像素
fn down(px: vec2f) -> vec4f {
  let q: vec2f = px / u.size.xy;
  let uv: vec2f = q * u.map.xy + u.map.zw;
  let o: vec2f = u.map.xy / u.size.xy;
  // 13 次采样的降采样（内四点加重）：亮点在移动时不闪
  var c: vec3f = at(uv) * 0.125;
  c += (at(uv + o * vec2f(-0.5, -0.5)) + at(uv + o * vec2f(0.5, -0.5)) + at(uv + o * vec2f(-0.5, 0.5)) + at(uv + o * vec2f(0.5, 0.5))) * 0.125;
  c += (at(uv + o * vec2f(-1.0, 0.0)) + at(uv + o * vec2f(1.0, 0.0)) + at(uv + o * vec2f(0.0, -1.0)) + at(uv + o * vec2f(0.0, 1.0))) * 0.0625;
  c += (at(uv + o * vec2f(-1.0, -1.0)) + at(uv + o * vec2f(1.0, -1.0)) + at(uv + o * vec2f(-1.0, 1.0)) + at(uv + o * vec2f(1.0, 1.0))) * 0.03125;
  if (u.veil.z > 0.5) {
    let e: f32 = length((q - vec2f(0.5, 0.42)) / vec2f(1.25, 0.95));
    c *= 1.0 - u.veil.y * clamp((e - u.veil.x) / max(0.001, 1.0 - u.veil.x), 0.0, 1.0);
  }
  return vec4f(c, 1.0);
}`;

export const SAMPLE = /* wgsl */`
// 三次 B 样条取样（4 次双线性）：低分辨率的模糊级放大后不出格子
fn soft(uv: vec2f, lod: f32) -> vec3f {
  let l: f32 = floor(lod);
  let sz: vec2f = max(vec2f(textureDimensions(bg, 0)) / exp2(l), vec2f(1.0));
  let st: vec2f = uv * sz - 0.5;
  let f: vec2f = fract(st);
  let i: vec2f = floor(st);
  let w0: vec2f = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  let w1: vec2f = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  let w3: vec2f = f * f * f / 6.0;
  let w2: vec2f = 1.0 - w0 - w1 - w3;
  let g0: vec2f = w0 + w1;
  let g1: vec2f = w2 + w3;
  let h0: vec2f = (i - 0.5 + w1 / g0) / sz;
  let h1: vec2f = (i + 1.5 + w3 / g1) / sz;
  return (textureSampleLevel(bg, samp, vec2f(h0.x, h0.y), lod).rgb * g0.x + textureSampleLevel(bg, samp, vec2f(h1.x, h0.y), lod).rgb * g1.x) * g0.y
       + (textureSampleLevel(bg, samp, vec2f(h0.x, h1.y), lod).rgb * g0.x + textureSampleLevel(bg, samp, vec2f(h1.x, h1.y), lod).rgb * g1.x) * g1.y;
}
fn noise(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))) - 0.5; }`;

export const DROP_BODY = /* wgsl */`
// view：画布像素 w h、lod、整体不透明度；fill：盖在上面的灰度与不透明度
fn drop(px: vec2f) -> vec4f {
  var c: vec3f = soft(px / u.view.xy, u.view.z);
  c = mix(c, vec3f(u.fill.x), u.fill.y) + noise(px) / 255.0;
  return vec4f(c, 1.0) * u.view.w;
}`;

/** card 的数据：每项一个 vec4，顺序就是内存里的顺序（renderer.js 与原生都按名字写）。
 *  ITEM 每块每帧都可能变；MATERIAL 由材质定，几块共用（发给原生时只发一份表） */
export const ITEM = ['view', 'host', 'box', 'bow', 'misc', 'pull', 'touch', 'under', 'fills', 'safe'];
export const MATERIAL = ['lens', 'body', 'milk', 'rim', 'rimw', 'wet', 'ink', 'shadow', 'contact'];
export const FIELDS = [...ITEM, ...MATERIAL];
export const CARD_BODY = /* wgsl */`
// view    每 CSS 像素几个画布像素、整体不透明度、视口宽、高
// host    画布左上角在视口里的位置 x y、宿主此刻的缩放 kx ky
// box     形状中心 x y、半宽、半高（画布坐标）
// bow     左、右、上、下四条边中间弓起多少（负 = 凹进去）
// misc    圆角、横向倾斜、投影加深 0..1、背后那层的退后程度（卡边：0..1）
// pull    手指压出的坑：深（正 = 压进去、负 = 鼓起来）、范围；后两个空着
// touch   手指 x y、亮度、光斑半径
// under   先叠的两层虚化：lod、不透明度、lod、不透明度
// fills   再叠的两层颜色：灰度、不透明度、灰度、不透明度
// safe    画布里露得出来的那一块：左、上、右、下（没被祖先裁就是整张画布）
// lens    透镜带宽、最大位移、色散、边缘的 lod
// body    正文区的 lod、饱和度、乳白最少、最多
// milk    乳白的颜色 rgb、边缘留多少乳白
// rim     主光方向（弧度）、迎光、底、回光
// rimw    细线宽、里侧柔光宽、柔光强度
// wet     厚度暗部、上亮下暗、背光聚光、手指下的放大
// ink     墨层：顶、拐点位置、拐点、底
// shadow  投影：浓度、下移、σ、着色
// contact 贴边的一圈：浓度、下移、σ
fn sdRR(p: vec2f, b: vec2f, r: f32) -> f32 {
  let w: vec2f = abs(p) - b + r;
  return length(max(w, vec2f(0.0))) + min(max(w.x, w.y), 0.0) - r;
}
fn edgeNormal(p: vec2f, b: vec2f, r: f32) -> vec2f {
  let w: vec2f = abs(p) - b + r;
  let s: vec2f = vec2f(select(-1.0, 1.0, p.x >= 0.0), select(-1.0, 1.0, p.y >= 0.0));
  if (w.x > 0.0 && w.y > 0.0) { return s * normalize(w); }
  if (w.x > w.y) { return vec2f(s.x, 0.0); }
  return vec2f(0.0, s.y);
}
// 四条边各自弓起：把坐标往反方向缩一点，再照直边的形状量距离
fn warp(q: vec2f) -> vec2f {
  let h: vec2f = u.box.zw;
  let n: vec2f = clamp(q / h, vec2f(-1.0), vec2f(1.0));
  let bx: f32 = select(u.bow.y, u.bow.x, q.x < 0.0) * (1.0 - n.y * n.y);
  let by: f32 = select(u.bow.w, u.bow.z, q.y < 0.0) * (1.0 - n.x * n.x);
  return q * h / max(h + vec2f(bx, by), vec2f(1.0));
}
fn lay(uv: vec2f, c0: vec3f, lod: f32) -> vec3f {
  var c: vec3f = c0;
  if (u.under.y > 0.001) { c = mix(c, soft(uv, max(lod, u.under.x)), u.under.y); }
  if (u.under.w > 0.001) { c = mix(c, soft(uv, max(lod, u.under.z)), u.under.w); }
  c = mix(c, vec3f(u.fills.x), u.fills.y);
  return mix(c, vec3f(u.fills.z), u.fills.w);
}
fn lobe(n: vec2f, at: vec2f) -> vec2f {
  // x：迎光，y：背光。同一条直边上也不一样亮：离光近的那头亮
  let L: vec2f = vec2f(cos(u.rim.x), sin(u.rim.x));
  let k: f32 = dot(n, L);
  let along: f32 = dot(at, L);
  return vec2f(smoothstep(0.05, 1.0, k) * clamp(0.74 + 0.36 * along, 0.0, 1.1), smoothstep(0.05, 1.0, -k) * clamp(0.74 - 0.36 * along, 0.0, 1.1));
}
// px：画布像素（左上角为原点）
fn card(px: vec2f) -> vec4f {
  let S: f32 = u.view.x;
  let p: vec2f = px / S;
  let b: vec2f = u.box.zw;
  let r: f32 = u.misc.x;
  var q: vec2f = p - u.box.xy;
  q.x -= u.misc.y * q.y;
  let w: vec2f = warp(q);
  let pf: vec2f = p - u.touch.xy;
  let dent: f32 = exp(-dot(pf, pf) / (2.0 * u.pull.y * u.pull.y));
  let d: f32 = sdRR(w, b, r) + u.pull.x * dent;
  let cov: f32 = clamp(0.5 - d * S * min(u.host.z, u.host.w), 0.0, 1.0);
  let vp: vec2f = u.view.zw;
  let pos: vec2f = u.host.xy + p * u.host.zw;       // 这个像素在视口里的位置

  var sh: f32 = 0.0;
  var shc: vec3f = vec3f(0.0);
  if (cov < 1.0) {
    let k: f32 = 1.0 + 0.6 * u.misc.z;
    let ds: f32 = sdRR(w - vec2f(0.0, u.shadow.y * k), b, r);
    let dc: f32 = sdRR(w - vec2f(0.0, u.contact.y), b, r);
    sh = u.shadow.x * (1.0 + 0.5 * u.misc.z) / (1.0 + exp(1.7 * ds / (u.shadow.z * k)));
    sh = 1.0 - (1.0 - sh) * (1.0 - u.contact.x * 2.0 / (1.0 + exp(1.7 * max(dc, 0.0) / u.contact.z)));
    // 画布边、祖先的裁切边上都收到 0：影子不管被谁裁，都不留一条直边（圆角外面的方块就是这么来的）
    let e: f32 = min(min(p.x - u.safe.x, p.y - u.safe.y), min(u.safe.z - p.x, u.safe.w - p.y));
    sh *= smoothstep(0.0, 10.0, e);
    if (sh > 0.002) { shc = textureSampleLevel(bg, samp, pos / vp, 4.0).rgb * u.shadow.w; }
  }
  if (cov <= 0.0) { return vec4f(shc, 1.0) * (sh * u.view.y); }

  let n: vec2f = edgeNormal(w, b, r);
  let dep: f32 = max(0.0, -d);
  let band: f32 = min(u.lens.x, r * 0.95);
  let x: f32 = 1.0 - clamp(dep / band, 0.0, 1.0);      // 1 = 最外沿、0 = 透镜带里沿
  let disp: f32 = u.lens.y * x * x * x * (0.5 + 0.5 * x * x * x);
  let look: vec2f = pos - pf * u.host.zw * dent * u.touch.z * u.wet.w;
  let nn: vec2f = n * u.host.zw;

  // 正文区：磨匀的背景；边缘：清楚的、被透镜拉弯的背景（三个颜色各偏一点）
  let uvb: vec2f = (look - nn * disp * 0.6) / vp;
  var body: vec3f = lay(uvb, soft(uvb, u.body.x), u.body.x);
  if (x > 0.0) {
    let l: f32 = u.lens.w + 1.4 * x * x;
    let ca: f32 = u.lens.z * disp;
    let ur: vec2f = (look - nn * (disp - ca)) / vp;
    let ug: vec2f = (look - nn * disp) / vp;
    let ub: vec2f = (look - nn * (disp + ca)) / vp;
    let cr: f32 = lay(ur, textureSampleLevel(bg, samp, ur, l).rgb, l).r;
    let cg: f32 = lay(ug, textureSampleLevel(bg, samp, ug, l).rgb, l).g;
    let cb: f32 = lay(ub, textureSampleLevel(bg, samp, ub, l).rgb, l).b;
    body = mix(body, vec3f(cr, cg, cb), smoothstep(0.0, 0.8, x));
  }
  let luma: vec3f = vec3f(0.2126, 0.7152, 0.0722);
  body = max(vec3f(0.0), mix(vec3f(dot(body, luma)), body, u.body.y));
  // 乳白：背后越暗加得越多，字才托得住；边缘少加，留出一圈清的
  let wide: vec3f = lay(pos / vp, textureSampleLevel(bg, samp, pos / vp, u.body.x + 1.5).rgb, u.body.x + 1.5);
  let milk: f32 = mix(u.body.w, u.body.z, smoothstep(0.32, 0.92, dot(wide, luma))) * mix(1.0, u.milk.w, smoothstep(0.0, 1.0, x)) * (1.0 - 0.35 * u.misc.w);
  body = mix(body, u.milk.rgb, milk);

  let yn: f32 = clamp((w.y + b.y) / (2.0 * b.y), 0.0, 1.0);
  let lb: vec2f = lobe(n, w / b);
  // 玻璃的厚度：贴着边往里一道暗，背光和侧面重、迎光处被高光盖过
  body *= 1.0 - u.wet.x * x * x * (1.0 - 0.75 * lb.x) - 0.12 * u.misc.w;
  body += u.wet.y * (0.5 - yn);
  // 背光那一侧：光穿过玻璃聚在里沿
  body += u.wet.z * lb.y * x * x * (1.0 - x) * 4.0;
  // 墨层（暗色主页）
  let ik: f32 = select(mix(u.ink.z, u.ink.w, (yn - u.ink.y) / max(0.001, 1.0 - u.ink.y)), mix(u.ink.x, u.ink.z, yn / max(0.001, u.ink.y)), yn < u.ink.y);
  body *= 1.0 - clamp(ik, 0.0, 1.0);

  // 手指底下亮起来，光沿着边传得更远
  let spot: f32 = u.touch.z * exp(-dot(pf, pf) / (2.0 * u.touch.w * u.touch.w));
  let spotW: f32 = u.touch.z * exp(-dot(pf, pf) / (12.0 * u.touch.w * u.touch.w));
  let I: f32 = u.rim.z + u.rim.y * lb.x + u.rim.w * lb.y + 0.55 * spotW;
  let aa: f32 = 0.5 / S;
  let edge: f32 = 1.0 - smoothstep(u.rimw.x - aa, u.rimw.x + aa, dep);
  let halo: f32 = u.rimw.z * exp(-dep / u.rimw.y);
  // 从亮边往里只许一路平滑过渡：里沿再叠一道反光线，看着就是卡里多了一圈白线
  let lit: f32 = clamp(I * (edge + halo) + spot * 0.34, 0.0, 1.0);
  body = mix(body, vec3f(1.0), lit);
  body += noise(px) / 255.0;

  let a: f32 = cov + sh * (1.0 - cov);
  return vec4f(clamp(body, vec3f(0.0), vec3f(1.0)) * cov + shc * sh * (1.0 - cov), a) * u.view.y;
}`;

export const DOWN_FIELDS = ['map', 'veil', 'size'], DROP_FIELDS = ['view', 'fill'];
const wrap = (fields, body, fn) => `struct U { ${fields.map((k) => k + ': vec4f').join(', ')} };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var bg: texture_2d<f32>;
${VS}
${body}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f { return ${fn}(pos.xy); }`;
export const DOWN = wrap(DOWN_FIELDS, DOWN_BODY, 'down');
export const DROP = wrap(DROP_FIELDS, SAMPLE + DROP_BODY, 'drop');
export const CARD_WGSL = wrap(FIELDS, SAMPLE + CARD_BODY, 'card');
