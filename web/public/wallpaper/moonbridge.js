// 壁纸「月桥」——一张壁纸管明暗两个主题。零依赖，WebGL2。
//
// 一个场景、两个时刻：海面上一座 17 块拱石的半圆拱，拱和倒影合成整圆（bridge 的月桥标）。
//   明 = 逆光的薄雾清晨，太阳在拱圈里；暗 = 入夜，16 道拱缝亮起象牙色的光。
// 换主题不是两张图交叉淡化，而是把中间那段黄昏 / 黎明真的演一遍：所有画面量都是「昼夜进度 t」和
// 「缝光进度 L」的函数，这两个量用可打断的补间驱动，所以能半路掉头、能定格到任意一帧。
//
// 管线：主场景（SDF 光线步进：拱 + 水面反射再步进一次 + 解析雾）→ 浮尘与焦外光斑（点精灵）
//      → 半分辨率体积光（含水里的倒影那一段）→ 6 级泛光 → 色调映射与抖动。
//
// 与宿主（Home.svelte / DesktopHome.svelte）的接口沿用流光那一套（见 drift.js），宿主不用分两套：
//   canvas#canvas                                               宿主直接读这块画布
//   window.__fluxFrame()                                        每画完一帧、同一任务内调用（玻璃借此拷背景）
//   wallpaperPropertyListener.applyGeneralProperties({ fps })   宿主降帧（被盖住 1、失焦 20、Infinity = 不限）
//   wallpaperPropertyListener.applyUserProperties(...)          流光的参数，这里忽略
//   parent.__bootIntro                                          开机入场：active 时每帧照它的 cam 推镜，画出第一帧把 ready 置 true
// 这张壁纸自己多出来的（宿主那边集中在 web/src/lib/dualWallpaper.js）：
//   parent.__wpTheme()                            挂上时是明还是暗（'light' | 'dark'），第一帧就是对的
//   window.moonbridge.setTheme(m, { instant })    换主题：演一遍黄昏 / 黎明；instant = 直接落到位（主页不在眼前时用）
//   window.moonbridge.setParallax(on, amp)        视差开关与幅度（设置里的「空间壁纸」）
//   window.moonbridge.tilt(x, y)                  视差输入（-1..1，宿主从指针 / 陀螺仪算好送进来）
//   window.moonbridge.setSky(t, { up, instant })  天色停在昼夜之间（0 昼 … 1 夜），宿主「跟着时间变化」时用；挂上时先问 parent.__wpSky()
//   window.onthemecross = (dark) => {}            天色过半的那一刻（宿主在这一刻换图标的明暗）
// 单独调试：moonbridge.html?theme=dark；?t=0.45 定格在昼夜进度的某一帧；?still=1 水面与雾不动（出缩略图用）；?q=0|1|2 画质档。
// 样稿与调参记录在 Vault 的 bridge前端设计/moonbridge-daynight-demo。
(function () {
'use strict';

/* ================================================================
   着色器
   ================================================================ */
const COMMON = `
#define PI 3.14159265359
const float RM = 9.3;              // 拱圈中线半径
const float HW = 1.15;             // 拱圈半厚（径向）
const float HD = 1.5;              // 拱圈半深（前后）
const float NB = 17.0;             // 拱石块数（16 道缝）
const float DSTEP = 0.184799568;   // PI / NB
const float CD = 0.9829731, SD = 0.1837495;   // cos / sin(DSTEP)
const float GAP = 0.2;             // 缝宽
const float RB = 0.05;             // 倒角
const float DEPTH_SCALE = 512.0;

uniform float uTime;
uniform vec3  uSunDir;
uniform vec3  uSunCol;
uniform float uSeam[16];
uniform float uSeamSum;
uniform vec2  uSeamDir[16];
uniform vec3  uSeamCol;
uniform float uFogDen;
uniform vec3  uZoom;              // 开机推镜：门心（ndc）与缩放；平时 (0, 0, 1)

float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y)*p3.z); }
float hash13(vec3 p3){ p3 = fract(p3*0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y)*p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float seamLevel(float k){ int i = int(floor(k + 0.5)) - 1; return (i >= 0 && i < 16) ? uSeam[i] : 0.0; }
float jointIdx(vec2 q){ float th = atan(q.y, q.x); return clamp(floor(th/DSTEP + 0.5), 1.0, NB - 1.0); }
float jointDist(vec2 q, float k){ float ph = k*DSTEP; return abs(q.x*sin(ph) - q.y*cos(ph)); }
// 缝光从内沿向外沿涨满：lv 越大涨得越高
float fillGate(float lv, float rn){ float f = clamp(lv*1.7, 0.0, 1.25); return 1.0 - smoothstep(f - 0.2, f, rn); }

// 拱在 z 平面上的二维剖面：1 = 实心
float occ2D(vec2 q, float soft, float gapW){
  float r = length(q);
  float ring = 1.0 - smoothstep(HW - soft, HW + soft, abs(r - RM));
  if (ring <= 0.0) return 0.0;
  float dj = jointDist(q, jointIdx(q));
  float solid = smoothstep(gapW*0.5 - soft, gapW*0.5 + soft, dj);
  float above = smoothstep(-soft, soft, q.y);
  return ring*solid*above;
}
// 某点照不照得到太阳（拱在身后挡光，缝里透光）
float sunVis(vec3 p){
  vec3 L = uSunDir;
  if (L.z > -0.05 || p.z < -0.6) return 1.0;
  const float ZE = 0.45;
  float t0 = max((ZE - p.z)/L.z, 0.0);
  float t1 = max((-ZE - p.z)/L.z, 0.0);
  float soft = 0.012 + 0.0032*t1;
  vec2 q0 = p.xy + L.xy*t0, q1 = p.xy + L.xy*t1;
  return 1.0 - max(occ2D(q0, soft, GAP*1.6), occ2D(q1, soft, GAP*1.6));
}
float phaseHG(float c, float g){ float g2 = g*g; return (1.0 - g2)/(12.566*pow(max(1.0 + g2 - 2.0*g*c, 1e-4), 1.5)); }
float fogDensity(vec3 p){
  float y = max(p.y, 0.0);
  vec2 w = vec2(uTime*0.30, uTime*0.11);
  float n = vnoise(p.xz*0.045 + w*0.02)*0.62 + vnoise(p.xz*0.14 - w*0.05 + y*0.12)*0.38;
  float base = exp(-y*0.16);
  float bank = exp(-y*0.8)*0.9*smoothstep(0.32, 0.78, n);
  // 雾团聚在拱的周围和身后，镜头前的空气是清的：拱的轮廓才立得住
  float z0 = p.z + 8.0;
  float zone = mix(0.16, 1.0, exp(-z0*z0/(23.0*23.0)));
  return uFogDen*(base + bank)*(0.55 + 0.9*n)*zone;
}
// 缝光照进雾里的辉光：16 道缝逐道累加（只算最近两道的话，离拱远的地方会按扇区断成一块亮一块暗）
vec3 seamGlow(vec3 p){
  float acc = 0.0;
  float zz = p.z*p.z*0.45;
  for (int i = 0; i < 16; i++){
    float lv = uSeam[i];
    if (lv < 0.001) continue;
    vec2 rad = uSeamDir[i];
    vec2 d2 = p.xy - rad*RM;
    float along = dot(d2, rad);
    float across = dot(d2, vec2(-rad.y, rad.x));
    float ex = max(abs(along) - HW*0.8, 0.0);
    float q = 1.0 + (across*across + zz + ex*ex)*0.55;
    acc += lv/(q*sqrt(q));
  }
  return uSeamCol*acc;
}
`;

const FS_HEAD = `#version 300 es
precision highp float;
precision highp int;
`;
const VS_QUAD = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FS_MAIN = FS_HEAD + COMMON + `
uniform vec2 uRes;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform vec2 uTanFov;
uniform float uYaw;
uniform vec3 uZen, uMid, uHor, uGlow, uFogCol, uWater, uRidge, uCloudLit, uCloudShade, uDiskCol;
uniform float uStars, uCloudAmt, uAmb, uCaus, uWind, uSquash, uApGlow;
uniform vec3 uPulse;
out vec4 fragColor;

const vec3 BMIN = vec3(-RM - HW - 0.2, -0.3, -HD - 0.25);
const vec3 BMAX = vec3( RM + HW + 0.2, RM + HW + 0.2, HD + 0.25);

/* ---------- 天空 ---------- */
vec3 sky(vec3 rd){
  float e = rd.y;
  float eh = max(e, 0.0);
  vec3 col = mix(uHor, uMid, smoothstep(0.0, 0.11, eh));
  col = mix(col, uZen, smoothstep(0.05, 0.42, eh));
  vec2 sxz = normalize(uSunDir.xz + vec2(1e-5));
  vec2 rxz = normalize(rd.xz + vec2(1e-5));
  float az = max(dot(rxz, sxz), 0.0);
  col += uGlow*(pow(az, 5.0)*exp(-eh*7.0) + 1.6*pow(az, 60.0)*exp(-eh*22.0));
  float cs = dot(rd, uSunDir);
  float cp = max(cs, 0.0);
  col += uSunCol*(0.02*pow(cp, 16.0) + 0.13*pow(cp, 320.0));
  // 高空薄云
  if (uCloudAmt > 0.001 && e > 0.0){
    vec2 cpq = rd.xz/(e + 0.06);
    cpq = cpq*vec2(0.32, 0.85) + vec2(uTime*0.006, 0.0);
    float cn = vnoise(cpq*0.9)*0.55 + vnoise(cpq*2.1 + 3.1)*0.3 + vnoise(cpq*5.3 - 1.7)*0.15;
    float cm = smoothstep(0.5, 0.84, cn)*smoothstep(0.015, 0.13, e)*(1.0 - smoothstep(0.42, 0.85, e));
    vec3 cc = mix(uCloudShade, uCloudLit, pow(clamp(cs*0.5 + 0.5, 0.0, 1.0), 3.0));
    col = mix(col, cc, cm*uCloudAmt);
  }
  // 星：亮的先出来，一颗一颗点上；冷暖略有出入
  if (uStars > 0.001 && e > -0.01){
    vec3 sp = rd*230.0;
    vec3 ci = floor(sp);
    float h = hash13(ci);
    if (h > 0.982){
      float b = (h - 0.982)/0.018;
      float on = smoothstep(1.0 - b, 1.12 - b, uStars*1.12);
      if (on > 0.0){
        vec3 o = vec3(hash13(ci + 17.1), hash13(ci + 31.7), hash13(ci + 47.3)) - 0.5;
        float d = length(fract(sp) - 0.5 - o*0.6);
        float tw = 0.62 + 0.38*sin(uTime*(0.7 + 2.4*hash13(ci + 5.3)) + h*80.0);
        vec3 sc = mix(vec3(1.0, 0.93, 0.86), vec3(0.86, 0.92, 1.0), hash13(ci + 9.1));
        col += sc*(1.0 - smoothstep(0.0, 0.15, d))*b*b*tw*on*smoothstep(0.0, 0.22, e)*1.5;
      }
    }
  }
  return col;
}

/* ---------- 雾（解析的指数高度雾） ---------- */
float fogT(vec3 ro, vec3 rd, float t){
  const float b = 0.16;
  float base = uFogDen*exp(-b*ro.y);
  float k = b*rd.y;
  float amt = abs(k) < 1e-4 ? base*t : base*(1.0 - exp(-k*t))/k;
  return exp(-amt);
}
vec3 applyFog(vec3 col, vec3 ro, vec3 rd, float t){
  float T = fogT(ro, rd, t);
  float sd = max(dot(rd, uSunDir), 0.0);
  vec3 fc = uFogCol + uSunCol*(0.07*pow(sd, 6.0));
  return mix(fc, col, T);
}
// 日轮：一枚边缘清楚的圆（雾里的太阳可以直视），贴近水平线时略扁，被水平线切掉下半
vec3 sunDisk(vec3 ro, vec3 rd, float aa){
  float cs = dot(rd, uSunDir);
  if (cs < 0.9995) return vec3(0.0);
  vec3 sr = normalize(vec3(uSunDir.z, 0.0, -uSunDir.x));
  vec3 su = cross(uSunDir, sr);
  vec2 q = vec2(dot(rd, sr), dot(rd, su)/(1.0 - uSquash));
  float d = length(q);
  const float R = 0.0132;
  float disc = 1.0 - smoothstep(R - aa, R + aa, d);
  if (disc <= 0.0) return vec3(0.0);
  float limb = mix(0.72, 1.0, sqrt(max(1.0 - d*d/(R*R), 0.0)));
  float clip = smoothstep(-aa, aa, rd.y);
  return uDiskCol*disc*limb*clip*pow(fogT(ro, rd, 1000.0), 0.3);
}
// 远处的全部：天、雾、两层远山（只在画面两侧，正中留给拱）、日轮
vec3 backdrop(vec3 ro, vec3 rd, float aa){
  vec3 col = applyFog(sky(rd), ro, rd, 1000.0);
  float phi = atan(rd.x, -rd.z) - uYaw;
  float m = smoothstep(0.17, 0.46, abs(phi));
  if (m > 0.0 && rd.y < 0.05){
    float e = rd.y;
    float h1 = ((vnoise(vec2(phi*6.0, 1.3))*0.5 + vnoise(vec2(phi*19.0, 4.1))*0.32 + vnoise(vec2(phi*61.0, 9.4))*0.18)*0.04 - 0.009)*m;
    col = mix(col, mix(col, uRidge, 0.22), 1.0 - smoothstep(h1 - aa, h1 + aa, e));
    float h2 = ((vnoise(vec2(phi*4.4, 7.7))*0.5 + vnoise(vec2(phi*14.0, 2.2))*0.34 + vnoise(vec2(phi*47.0, 3.3))*0.16)*0.022 - 0.005)*m;
    col = mix(col, mix(col, uRidge, 0.4), 1.0 - smoothstep(h2 - aa, h2 + aa, e));
  }
  return col + sunDisk(ro, rd, aa);
}

/* ---------- 拱 ---------- */
// 一块一块算：每块石头前后、里外都差着一点（手砌的），缝的两壁不动
float archSDF(vec3 p){
  float r = length(p.xy);
  float th = atan(abs(p.y), p.x);
  float b = clamp(floor(th/DSTEP), 0.0, NB - 1.0);
  vec2 v = vec2(hash12(vec2(b, 1.3)), hash12(vec2(b, 5.7))) - 0.5;
  float a0 = b*DSTEP;
  float s0 = sin(a0), c0 = cos(a0);
  float s1 = s0*CD + c0*SD, c1 = c0*CD - s0*SD;
  float d0 = b < 0.5 ? 1e3 : p.y*c0 - p.x*s0;
  float d1 = b > NB - 1.5 ? 1e3 : p.x*s1 - p.y*c1;
  vec3 q = vec3(abs(r - RM - v.x*0.07) - HW, abs(p.z - v.y*0.16) - HD, GAP*0.5 - min(d0, d1)) + RB;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - RB;
}
vec2 boxHit(vec3 ro, vec3 rd){
  vec3 inv = 1.0/rd;
  vec3 t0 = (BMIN - ro)*inv, t1 = (BMAX - ro)*inv;
  vec3 tn = min(t0, t1), tf = max(t0, t1);
  return vec2(max(max(tn.x, tn.y), tn.z), min(min(tf.x, tf.y), tf.z));
}
// cone：这条光线一个像素张多大的角。差一点没打中的，按擦过的远近给一个覆盖率（边缘抗锯齿；倒影里把它放大就是水面的细碎起伏）
float traceArch(vec3 ro, vec3 rd, float tmax, float toff, float cone, out float eT, out float cov){
  eT = -1.0; cov = 0.0;
  vec2 b = boxHit(ro, rd);
  if (b.x > b.y || b.y < 0.0) return -1.0;
  float t = max(b.x, 0.0);
  float tend = min(b.y, tmax);
  float best = 1e9;
  for (int i = 0; i < 120; i++){
    if (t > tend) break;
    float d = archSDF(ro + rd*t);
    float fp = (t + toff)*cone;
    if (d < 0.2*fp) return t;
    float rr = d/fp;
    if (rr < best){ best = rr; eT = t; }
    t += max(d*0.9, 0.002);
  }
  cov = 1.0 - smoothstep(0.2, 1.0, best);
  return -1.0;
}
vec3 archNormal(vec3 p){
  const float h = 0.002;
  const vec2 k = vec2(1.0, -1.0);
  return normalize(k.xyy*archSDF(p + k.xyy*h) + k.yyx*archSDF(p + k.yyx*h) + k.yxy*archSDF(p + k.yxy*h) + k.xxx*archSDF(p + k.xxx*h));
}
float archAO(vec3 p, vec3 n){
  float occ = 0.0, sca = 1.0;
  for (int i = 0; i < 5; i++){
    float h = 0.03 + 0.24*float(i)/4.0;
    occ += (h - archSDF(p + h*n))*sca;
    sca *= 0.82;
  }
  return clamp(1.0 - 1.9*occ, 0.0, 1.0);
}
float vnoise3(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p); vec3 u = f*f*(3.0 - 2.0*f);
  float a = mix(mix(hash13(i), hash13(i + vec3(1,0,0)), u.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), u.x), u.y);
  float b = mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), u.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), u.x), u.y);
  return mix(a, b, u.z);
}
float stoneH(vec3 q){ return vnoise3(q*2.3)*0.62 + vnoise3(q*7.1)*0.38; }
float caustic(vec2 p, float t){
  vec2 q = p;
  float acc = 0.0;
  for (int i = 0; i < 3; i++){
    float fi = float(i);
    q += vec2(sin(q.y*1.3 + t*(0.7 + 0.2*fi) + fi*1.7), cos(q.x*1.1 - t*(0.6 + 0.15*fi) + fi*2.3))*0.6;
    acc += abs(sin(q.x + q.y*0.7));
  }
  acc /= 3.0;
  return pow(1.0 - acc, 6.0)*3.0;
}
vec3 shadeArch(vec3 p, vec3 rd, bool hq){
  vec3 n = archNormal(p);
  float r = length(p.xy);
  float th = atan(p.y, p.x);
  float c = th/DSTEP;
  float blk = clamp(floor(c), 0.0, NB - 1.0);
  // 石灰岩：每块深浅、冷暖略有出入
  float bh = hash12(vec2(blk*7.31, 1.7));
  vec3 alb = mix(vec3(0.385, 0.372, 0.35), vec3(0.475, 0.46, 0.435), bh);
  alb *= mix(vec3(1.02, 1.0, 0.965), vec3(0.975, 0.995, 1.025), hash12(vec2(blk*3.17, 8.3)));
  float ao = 0.85, wet = 0.0;
  if (hq){
    ao = archAO(p, n);
    // 石面的颗粒：色斑进反照率，梯度压到法线上
    vec3 q = p + blk*vec3(3.1, 1.7, 2.3);
    const float e = 0.03;
    float h0 = stoneH(q);
    vec3 gr = vec3(stoneH(q + vec3(e, 0.0, 0.0)), stoneH(q + vec3(0.0, e, 0.0)), stoneH(q + vec3(0.0, 0.0, e))) - h0;
    gr -= n*dot(gr, n);
    n = normalize(n - gr*(0.055/e));
    float bed = vnoise(vec2(r*6.5 + blk*5.0, th*RM*0.55));                       // 层理
    float streak = vnoise(vec2((p.x + p.z*0.7)*3.0 + blk*1.9, p.y*0.2));          // 雨痕
    alb *= 0.84 + 0.22*h0 + 0.07*(bed - 0.5) + 0.09*(streak - 0.5);
    // 贴水的那一截是湿的：颜色深，带一点天光
    float wl = 0.42 + 0.4*vnoise(vec2(th*RM*1.1 + p.z*0.9, 2.0));
    wet = 1.0 - smoothstep(wl*0.55, wl, p.y);
    alb *= mix(1.0, 0.6, wet);
  } else {
    alb *= mix(0.7, 1.0, smoothstep(0.0, 0.7, p.y));
  }
  // 天光 + 水面反光
  vec3 skyA = mix(uHor, uZen, 0.5 + 0.5*n.y);
  vec3 bounce = mix(uHor, uWater, 0.35)*0.8;
  vec3 amb = mix(bounce, skyA, smoothstep(-0.7, 0.5, n.y))*uAmb*mix(0.84, 1.05, smoothstep(0.0, 10.4, p.y));
  vec3 col = alb*amb*ao;
  // 太阳直射：只有背面和顶面吃得到
  col += alb*uSunCol*max(dot(n, uSunDir), 0.0)*0.75;
  // 拱圈里那团被照亮的雾像一盏柔光灯，打在朝里的面上：拱底和内沿的倒角亮一线
  vec3 inw = normalize(vec3(-p.xy/max(r, 1e-3), -0.55));
  float ap = max(dot(n, inw), 0.0);
  col += alb*uSunCol*uApGlow*ap*ap*0.6*ao;
  // 逆光的轮廓光
  float ndv = clamp(dot(n, -rd), 0.0, 1.0);
  float rim = pow(1.0 - ndv, 3.0)*pow(clamp(dot(rd, uSunDir)*0.5 + 0.5, 0.0, 1.0), 8.0);
  col += uSunCol*rim*0.26*ao;
  if (wet > 0.01){
    vec3 rf = reflect(rd, n);
    col += mix(uHor, uZen, clamp(rf.y, 0.0, 1.0))*(0.04 + 0.96*pow(1.0 - ndv, 5.0))*wet*0.35*uAmb;
  }
  // 拱底的水面焦散
  float down = clamp(-n.y, 0.0, 1.0);
  if (down > 0.05 && uCaus > 0.001){
    float cs = caustic(p.xz*0.55 + vec2(0.0, p.y*0.25), uTime*0.45);
    col += alb*uHor*cs*down*uCaus*exp(-p.y*0.11)*ao;
  }
  // 夜：缝光
  if (uSeamSum > 0.001){
    float k0 = floor(c), k1 = k0 + 1.0;
    float s0 = seamLevel(k0), s1 = seamLevel(k1);
    float rn = (r - (RM - HW))/(2.0*HW);
    float d0 = jointDist(p.xy, k0) - GAP*0.5;
    float d1 = jointDist(p.xy, k1) - GAP*0.5;
    float f0 = fillGate(s0, rn), f1 = fillGate(s1, rn);
    float zin = 1.0 - smoothstep(HD*0.5, HD + 0.06, abs(p.z));
    vec3 e = uSeamCol*(s0*f0*exp(-max(d0, 0.0)*26.0) + s1*f1*exp(-max(d1, 0.0)*26.0))*(0.3 + 0.7*zin)*0.85;
    e += uSeamCol*alb*(s0*f0*exp(-max(d0, 0.0)*1.5) + s1*f1*exp(-max(d1, 0.0)*1.5))*0.10*(0.4 + 0.6*zin);
    float dth = (th - uPulse.x)*RM;
    e += uSeamCol*alb*uPulse.y*exp(-dth*dth/(uPulse.z*uPulse.z))*0.14;
    col += e;
  }
  return col;
}
float tentInt(float s, float h){
  if (s <= -h) return 0.0;
  if (s >= h) return h;
  if (s < 0.0) return (s + h)*(s + h)/(2.0*h);
  return h - (h - s)*(h - s)/(2.0*h);
}
// 缝里的光：当作一片薄的发光体积，沿视线积分。h 是这片光的半宽——倒影里放宽（同时按比例变淡），水里的光就是一道柔的光带而不是碎点
vec3 seamSheets(vec3 ro, vec3 rd, float tmax, float h){
  if (uSeamSum < 0.001 || abs(rd.z) < 1e-4) return vec3(0.0);
  float ta = (HD - ro.z)/rd.z, tb = (-HD - ro.z)/rd.z;
  float t0 = max(min(ta, tb), 0.0), t1 = min(max(ta, tb), tmax);
  if (t1 <= t0) return vec3(0.0);
  vec2 b = boxHit(ro, rd);
  if (b.x > b.y || b.y < 0.0) return vec3(0.0);
  float acc = 0.0;
  for (int i = 1; i < 17; i++){
    float lv = uSeam[i - 1];
    if (lv < 0.002) continue;
    float ph = float(i)*DSTEP;
    vec2 nrm = vec2(sin(ph), -cos(ph));
    vec2 dir = vec2(cos(ph), sin(ph));
    float sa = dot(ro.xy + rd.xy*t0, nrm), sb = dot(ro.xy + rd.xy*t1, nrm);
    if ((sa > h && sb > h) || (sa < -h && sb < -h)) continue;
    float tm = abs(sb - sa) > 1e-5 ? mix(t0, t1, clamp(-sa/(sb - sa), 0.0, 1.0)) : 0.5*(t0 + t1);
    vec3 q = ro + rd*tm;
    float rr = dot(q.xy, dir);
    float rn = (rr - (RM - HW))/(2.0*HW);
    if (rr < 0.0 || rn < 0.0 || rn > 1.0) continue;
    float prof = pow(clamp(sin(PI*rn), 0.0, 1.0), 0.8);
    float I = abs(sb - sa) > 1e-5 ? (tentInt(sb, h) - tentInt(sa, h))/(sb - sa)*(t1 - t0) : max(0.0, 1.0 - abs(sa)/h)*(t1 - t0);
    acc += lv*fillGate(lv, rn)*prof*I;
  }
  return uSeamCol*acc*(GAP*0.5/h)*0.8;
}

/* ---------- 水 ---------- */
vec3 waterNormal(vec2 xz, float fp){
  float t = uTime;
  vec2 g = vec2(0.0);
  float gn = vnoise(xz*vec2(0.022, 0.045) + vec2(t*0.04, -t*0.025))*0.7 + vnoise(xz*vec2(0.06, 0.11) - vec2(t*0.03, t*0.05))*0.3;
  // 湖面大多是静的，阵风斑块缓缓飘过：倒影平时是整圆，风过时碎开再合拢
  float gust = 0.07 + 1.0*smoothstep(0.42, 0.9, gn);
  for (int i = 0; i < 8; i++){
    float fi = float(i);
    float L = 15.0*pow(0.62, fi);
    float lod = clamp(L/(4.0*fp) - 0.25, 0.0, 1.0);
    if (lod <= 0.0) break;
    float a = (hash12(vec2(fi, 3.7)) - 0.5)*1.6;
    vec2 d = vec2(sin(a), cos(a));
    float k = 6.28318/L;
    float w = sqrt(9.81*k)*0.32;
    float A = 0.0017*pow(L, 0.8);
    float ph = dot(d, xz)*k - w*t + fi*2.17;
    g += d*(A*k*cos(ph))*lod*mix(gust, 0.38, fi/7.0);
  }
  g *= uWind;
  // 拱脚周围的一圈圈细涟漪
  for (int s = 0; s < 2; s++){
    vec2 f = vec2(s == 0 ? -RM : RM, 0.0);
    vec2 dv = xz - f;
    vec2 ex = vec2(max(abs(dv.x) - HW, 0.0), max(abs(dv.y) - HD, 0.0))*sign(dv);
    float d = length(ex) + 1e-3;
    float ph = d*4.2 - t*1.4;
    g += (ex/d)*(0.05*exp(-d*0.4)*cos(ph))*clamp(0.25/fp, 0.0, 1.0);
  }
  return normalize(vec3(-g.x, 1.0, -g.y));
}
vec3 shadeWater(vec3 ro, vec3 rd, float t, float pixAng){
  vec3 p = ro + rd*t;
  float fp = t*pixAng/max(abs(rd.y), 0.03);
  vec3 n = waterNormal(p.xz, fp);
  vec3 rr = reflect(rd, n);
  rr.y = abs(rr.y) + 0.0008;
  rr = normalize(rr);
  float cosi = clamp(dot(n, -rd), 0.0, 1.0);
  float F = 0.02 + 0.98*pow(1.0 - cosi, 5.0);
  F = mix(F, 1.0, 0.14);
  // 水面有画不出来的细碎起伏：倒影的边缘虚开几个像素，水里的缝光放宽成一道光带
  float cone = pixAng*3.2;
  float hw = GAP*0.5 + cone*(t + 60.0)*1.3;
  float eT, cov;
  float tA = traceArch(p, rr, 400.0, t, cone, eT, cov);
  float tz = abs(rr.z) > 1e-4 ? max(-p.z/rr.z, 0.0) : 0.0;
  vec3 sh = seamSheets(p, rr, tA > 0.0 ? tA : 1e4, hw)*fogT(p, rr, tz);
  vec3 refl;
  if (tA > 0.0){
    refl = applyFog(shadeArch(p + rr*tA, rr, false), p, rr, tA) + sh;
  } else {
    refl = backdrop(p, rr, cone) + sh;
    if (cov > 0.0) refl = mix(refl, applyFog(shadeArch(p + rr*eT, rr, false), p, rr, eT), cov);
  }
  float dAr = archSDF(vec3(p.x, 0.25, p.z));
  float cont = smoothstep(0.0, 2.4, dAr);
  vec3 col = mix(uWater, refl, F);
  col *= mix(0.74, 1.0, cont);
  return col;
}

void main(){
  vec2 ndc = gl_FragCoord.xy/uRes*2.0 - 1.0;
  ndc = uZoom.xy + (ndc - uZoom.xy)/uZoom.z;
  vec3 rd = normalize(uCamRot*vec3(ndc.x*uTanFov.x, ndc.y*uTanFov.y, -1.0));
  vec3 ro = uCamPos;
  float pixAng = 2.0*uTanFov.y/(uRes.y*uZoom.z);
  float tW = rd.y < -1e-4 ? -ro.y/rd.y : 1e9;
  float eT, cov;
  float tA = traceArch(ro, rd, min(tW, 600.0), 0.0, pixAng, eT, cov);
  // 缝里的光：只被镜头到拱这一段雾挡，不跟着身后的天一起被雾吃掉
  float tz = abs(rd.z) > 1e-4 ? max(-ro.z/rd.z, 0.0) : 0.0;
  vec3 sh = seamSheets(ro, rd, tA > 0.0 ? tA : min(tW, 1e4), GAP*0.5)*fogT(ro, rd, tz);
  vec3 col; float tHit;
  if (tA > 0.0){
    col = applyFog(shadeArch(ro + rd*tA, rd, true), ro, rd, tA) + sh;
    tHit = tA;
  } else {
    vec3 bg;
    if (tW < 1e8){ bg = applyFog(shadeWater(ro, rd, tW, pixAng), ro, rd, tW); tHit = tW; }
    else { bg = backdrop(ro, rd, pixAng); tHit = 1000.0; }
    bg += sh;
    if (cov > 0.0){
      bg = mix(bg, applyFog(shadeArch(ro + rd*eT, rd, false), ro, rd, eT), cov);
      if (cov > 0.5) tHit = eT;
    }
    col = bg;
  }
  fragColor = vec4(max(col, 0.0), tHit/DEPTH_SCALE);
}
`;

// 体积光：沿视线积分被照亮的雾。视线落在水面上的，接着沿镜像方向再走一段——雾里的光在水里也有倒影，
// 水线上下的亮度才接得上（否则夜里那圈光晕会在水线处被一刀切断）。
const FS_VOL = FS_HEAD + COMMON + `
uniform sampler2D uScene;
uniform vec2 uOutRes;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform vec2 uTanFov;
uniform float uSunAmt, uGlowAmt;
uniform int uSteps;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec2 ndc = uv*2.0 - 1.0;
  ndc = uZoom.xy + (ndc - uZoom.xy)/uZoom.z;
  vec3 rd = normalize(uCamRot*vec3(ndc.x*uTanFov.x, ndc.y*uTanFov.y, -1.0));
  vec3 ro = uCamPos;
  float tHit = texture(uScene, uv).a*DEPTH_SCALE;
  float tW = rd.y < -1e-4 ? -ro.y/rd.y : 1e9;
  bool water = tW < 150.0 && tHit > tW*0.985;
  float tDirect = min(tHit, 150.0);
  float tEnd = tDirect;
  vec3 rm = vec3(rd.x, -rd.y, rd.z);
  vec3 pw = ro + rd*min(tW, 1e4);
  float F = 0.0;
  if (water){
    float cosi = clamp(-rd.y, 0.0, 1.0);
    F = mix(0.02 + 0.98*pow(1.0 - cosi, 5.0), 1.0, 0.14);
    float ext = 150.0 - tW;
    if (rm.z < -1e-4){                                  // 倒影里被拱挡住的那一段不算
      float tzr = (HD - pw.z)/rm.z;
      if (tzr > 0.0 && occ2D(pw.xy + rm.xy*tzr, 0.03, GAP) > 0.5) ext = min(ext, tzr);
    }
    tEnd = tW + ext;
  }
  float jit = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float dt = tEnd/float(uSteps);
  float ph0 = phaseHG(dot(rd, uSunDir), 0.72);
  float ph1 = phaseHG(dot(rm, uSunDir), 0.72);
  vec3 acc = vec3(0.0);
  float T = 1.0;
  for (int i = 0; i < 64; i++){
    if (i >= uSteps) break;
    float t = (float(i) + jit)*dt;
    bool mir = water && t > tDirect;
    vec3 p = mir ? pw + rm*(t - tW) : ro + rd*t;
    float den = fogDensity(p);
    vec3 S = vec3(0.0);
    if (uSunAmt > 0.001) S += uSunCol*(sunVis(p)*(mir ? ph1 : ph0)*uSunAmt*2.2);
    if (uSeamSum > 0.001) S += seamGlow(p)*uGlowAmt;
    acc += T*den*S*dt*(mir ? F : 1.0);
    T *= exp(-den*dt*0.6);
  }
  fragColor = vec4(acc, 1.0);
}
`;

const FS_BLUR = FS_HEAD + `
uniform sampler2D uTex;
uniform vec2 uOutRes;
uniform vec2 uDir;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec3 s = texture(uTex, uv).rgb*0.227027;
  s += (texture(uTex, uv + uDir*1.3846).rgb + texture(uTex, uv - uDir*1.3846).rgb)*0.3162162;
  s += (texture(uTex, uv + uDir*3.2308).rgb + texture(uTex, uv - uDir*3.2308).rgb)*0.0702703;
  fragColor = vec4(s, 1.0);
}
`;
const FS_PRE = FS_HEAD + `
uniform sampler2D uScene, uVol;
uniform vec2 uOutRes, uSrcTexel;
uniform float uThresh, uKnee;
out vec4 fragColor;
vec3 f(vec2 uv){ return texture(uScene, uv).rgb + texture(uVol, uv).rgb; }
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec2 o = uSrcTexel;
  vec3 c = (f(uv + vec2(-o.x, -o.y)) + f(uv + vec2(o.x, -o.y)) + f(uv + vec2(-o.x, o.y)) + f(uv + vec2(o.x, o.y)))*0.25;
  float br = max(c.r, max(c.g, c.b));
  float rq = clamp(br - uThresh + uKnee, 0.0, 2.0*uKnee);
  rq = rq*rq/(4.0*uKnee + 1e-4);
  float w = max(rq, br - uThresh)/max(br, 1e-4);
  fragColor = vec4(c*w, 1.0);
}
`;
const FS_DOWN = FS_HEAD + `
uniform sampler2D uTex;
uniform vec2 uOutRes, uSrcTexel;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec2 o = uSrcTexel;
  vec3 s = texture(uTex, uv).rgb*4.0;
  s += texture(uTex, uv - o).rgb + texture(uTex, uv + o).rgb;
  s += texture(uTex, uv + vec2(o.x, -o.y)).rgb + texture(uTex, uv - vec2(o.x, -o.y)).rgb;
  fragColor = vec4(s/8.0, 1.0);
}
`;
const FS_UP = FS_HEAD + `
uniform sampler2D uTex;
uniform vec2 uOutRes, uSrcTexel;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec2 o = uSrcTexel*0.5;
  vec3 s = texture(uTex, uv + vec2(-o.x*2.0, 0.0)).rgb;
  s += texture(uTex, uv + vec2(-o.x, o.y)).rgb*2.0;
  s += texture(uTex, uv + vec2(0.0, o.y*2.0)).rgb;
  s += texture(uTex, uv + vec2(o.x, o.y)).rgb*2.0;
  s += texture(uTex, uv + vec2(o.x*2.0, 0.0)).rgb;
  s += texture(uTex, uv + vec2(o.x, -o.y)).rgb*2.0;
  s += texture(uTex, uv + vec2(0.0, -o.y*2.0)).rgb;
  s += texture(uTex, uv + vec2(-o.x, -o.y)).rgb*2.0;
  fragColor = vec4(s/12.0, 1.0);
}
`;
const FS_FINAL = FS_HEAD + `
uniform sampler2D uScene, uVol, uBloom;
uniform vec2 uOutRes;
uniform float uBloomAmt, uExposure, uVignette;
out vec4 fragColor;
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y)*p3.z); }
vec3 neutral(vec3 c){
  const float sc = 0.76;
  const float ds = 0.15;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < sc) return c;
  const float d = 1.0 - sc;
  float np = 1.0 - d*d/(peak + d - sc);
  c *= np/peak;
  float g = 1.0 - 1.0/(ds*(peak - np) + 1.0);
  return mix(c, vec3(np), g);
}
vec3 toSrgb(vec3 c){
  c = clamp(c, 0.0, 1.0);
  return mix(c*12.92, 1.055*pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c));
}
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec3 c = texture(uScene, uv).rgb + texture(uVol, uv).rgb + texture(uBloom, uv).rgb*uBloomAmt;
  c *= uExposure;
  vec2 q = uv - 0.5;
  c *= 1.0 - uVignette*dot(q, q)*2.0;
  c = toSrgb(neutral(c));
  c += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.xy + 17.17) - 1.0)/255.0;
  fragColor = vec4(c, 1.0);
}
`;

// 浮尘（kind 0）：雾里的细尘，飘进光里才亮。
// 焦外光斑（kind 1）：离镜头很近的几粒，虚成一个个圆；只有飘到光源正前方才被打亮——白天是太阳周围那团光，夜里是哪一道缝。
const VS_PART = `#version 300 es
precision highp float;
precision highp int;
` + COMMON + `
in vec4 aSeed;
in float aKind;
uniform mat4 uVP;
uniform vec3 uCamPos, uCam0;
uniform float uFocus, uAper, uPxK, uMaxPt, uSunAmt;
out vec3 vCol;
out float vSz;
out float vKind;
float seamAt(vec2 q){
  if (q.y < 0.0) return 0.0;
  float rn = (length(q) - (RM - HW))/(2.0*HW);
  if (rn < -0.3 || rn > 1.3) return 0.0;
  float k = jointIdx(q);
  float dj = jointDist(q, k);
  return seamLevel(k)*exp(-dj*dj*4.0)*smoothstep(-0.3, 0.1, rn)*(1.0 - smoothstep(0.9, 1.3, rn));
}
void main(){
  float tt = uTime;
  vec3 p;
  float edge = 1.0;
  if (aKind > 0.5){
    p = uCam0 + vec3((aSeed.x - 0.5)*16.0, (aSeed.y - 0.35)*6.0 + 1.0, -(11.0 + aSeed.z*15.0));
    p += vec3(sin(tt*0.05 + aSeed.w*40.0)*1.3 + tt*0.045, sin(tt*0.04 + aSeed.x*30.0)*0.5, 0.0);
    float dx = mod(p.x - uCam0.x + 8.0, 16.0) - 8.0;
    p.x = uCam0.x + dx;
    edge = 1.0 - smoothstep(6.0, 8.0, abs(dx));
  } else {
    p = vec3((aSeed.x - 0.5)*52.0, 0.3 + aSeed.y*aSeed.y*14.0, -14.0 + aSeed.z*72.0);
    p += vec3(tt*0.12 + sin(tt*0.11 + aSeed.w*31.0)*1.4, sin(tt*0.09 + aSeed.x*23.0)*0.7, cos(tt*0.1 + aSeed.y*19.0)*1.4);
    float dx = mod(p.x + 26.0, 52.0) - 26.0;
    p.x = dx;
    edge = 1.0 - smoothstep(22.0, 26.0, abs(dx));
  }
  vec4 cp = uVP*vec4(p, 1.0);
  gl_Position = cp;
  float dist = max(cp.w, 0.1);
  float core = max(uPxK*(aKind > 0.5 ? 0.05 : 0.028)/dist, 1.0);
  float coc = uAper*abs(1.0 - uFocus/dist);
  vSz = core + coc;
  vKind = aKind;
  gl_PointSize = min(vSz + 2.0, uMaxPt);
  vec3 V = normalize(p - uCamPos);
  float cs = dot(V, uSunDir);
  float T = exp(-uFogDen*0.6*dist);
  float tw = 0.75 + 0.25*sin(tt*(0.6 + aSeed.w) + aSeed.z*20.0);
  vec3 c;
  if (aKind > 0.5){
    c = uSunCol*(pow(max(cs, 0.0), 420.0)*uSunAmt*1.1);
    if (uSeamSum > 0.001 && V.z < -1e-3) c += uSeamCol*seamAt(uCamPos.xy + V.xy*(-uCamPos.z/V.z))*0.5;
    c *= 0.11;
  } else {
    c = uSunCol*(sunVis(p)*phaseHG(cs, 0.55)*uSunAmt*7.0);
    if (uSeamSum > 0.001) c += seamGlow(p)*0.5;
    float occ = 0.0;
    if (p.z < HD && uCamPos.z > HD){
      float ta = (HD - uCamPos.z)/(p.z - uCamPos.z);
      occ = occ2D(mix(uCamPos.xy, p.xy, ta), 0.05, GAP);
      if (p.z < -HD){ float tb = (-HD - uCamPos.z)/(p.z - uCamPos.z); occ = max(occ, occ2D(mix(uCamPos.xy, p.xy, tb), 0.05, GAP)); }
    }
    c *= (1.0 - occ)*(core*core)/(vSz*vSz);
  }
  vCol = c*T*tw*edge;
}
`;
const FS_PART = FS_HEAD + `
in vec3 vCol;
in float vSz;
in float vKind;
out vec4 fragColor;
void main(){
  vec2 c = gl_PointCoord*2.0 - 1.0;
  float r = length(c)*(vSz + 2.0)/max(vSz, 1.0);
  float sh;
  if (vKind > 0.5){
    sh = (1.0 - smoothstep(0.7, 1.0, r))*(0.85 + 0.2*smoothstep(0.4, 0.8, r));
  } else {
    float aa = 2.0/max(vSz, 1.0);
    sh = mix(exp(-r*r*2.5), 1.0 - smoothstep(1.0 - aa, 1.0, r), smoothstep(2.5, 8.0, vSz));
  }
  fragColor = vec4(vCol*sh, 0.0);
}
`;

/* ================================================================
   数学
   ================================================================ */
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function hex(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); }
function perspective(fovY, aspect, n, f) {
  const t = 1 / Math.tan(fovY / 2);
  return [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0];
}
function mat4mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; }
  return o;
}
// 过给定点的单调三次曲线（不过冲、节点处不停顿）
function pchip(xs, ys) {
  const n = xs.length, d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]);
  return (x) => {
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], u = clamp((x - xs[i]) / h, 0, 1), u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * ys[i] + (u3 - 2 * u2 + u) * h * m[i] + (-2 * u3 + 3 * u2) * ys[i + 1] + (u3 - u2) * h * m[i + 1];
  };
}

/* ================================================================
   时间段调色（昼 → 午后 → 落日 → 蓝调 → 夜），线性空间里插值。
   落日那一段特意拉长：t 0.30 日轮触水、0.45 沉到一半、0.58 没尽。
   ================================================================ */
const KEYS = [
  { t: 0.00, zen: '#9aacba', mid: '#c4ccd1', hor: '#e4e2dc', glow: '#1c1813', fog: '#dddbd5', water: '#6f7c86', ridge: '#8f9aa4', cl: '#f5f4f0', cs: '#c4cbd0', sun: '#fff4e6', sunI: 1.4,  disk: '#fff6ea', diskI: 3.4, stars: 0,    fogDen: 0.0050, amb: 0.94, cloud: 0.30, shafts: 0.52, caus: 0.42, bloom: 0.09, vig: 0.10, glowAmt: 0 },
  { t: 0.26, zen: '#93a2b4', mid: '#c7c7cb', hor: '#e8dbd2', glow: '#4a3226', fog: '#ddd4cd', water: '#5d6872', ridge: '#8a8892', cl: '#f6e1d5', cs: '#b8b7c0', sun: '#ffe2c6', sunI: 1.55, disk: '#ffecd8', diskI: 3.0, stars: 0,    fogDen: 0.0056, amb: 0.84, cloud: 0.42, shafts: 0.30, caus: 0.30, bloom: 0.14, vig: 0.12, glowAmt: 0 },
  { t: 0.52, zen: '#4b5571', mid: '#8a8399', hor: '#c4a2a5', glow: '#7a4a46', fog: '#8f8392', water: '#2d333f', ridge: '#5d5768', cl: '#deaeab', cs: '#5d5a6e', sun: '#ffbaa0', sunI: 0.75, disk: '#ffc6b6', diskI: 2.2, stars: 0.04, fogDen: 0.0062, amb: 0.50, cloud: 0.55, shafts: 0.22, caus: 0.10, bloom: 0.26, vig: 0.16, glowAmt: 0.6 },
  { t: 0.78, zen: '#162036', mid: '#27304a', hor: '#434c67', glow: '#2a2536', fog: '#252b3d', water: '#121722', ridge: '#1d2231', cl: '#41455d', cs: '#1b2032', sun: '#c89a9c', sunI: 0.0,  disk: '#c89a9c', diskI: 0.0, stars: 0.50, fogDen: 0.0060, amb: 0.30, cloud: 0.35, shafts: 0.0,  caus: 0.0,  bloom: 0.46, vig: 0.20, glowAmt: 0.9 },
  { t: 1.00, zen: '#04060a', mid: '#070a11', hor: '#0e131c', glow: '#0a0c12', fog: '#0b0f16', water: '#05070b', ridge: '#06080d', cl: '#12161f', cs: '#07090e', sun: '#000000', sunI: 0.0,  disk: '#000000', diskI: 0.0, stars: 1.00, fogDen: 0.0058, amb: 0.20, cloud: 0.22, shafts: 0.0,  caus: 0.0,  bloom: 0.58, vig: 0.24, glowAmt: 1.0 },
];
const COLK = ['zen', 'mid', 'hor', 'glow', 'fog', 'water', 'ridge', 'cl', 'cs', 'sun', 'disk'];
for (const k of KEYS) for (const c of COLK) k[c] = hex(k[c]);
function palette(t) {
  let i = 0; while (i < KEYS.length - 2 && t > KEYS[i + 1].t) i++;
  const a = KEYS[i], b = KEYS[i + 1], u = sstep(a.t, b.t, t), o = {};
  for (const k in a) { if (k === 't') continue; o[k] = Array.isArray(a[k]) ? [lerp(a[k][0], b[k][0], u), lerp(a[k][1], b[k][1], u), lerp(a[k][2], b[k][2], u)] : lerp(a[k], b[k], u); }
  return o;
}
const SEAM_COL = hex('#f3eee4').map((v) => v * 2.1);
const SEAM_DIR = new Float32Array(32);
for (let k = 1; k <= 16; k++) { SEAM_DIR[(k - 1) * 2] = Math.cos(k * Math.PI / 17); SEAM_DIR[(k - 1) * 2 + 1] = Math.sin(k * Math.PI / 17); }
const SUN_R = 0.0132;
const seamOf = (t) => sstep(0.44, 0.94, t);        // 手动拖 / 按时间：缝光跟着昼夜进度走

// 可打断的补间：从当前值、当前速度接着走（三次 Hermite）
class Param {
  constructor(v) { this.v = v; this.vel = 0; this.a = null; }
  set(v) { this.v = v; this.vel = 0; this.a = null; }
  get moving() { return !!this.a; }
  to(target, dur, delay = 0) {
    if (Math.abs(target - this.v) < 1e-4 && !this.a) { this.v = target; return; }
    const moving = Math.abs(this.vel) > 1e-3;
    const span = Math.abs(target - this.v);
    this.a = { from: this.v, v0: this.vel, to: target, dur: Math.max(0.25, dur * Math.max(0.4, span)), delay: moving ? 0 : delay, t: 0 };
  }
  update(dt) {
    const a = this.a; if (!a) { this.vel = 0; return; }
    a.t += dt;
    if (a.t < a.delay) { this.vel = 0; return; }
    const u = (a.t - a.delay) / a.dur;
    if (u >= 1) { this.v = a.to; this.vel = 0; this.a = null; return; }
    const u2 = u * u, u3 = u2 * u, m0 = a.v0 * a.dur;
    this.v = (2 * u3 - 3 * u2 + 1) * a.from + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * a.to;
    this.vel = ((6 * u2 - 6 * u) * a.from + (3 * u2 - 4 * u + 1) * m0 + (-6 * u2 + 6 * u) * a.to) / a.dur;
  }
}

/* ================================================================
   引擎
   ================================================================ */
function create(canvas, opt = {}) {
  const host = canvas;
  const fail = (m) => { if (opt.onError) opt.onError(m); else console.error(m); };
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  if (!gl) { fail('这个浏览器不支持 WebGL2，看不到壁纸。'); return null; }
  const HDR = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  const PAR = gl.getExtension('KHR_parallel_shader_compile');
  const MAX_PT = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] || 64;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = matchMedia('(pointer: coarse)').matches;
  // 开机入场（web/src/lib/boot）：父页的共享对象。挂上时它在演，这一页就不做自己的入场推近
  const intro = (() => { try { return parent !== window && parent.__bootIntro ? parent.__bootIntro : null; } catch { return null; } })();
  const bootShow = !!(intro && intro.active);

  // —— 着色器：先全部发起编译，等驱动在后台编完再用（不卡住页面） ——
  function begin(vsSrc, fsSrc, label) {
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = mk(gl.VERTEX_SHADER, vsSrc), fs = mk(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, 'aPos'); gl.bindAttribLocation(p, 0, 'aSeed'); gl.bindAttribLocation(p, 1, 'aKind');
    gl.linkProgram(p);
    return { p, vs, fs, label, src: { vs: vsSrc, fs: fsSrc }, U: {} };
  }
  function finish(pr) {
    if (!gl.getProgramParameter(pr.p, gl.LINK_STATUS)) {
      let msg = pr.label + ' 链接失败\n' + (gl.getProgramInfoLog(pr.p) || '');
      for (const k of ['vs', 'fs']) {
        const s = pr[k];
        if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) continue;
        const log = gl.getShaderInfoLog(s) || '', lines = pr.src[k].split('\n'), m = /ERROR: \d+:(\d+)/.exec(log);
        let ctx = '';
        if (m) { const ln = +m[1], a = Math.max(0, ln - 3); ctx = lines.slice(a, ln + 2).map((l, i) => (a + i + 1) + ': ' + l).join('\n'); }
        msg += '\n' + pr.label + '.' + k + '\n' + log + '\n' + ctx;
      }
      throw new Error(msg);
    }
    const n = gl.getProgramParameter(pr.p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(pr.p, i); pr.U[info.name.replace(/\[0\]$/, '')] = { loc: gl.getUniformLocation(pr.p, info.name), type: info.type, size: info.size }; }
  }
  function setU(prog, vals) {
    for (const k in vals) {
      const u = prog.U[k]; if (!u) continue;
      const v = vals[k];
      switch (u.type) {
        case gl.FLOAT: if (u.size > 1) gl.uniform1fv(u.loc, v); else gl.uniform1f(u.loc, v); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break;
        case gl.INT: case gl.SAMPLER_2D: case gl.BOOL: gl.uniform1i(u.loc, v); break;
      }
    }
  }
  const t0c = performance.now();
  const P = {
    main: begin(VS_QUAD, FS_MAIN, 'main'), vol: begin(VS_QUAD, FS_VOL, 'vol'), blur: begin(VS_QUAD, FS_BLUR, 'blur'), pre: begin(VS_QUAD, FS_PRE, 'pre'),
    down: begin(VS_QUAD, FS_DOWN, 'down'), up: begin(VS_QUAD, FS_UP, 'up'), final: begin(VS_QUAD, FS_FINAL, 'final'), part: begin(VS_PART, FS_PART, 'particles'),
  };

  function makeRT(w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (HDR) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }
  const freeRT = (rt) => { if (rt) { gl.deleteTexture(rt.tex); gl.deleteFramebuffer(rt.fb); } };

  // 全屏三角形
  const quadVAO = gl.createVertexArray();
  gl.bindVertexArray(quadVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  // 粒子
  const N_DUST = 280, N_BOKEH = 26;
  const partVAO = gl.createVertexArray();
  gl.bindVertexArray(partVAO);
  {
    let s = 0x5eed1;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const N = N_DUST + N_BOKEH, seeds = new Float32Array(N * 4), kinds = new Float32Array(N);
    for (let i = 0; i < N; i++) { seeds[i * 4] = rnd(); seeds[i * 4 + 1] = rnd(); seeds[i * 4 + 2] = rnd(); seeds[i * 4 + 3] = rnd(); kinds[i] = i >= N_DUST ? 1 : 0; }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, kinds, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
  }
  gl.bindVertexArray(null);

  function pass(prog, rt, uniforms, textures) {
    gl.useProgram(prog.p);
    if (rt) { gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fb); gl.viewport(0, 0, rt.w, rt.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); }
    let unit = 0; const tv = {};
    if (textures) for (const k in textures) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, textures[k]); tv[k] = unit++; }
    setU(prog, uniforms); setU(prog, tv);
    gl.bindVertexArray(quadVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* ---------- 状态 ---------- */
  const S = {
    mode: 'light',            // light | dark | time | scrub
    tSun: new Param(0),       // 昼夜进度 0 昼 → 1 夜
    L: new Param(0),          // 缝光进度
    star: new Param(0),       // 星星比天色慢半拍
    dirUp: true,              // 缝光是在亮起来（左→右、先闪一下）还是在熄
    slow: false, parallax: false, amp: 1, eco: true, quality: coarse ? 0 : 1, still: false,
    ptr: { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, last: -1e9 },
    nightClock: 0, pulse: { theta: 10, amp: 0 },
    flash: 1,                                // 缝光点着那一瞬的过亮还算不算（天色停在半路时不算，否则有一道缝一直过亮着）
    simTime: 20 + Math.random() * 300,       // 每次进来是另一片水
  };
  let wasDark = false, hostFps = Infinity, hostPaused = false;

  function setTheme(m, o = {}) {
    S.mode = m === 'dark' ? 'dark' : 'light';
    const toDark = S.mode === 'dark';
    S.dirUp = toDark;
    if (o.instant) { S.tSun.set(toDark ? 1 : 0); S.L.set(toDark ? 1 : 0); S.star.set(toDark ? 1 : 0); wasDark = toDark; need = true; return; }
    const D = 0.45;
    if (toDark) {
      // 入夜约 3 秒：日轮落下去 → 沉到一半时第一道缝点亮 → 天暗透，星星陆续出来（比天色晚半拍收尾）
      S.tSun.to(1, reduced ? D : 3.0);
      S.L.to(1, reduced ? D : 1.7, reduced ? 0 : 1.2);
      S.star.to(1, reduced ? D : 1.5, reduced ? 0 : 1.9);
    } else {
      // 天亮约 2.8 秒：星先隐，天亮起来，缝光由右向左熄，日轮最后升出水平线
      S.tSun.to(0, reduced ? D : 2.8);
      S.L.to(0, reduced ? D : 1.0, reduced ? 0 : 0.45);
      S.star.to(0, reduced ? D : 0.6);
    }
  }
  function scrub(t) { S.mode = 'scrub'; t = clamp(t, 0, 1); S.tSun.set(t); S.L.set(seamOf(t)); S.star.set(1); S.dirUp = true; wasDark = t > 0.5; need = true; }
  // 天色停在昼夜之间的某一处。宿主开着「跟着时间变化」时每隔一会儿送一次：t 0 昼 … 1 夜；up = 这会儿是在入夜还是天在亮。
  // 离眼下的画面近就直接落过去（每次只挪一点点，看不出跳）；离得远就像换主题那样演过去，路程多长演多久。
  function setSky(t, o = {}) {
    t = clamp(+t || 0, 0, 1);
    const up = o.up !== false, L = up ? seamOf(t) : sstep(0.5, 0.8, t), st = t > 0.02 ? 1 : 0;
    S.mode = 'sky'; S.dirUp = up;
    const far = Math.abs(t - S.tSun.v) > 0.03 || Math.abs(L - S.L.v) > 0.06;
    if (o.instant || !far) { S.tSun.set(t); S.L.set(L); S.star.set(st); if (o.instant) wasDark = t > 0.5; need = true; return; }
    S.tSun.to(t, reduced ? 0.45 : 3.0);
    S.L.to(L, reduced ? 0.45 : 1.7);
    S.star.to(st, reduced ? 0.45 : 1.5);
  }

  /* ---------- 尺寸与取景 ---------- */
  let W = 0, H = 0, RT = null, renderScale = 1, dynK = 1, CAM = null, sunElOf = null;
  const BUDGET = [0.9e6, 2.3e6, 6.5e6];
  function resize() {
    const r = host.getBoundingClientRect();
    const cssW = Math.max(1, r.width), cssH = Math.max(1, r.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = cssW * dpr, h = cssH * dpr;
    const k = Math.min(1, Math.sqrt(BUDGET[S.quality] / (w * h))) * dynK;
    renderScale = k * dpr;
    w = Math.max(2, Math.round(w * k)); h = Math.max(2, Math.round(h * k));
    if (w === W && h === H && RT) return;
    W = w; H = h;
    canvas.width = W; canvas.height = H;
    if (RT) { freeRT(RT.scene); freeRT(RT.volA); freeRT(RT.volB); RT.bloom.forEach(freeRT); }
    const hw = Math.max(1, W >> 1), hh = Math.max(1, H >> 1);
    RT = { scene: makeRT(W, H), volA: makeRT(hw, hh), volB: makeRT(hw, hh), bloom: [] };
    let bw = hw, bh = hh;
    for (let i = 0; i < 6; i++) { RT.bloom.push(makeRT(bw, bh)); bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1); }
    frameCamera();
    need = true; skipPerf = 30;
  }
  function frameCamera() {
    const aspect = W / H;
    const fovY = lerp(30, 50, sstep(1.25, 0.5, aspect)) * Math.PI / 180;
    const tanY = Math.tan(fovY / 2), tanX = tanY * aspect;
    const R = 9.3 + 1.15;
    // 圆占画面多大：桌面给天和水留白；手机让圆撑满宽度，把屏幕正中那簇图标围在里面
    let D = R / (lerp(0.56, 0.50, sstep(0.6, 1.2, aspect)) * tanY);
    D = Math.max(D, R / (lerp(0.94, 0.84, sstep(0.6, 1.2, aspect)) * tanX));
    const camH = 0.031 * D;                         // 镜头压低到贴近水面，倒影才接近完整对称
    const yaw = lerp(0.05, 0.085, sstep(0.6, 1.3, aspect));
    const pos = [-Math.tan(yaw) * D, camH, D];
    const horiz = Math.hypot(pos[0], pos[2]);
    const yc = lerp(0.50, 0.535, sstep(0.6, 1.3, aspect));   // 圆心（拱脚的水线）落在画面的哪个高度
    const angAim = Math.atan2(-camH, horiz) - Math.atan((1 - 2 * yc) * tanY);
    const fwd = norm([-pos[0], 0, -pos[2]]);
    const aim = [pos[0] + fwd[0] * horiz, camH + Math.tan(angAim) * horiz, pos[2] + fwd[2] * horiz];
    // 白天的太阳：从镜头看过去，在拱圈里 58% 高处、正对拱的中轴
    const Ld = norm(sub([0, 0.58 * (9.3 - 1.15), 0], pos));
    const elDay = Math.asin(Ld[1]);
    CAM = { fovY, tanX, tanY, D, pos, aim, az: Math.atan2(Ld[0], -Ld[2]) };
    sunElOf = pchip([0, 0.30, 0.45, 0.58, 1], [elDay, SUN_R, 0, -SUN_R, -0.22]);
  }

  /* ---------- 帧 ---------- */
  let need = true, lastNow = performance.now(), lastRender = 0, frames = 0, fpsT = 0, fps = 0, first = true, running = false, raf = 0;
  let bootT = 0, slowN = 0, perfN = 0, skipPerf = 60;
  // —— 不出帧的 vsync 不进来（做法同 moondust.js）——
  // 空闲 30 帧、失焦 20 帧时，原来每个 vsync 都挂一次 RAF、积分一步再按上限 return，120Hz 屏上每秒 90 次空转，
  // 同源 iframe 每次空转都拖着宿主整页走一遍主帧生命周期。现在先往后推算：接下来几个 vsync 既不到出帧时刻、帧率上限也不会变
  // （视差弹簧、过桥光照样逐 vsync 推一遍），就用计时器睡到那一刻前 1.5 个 vsync 再挂 RAF——计时器晚一点也赶得上同一个 vsync；
  // 醒来把睡掉的 vsync 按间隔分成同样多的子步补积分，出帧的时刻和出帧时的状态都和逐 vsync 跑一样。
  // 外面的入口（视差、换主题、调参……）进来先把已经过去的 vsync 补积分（settle），改完再重新推算一次（kick）：该提帧的当场挂 RAF。
  let vsync = 1000 / 60, napTimer = 0, napped = false, napSpan = 0, chain = false, rBusy = false, rafOff = 0, onRaf = false;
  const vsyncWin = [], offWin = [];
  // RAF 的时间戳和这一页的 performance.now() 不一定是同一根时间轴：嵌在主页里时 RAF 时间戳按主页的时间原点算，
  // 比 iframe 自己的 performance.now() 恒定快（或慢）一截（iframe 晚创建多久就差多久，几百毫秒常见）。
  // 推算出来的时刻（lastNow、出帧时刻）都在 RAF 那根轴上，要和「此刻」比就得先换过去。回调总晚于帧的起点，
  // 所以「时间戳 − 回调时的 performance.now()」恒小于等于真实偏差，取最近十几次的最大值最接近；剩下的误差是回调最少迟到的那几毫秒，
  // 只会让计时器醒得略晚，吃的是 1.5 个 vsync 的余量
  function sampleOff(d) {
    offWin.push(d); if (offWin.length > 16) offWin.shift();
    rafOff = Math.max(...offWin);
  }
  const rafNow = () => performance.now() + rafOff;
  // vsync 间隔从相邻两次 RAF 的时间戳量（屏幕可能是 60 / 90 / 120Hz，也可能中途切换）；取最近几次的中位数，偶尔掉一帧不带偏
  function sampleVsync(ms) {
    if (!(ms > 2 && ms < 60)) return;
    vsyncWin.push(ms); if (vsyncWin.length > 9) vsyncWin.shift();
    const s = vsyncWin.slice().sort((a, b) => a - b); vsync = s[s.length >> 1];
  }
  // 这一刻的帧率上限（vx / vy、pAmp 单独传进来：往后推算时用推出来的值）；rBusy 留给推算用
  function rates(now, vx, vy, pAmp) {
    const show = !!(intro && intro.active);                       // 开机演出：不限帧
    const opening = !bootShow && now - bootT < 2600;
    const active = show || opening || S.tSun.moving || S.L.moving || S.star.moving || S.slow || (now - S.ptr.last < 1600) || Math.hypot(vx, vy) > 0.002 || pAmp > 0.01;
    rBusy = active;
    return show ? 240 : Math.min((S.eco && !active && !need) ? 30 : 120, hostFps);
  }
  // 从 lastNow 那个 vsync 往后推，找第一个「要出帧或帧率上限会变」的 vsync；值得睡（至少省下一个 vsync）就返回计时器该等多久，否则 0
  function napDelay() {
    // onRaf：lastNow 是 RAF 时间戳（露面时同步补画的那一帧拿的是 performance.now()，不在同一根轴上，那一回不睡）
    if (!onRaf || document.hidden || vsyncWin.length < 5 || offWin.length < 5) return 0;
    // 开机演出期间每帧都要跟着推镜；iframe 刚挂上的头几秒演出可能才开始，也不睡
    if (intro && (intro.active || performance.now() - bootT < 3000)) return 0;
    const v = vsync, dt = Math.min(0.1, v / 1000), w = 4.2, p = S.ptr;
    const tx = S.parallax ? p.tx * S.amp : 0, ty = S.parallax ? p.ty * S.amp : 0;
    const night = S.L.v > 0.985 && !S.L.moving && !reduced;
    let x = p.x, y = p.y, vx = p.vx, vy = p.vy, nc = S.nightClock;
    const pl = { theta: S.pulse.theta, amp: S.pulse.amp };
    let j = 1;
    for (; j <= 48; j++) {
      const t = lastNow + j * v, cap = rates(t, vx, vy, pl.amp);
      if (rBusy || t - lastRender >= 1000 / cap - 3) break;
      // 照 update() 推一个 vsync（只推会影响帧率上限的两样，式子一字不差）
      vx += (w * w * (tx - x) - 2 * w * vx) * dt; vy += (w * w * (ty - y) - 2 * w * vy) * dt;
      x += vx * dt; y += vy * dt;
      if (night) { nc += dt; pulseAt(nc, pl); } else pl.amp *= Math.exp(-dt * 6);
    }
    const at = lastNow + (j - 1.5) * v;
    if (at <= lastNow + v) return 0;
    napSpan = j * v;
    return Math.max(1, at - rafNow());
  }
  // 每次 RAF 回调末尾、外面的入口改完之后：要么挂下一个 RAF，要么睡
  function plan() {
    clearTimeout(napTimer); napTimer = 0;
    if (!running || hostPaused) return;
    const d = napDelay();
    if (d > 0) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      napped = true;
      napTimer = setTimeout(() => { napTimer = 0; if (running && !hostPaused && !raf) raf = requestAnimationFrame(frame); }, d);
      return;
    }
    if (!raf) { raf = requestAnimationFrame(frame); chain = !napped && onRaf; }
  }
  // 睡着时外面改状态：先把已经过去的 vsync 按原来的状态补积分（它们本该在改之前就走完），lastNow 落到最近那个 vsync 上
  function settle() {
    if (!napped || !running || hostPaused) return;
    const v = vsync, t = rafNow(), k = Math.floor((t - lastNow) / v);
    if (k <= 0 || t - lastNow > napSpan + 1.5 * v) return;   // 超出预计的睡眠窗口（切后台、长卡顿）：交给下一帧，照原来那样走一步
    for (let i = 0; i < k; i++) step(v);
    lastNow += k * v; napSpan -= k * v;
  }
  function kick() { if (napped) plan(); }
  // 外面的入口：改之前 settle、改完 kick
  const poke = (fn) => function (...a) { settle(); try { return fn.apply(this, a); } finally { kick(); } };
  function seamLevels(t) {
    const L = S.L.v, out = new Float32Array(16), spread = 2.2;
    let sum = 0;
    for (let k = 1; k <= 16; k++) {
      const u = (16 - k) / 15;                       // 左岸（k 大）先亮
      const x = clamp(L * (1 + spread) - u * spread, 0, 1);
      let lv = 1 - Math.pow(1 - x, 3);
      if (S.dirUp && !reduced && x > 0 && x < 1) lv += 0.9 * S.flash * Math.exp(-Math.pow((x - 0.3) / 0.15, 2));   // 点着的一瞬先过亮，再落回常亮
      lv *= 0.93 + 0.07 * Math.sin(t * 0.8 + k * 1.9);                                                    // 极慢的呼吸，各道错开
      lv *= 1 + S.pulse.amp * 1.5 * Math.exp(-Math.pow((k * Math.PI / 17 - S.pulse.theta) / 0.12, 2));    // 过桥光经过时跟着亮一下
      out[k - 1] = lv; sum += lv;
    }
    return { out, sum };
  }
  // 过桥光走到哪、多亮（nc = 入夜后走了多少秒）；update() 和往后推算共用这一份
  function pulseAt(nc, o) {
    const per = 9, travel = 2.8, ph = (nc - 2.2) % per;
    if (nc > 2.2 && ph < travel) {
      const u = ph / travel, e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      o.theta = Math.PI + 0.35 - (Math.PI + 0.7) * e;
      o.amp = Math.pow(Math.sin(Math.PI * u), 0.6);
    } else o.amp = 0;
  }
  function update(dt, dtReal) {
    S.tSun.update(dt); S.L.update(dt); S.star.update(dt);
    S.flash += ((S.mode !== 'sky' || S.L.moving ? 1 : 0) - S.flash) * (1 - Math.exp(-dtReal * 2.5));
    const dk = S.tSun.v > 0.5;
    if (dk !== wasDark) { wasDark = dk; try { if (window.onthemecross) window.onthemecross(dk); } catch {} }
    // 夜里每 9 秒一束光沿拱从此岸走到彼岸
    if (S.L.v > 0.985 && !S.L.moving && !reduced) { S.nightClock += dt; pulseAt(S.nightClock, S.pulse); }
    else { S.nightClock = 0; S.pulse.amp *= Math.exp(-dt * 6); }
    // 视差：临界阻尼弹簧
    const p = S.ptr, w = 4.2, tx = S.parallax ? p.tx * S.amp : 0, ty = S.parallax ? p.ty * S.amp : 0;
    p.vx += (w * w * (tx - p.x) - 2 * w * p.vx) * dtReal; p.vy += (w * w * (ty - p.y) - 2 * w * p.vy) * dtReal;
    p.x += p.vx * dtReal; p.y += p.vy * dtReal;
  }
  // 一个 vsync 的积分
  function step(ms) {
    const dtReal = Math.min(0.1, ms / 1000), speed = S.slow ? 0.25 : 1;
    if (!S.still) S.simTime += dtReal * speed;
    update(dtReal * speed, dtReal);
  }
  // 暂停时 plan() 不再续，只画这一帧（启动时已被盖住也要有第一帧）；try / finally：这一帧出错也照样续上。
  // sync：setFps 露面时直接调的，now 是 performance.now()，不是 RAF 时间戳
  function frame(now, sync) {
    if (!running) return;
    raf = 0; onRaf = !sync;
    if (onRaf) sampleOff(now - performance.now());
    try { tick(now); } finally { plan(); }
  }
  function tick(now) {
    const span = now - lastNow;
    // 睡过来的：睡掉的那几个 vsync 先补上（原来它们也只积分、不出帧）；超出预计窗口的（切后台、长卡顿）照原来那样只走一步。
    // k = 0：输入进来时 settle 已经把这个 vsync 算进去了（输入和这一帧挨得很近），不再重复积分
    let k = 1;
    if (napped) { if (span <= napSpan + 1.5 * vsync) k = Math.max(0, Math.round(span / vsync)); }
    else if (chain) sampleVsync(span);
    napped = chain = false;
    for (let i = 1; i < k; i++) step(span / k);
    lastNow = now;
    const show = !!(intro && intro.active);
    const cap = rates(now, S.ptr.vx, S.ptr.vy, S.pulse.amp);
    if (k > 0) step(span / k);
    if (now - lastRender < 1000 / cap - 3) return;
    // 跟不上就自动降一档渲染分辨率（只降不升；换画质档时复位）
    if (cap > 30 && !show && skipPerf-- <= 0) {
      perfN++; if (now - lastRender > 24) slowN++;
      if (perfN >= 40) { if (slowN >= 26 && dynK > 0.5) { dynK = Math.max(0.5, dynK * 0.82); resize(); } perfN = slowN = 0; }
    }
    lastRender = now; need = false;
    draw(S.simTime, now);
    try { if (window.__fluxFrame) window.__fluxFrame(); } catch {}
    frames++;
    if (now - fpsT > 1000) { fps = frames * 1000 / (now - fpsT); frames = 0; fpsT = now; }
    if (first) { first = false; if (intro) intro.ready = true; if (opt.onFirstFrame) opt.onFirstFrame(); }
  }

  function draw(time, now) {
    const tS = S.tSun.v, pal = palette(tS);
    const el = sunElOf(tS);
    const sunDir = [Math.cos(el) * Math.sin(CAM.az), Math.sin(el), -Math.cos(el) * Math.cos(CAM.az)];
    const sunUp = sstep(-0.045, 0.01, el);
    const sunCol = mul(pal.sun, pal.sunI * sunUp);
    // 镜头：入场时从略远处推近；之后是视差和极慢的呼吸
    const D = CAM.D, br = reduced ? 0 : 1;
    const iu = clamp((now - bootT) / 2400, 0, 1), ie = reduced || bootShow ? 1 : 1 - Math.pow(1 - iu, 3);
    const f0 = norm(sub(CAM.aim, CAM.pos)), r0 = norm(cross(f0, [0, 1, 0])), u0 = cross(r0, f0);
    let pos = add(CAM.pos, mul(f0, -(1 - ie) * 0.075 * D));
    pos = add(pos, mul(r0, (S.ptr.x * 0.032 + br * Math.sin(time * 0.05) * 0.005) * D));
    pos = add(pos, mul(u0, (-S.ptr.y * 0.011 + br * Math.sin(time * 0.037 + 1.3) * 0.0025) * D));
    pos[1] = Math.max(pos[1], 0.25);
    const f = norm(sub(CAM.aim, pos)), r = norm(cross(f, [0, 1, 0])), u = cross(r, f);
    const camRot = new Float32Array([r[0], r[1], r[2], u[0], u[1], u[2], -f[0], -f[1], -f[2]]);
    const seams = seamLevels(time);
    // 开机推镜：和流光同一台相机（drift.js 的 Dd / (Dd + Z·(1 − e))），以门心为原点缩放
    const cam = intro && intro.active ? intro.cam : null;
    let zoom = [0, 0, 1];
    if (cam) { const rc = canvas.getBoundingClientRect(); zoom = [cam.cx / Math.max(1, rc.width) * 2 - 1, 1 - cam.cy / Math.max(1, rc.height) * 2, 2.4 / (2.4 + cam.Z * (1 - cam.e))]; }
    const common = { uZoom: zoom, uTime: time, uSunDir: sunDir, uSunCol: sunCol, uSeam: seams.out, uSeamSum: seams.sum, uSeamDir: SEAM_DIR, uSeamCol: SEAM_COL, uFogDen: pal.fogDen };
    const themed = S.mode === 'light' || S.mode === 'dark';
    // 1. 主场景
    pass(P.main, RT.scene, Object.assign({}, common, {
      uRes: [W, H], uCamPos: pos, uCamRot: camRot, uTanFov: [CAM.tanX, CAM.tanY], uYaw: Math.atan2(f[0], -f[2]),
      uZen: pal.zen, uMid: pal.mid, uHor: pal.hor, uGlow: pal.glow, uFogCol: pal.fog, uWater: pal.water, uRidge: pal.ridge,
      uCloudLit: pal.cl, uCloudShade: pal.cs, uDiskCol: mul(pal.disk, pal.diskI), uSquash: 0.15 * (1 - sstep(0, 0.045, el)),
      uStars: pal.stars * (themed ? S.star.v : 1), uCloudAmt: pal.cloud, uAmb: pal.amb, uCaus: pal.caus * sunUp, uWind: 1.0, uApGlow: pal.shafts * sunUp,
      uPulse: [S.pulse.theta, S.pulse.amp * S.L.v, 1.7],
    }));
    // 2. 粒子（加到场景上，alpha 里的深度不动）
    const view = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, pos), -dot(u, pos), dot(f, pos), 1];
    const vp = mat4mul(perspective(CAM.fovY, W / H, 0.3, 2000), view);
    gl.useProgram(P.part.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, RT.scene.fb); gl.viewport(0, 0, W, H);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.colorMask(true, true, true, false);
    setU(P.part, Object.assign({}, common, {
      uVP: new Float32Array(vp), uCamPos: pos, uCam0: CAM.pos, uFocus: Math.hypot(pos[0], pos[1] - 4, pos[2]),
      uAper: 9 * H / 1080, uPxK: (H / 2) / CAM.tanY, uMaxPt: MAX_PT, uSunAmt: pal.shafts * sunUp,
    }));
    gl.bindVertexArray(partVAO);
    if (!cam) gl.drawArrays(gl.POINTS, 0, N_DUST + N_BOKEH);       // 推镜时不画浮尘（它们走的是另一套投影）
    gl.colorMask(true, true, true, true); gl.disable(gl.BLEND);
    // 3. 体积光（半分辨率）+ 模糊
    pass(P.vol, RT.volA, Object.assign({}, common, {
      uOutRes: [RT.volA.w, RT.volA.h], uCamPos: pos, uCamRot: camRot, uTanFov: [CAM.tanX, CAM.tanY],
      uSunAmt: pal.shafts * sunUp, uGlowAmt: pal.glowAmt * 1.7, uSteps: S.quality === 0 ? 28 : S.quality === 1 ? 40 : 52,
    }), { uScene: RT.scene.tex });
    pass(P.blur, RT.volB, { uOutRes: [RT.volB.w, RT.volB.h], uDir: [1.4 / RT.volA.w, 0] }, { uTex: RT.volA.tex });
    pass(P.blur, RT.volA, { uOutRes: [RT.volA.w, RT.volA.h], uDir: [0, 1.4 / RT.volB.h] }, { uTex: RT.volB.tex });
    // 4. 泛光
    const B = RT.bloom;
    pass(P.pre, B[0], { uOutRes: [B[0].w, B[0].h], uSrcTexel: [0.5 / W, 0.5 / H], uThresh: HDR ? 0.95 : 0.8, uKnee: 0.45 }, { uScene: RT.scene.tex, uVol: RT.volA.tex });
    for (let i = 1; i < B.length; i++) pass(P.down, B[i], { uOutRes: [B[i].w, B[i].h], uSrcTexel: [1 / B[i - 1].w, 1 / B[i - 1].h] }, { uTex: B[i - 1].tex });
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = B.length - 1; i > 0; i--) pass(P.up, B[i - 1], { uOutRes: [B[i - 1].w, B[i - 1].h], uSrcTexel: [1 / B[i].w, 1 / B[i].h] }, { uTex: B[i].tex });
    gl.disable(gl.BLEND);
    // 5. 合成到屏幕
    pass(P.final, null, { uOutRes: [W, H], uBloomAmt: pal.bloom, uExposure: lerp(0.84, 1.0, ie), uVignette: pal.vig },
      { uScene: RT.scene.tex, uVol: RT.volA.tex, uBloom: B[0].tex });
  }

  /* ---------- 输入 ---------- */
  // 视差的输入由宿主算好送进来（主页里这一页不收指针事件；手机的陀螺仪也在宿主那边积分）。单独打开调试时自己跟鼠标。
  const tilt = (x, y) => { S.ptr.tx = clamp(+x || 0, -1.2, 1.2); S.ptr.ty = clamp(+y || 0, -1.2, 1.2); S.ptr.last = performance.now(); };
  const standalone = (() => { try { return parent === window; } catch { return true; } })();
  if (standalone) {
    S.parallax = true;
    window.addEventListener('pointermove', poke((e) => tilt((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1)));
    document.addEventListener('pointerleave', poke(() => tilt(0, 0)));
  }
  // 尺寸变了当场补画一帧：改画布宽高会清空它，等下一个 RAF 就会闪一帧底色
  const ro = new ResizeObserver(poke((es) => {
    if (!running) return;
    // 宿主把主页 display:none（被分页盖住）时这块量出来是 0：别跟着缩成 2×2、把全部渲染目标（连流体）清掉重建，
    // 露面时尺寸原样回来就什么都不用做（12-05 真机：原来每次开 / 收分页白白 20–66ms 主线程 + 一整套纹理重新分配）。同 drift.js
    const box = es[es.length - 1]?.contentRect;
    if (box && (box.width < 2 || box.height < 2)) return;
    resize();
    if (need) { need = false; lastRender = performance.now(); draw(S.simTime, lastRender); try { if (window.__fluxFrame) window.__fluxFrame(); } catch {} }
  }));
  ro.observe(host);
  // 睡着时切到后台：计时器别留着。照原来的样子挂一个 RAF 等回前台（回来那一帧照原来只走一步）
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || !napTimer) return;
    settle(); clearTimeout(napTimer); napTimer = 0; napped = false;
    if (running && !hostPaused && !raf) { raf = requestAnimationFrame(frame); chain = false; }
  });
  // GPU 进程重启：上下文回来时全部资源都得重建，整页重载最干净（桌面主页另有自己的整组重挂，见 DesktopHome 的 gpuEpoch）
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); running = false; cancelAnimationFrame(raf); clearTimeout(napTimer); napTimer = 0; });
  canvas.addEventListener('webglcontextrestored', () => { location.reload(); });

  /* ---------- 接口 ---------- */
  const api = {
    S, setTheme, setSky, scrub, resize, tilt,
    get dark() { return S.tSun.v > 0.5; },
    get progress() { return S.tSun.v; },
    get stats() { return { fps, W, H, scale: renderScale, dyn: dynK, hdr: HDR }; },
    setParallax(on, amp) {
      S.parallax = !!on;
      if (amp != null) S.amp = clamp(+amp || 0, 0, 2);
      if (!on) { S.ptr.tx = 0; S.ptr.ty = 0; }
      S.ptr.last = performance.now();
    },
    setFps(v) {
      settle();
      v = Number(v); hostFps = v > 0 ? v : Infinity;
      // 同月尘：被盖住时停循环、停时钟，露面当场同步补画一帧
      const pause = hostFps <= 1;
      if (pause === hostPaused) { kick(); return; }   // 失焦 20 ↔ 不限：帧率上限变了，重新推算
      hostPaused = pause;
      if (!running) return;
      cancelAnimationFrame(raf); raf = 0; clearTimeout(napTimer); napTimer = 0; napped = chain = false;
      if (!pause) { lastNow = performance.now(); lastRender = 0; frame(lastNow, true); }
    },
    set(o) {
      for (const k of ['slow', 'eco', 'still']) if (k in o) S[k] = o[k];
      if ('quality' in o && o.quality !== S.quality) { S.quality = o.quality; dynK = 1; W = 0; if (running) resize(); }
      need = true;
    },
  };

  // 会改帧率上限或模拟状态的对外接口都过一遍 poke（setFps 自己处理；只读的 dark / progress / stats 不用）
  for (const k of ['setTheme', 'setSky', 'scrub', 'resize', 'tilt', 'setParallax', 'set']) api[k] = poke(api[k]);

  /* ---------- 启动：等着色器在后台编完 ---------- */
  const list = Object.values(P);
  (function wait() {
    if (PAR && !list.every((pr) => gl.getProgramParameter(pr.p, PAR.COMPLETION_STATUS_KHR))) { requestAnimationFrame(wait); return; }
    try { list.forEach(finish); } catch (e) { fail(String(e.message || e)); return; }
    running = true; bootT = lastNow = performance.now();
    resize();
    raf = requestAnimationFrame(frame);
  })();
  return api;
}

/* ================================================================
   挂到页面上
   ================================================================ */
const canvas = document.getElementById('canvas');
const q = new URLSearchParams(location.search);
const host = (() => { try { return parent !== window ? parent : null; } catch { return null; } })();
let theme = q.get('theme');
if (theme !== 'light' && theme !== 'dark') { try { theme = host && host.__wpTheme ? host.__wpTheme() : null; } catch { theme = null; } }
if (theme !== 'light' && theme !== 'dark') theme = 'light';
// 宿主开着「跟着时间变化」：第一帧就落在这会儿的天色上
let sky = null;
if (!q.has('theme') && !q.has('t')) { try { sky = host && host.__wpSky ? host.__wpSky() : null; } catch { sky = null; } }
if (sky && isFinite(sky.t)) theme = sky.t > 0.5 ? 'dark' : 'light'; else sky = null;
// 第一帧出来之前露出的是这一页的底色：按主题铺成和画面接近的颜色，不闪黑也不闪白
const BG = { light: '#dcdad4', dark: '#070a10' };
document.documentElement.style.background = document.body.style.background = BG[theme];
// 开机演出里门洞后面第一眼就该是画面，不淡入
let booting = false;
try { booting = !!(host && host.__bootIntro && host.__bootIntro.active); } catch {}
if (booting) canvas.style.transition = 'none';

const wp = create(canvas, { onFirstFrame() { canvas.style.opacity = '1'; } });
if (wp) {
  wp.setTheme(theme, { instant: true });
  if (sky) wp.setSky(sky.t, { up: sky.up, instant: true });
  if (q.has('t')) wp.scrub(Number(q.get('t')));
  if (q.get('still') === '1') { wp.S.simTime = 37; wp.set({ still: true }); }
  if (q.has('q')) wp.set({ quality: clamp(Number(q.get('q')) | 0, 0, 2) });
  window.moonbridge = wp;
  window.wallpaperPropertyListener = {
    applyUserProperties() {},
    applyGeneralProperties(p) { if (p && 'fps' in p) wp.setFps(p.fps); },
  };
  window.__freeze = (t) => wp.scrub(t);
}
})();
