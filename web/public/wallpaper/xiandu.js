// 壁纸「弦渡」——一张壁纸管明暗两个主题。零依赖，WebGL2。（2026-12-04 第二版：整件拍进来）
//
// 当一件被光照着的器物来拍：两只旧黄铜环，下面那只平放在一张无缝的象牙纸面上，上面那只悬在它正上方，中间张 84 根墨色丝弦（一根朱弦）。
// 长焦、站远，器物偏到一边；弦和环按远近排序后从远往近画，近处挡住远处；弦和环的影子落在纸面上，贴地实、离地越远越虚。
//   明 = 午后斜阳，影子朝左前铺开，丝弦迎光的那一段泛丝光。
//   暗 = 屋里只剩一点月光；每根弦上有一小段亮着，从下环往上环走，连起来是一圈绕着弦面往上转的光，把底面和铜环照暖。
// 换主题：太阳沉下去、影子拉长、环朝另一边拧过去（中途全部平行、上环被拉高一点），月光进来，光从下往上一段段点着；
// 天亮反过来：光从下往上熄掉，太阳从另一边贴地升起，影子绕着底座扫半圈回到白天的位置。
//
// 与宿主（Home.svelte / DesktopHome.svelte）的接口和月桥（moonbridge.js）同一套，宿主那边在 web/src/lib/dualWallpaper.js：
//   canvas#canvas、window.__fluxFrame()、wallpaperPropertyListener.applyGeneralProperties({ fps })、parent.__bootIntro（开机推镜）
//   parent.__wpTheme()                              挂上时是明还是暗，第一帧就是对的
//   window.dualWallpaper.setTheme(m, { instant })   换主题：演一遍入夜 / 天亮；instant = 直接落到位
//   window.dualWallpaper.setParallax(on, amp)       视差开关与幅度（设置里的「空间壁纸」）
//   window.dualWallpaper.tilt(x, y)                 视差输入（-1..1，y 朝下为正，宿主从指针 / 陀螺仪算好送进来）
//   window.dualWallpaper.dark                       画面此刻在不在暗的那一侧（过半之后为真）
//   window.dualWallpaper.setSky(t, { up, instant }) 天色停在昼夜之间（0 昼 … 1 夜），宿主「跟着时间变化」时用；挂上时先问 parent.__wpSky()
//   window.onthemecross = (dark) => {}              画面亮暗过半的那一刻（宿主在这一刻换图标的明暗）
// 单独调试：xiandu.html?theme=dark；单独打开时自己跟鼠标。样稿与调参记录在 Vault 的 bridge前端设计/xiandu-refine-demo（第一版在 xiandu-strings-wallpaper-demo）。
(function () {
  'use strict';
  const TAU = Math.PI * 2, RAD = Math.PI / 180;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const s2l = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const hex = (h) => { const n = parseInt(h.slice(1), 16); return [s2l((n >> 16 & 255) / 255), s2l((n >> 8 & 255) / 255), s2l((n & 255) / 255)]; };
  const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const mul3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const nrm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const fract = (x) => x - Math.floor(x);
  /** 方位角 + 仰角 → 指向光源的单位向量（az 0 = 从镜头这一侧来，90 = 从右边，180 = 从正后方） */
  const dirAE = (az, el) => [Math.sin(az * RAD) * Math.cos(el * RAD), Math.sin(el * RAD), Math.cos(az * RAD) * Math.cos(el * RAD)];
  /** 在若干个停靠点之间插值（颜色或数） */
  function ramp(stops, vals, s) {
    if (s <= stops[0]) return vals[0];
    for (let i = 1; i < stops.length; i++) {
      if (s <= stops[i]) { const t = smooth(stops[i - 1], stops[i], s); const a = vals[i - 1], b = vals[i]; return typeof a === 'number' ? lerp(a, b, t) : mix3(a, b, t); }
    }
    return vals[vals.length - 1];
  }
  // 对象里的数和数组按 t 混（横屏 / 竖屏两套摆位）
  function blendObj(a, b, t) {
    const o = {};
    for (const k in a) o[k] = Array.isArray(a[k]) ? a[k].map((v, i) => lerp(v, b[k][i], t)) : typeof a[k] === 'number' ? lerp(a[k], b[k], t) : a[k];
    return o;
  }

  // ═════════════════════════ 着色器 ═════════════════════════
  const NSEG = 6, NSH = 6, NLAMP = 12;
  const VS_FULL = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

  const GL_CAM = `
uniform mat3 uView; uniform vec3 uCam; uniform vec2 uProj, uShift, uRes; uniform float uFocus, uCocK, uCocMax;
vec2 toNdc(vec3 p, out float depth){ vec3 q = uView * (p - uCam); depth = max(-q.z, .05); return q.xy / depth * uProj + uShift; }
float cocOf(float depth){ return min(uCocMax, uCocK * abs(1. - uFocus / depth)); }`;

  // 影子：每根弦、每段环沿光线压到地面（y = 0）上还是一条直线。离地越高，半影越宽、越淡（同样多的遮挡摊开）
  const VS_SHADOW = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aA;
layout(location = 1) in vec3 aB;
layout(location = 2) in vec4 aMeta;   // 半径、不透明度、是不是弦
${GL_CAM}
uniform vec3 uL; uniform float uTanA;
out float vD; out float vH; out float vA; out float vBlur;
const float NS = ${NSH}.;
vec3 ground(vec3 p){ return p - uL * (max(p.y, 0.) / uL.y); }
void main(){
  float seg = float(gl_VertexID >> 1), side = float(gl_VertexID & 1) * 2. - 1.;
  vec3 P = mix(aA, aB, seg / NS);
  float dist = max(P.y, 0.) / uL.y;
  vec3 G = ground(P), GA = ground(aA), GB = ground(aB);
  vec2 gd = (GB - GA).xz; float glen = length(gd);
  vec3 nw = glen > 1e-5 ? vec3(-gd.y, 0., gd.x) / glen : vec3(1., 0., 0.);
  float wW = aMeta.x + dist * uTanA;
  float dep; vec2 n0 = toNdc(G, dep);
  float d1; vec2 n1 = toNdc(G + nw * wW, d1);
  float da, db; vec2 sa = toNdc(GA, da), sb = toNdc(GB, db);
  vec2 td = (sb - sa) * uRes; float tl = length(td);
  vec2 nrm = tl > 1e-3 ? vec2(-td.y, td.x) / tl : normalize((n1 - n0) * uRes + vec2(1e-6, 0.));
  float hpx = abs(dot((n1 - n0) * uRes * .5, nrm));
  float R = cocOf(dep);
  float h = sqrt(hpx * hpx + R * R), hh = max(h, .5);
  float core = aMeta.x / wW;
  vA = aMeta.y * min(1., core) * min(1., hpx / hh) * (aMeta.z > .5 && seg == NS ? 0. : 1.);   // 弦的影子在上环那头收掉，不和环影叠出一圈刺
  vBlur = max(smoothstep(.1, .6, 1. - core), smoothstep(.7, 2.6, R / max(hpx, .5)));
  float geo = hh + 1.;
  gl_Position = vec4(n0 + nrm * side * geo * 2. / uRes, 0., 1.);
  vD = side * geo; vH = hh;
}`;
  const FS_SHADOW = `#version 300 es
precision highp float;
in float vD; in float vH; in float vA; in float vBlur; out vec4 o;
void main(){
  float d = abs(vD);
  float box = clamp(vH + .5 - d, 0., 1.);
  float x = min(d / (vH + .5), 1.), bump = (1. - x * x); bump *= bump * 1.875;   // 和实心那条遮挡总量一样
  o = vec4(min(1., vA * mix(box, bump, vBlur)));
}`;

  // 底面：一张无限大的纸。每个像素从镜头打一条线落到地上，算日光 / 月光（乘上影子）、环境光、贴地的接触阴影、夜里弦上的光照下来的暖
  const FS_FLOOR = `#version 300 es
precision highp float;
uniform mat3 uViewT; uniform vec3 uCam; uniform vec2 uProj, uShift, uRes;
uniform sampler2D uMask;
uniform vec3 uAlb, uSunL, uSunC, uMoonL, uMoonC, uAmb, uHaze;
uniform vec4 uPool; uniform vec3 uRing; uniform vec2 uFog; uniform vec2 uRingY, uTan; uniform vec3 uFwd; uniform float uFocus, uCocK, uCocMax;
uniform vec4 uLamp[${NLAMP}]; uniform vec3 uLampC; uniform int uLampN;
out vec4 o;
// 水平的环沿平行光压到地上，还是同样大的圆，只是平移了：影子直接按圆算（切成小段去压会在拐弯处叠出梳齿）
// 管子从下沿到上沿都在挡光：一圈圆沿光线扫出一条带（太阳低时是从环脚拖出去的一长条），算这个点到带的距离
float ringOcc(vec2 xz, vec3 L, float y, float tanA, float blurW){
  float rt = uRing.y, R = uRing.x;
  // 扫出的长度按不低于 14° 的太阳算：真按贴地的太阳算，细细的环会拖出一大片黑，换场那一两秒很扎眼
  vec2 a = xz + L.xz * max(y - rt, 0.) / L.y, ab = L.xz * (min(y, rt) + rt) / max(L.y, .24);
  float s0 = clamp(-dot(a, ab) / max(dot(ab, ab), 1e-8), 0., 1.);
  float rmin = length(a + ab * s0), rmax = max(length(a), length(a + ab));
  float d = R < rmin ? rmin - R : R > rmax ? R - rmax : 0.;
  float w = rt + y / L.y * tanA + blurW;
  float x = min(d / w, 1.), bump = 1. - x * x; bump *= bump * 1.875 * rt / w;
  float box = clamp((rt - d) / max(fwidth(d), 1e-4) + .5, 0., 1.);
  return mix(box, min(1., bump), smoothstep(.15, .6, 1. - rt / w));
}
void main(){
  vec2 uv = gl_FragCoord.xy / uRes, ndc = uv * 2. - 1.;
  vec3 dw = normalize(uViewT * vec3((ndc - uShift) / uProj, -1.));
  float t = dw.y < -1e-5 ? -uCam.y / dw.y : 1e5;
  vec3 X = uCam + dw * min(t, 1e4);
  vec2 m = texture(uMask, uv).rg;
  float dep = max(dot(X - uCam, uFwd), .1), bw = min(uCocMax, uCocK * abs(1. - uFocus / dep)) / (uProj.y * uRes.y * .5 / dep);
  m.r *= (1. - ringOcc(X.xz, uSunL, uRingY.x, uTan.x, bw)) * (1. - ringOcc(X.xz, uSunL, uRingY.y, uTan.x, bw));
  m.g *= (1. - ringOcc(X.xz, uMoonL, uRingY.x, uTan.y, bw)) * (1. - ringOcc(X.xz, uMoonL, uRingY.y, uTan.y, bw));
  float r = length(X.xz), dr = abs(r - uRing.x);
  float ao = 1. - .5 * exp(-pow(dr / (uRing.y * 2.4), 2.)) - .14 * exp(-dr / (uRing.y * 9.));
  ao *= 1. - .1 * (1. - smoothstep(uRing.x - .6, uRing.x + .15, r));
  vec2 pc = X.xz - uPool.xy; float pool = mix(uPool.w, 1., exp(-dot(pc, pc) / (uPool.z * uPool.z)));
  vec3 E = (uSunC * max(uSunL.y, 0.) * m.r + uMoonC * max(uMoonL.y, 0.) * m.g) * pool + uAmb * ao * mix(.78, 1., pool);
  for (int k = 0; k < ${NLAMP}; k++) {
    if (k >= uLampN) break;
    vec3 d = uLamp[k].xyz - X; float l2 = dot(d, d);
    E += uLampC * uLamp[k].w * max(d.y, 0.) * inversesqrt(l2) / (l2 + .035) * mix(1., ao, .6);
  }
  vec3 c = uAlb * E;
  float fog = 1. - exp(-max(0., t - uFog.x) * uFog.y);
  c = mix(c, uHaze, clamp(fog, 0., 1.));
  o = vec4(c, 1.);
}`;

  // 器物：弦切成几段、环切成很多小段，全按远近排好序，一次画完。每段是一条屏幕上的线带，
  // 宽度 = 本身粗细和景深光圈合起来，摊宽了按比例变淡；环按一根管子算法线（假的圆柱，边缘照样抗锯齿）
  const VS_PIECE = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aA;
layout(location = 1) in vec3 aB;
layout(location = 2) in vec4 aMeta;   // 绕环的位置、随机种子、半径、材质（0 墨弦 1 铜环 2 朱弦）
layout(location = 3) in vec4 aRng;    // 这一段在整根弦上的起止
layout(location = 4) in vec4 aPluck;  // 拨弦时刻、拨在哪、幅度
${GL_CAM}
uniform float uT, uTb; uniform vec2 uFront; uniform vec4 uWave; uniform vec4 uVib;
out float vD; out float vH; out float vR; out float vBlur; out float vA; out float vEm; out float vV;
out vec3 vP; out vec3 vT; out vec3 vBw; out vec3 vVp;
flat out float vMat; flat out float vLx; flat out float vLg;
const float NSEG = ${NSEG}.;
float h11(float x){ return fract(sin(x * 127.1 + 1.7) * 43758.5453); }
float gateOf(float x){ return (1. - smoothstep(uFront.y - .22, uFront.y, x)) * smoothstep(uFront.x, uFront.x + .22, x) * smoothstep(0., .1, x) * (1. - smoothstep(.9, 1., x)); }
vec3 vibrate(float v, vec3 T, vec3 P, vec4 pl, float seed){
  float age = uT - (pl.x - uTb); if (age <= 0. || pl.z <= 0.) return vec3(0.);
  float d = (v - pl.y) / (uVib.x * (1. + 1.4 * age));
  float s = exp(-d * d) * sin(6.2831853 * uVib.y * (1. + .24 * (h11(seed * 5.3) - .5)) * age);
  float env = pl.z * exp(-age / uVib.z) / (1. + 1.4 * age);
  return normalize(cross(T, normalize(P - uCam))) * s * env;
}
void main(){
  float seg = float(gl_VertexID >> 1), side = float(gl_VertexID & 1) * 2. - 1.;
  float l = seg / NSEG, v = mix(aRng.x, aRng.y, l), mat = aMeta.w;
  vec3 T, P; vec2 td; float dep; vec2 ndc;
  if (mat == 1.) {
    // 环：aA 是圆心，aB = (半径, 起角, 止角)。每个顶点直接取真圆上的点和切线，相邻两段的端点完全重合，接缝不叠也不漏
    float ang = mix(aB.y, aB.z, l);
    P = aA + vec3(cos(ang), 0., sin(ang)) * aB.x; T = vec3(-sin(ang), 0., cos(ang));
    ndc = toNdc(P, dep);
    float d3; td = (toNdc(P + T * .01, d3) - ndc) * uRes;
  } else {
    T = normalize(aB - aA);
    P = mix(aA, aB, l) + vibrate(v, T, mix(aA, aB, l), aPluck, aMeta.y);
    ndc = toNdc(P, dep);
    float da, db; td = (toNdc(aB, db) - toNdc(aA, da)) * uRes;
  }
  td /= max(length(td), 1e-4); vec2 nrm = vec2(-td.y, td.x);
  vec3 V = normalize(uCam - P);
  vec3 Bw = cross(T, V); float bl = length(Bw); Bw = bl > 1e-5 ? Bw / bl : vec3(0., 1., 0.);
  float d2; vec2 nb = toNdc(P + Bw * .01, d2);
  vBw = Bw * (dot((nb - ndc) * uRes, nrm) >= 0. ? 1. : -1.);
  vVp = normalize(V - T * dot(T, V) + vec3(0., 1e-6, 0.));
  vT = T; vP = P;
  float pxPer = uProj.y * uRes.y * .5 / dep;
  float rpx = aMeta.z * pxPer, R = cocOf(dep);
  float h = sqrt(rpx * rpx + R * R), hh = max(h, .5);
  vBlur = smoothstep(.7, 2.6, R / max(rpx, .5));
  float geo = hh + 1.;
  gl_Position = vec4(ndc + nrm * side * geo * 2. / uRes, 0., 1.);
  vD = side * geo; vH = hh; vR = max(rpx, .5); vV = v; vMat = mat;
  vA = min(1., rpx / hh * mix(1., 1.2732, vBlur));
  vEm = pow(min(1., rpx / hh * 1.2732), .62);
  float f = fract(uT / uWave.x - aMeta.x * uWave.z) * uWave.x / uWave.y;
  vLx = f; vLg = mat == 1. ? 0. : gateOf(f) * (.74 + .26 * h11(aMeta.y * 7.1));
}`;

  const FS_PIECE = `#version 300 es
precision highp float;
in float vD; in float vH; in float vR; in float vBlur; in float vA; in float vEm; in float vV;
in vec3 vP; in vec3 vT; in vec3 vBw; in vec3 vVp;
flat in float vMat; flat in float vLx; flat in float vLg;
uniform vec3 uCam;
uniform vec3 uSunL, uSunC, uMoonL, uMoonC, uAmb;
uniform vec3 uInk, uZhu, uBrass; uniform float uOpac, uShin, uSheen, uSheenM, uRough;
uniform vec3 uEnvLo, uEnvHi, uEnvTop; uniform float uSoft;
uniform vec4 uLamp[${NLAMP}]; uniform vec3 uLampC; uniform int uLampN;
uniform vec2 uBand; uniform float uGlow; uniform vec3 uWarm;
out vec4 o;
float band(float dv){ float q = dv / (dv < 0. ? uBand.x : uBand.y); return exp(-q * q); }
float ggx(float nh, float a){ float a2 = a * a; float d = nh * nh * (a2 - 1.) + 1.; return a2 / (3.14159 * d * d); }
// 环里映出来的屋子：下半是被照亮的纸面，上半是屋里的空气，外加光源那一团
vec3 env(vec3 r){
  vec3 c = r.y < 0. ? mix(uEnvLo, uEnvLo * .55, clamp(-r.y * 1.4, 0., 1.)) : mix(uEnvHi, uEnvTop, smoothstep(0., .7, r.y));
  c += uSunC * uSoft * pow(max(dot(r, uSunL), 0.), 22.) + uMoonC * uSoft * 1.6 * pow(max(dot(r, uMoonL), 0.), 36.);
  return c;
}
void main(){
  float d = abs(vD);
  float box = clamp(vH + .5 - d, 0., 1.);
  float x = min(d / (vH + .5), 1.), disc = sqrt(1. - x * x);
  float prof = mix(box, disc, vBlur);
  vec3 V = normalize(uCam - vP);
  vec3 sunC = uSunC, moonC = uMoonC;
  vec3 c, em = vec3(0.); float op;
  if (vMat == 1.) {
    // 旧黄铜：管子截面上的法线
    float s = clamp(vD / mix(vR, vH + .5, vBlur), -1., 1.);
    vec3 N = normalize(vBw * s + vVp * sqrt(max(0., 1. - s * s)));
    float nv = max(dot(N, V), 0.);
    vec3 F = uBrass + (1. - uBrass) * pow(1. - nv, 5.) * .6;
    c = env(reflect(-V, N)) * F;
    float a = uRough * uRough;
    vec3 H = normalize(uSunL + V); c += sunC * F * ggx(max(dot(N, H), 0.), a) * max(dot(N, uSunL), 0.) * .25;
    H = normalize(uMoonL + V); c += moonC * F * ggx(max(dot(N, H), 0.), a * .8) * max(dot(N, uMoonL), 0.) * .3;
    for (int k = 0; k < ${NLAMP}; k++) {
      if (k >= uLampN) break;
      vec3 dl = uLamp[k].xyz - vP; float l2 = dot(dl, dl); vec3 L = dl * inversesqrt(l2); H = normalize(L + V);
      c += uLampC * uLamp[k].w * F * (ggx(max(dot(N, H), 0.), a) * .25 + .12) * max(dot(N, L), 0.) / (l2 + .03);
    }
    c += uBrass * uAmb * .2 * (.6 + .4 * N.y);
    op = 1.;
  } else {
    // 丝弦：顺着纤维的漫反射和丝光（Kajiya-Kay）
    vec3 alb = vMat == 2. ? uZhu : uInk;
    float tl = dot(vT, uSunL), tm = dot(vT, uMoonL);
    float ks = sqrt(max(0., 1. - tl * tl)), km = sqrt(max(0., 1. - tm * tm));
    float hs = dot(vT, normalize(uSunL + V)), hm = dot(vT, normalize(uMoonL + V));
    float ss = pow(sqrt(max(0., 1. - hs * hs)), uShin), sm = pow(sqrt(max(0., 1. - hm * hm)), uShin * .6);
    vec3 sheen = mix(vec3(1.), clamp(alb * 5., 0., 1.), vMat == 2. ? .7 : .3);
    c = alb * (sunC * ks * .85 + moonC * km + uAmb) + sheen * (uSheen * sunC * ss + uSheenM * moonC * sm);
    op = uOpac;
    if (uGlow > .001 && vLg > 0.) em = uWarm * (vMat == 2. ? vec3(1., .62, .5) : vec3(1.)) * vLg * band(vV - vLx) * uGlow * vEm * prof;
  }
  float a = vA * prof * op;
  o = vec4(c * a + em, a);
}`;

  // 泛光：亮过阈值的部分才溢出来
  const FS_PRE = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uPx; uniform vec2 uThr; out vec4 o;
vec3 pick(vec2 uv){ vec3 c = texture(uTex, uv).rgb; float l = max(c.r, max(c.g, c.b)); return c * smoothstep(uThr.x, uThr.x + uThr.y, l); }
void main(){ vec2 uv = gl_FragCoord.xy * uPx; vec2 d = uPx * .5;
  o = vec4((pick(uv + vec2(-d.x, -d.y)) + pick(uv + vec2(d.x, -d.y)) + pick(uv + vec2(-d.x, d.y)) + pick(uv + vec2(d.x, d.y))) * .25, 1.); }`;
  const FS_DOWN = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uPx; out vec4 o;
void main(){ vec2 uv = gl_FragCoord.xy * uPx; vec2 d = uPx * .5;
  vec3 a = texture(uTex, uv + d * vec2(-2., -2.)).rgb, b = texture(uTex, uv + d * vec2(0., -2.)).rgb, c = texture(uTex, uv + d * vec2(2., -2.)).rgb;
  vec3 e = texture(uTex, uv + d * vec2(-2., 0.)).rgb, f = texture(uTex, uv).rgb, g = texture(uTex, uv + d * vec2(2., 0.)).rgb;
  vec3 h = texture(uTex, uv + d * vec2(-2., 2.)).rgb, i = texture(uTex, uv + d * vec2(0., 2.)).rgb, j = texture(uTex, uv + d * vec2(2., 2.)).rgb;
  vec3 k = texture(uTex, uv + d * vec2(-1., -1.)).rgb, l = texture(uTex, uv + d * vec2(1., -1.)).rgb, m = texture(uTex, uv + d * vec2(-1., 1.)).rgb, n = texture(uTex, uv + d * vec2(1., 1.)).rgb;
  o = vec4((k + l + m + n) * .125 + (a + c + h + j) * .03125 + (b + e + g + i) * .0625 + f * .125, 1.); }`;
  const FS_UP = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uPx; uniform float uK; out vec4 o;
void main(){ vec2 uv = gl_FragCoord.xy * uPx; vec2 d = uPx;
  vec3 s = texture(uTex, uv + vec2(-d.x, -d.y)).rgb + texture(uTex, uv + vec2(d.x, -d.y)).rgb + texture(uTex, uv + vec2(-d.x, d.y)).rgb + texture(uTex, uv + vec2(d.x, d.y)).rgb
         + 2. * (texture(uTex, uv + vec2(-d.x, 0.)).rgb + texture(uTex, uv + vec2(d.x, 0.)).rgb + texture(uTex, uv + vec2(0., -d.y)).rgb + texture(uTex, uv + vec2(0., d.y)).rgb)
         + 4. * texture(uTex, uv).rgb;
  o = vec4(s * (uK / 16.), 1.); }`;
  // 出画：曝光 → 中性色调映射（亮部不偏色、不发灰）→ sRGB → 一点颗粒 + 抖动
  const FS_OUT = `#version 300 es
precision highp float;
uniform sampler2D uScene, uBloom; uniform vec2 uRes; uniform float uBloomK, uVig, uGrain, uSeed, uExpo; uniform vec3 uZoom;
out vec4 o;
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 neutral(vec3 c){
  float x = min(c.r, min(c.g, c.b)), off = x < .08 ? x - 6.25 * x * x : .04; c -= off;
  float peak = max(c.r, max(c.g, c.b)); const float S = .76, D = .24;
  if (peak < S) return c;
  float np = 1. - D * D / (peak + D - S); c *= np / peak;
  float g = 1. - 1. / (.15 * (peak - np) + 1.);
  return mix(c, vec3(np), g);
}
vec3 enc(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)); }
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  uv = uZoom.xy + (uv - uZoom.xy) / uZoom.z;
  vec3 c = texture(uScene, uv).rgb + texture(uBloom, uv).rgb * uBloomK;
  vec2 q = (uv - .5) * vec2(1.1, 1.); c *= 1. - uVig * smoothstep(.3, 1.05, length(q) * 1.36);
  c = enc(clamp(neutral(max(c * uExpo, 0.)), 0., 1.));
  float n1 = hash(gl_FragCoord.xy + uSeed), n2 = hash(gl_FragCoord.xy * 1.37 + 17.3 + uSeed);
  c += (n1 - .5) * uGrain;
  c += (n1 + n2 - 1.) / 255.;
  o = vec4(c, 1.);
}`;

  // ═════════════════════════ 换场的编排 ═════════════════════════
  // 每条轨的值 0＝白天、1＝夜里；[延迟, 时长]，单位秒。入夜和天亮各排各的，不是倒放
  const TL = {
    dusk: { len: 4.6, sun: [0, 3.1], sky: [.4, 2.9], twist: [.25, 3.3], focus: [.8, 2.6], moon: [1.9, 1.9], push: [0, 4.6], lamp: [1.35, 2.7] },
    dawn: { len: 4.4, sun: [.4, 3.7], sky: [.2, 3.0], twist: [.15, 3.2], focus: [.5, 2.7], moon: [0, 1.1], push: [0, 4.2], lamp: [.05, 1.9] },
  };
  const TRACKS = ['sun', 'sky', 'twist', 'focus', 'moon', 'push'];
  const sstep = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

  /** 一条可以半路折返的轨：从当前位置和当前速度出发的三次 Hermite，落点速度为零 */
  class Track {
    constructor(x) { this.x = x; this.v = 0; this.x0 = x; this.v0 = 0; this.x1 = x; this.t0 = 0; this.d = 1; this.on = false; }
    go(target, now, delay, dur) {
      const moving = this.on && now >= this.t0 && Math.abs(this.x1 - this.x) > 1e-4;
      if (!moving && Math.abs(target - this.x) < 1e-5) { this.x1 = target; this.on = false; this.v = 0; return; }
      this.x0 = this.x; this.v0 = moving ? this.v : 0; this.x1 = target;
      this.t0 = now + (moving ? 0 : delay);
      this.d = dur * clamp(Math.abs(target - this.x) * 1.15, .35, 1);
      this.on = true;
    }
    step(now) {
      if (!this.on) return;
      const s = (now - this.t0) / this.d;
      if (s <= 0) return;
      if (s >= 1) { this.x = this.x1; this.v = 0; this.on = false; return; }
      const s2 = s * s, s3 = s2 * s, m0 = this.v0 * this.d;
      this.x = (2 * s3 - 3 * s2 + 1) * this.x0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * this.x1;
      this.v = ((6 * s2 - 6 * s) * this.x0 + (3 * s2 - 4 * s + 1) * m0 + (-6 * s2 + 6 * s) * this.x1) / this.d;
    }
    snap(x) { this.x = this.x0 = this.x1 = x; this.v = this.v0 = 0; this.on = false; }
  }

  // ═════════════════════════ 调色（线性光） ═════════════════════════
  // 取自月桥标：象牙纸面、暖墨的弦与夜色、一点朱
  const STOPS = [0, .3, .55, .78, 1];
  const PAL = {
    alb: hex('#EEE8DE'),
    ink: hex('#211D19'), zhu: hex('#B23E27'), brass: [.7, .5, .26],
    warm: [1, .79, .55],
    // 环境光（照到底面的天光 / 屋里的回光）
    amb: {
      dusk: [[.55, .53, .495], [.4, .365, .355], [.11, .096, .118], [.028, .025, .033], [.0042, .0039, .0036]],
      dawn: [[.55, .53, .495], [.44, .41, .39], [.13, .115, .13], [.028, .028, .038], [.0042, .0039, .0036]],
    },
    // 远处的底面化进的那层空气
    haze: {
      dusk: [[.7, .665, .615], [.66, .56, .49], [.22, .16, .165], [.045, .038, .046], [.0062, .0056, .0051]],
      dawn: [[.7, .665, .615], [.73, .65, .59], [.35, .29, .31], [.045, .046, .062], [.0062, .0056, .0051]],
    },
    // 太阳的颜色跟着仰角走（度）
    sunEl: [-2, 3, 9, 18, 30],
    sunCol: [[1, .36, .16], [1, .52, .27], [1, .72, .5], [1, .88, .76], [1, .955, .9]],
    moon: [.66, .71, .8],
  };

  // ═════════════════════════ 引擎 ═════════════════════════
  class Xiandu {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.opts = Object.assign({ phone: false, preserve: false, budget: 3.4e6 }, opts);
      const gl = (this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!this.opts.preserve }));
      if (!gl) throw new Error('没有 WebGL2');
      this.hdr = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
      // 可调的量都在这里（样稿页的 ?p= 可以覆盖）
      this.P = {
        n0: 84, pieces: 6, ringSeg: 120, shadowRingSeg: 64, zhu: [0],
        R: 1, rt: .022, rad: .0026, radZhu: .0036, opac: .8,
        twistDay: 146, twistNight: 162, twistBreath: 2.5, spin: 900, sink: .55,
        // 镜头：横屏 / 竖屏各一套，按宽高比混。shift 是移轴（器物在画面里的位置，不让镜头歪着看）
        L: { fov: 15, dist: 19, el: 12, az: -6, tgt: [0, 1.5, 0], shift: [.3, .03], H: 3 },
        Pp: { fov: 25, dist: 16, el: 16, az: -6, tgt: [0, 1.7, 0], shift: [0, -.02], H: 3.4 },
        parAz: 2.2, parEl: 1.1, sway: .5,
        // 光：白天的太阳、黄昏落下去的位置、黎明升起的位置（方位 / 仰角，度）；竖屏的影子更朝镜头
        sunL: { az: 116, el: 33, dusk: [101, -3], dawn: [258, -3] },
        sunP: { az: 146, el: 36, dusk: [128, -3], dawn: [282, -3] },
        moonL: { az: -128, el: 44 }, moonP: { az: -150, el: 46 },
        sunK: 1.32, moonK: .05, tanSun: .022, tanMoon: .012,
        pool: 5.6, poolMin: .56, fogA: 22, fogK: .03,
        focusPull: .35, cocDay: 44, cocNight: 60, cocMax: 34,
        shin: 22, sheen: .3, sheenM: 6, rough: .22, soft: .7,
        wavePeriod: 24, waveTravel: 24, waveStag: 1, bandBack: .07, bandHead: .03, bandK: .62, lampK: .05,
        bloomDay: .2, bloomNight: .55, vig: .22, grainDay: .014, grainNight: .01, expo: 1,
        vibWidth: .04, vibHz: 3.4, vibDecay: .6, vibAmp: .02,
      };
      this.hostFps = Infinity; this.zoom = null; this.boot = false; this.paused = false; this._drawn = false;
      this.t = 0; this.slow = 1; this.running = false; this.fps = 60; this._dtAvg = 16.7; this.scale = 1;
      this.tr = {}; for (const k of TRACKS) this.tr[k] = new Track(0);
      this.dirMix = new Track(0);               // 0＝黄昏那一程的天色与日路，1＝黎明那一程
      this.theme = 'light'; this.mode = 'theme';
      this.la = new Track(-.3); this.lb = new Track(-.1);   // 亮着的那一段：la 熄灭的前沿，lb 点亮的前沿（都从下往上走）
      this.ptr = { x: 0, y: 0, tx: 0, ty: 0 };
      this.tw = { x: 0, v: 0 };
      this.scrub = null; this.hours = null;
      this._ev = {}; this._lum = null;
      this.reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      this._initGL(); this._build();
      this._gustAt = 5;
      this._loop = this._loop.bind(this);
      this._vis = () => { if (document.hidden) { cancelAnimationFrame(this._raf); this._raf = 0; } else if (this.running && !this._raf && !this.paused) { this._last = 0; this._raf = requestAnimationFrame(this._loop); } };
      document.addEventListener('visibilitychange', this._vis);
      this.resize();
    }
    on(ev, fn) { (this._ev[ev] || (this._ev[ev] = [])).push(fn); }
    _emit(ev, a) { for (const f of this._ev[ev] || []) f(a); }
    get duskLen() { return TL.dusk.len; }
    get dawnLen() { return TL.dawn.len; }

    // ───────── GL ─────────
    _prog(vs, fs) {
      const gl = this.gl, mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => (i + 1) + ': ' + l).join('\n')); return s; };
      const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); const name = info.name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, info.name); }
      return { p, u };
    }
    _initGL() {
      const gl = this.gl;
      this.pFloor = this._prog(VS_FULL, FS_FLOOR); this.pShadow = this._prog(VS_SHADOW, FS_SHADOW); this.pPiece = this._prog(VS_PIECE, FS_PIECE);
      this.pPre = this._prog(VS_FULL, FS_PRE); this.pDown = this._prog(VS_FULL, FS_DOWN); this.pUp = this._prog(VS_FULL, FS_UP); this.pOut = this._prog(VS_FULL, FS_OUT);
      this.vaoFull = gl.createVertexArray();
      const attrs = (buf, stride, list) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); for (const [loc, n, off] of list) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride * 4, off * 4); gl.vertexAttribDivisor(loc, 1); } };
      this.vaoPiece = gl.createVertexArray(); gl.bindVertexArray(this.vaoPiece);
      this.bufPiece = gl.createBuffer(); attrs(this.bufPiece, 18, [[0, 3, 0], [1, 3, 3], [2, 4, 6], [3, 4, 10], [4, 4, 14]]);
      this.vaoShadow = gl.createVertexArray(); gl.bindVertexArray(this.vaoShadow);
      this.bufShadow = gl.createBuffer(); attrs(this.bufShadow, 10, [[0, 3, 0], [1, 3, 3], [2, 4, 6]]);
      gl.bindVertexArray(null);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    }
    _target(w, h, hdr) {
      const gl = this.gl, tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (hdr && this.hdr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fb, w, h };
    }
    _freeTargets() { const gl = this.gl; for (const t of [this.scene, this.mask, ...(this.blooms || [])]) if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); } this.scene = this.mask = null; this.blooms = []; }
    resize() {
      const c = this.canvas, r = c.getBoundingClientRect();
      const cw = Math.max(1, r.width / (this._cssScale || 1)), ch = Math.max(1, r.height / (this._cssScale || 1));
      const lw = c.clientWidth || cw, lh = c.clientHeight || ch;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      let k = dpr * this.scale; const px = lw * lh * k * k; if (px > this.opts.budget) k *= Math.sqrt(this.opts.budget / px);
      const W = Math.max(2, Math.round(lw * k)), H = Math.max(2, Math.round(lh * k));
      this.cssW = lw; this.cssH = lh; this.k = k;
      if (W === this.W && H === this.H) return;
      this.W = W; this.H = H; c.width = W; c.height = H;
      this._freeTargets();
      this.scene = this._target(W, H, true);
      this.mask = this._target(W, H, false);
      this.blooms = []; let bw = W, bh = H;
      for (let i = 0; i < 6; i++) { bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); this.blooms.push(this._target(bw, bh, true)); }
      if (this._ready) this.render(0);
    }

    // ───────── 器物 ─────────
    _build() {
      const gl = this.gl, P = this.P;
      const N = (this.N = P.n0), SP = P.pieces, M = P.ringSeg, MS = P.shadowRingSeg;
      this.nPiece = N * SP + 2 * M; this.nShadow = N;
      this.ends = new Float32Array(N * 6);
      this.meta = new Float32Array(N * 4); this.pluck = new Float32Array(N * 4); this._cool = new Float32Array(N);
      this.raw = new Float32Array(this.nPiece * 18); this.inst = new Float32Array(this.nPiece * 18);
      this.keys = new Float32Array(this.nPiece); this.order = new Uint16Array(this.nPiece);
      this.shad = new Float32Array(this.nShadow * 10);
      this.lamps = new Float32Array(NLAMP * 4);
      let seed = 7;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const zhu = new Set(P.zhu);
      for (let i = 0; i < N; i++) {
        const j = i * 4, z = zhu.has(i);
        this.meta[j] = i / N; this.meta[j + 1] = rnd(); this.meta[j + 2] = z ? P.radZhu : P.rad * (.92 + .16 * rnd()); this.meta[j + 3] = z ? 2 : 0;
        this.pluck[j] = -1e6;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPiece); gl.bufferData(gl.ARRAY_BUFFER, this.inst, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufShadow); gl.bufferData(gl.ARRAY_BUFFER, this.shad, gl.DYNAMIC_DRAW);
      this._ready = true;
    }
    /** 按当前时刻摆好每根弦、每段环，排好远近，填两张实例表 */
    _layout(S) {
      const P = this.P, N = this.N, SP = P.pieces, M = P.ringSeg, MS = P.shadowRingSeg, e = this.ends, R = P.R, rt = P.rt;
      const phi = S.twist * RAD, y1 = rt, y2 = rt + S.Hc;
      for (let i = 0; i < N; i++) {
        const th = TAU * i / N + S.spin, a0 = th - phi / 2, a1 = th + phi / 2, j = i * 6;
        e[j] = R * Math.cos(a0); e[j + 1] = y1; e[j + 2] = R * Math.sin(a0);
        e[j + 3] = R * Math.cos(a1); e[j + 4] = y2; e[j + 5] = R * Math.sin(a1);
      }
      const raw = this.raw, keys = this.keys, cam = S.cam, f = S.fwd;
      let n = 0;
      const put = (ax, ay, az, bx, by, bz, m0, m1, m2, m3, v0, v1, pk, key) => {
        const o = n * 18;
        raw[o] = ax; raw[o + 1] = ay; raw[o + 2] = az; raw[o + 3] = bx; raw[o + 4] = by; raw[o + 5] = bz;
        raw[o + 6] = m0; raw[o + 7] = m1; raw[o + 8] = m2; raw[o + 9] = m3;
        raw[o + 10] = v0; raw[o + 11] = v1; raw[o + 12] = 0; raw[o + 13] = 0;
        if (pk >= 0) { raw[o + 14] = this.pluck[pk]; raw[o + 15] = this.pluck[pk + 1]; raw[o + 16] = this.pluck[pk + 2]; raw[o + 17] = this.pluck[pk + 3]; }
        else { raw[o + 14] = -1e6; raw[o + 15] = 0; raw[o + 16] = 0; raw[o + 17] = 0; }
        keys[n] = key != null ? key : ((ax + bx) * .5 - cam[0]) * f[0] + ((ay + by) * .5 - cam[1]) * f[1] + ((az + bz) * .5 - cam[2]) * f[2];
        n++;
      };
      for (let i = 0; i < N; i++) {
        const j = i * 6, mj = i * 4;
        // 弦从环的管子里穿出来：两头各收进一个管半径，不压在铜环上（否则后半圈环上会被画出一排墨点）
        const L = Math.hypot(e[j + 3] - e[j], e[j + 4] - e[j + 1], e[j + 5] - e[j + 2]), c = Math.min(.2, rt * 1.2 / L);
        for (let k = 0; k < SP; k++) {
          const u0 = lerp(c, 1 - c, k / SP), u1 = lerp(c, 1 - c, (k + 1) / SP);
          put(lerp(e[j], e[j + 3], u0), lerp(e[j + 1], e[j + 4], u0), lerp(e[j + 2], e[j + 5], u0), lerp(e[j], e[j + 3], u1), lerp(e[j + 1], e[j + 4], u1), lerp(e[j + 2], e[j + 5], u1),
            this.meta[mj], this.meta[mj + 1], this.meta[mj + 2], this.meta[mj + 3], u0, u1, mj);
        }
      }
      for (const y of [y1, y2]) for (let m = 0; m < M; m++) {
        const a = TAU * m / M, b = TAU * (m + 1) / M, c = (a + b) / 2;
        const key = (R * Math.cos(c) - cam[0]) * f[0] + (y - cam[1]) * f[1] + (R * Math.sin(c) - cam[2]) * f[2];
        put(0, y, 0, R, a, b, 0, 0, rt, 1, 0, 1, -1, key);
      }
      // 远的先画
      const ord = this.order; for (let i = 0; i < n; i++) ord[i] = i;
      ord.sort((a, b) => keys[b] - keys[a]);
      const inst = this.inst; for (let i = 0; i < n; i++) inst.set(raw.subarray(ord[i] * 18, ord[i] * 18 + 18), i * 18);
      // 投影用的：整根弦（环的影子在底面里按圆算）
      const sh = this.shad; let s = 0;
      const sput = (ax, ay, az, bx, by, bz, r, op, str) => { const o = s * 10; sh[o] = ax; sh[o + 1] = ay; sh[o + 2] = az; sh[o + 3] = bx; sh[o + 4] = by; sh[o + 5] = bz; sh[o + 6] = r; sh[o + 7] = op; sh[o + 8] = str || 0; sh[o + 9] = 0; s++; };
      for (let i = 0; i < N; i++) { const j = i * 6; sput(e[j], e[j + 1], e[j + 2], e[j + 3], e[j + 4], e[j + 5], this.meta[i * 4 + 2], P.opac * .9, 1); }
      // 夜里弦上那圈光：挑 12 根弦，算它们此刻亮着的那一小段在哪，当成照向底面和铜环的点光
      const lp = this.lamps, K = NLAMP; let nl = 0;
      if (S.glow > .001) {
        const W = P.wavePeriod, Tr = P.waveTravel;
        for (let k = 0; k < K; k++) {
          const i = Math.round(k * N / K) % N, j = i * 6, u = this.meta[i * 4];
          const x = fract(S.T / W - u * P.waveStag) * W / Tr;
          const g = (1 - smooth(this.lb.x - .22, this.lb.x, x)) * smooth(this.la.x, this.la.x + .22, x) * smooth(0, .1, x) * (1 - smooth(.9, 1, x));
          lp[nl * 4] = lerp(e[j], e[j + 3], x); lp[nl * 4 + 1] = lerp(e[j + 1], e[j + 4], x); lp[nl * 4 + 2] = lerp(e[j + 2], e[j + 5], x); lp[nl * 4 + 3] = g;
          nl++;
        }
      }
      this.nLamp = nl;
    }

    // ───────── 主题 / 换场 ─────────
    setTheme(theme, o = {}) {
      const dark = theme === 'dark'; this.theme = dark ? 'dark' : 'light'; this.mode = 'theme'; this.scrub = null; this.hours = null;
      const now = this.t, tgt = dark ? 1 : 0;
      if (o.instant || this.reduce) {
        for (const k of TRACKS) this.tr[k].snap(tgt);
        this.dirMix.snap(dark ? 0 : 1); this.tw.x = tgt; this.tw.v = 0;
        this.la.snap(-.3); this.lb.snap(dark ? 1.3 : -.1);
        return;
      }
      const tl = dark ? TL.dusk : TL.dawn;
      const fresh = TRACKS.every((k) => !this.tr[k].on);
      for (const k of TRACKS) this.tr[k].go(tgt, now, tl[k][0], tl[k][1]);
      if (fresh && (this.tr.sky.x < .02 || this.tr.sky.x > .98)) this.dirMix.snap(dark ? 0 : 1); else this.dirMix.go(dark ? 0 : 1, now, 0, 1.2);
      if (dark) {
        if (this.la.x >= this.lb.x - .01) { this.la.snap(-.3); this.lb.snap(-.1); }
        this.la.go(-.3, now, 0, .9); this.lb.go(1.3, now, fresh ? tl.lamp[0] : .3, tl.lamp[1]);
      } else { this.lb.snap(this.lb.x); this.la.go(1.3, now, tl.lamp[0], tl.lamp[1]); }
    }
    _clean(dir, tau) {
      const tl = TL[dir], dusk = dir === 'dusk';
      for (const k of TRACKS) { const p = sstep((tau - tl[k][0]) / tl[k][1]); this.tr[k].snap(dusk ? p : 1 - p); }
      this.dirMix.snap(dusk ? 0 : 1); this.tw.x = this.tr.twist.x; this.tw.v = 0;
      const lp = sstep((tau - tl.lamp[0]) / tl.lamp[1]);
      if (dusk) { this.la.snap(-.3); this.lb.snap(lerp(-.1, 1.3, lp)); } else { this.lb.snap(1.3); this.la.snap(lerp(-.3, 1.3, lp)); }
    }
    /** 逐帧：dir = 'dusk' | 'dawn'，tau 秒；null 退出 */
    setScrub(dir, tau) {
      if (!dir) { if (this.scrub) { const d = this.scrub.dir === 'dusk', half = this._scrubTau > TL[this.scrub.dir].len * .5; this.scrub = null; this.setTheme(d === half ? 'dark' : 'light', { instant: true }); } return; }
      if (!this.scrub || this.scrub.dir !== dir) this.scrub = { dir, base: Math.floor(this.t) };
      this._scrubTau = tau; this.mode = 'theme'; this.hours = null;
      this._clean(dir, tau);
      this.t = this.scrub.base + tau;
      const half = tau > TL[dir].len * .5; this.theme = (dir === 'dusk') === half ? 'dark' : 'light';
      if (!this.running) this.render(0);
    }
    /** 天色停在昼夜之间（宿主「跟着时间变化」）：t 0 昼 … 1 夜；up = 入夜那一程还是天亮那一程 */
    setSky(t, up) {
      this.mode = 'time'; this.scrub = null; this.hours = null;
      const dir = up ? 'dusk' : 'dawn', tl = TL[dir];
      const q = up ? t : 1 - t, mid = tl.sky[0] + tl.sky[1] / 2;
      this._clean(dir, q < .5 ? q * 2 * mid : mid + (q - .5) * 2 * (tl.len - mid));
      this.theme = t > .5 ? 'dark' : 'light';
    }
    /** 跟着钟点走：h = 0..24 */
    setHours(h) {
      this.mode = 'time'; this.scrub = null; this.hours = h;
      const pm = h >= 12, night = pm ? smooth(17.1, 19.3, h) : 1 - smooth(5.1, 7.3, h);
      const dir = pm ? 'dusk' : 'dawn';
      this._clean(dir, (pm ? night : 1 - night) * TL[dir].len);
      this.theme = night > .5 ? 'dark' : 'light';
    }
    leaveTime(theme) { this.setTheme(theme, { instant: true }); }
    setSlow(k) { this.slow = k || 1; }
    setPointer(x, y) { this.ptr.tx = x; this.ptr.ty = y; }

    // ───────── 拨弦 ─────────
    _scr(S, x, y, z) {   // 世界 → 画布 CSS 像素
      const V = S.view, c = S.cam, dx = x - c[0], dy = y - c[1], dz = z - c[2];
      const qx = V[0] * dx + V[3] * dy + V[6] * dz, qy = V[1] * dx + V[4] * dy + V[7] * dz, d = -(V[2] * dx + V[5] * dy + V[8] * dz);
      return [((qx / d) * S.proj[0] + S.shift[0] + 1) * .5 * this.cssW, (1 - ((qy / d) * S.proj[1] + S.shift[1])) * .5 * this.cssH, d];
    }
    /** 指针从 (x0,y0) 划到 (x1,y1)（画布 CSS 像素），划过的前排弦各被拨一下 */
    strum(x0, y0, x1, y1, speed) {
      const S = this._S; if (!S) return 0;
      const P = this.P, e = this.ends, amp = P.vibAmp * clamp(speed / 1400, .3, 1);
      const px = x1 - x0, py = y1 - y0; if (px * px + py * py < .25) return 0;
      let hits = 0;
      for (let i = 0; i < this.N; i++) {
        if (this.t - this._cool[i] < .5) continue;
        const j = i * 6, a = this._scr(S, e[j], e[j + 1], e[j + 2]), b = this._scr(S, e[j + 3], e[j + 4], e[j + 5]);
        const rx = b[0] - a[0], ry = b[1] - a[1], den = px * ry - py * rx;
        if (Math.abs(den) < 1e-6) continue;
        const tt = ((a[0] - x0) * ry - (a[1] - y0) * rx) / den, ss = ((a[0] - x0) * py - (a[1] - y0) * px) / den;
        if (tt < 0 || tt > 1 || ss < 0 || ss > 1) continue;
        const w = (ss / b[2]) / ((1 - ss) / a[2] + ss / b[2]), depth = lerp(a[2], b[2], w);
        if (depth > S.objD || w < .04 || w > .96) continue;          // 只有朝着镜头的那一排够得着
        const k = i * 4;
        this.pluck[k] = this.t; this.pluck[k + 1] = w; this.pluck[k + 2] = amp; this.pluck[k + 3] = 1;
        this._cool[i] = this.t; hits++;
      }
      return hits;
    }
    /** 一阵风：一小片弦依次轻轻颤过去 */
    _gust() {
      const N = this.N, P = this.P, start = Math.random() * N | 0, span = (N * (.12 + Math.random() * .16)) | 0, dur = 1.1 + Math.random() * 1.1, dirn = Math.random() < .5 ? 1 : -1;
      const amp = P.vibAmp * (.35 + Math.random() * .25), v0 = .35 + Math.random() * .3;
      for (let s = 0; s < span; s++) {
        const i = ((start + dirn * s) % N + N) % N, k = i * 4;
        if (this.t - this._cool[i] < 1.2) continue;
        const env = Math.sin(Math.PI * s / span);
        this.pluck[k] = this.t + dur * s / span; this.pluck[k + 1] = clamp(v0 + (Math.random() - .5) * .08, .1, .9); this.pluck[k + 2] = amp * env; this.pluck[k + 3] = 0;
      }
    }

    // ───────── 每帧 ─────────
    start() { if (this.running) return; this.running = true; this._last = 0; if (!document.hidden) this._raf = requestAnimationFrame(this._loop); }
    stop() { this.running = false; cancelAnimationFrame(this._raf); this._raf = 0; }
    destroy() { this.stop(); document.removeEventListener('visibilitychange', this._vis); this._freeTargets(); }
    // 宿主给 fps ≤ 1（主页被盖住）：整个帧循环停下、时钟不走，画布留着最后一帧；露面时当场同步补画一帧（同一任务里也分给玻璃）再接着跑。
    // 原来只是把帧间隔拉到 1 秒，RAF 照样每个 vsync 进来一次。同 moondust.js 的 setFps
    setPaused(p) {
      p = !!p; if (p === this.paused) return;
      this.paused = p;
      if (!this.running) return;
      if (p) { if (this._drawn) { cancelAnimationFrame(this._raf); this._raf = 0; } return; }   // 还没画出第一帧：排着的那一帧照画（画完不再续）
      cancelAnimationFrame(this._raf); this._raf = 0;
      if (document.hidden) return;                       // 回到前台时 _vis 接上
      // 和切回前台同一个做法：_last 清零，这一帧按 16.7ms 走。补画完再清一次：这一帧拿的是 performance.now()，
      // 嵌在主页里时它和 RAF 时间戳差几百毫秒，留着的话下一个 RAF 一减，时间会一下跳 0.1 秒（偏快）或停画几百毫秒（偏慢）
      this._last = 0; this._loop(performance.now()); this._last = 0;
    }
    _loop(ts) {
      this._raf = 0; if (!this.running) return;
      if (!this.paused) this._raf = requestAnimationFrame(this._loop);
      const cap = this.boot ? 240 : this.hostFps;
      if (this._last && ts - this._last < 1000 / cap - 3) return;
      const raw = this._last ? Math.min(100, ts - this._last) : 16.7; this._last = ts;
      this._dtAvg += (raw - this._dtAvg) * .05; this.fps = 1000 / this._dtAvg;
      this._slowN = raw > 24 ? (this._slowN || 0) + 1 : Math.max(0, (this._slowN || 0) - 2);
      if (this._slowN > 50 && this.scale > .56) { this.scale = Math.max(.55, this.scale * .85); this._slowN = 0; this.resize(); }
      if (this.beforeFrame) this.beforeFrame();
      this.render(raw / 1000); this._drawn = true;
      if (this.afterFrame) this.afterFrame();
    }
    /** 当前这一刻的所有量 */
    _state(dt) {
      const P = this.P, tr = this.tr, t = this.t;
      if (!this.scrub && this.mode !== 'time') { for (const k of TRACKS) tr[k].step(t); this.dirMix.step(t); this.la.step(t); this.lb.step(t); }
      const sun = tr.sun.x, sky = tr.sky.x, moon = tr.moon.x, foc = tr.focus.x, push = tr.push.x, dm = this.dirMix.x;
      // 拧：轨给出目标，再过一只略欠阻尼的弹簧——到位后有一下很小的回弹
      if (this.scrub || this.mode === 'time' || dt <= 0) { this.tw.x = tr.twist.x; this.tw.v = 0; }
      else { const w = 6.2, z = .62; const h = Math.min(dt, .05); for (let i = 0; i < 2; i++) { const acc = w * w * (tr.twist.x - this.tw.x) - 2 * z * w * this.tw.v; this.tw.v += acc * h / 2; this.tw.x += this.tw.v * h / 2; } }
      const tws = this.tw.x, twE = tws * tws * (3 - 2 * tws);
      const aspect = this.W / this.H, port = 1 - smooth(.78, 1.25, aspect);
      const C = blendObj(P.L, P.Pp, port);
      const S = { port, aspect };
      S.twist = lerp(P.twistDay, -P.twistNight, twE) + P.twistBreath * Math.sin(t * TAU / 53) * (this.reduce ? 0 : 1) * (1 - 2 * twE);
      S.spin = t * TAU / P.spin;
      // 弦长不变：拧得越少，上环被拉得越高（只取一部分，免得构图跳）
      const chord = (deg) => 2 * P.R * Math.sin(Math.abs(deg) * RAD / 2);
      const Ls2 = C.H * C.H + chord(P.twistDay) ** 2;
      S.Hc = lerp(C.H, Math.sqrt(Math.max(.1, Ls2 - chord(S.twist) ** 2)), P.sink);
      // 镜头：绕着器物转一点（指针 / 陀螺仪），一直盯着它；另有一点极慢的自己晃
      const p = this.ptr; if (dt > 0) { const k = 1 - Math.exp(-dt * 1.6); p.x += (p.tx - p.x) * k; p.y += (p.ty - p.y) * k; }
      const sw = this.reduce ? 0 : P.sway;
      const az = C.az + p.x * P.parAz + Math.sin(t * TAU / 61) * sw, el = C.el + p.y * P.parEl + Math.sin(t * TAU / 47 + 1.3) * sw * .5;
      const dist = C.dist * (1 - .035 * sstep(push)), tg = C.tgt;
      const ca = [Math.sin(az * RAD) * Math.cos(el * RAD), Math.sin(el * RAD), Math.cos(az * RAD) * Math.cos(el * RAD)];
      S.cam = [tg[0] + ca[0] * dist, tg[1] + ca[1] * dist, tg[2] + ca[2] * dist];
      const fw = nrm3([tg[0] - S.cam[0], tg[1] - S.cam[1], tg[2] - S.cam[2]]);
      const rx = nrm3([-fw[2], 0, fw[0]]);
      const uy = [rx[1] * fw[2] - rx[2] * fw[1], rx[2] * fw[0] - rx[0] * fw[2], rx[0] * fw[1] - rx[1] * fw[0]];
      S.fwd = fw;
      S.view = [rx[0], uy[0], -fw[0], rx[1], uy[1], -fw[1], rx[2], uy[2], -fw[2]];
      S.viewT = [rx[0], rx[1], rx[2], uy[0], uy[1], uy[2], -fw[0], -fw[1], -fw[2]];
      const fy = 1 / Math.tan(C.fov * RAD / 2);
      S.proj = [fy / aspect, fy]; S.shift = C.shift;
      S.objD = dist;
      S.focus = dist + P.focusPull * (sstep(foc) * 2 - 1) * .5 + (this.reduce ? 0 : .12 * Math.sin(t * TAU / 43));
      // 太阳：黄昏沿原来那边往下落（影子越拉越长），黎明从另一边升起、绕到白天的位置（影子绕底座扫半圈）
      const SL = blendObj({ az: P.sunL.az, el: P.sunL.el, dk: P.sunL.dusk, dw: P.sunL.dawn }, { az: P.sunP.az, el: P.sunP.el, dk: P.sunP.dusk, dw: P.sunP.dawn }, port);
      const end = [lerp(SL.dk[0], SL.dw[0], dm), lerp(SL.dk[1], SL.dw[1], dm)];
      const sAz = lerp(SL.az, end[0], dm > .5 ? Math.pow(sun, .85) : sun), sEl = lerp(SL.el, end[1], dm > .5 ? sun : Math.pow(sun, 1.35));
      S.sunEl = sEl;
      S.sunL = dirAE(sAz, Math.max(sEl, 1.2));
      // 太阳低了照到地上的光本来就斜、就弱；补一点，黄昏才有暖光和冷影，不是整屏发灰
      const sunI = P.sunK * smooth(-1.8, 6.5, sEl) * (1 - smooth(.62, .96, sky)) * (1 + 1.3 * smooth(26, 7, sEl));
      S.sunC = mul3(ramp(PAL.sunEl, PAL.sunCol, sEl), sunI);
      const ML = blendObj(P.moonL, P.moonP, port);
      S.moonL = dirAE(ML.az, ML.el);
      S.moonC = mul3(PAL.moon, P.moonK * sstep(moon));
      // 天光与空气
      S.amb = mix3(ramp(STOPS, PAL.amb.dusk, sky), ramp(STOPS, PAL.amb.dawn, sky), dm);
      S.haze = mix3(ramp(STOPS, PAL.haze.dusk, sky), ramp(STOPS, PAL.haze.dawn, sky), dm);
      // 铜环里映出来的屋子
      const floorLit = add3(mul3(S.sunC, Math.max(S.sunL[1], 0) * .85), add3(mul3(S.moonC, Math.max(S.moonL[1], 0)), S.amb));
      S.envLo = [PAL.alb[0] * floorLit[0], PAL.alb[1] * floorLit[1], PAL.alb[2] * floorLit[2]];
      S.envHi = mul3(S.haze, .5); S.envTop = mul3(S.amb, .35);      // 屋里上方是暗的：环的上沿映出一道暗线，金属才像金属
      S.cocK = lerp(P.cocDay, P.cocNight, smooth(.3, .9, sky));
      S.glow = smooth(.3, .82, sky);
      S.night = sky;
      S.bloomK = lerp(P.bloomDay, P.bloomNight, sky); S.grain = lerp(P.grainDay, P.grainNight, sky);
      return S;
    }
    render(dt) {
      const gl = this.gl, P = this.P;
      if (dt > 0 && !this.scrub) this.t += dt / this.slow;
      const sdt = this.scrub ? 0 : dt / this.slow;
      const S = (this._S = this._state(sdt));
      const dark = this._lum == null ? S.night > .5 : this._lum ? S.night > .44 : S.night > .56;
      if (dark !== this._lum) { this._lum = dark; this._emit('lum', dark ? 'dark' : 'light'); }
      if (!this.scrub && !this.reduce && this.t > this._gustAt) { this._gust(); this._gustAt = this.t + lerp(9, 16, Math.random()) * lerp(1, 1.6, S.night); }
      const span = P.wavePeriod * 300, tb = Math.floor(this.t / span) * span, T = this.t - tb;
      S.T = T;
      this._layout(S);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPiece); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.inst);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufShadow); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.shad);

      const W = this.W, H = this.H, hs = H / 1080;
      const cam = (u) => {
        gl.uniformMatrix3fv(u.uView, false, S.view); gl.uniform3fv(u.uCam, S.cam); gl.uniform2fv(u.uProj, S.proj); gl.uniform2fv(u.uShift, S.shift); gl.uniform2f(u.uRes, W, H);
        gl.uniform1f(u.uFocus, S.focus); gl.uniform1f(u.uCocK, S.cocK * hs); gl.uniform1f(u.uCocMax, P.cocMax * hs);
      };
      const lamps = (u) => { gl.uniform4fv(u.uLamp, this.lamps); gl.uniform3fv(u.uLampC, mul3(PAL.warm, P.lampK * S.glow)); gl.uniform1i(u.uLampN, this.nLamp); };

      // 1 影子：日光一层（R）、月光一层（G），相乘叠
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.mask.fb); gl.viewport(0, 0, W, H);
      gl.clearColor(1, 1, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
      let u = this.pShadow.u; gl.useProgram(this.pShadow.p); gl.bindVertexArray(this.vaoShadow); cam(u);
      const sunOn = S.sunC[0] > 1e-4, moonOn = S.moonC[0] > 1e-5;
      if (sunOn) { gl.colorMask(true, false, false, false); gl.uniform3fv(u.uL, S.sunL); gl.uniform1f(u.uTanA, P.tanSun * lerp(1, 1.6, smooth(20, 2, S.sunEl))); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (NSH + 1), this.nShadow); }
      if (moonOn) { gl.colorMask(false, true, false, false); gl.uniform3fv(u.uL, S.moonL); gl.uniform1f(u.uTanA, P.tanMoon); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (NSH + 1), this.nShadow); }
      gl.colorMask(true, true, true, true);

      // 2 底面
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.fb); gl.viewport(0, 0, W, H);
      u = this.pFloor.u; gl.useProgram(this.pFloor.p); gl.bindVertexArray(this.vaoFull);
      gl.uniformMatrix3fv(u.uViewT, false, S.viewT); gl.uniform3fv(u.uCam, S.cam); gl.uniform2fv(u.uProj, S.proj); gl.uniform2fv(u.uShift, S.shift); gl.uniform2f(u.uRes, W, H);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.mask.tex); gl.uniform1i(u.uMask, 0);
      gl.uniform3fv(u.uAlb, PAL.alb); gl.uniform3fv(u.uSunL, S.sunL); gl.uniform3fv(u.uSunC, S.sunC); gl.uniform3fv(u.uMoonL, S.moonL); gl.uniform3fv(u.uMoonC, S.moonC);
      gl.uniform3fv(u.uAmb, S.amb); gl.uniform3fv(u.uHaze, S.haze);
      gl.uniform4f(u.uPool, 0, 0, P.pool, P.poolMin); gl.uniform3f(u.uRing, P.R, P.rt, 0); gl.uniform2f(u.uFog, P.fogA, P.fogK);
      const tanS = P.tanSun * lerp(1, 1.6, smooth(20, 2, S.sunEl));
      gl.uniform2f(u.uRingY, P.rt, P.rt + S.Hc); gl.uniform2f(u.uTan, tanS, P.tanMoon); gl.uniform3fv(u.uFwd, S.fwd);
      gl.uniform1f(u.uFocus, S.focus); gl.uniform1f(u.uCocK, S.cocK * hs); gl.uniform1f(u.uCocMax, P.cocMax * hs);
      lamps(u);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // 3 器物
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      u = this.pPiece.u; gl.useProgram(this.pPiece.p); gl.bindVertexArray(this.vaoPiece); cam(u);
      gl.uniform1f(u.uT, T); gl.uniform1f(u.uTb, tb); gl.uniform2f(u.uFront, this.la.x, this.lb.x);
      gl.uniform4f(u.uWave, P.wavePeriod, P.waveTravel, P.waveStag, 0); gl.uniform4f(u.uVib, P.vibWidth, P.vibHz, P.vibDecay, 0);
      gl.uniform3fv(u.uSunL, S.sunL); gl.uniform3fv(u.uSunC, S.sunC); gl.uniform3fv(u.uMoonL, S.moonL); gl.uniform3fv(u.uMoonC, S.moonC); gl.uniform3fv(u.uAmb, S.amb);
      gl.uniform3fv(u.uInk, PAL.ink); gl.uniform3fv(u.uZhu, PAL.zhu); gl.uniform3fv(u.uBrass, PAL.brass);
      gl.uniform1f(u.uOpac, P.opac); gl.uniform1f(u.uShin, P.shin); gl.uniform1f(u.uSheen, P.sheen); gl.uniform1f(u.uSheenM, P.sheenM); gl.uniform1f(u.uRough, P.rough);
      gl.uniform3fv(u.uEnvLo, S.envLo); gl.uniform3fv(u.uEnvHi, S.envHi); gl.uniform3fv(u.uEnvTop, S.envTop); gl.uniform1f(u.uSoft, P.soft);
      lamps(u);
      gl.uniform2f(u.uBand, P.bandBack, P.bandHead); gl.uniform1f(u.uGlow, S.glow * P.bandK); gl.uniform3fv(u.uWarm, PAL.warm);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (NSEG + 1), this.nPiece);
      gl.disable(gl.BLEND); gl.bindVertexArray(this.vaoFull);

      // 4 泛光
      const B = this.blooms;
      u = this.pPre.u; gl.useProgram(this.pPre.p); gl.bindFramebuffer(gl.FRAMEBUFFER, B[0].fb); gl.viewport(0, 0, B[0].w, B[0].h);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.scene.tex); gl.uniform1i(u.uTex, 0); gl.uniform2f(u.uPx, 1 / B[0].w, 1 / B[0].h); gl.uniform2f(u.uThr, .95, .8);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      u = this.pDown.u; gl.useProgram(this.pDown.p); gl.uniform1i(u.uTex, 0);
      for (let i = 1; i < B.length; i++) { gl.bindFramebuffer(gl.FRAMEBUFFER, B[i].fb); gl.viewport(0, 0, B[i].w, B[i].h); gl.bindTexture(gl.TEXTURE_2D, B[i - 1].tex); gl.uniform2f(u.uPx, 1 / B[i].w, 1 / B[i].h); gl.drawArrays(gl.TRIANGLES, 0, 3); }
      u = this.pUp.u; gl.useProgram(this.pUp.p); gl.uniform1i(u.uTex, 0); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = B.length - 2; i >= 0; i--) { gl.bindFramebuffer(gl.FRAMEBUFFER, B[i].fb); gl.viewport(0, 0, B[i].w, B[i].h); gl.bindTexture(gl.TEXTURE_2D, B[i + 1].tex); gl.uniform2f(u.uPx, 1 / B[i].w, 1 / B[i].h); gl.uniform1f(u.uK, .9); gl.drawArrays(gl.TRIANGLES, 0, 3); }
      gl.disable(gl.BLEND);

      // 5 出画
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
      u = this.pOut.u; gl.useProgram(this.pOut.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.scene.tex); gl.uniform1i(u.uScene, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, B[0].tex); gl.uniform1i(u.uBloom, 1);
      gl.uniform2f(u.uRes, W, H); gl.uniform1f(u.uBloomK, S.bloomK / B.length * 2.2); gl.uniform1f(u.uVig, P.vig); gl.uniform1f(u.uGrain, S.grain); gl.uniform1f(u.uSeed, this.scrub ? 0 : (T * 60 % 97) | 0);
      gl.uniform1f(u.uExpo, P.expo); gl.uniform3fv(u.uZoom, this.zoom || [0, 0, 1]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE0);
    }
  }
  Xiandu.TL = TL;

  /* ═════════════════════════ 挂到页面上 ═════════════════════════ */
  const canvas = document.getElementById('canvas');
  const q = new URLSearchParams(location.search);
  const host = (() => { try { return parent !== window ? parent : null; } catch { return null; } })();
  let theme = q.get('theme');
  if (theme !== 'light' && theme !== 'dark') { try { theme = host && host.__wpTheme ? host.__wpTheme() : null; } catch { theme = null; } }
  if (theme !== 'light' && theme !== 'dark') theme = 'light';
  // 宿主开着「跟着时间变化」：第一帧就落在这会儿的天色上
  let sky0 = null;
  if (!q.has('theme')) { try { sky0 = host && host.__wpSky ? host.__wpSky() : null; } catch { sky0 = null; } }
  if (sky0 && isFinite(sky0.t)) theme = sky0.t > .5 ? 'dark' : 'light'; else sky0 = null;
  // 第一帧出来之前露出的是这一页的底色：按主题铺成和画面接近的颜色
  const BG = { light: '#ddd5ca', dark: '#0a0908' };
  document.documentElement.style.background = document.body.style.background = BG[theme];
  const intro = (() => { try { return host && host.__bootIntro ? host.__bootIntro : null; } catch { return null; } })();
  if (intro && intro.active) canvas.style.transition = 'none';     // 开机演出里门洞后面第一眼就该是画面，不淡入

  let wp;
  try {
    const coarse = matchMedia('(pointer: coarse)').matches;
    wp = new Xiandu(canvas, { budget: coarse ? 1.7e6 : 3.4e6 });
  } catch (e) { console.warn('[弦渡]', e); return; }
  wp.t = 30;
  wp.setTheme(theme, { instant: true });
  if (sky0) wp.setSky(Math.max(0, Math.min(1, +sky0.t)), sky0.up !== false);

  // 视差：宿主送进来的偏移（y 朝下为正）；amp 1 = 样稿里的幅度
  let parallaxOn = false, amp = 1;
  const standalone = !host;
  // 开机推镜：和流光同一台相机（drift.js 的 Dd / (Dd + Z·(1 − e))），以门心为原点缩放
  let first = true;
  wp.beforeFrame = () => {
    const cam = intro && intro.active ? intro.cam : null;
    wp.boot = !!cam;
    if (cam) { const rc = canvas.getBoundingClientRect(); wp.zoom = [cam.cx / Math.max(1, rc.width), 1 - cam.cy / Math.max(1, rc.height), 2.4 / (2.4 + cam.Z * (1 - cam.e))]; }
    else wp.zoom = null;
  };
  wp.afterFrame = () => {
    try { if (window.__fluxFrame) window.__fluxFrame(); } catch {}
    if (first) { first = false; canvas.style.opacity = '1'; if (intro && intro.active) intro.ready = true; }
  };
  wp.on('lum', (t) => { try { if (window.onthemecross) window.onthemecross(t === 'dark'); } catch {} });
  // 尺寸变了当场补一帧（改画布宽高会清空它），玻璃也跟着拷
  new ResizeObserver((es) => {
    if (!wp.running) return;
    // 宿主把主页 display:none 时量出来是 0：别跟着缩成 2×2 重建，露面时尺寸原样回来就什么都不用做（同 moondust.js / drift.js）
    const box = es[es.length - 1]?.contentRect;
    if (box && (box.width < 2 || box.height < 2)) return;
    wp.resize(); try { if (window.__fluxFrame) window.__fluxFrame(); } catch {}
  }).observe(canvas);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); wp.stop(); });
  canvas.addEventListener('webglcontextrestored', () => location.reload());

  // 跟着时间变化：宿主每隔一会儿送一次天色。离眼下近就直接落过去；离得远（刚打开开关、隔了很久才回到主页）就走过去，路程多长走多久
  let skyCur = sky0 ? Math.max(0, Math.min(1, +sky0.t)) : null, skyRaf = 0;
  const skyStop = () => { cancelAnimationFrame(skyRaf); skyRaf = 0; };
  const api = {
    setTheme(m, o) { skyStop(); skyCur = null; wp.setTheme(m === 'dark' ? 'dark' : 'light', o || {}); },
    setSky(t, o) {
      t = Math.max(0, Math.min(1, +t || 0));
      const up = !o || o.up !== false, from = skyCur == null ? (wp._lum ? 1 : 0) : skyCur;
      skyStop();
      if ((o && o.instant) || Math.abs(t - from) < .03 || wp.reduce) { skyCur = t; wp.setSky(t, up); return; }
      const t0 = performance.now(), dur = Math.max(400, 2800 * Math.abs(t - from));
      const step = (now) => {
        const u = Math.min(1, (now - t0) / dur), e = u * u * (3 - 2 * u);
        skyCur = from + (t - from) * e; wp.setSky(skyCur, up);
        skyRaf = u < 1 ? requestAnimationFrame(step) : 0;
      };
      skyRaf = requestAnimationFrame(step);
    },
    get dark() { return !!wp._lum; },
    setParallax(on, a) { parallaxOn = !!on; if (a != null) amp = Math.max(0, Math.min(2, +a || 0)); if (!on) wp.setPointer(0, 0); },
    tilt(x, y) { if (!parallaxOn) return; wp.setPointer(Math.max(-1.2, Math.min(1.2, (+x || 0) * amp)), Math.max(-1.2, Math.min(1.2, -(+y || 0) * amp))); },
    setFps(v) { v = Number(v); wp.hostFps = v > 0 ? v : Infinity; wp.setPaused(wp.hostFps <= 1); },
    get engine() { return wp; },
  };
  if (standalone) {
    parallaxOn = true;
    addEventListener('pointermove', (e) => api.tilt((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1));
    document.addEventListener('pointerleave', () => wp.setPointer(0, 0));
  }
  window.dualWallpaper = api;
  window.wallpaperPropertyListener = {
    applyUserProperties() {},
    applyGeneralProperties(p) { if (p && 'fps' in p) api.setFps(p.fps); },
  };
  wp.start();
})();
