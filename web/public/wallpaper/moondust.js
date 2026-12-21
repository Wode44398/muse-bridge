// 壁纸「月尘」——月桥的悬浊液版本：同一座桥、同一段昼夜，画面换成悬在液体里的几十万颗小颗粒。一张壁纸管明暗两个主题。零依赖，WebGL2。
//
// 做法：原来那套光线步进（海面上 17 块拱石的半圆拱，拱和倒影合成整圆）每帧照算，但只当一张低分辨率的「底片」；
// 屏幕上看到的是颗粒——每颗到底片里取颜色和深度，放回三维空间，再用带视差的实时镜头投到屏幕上。
//   明 = 逆光的薄雾清晨，太阳在拱圈里；暗 = 入夜，16 道拱缝亮起象牙色的光，光顺着缝漏进液体里，尘飘进去才亮。
// 换主题不是两张图交叉淡化：昼夜进度 t 和缝光进度 L 用可打断的补间驱动，中间那段黄昏 / 黎明真的演一遍，能半路掉头。
//
// 管线：底片（SDF 步进 + 虚像深度与类别）→ 底片上的体积光 → 屏幕空间流体场（指针、太阳、过桥光搅动）
//      → 光体积（白天太阳光束，夜里十六片缝光）→ 介质（颗粒颜色晕开成底）→ 颗粒 → 光晕 → 拖影 → 泛光 → 合成。
//
// 与宿主（Home.svelte / DesktopHome.svelte）的接口和月桥、流光是同一套，宿主不用为它另写：
//   canvas#canvas                                               宿主直接读这块画布
//   window.__fluxFrame()                                        每画完一帧、同一任务内调用（玻璃借此拷背景）
//   wallpaperPropertyListener.applyGeneralProperties({ fps })   宿主降帧（被盖住 1、失焦 20、Infinity = 不限）
//   wallpaperPropertyListener.applyUserProperties(...)          流光的参数，这里忽略
//   parent.__bootIntro                                          开机入场：active 时每帧照它的 cam 推镜，画出第一帧把 ready 置 true
// 明暗通用的壁纸多出来的（宿主那边集中在 web/src/lib/dualWallpaper.js）：
//   parent.__wpTheme()                                挂上时是明还是暗（'light' | 'dark'），第一帧就是对的
//   window.dualWallpaper.setTheme(m, { instant })     换主题：演一遍黄昏 / 黎明；instant = 直接落到位（主页不在眼前时用）
//   window.dualWallpaper.setParallax(on, amp)         视差开关与幅度（设置里的「空间壁纸」）
//   window.dualWallpaper.tilt(x, y)                   视差输入（-1..1，宿主从指针 / 陀螺仪算好送进来）
//   window.dualWallpaper.dark                         这一刻天色过半了没有
//   window.onthemecross = (dark) => {}                天色过半的那一刻（宿主在这一刻换图标的明暗）
//   window.dualWallpaper.setSky(t, { up, instant })   可选：天色停在昼夜之间（0 昼 … 1 夜），宿主「跟着时间变化」时用；挂上时先问 parent.__wpSky()
//   window.dualWallpaper.tune(o)                      微调参数（设置 › 外观 › 壁纸 › 月尘参数；键见下面的 TUNE_DEF，宿主那边的清单在 web/src/lib/wallpaperTune.svelte.js）；
//                                                     挂上时先问 parent.__wpTune('moondust')，第一帧就是存下来的参数
// 这一页自己另到父页上听 pointermove：搅动要指针在画面上的真实位置（主页被盖住时不听）。
// 单独调试：moondust.html?theme=dark；?t=0.45 定格在昼夜进度的某一帧；?still=1 颗粒不动（出缩略图用）；?q=0|1|2 颗粒数档；
//          ?lite=1 触屏设备那一档；?view=raw 只看底片；?dbg=med|light|fluid|vol|dots 只看某一层。
// 样稿、三轮改动的来由与调参记录在 Vault 的 bridge前端设计/moonbridge-suspension-demo。
//
// —— 12-04 精修（样稿 bridge前端设计/moondust-diffusion-tyndall-demo，基于 v9.64；维护者看过两轮后说「实装，光的总量改成 0.40×」）——
// 维护者：「粒子缺原版那种扩散感，太静态了；夜景的打光（丁达尔效应）质感比官方示例差」。改了三处：
//   1. 颗粒的扩散：原站 Sidekick 页的「传送带」（每颗一条短行程，走完缩小消失、回到起点再长出来）+ 旋度流。
//      方向不再是整片朝镜头，而是从桥和缝光往外：缝里漏出来的尘顺着光往外漂，桥边的尘离开桥，水面的颗粒从桥下往镜头这边荡开。
//      疏密按每颗的起点算，所以絮团跟着颗粒一起走，不是颗粒在一张静止的疏密图里闪进闪出。
//   2. 夜里的光：十六片薄光求交（视线顺着薄片走很长一段，就成了一圈等长的刺）换成沿视线步进的单次散射：
//      贴着拱圈的亮边 + 往外铺开的柔光 + 拱洞内沿一圈月白 + 每道缝一束楔形光（各自明暗、长短起伏，同一时刻只有几束明显）。
//      放射状的细纹主要靠柔光乘上雾纹：一张 3D 噪声按拱圈的弯曲坐标取样、沿半径和桥轴拉长、顺着光往外流（流向图两相交替）。
//      逐帧抖动取样 + 时域累积去噪。试过只靠十六束光出放射纹——再怎么调长短宽窄都是一圈刺，见样稿说明。
//   3. 光层单独做一点色散（原站后处理 0.005），颗粒仍是 0.0005，不会裂成红蓝两点。
//   4. 夜里下半边闪（维护者第二轮）：颗粒到底片取色，水面那一格随浪每帧都变，倒影边上的格子还在「拱 / 天」之间来回跳，颗粒就忽明忽暗、
//      忽隐忽现、忽近忽远。改成：颗粒到时间上平滑过的底片取色（refS）；倒影是不是拱、多远按平静水面的几何（calmArch）；手机档的平滑和光层累积每帧都走。
//      量法：每帧取画面算时间二阶差分，倒影区 0.87（现行）→ 0.35，>2 的亮点 13% → 0.1%。逐项关掉排查过，浪的影响占一大半，其余（光路闪烁、闪点、焦散、光晕）各一成左右，开了平滑后都不用再动。
//
// —— 12-04 景深（样稿 bridge前端设计/moondust-parallax-beams-demo 第四版，维护者看过后说实装）——
// 维护者：「左右动指针，丁达尔效应营造的景深是反的，指针往左时光线应该往右照；别拿贴合环的背景辉光配合景深，要用光环散发出来的放射状辉光；
// 整体景深幅度不高」。样稿改了四版（注释里的「第二版」「第三版」「第四版」指的是它们），落下来的是：
//   1. 辉光颗粒归位（uGlowDepth）：底片上拱圈周围的辉光画在天、水那几格上，取这些格子颜色的颗粒原来跟着天放在一千多米外，
//      镜头往左它们在画面上就往左滑（「反了」的主因）。现在放回光环那一层；夜里光环一带的天和水线那一窄条整片归位。
//   2. 外圈的光羽有纵深（corZ / corUndo）：光层里离光环越远的部分沿原位视线越往镜头挪，原位看过去和原来一模一样，镜头一偏外圈朝反方向甩。
//   3. 颗粒不跟着挪，靠亮灭转向（relightM）：光层另从原位镜头算一遍（RT.home*），每颗颗粒按「此刻这里的光 ÷ 原位这里的光」改亮暗，
//      光羽倾过来的地方颗粒亮起来、倾走的地方暗下去；另多放两成悬尘撒在光羽一带，直接按画面上这一处的光层亮。
//   4. 拱洞内沿不断层（flatZ / inLife / inTravel）：光环一带的颗粒沿原位视线收到拱正面那一层（镜头一挪不和石块错开），
//      拱洞那一侧的尘出生后很快显出来、往洞里漂得短一些（原来内沿约 2 米宽一带颗粒很稀）。
//   另：视差幅度左右 1.6 倍、上下 1.5 倍（TUNE.camX / camY）；镜头快移时没被搅动的地方不留拖影（近处水面原来拖出一排排点）。
(function () {
'use strict';

/* ================================================================
   着色器
   ================================================================ */
const COMMON = `
#define PI 3.14159265359
const float RM = 9.3;      // 拱圈中线半径
const float HW = 1.15;     // 拱圈半厚（径向）
const float HD = 1.5;      // 拱圈半深（前后）
const float NB = 17.0;     // 拱石块数（16 道缝）
const float GAP = 0.2;     // 缝宽
const float RB = 0.085;    // 倒角
const float DEPTH_SCALE = 512.0;

uniform float uTime;
uniform vec3  uSunDir;
uniform vec3  uSunCol;
uniform float uSeam[16];
uniform float uSeamSum;
uniform vec3  uSeamCol;
uniform float uFogDen;

float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y)*p3.z); }
float hash13(vec3 p3){ p3 = fract(p3*0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y)*p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float seamLevel(float k){ int i = int(floor(k + 0.5)) - 1; return (i >= 0 && i < 16) ? uSeam[i] : 0.0; }
float jointIdx(vec2 q){ float th = atan(q.y, q.x); return clamp(floor(th*(NB/PI) + 0.5), 1.0, NB - 1.0); }
float jointDist(vec2 q, float k){ float ph = k*PI/NB; return abs(q.x*sin(ph) - q.y*cos(ph)); }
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
// 某点是否照得到太阳（拱在身后挡光，缝里透光）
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
  // 雾团围着拱，镜头前的空气清一些：光束的明暗结构才出得来
  float zone = mix(0.22, 1.0, exp(-p.z*p.z/(24.0*24.0)));
  return uFogDen*(base + bank)*(0.55 + 0.9*n)*zone;
}
// 缝光照进雾里的辉光
vec3 seamGlow(vec3 p){
  float th = atan(p.y, p.x);
  float k0 = floor(th*(NB/PI));
  vec3 acc = vec3(0.0);
  for (int j = 0; j < 2; j++){
    float k = k0 + float(j);
    float lv = seamLevel(k);
    if (lv < 0.001) continue;
    float ph = k*PI/NB;
    vec2 rad = vec2(cos(ph), sin(ph));
    vec2 d2 = p.xy - rad*RM;
    float along = dot(d2, rad);
    float across = dot(d2, vec2(-rad.y, rad.x));
    float ex = max(abs(along) - HW*0.8, 0.0);
    float dd = across*across + p.z*p.z*0.45 + ex*ex;
    acc += vec3(lv/(1.0 + dd*0.55));
  }
  return uSeamCol*acc;
}
// 缝光从缝里漏出去：每道缝是一条窄槽，光只能顺着槽所在的那个平面散开（沿半径向外、向内，沿桥轴向前、向后）
const float FAN_LO = 3.6;    // 向外照多远（米）
const float FAN_LI = 1.6;    // 向内
const float FAN_LZ = 3.2;    // 沿桥轴。朝镜头这一头在画面上会被透视放大成很长的射线，所以要短
// 悬浊液里的光从侧面看偏冷（丁达尔效应）：离缝越远越偏雾蓝
vec3 tyndall(float rho){ return uSeamCol*mix(vec3(1.0), vec3(0.6, 0.8, 1.12), smoothstep(0.0, 1.3, rho)); }
// al：沿这道缝的半径方向离圆心多远；返回「离缝有多远」（按各方向的射程折算），w 是那里薄光的半宽
float fanFall(float al, float z, out float w){
  float ex = max(abs(al - RM) - HW, 0.0), ez = max(abs(z) - HD, 0.0);
  float lr = al < RM ? FAN_LI : FAN_LO;
  w = min(0.28 + 0.07*ex + 0.035*ez, 0.8);   // 出了缝就散开：相邻两道的光在外头连成一片柔和的晕，不是一根根刺
  return sqrt(ex*ex/(lr*lr) + ez*ez/(FAN_LZ*FAN_LZ));
}
// 某一点上的缝光（p.y 须不小于 0）——现行版的薄片，精修版只在介质那一遍还用它
vec3 seamFan(vec3 p){
  float th = atan(p.y, p.x);
  float k0 = floor(th*(NB/PI));
  vec3 acc = vec3(0.0);
  for (int j = 0; j < 2; j++){
    float k = k0 + float(j);
    float lv = seamLevel(k);
    if (lv < 0.001) continue;
    float ph = k*PI/NB;
    vec2 rad = vec2(cos(ph), sin(ph));
    float al = dot(p.xy, rad);
    if (al <= 0.0) continue;
    float across = p.x*rad.y - p.y*rad.x;
    float w;
    float rho = fanFall(al, p.z, w);
    acc += tyndall(rho)*(lv*exp(-rho*rho)*exp(-across*across/(w*w)));
  }
  return acc;
}

/* ---------- 精修：夜里缝光在液体里的光场（单次散射的源项，不含介质浓淡） ----------
   四样叠起来。放射状的细纹主要不靠十六束光——十六束一样的光必然是一圈等距的刺（海胆）——
   而是靠宽的那层柔光乘上沿半径拉长、往外流的雾纹（mistRay）：哪里亮、亮几缕、多长，都是雾说了算，数不出规律。
   · 光环：贴着拱圈一圈窄的亮边，亮度跟着这一段的缝光（按角度在相邻两道之间插值，不分扇区）；
   · 柔光：同样跟着这一段的缝光，往外铺开五六米，尾巴用高斯收住（指数型的长尾经过伽马后满屏放射线，像爆炸）；
   · 拱洞里的一团：贴着内沿最亮，往圆心很快淡下去；
   · 光束：每道缝一束楔形的光，各自的亮度、长短隔几秒起伏一次，同一时刻只有几束明显，像月光从云缝里漏下来。
   整圈还按角度有一层很慢的明暗（像有云影掠过），让左右上下不对称。
   沿桥轴（朝镜头）只放很短一截：视线几乎顺着桥轴看，这一截在画面上会被透视拉成长刺。 */
uniform float uBeamLen;     // 光束往外照多远（米）
uniform float uBeamSpread;  // 出了缝每走 1 米，光束半宽多出多少米
uniform float uHaloAmt, uCoreAmt, uBeamAmt;
// 光层里单道缝的亮度封顶：过桥光经过、刚点着那一下会过亮到两倍多，缝条本身亮一下就好，雾里的光不跟着爆
float seamLv(float k){ return (k >= 1.0 && k <= 16.0) ? min(uSeam[int(k) - 1], 1.3) : 0.0; }
// 每束光此刻的亮度（0.1～1.6，平均 0.45 左右）和长短：两组慢正弦相乘再取幂，大多时候偏暗，偶尔一束亮起来
vec2 beamVar(float k){
  float t = uTime;
  float s1 = 0.5 + 0.5*sin(t*(0.16 + 0.041*k) + k*2.37);
  float s2 = 0.5 + 0.5*sin(t*(0.097 + 0.029*k) + k*5.11);
  float a = 0.1 + 1.5*pow(s1*s2, 1.2);
  return vec2(a, 0.45 + 0.55*s1);
}
// 云影：沿拱的角度和时间都很慢地变
float cloudShade(float th){
  float t = uTime*0.05;
  return 0.55 + 0.45*(0.5 + 0.5*sin(th*2.3 + t*1.7 + 1.3*sin(th*3.7 - t)))*(0.6 + 0.4*sin(th*5.1 - t*2.3 + 0.7));
}
vec3 seamLight(vec3 p){
  if (uSeamSum < 0.001) return vec3(0.0);
  float r = length(p.xy) + 1e-4;
  float th = atan(p.y, p.x);
  float c = th*(NB/PI);
  float k0 = floor(c), fk = c - k0;
  float dr = max(abs(r - RM) - HW, 0.0), dz = max(abs(p.z) - HD, 0.0);
  float dt = length(vec2(dr, dz));
  float lvA = mix(seamLv(k0), seamLv(k0 + 1.0), smoothstep(0.0, 1.0, fk))*cloudShade(th);
  float rim = lvA/(1.0 + dt*dt*2.4)*exp(-dt*dt/14.0);
  float soft = lvA/(1.0 + dt*dt*0.18)*exp(-dt*dt/46.0)*(r > RM ? 1.0 : 0.35);
  float avg = uSeamSum/16.0;
  float dIn = max(RM - HW - r, 0.0);
  float core = avg*(0.5*exp(-dIn*dIn/3.2) + 0.035)*step(r, RM - HW + 0.01)*exp(-dz*dz/4.0);
  float beam = 0.0;
  for (int j = 0; j < 2; j++){
    float k = k0 + float(j);
    float lv = seamLv(k);
    if (lv < 0.002) continue;
    float ph = k*PI/NB;
    vec2 rad = vec2(cos(ph), sin(ph));
    float al = dot(p.xy, rad);
    if (al <= 0.0) continue;
    float across = p.x*rad.y - p.y*rad.x;
    float out_ = al - (RM + HW), in_ = (RM - HW) - al;
    float ex = max(max(out_, in_), 0.0);
    vec2 bv = beamVar(k);
    float L = out_ > 0.0 ? uBeamLen*bv.y : 1.6;
    float w = 0.2 + uBeamSpread*ex + 0.06*dz;
    float ezL = 1.4 + 0.22*ex;
    beam += lv*bv.x*sqrt(0.2/w)*exp(-across*across/(w*w))*exp(-ex*ex/(L*L))*exp(-dz*dz/(ezL*ezL));
  }
  // 颜色：光束芯偏暖，往外散开处回到中性的象牙白（不偏蓝）
  vec3 warm = uSeamCol*vec3(1.03, 1.0, 0.95), cool = uSeamCol*vec3(0.96, 0.98, 1.0);
  float gate = smoothstep(0.0, 0.3, dt);   // 拱圈里面（石头和缝里）不算：缝里的光底片上已经有了
  return (warm*(beam*uBeamAmt + rim*uHaloAmt) + mix(warm, cool, smoothstep(0.0, 5.0, dt))*(soft*uHaloAmt*0.55) + cool*(core*uCoreAmt))*gate;
}

/* ---------- 精修：液体里的雾纹（介质浓淡） ----------
   一张 64³ 可平铺的 3D 噪声（两层：柔的 fbm + 一缕一缕的脊状），雾纹沿「离开拱圈」的方向流出去。
   发散的流场不能一直推着走（雾纹会被越拉越长），用流向图的两相交替：两份各推一段、错开半个周期、交叉淡化。 */
uniform highp sampler3D uNoise3;
uniform float uMistFlow;      // 雾往外流多快（米 / 秒）
uniform float uMistContrast;  // 0 = 均匀的雾 … 1 = 一缕一缕
uniform float uMistScale;     // 雾纹的尺度（米）
uniform float uMistLo;        // 手机档：雾纹只取一层（光体积每一步少两次 3D 纹理读取），对比按两层合起来的方差补回
// 两层 fbm（第二层频率 2.63 倍）；手机档只取第一层，偏离 0.5 的幅度按 sqrt(wa² + wb²) 缩，浓淡和原来差不多、少了细碎的那层
vec2 mistOct(vec3 q, float wa, float wb){
  vec2 a = texture(uNoise3, q).rg;
  if (uMistLo > 0.5) return 0.5 + (a - 0.5)*sqrt(wa*wa + wb*wb);
  return a*wa + texture(uNoise3, q*2.63 + 0.31).rg*wb;
}
vec3 outward(vec3 p){
  float r = length(p.xy) + 1e-4;
  vec3 d = vec3(p.xy/r*(r - RM), p.z);
  return d/(length(d) + 1.2);
}
// 夜里用的雾纹：按拱圈的弯曲坐标取样——a 离拱圈中线的半径距离、b 沿拱的弧长（按固定半径，纹理随半径张开，和光一样是放射状的）、c 沿桥轴。
// 沿半径拉长 3.3 倍：被照亮的是一缕缕顺着光往外拖的细丝，不是一团团的云；整片顺着 a、c 往两边流出去
float mistRay(vec3 p){
  const float T = 5.0;
  float r = length(p.xy) + 1e-4;
  float a = r - RM, b = atan(p.y, p.x)*RM, c = p.z;
  float t = uTime/T;
  float f0 = fract(t), f1 = fract(t + 0.5);
  vec3 vel = vec3(a/(abs(a) + 1.0), 0.0, 0.55*c/(abs(c) + 1.5))*(uMistFlow*T);
  vec3 S = vec3(uMistScale*3.3, uMistScale, uMistScale*6.0);   // 沿桥轴也拉长：视线顺着桥轴穿过整段雾，短了会被平均掉；透视下它本身也投成往外的放射纹
  vec3 drift = vec3(0.0, uTime*0.045, 0.0);
  vec3 q0 = (vec3(a, b, c) - vel*f0 + drift)/S + vec3(0.37, 0.11, 0.53)*floor(t);
  vec3 q1 = (vec3(a, b, c) - vel*f1 + drift)/S + vec3(0.29, 0.61, 0.17)*floor(t + 0.5) + 0.5;
  float w0 = 1.0 - abs(2.0*f0 - 1.0);
  vec2 n0 = mistOct(q0, 0.62, 0.38);
  vec2 n1 = mistOct(q1, 0.62, 0.38);
  vec2 n = n0*w0 + n1*(1.0 - w0);
  float m = 0.5 + (mix(n.r, n.g, 0.5) - 0.5)/sqrt(w0*w0 + (1.0 - w0)*(1.0 - w0));
  return max(mix(1.0, smoothstep(0.25, 0.8, m)*2.0, uMistContrast), 0.0);
}
/* ---------- 景深（第二版）：光羽沿原位视线往镜头挪 ----------
   第一版另画了一圈朝镜头的光筒，维护者说「外部的光感变的形状没之前好看了」：光筒在画面上是一圈笔直、伸到屏幕边的光线，
   原来那圈云絮一样、长短不一的光羽没了。所以这版不另画光——外圈仍是原来那份光场（seamLight × mistRay），只给它纵深：
   每一点沿「底片镜头（原位）看过去的那条视线」往镜头挪，挪多少看它离光环外沿多远（corZ）：贴着光环的不挪，越往外挪得越多，
   整圈光羽成了一个朝镜头张开的喇叭。沿原位视线挪，原位看过去一点不变——指针居中时和现行版一模一样；
   镜头一偏，外圈离镜头近、挪得多，整圈光羽朝指针的反方向甩出去，贴着光环的那一圈仍跟着桥。
   水里那半圈同样沿原位视线挪（原位看过去也不变）。悬尘、带着辉光颜色的颗粒都用同一套挪法，和光羽一起动。 */
uniform vec3 uHome;       // 底片镜头（原位）
uniform float uCorK;      // 光羽外沿每往外 1 米，往镜头挪几米（JS 里已乘上缝光进度：白天不挪）
uniform float uCorMax;    // 最多挪多远（米）：越往外越收住，不会挪到镜头跟前
uniform float uCorSide;   // 指针这一侧的光压暗多少：0 = 不管；1 = 按视线在光羽里走的长短补平
// 沿原位视线落到拱圈所在平面（z = 0）上的那一点
vec2 corFoot(vec3 w){ return uHome.xy + (w.xy - uHome.xy)*(uHome.z/(uHome.z - w.z)); }
float corDr(vec2 q){ return max(length(q) - (RM + HW), 0.0); }
float corZ(float dr){ return uCorK > 0.0 ? uCorMax*(1.0 - exp(-uCorK*dr/uCorMax)) : 0.0; }
vec3 corOnRay(vec2 q, float z){ return vec3(uHome.xy + (q - uHome.xy)*((uHome.z - z)/uHome.z), z); }
// 现在在 w 的这一点，挪之前在哪（光场照挪之前的位置算）
vec3 corUndo(vec3 w){ if (uCorK <= 0.0) return w; vec2 q = corFoot(w); return corOnRay(q, w.z - corZ(corDr(q))); }
// 原来在 w0 的东西，挪到哪
vec3 corDo(vec3 w0){ if (uCorK <= 0.0) return w0; vec2 q = corFoot(w0); return corOnRay(q, w0.z + corZ(corDr(q))); }
// 白天用的：各向同性的一团团雾（太阳光束是斜着穿过桥洞的，不是从拱圈放射出去）
float mist(vec3 p){
  const float T = 6.0;
  float a = uTime/T;
  float f0 = fract(a), f1 = fract(a + 0.5);
  vec3 v = outward(p)*(uMistFlow*T);
  vec3 drift = vec3(uTime*0.05, uTime*0.012, -uTime*0.03);   // 整体很慢地漂，两相交替时才看不出循环
  vec3 q0 = (p - v*f0 + drift)/11.0 + vec3(0.37, 0.11, 0.53)*floor(a);
  vec3 q1 = (p - v*f1 + drift)/11.0 + vec3(0.29, 0.61, 0.17)*floor(a + 0.5) + 0.5;
  float w0 = 1.0 - abs(2.0*f0 - 1.0);
  vec2 n0 = mistOct(q0, 0.68, 0.32);
  vec2 n1 = mistOct(q1, 0.68, 0.32);
  vec2 n = n0*w0 + n1*(1.0 - w0);
  // 两相交叉淡化时对比会掉：按权重把方差补回来
  float m = 0.5 + (mix(n.r, n.g, 0.45) - 0.5)/sqrt(w0*w0 + (1.0 - w0)*(1.0 - w0));
  float k = mix(1.0, smoothstep(0.22, 0.82, m)*1.9, uMistContrast);
  return max(k, 0.0);
}
`;

/* mdFin(v, f)：v 里有 NaN / 无穷大（或离半精度上限 65504 不远了）就换成 f。
   用在逐帧累加的缓冲（底片平滑、光层、拖影、流体）和泛光的取亮那一步：累加缓冲里一旦留下一个坏值，以后每帧都混着它，
   再经泛光逐级缩小又放大，会把一个坏像素摊成整屏一片黑，而且以后一直黑。
   判据写成「每个分量的绝对值都小于 6e4」：NaN、无穷大的比较一律为假，就落到 f 上；不用 isnan，有的驱动按「不会有 NaN」把它优化掉 */
const FS_HEAD = `#version 300 es
precision highp float;
precision highp int;
vec4 mdFin(vec4 v, vec4 f){ return all(lessThan(abs(v), vec4(6e4))) ? v : f; }
vec3 mdFin(vec3 v, vec3 f){ return all(lessThan(abs(v), vec3(6e4))) ? v : f; }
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
uniform vec3 uZen, uMid, uHor, uGlow, uFogCol, uWater, uRidge, uCloudLit, uCloudShade;
uniform float uStars, uCloudAmt, uAmb, uCaus, uWind;
uniform vec3 uPulse;
uniform float uCalm;   // 1 = 倒影里是不是拱、多远按平静水面的几何算（颗粒的去留、远近不跟着浪跳）；浪只改颜色
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragAux;   // 给颗粒用的底片信息：虚像深度（16 位，拆成两个 8 位）+ 类别

const vec3 BMIN = vec3(-RM - HW - 0.12, -0.3, -HD - 0.12);
const vec3 BMAX = vec3( RM + HW + 0.12, RM + HW + 0.12, HD + 0.12);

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
  // 星
  if (uStars > 0.001 && e > -0.01){
    vec3 sp = rd*230.0;
    vec3 ci = floor(sp);
    float h = hash13(ci);
    if (h > 0.982){
      vec3 o = vec3(hash13(ci + 17.1), hash13(ci + 31.7), hash13(ci + 47.3)) - 0.5;
      float d = length(fract(sp) - 0.5 - o*0.6);
      float b = (h - 0.982)/0.018;
      float tw = 0.62 + 0.38*sin(uTime*(0.7 + 2.4*hash13(ci + 5.3)) + h*80.0);
      col += vec3(0.93, 0.95, 1.0)*(1.0 - smoothstep(0.0, 0.15, d))*b*b*tw*uStars*smoothstep(0.0, 0.22, e)*1.5;
    }
  }
  // 远山（两层，空气透视；镜头正前方留空）
  float phi = atan(rd.x, -rd.z) - uYaw;
  float m = smoothstep(0.12, 0.34, abs(phi));
  if (m > 0.0){
    float aa = 0.0011;
    float h1 = ((vnoise(vec2(phi*7.0, 1.3))*0.7 + vnoise(vec2(phi*21.0, 4.1))*0.3)*0.017 - 0.003)*m;
    if (h1 > 0.0) col = mix(col, mix(uHor, uRidge, 0.42), 1.0 - smoothstep(h1 - aa, h1 + aa, e));
    float h2 = ((vnoise(vec2(phi*4.3, 7.7))*0.65 + vnoise(vec2(phi*15.0, 2.2))*0.35)*0.0085 - 0.0012)*m;
    if (h2 > 0.0) col = mix(col, mix(uHor, uRidge, 0.78), 1.0 - smoothstep(h2 - aa, h2 + aa, e));
  }
  return col;
}

/* ---------- 拱 ---------- */
float archSDF(vec3 p){
  float r = length(p.xy);
  float k = jointIdx(p.xy);
  float dj = jointDist(p.xy, k);
  vec3 q = vec3(abs(r - RM) - HW, abs(p.z) - HD, GAP*0.5 - dj) + RB;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - RB;
}
vec2 boxHit(vec3 ro, vec3 rd){
  vec3 inv = 1.0/rd;
  vec3 t0 = (BMIN - ro)*inv, t1 = (BMAX - ro)*inv;
  vec3 tn = min(t0, t1), tf = max(t0, t1);
  return vec2(max(max(tn.x, tn.y), tn.z), min(min(tf.x, tf.y), tf.z));
}
float traceArch(vec3 ro, vec3 rd, float tmax, float toff, float pixAng, out float eT, out float cov){
  eT = -1.0; cov = 0.0;
  vec2 b = boxHit(ro, rd);
  if (b.x > b.y || b.y < 0.0) return -1.0;
  float t = max(b.x, 0.0);
  float tend = min(b.y, tmax);
  float best = 1e9;
  for (int i = 0; i < 120; i++){
    if (t > tend) break;
    float d = archSDF(ro + rd*t);
    float fp = (t + toff)*pixAng;
    if (d < 0.2*fp) return t;
    float rr = d/fp;
    if (rr < best){ best = rr; eT = t; }
    t += max(d*0.92, 0.002);
  }
  cov = 1.0 - smoothstep(0.2, 1.0, best);
  return -1.0;
}
vec3 archNormal(vec3 p){
  const float h = 0.0025;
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
  float c = th*(NB/PI);
  float blk = clamp(floor(c), 0.0, NB - 1.0);
  // 石材：每块略有色差 + 两层颗粒 + 雨痕 + 贴水的湿线
  float bh = hash12(vec2(blk*7.31, 1.7));
  vec3 alb = mix(vec3(0.40, 0.385, 0.36), vec3(0.47, 0.455, 0.43), bh);
  float g1 = hq ? vnoise3(p*1.3)*0.6 + vnoise3(p*4.6)*0.4 : 0.5;
  alb *= 0.88 + 0.22*g1;
  float streak = vnoise(vec2((p.x + p.z)*2.8, p.y*0.16 + blk*3.1));
  alb *= 0.95 + 0.08*streak;
  alb *= mix(0.72, 1.0, smoothstep(0.0, 0.7, p.y));
  float ao = hq ? archAO(p, n) : 0.82;
  // 天光 + 水面反光 + 太阳
  vec3 skyA = mix(uHor, uZen, 0.5 + 0.5*n.y);
  vec3 bounce = mix(uHor, uWater, 0.35)*0.8;
  vec3 amb = mix(bounce, skyA, smoothstep(-0.7, 0.5, n.y))*uAmb;
  vec3 col = alb*amb*ao;
  col += alb*uSunCol*max(dot(n, uSunDir), 0.0)*0.75;
  float rim = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 3.0)*pow(clamp(dot(rd, uSunDir)*0.5 + 0.5, 0.0, 1.0), 8.0);
  col += uSunCol*rim*0.22*ao;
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
// 缝里的光（当作一片薄的发光体积，沿视线积分）
vec3 seamSheets(vec3 ro, vec3 rd, float tmax){
  if (uSeamSum < 0.001 || abs(rd.z) < 1e-4) return vec3(0.0);
  float ta = (HD - ro.z)/rd.z, tb = (-HD - ro.z)/rd.z;
  float t0 = max(min(ta, tb), 0.0), t1 = min(max(ta, tb), tmax);
  if (t1 <= t0) return vec3(0.0);
  vec2 b = boxHit(ro, rd);
  if (b.x > b.y || b.y < 0.0) return vec3(0.0);
  const float h = GAP*0.5;
  float acc = 0.0;
  for (int i = 1; i < 17; i++){
    float lv = uSeam[i - 1];
    if (lv < 0.002) continue;
    float ph = float(i)*PI/NB;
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
  return uSeamCol*acc*1.15;
}

/* ---------- 雾（解析的指数高度雾） ---------- */
float fogT(vec3 ro, vec3 rd, float t){
  const float b = 0.16;
  float base = uFogDen*exp(-b*ro.y);
  float k = b*rd.y;
  float amt = abs(k) < 1e-4 ? base*t : base*(1.0 - exp(-k*t))/k;
  return exp(-amt);
}
// 日轮单独算：穿雾时只按 T^0.3 衰减，落日贴着水面时仍是一枚看得见的圆
vec3 sunDisk(vec3 ro, vec3 rd){
  float cs = dot(rd, uSunDir);
  float d = smoothstep(0.99988, 0.99994, cs)*smoothstep(-0.0035, 0.0035, rd.y);
  if (d <= 0.0) return vec3(0.0);
  return uSunCol*d*3.6*pow(fogT(ro, rd, 1000.0), 0.3);
}
vec3 applyFog(vec3 col, vec3 ro, vec3 rd, float t){
  float T = fogT(ro, rd, t);
  float sd = max(dot(rd, uSunDir), 0.0);
  vec3 fc = uFogCol + uSunCol*(0.07*pow(sd, 6.0));
  return mix(fc, col, T);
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
// tVirt：倒影的「虚像」离镜头多远（平面镜的像在水面以下，沿视线接着走）；hitArch：倒影里是不是拱
// 平静水面下，这一格的倒影里是不是拱、拱离水面这一点多远：反射视线和拱的前后两个面求交，看落没落在拱圈上（缝也算拱）。
// 按浪算的话，倒影边上的格子随着浪一会儿是拱、一会儿是天，落在那儿的颗粒就一会儿冒出来一会儿没了、一会儿在十几米外一会儿在一千米外——夜里下半边闪的主因
bool calmArch(vec3 p, vec3 rd, out float tc){
  vec3 rr = vec3(rd.x, -rd.y, rd.z);
  tc = 0.0;
  if (rr.z > -1e-4) return false;
  for (int f = 0; f < 2; f++){
    float t = ((f == 0 ? HD : -HD) - p.z)/rr.z;
    if (t <= 0.0) continue;
    vec2 q = p.xy + rr.xy*t;
    if (q.y > 0.0 && abs(length(q) - RM) < HW){ tc = t; return true; }
  }
  return false;
}
vec3 shadeWater(vec3 ro, vec3 rd, float t, float pixAng, out float tVirt, out float hitArch){
  vec3 p = ro + rd*t;
  float fp = t*pixAng/max(abs(rd.y), 0.03);
  vec3 n = waterNormal(p.xz, fp);
  vec3 rr = reflect(rd, n);
  rr.y = abs(rr.y) + 0.0008;
  rr = normalize(rr);
  float cosi = clamp(dot(n, -rd), 0.0, 1.0);
  float F = 0.02 + 0.98*pow(1.0 - cosi, 5.0);
  F = mix(F, 1.0, 0.14);
  float eT, cov;
  float tA = traceArch(p, rr, 400.0, t, pixAng, eT, cov);
  vec3 refl;
  if (tA > 0.0){
    refl = applyFog(shadeArch(p + rr*tA, rr, false) + seamSheets(p, rr, tA), p, rr, tA);
    tVirt = t + tA; hitArch = 1.0;
  } else {
    refl = applyFog(sky(rr) + seamSheets(p, rr, 1e4), p, rr, 1000.0) + sunDisk(p, rr);
    tVirt = t + 1000.0; hitArch = 0.0;
    if (cov > 0.0){
      refl = mix(refl, applyFog(shadeArch(p + rr*eT, rr, false), p, rr, eT), cov);
      if (cov > 0.5){ tVirt = t + eT; hitArch = 1.0; }
    }
  }
  if (uCalm > 0.5){ float tc; bool h = calmArch(p, rd, tc); tVirt = t + (h ? tc : 1000.0); hitArch = h ? 1.0 : 0.0; }
  float dAr = archSDF(vec3(p.x, 0.25, p.z));
  float cont = smoothstep(0.0, 2.4, dAr);
  vec3 col = mix(uWater, refl, F);
  col *= mix(0.74, 1.0, cont);
  return col;
}

void main(){
  vec2 ndc = gl_FragCoord.xy/uRes*2.0 - 1.0;
  vec3 rd = normalize(uCamRot*vec3(ndc.x*uTanFov.x, ndc.y*uTanFov.y, -1.0));
  vec3 ro = uCamPos;
  float pixAng = 2.0*uTanFov.y/uRes.y;
  float tW = rd.y < -1e-4 ? -ro.y/rd.y : 1e9;
  float eT, cov;
  float tA = traceArch(ro, rd, min(tW, 600.0), 0.0, pixAng, eT, cov);
  vec3 col; float tHit;
  // 类别：0 天 1 拱 2 水里映的天 3 水里映的拱
  float tVirt, kind;
  if (tA > 0.0){
    col = applyFog(shadeArch(ro + rd*tA, rd, true) + seamSheets(ro, rd, tA), ro, rd, tA);
    tHit = tA; tVirt = tA; kind = 1.0;
  } else {
    vec3 bg;
    if (tW < 1e8){
      float tv, ha;
      bg = shadeWater(ro, rd, tW, pixAng, tv, ha);
      tHit = tW; tVirt = tv; kind = 2.0 + ha;
    } else { bg = sky(rd); tHit = 1000.0; tVirt = 1000.0; kind = 0.0; }
    bg = applyFog(bg + seamSheets(ro, rd, tHit), ro, rd, tHit);
    if (tHit > 999.0) bg += sunDisk(ro, rd);
    if (cov > 0.0){
      vec3 ac = applyFog(shadeArch(ro + rd*eT, rd, false), ro, rd, eT);
      bg = mix(bg, ac, cov);
      if (cov > 0.5){ tHit = eT; tVirt = eT; kind = 1.0; }
    }
    col = bg;
  }
  fragColor = vec4(max(col, 0.0), tHit/DEPTH_SCALE);
  float e = clamp(log2(1.0 + min(tVirt, 2000.0))/11.0, 0.0, 1.0)*255.0;
  fragAux = vec4(floor(e)/255.0, fract(e), kind/4.0, 1.0);
}
`;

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
  vec3 rd = normalize(uCamRot*vec3(ndc.x*uTanFov.x, ndc.y*uTanFov.y, -1.0));
  vec3 ro = uCamPos;
  float tHit = texture(uScene, uv).a*DEPTH_SCALE;
  float tEnd = min(tHit, 150.0);
  float N = float(uSteps);
  float jit = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float dt = tEnd/N;
  float ph = phaseHG(dot(rd, uSunDir), 0.72);
  vec3 acc = vec3(0.0);
  float T = 1.0;
  for (int i = 0; i < 64; i++){
    if (i >= uSteps) break;
    float t = (float(i) + jit)*dt;
    vec3 p = ro + rd*t;
    float den = fogDensity(p);
    vec3 S = vec3(0.0);
    if (uSunAmt > 0.001) S += uSunCol*(sunVis(p)*ph*uSunAmt*2.2);
    if (uSeamSum > 0.001) S += seamGlow(p)*uGlowAmt;
    acc += T*den*S*dt;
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

// 合成：介质（柔的那层）在下，光体积叠在介质上，颗粒在最上；uRaw = 1 时直接看底片
const COMPOSE = `
uniform sampler2D uScene, uVol, uDots, uMed, uLight;
uniform float uRaw, uOS, uLightGain, uLightFront, uShade;
vec3 compose(vec2 uv){
  if (uRaw > 0.5){ vec2 r = (uv - 0.5)/uOS + 0.5; return texture(uScene, r).rgb + texture(uVol, r).rgb; }
  vec4 d = texture(uDots, uv);
  vec4 l4 = texture(uLight, uv);
  vec3 l = l4.rgb*uLightGain;
  // 桥的影子落在雾里：照不到太阳的那部分压暗（白天光束靠它显形）；光体积叠在上面，颗粒挡住它一部分
  float sh = mix(1.0, l4.a, uShade);
  return (texture(uMed, uv).rgb*(1.0 - d.a) + d.rgb)*sh + l*(1.0 - d.a*(1.0 - uLightFront));
}
`;
const FS_PRE = FS_HEAD + COMPOSE + `
uniform vec2 uOutRes, uSrcTexel;
uniform float uThresh, uKnee;
out vec4 fragColor;
vec3 f(vec2 uv){ return compose(uv); }
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec2 o = uSrcTexel;
  // 半分辨率目标的一个像素正对原图 2×2 个像素的公共角：在这里取一次双线性就是它们的平均（原来分四次取、每次合成都要读五张纹理）
  // 坏值在这里就换成 0：泛光后面要逐级缩小再放大，一个坏像素进去出来就是整屏
  vec3 c = mdFin(f(uv), vec3(0.0));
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
const FS_FINAL = FS_HEAD + COMPOSE + `
uniform sampler2D uBloom, uFluidDbg;
uniform vec2 uOutRes;
uniform float uBloomAmt, uExposure, uVignette, uDbg, uChroma, uChromaAngle, uChromaFluid, uLightChroma;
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
  // 画布的缓冲可能比画面大一圈（见 fitCanvas）：画面之外的像素取画面最靠边的那一列 / 行
  vec2 uv = min(gl_FragCoord.xy/uOutRes, vec2(1.0));
  vec3 c = compose(uv);
  // 原站后处理：色差沿径向错开红蓝两个通道，流体搅得越厉害的地方错得越开
  float chroma = 0.0;
  if (uChroma > 0.0) chroma = uChroma*(1.0 + clamp(length(texture(uFluidDbg, uv).xy)*uChromaFluid, 0.0, 2.0));   // 色差关着（手机档）不读流速
  if (chroma > 0.0001 && uRaw < 0.5){
    vec2 cc = uv - 0.5;
    float cr = length(cc);
    vec2 dir = cr > 0.00001 ? cc/cr : vec2(0.0);
    float ca = cos(uChromaAngle), sa = sin(uChromaAngle);
    dir = vec2(dir.x*ca - dir.y*sa, dir.x*sa + dir.y*ca);
    vec2 off = dir*chroma*(cr + 0.15)*smoothstep(0.0, 0.05, cr);
    c = vec3(compose(clamp(uv + off, vec2(0.0), vec2(1.0))).r, c.g, compose(clamp(uv - off, vec2(0.0), vec2(1.0))).b);
  }
  // 精修：光层单独做色散（原站 Sidekick 页的色差 0.0052）。它很柔，错开了只是光的边上一圈彩边，颗粒不受影响
  if (uLightChroma > 0.0001 && uRaw < 0.5){
    vec2 cc = uv - 0.5;
    float cr = length(cc);
    vec2 dir = cr > 0.00001 ? cc/cr : vec2(0.0);
    vec2 off = dir*uLightChroma*(cr + 0.15);
    vec3 l0 = texture(uLight, uv).rgb;
    c.r += (texture(uLight, uv + off).r - l0.r)*uLightGain;
    c.b += (texture(uLight, uv - off).b - l0.b)*uLightGain;
  }
  c += texture(uBloom, uv).rgb*uBloomAmt;
  if (uDbg > 4.5) c = texture(uDots, uv).rgb*2.0;                              // 只看颗粒那一层（提亮）
  else if (uDbg > 3.5) c = texture(uLight, uv).rgb;                                 // 只看光体积
  else if (uDbg > 2.5) c = texture(uMed, uv).rgb;                              // 只看介质
  else if (uDbg > 1.5) c = vec3(0.5) + vec3(texture(uFluidDbg, uv).xy, 0.0)*0.08; // 只看流速
  else if (uDbg > 0.5) c = texture(uVol, (uv - 0.5)/uOS + 0.5).rgb*4.0;         // 只看体积光
  c = mdFin(c, vec3(0.0));   // 这一帧哪儿算坏了，只坏那一个像素一帧
  c *= uExposure;
  vec2 q = uv - 0.5;
  c *= 1.0 - uVignette*dot(q, q)*2.0;
  c = toSrgb(neutral(c));
  c += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.xy + 17.17) - 1.0)/255.0;
  fragColor = vec4(c, 1.0);
}
`;

/* ================================================================
   颗粒（悬浊液）
   五类：从底片均匀取样的、填在拱身体积里的、拱身在水里的倒影、悬在液体里的尘、铺在水面上的。
   点径、流体位移、焦散（液体里游动的光）、闪点的式子和数值取自 Shopify Editions Spring '26 的点云着色器（下称「原站」）；
   原站的尺度里镜头离景物约 1.5 个单位、视角 55°，这里先把每颗颗粒换算到那套尺度再套原式。
   每颗的运动是自己的随机游走（布朗运动）加很慢的整体环流，没有颗粒在画面里穿行。
   ================================================================ */
const VS_DOT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
` + COMMON + `
in vec4 aSeed;    // 随机种子，各类颗粒用法不同
in vec4 aRnd;     // 四个随机数，用法同原站的 aRandom
in float aKind;   // 0 从画面均匀取样　1 拱身　2 拱身在水里的倒影　3 悬在液体里的尘　4 水面　5 镜头脚下的水面（只有视差把镜头压低时才进画面）
uniform sampler2D uScene, uAux, uFluid;   // uScene：平滑过的底片，已经加上了体积光（a = 体积光的亮度），见 FS_REFS
uniform vec2 uRefSize, uRefTan, uSunShear;
uniform vec3 uRefPos, uCamPos;
uniform mat3 uRefRot;
uniform mat4 uRefVP, uView, uProj;
uniform float uDRef, uFovK, uPointSize, uMaxPointSize, uSizeScale, uPass;
uniform float uFluidInfluence, uBrown, uStars, uGrain, uGrainBias, uSunGlint, uSat, uGlint, uSeamGap;
uniform float uSunAmt, uGlowAmt, uBeam, uFanAmt, uIntro, uMedSize, uMedGain, uDay, uNightLift, uAper;
uniform float uHaloLo, uHaloHi, uHaloSize, uHaloGain, uHaloFold, uBodyGlow, uMedClamp, uGlitter;
uniform vec4 uKeep;   // 留存率：天 / 拱 / 水里的天 / 水里的拱
uniform vec4 uWat;    // 水面铺多远（离底片镜头，米，取 ln）：最近处、满密度从哪起、远处一块和脚下一块的分界、最远处
uniform vec4 uWatM;   // 横向周期比底片宽出的余量（米）；最近那段渐稀的份额；补余量那份的份额（远处一块、脚下一块），见 waterDist
// 精修：扩散
uniform float uDiffSpd;    // 行程快慢（1 = 每颗 9～18 秒走完一程；0 = 不走）
uniform float uDiffLen;    // 一程走多远（米）
uniform float uDiffAxial;  // 另外朝镜头带一点（行程的几成）：透视下像从桥心往外涌
uniform float uWaterFlow;  // 水面颗粒一程朝镜头荡开自己距离的几成
uniform float uSwirl, uSwirlScale, uSwirlSpd;   // 旋度流（原站 Sidekick：强度 0.177×0.16、尺度 3.86、速度 1）
uniform float uDustLit;    // 悬尘被光场照亮的倍率
uniform float uFilmLin;    // 1 = 颗粒到底片取色用双线性（颗粒在格子之间挪动时颜色是连续的）
// 景深
uniform float uGlowDepth;  // 带着拱圈辉光颜色的天空颗粒，放回拱圈所在的那一层（1 = 全按辉光占的份额放回；0 = 现行版，都在天那么远）
uniform float uSkyLum;     // 这会儿天色有多亮（线性亮度）
uniform float uCorDust;    // 光羽里那批尘（多放的那几成）有多亮：它们直接按画面上这一处的光层亮
// 第三版：颗粒不挪，光挪。光层另从原位镜头算了一遍（uLightR），每颗颗粒按「此刻这里的光 ÷ 原位这里的光」改亮暗
uniform sampler2D uLightL, uLightR;
uniform float uRelight;    // 0 = 不改；1 = 照比值改
uniform float uMEps;       // 比值的分母加多少（暗处别被噪点放大）
uniform float uMMax;       // 比值最多放大 / 缩小几倍
uniform float uRefOS;      // 底片比画面多拍的那一圈（OS）
uniform float uFlatNear;   // 第四版：光环一带的颗粒沿原位视线收到拱正面那一层（1 = 收；0 = 照原来的纵深散开）
uniform float uInLife;     // 第四版：拱洞内沿那批尘多久长到全大（行程的几成；原来 0.16）
uniform float uInTravel;   // 第四版：它们往洞里漂多远（原来的几倍）
uniform float uDustExtra;  // 悬尘这一类另外多放了几成，专门悬在光羽里（和 JS 里的 BEAM_DUST 是同一个数）
out vec3 vCol;
vec3 vDio;         // 焦散取样的位置（原来传给片元着色器；12-05 起焦散在这里每颗算一次，不再逐像素算）
out float vCaus;   // 这颗颗粒处「液体里游动的光」的强度（causticsPattern）
out float vSpark;  // 这颗颗粒此刻闪一下有多亮（原来在片元着色器里逐像素算，只有点心那一圈的淡出是逐像素的）
out float vSeed;
out float vSz;
out float vOpq;    // 1 = 实的，挡住后面；0 = 只加光
out float vSoft;   // 0 清楚的小点 → 1 一小团柔光
out float vAmb;    // 吃多少「液体里游动的光」
out float vHalo;   // 手机档：光晕并在同一个点里画，这是它的强度（0 = 没有）
out float vFull;   // 这个点实际画多大（像素）

uniform float uCausticsScale, uCausticsPower, uCausticsSparkle;
uniform vec3 uCausticsAxisScale, uCausticsSpeed;
// —— 以下两个函数照搬原站点云片元着色器 ——
float dotNoise(vec3 p){
  const float PHI = 1.618033988;
  const mat3 GOLD = mat3(
    -0.571464913, 0.814921382, 0.096597072,
    -0.278044873, -0.303026659, 0.911518454,
    0.772087367, 0.494042493, 0.399753815
  );
  return dot(cos(GOLD*p), sin(PHI*p*GOLD));
}
float causticsPattern(vec3 worldPos){
  float scale = max(uCausticsScale, 0.0001);
  vec3 p = worldPos*scale*max(uCausticsAxisScale, vec3(0.0001));
  vec3 drift = uTime*uCausticsSpeed;
  float n1 = dotNoise(p + drift);
  float n2 = dotNoise(p*1.73 + vec3(-drift.y, drift.z, -drift.x));
  float n3 = dotNoise(p*3.11 + vec3(drift.z, -drift.x, drift.y));
  float ridges = max(0.0, 1.0 - min(min(abs(n1), abs(n2)), abs(n3))*1.7);
  float crossings = max(0.0, 1.0 - abs(n1 + n2*0.55 - n3*0.35)*1.15);
  return pow(clamp(ridges*0.82 + crossings*0.28, 0.0, 1.0), max(0.001, uCausticsPower));
}

// 每颗颗粒每帧要取十几个随机数：哈希用不带三角函数的那种（手机 GPU 上 sin 很贵，原来一颗颗粒一帧七十多次）
float hashS(vec3 p){ p = fract(p*0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y)*p.z); }
float rnd(float n){ return hash12(vec2(aSeed.x, aRnd.x)*4093.0 + n*17.31); }
float vnoise3(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p); vec3 u = f*f*(3.0 - 2.0*f);
  float a = mix(mix(hash13(i), hash13(i + vec3(1,0,0)), u.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), u.x), u.y);
  float b = mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), u.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), u.x), u.y);
  return mix(a, b, u.z);
}
void cull(){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vCol = vec3(0.0); vDio = vec3(0.0); vCaus = 0.0; vSpark = 0.0; vSeed = 0.0; vSz = 0.0; vOpq = 0.0; vSoft = 0.0; vAmb = 0.0; vHalo = 0.0; vFull = 1.0; }

// 布朗运动：每颗颗粒自己的随机游走。每隔一小段时间换一个随机方向，中间走直线，所以轨迹是一折一折的，不是来回摆
vec3 walk(float period, float salt){
  float tt = uTime/period + aRnd.x*17.0;
  float i = mod(floor(tt), 4096.0), f = fract(tt);
  vec3 a = vec3(hashS(vec3(aSeed.x*917.0, aRnd.y*613.0, i + salt)), hashS(vec3(aRnd.z*811.0, aSeed.y*733.0, i + salt + 3.1)), hashS(vec3(aRnd.w*659.0, aSeed.w*977.0, i + salt + 7.7)));
  float j = mod(i + 1.0, 4096.0);
  vec3 b = vec3(hashS(vec3(aSeed.x*917.0, aRnd.y*613.0, j + salt)), hashS(vec3(aRnd.z*811.0, aSeed.y*733.0, j + salt + 3.1)), hashS(vec3(aRnd.w*659.0, aSeed.w*977.0, j + salt + 7.7)));
  return mix(a, b, f)*2.0 - 1.0;
}
// 底片上的一格：颜色、虚像深度、类别（0 天 1 拱 2 水里映的天 3 水里映的拱）
float gVolL;   // 景深：film() 顺带传出这一格里体积光（夜里就是拱圈周围的辉光）的亮度
vec3 film(vec2 uv, out float t, out float cls){
  ivec2 tc = ivec2(uv*uRefSize);
  vec4 ax = texelFetch(uAux, tc, 0);
  t = exp2((floor(ax.r*255.0 + 0.5) + ax.g)/255.0*11.0) - 1.0;
  cls = floor(ax.b*4.0 + 0.5);
  vec4 sc = uFilmLin > 0.5 ? texture(uScene, uv) : texelFetch(uScene, tc, 0);
  gVolL = sc.a;
  return sc.rgb;
}
bool filmUV(vec3 p, out vec2 uv){
  vec4 c = uRefVP*vec4(p, 1.0);
  uv = c.xy/max(c.w, 1e-3)*0.5 + 0.5;
  return c.w > 0.01 && uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0;
}
// 同上，但出了底片的点取最近那一格（只要在底片镜头前面）。水面和远处的尘铺得比底片宽：
// 视差把镜头带到一侧、压低时，底片外的那一圈会进到画面里，那里的颜色和底片边上那一格差不多
bool filmUVc(vec3 p, out vec2 uv){
  vec4 c = uRefVP*vec4(p, 1.0);
  uv = clamp(c.xy/max(c.w, 1e-3)*0.5 + 0.5, 0.5/uRefSize, 1.0 - 0.5/uRefSize);
  return c.w > 0.01;
}
// 画面外的颗粒早点丢掉，后面取色、光照、疏密、游走那一大段都省了（镜头脚下多铺的那块水面、远处散着的尘）。
// GPU 按一组几十颗跑顶点着色器，组里只要有一颗要画整组照跑：画面外的颗粒连成一段时才真省得下，脚下那块水面就是为此单独排的；
// 和画面内的颗粒随机混在一起的（如底片多拍的那一圈）丢了也省不下，反倒每颗多算一次投影，所以不用在它们身上。
// rad：这颗之后最多还会被布朗运动和环流带着挪多远（世界单位），余量按它放。
// 流体在搅的时候颗粒会被推进画面，那时不丢；介质那一遍要的是底片整张（镜头一偏，画面边上才不露空），也不丢
bool offscreen(vec3 p, float rad){
  if (uPass > 1.5 || uFluidInfluence > 1e-4) return false;
  vec4 c = uProj*(uView*vec4(p, 1.0));
  if (c.w < 0.01) return true;
  vec2 m = c.w*1.1 + vec2(uProj[0][0], uProj[1][1])*rad;
  return abs(c.x) > m.x || abs(c.y) > m.y;
}
// 水面颗粒离底片镜头多远（水平方向，米）。s 是 0..1 的随机数。分两块，颗粒数按份额配好，两块接上处疏密一样：
//   远处一块（aKind 4）从分界铺到最远处，就是原来那片水（往镜头脚下多铺了一点）：按距离的对数均匀，远处自然挤成地平线上一条细密的带；
//   脚下一块（aKind 5）从最近处铺到分界，只有视差把镜头压低、往后退时才进画面。在缓冲里排在最后、连成一段，
//     镜头没压低时整段都在画面下沿外，那几帧干脆不画它（见 draw 里的 footOn）；
//     其中最近的一段（视差幅度调得比默认大才看得到）密度渐渐减到零，不留一道齐边。
//   两块里各有一小份按 1/d 均匀：横向周期比底片宽出的那圈余量会把近处摊稀，这一份补回来
float waterDist(float s, bool foot){
  if (!foot){
    float L = uWat.w - uWat.z, u = s*(L + uWatM.z);
    if (u < L) return exp(uWat.z + u);
    return 1.0/mix(exp(-uWat.w), exp(-uWat.z), clamp((u - L)/max(uWatM.z, 1e-6), 0.0, 1.0));
  }
  float L = uWat.z - uWat.y, u = s*(uWatM.y + L + uWatM.w);
  if (u < uWatM.y) return exp(mix(uWat.x, uWat.y, sqrt(u/max(uWatM.y, 1e-6))));
  u -= uWatM.y;
  if (u < L) return exp(uWat.y + u);
  return 1.0/mix(exp(-uWat.z), exp(-uWat.y), clamp((u - L)/max(uWatM.w, 1e-6), 0.0, 1.0));
}
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// 第四版：光环一带的颗粒收到拱正面那一层（z 在 HD ± 0.6 以内）。维护者指出左下内沿「石块和拱洞里的颗粒之间断开一截、很稀」，右边却是连着的：
// 拱洞里的尘原来在拱前后几米的纵深里散开（前面的多），镜头往左挪，拱前面的尘相对石块往右错开——左边离开内沿空出一道缝，右边压到石块上。
// 沿原位视线挪，原位看过去每颗还在原来的像素上（指针居中时画面不变）；镜头一动它们和石块一起走，朝向的变化交给光层的亮暗。
// 离光环越远收得越少：外头远远散着的尘照旧有真实的纵深。dRing：离石拱（内外两道边）多远（米）
float flatZ(float z){ return clamp(HD + 0.15*z, HD - 0.6, HD + 0.6); }
// 贴着拱洞内沿（2.5 米以内）的尘生在拱正面前后多厚的一层（米）。原来它们散在拱前后好几米：从镜头看过去，近的被透视往外推到石块上、
// 远的往里缩，镜头又本来就在桥偏左的位置，左右两边推得不一样——一边从石块连进洞里，另一边贴着内沿空出一道带（维护者 12-04 圈的「断层」），
// 再随旋涡挪，空带的位置跟着时间变。生在拱正面这一层，从哪个角度看都从石块边缘开始往洞里铺
const float RIM_Z = 0.5;
float flatW(float dRing){ return uFlatNear*(1.0 - smoothstep(4.0, 12.0, dRing)); }
vec3 flatOnHome(vec3 w, float k){
  if (k <= 0.0) return w;
  vec3 dd = w - uRefPos;
  if (abs(dd.z) < 1e-3) return w;
  return uRefPos + dd*((mix(w.z, flatZ(w.z), k) - uRefPos.z)/dd.z);
}
// 第三版：一点在实时画面 / 原位画面上的位置（0..1），和光层的取景一致（光层不带 OS）
vec2 liveUV(vec3 w){ vec4 c = uProj*(uView*vec4(w, 1.0)); return c.xy/max(c.w, 1e-3)*0.5 + 0.5; }
vec2 homeUV(vec3 w){ vec4 c = uRefVP*vec4(w, 1.0); return c.xy/max(c.w, 1e-3)*(0.5*uRefOS) + 0.5; }
// 光羽倾到这里了没有：此刻这一处的光比原位看时多几倍（指针居中时 = 1）
float relightM(vec3 w){
  if (uRelight <= 0.0) return 1.0;
  float a = luma(texture(uLightL, liveUV(w)).rgb), b = luma(texture(uLightR, homeUV(w)).rgb);
  return pow(clamp((a + uMEps)/(b + uMEps), 1.0/uMMax, uMMax), uRelight);
}

void main(){
  bool medium = uPass > 1.5;
  bool halo = uPass > 0.5 && uPass < 1.5;
  vSoft = 0.0; vOpq = 1.0; vAmb = 1.0; vSeed = 0.0; vHalo = 0.0; vFull = 1.0;
  float du = uDRef/1.5;                 // 原站一个单位合这里多少米（桥在 1.5 个单位远）
  vec3 wp, col;
  float cls = 0.0, keep = 1.0, t = 0.0, kr = aSeed.z;
  bool fixedKeep = false;               // 不跟着絮团忽疏忽密
  bool seamDot = false;                 // 落在拱缝里的颗粒
  bool body = false;                    // 桥身：实的
  bool world = false;                   // 按真实远近算大小（尘）；其余按压缩过的远近
  bool isStar = false;
  float centerK = 1.0;                  // 离桥（画面中心）有多近
  vec3 star = vec3(0.0);
  float sunCos = 0.0;
  float cyc = -1.0;                     // 扩散行程走到哪了（0..1）；-1 = 这类颗粒不走行程
  float lifeIn = 0.16;                  // 行程开头多久长到全大（第四版：拱洞内沿那批更快）
  float distLook = -1.0;                // 景深：挪了远近的颗粒，大小和明暗仍按原来那么远算
  float relK = 0.0;                     // 第三版：这颗按光层改亮暗的份额（0 = 不改）
  float rimFill = 0.0;                  // 贴着石拱边的那圈尘：1 = 疏密噪声只轻轻起伏、不整团掏空（见下面「疏密」）
  vec3 clumpP = vec3(0.0);              // 疏密按这颗的起点算：絮团跟着颗粒一起走

  if (aKind < 0.5){
    // —— 从底片均匀取样：位置、颜色、深度都来自那一格 ——
    vec2 uv = aSeed.xy;
    col = film(uv, t, cls);
    vec3 rd = normalize(uRefRot*vec3((uv*2.0 - 1.0)*uRefTan, -1.0));
    bool skyish = cls < 0.5 || (cls > 1.5 && cls < 2.5);
    sunCos = dot(vec3(rd.x, cls > 1.5 ? -rd.y : rd.y, rd.z), uSunDir);
    keep = cls < 0.5 ? uKeep.x : cls < 1.5 ? uKeep.y : cls < 2.5 ? uKeep.z : uKeep.w;
    // 星：天上（和水里的天上）极少数颗粒自己发光
    if (skyish && uStars > 0.01 && !medium){
      float rs = fract(aRnd.y*91.7 + aSeed.w*13.3);
      if (rs > 0.988){
        float b = (rs - 0.988)/0.012;
        float el = cls < 0.5 ? rd.y : -rd.y;
        float tw = 0.62 + 0.38*sin(uTime*(0.7 + 2.4*aRnd.z) + rs*8000.0);
        star = vec3(0.9, 0.94, 1.0)*((0.04 + 0.96*b*b*b)*tw*uStars*smoothstep(0.0, 0.22, el)*(cls < 0.5 ? 1.5 : 0.5));
        keep = 1.0; fixedKeep = true; isStar = true;
      }
    }
    t += (aSeed.w - 0.5)*(cls == 1.0 ? 0.5 : cls == 3.0 ? 1.0 : 0.0);
    // 景深：辉光归位。底片上拱圈周围那圈辉光是沿视线积出来的，画在天那一格上；原来这些颗粒跟着天放在极远处——
    // 镜头往左挪，远处的东西在画面上跟着往左走，于是整圈辉光朝指针那边滑出去一截（维护者说的「贴合环的背景辉光」「反了」主要是它）。
    // 现在按这一格里辉光占几成，把相应份额的颗粒放回辉光真在的地方（拱圈所在的那一层，略偏前）：镜头动时它们跟着拱圈走。
    // 每颗的颜色不变、挑哪些也是固定的随机数，所以镜头不动时画面和原来一样；水里那半圈同理（沿视线接着往水下走，就是倒影的位置）。
    // 辉光占几成：体积光那一份直接有；十六道缝的薄光、水里映着的辉光混在底片的颜色里，分不出来——
    // 夜里天和水本来近乎全黑，比天色亮出一截的就当它是辉光（uSkyLum = 这会儿天色有多亮，黄昏时门槛跟着抬高，不会把晚霞拉过来）
    if (skyish && !isStar && uGlowDepth > 0.0 && rd.z < -1e-3){
      float lc = luma(col), lv = gVolL;
      float lo = uSkyLum*1.4 + 0.003;
      float gk = max(lv/(lc + 1e-5), smoothstep(lo, lo*2.2 + 0.005, lc));
      vec2 qh = (uRefPos + rd*(-uRefPos.z/rd.z)).xy;   // 原位视线落到拱圈那一层的哪一点
      // 第四版：光环一带的收到拱正面那一层（见 flatZ），再往外照原来前后散开
      float z0 = (aSeed.w - 0.36)*5.5;
      z0 = mix(z0, flatZ(z0), flatW(max(length(qh) - (RM + HW), 0.0)));
      float tg = (z0 - uRefPos.z)/rd.z;
      // 第二版：夜里光环一带的天（和水里映着的天）整片放回光羽那一层，不再只靠颜色挑。夜空本身近乎全黑，挪了看不出；
      // 只按颜色挑的话，总有一部分辉光漏在天那么远，镜头一偏就在水线两侧朝指针拖出一道横的光痕。
      // 天还亮着（黄昏、蓝调）的时候不这样做：亮的天整片挪近，镜头一动天会分成前后两层
      float nearRing = (1.0 - smoothstep(16.0, 30.0, corDr(qh)))*(1.0 - smoothstep(0.015, 0.06, uSkyLum));
      gk = max(gk, nearRing);
      // 水面只管桥这一侧的（视线过了水面接着往水下走，能走到拱圈那一层）。
      // 例外是光环水线上下那一窄条（|qh.y| < 4 米）：镜头高 2.4 米，光环的水线和真正的地平线之间有一窄条桥后面的水，
      // 映着水线两侧那道横的辉光；它按原来的虚像深度放在极远处，镜头一偏就朝指针拖出一道横光痕（现行版就有，维护者录屏里看得到）
      // 这一窄条的边是软的：硬边的话，镜头一偏，归了位的和没归位的颗粒一个不动一个滑走，中间拉出一块方形的空（第二版维护者指出的「断层」）
      float band = (1.0 - smoothstep(3.0, 7.0, abs(qh.y)))*nearRing;
      if (cls > 1.5 && !(rd.y < -1e-4 && tg > -uRefPos.y/rd.y)) gk = min(gk, band);
      if (fract(aRnd.y*7.31 + aSeed.w*3.17 + 0.5) < gk*uGlowDepth*(1.0 - uDay)){
        distLook = t;
        // 第三版：放回光环那一层就不动了（桥在那一层，镜头绕着它转，它在画面上几乎不挪）；
        // 外圈朝哪边倾靠改亮暗：光羽倾过来的地方这批颗粒亮起来，倾走的地方暗下去
        t = tg;
        // 只管光环外圈：拱内沿和拱洞里的辉光是贴环的，不跟着变。内沿由亮到暗最陡，两张光层稍一对不齐（手机档两张隔帧轮流算、指针划过时液体把光推开），
        // 比值就偏得厉害，那一圈辉光颗粒被压暗——维护者第三版截图里拱内沿空了一块，有一半是它
        relK = smoothstep(1.0, 4.0, corDr(qh));
      }
    }
    wp = uRefPos + rd*t;
    // 只改「比夜空亮出来的那部分」，按象牙白加减：整片乘倍率的话，归了位的偏蓝夜空颗粒也被放大，外圈冒出一团团发蓝的雾
    if (relK > 0.0 && !medium){
      float exc = max(luma(col) - uSkyLum*1.2, 0.0);
      col = max(col + vec3(1.0, 0.985, 0.94)*(exc*(relightM(wp) - 1.0)*relK), 0.0);
    }
    centerK = exp(-dot(uv - 0.5, uv - 0.5)*7.0);
    body = cls == 1.0;
    if (body && uBodyGlow > 0.0) col += seamGlow(wp)*uBodyGlow;
    if (cls == 1.0 || cls == 3.0) fixedKeep = true;
    vAmb = skyish ? 1.0 : 0.3;
    // 白天拱石之间的缝：缝里的颗粒取桥洞里那片天光的颜色（光从桥后透过缝）
    if (cls == 1.0 && !medium && wp.y > 0.3){
      float kj = jointIdx(wp.xy);
      if (jointDist(wp.xy, kj) < GAP*0.5 + uSeamGap && seamLevel(kj) < 0.04){
        vec2 uv2; float t2, c2;
        if (filmUV(vec3(wp.xy*0.62, 0.0), uv2)){ col = film(uv2, t2, c2); seamDot = true; }
      }
    }
  } else if (aKind < 2.5){
    // —— 拱身（和它在水里的倒影）：颗粒填在石头的体积里，一半贴着朝镜头的那一面。镜头一动，看得出桥有厚度 ——
    bool mir = aKind > 1.5;
    float th = aSeed.x*PI;
    float rr = RM + (aSeed.y*2.0 - 1.0)*(HW + 0.3);
    float zz = aSeed.w < 0.5 ? HD*(1.0 - 0.15*rnd(1.0)) : mix(-HD, HD, rnd(1.0));
    wp = vec3(rr*cos(th), rr*sin(th)*(mir ? -1.0 : 1.0), zz);
    vec2 uv;
    if (!filmUV(wp, uv)){ cull(); return; }
    col = film(uv, t, cls);
    bool hit = mir ? cls == 3.0 : cls == 1.0;
    keep = hit ? 1.0 : 0.1;             // 落空的留一成，成了桥边散开的一圈
    fixedKeep = true;
    body = hit && !mir;
    if (body && uBodyGlow > 0.0) col += seamGlow(wp)*uBodyGlow;   // 夜里石头被自己的缝光照着：靠缝的地方亮，石块中间暗
    col *= mix(0.55, 1.0, (zz + HD)/(2.0*HD));   // 越往里越暗
    vAmb = 0.3;
    if (!mir && wp.y > 0.3 && abs(rr - RM) < HW){
      float kj = jointIdx(wp.xy);
      if (jointDist(wp.xy, kj) < GAP*0.5 + uSeamGap){
        // 缝里：夜里缝自己在发光，从前到后是一整片亮的颗粒；白天透过来的是桥洞里的天光
        float lv = seamLevel(kj);
        float rn = (rr - (RM - HW))/(2.0*HW);
        vec3 em = uSeamCol*(lv*fillGate(lv, rn)*pow(clamp(sin(PI*rn), 0.0, 1.0), 0.8)*1.1);
        vec2 uv2; float t2, c2;
        vec3 through = filmUV(vec3(wp.xy*0.62, 0.0), uv2) ? film(uv2, t2, c2) : col;
        col = em + through*(1.0 - clamp(lv*2.0, 0.0, 1.0));
        seamDot = true; keep = 1.0; body = true; cls = 1.0;
      }
    }
  } else if (aKind < 3.5){
    // —— 悬在液体里的尘：真三维位置。哪里有光哪里密，没光的地方几乎看不见 ——
    world = true;
    cls = 5.0;
    bool mir = aSeed.w < 0.26;          // 四分之一画成水里的倒影
    float sel = aRnd.w*(1.0 + uDustExtra);
    vec3 p;
    // 扩散（精修）：每颗一条短行程——原站的「传送带」，走完缩小消失、回到起点再长出来。
    // 行程先快后慢（像一滴墨在水里散开），方向是离开桥：缝里漏出来的顺着光往外，桥边的离开石头，散着的从桥心往四面。
    // 每颗的周期 9～18 秒、相位随机，所以任何时刻都有一批刚冒出来、一批正散开、一批快没了
    cyc = fract(uTime*(0.055 + 0.055*aRnd.x)*uDiffSpd + aRnd.x*31.0);
    float go = uDiffSpd > 0.0 ? (1.0 - exp(-2.2*cyc))/(1.0 - exp(-2.2)) : 0.35;
    float travel = uDiffLen*(0.55 + 0.9*rnd(11.0));
    bool corDustK = false;              // 光羽里那批尘
    if (sel >= 1.0){
      // 景深：撒在光羽一带的尘（多放的那几成）。绕光环一圈、从外沿往外（靠光环密），一程往外漂几米。
      // 第三版：它们不挪，亮不亮直接看画面上这一处的光层——光羽倾到哪，哪的这批尘亮起来，倾走了就暗下去
      if (uSeamSum < 0.001 || uCorDust < 0.001 || uDay > 0.98){ cull(); return; }
      float tb = aSeed.x*PI;
      float dr = -log(max(rnd(1.0), 1e-4))*4.5 + go*travel*0.9;
      vec2 q = vec2(cos(tb), sin(tb))*(RM + HW + dr - 0.8*rnd(2.0));
      float zz = (rnd(3.0) - 0.5)*2.0*(HD + 2.5);
      p = vec3(q, zz);
      clumpP = vec3(q*0.9, zz) + vec3(17.0, 0.0, 0.0);
      keep = 1.0 - uDay;
      corDustK = true;
    } else if (sel < 0.3){
      // 从缝里漏出去，顺着那一束光往外（七成）或往拱洞里（三成）漂
      float k = min(1.0 + floor(aSeed.x*16.0), 16.0);
      float ph = k*PI/NB;
      vec2 rad = vec2(cos(ph), sin(ph)), nrm = vec2(-rad.y, rad.x);
      bool outw = rnd(3.0) < 0.7;
      if (!outw) lifeIn = uInLife;
      float ex = -log(max(rnd(1.0), 1e-4))*0.5 + go*travel*(outw ? 1.0 : 0.45*uInTravel);
      // 这批是贴着拱边最密的尘；它们的疏密噪声按缝取（同一道缝的尘取到的值差不多），一道缝落进絮团的空洞，整道缝的尘一起没了，拱边空出一段
      rimFill = 1.0 - smoothstep(0.6, 2.6, ex);
      float ez = -log(max(rnd(2.0), 1e-4))*(1.0 + 0.18*ex);
      float al = max(RM + (outw ? HW + ex : -(HW + ex)), 0.3);
      float zz = (rnd(4.0) < 0.62 ? 1.0 : -1.0)*(HD*rnd(5.0) + ez);
      // 往洞里漂的那三成：贴着内沿的生在拱正面那一层（见 RIM_Z），不散到前后几米
      if (!outw) zz = mix(zz, HD + RIM_Z*(rnd(12.0) - 0.35), rimFill);
      float ac = (rnd(6.0) + rnd(7.0) + rnd(8.0) - 1.5)*1.4*(0.16 + uBeamSpread*ex);   // 和光束一样是楔形
      p = vec3(rad*al + nrm*ac, zz);
      clumpP = vec3(rad*RM + nrm*(ac*0.3), zz*0.5) + vec3(aSeed.x*40.0, 0.0, 0.0);
    } else if (sel < 0.80){
      // 围着桥的一圈，慢慢离开石头
      float th = aSeed.x*PI;
      float er = -log(max(rnd(1.0), 1e-4))*2.2;
      float ez = -log(max(rnd(2.0), 1e-4))*4.2;
      bool inSide = rnd(3.0) >= 0.6;
      float rr = max(RM + (inSide ? -1.0 : 1.0)*(HW + 0.1 + er), 0.3);   // 贴着内外两道边，不挡在石头正面
      rimFill = 1.0 - smoothstep(0.6, 2.6, abs(rr - RM) - HW);
      float zr = (rnd(5.0) < 0.62 ? 1.0 : -1.0)*(HD*rnd(6.0) + ez);
      // 洞里那一侧贴着内沿的：生在拱正面那一层（见 RIM_Z）
      if (inSide) zr = mix(zr, HD + RIM_Z*(rnd(12.0) - 0.35), rimFill);
      p = vec3(rr*cos(th), rr*sin(th), zr);
      clumpP = p;
      vec3 od = vec3(p.xy/max(rr, 1e-3)*(rr - RM), p.z);
      // 第四版：拱洞里那一侧的尘出生后很快就显出来、往洞里漂得也短一些。原来要等长到看得见时已经离开石块一两米，
      // 紧贴内沿约 2 米宽的一带颗粒很稀（关掉扩散对比：内沿处亮度从 1～2 升到 16～22）——维护者说的「拱附近稀疏、像断层」有一半是它
      float tr = travel*(inSide ? uInTravel : 1.0);
      if (inSide) lifeIn = uInLife;
      p += normalize(od + vec3(0.0, 0.0, 1e-3))*(go*tr*0.75) + vec3(0.0, 0.0, go*tr*uDiffAxial);
    } else {
      // 远远近近散着的：从桥心往四面很慢地散开
      p = vec3((aSeed.x - 0.5)*2.0*max(34.0, uDRef*uRefTan.x*0.8), 0.2 + aSeed.y*aSeed.y*24.0, -22.0 + aSeed.z*(uDRef*0.8 + 22.0));
      clumpP = p;
      p += normalize(p + vec3(0.0, 0.0, 1e-3))*(go*travel*0.6) + vec3(0.0, 0.0, go*travel*uDiffAxial);
      keep = 0.6;
    }
    // 白天阳光是斜着穿过缝的，尘跟着光的方向排
    p.xy += uSunShear*p.z;
    p.y = max(p.y, 0.05);
    if (abs(p.z) < HD && occ2D(p.xy, 0.02, GAP) > 0.5){ cull(); return; }   // 石头里面没有
    wp = mir ? vec3(p.x, -p.y, p.z) : p;
    // 第四版：靠桥的尘（缝里漏出的、围着桥的、光羽一带多撒的）沿原位视线收到拱正面那一层；远远散着的不收
    if (sel < 0.8 || corDustK){
      float fk = flatW(abs(length(p.xy) - RM) - HW);
      if (fk > 0.0){ distLook = length(wp - uCamPos); wp = flatOnHome(wp, fk); }
    }
    if (offscreen(wp, 0.042*uBrown*uFovK*du)){ cull(); return; }
    vec2 uv;
    if (!filmUVc(wp, uv)){ cull(); return; }                                // 近处散着的尘铺得比底片宽，镜头往旁边一带就进画面
    float tb, cb;
    vec3 bg = film(uv, tb, cb);
    if (mir && cb < 1.5){ cull(); return; }                                 // 倒影只落在水上
    // 亮不亮只看它那里有没有光：白天是太阳的光束，夜里是缝光
    vec3 V = normalize(p - uCamPos);
    sunCos = dot(V, uSunDir);
    vec3 lit = vec3(0.0);
    if (uSunAmt > 0.001) lit += uSunCol*min(sunVis(p)*phaseHG(sunCos, 0.8)*uSunAmt*uBeam, 1.3);
    // 夜里照着它的是和光层同一个光场：飘进光束里就亮，散出去就暗下去
    if (uSeamSum > 0.001){
      if (corDustK) lit += texture(uLightL, liveUV(wp)).rgb*uCorDust;                          // 光羽里那批尘：画面上这里有多少光就多亮
      else lit += (seamLight(p)*uDustLit + seamGlow(p)*0.12)*(uGlowAmt*mix(1.0, relightM(wp), smoothstep(1.0, 4.0, length(p.xy) - (RM + HW))));   // 其余的：原来的光照 × 光羽倾过来了没有（只在光环外圈）
    }
    if (mir) lit *= 0.45;
    col = mix(lit + bg*0.2, bg*0.9 + lit, uDay);
    kr = rnd(9.0);
    vAmb = 0.6;
    sunCos = 0.0;
  } else {
    // —— 水面：按真实距离铺开。远处自然挤成地平线上一条细密的带，越近越稀、越大，这是纵深的主要来源 ——
    // 要铺满实时镜头看得到的全部水面：视差会把镜头往旁边、往下、往后带，原来只铺在底片视锥里，镜头一偏就露出一道斜边、脚下一片空。
    // 远近见 waterDist（近处多铺一段）；横向每颗在水面上不动，按周期绕着这一深度上的视线中心卷回来——
    // 周期比画面宽一圈，镜头偏到哪两边都是满的，卷回去的那一下总在画面外
    cls = 4.0;
    vec3 fh = normalize(vec3(-uRefRot[2].x, 0.0, -uRefRot[2].z)), rt = uRefRot[0];
    float d = waterDist(aSeed.z, aKind > 4.5);
    vec3 rel = uCamPos - uRefPos;
    vec3 fl = -vec3(uView[0].z, uView[1].z, uView[2].z);                    // 实时镜头朝哪看
    float xc = dot(rel, rt) + (d - dot(rel, fh))*dot(fl, rt)/max(dot(fl, fh), 1e-3);   // 这一深度上视线中心在哪（横向）
    float hw = uRefTan.x*d + uWatM.x;                                        // 半个周期 = 底片的半宽 + 镜头推拉的余量
    float xs = (aSeed.x*2.0 - 1.0)*hw;
    wp = vec3(uRefPos.x, 0.0, uRefPos.z) + fh*d + rt*(xs - 2.0*hw*floor((xs - xc)/(2.0*hw) + 0.5));
    wp.y = 0.0;
    clumpP = wp;
    // 扩散（精修）：水面颗粒从桥下往镜头这边荡开——每颗一程挪自己距离的几成（横向不动，透视下就是从桥心往外散）。
    // 按距离的比例挪，水面「按对数均匀」的疏密不变；一程走完缩小消失、回到起点
    if (uWaterFlow > 0.0){
      cyc = fract(uTime*(0.05 + 0.05*aRnd.x)*max(uDiffSpd, 0.0) + aRnd.x*31.0);
      float gw = (1.0 - exp(-2.2*cyc))/(1.0 - exp(-2.2));
      wp -= fh*(d*uWaterFlow*(gw - 0.5));
    }
    if (offscreen(wp, 0.084*uBrown*uFovK*length(wp - uCamPos))){ cull(); return; }   // 布朗运动 + 环流最多挪 0.041·w2d，w2d ≤ 2·距离·uFovK
    vec2 uv;
    if (!filmUVc(wp, uv)){ cull(); return; }                                // 镜头脚下、两侧出了底片的，取最近那一格的颜色
    float cb;
    col = film(uv, t, cb);
    if (cb < 1.5){ cull(); return; }                                        // 那一格不是水
    if (cb > 2.5) cls = 4.5;
    if (uSeamSum > 0.001) col += seamGlow(vec3(wp.x, 0.4, wp.z))*(0.2*uGlowAmt);
    // 水面上的光路（月光路）：水有细浪，灯的倒影被上下拉长，一直拖到镜头脚下。落在光路里的颗粒一闪一闪
    if (uGlitter > 0.001 && !medium){
      vec3 Vd = normalize(wp - uCamPos);
      vec3 R = vec3(Vd.x, -Vd.y, Vd.z);                                     // 平静水面会把视线反射到哪个方向
      float tw = pow(max(sin(uTime*(1.1 + 2.6*aRnd.y) + aRnd.x*40.0), 0.0), 6.0);   // 每颗各闪各的
      vec3 gl = vec3(0.0);
      if (uSeamSum > 0.001 && R.z < -1e-3){
        // 夜：反射的视线打到桥所在的平面上，离那一圈灯有多远（上下方向放宽，左右收紧）
        float tq = -wp.z/R.z;
        vec2 q = wp.xy + R.xy*tq;
        float ax = abs(q.x);
        if (tq > 0.0 && ax < RM + HW){
          float yr = sqrt(max(RM*RM - q.x*q.x, 0.0));
          float dv = (q.y - yr)/(0.085*tq + 0.4);
          float lv = seamLevel(clamp(floor(atan(yr, q.x)*(NB/PI) + 0.5), 1.0, NB - 1.0));
          gl += uSeamCol*(lv*exp(-dv*dv)*smoothstep(RM + HW, RM - 0.5, ax)*uGlowAmt);
        }
      }
      if (uSunAmt > 0.001){
        // 昼：离太阳的方向有多远
        vec3 dS = R - uSunDir;
        gl += uSunCol*(exp(-dS.x*dS.x/(0.05*0.05) - dS.y*dS.y/(0.11*0.11))*uSunAmt*1.6);
      }
      col += min(gl*(tw*uGlitter), vec3(0.9));
    }
    kr = rnd(9.0);
    vAmb = 1.6;
    // 水面上的光是一条通向桥的路：正对着桥的那一溜亮，往两边暗下去
    centerK = exp(-wp.x*wp.x/(26.0*26.0));
  }
  if (keep <= 0.0){ cull(); return; }
  // 夜里水中的倒影：灯碎成一片片亮斑，暗处压下去、亮处提起来
  if (!medium && (cls == 3.0 || cls == 4.5)){
    float lr = luma(col);
    col *= mix(1.0, mix(0.35, 1.25, smoothstep(0.02, 0.35, lr)), uGlint);
  }

  // 换算到原站尺度：ds = 相当于离镜头多远；w2d = 原站一个单位在这个深度合多少米
  float dist = length(wp - uCamPos);
  float ds, w2d;
  if (world){
    ds = clamp((distLook > 0.0 ? distLook : dist)/du, 0.12, 4.0);
    w2d = du*uFovK;
    vDio = wp/du*6.0;
  } else {
    ds = clamp(1.5*pow((distLook > 0.0 ? distLook : dist)/uDRef, 0.3), 0.5, 3.2);
    if (cls < 0.5 || (cls > 1.5 && cls < 2.5)) ds = min(ds, 2.4);
    w2d = dist/ds*uFovK;
    if (aKind > 3.5) vDio = vec3(wp.x, 0.0, wp.z*0.3)/du*5.0;   // 沿纵深拉长三倍多，否则近处的光纹是一排排整齐的横线
    else { vec3 q = (wp - uRefPos)*uRefRot; vDio = vec3(q.xy/max(-q.z, 1e-3)/uFovK*ds, -ds); }
  }
  if (medium){
    // 介质沿原位视线收到拱圈那一层（z = 0），整层跟着拱一起走、自己不带纵深。
    // 原来每颗按底片的远近放：镜头一偏，拱洞里那团远处的亮天朝一边滑出拱圈、拱圈原位留下一道暗弧，
    // 糊开以后就是一个和颗粒对不上的「脱离出来的环」（维护者 12-06 白天录屏）；远处的天整片往一侧滑，
    // 另一侧画面边上没有介质，露出一条黑边。介质是糊过四遍的底色，挪到同一层看不出纵深上的差别；
    // 镜头绕着拱转，拱那一层在画面上几乎不动，底片多拍的那一圈（OS）就够盖满画面
    vec3 dd = wp - uRefPos;
    vec3 mp = dd.z < -1e-3 ? uRefPos + dd*(-uRefPos.z/dd.z) : wp;
    gl_Position = uProj*(uView*vec4(mp, 1.0));
    vCol = min(col, vec3(uMedClamp))*uMedGain;   // 夜里介质不带灯的亮度：灯的光晕交给光体积和泛光
    vSz = uMedSize;
    gl_PointSize = uMedSize;
    return;
  }

  // 疏密：悬浊液不是匀的，有的地方聚成絮、有的地方空着，絮团缓缓飘移
  float vis = 1.0;
  {
    float keepEff = keep;
    if (!fixedKeep){
      if (world){
        // 精修：按起点算，絮团跟着颗粒一起散开（按当下位置算的话，颗粒走过一张静止的疏密图，会一颗颗闪进闪出）
        vec3 np = clumpP*0.11 + vec3(uTime*0.006, -uTime*0.004, uTime*0.003);
        float vn = vnoise3(np)*0.6 + vnoise3(np*2.7 + 4.3)*0.4;
        // 贴着石拱边（2.5 米以内）的那圈尘只轻轻起伏：絮团的空洞（9 米上下）落在拱边时，会把贴边的尘整段剔掉，
        // 拱边就空出一条带子（洞里远处散着的尘和它不相关，照样在）——维护者 12-04 圈的「左边内侧断层」就是它，位置随时间挪
        keepEff *= mix(mix(0.08, 1.05, smoothstep(0.32, 0.68, vn)), 1.0, rimFill*0.75);
      } else if (aKind > 3.5){
        // 远近按离底片镜头算，絮团钉在水面上；原来按实时镜头算，镜头一动近处的颗粒就成片地闪现、消失
        vec2 np = vec2(clumpP.x*0.045, log(max(length(clumpP - uRefPos), 1.0))*2.2) + vec2(uTime*0.008, -uTime*0.005);
        float vn = vnoise(np)*0.6 + vnoise(np*2.6 + 3.7)*0.4;
        keepEff *= mix(0.15, 1.05, smoothstep(0.3, 0.7, vn));
      } else {
        vec2 vp = vDio.xy*0.85 + vec2(uTime*0.012, -uTime*0.007);
        float vn = vnoise(vp)*0.6 + vnoise(vp*2.3 + 7.1)*0.4;
        keepEff *= mix(0.15, 1.5, smoothstep(0.28, 0.72, vn));
      }
    }
    vis = smoothstep(kr - 0.05, kr + 0.05, keepEff);
    if (vis <= 0.0){ cull(); return; }
  }

  // 每颗颗粒自己的明暗：多数偏暗，少数亮；亮的略暖、暗的略冷
  float gr = (aRnd.y + fract(aRnd.y*57.31 + aRnd.w*11.7))*0.5;
  if (seamDot) gr = mix(0.5, gr, 0.25);
  // 白天：离太阳近的颗粒迎着光发亮，其余的偏暗，像沉在乳白液体里的颜料
  float bias = uGrainBias + uSunGlint*smoothstep(0.90, 0.995, sunCos);
  if (cls == 1.0 || cls == 3.0) bias = uGrainBias*1.35;
  if (seamDot) bias = 0.0;
  float g = exp2((gr - 0.5)*uGrain + bias);
  vec3 tint = mix(vec3(0.93, 0.99, 1.08), vec3(1.05, 1.0, 0.94), clamp(0.5 + (gr - 0.5)*1.8, 0.0, 1.0));
  col = max(mix(vec3(luma(col)), col, uSat), 0.0);
  // 夜里除了桥身，颗粒只加光、不遮挡，越远越暗（原站：离镜头 4.5 个单位淡到没有）
  float nightK = body ? 1.0 : mix((1.0 - smoothstep(0.0, 4.5, ds))*1.35*(world ? 1.0 : uNightLift), 1.0, uDay);
  vCol = col*tint*(g*nightK) + star;
  vOpq = body ? 1.0 : uDay;
  vAmb *= mix(mix(0.12, 1.0, centerK), 1.0, uDay);
  if (halo){
    // 光晕：只有亮的颗粒才有
    float hk = smoothstep(uHaloLo, uHaloHi, luma(vCol));
    if (hk < 0.02){ cull(); return; }
    vCol *= hk*uHaloGain;
    vOpq = 0.0;
  } else if (uHaloFold > 0.5){
    // 手机档不单画光晕那一遍（要把全部颗粒的顶点着色器重跑一次）：亮的颗粒把自己那个点放大一倍，柔光画在同一个点的外圈
    float hk = smoothstep(uHaloLo, uHaloHi, luma(vCol));
    if (hk >= 0.02) vHalo = hk*uHaloGain;
  }

  float life = 1.0;
  if (uBrown > 0.001){
    if (cyc >= 0.0){
      // 扩散行程的两头：刚冒出来时从无长大，快走完时缩小消失（原站的 conveyorLife 也是乘在点径上）
      life = smoothstep(0.0, lifeIn, cyc)*(1.0 - smoothstep(0.58, 1.0, cyc));
    } else {
      // 颗粒在光里待一阵，又游出去（每颗 6～14 秒一轮）
      float ph = fract(uTime*(0.07 + 0.09*aRnd.x) + aRnd.x*31.0);
      life = smoothstep(0.0, 0.12, ph)*(1.0 - smoothstep(0.82, 1.0, ph));
    }
    // 布朗运动：快而细的抖，叠上慢而大的游走；离镜头近的看起来动得多
    vec3 b = walk(0.38, 0.0)*0.0022 + walk(2.3, 5.0)*0.0085;
    // 另有很慢的整体环流：邻近的颗粒一起缓缓挪动（几道互相调制的正弦；原来用旋度噪声，一颗颗粒要算 48 个哈希）
    vec3 fq = wp/du*1.3 + vec3(uTime*0.012, uTime*0.008, -uTime*0.01);
    vec3 cv = vec3(sin(fq.y*2.3 + 1.7*sin(fq.z*1.1)), sin(fq.z*1.9 + 1.3*sin(fq.x*1.3)), sin(fq.x*2.1 + 1.5*sin(fq.y*0.9)))*0.013;
    // 精修：尘和水面另有一层更细、更快的卷动（原站 Sidekick 页的旋度流：尺度 3.86、速度 1、强度 0.177×0.16×(0.45 + 随机)）
    vec3 sw = vec3(0.0);
    if ((world || aKind > 3.5) && uSwirl > 0.0){
      vec3 sq = wp/du*uSwirlScale + vec3(uTime*0.08, uTime*0.05, -uTime*0.04)*uSwirlSpd;
      sw = vec3(sin(sq.y*2.3 + 1.7*sin(sq.z*1.1)), sin(sq.z*1.9 + 1.3*sin(sq.x*1.3)), sin(sq.x*2.1 + 1.5*sin(sq.y*0.9)))*(uSwirl*0.16*(0.45 + aRnd.w));
    }
    vec3 off = (b*(body ? 0.45 : 1.0) + cv*(body ? 0.12 : 1.0) + sw)*(w2d*uBrown);
    if (aKind > 3.5) off.y = 0.0;
    // 贴着拱边的尘：只顺着拱圈打旋、前后飘，不沿半径方向被推开。旋涡和整体环流是成片的（十来米一个旋），
    // 一片推开就是三四米：拱边那一段的尘一起离开石块，内沿空出一条带，旋涡挪到哪、空带跟到哪（维护者 12-04 连着圈了三次的「断层」）。
    // 前后也收一些：前后飘几米，透视下同样会让它离开石块的边
    if (rimFill > 0.0){
      vec2 rh = wp.xy/max(length(wp.xy), 1e-3);
      off.xy -= rh*(dot(off.xy, rh)*rimFill);
      off.z *= 1.0 - 0.6*rimFill;
    }
    wp += off;
  }

  vec4 mv = uView*vec4(wp, 1.0);
  vec4 clip = uProj*mv;
  if (uFluidInfluence > 0.0001 && clip.w > 0.0001){
    // 原站：按流体速度在屏幕方向上推开颗粒，越远推得越少
    vec2 suv = clamp(clip.xy/clip.w*0.5 + 0.5, 0.0, 1.0);
    vec2 fv = texture(uFluid, suv).xy;
    float depthAtten = 1.0/(1.0 + ds*0.3);
    mv.xy += fv*(uFluidInfluence*0.02*depthAtten*w2d);
    clip = uProj*mv;
  }
  gl_Position = clip;
  vSeed = fract(aRnd.x*17.13 + aRnd.y*3.71 + aRnd.z*11.47);

  // 点径（原站的式子）：大多数偏小，少数偏大；离得越近越大，封顶
  float intro = smoothstep(aRnd.w*0.6, aRnd.w*0.6 + 0.4, uIntro);
  float baseSize = mix(0.6, 1.6, pow(aRnd.z, 4.0));
  float ps = min(uPointSize*baseSize*(120.0/max(ds, 0.1)), uMaxPointSize);
  if (seamDot || isStar) ps *= 0.85;
  ps *= mix(1.0, life, body ? 0.4 : 1.0)*vis*intro;
  if (ps < 0.05){ cull(); return; }
  // 景深：焦点在桥上。离焦的颗粒略大一点、成一小团柔光，相应变淡；不画成圆斑
  float coc = uAper*abs(1.0/ds - 1.0/1.5);
  float tot = ps + coc;
  vCol *= pow(ps/tot, 1.4);
  vSoft = smoothstep(0.5, 2.0, coc);
  if (halo){ tot *= uHaloSize; vSoft = 1.0; }
  tot *= uSizeScale;
  if (tot < 0.4*uSizeScale){ cull(); return; }
  vSz = tot;
  vFull = (vHalo > 0.0 ? tot*uHaloSize : tot) + 1.0;   // 多画一圈给边缘抗锯齿
  gl_PointSize = vFull;
  // 焦散和闪点（原来在片元着色器里逐像素算；同一颗点上每个像素的值本来就一样）。光晕那一遍用不到
  vCaus = 0.0; vSpark = 0.0;
  if (!halo){
    vCaus = causticsPattern(vDio);
    if (uCausticsSparkle > 0.0001){
      float sparse = smoothstep(0.985, 1.0, vSeed);
      float twinkle = 0.5 + 0.5*sin(uTime*mix(4.0, 11.0, vSeed) + vSeed*37.699112);
      float pulse = smoothstep(0.72, 1.0, twinkle);
      pulse *= pulse*pulse;
      vSpark = uCausticsSparkle*sparse*pulse*min(0.1 + 2.0*luma(vCol), 1.0);
    }
  }
}
`;
const FS_DOT = FS_HEAD + `
in vec3 vCol;
in float vCaus;
in float vSpark;
in float vSeed;
in float vSz;
in float vOpq;
in float vSoft;
in float vAmb;
in float vHalo;
in float vFull;
uniform float uTime, uPass, uMedW, uHaloSize;
uniform float uCausticsStrength, uCausticsMod;
uniform vec3 uCausticsColor;
out vec4 fragColor;

void main(){
  vec2 uv = gl_PointCoord - 0.5;
  float r2 = dot(uv, uv);
  if (uPass > 1.5){
    // 介质：每颗颗粒把自己的颜色晕开一小团，累加后再除以权重
    float w = max(exp(-r2*20.0) - 0.0067, 0.0)*uMedW;
    fragColor = vec4(vCol*w, w);
    return;
  }
  float d = sqrt(r2)*vFull;                      // 离点心几个像素
  float disc = clamp(vSz*0.5 - d + 0.5, 0.0, 1.0);
  // 并进来的光晕（手机档）：和单画那一遍同一个式子——两倍大、从点心向外淡出的一团
  float glow = 0.0;
  if (vHalo > 0.0){
    float hr = max(vSz*uHaloSize*0.5, 0.25), rh = min(d/hr, 1.0);
    glow = clamp(hr - d + 0.5, 0.0, 1.0)*exp(-rh*rh*2.8)*(0.45 + 0.55*clamp(vSz*uHaloSize, 0.0, 1.0))*vHalo;
  }
  if (disc <= 0.0 && glow < 0.003) discard;
  float rn = min(d/max(vSz*0.5, 0.25), 1.0);
  float a = disc*mix(1.0, exp(-rn*rn*2.8), vSoft);
  a *= 0.45 + 0.55*clamp(vSz, 0.0, 1.0);         // 不到一个像素的点淡一些
  if (uPass > 0.5){ fragColor = vec4(vCol*a, 0.0); return; }   // 光晕：只加光
  // 液体里游动的光（原站的焦散）：夜里它不凭空给颗粒加亮，只让有光的地方一缕一缕地明暗起伏，另给暗处留一点很淡的冷光
  float c = vCaus;
  vec3 color = vCol*(1.0 + c*uCausticsMod) + uCausticsColor*(c*uCausticsStrength*vAmb);
  if (vSpark > 0.0){
    float r2n = rn*rn*0.25;
    float center = smoothstep(0.18, 0.0, r2n);
    color += mix(uCausticsColor, vec3(1.0), 0.82)*(vSpark*center);
  }
  fragColor = vec4(color*a + vCol*glow, a*vOpq);
}
`;

/* ================================================================
   光体积：雾里看得见的光，按实时镜头算，叠在介质上，大部分罩在颗粒前面
   原站后面几页的光体积是把一段视频的各帧沿深度叠成一块发光的雾；这里没有视频，光来自画面自己：
   白天是太阳穿过拱缝和桥洞的光束（沿视线步进，取样集中在桥前后）；
   夜里是缝光顺着缝漏出去的十六片薄光（每片是一个平面，直接和视线求交，不用步进，也就没有噪点）。
   视线过了水面按镜像接着算，所以水里各有一份倒影。雾的浓淡沿深度缓缓流动，会被流体场搅动。
   ================================================================ */
const FS_LIGHT = FS_HEAD + COMMON + `
uniform sampler2D uFluid;
uniform vec2 uOutRes, uTanFov;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform float uSunAmt, uGlowAmt, uFanAmt, uShaft, uFluidK, uDRef, uDrift, uReflK;
uniform vec3 uZoom;   // 开机推镜：门心（ndc）与缩放；平时 (0, 0, 1)
uniform int uSteps;
uniform int uNSteps;      // 夜里沿视线走几步
uniform float uFrame;     // 帧序号：每帧换一组抖动，时域累积把噪点抹平
uniform float uTyn;       // 夜里光层的总增益
out vec4 fragColor;
float flowK(vec3 p){
  float cur = vnoise(vec2(p.x*0.21 + p.y*0.13, p.z*0.085 + uDrift))*0.65 + vnoise(vec2(p.y*0.31 - p.x*0.09 + 4.7, p.z*0.19 + uDrift*1.7))*0.35;
  return 0.35 + 1.5*smoothstep(0.25, 0.8, cur);
}
// 白天的光束也用同一份流动的雾纹（平均浓度和原来的 flowK 差不多）
float fogFlow(vec3 p){ return fogDensity(p)*(0.25 + 0.9*mist(p)); }
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec3 rd = normalize(uCamRot*vec3((uZoom.xy + (uv*2.0 - 1.0 - uZoom.xy)/uZoom.z)*uTanFov, -1.0));
  vec3 ro = uCamPos;
  if (uFluidK > 0.0){ vec2 fv = texture(uFluid, uv).xy*uFluidK; ro += uCamRot[0]*fv.x + uCamRot[1]*fv.y; }
  // 桥身挡住后面的光
  float tStop = 1e9;
  if (rd.z < -1e-4){
    float tF = (HD - ro.z)/rd.z, tB = (-HD - ro.z)/rd.z;
    vec2 qF = ro.xy + rd.xy*tF, qB = ro.xy + rd.xy*tB;
    qF.y = abs(qF.y); qB.y = abs(qB.y);
    if (tF > 0.0 && occ2D(qF, 0.03, GAP) > 0.5) tStop = tF;
    else if (tB > 0.0 && occ2D(qB, 0.03, GAP) > 0.5) tStop = tB;
  }
  // 夜：沿视线步进，累积缝光照在雾里的散射（精修）。只在桥前后一段里走，出了这段光场已经接近零
  vec3 fan = vec3(0.0);
  if (uSeamSum > 0.001 && uNSteps > 0 && rd.z < -1e-3){
    // 景深：光场是现行版那份，只是外圈沿原位视线往镜头挪了（corUndo 找回挪之前的位置再算）。
    // 分两段走：拱圈前后一段（和现行版同一段，±8.5 米，贴着拱圈的光变化快，步子小）；往镜头这边再一长段（挪出去的外圈，步子大）。
    // 视线朝 -z 走：先过长的那段（z 从 ZF 到 ZM），再过拱圈那段（ZM 到 -ZB，被桥身挡住就停）。不挪（uCorK = 0）时就是现行版
    const float ZB = 8.5, ZM = 8.5;
    bool far2 = uCorK > 0.0;
    float ZF = min(ZM + uCorMax + 2.0, ro.z*0.86);
    float tEnd = min(tStop, 400.0);
    float tN = clamp((ZF - ro.z)/rd.z, 0.0, tEnd), tM = clamp((ZM - ro.z)/rd.z, 0.0, tEnd), tF = clamp((-ZB - ro.z)/rd.z, 0.0, tEnd);
    int nB = far2 ? (uNSteps*2)/5 : 0, nA = uNSteps - nB;
    float dA = (tF - tM)/float(nA), dB = nB > 0 ? (tM - tN)/float(nB) : 0.0;
    vec2 fc = gl_FragCoord.xy + mod(uFrame, 64.0)*vec2(5.588238, 7.388238);
    float jit = fract(52.9829189*fract(dot(fc, vec2(0.06711056, 0.00583715))));
    vec2 cOff = ro.xy - uHome.xy;   // 镜头离原位多远（横、竖）
    for (int i = 0; i < 64; i++){
      if (i >= uNSteps) break;
      bool zb = i >= nA;
      float dt = zb ? dB : dA;
      if (dt <= 1e-5) continue;
      vec3 p = ro + rd*(zb ? tN + (float(i - nA) + jit)*dB : tM + (float(i) + jit)*dA);
      vec3 p0 = p;
      float side = 1.0;
      if (far2){
        vec2 q = corFoot(p);
        float dr = corDr(q);
        p0 = corOnRay(q, p.z - corZ(dr));
        // 视线在挪过的光羽里走多长：镜头偏到哪一侧，那一侧的视线就顺着喇叭壁走、走得长，光会又短又亮地堆在光环边上，
        // 看着又像「光跟着指针」；按走的长短补平（|1 − 喇叭斜率 × 视线扫过的速度|）
        if (uCorSide > 0.0 && dr > 0.0){
          float kl = uCorK*exp(-uCorK*dr/uCorMax);
          float dz = uHome.z - p.z;
          float g = dot(cOff, q/max(length(q), 1e-3))*uHome.z/(dz*dz);
          side = pow(clamp(abs(1.0 - kl*g), 0.3, 2.5), uCorSide);
        }
      }
      bool refl = p0.y < 0.0;                      // 水面以下：光场的倒影（水面略暗、略糊）
      vec3 pm = vec3(p0.x, abs(p0.y), p0.z);
      vec3 L = seamLight(pm);
      if (L.r + L.g + L.b < 2e-4) continue;
      fan += L*(mistRay(pm)*side*dt*(refl ? uReflK : 1.0));
    }
    fan *= uTyn;
  }
  // 昼：太阳的光束
  vec3 acc = vec3(0.0);
  float sunS = 0.0, sunU = 0.0;
  if (uSunAmt > 0.001 && uSteps > 0){
    float tEnd = min(tStop, 170.0);
    float tA = rd.z < -1e-4 ? clamp(-ro.z/rd.z, 0.0, tEnd) : min(uDRef, tEnd);
    float t0 = max(tA - 34.0, 0.0), t1 = min(tA + 16.0, tEnd);
    float N = float(uSteps);
    float jit = fract(52.9829189*fract(dot(gl_FragCoord.xy + mod(uFrame, 64.0)*vec2(5.588238, 7.388238), vec2(0.06711056, 0.00583715))));
    float phD = phaseHG(dot(rd, uSunDir), 0.72);
    float phR = phaseHG(dot(vec3(rd.x, -rd.y, rd.z), uSunDir), 0.72);
    float T = 1.0;
    for (int i = 0; i < 64; i++){
      if (i >= uSteps) break;
      float u = (float(i) + jit)/N;
      float t, dt;
      if (u < 0.22){ dt = t0/(0.22*N); t = t0*u/0.22; }
      else if (u < 0.82){ dt = (t1 - t0)/(0.6*N); t = t0 + (t1 - t0)*(u - 0.22)/0.6; }
      else { dt = (tEnd - t1)/(0.18*N); t = t1 + (tEnd - t1)*(u - 0.82)/0.18; }
      if (dt <= 0.0) continue;
      vec3 p = ro + rd*t;
      bool refl = p.y < 0.0;
      vec3 pm = vec3(p.x, abs(p.y), p.z);
      float den = fogFlow(pm);
      float v = sunVis(pm);
      float w = T*den*dt*(refl ? uReflK : 1.0);
      sunS += w*v; sunU += w;
      acc += uSunCol*(w*v*(refl ? phR : phD)*uSunAmt*uShaft);
      T *= exp(-den*dt*0.6);
    }
  }
  // alpha：这条视线上的雾有几成照得到太阳。亮底上再加光是看不出光束的，要靠它把被桥挡住的那部分压暗
  fragColor = vec4(acc + fan*(uFanAmt*uGlowAmt), sunU > 1e-6 ? sunS/sunU : 1.0);
}
`;

/* 介质的模糊：带着权重一起糊，最后一遍除以权重得到颜色 */
const FS_MEDBLUR = FS_HEAD + `
uniform sampler2D uTex;
uniform vec2 uOutRes, uDir;
uniform float uResolve;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec4 s = texture(uTex, uv)*0.227027;
  s += (texture(uTex, uv + uDir*1.3846) + texture(uTex, uv - uDir*1.3846))*0.3162162;
  s += (texture(uTex, uv + uDir*3.2308) + texture(uTex, uv - uDir*3.2308))*0.0702703;
  fragColor = uResolve > 0.5 ? vec4(s.rgb/max(s.a, 1e-4), 1.0) : s;
}
`;
/* 拖影：原站后处理里的那一段（上一帧衰减后和这一帧取大值），只作用在颗粒层 */
const FS_TRAIL = FS_HEAD + `
uniform sampler2D uCur, uPrev, uFluid;
uniform vec2 uOutRes;
uniform float uDamp, uStrength, uThresh;
uniform float uCamSup;   // 景深：镜头在快移，拖影压掉几成（0 = 不压）
uniform float uHasFluid; // 流场在不在动
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec4 cur = mdFin(texture(uCur, uv), vec4(0.0));
  vec4 prev = mdFin(texture(uPrev, uv), cur);   // 拖影是逐帧累加的：上一帧的坏值不许带下去
  float keep = step(uThresh, dot(prev.rgb, vec3(0.299, 0.587, 0.114)));
  vec4 after = max(cur, prev*(uDamp*keep));
  // 镜头快移时近处水面颗粒拖成一排排点，所以压拖影；但指针划过、液体被搅动的地方照旧留：
  // 鼠标一动镜头就跟着动，整屏一起压的话，被搅开的颗粒走了不留痕，划过的地方成了一块干净的空洞（维护者第三版截图里拱内沿那块）
  float sup = uCamSup;
  if (uHasFluid > 0.5 && sup > 0.0) sup *= 1.0 - smoothstep(0.15, 0.8, length(texture(uFluid, uv).xy));   // 液体在动才读流速（整屏每个像素一次）
  fragColor = mix(cur, after, clamp(uStrength*(1.0 - sup), 0.0, 1.0));
}
`;

/* 底片颜色的时域平滑，顺带把底片上的体积光（半分辨率、已糊过）加进来：rgb = 底片 + 体积光，a = 体积光的亮度。
   颗粒到这一张取色就只取一次（原来底片、体积光各取一次——画颗粒那一遍里每多取一次纹理，核显上就多 1 毫秒左右）。
   体积光也跟着平滑了：手机档它三帧才重算一次，原来是一跳一跳的 */
const FS_REFS = FS_HEAD + `
uniform sampler2D uCur, uPrev, uVol;
uniform vec2 uOutRes;
uniform float uK;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec3 v = texture(uVol, uv).rgb;
  vec4 cur = mdFin(vec4(texture(uCur, uv).rgb + v, dot(v, vec3(0.2126, 0.7152, 0.0722))), vec4(0.0));
  fragColor = mix(mdFin(texture(uPrev, uv), cur), cur, uK);   // 混合比是 1 也洗不掉 NaN（NaN × 0 还是 NaN），要先换掉
}
`;

/* 精修：光层的时域累积。夜里的光是每帧换一组抖动步进出来的，单帧有颗粒状的噪点，和前几帧按指数平均抹平。
   镜头动得很慢、光层又很柔，不做重投影也看不出拖影 */
const FS_ACC = FS_HEAD + `
uniform sampler2D uCur, uPrev;
uniform vec2 uOutRes;
uniform float uK;
out vec4 fragColor;
void main(){
  vec2 uv = gl_FragCoord.xy/uOutRes;
  vec4 c = mdFin(texture(uCur, uv), vec4(0.0));
  fragColor = mix(mdFin(texture(uPrev, uv), c), c, uK);
}
`;

/* 换尺寸时把逐帧累积的一张铺到新尺寸的那张上。画面变宽变高，取景跟着变：新画面里的一点落在旧画面的哪里，
   按新旧两台镜头视野的比例绕画面中心缩放（uScale）；新露出来的边沿取旧画面最靠边的那一列，过几帧就被新的盖掉 */
const FS_CARRY = FS_HEAD + `
uniform sampler2D uTex;
uniform vec2 uOutRes, uScale;
out vec4 fragColor;
void main(){
  vec2 uv = 0.5 + (gl_FragCoord.xy/uOutRes - 0.5)*uScale;
  fragColor = mdFin(texture(uTex, uv), vec4(0.0));
}
`;

/* 精修：64³ 可平铺的 3D 噪声，两个通道（R 柔的 fbm，G 一缕一缕的脊状 fbm），CPU 上生成一次 */
function noiseVolume(N) {
  let s = 0x2f6b9a3d;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const lattice = (P) => { const a = new Float32Array(P * P * P); for (let i = 0; i < a.length; i++) a[i] = rnd(); return a; };
  const oct = [[4, 0.5], [8, 0.3], [16, 0.2]];
  const LA = oct.map(([P]) => lattice(P)), LB = oct.map(([P]) => lattice(P));
  const fade = (t) => t * t * (3 - 2 * t);
  function vn(L, P, x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const fx = fade(x - xi), fy = fade(y - yi), fz = fade(z - zi);
    const i0 = ((xi % P) + P) % P, j0 = ((yi % P) + P) % P, k0 = ((zi % P) + P) % P;
    const i1 = (i0 + 1) % P, j1 = (j0 + 1) % P, k1 = (k0 + 1) % P;
    const g = (i, j, k) => L[(k * P + j) * P + i];
    const a = g(i0, j0, k0) + (g(i1, j0, k0) - g(i0, j0, k0)) * fx, b = g(i0, j1, k0) + (g(i1, j1, k0) - g(i0, j1, k0)) * fx;
    const c = g(i0, j0, k1) + (g(i1, j0, k1) - g(i0, j0, k1)) * fx, d = g(i0, j1, k1) + (g(i1, j1, k1) - g(i0, j1, k1)) * fx;
    const e = a + (b - a) * fy, f = c + (d - c) * fy;
    return e + (f - e) * fz;
  }
  const out = new Uint8Array(N * N * N * 2);
  let o = 0;
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let r = 0, g = 0;
    for (let q = 0; q < oct.length; q++) {
      const [P, w] = oct[q], k = P / N;
      r += w * vn(LA[q], P, x * k, y * k, z * k);
      const n = vn(LB[q], P, x * k + 0.37, y * k, z * k);
      g += w * (1 - Math.abs(2 * n - 1));
    }
    // fbm 的分布挤在 0.5 附近：拉开一些
    out[o++] = Math.max(0, Math.min(255, Math.round((0.5 + (r - 0.5) * 1.9) * 255)));
    out[o++] = Math.max(0, Math.min(255, Math.round((0.5 + (g - 0.70) * 2.1) * 255)));
  }
  return out;
}

/* ================================================================
   流体场：屏幕空间的稳定流体（Jos Stam）。各步着色器照搬原站
   （原站这部分源自 Pavel Dobryakov 的 WebGL-Fluid-Simulation，MIT 许可）
   ================================================================ */
const VS_FLUID = `#version 300 es
precision highp float;
in vec2 aPos;
uniform vec2 texelSize;
out vec2 vUv;
out vec2 vL;
out vec2 vR;
out vec2 vT;
out vec2 vB;
void main(){
  vUv = aPos*0.5 + 0.5;
  vL = vUv - vec2(texelSize.x, 0.0);
  vR = vUv + vec2(texelSize.x, 0.0);
  vT = vUv + vec2(0.0, texelSize.y);
  vB = vUv - vec2(0.0, texelSize.y);
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;
const FL_HEAD = FS_HEAD + `
in vec2 vUv;
in vec2 vL;
in vec2 vR;
in vec2 vT;
in vec2 vB;
out vec4 fragColor;
`;
const FS_FL_ADVECT = FL_HEAD + `
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform vec2 texelSize;
uniform float dt;
uniform float dissipation;
void main(){
  vec2 coord = vUv - dt*texture(uVelocity, vUv).xy*texelSize;
  fragColor = mdFin(dissipation*texture(uSource, coord), vec4(0.0));
  fragColor.a = 1.0;
}
`;
const FS_FL_SPLAT = FL_HEAD + `
uniform sampler2D uTarget;
uniform float aspectRatio;
uniform vec3 color;
uniform vec2 point;
uniform vec2 prevPoint;
uniform float radius;
float segmentDistance(vec2 uv, vec2 a, vec2 b){
  vec2 pa = uv - a;
  vec2 ba = b - a;
  pa.x *= aspectRatio;
  ba.x *= aspectRatio;
  float h = clamp(dot(pa, ba)/max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba*h);
}
void main(){
  float d = segmentDistance(vUv, prevPoint, point);
  vec3 splat = exp(-(d*d)/max(radius, 1e-6))*color;
  vec3 base = texture(uTarget, vUv).xyz;
  fragColor = vec4(mdFin(base + splat, vec3(0.0)), 1.0);
}
`;
const FS_FL_CURL = FL_HEAD + `
uniform sampler2D uVelocity;
void main(){
  float L = texture(uVelocity, vL).y;
  float R = texture(uVelocity, vR).y;
  float T = texture(uVelocity, vT).x;
  float B = texture(uVelocity, vB).x;
  float vorticity = R - L - T + B;
  fragColor = vec4(0.5*vorticity, 0.0, 0.0, 1.0);
}
`;
const FS_FL_VORT = FL_HEAD + `
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform float curl;
uniform float dt;
void main(){
  float L = texture(uCurl, vL).x;
  float R = texture(uCurl, vR).x;
  float T = texture(uCurl, vT).x;
  float B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 force = 0.5*vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= curl*C;
  force.y *= -1.0;
  vec2 vel = texture(uVelocity, vUv).xy;
  fragColor = mdFin(vec4(vel + force*dt, 0.0, 1.0), vec4(0.0, 0.0, 0.0, 1.0));
}
`;
const FS_FL_DIV = FL_HEAD + `
uniform sampler2D uVelocity;
void main(){
  float L = texture(uVelocity, vL).x;
  float R = texture(uVelocity, vR).x;
  float T = texture(uVelocity, vT).y;
  float B = texture(uVelocity, vB).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vL.x < 0.0){ L = -C.x; }
  if (vR.x > 1.0){ R = -C.x; }
  if (vT.y > 1.0){ T = -C.y; }
  if (vB.y < 0.0){ B = -C.y; }
  float div = 0.5*(R - L + T - B);
  fragColor = vec4(div, 0.0, 0.0, 1.0);
}
`;
const FS_FL_CLEAR = FL_HEAD + `
uniform sampler2D uTexture;
uniform float value;
void main(){
  fragColor = mdFin(value*texture(uTexture, vUv), vec4(0.0));
}
`;
const FS_FL_PRES = FL_HEAD + `
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
void main(){
  float L = texture(uPressure, vL).x;
  float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x;
  float B = texture(uPressure, vB).x;
  float divergence = texture(uDivergence, vUv).x;
  float pressure = (L + R + B + T - divergence)*0.25;
  fragColor = mdFin(vec4(pressure, 0.0, 0.0, 1.0), vec4(0.0, 0.0, 0.0, 1.0));
}
`;
const FS_FL_GRAD = FL_HEAD + `
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
void main(){
  float L = texture(uPressure, vL).x;
  float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x;
  float B = texture(uPressure, vB).x;
  vec2 velocity = texture(uVelocity, vUv).xy;
  velocity.xy -= vec2(R - L, T - B);
  fragColor = mdFin(vec4(velocity, 0.0, 1.0), vec4(0.0, 0.0, 0.0, 1.0));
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
function hex(h){ const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); }
function perspective(fovY, aspect, n, f){
  const t = 1 / Math.tan(fovY / 2);
  return [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0];
}
function mat4mul(a, b){
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++){
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s;
  }
  return o;
}

/* ================================================================
   时间段调色（昼 → 黄昏 → 蓝调 → 夜），线性空间里插值
   ================================================================ */
const KEYS = [
  { t: 0.00, zen:'#9aacba', mid:'#c4ccd1', hor:'#e4e2dc', glow:'#1c1813', fog:'#dddbd5', water:'#6f7c86', ridge:'#a9b1b8', cl:'#f5f4f0', cs:'#c4cbd0', sun:'#fff4e6', sunI:1.4, stars:0,    fogDen:0.0050, amb:1.00, cloud:0.30, shafts:0.52, caus:0.42, bloom:0.09, vig:0.10, glowAmt:0 },
  { t: 0.28, zen:'#93a2b4', mid:'#c7c7cb', hor:'#e8dbd2', glow:'#4a3226', fog:'#ddd4cd', water:'#5d6872', ridge:'#a19fa6', cl:'#f6e1d5', cs:'#b8b7c0', sun:'#ffe2c6', sunI:1.55, stars:0,    fogDen:0.0056, amb:0.86, cloud:0.42, shafts:0.30, caus:0.30, bloom:0.14, vig:0.12, glowAmt:0 },
  { t: 0.50, zen:'#4b5571', mid:'#8a8399', hor:'#c4a2a5', glow:'#7a4a46', fog:'#8f8392', water:'#2d333f', ridge:'#6b6476', cl:'#deaeab', cs:'#5d5a6e', sun:'#ffbaa0', sunI:0.75, stars:0.04, fogDen:0.0062, amb:0.50, cloud:0.55, shafts:0.22, caus:0.10, bloom:0.26, vig:0.16, glowAmt:0.6 },
  { t: 0.74, zen:'#162036', mid:'#27304a', hor:'#434c67', glow:'#2a2536', fog:'#252b3d', water:'#121722', ridge:'#232839', cl:'#41455d', cs:'#1b2032', sun:'#c89a9c', sunI:0.0,  stars:0.50, fogDen:0.0060, amb:0.30, cloud:0.35, shafts:0.0,  caus:0.0,  bloom:0.46, vig:0.20, glowAmt:0.9 },
  { t: 1.00, zen:'#04060a', mid:'#070a11', hor:'#0e131c', glow:'#0a0c12', fog:'#0b0f16', water:'#05070b', ridge:'#090c12', cl:'#12161f', cs:'#07090e', sun:'#000000', sunI:0.0,  stars:1.00, fogDen:0.0058, amb:0.20, cloud:0.22, shafts:0.0,  caus:0.0,  bloom:0.58, vig:0.24, glowAmt:1.0 },
];
const COLK = ['zen', 'mid', 'hor', 'glow', 'fog', 'water', 'ridge', 'cl', 'cs', 'sun'];
for (const k of KEYS) for (const c of COLK) k[c] = hex(k[c]);
function palette(t){
  let i = 0; while (i < KEYS.length - 2 && t > KEYS[i + 1].t) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const u = sstep(a.t, b.t, t);
  const o = {};
  for (const k in a){ if (k === 't') continue; o[k] = Array.isArray(a[k]) ? [lerp(a[k][0], b[k][0], u), lerp(a[k][1], b[k][1], u), lerp(a[k][2], b[k][2], u)] : lerp(a[k], b[k], u); }
  return o;
}
const SEAM_COL = hex('#f3eee4').map((v) => v * 2.1);

/* ================================================================
   可打断的补间：从当前值、当前速度接着走（三次 Hermite）
   ================================================================ */
class Param {
  constructor(v){ this.v = v; this.vel = 0; this.a = null; }
  set(v){ this.v = v; this.vel = 0; this.a = null; }
  get moving(){ return !!this.a; }
  to(target, dur, delay = 0){
    if (Math.abs(target - this.v) < 1e-4 && !this.a){ this.v = target; return; }
    const moving = Math.abs(this.vel) > 1e-3;
    const span = Math.abs(target - this.v);
    this.a = { from: this.v, v0: this.vel, to: target, dur: Math.max(0.25, dur * Math.max(0.4, span)), delay: moving ? 0 : delay, t: 0 };
  }
  update(dt){
    const a = this.a; if (!a){ this.vel = 0; return; }
    a.t += dt;
    if (a.t < a.delay){ this.vel = 0; return; }
    const u = (a.t - a.delay) / a.dur;
    if (u >= 1){ this.v = a.to; this.vel = 0; this.a = null; return; }
    const u2 = u * u, u3 = u2 * u, m0 = a.v0 * a.dur;
    this.v = (2 * u3 - 3 * u2 + 1) * a.from + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * a.to;
    this.vel = ((6 * u2 - 6 * u) * a.from + (3 * u2 - 4 * u + 1) * m0 + (-6 * u2 + 6 * u) * a.to) / a.dur;
  }
}

/* ================================================================
   引擎
   ================================================================ */
const BUDGET = [2.4e6, 6.6e6, 9.5e6];      // 画布的像素预算（颗粒便宜，尽量按屏幕原生分辨率来，点才清楚）
const NTIER = [65536, 262144, 524288];     // 颗粒数的基数（原站：256² / 512²）；实际数目再按屏幕面积折算
const OS = 1.2;                            // 底片比画面多拍一圈：镜头平移、开机推镜时边上才不露空
// 实时镜头离底片镜头能走多远（按镜头到桥的距离 D 的倍数）：视差满幅时左右 px、上下 py；镜头自己游走时左右 sx、上下 sy、前后 dolly。
// 左右两项还要再乘画面的 lat（竖屏收小）。水面铺多大（waterFor）按这几个数算，改镜头的运动只改这里
const CAMV = { px: 0.045, py: 0.011, sx: 0.02, sy: 0.003, dolly: 0.012 };
const CAM_PX0 = CAMV.px, CAM_PY0 = CAMV.py;   // 景深：现行版的视差幅度（面板里的「镜头横移 / 升降」是它的倍数）
const BEAM_DUST = 0.2;                         // 景深：悬尘这一类另外多放两成，悬在光羽里
const AMP_MAX = 1 / 0.55;                  // 视差幅度的上限：设置里「景深运动幅度」拉满（宿主送 amp / 0.55）
const FAN_AMT = 1.1, FAN_DUST = 0.24, SHAFT_AMT = 5.0;   // 光体积里的缝光、尘上的缝光、太阳光束各放大多少
// 流体场：原站各页共用的那组（128 格、涡度 1.5、速度每帧留 0.965、压力每帧留 0.6、雅可比 10 次、笔刷 0.25×50、力度 0.125）
const FL = { sim: 128, curl: 1.5, velDiss: 0.965, presDiss: 0.6, iters: 10, radius: 0.25, force: 0.125 };
// 几个整体倍率（1 = 定稿的样子）。单独调试时可以用地址参数改：?size= ?density= ?flow= ?stir= ?caus= ?trail= ?light= ?dof=
const K_DEF = { size: 1, density: 1, flow: 1, stir: 1, caus: 1, trail: 0.9, light: 1, dof: 1 };
// 精修的参数（样稿面板里调）。数值是定稿候选；面板「恢复默认」回到这里
const TUNE_DEF = {
  diffSpd: 1, diffLen: 4.2, diffAxial: 0.2, waterFlow: 0.16,             // 颗粒扩散：快慢、一程多远（米）、朝镜头带几成、水面一程荡开几成
  swirl: 0.32, swirlScale: 4.6, swirlSpd: 1.3, dustLit: 1,                  // 旋度流（原站 Sidekick 0.177 / 尺度 3.86 ≈ 这里 5.2）；悬尘受光
  tyn: 0.40, halo: 1, core: 0.3, beam: 1, beamLen: 6.0, beamSpread: 0.22,    // 夜里的光：总量、光环、拱洞里那一团、光束、光束长（米）、变宽
  mistFlow: 0.9, mistContrast: 0.95, mistScale: 3.0,                       // 雾纹：往外流多快（米/秒）、一缕一缕的程度、尺度（米）
  lightChroma: 0.004, nSteps: 40,                                          // 光层色散；夜里步进步数（手机档另减半）
  glitter: 1, sparkle: 1, causMod: 1, glint: 1, dotHalo: 1, wave: 1,      // 查「下半边闪」用的倍率：水面光路闪烁、颗粒闪点、焦散调制、倒影明暗对比、亮颗粒光晕、浪
  calm: 1, filmEma: 0.1, filmLin: 1,                                       // 平静水面判定倒影、底片颜色时域平滑（每帧取新的几成）、颗粒双线性取色
  // —— 景深（12-04，样稿 moondust-parallax-beams-demo）——
  relight: 1.4, mEps: 0.004, mMax: 5,                                      // 颗粒按光层改亮暗：力度、分母加多少、最多几倍
  corK: 11, corMax: 0.6, corSide: 1, corDust: 1,                            // 光羽外沿每往外 1 米往镜头挪几米、最多挪镜头距离的几成、指针这一侧压暗、光羽里的尘
  glowDepth: 1, flatNear: 1, inLife: 0.02, inTravel: 0.3,                 // 辉光颗粒放回光环那一层；光环一带的颗粒收到拱正面；拱洞内沿的尘多快显出来、漂多远
  camX: 1.6, camY: 1.5,                                                    // 视差：镜头左右、上下各比现行版多挪几倍
};

function create(canvas, opt = {}) {
  const fail = (m) => { if (opt.onError) opt.onError(m); else console.error(m); };
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  if (!gl) { fail('这个浏览器不支持 WebGL2，看不到壁纸。'); return null; }
  const HDR = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  const PAR = gl.getExtension('KHR_parallel_shader_compile');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = matchMedia('(pointer: coarse)').matches;
  // 开机入场（web/src/lib/boot）：父页的共享对象。挂上时它在演，这一页就不做自己的「颗粒分批显出来」
  const intro = (() => { try { return parent !== window && parent.__bootIntro ? parent.__bootIntro : null; } catch { return null; } })();
  const bootShow = !!(intro && intro.active);
  const K = Object.assign({}, K_DEF, opt.k || {});

  /* ---------- 着色器：先全部发起编译，等驱动在后台编完再用（不卡住页面） ---------- */
  function begin(vsSrc, fsSrc, label) {
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = mk(gl.VERTEX_SHADER, vsSrc), fs = mk(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, 'aPos'); gl.bindAttribLocation(p, 0, 'aSeed'); gl.bindAttribLocation(p, 1, 'aRnd'); gl.bindAttribLocation(p, 2, 'aKind');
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
        case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break;
        case gl.INT: case gl.SAMPLER_2D: case gl.SAMPLER_3D: case gl.BOOL: gl.uniform1i(u.loc, v); break;
      }
    }
  }
  const P = {
    main: begin(VS_QUAD, FS_MAIN, 'main'), vol: begin(VS_QUAD, FS_VOL, 'vol'), blur: begin(VS_QUAD, FS_BLUR, 'blur'), pre: begin(VS_QUAD, FS_PRE, 'pre'),
    down: begin(VS_QUAD, FS_DOWN, 'down'), up: begin(VS_QUAD, FS_UP, 'up'), final: begin(VS_QUAD, FS_FINAL, 'final'), dot: begin(VS_DOT, FS_DOT, 'dots'),
    medblur: begin(VS_QUAD, FS_MEDBLUR, 'medblur'), trail: begin(VS_QUAD, FS_TRAIL, 'trail'), light: begin(VS_QUAD, FS_LIGHT, 'light'),
    acc: begin(VS_QUAD, FS_ACC, 'acc'), refs: begin(VS_QUAD, FS_REFS, 'refs'), carry: begin(VS_QUAD, FS_CARRY, 'carry'),
  };
  const TUNE = Object.assign({}, TUNE_DEF);
  // 只收认识的键、有限的数（宿主存的、地址栏里的都可能是坏值）；步数另外钳住，它决定每帧的开销
  function applyTune(o) {
    if (!o || typeof o !== 'object') return;
    for (const k in TUNE_DEF) if (k in o && o[k] !== null && o[k] !== '' && isFinite(+o[k])) TUNE[k] = k === 'nSteps' ? clamp(Math.round(+o[k]), 4, 64) : +o[k];
  }
  // 景深：视差幅度的倍数落到 CAMV 上；返回变没变（变了的话水面铺多大要跟着重算）
  function camSync() {
    const px = CAM_PX0 * clamp(TUNE.camX, 0, 3), py = CAM_PY0 * clamp(TUNE.camY, 0, 3);
    if (px === CAMV.px && py === CAMV.py) return false;
    CAMV.px = px; CAMV.py = py;
    return true;
  }
  applyTune(opt.tune);
  camSync();
  // 3D 噪声固定挂在第 15 号纹理单元（2D 纹理从 0 号往上排，碰不到）
  const NOISE_UNIT = 15;
  {
    const N = 64, tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + NOISE_UNIT);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RG8, N, N, N, 0, gl.RG, gl.UNSIGNED_BYTE, noiseVolume(N));
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
    gl.activeTexture(gl.TEXTURE0);
  }
  let frameNo = 0;
  // 流体场要存带正负号的速度，只有支持浮点渲染目标时才有（没有就不能搅动，别的照常）
  const FLP = HDR ? {
    advect: begin(VS_FLUID, FS_FL_ADVECT, 'fluid.advect'), splat: begin(VS_FLUID, FS_FL_SPLAT, 'fluid.splat'), curl: begin(VS_FLUID, FS_FL_CURL, 'fluid.curl'),
    vort: begin(VS_FLUID, FS_FL_VORT, 'fluid.vorticity'), div: begin(VS_FLUID, FS_FL_DIV, 'fluid.divergence'), clear: begin(VS_FLUID, FS_FL_CLEAR, 'fluid.clear'),
    pres: begin(VS_FLUID, FS_FL_PRES, 'fluid.pressure'), grad: begin(VS_FLUID, FS_FL_GRAD, 'fluid.gradient'),
  } : null;

  /* ---------- 渲染目标 ---------- */
  function makeTex(w, h, filter, ldr) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (HDR && !ldr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }
  // o.aux：再挂一张 8 位的「底片信息」（虚像深度 + 类别）；o.depth：带深度缓冲（颗粒互相遮挡用）
  function makeRT(w, h, o) {
    o = o || {};
    const rt = { w, h, tex: makeTex(w, h, o.filter || gl.LINEAR, false), fb: gl.createFramebuffer() };
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt.tex, 0);
    if (o.aux) {
      rt.aux = makeTex(w, h, gl.NEAREST, true);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, rt.aux, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    }
    if (o.depth) {
      rt.rb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rt.rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rt.rb);
    }
    return rt;
  }
  function freeRT(rt) {
    if (!rt) return;
    gl.deleteTexture(rt.tex);
    if (rt.aux) gl.deleteTexture(rt.aux);
    if (rt.rb) gl.deleteRenderbuffer(rt.rb);
    gl.deleteFramebuffer(rt.fb);
  }
  function pair(w, h, o) {
    const d = { read: makeRT(w, h, o), write: makeRT(w, h, o), swap() { const t = d.read; d.read = d.write; d.write = t; } };
    return d;
  }

  // 全屏三角形
  const quadVAO = gl.createVertexArray();
  gl.bindVertexArray(quadVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  // 颗粒：只存随机种子，三遍都用同一份（介质、颗粒、光晕）。每颗 8 个数 aSeed ×4、aRnd ×4 放一份缓冲，类别 aKind 另放一份。
  // 分开放是为了尺寸变化时不重新生成：种子只跟序号有关（第 i 颗永远是随机序列里的第 i 组），颗粒变多只在末尾接着生成；
  // 各类的分界跟着颗粒数和水面份额走，尺寸一变就挪，但那一份每颗只有一个数，按段填一遍就行。
  // 两样揉在一份缓冲里的话，拖窗口时每一帧都要把几十万颗的种子重新生成、重新上传（十几毫秒），帧率直接减半
  const PT = { vao: gl.createVertexArray(), buf: null, kbuf: gl.createBuffer(), n: 0, n0: 0, made: 0, rs: 0x9e3779b9, kinds: null };
  gl.bindVertexArray(PT.vao);
  gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1); gl.enableVertexAttribArray(2);
  gl.bindBuffer(gl.ARRAY_BUFFER, PT.kbuf);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 4, 0);
  gl.bindVertexArray(null);
  // 种子缓冲至少要有 total 颗：不够就开一份大的，旧的在显卡上原样拷过去，只生成多出来的那一截
  function growSeeds(total) {
    if (total <= PT.made) return;
    // 头一回要多少建多少（手机上尺寸基本不变，不白占）；往后每次多留两成，窗口一路拖大也只接几回
    const cap = PT.made ? Math.max(total, Math.ceil(PT.made * 1.2)) : total;
    const tail = new Float32Array((cap - PT.made) * 8);
    let s = PT.rs;
    for (let i = 0; i < tail.length; i++) {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      tail[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    PT.rs = s;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, cap * 32, gl.STATIC_DRAW);
    if (PT.made) {
      gl.bindBuffer(gl.COPY_READ_BUFFER, PT.buf);
      gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.ARRAY_BUFFER, 0, 0, PT.made * 32);
      gl.bindBuffer(gl.COPY_READ_BUFFER, null);
      gl.deleteBuffer(PT.buf);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, PT.made * 32, tail);
    PT.buf = buf; PT.made = cap;
    gl.bindVertexArray(PT.vao);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.bindVertexArray(null);
  }
  // 颗粒按类别连着放：三成多从画面均匀取样，一成半填拱身，一成填拱身的倒影，两成半是悬在液体里的尘，一成半铺在水面。
  // 介质那一遍只用得着第一类，按段画就不用让其余六成多的颗粒白跑一遍顶点着色器。
  // 水面那一成半按 waterFor 的份额拆成两块、各自加颗粒：远处一块（原来那片，横向铺宽了一点），镜头脚下一块（排在最后，连成一段）。
  // 铺得比画面大（视差把镜头带到哪儿都是满的），多出来的地方另用颗粒去填，画面里的疏密才不变
  const KIND_SHARE = [0.34, 0.16, 0.10, 0.25, 0.15];
  function ensureParticles(n, wat) {
    const ends = [];
    let end = 0;
    let extra = 0;
    for (let k = 0; k < 4; k++) {
      end += Math.round(n * KIND_SHARE[k]);
      if (k === 3) { extra = Math.round(n * KIND_SHARE[3] * BEAM_DUST); end += extra; }   // 景深：光束里的尘，另外多放，不占原来各类的份额
      ends.push(end);
    }
    const nw = n - (end - extra);
    ends.push(end + Math.round(nw * wat.kFar));
    ends.push(ends[4] + Math.round(nw * wat.kFoot));
    const total = ends[5], key = n + ':' + ends[4] + ':' + total;
    if (key === PT.key) return;
    growSeeds(total);
    if (!PT.kinds || PT.kinds.length < total) PT.kinds = new Float32Array(Math.max(total, PT.made));
    for (let k = 0, from = 0; k < 6; k++) { PT.kinds.fill(k, from, ends[k]); from = ends[k]; }
    gl.bindBuffer(gl.ARRAY_BUFFER, PT.kbuf);
    gl.bufferData(gl.ARRAY_BUFFER, PT.kinds.subarray(0, total), gl.DYNAMIC_DRAW);
    PT.n = total; PT.n0 = ends[0]; PT.nFar = ends[4]; PT.key = key;
  }

  function bindTextures(prog, textures) {
    let unit = 0; const tv = {};
    if (textures) for (const k in textures) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, textures[k]); tv[k] = unit++; }
    setU(prog, tv);
  }
  function pass(prog, rt, uniforms, textures) {
    gl.useProgram(prog.p);
    if (rt) { gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fb); gl.viewport(0, 0, rt.w, rt.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); }
    bindTextures(prog, textures);
    setU(prog, uniforms);
    gl.bindVertexArray(quadVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  // 画颗粒：先 dotsBegin 设好全部参数，再对每个目标 dotsDraw 一遍（0 颗粒　1 光晕　2 介质）
  function dotsBegin(uniforms, textures) {
    gl.useProgram(P.dot.p);
    bindTextures(P.dot, textures);
    setU(P.dot, uniforms);
    gl.bindVertexArray(PT.vao);
  }
  function dotsDraw(rt, passId, count = PT.n) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fb); gl.viewport(0, 0, rt.w, rt.h);
    gl.uniform1f(P.dot.U.uPass.loc, passId);
    gl.drawArrays(gl.POINTS, 0, count);
  }

  /* ---------- 逐阶段 GPU 计时（调试：?prof=1，结果在 dualWallpaper.prof()）---------- */
  const TQ = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const PF = { on: false, cur: null, q: [], sum: {}, n: {}, frames: 0, ft: {}, done: -1 };   // ft：每帧各阶段加起来的 GPU 毫秒（按帧号）
  function mark(name) {   // 结束上一段、开始名叫 name 的下一段（不传 = 只结束）
    if (!PF.on || !TQ) return;
    if (PF.cur) { gl.endQuery(TQ.TIME_ELAPSED_EXT); PF.q.push(PF.cur); PF.cur = null; }
    if (name) { const q = gl.createQuery(); gl.beginQuery(TQ.TIME_ELAPSED_EXT, q); PF.cur = { q, name, fr: PF.frames }; }
  }
  function profPoll() {
    while (PF.q.length && gl.getQueryParameter(PF.q[0].q, gl.QUERY_RESULT_AVAILABLE)) {
      const o = PF.q.shift();
      if (!gl.getParameter(TQ.GPU_DISJOINT_EXT)) {
        const ms = gl.getQueryParameter(o.q, gl.QUERY_RESULT) / 1e6;
        PF.sum[o.name] = (PF.sum[o.name] || 0) + ms; PF.n[o.name] = (PF.n[o.name] || 0) + 1;
        PF.ft[o.fr] = (PF.ft[o.fr] || 0) + ms; PF.done = Math.max(PF.done, o.fr - 1);
      }
      gl.deleteQuery(o.q);
    }
  }

  /* ---------- 状态 ---------- */
  const S = {
    mode: 'light',            // light | dark | scrub
    tSun: new Param(0),       // 昼夜进度 0 昼 → 1 夜
    L: new Param(0),          // 缝光进度
    dirUp: true,              // 缝光是在亮起来（左→右、先闪一下）还是在熄
    slow: false, parallax: false, amp: 1, eco: true, still: false, raw: false,
    // lite：触屏设备（手机）这一档。颗粒数不减（疏密是这张壁纸的样子），省的是别处：
    //   帧率（动的时候 60、平时 30，不跟高刷屏跑 120）、光晕并进颗粒那一遍、底片 / 光体积 / 介质隔帧才重算、不做色差
    quality: 1, lite: coarse,
    ptr: { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, last: -1e9 },   // 视差
    stir: { last: -1e9, pts: new Map() },     // 指针在画面上的位置（搅动用）：鼠标一个、触屏每根手指各一个，各搅各的
    nightClock: 0, pulse: { theta: 10, amp: 0 },
    flash: 1,                                 // 缝光点着那一瞬的过亮还算不算（天色停在半路时不算，否则有一道缝一直过亮着）
    intro: bootShow || reduced ? 1 : 0,       // 颗粒分批显出来
    simTime: 20 + Math.random() * 300,        // 每次进来是另一片水
  };
  let wasDark = false, hostFps = Infinity, hostPaused = false;

  function setTheme(m, o = {}) {
    S.mode = m === 'dark' ? 'dark' : 'light';
    const toDark = S.mode === 'dark';
    S.dirUp = toDark;
    if (o.instant) { S.tSun.set(toDark ? 1 : 0); S.L.set(toDark ? 1 : 0); wasDark = toDark; need = true; return; }
    const D = 0.45;
    if (toDark) {
      // 入夜约 3 秒：太阳沉下去（一路拖着周围的悬浊液往下带）→ 沉到一半时第一道缝点亮，缝光左→右依次点着
      S.tSun.to(1, reduced ? D : 2.9);
      S.L.to(1, reduced ? D : 1.7, reduced ? 0 : 1.05);
    } else {
      // 天亮约 2.7 秒：天先亮，缝光由右向左熄，太阳最后升起来
      S.tSun.to(0, reduced ? D : 2.7);
      S.L.to(0, reduced ? D : 1.0, reduced ? 0 : 0.5);
    }
  }
  function scrub(t) { S.mode = 'scrub'; t = clamp(t, 0, 1); S.tSun.set(t); S.L.set(sstep(0.38, 0.92, t)); S.dirUp = true; wasDark = t > 0.5; need = true; }
  // 天色停在昼夜之间的某一处。宿主开着「跟着时间变化」时每隔一会儿送一次：t 0 昼 … 1 夜；up = 这会儿是在入夜（缝光一道道亮起来）还是天在亮。
  // 离眼下的画面近就直接落过去——两个多小时走完一程，每次只挪一点点，看不出跳；
  // 离得远（刚打开开关、隔了很久才回到主页）就像换主题那样演过去，路程多长演多久。
  function setSky(t, o = {}) {
    t = clamp(+t || 0, 0, 1);
    const up = o.up !== false, L = up ? sstep(0.38, 0.92, t) : sstep(0.5, 0.8, t);
    S.mode = 'sky'; S.dirUp = up;
    const far = Math.abs(t - S.tSun.v) > 0.03 || Math.abs(L - S.L.v) > 0.06;
    if (o.instant || !far) { S.tSun.set(t); S.L.set(L); if (o.instant) wasDark = t > 0.5; need = true; return; }
    S.tSun.to(t, reduced ? 0.45 : 2.9);
    S.L.to(L, reduced ? 0.45 : 1.7);
  }

  /* ---------- 尺寸与取景 ---------- */
  let W = 0, H = 0, RT = null, cssW = 1, cssH = 1, renderScale = 1, sizeCss = 1, dynK = 1, CAM = null, WAT = null, FLD = null;
  let filmAge = 1e9, lightAge = 1e9, medAge = 1e9;   // 底片、光体积、介质上次重算之后又画了几帧（手机档隔帧才重算；换了渲染目标就清零重来）
  // 光体积的分辨率（原站各页是 0.25～0.5）。手机档 0.22：它是一层很柔的光，还要糊两遍；12-05 量过它是手机档最贵的一遍（核显上平摊每帧 6～13 毫秒）
  const lightRes = () => (S.lite ? 0.22 : S.quality === 2 ? 0.5 : 0.42);
  const VPT = { sun: null, pulse: null, pulse2: null };        // 往流场里「拖一笔」的几样东西上一帧在画面上的位置
  // live：窗口尺寸正连着变（ResizeObserver 送来的）。触屏设备不拖窗口，照旧每次收成正好
  function resize(live) {
    const loose = !!live && !S.lite && !!RT;
    // 量视口、不量画布：尺寸连着变时画布元素比视口大一圈（见 fitCanvas）
    const r = document.documentElement.getBoundingClientRect();
    cssW = Math.max(1, r.width); cssH = Math.max(1, r.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = cssW * dpr, h = cssH * dpr;
    const k = Math.min(1, Math.sqrt(BUDGET[S.lite ? 0 : S.quality] / (w * h))) * dynK;
    renderScale = k * dpr;
    w = Math.max(2, Math.round(w * k)); h = Math.max(2, Math.round(h * k));
    // 点径随画面短边的平方根放大（竖屏窄，按宽度算），颗粒数按面积补上：换一块屏幕，疏密看起来差不多（以 1440×900 为准）
    sizeCss = Math.sqrt(clamp(Math.min(cssW * 1.6, cssH) / 900, 0.35, 4));
    const n = Math.round(NTIER[S.quality] * K.density * clamp(cssW * cssH / (1440 * 900) / (sizeCss * sizeCss), 0.2, 2.2));
    ensureParticles(n, waterFor(camFor(w / h)));
    // 底片的格数跟着颗粒数走：差不多一颗颗粒一格
    const aspect = w / h, refPx = clamp(n * 1.25, 120e3, 620e3);
    const rw = Math.max(16, Math.round(Math.sqrt(refPx * aspect) / 16) * 16), rh = Math.max(16, Math.round(rw / aspect));
    const hw = Math.max(1, rw >> 1), hh = Math.max(1, rh >> 1);
    const lw = Math.max(8, Math.round(w * lightRes())), lh = Math.max(8, Math.round(h * lightRes()));
    if (RT && w === W && h === H) {
      // 画布没变（只是颗粒数、画质档变了）：只换用得着换的那几张
      if (RT.lightA.w !== lw || RT.lightA.h !== lh) {
        [RT.lightA, RT.lightB, RT.lightR, RT.lightH.read, RT.lightH.write, RT.homeA, RT.homeB, RT.homeR, RT.homeH.read, RT.homeH.write].forEach(freeRT);
        RT.lightA = makeRT(lw, lh); RT.lightB = makeRT(lw, lh); RT.lightR = makeRT(lw, lh); RT.lightH = pair(lw, lh); RT.lightFresh = true;
        RT.homeA = makeRT(lw, lh); RT.homeB = makeRT(lw, lh); RT.homeR = makeRT(lw, lh); RT.homeH = pair(lw, lh); RT.homeFresh = true;
        lightAge = 1e9; need = true;
      }
      if (RT.ref.w !== rw || RT.ref.h !== rh) {
        [RT.ref, RT.volA, RT.volB].forEach(freeRT);
        [RT.refS.read, RT.refS.write].forEach(freeRT); RT.refS = pair(rw, rh); RT.refFresh = true;
        RT.ref = makeRT(rw, rh, { aux: true }); RT.volA = makeRT(hw, hh); RT.volB = makeRT(hw, hh); filmAge = 1e9; need = true;
      }
      return;
    }
    // 画布尺寸变了：整套渲染目标按新尺寸另建。拖窗口时每一帧都走到这里，逐帧累积的几张（底片和两层光的时域平滑、流体场）
    // 要是每次从头来，夜里的光层一直是没抹平的噪点、水面倒影一直在跳，一路拖一路闪——所以拖着的时候把它们铺到新的上面接着用（keep）。
    // 只在拖着的时候带：一次性的变化（最大化、转屏、换画质）前后取景差得远，旧画面拉过去是糊的，照旧从头来；
    // 手机档也因此不带——它靠 refFresh 认「刚换了渲染目标」，好让底片和体积光在同一帧都算。
    // 拖影不带：它是给颗粒自己的游走留的，取景在变的时候整幅画面都在挪，带过去就是一排重影；新的那张建好就是空的，停下来几帧自己长回来
    // 上一套不是正经尺寸（主页藏着的时候量出来是 0，建的是 2×2）就没什么可带的
    const old = RT, cam0 = CAM, keep = [], carrying = loose && W >= 64 && H >= 64;
    if (old) {
      if (carrying) {
        if (!old.refFresh) keep.push(old.refS.read);        // 还没画过第一帧的（Fresh 还立着）里面是空的，不带
        if (!old.lightFresh) keep.push(old.lightH.read);
        if (!old.homeFresh) keep.push(old.homeH.read);
      }
      // 不带的先放掉再建新的，新旧两整套不同时占着显存
      [old.ref, old.volA, old.volB, old.med.read, old.med.write, old.dots, old.trail.read, old.trail.write, old.lightA, old.lightB, old.lightR, old.lightH.read, old.lightH.write, old.refS.read, old.refS.write, old.homeA, old.homeB, old.homeR, old.homeH.read, old.homeH.write]
        .concat(old.bloom).forEach((rt) => { if (!keep.includes(rt)) freeRT(rt); });
    }
    W = w; H = h;
    fitCanvas(loose);
    // 介质那层很糊，用很小的一张就够：短边 96～300 格
    const ms = clamp(Math.round(Math.min(W, H) / 5), 96, 300) / Math.min(W, H);
    RT = {
      ref: makeRT(rw, rh, { aux: true }), refS: pair(rw, rh), refFresh: true, volA: makeRT(hw, hh), volB: makeRT(hw, hh),
      med: pair(Math.max(8, Math.round(W * ms)), Math.max(8, Math.round(H * ms))), dots: makeRT(W, H, { depth: true }), trail: pair(W, H),
      lightA: makeRT(lw, lh), lightB: makeRT(lw, lh), lightR: makeRT(lw, lh), lightH: pair(lw, lh), lightFresh: true, bloom: [],
      homeA: makeRT(lw, lh), homeB: makeRT(lw, lh), homeR: makeRT(lw, lh), homeH: pair(lw, lh), homeFresh: true,   // 第三版：原位镜头看到的光层
    };
    let bw = Math.max(1, W >> 1), bh = Math.max(1, H >> 1);
    for (let i = 0; i < 6; i++) { RT.bloom.push(makeRT(bw, bh)); bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1); }
    filmAge = lightAge = medAge = 1e9;
    frameCamera();
    // 新画面里的一点落在旧画面的哪里：两台镜头都对着桥，差的只是视野多宽、离多远。比例离 1 太远（一下子拖出去一大截）也不带
    let sc = carrying ? [CAM.tanX * CAM.D / (cam0.tanX * cam0.D), CAM.tanY * CAM.D / (cam0.tanY * cam0.D)] : null;
    if (sc && !sc.every((v) => v > 0.67 && v < 1.5)) sc = null;
    makeFluid(sc);
    if (sc) {
      if (keep.includes(old.refS.read)) { carry(old.refS.read, RT.refS.read, sc); RT.refFresh = false; }
      if (keep.includes(old.lightH.read)) { carry(old.lightH.read, RT.lightH.read, sc); RT.lightFresh = false; }
      if (keep.includes(old.homeH.read)) { carry(old.homeH.read, RT.homeH.read, sc); RT.homeFresh = false; }
    }
    keep.forEach(freeRT);
    VPT.sun = VPT.pulse = VPT.pulse2 = null; for (const q of S.stir.pts.values()) q.prev = null;
    need = true; skipPerf = 30;
  }
  // 画布自己的缓冲。改 canvas.width / height 是同步的，宽、高各换一次缓冲，窗口越大越慢（量过：两百万像素 7 毫秒、六百多万像素 30 毫秒），
  // 拖窗口边框时每一帧都付这一笔，帧率掉一半。所以尺寸连着变的时候缓冲只增不减，不够了一次放大一半：画面画在缓冲左下角的 W×H 里，
  // 画布元素按比例放大、左下角对齐视口，多出来的伸在视口外面看不见；尺寸停下来再收成正好（settleSize）。
  // 放大以屏幕为限（窗口拖不出屏幕，到了屏幕那么大就不会再换；一次拖动里宽、高各换一两回）；跨屏的窗口比屏幕还大，那就只多留两成。
  // 别的渲染目标照旧每次按精确尺寸重建（那个便宜），所以拖的时候每一帧仍然逐像素对齐、不是拉伸出来的。
  // 最后一遍合成照旧铺满整张缓冲，多出来的部分取到的是画面边沿的延伸：宿主的玻璃要从画布边上往外取一圈
  let settleTimer = 0;
  function fitCanvas(loose) {
    let cw = W, ch = H;
    if (loose) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const room = (px, scr) => { const cap = Math.ceil((scr || 0) * dpr); return px <= cap ? Math.min(cap, Math.ceil(px * 1.5 / 64) * 64) : Math.ceil(px * 1.2 / 64) * 64; };
      if (canvas.width >= W) cw = canvas.width; else cw = room(W, screen.width);
      if (canvas.height >= H) ch = canvas.height; else ch = room(H, screen.height);
    }
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const fit = cw === W && ch === H, st = canvas.style;
    st.top = fit ? '' : 'auto'; st.width = fit ? '' : cssW * cw / W + 'px'; st.height = fit ? '' : cssH * ch / H + 'px';
    clearTimeout(settleTimer);
    settleTimer = fit ? 0 : setTimeout(settleSize, 200);
  }
  // 当场画一帧（不等下一个 RAF）：换了缓冲的画布是空的，等到下一帧就会闪一下底色
  function paintNow() {
    need = false; lastRender = performance.now();
    draw(S.simTime, 1 / 60, lastRender);
    try { if (window.__fluxFrame) window.__fluxFrame(); } catch {}
  }
  // 把 src 铺到 dst 上（见 FS_CARRY）
  function carry(src, dst, sc) {
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    pass(P.carry, dst, { uOutRes: [dst.w, dst.h], uScale: sc }, { uTex: src.tex });
  }
  function frameCamera() { CAM = camFor(W / H); WAT = waterFor(CAM); }
  // 实时镜头：从底片镜头沿它的右、上、前挪 ox / oy / oz（按 D 的倍数），始终对准 C.aim
  function liveCam(C, ox, oy, oz) {
    const f0 = norm(sub(C.aim, C.pos)), r0 = norm(cross(f0, [0, 1, 0])), u0 = cross(r0, f0);
    let pos = add(C.pos, mul(r0, ox * C.D));
    pos = add(pos, mul(u0, oy * C.D));
    pos = add(pos, mul(f0, oz * C.D));
    pos[1] = Math.max(pos[1], 0.25);
    const f = norm(sub(C.aim, pos)), r = norm(cross(f, [0, 1, 0])), u = cross(r, f);
    return { pos, f, r, u };
  }
  // 水面颗粒铺多远、横向周期多宽：按这块屏幕上实时镜头能走到的最远处算（视差满幅、游走和推拉都到头）。
  // 只跟画面宽高比有关、不跟视差幅度走——跟着幅度变的话，拖一下设置里的滑块水面颗粒就整片挪位。
  // 默认幅度下镜头脚下看得到的水面全是满密度；幅度拉到上限，最近那一段渐渐变稀，不留齐边。
  // k：水面颗粒要比原来（只铺在底片视锥里）多放几倍，画面里的疏密才和原来一样
  function waterFor(C) {
    const f0 = norm(sub(C.aim, C.pos)), fh = norm([f0[0], 0, f0[2]]);
    // 画面下沿看到的水面离底片镜头最近多远（水平）：amp = 视差幅度，镜头压到最低、退到最后、左右到头
    const nearest = (amp) => {
      let m = Infinity;
      for (const px of [-amp, 0, amp]) for (const sx of [-1, 1]) {
        const L = liveCam(C, (px * CAMV.px + sx * CAMV.sx) * C.lat, -amp * CAMV.py - CAMV.sy, -CAMV.dolly);
        m = Math.min(m, bottomReach(L, C, fh, -1, 1));
      }
      return m;
    };
    const far = 900, old = C.pos[1] / (C.tanY * OS * 1.05);   // 原来只铺到底片下沿
    // 两块的分界：视差没动（镜头只在自己游走）时画面下沿看到的水面再往里一成半，脚下那块平时整块在画面外、可以不画。
    // 开机推镜拉远的那零点几秒不算在里面：那时逐帧检查（draw 里的 footOn）自己会把脚下那块带上
    const split = Math.min(old, nearest(0) * 0.85);
    // 视差拉满时镜头压到最低、又退到最后，画面下沿能看到底片镜头身后的水面（距离成负数），夹到一个正数
    const hi = Math.min(split, nearest(1) * 0.9), lo = clamp(nearest(AMP_MAX) * 0.9, 0.1, hi * 0.75);
    const pad = C.tanX * 0.02 * C.D, a = C.tanX * OS;          // 横向余量：镜头往后退时，近处同一深度看得更宽
    // 份额按「原来每单位对数距离放多少颗」折算：远处一块 = 对数均匀 + 补余量；脚下一块 = 渐稀的一段 + 对数均匀 + 补余量
    const L0 = Math.log(far / old), mA = Math.log(hi / lo) / 2, mBfar = pad / a * (1 / split - 1 / far), mBfoot = pad / a * (1 / hi - 1 / split);
    return { lo, hi, split, far, pad, mA, mBfar, mBfoot, fh, kFar: (Math.log(far / split) + mBfar) / L0, kFoot: (mA + Math.log(split / hi) + mBfoot) / L0 };
  }
  // 镜头 L 的画面下沿（视口坐标 y = ny，左右到 ±nx）看到的水面，离底片镜头最近多远（沿 fh 量）
  function bottomReach(L, C, fh, ny, nx) {
    let m = Infinity;
    for (const e of [-1, 1]) {
      const ray = add(add(L.f, mul(L.u, ny * C.tanY)), mul(L.r, e * nx * C.tanX));
      if (ray[1] < -1e-6) m = Math.min(m, dot(sub(add(L.pos, mul(ray, -L.pos[1] / ray[1])), C.pos), fh));
    }
    return m;
  }
  function camFor(aspect) {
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
    const lat = clamp(tanX / 0.43, 0.45, 1);        // 竖屏视野窄，镜头横移按比例收小
    return { fovY, tanX, tanY, D, pos, aim, lat, elDay: Math.asin(Ld[1]), az: Math.atan2(Ld[0], -Ld[2]) };
  }

  /* ---------- 流体场 ---------- */
  // sc：尺寸变了重建时，新旧画面的比例（见 FS_CARRY）。液体正被搅着就把流速带过去，搅到一半拖窗口不会一下子静掉
  function makeFluid(sc) {
    if (!FLP) return;
    const old = FLD;
    const a = cssW / cssH;
    let w, h;
    // 原站长边 128 格；这里另外保证短边不少于 64 格，超宽屏上笔刷才不至于只有一两格
    if (a >= 1) { h = clamp(Math.round(FL.sim / a), 64, FL.sim); w = Math.round(h * a); }
    else { w = clamp(Math.round(FL.sim * a), 64, FL.sim); h = Math.round(w / a); }
    const near = { filter: gl.NEAREST };
    FLD = { w, h, vel: pair(w, h), pres: pair(w, h, near), div: makeRT(w, h, near), curl: makeRT(w, h, near), until: 0 };
    if (!old) return;
    if (sc && performance.now() < old.until) { carry(old.vel.read, FLD.vel.read, sc); FLD.until = old.until; }
    [old.vel.read, old.vel.write, old.pres.read, old.pres.write, old.div, old.curl].forEach(freeRT);
  }
  const dissip = (v, e) => Math.pow(clamp(v, 0, 1), Math.max(0, e) * 60);
  // 沿「上一个位置 → 现在位置」这一段往流场里注入速度。坐标是画面里的 CSS 像素，y 向下
  function fluidSplat(x, y, dx, dy, radius, px, py) {
    if (!FLD) return;
    if (![x, y, dx, dy, radius, px, py].every(Number.isFinite)) return;   // 坏数注进流场会随压力求解铺满整张
    const r = radius / 200;
    gl.disable(gl.BLEND);
    pass(FLP.splat, FLD.vel.write, {
      aspectRatio: cssW / cssH, point: [x / cssW, 1 - y / cssH], prevPoint: [px / cssW, 1 - py / cssH], color: [dx, -dy, 0], radius: r * r,
    }, { uTarget: FLD.vel.read.tex });
    FLD.vel.swap();
    FLD.until = performance.now() + 5000;
  }
  const fluidLive = () => !!FLD && performance.now() < FLD.until;
  function stepFluid(dt) {
    if (!fluidLive()) return;
    const e = Math.min(dt, 1 / 30);
    const tx = { texelSize: [1 / FLD.w, 1 / FLD.h] };
    const V = FLD.vel, Pr = FLD.pres;
    gl.disable(gl.BLEND);
    pass(FLP.curl, FLD.curl, tx, { uVelocity: V.read.tex });
    pass(FLP.vort, V.write, Object.assign({ curl: FL.curl, dt: e }, tx), { uVelocity: V.read.tex, uCurl: FLD.curl.tex }); V.swap();
    pass(FLP.div, FLD.div, tx, { uVelocity: V.read.tex });
    pass(FLP.clear, Pr.write, Object.assign({ value: dissip(FL.presDiss, e) }, tx), { uTexture: Pr.read.tex }); Pr.swap();
    for (let i = 0; i < FL.iters; i++) { pass(FLP.pres, Pr.write, tx, { uPressure: Pr.read.tex, uDivergence: FLD.div.tex }); Pr.swap(); }
    pass(FLP.grad, V.write, tx, { uPressure: Pr.read.tex, uVelocity: V.read.tex }); V.swap();
    pass(FLP.advect, V.write, Object.assign({ dt: e, dissipation: dissip(FL.velDiss, e) }, tx), { uVelocity: V.read.tex, uSource: V.read.tex }); V.swap();
  }
  function project(vp, p, k) {
    const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
    const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
    const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
    if (w <= 1e-4) return null;
    return [(x / w * k * 0.5 + 0.5) * cssW, (0.5 - y / w * k * 0.5) * cssH];
  }
  function dragFluid(key, p, strength, radius) {
    const prev = VPT[key];
    VPT[key] = p;
    if (!p || !prev) return;
    const dx = p[0] - prev[0], dy = p[1] - prev[1], d = Math.hypot(dx, dy);
    if (d < 0.02 || d > cssH * 0.25) return;
    fluidSplat(p[0], p[1], dx * FL.force * strength, dy * FL.force * strength, FL.radius * radius, prev[0], prev[1]);
  }

  /* ---------- 帧 ---------- */
  let need = true, lastNow = performance.now(), lastRender = 0, frames = 0, fpsT = 0, fps = 0, first = true, running = false, raf = 0, footOn = false;
  let bootT = 0, slowN = 0, perfN = 0, skipPerf = 60;
  // —— 不出帧的 vsync 不进来 ——
  // 帧率上限低于屏幕刷新率时（手机档空闲 30、桌面失焦 20），原来每个 vsync 都挂一次 RAF、进来积分一步再按上限 return：
  // 120Hz 屏上每秒 90 次空转，而这页是同源 iframe，每次空转都拖着宿主整页走一遍主帧生命周期。
  // 现在先往后推算：接下来几个 vsync 既不到出帧时刻、帧率上限也不会变（视差弹簧、过桥光照样逐 vsync 推一遍），
  // 就用计时器睡到那一刻前 1.5 个 vsync 再挂 RAF——计时器晚一点也赶得上同一个 vsync；醒来把睡掉的 vsync 按间隔分成同样多的子步补积分，
  // 出帧的时刻和出帧时的状态都和逐 vsync 跑一样。外面的入口（视差、换主题、搅动、调参……）进来先把已经过去的 vsync 补积分（settle），
  // 改完再重新推算一次（kick）：该提帧的当场挂 RAF，不会晚一拍。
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
  // vsync 间隔从相邻两次 RAF 的时间戳量（屏幕可能是 60 / 90 / 120Hz，也可能中途切换）；取最近几次的中位数，偶尔掉一帧（隔两个 vsync）不带偏
  function sampleVsync(ms) {
    if (!(ms > 2 && ms < 60)) return;
    vsyncWin.push(ms); if (vsyncWin.length > 9) vsyncWin.shift();
    const s = vsyncWin.slice().sort((a, b) => a - b); vsync = s[s.length >> 1];
  }
  // 这一刻的帧率上限（vx / vy、pAmp 单独传进来：往后推算时用推出来的值）；rBusy 留给推算用
  function rates(now, vx, vy, pAmp) {
    const show = !!(intro && intro.active);                       // 开机演出：不限帧
    // 画面里有东西在快动：换主题、颗粒刚显出来、镜头在跟着手动、手指 / 鼠标正在搅
    const busy = show || S.tSun.moving || S.L.moving || S.slow || S.intro < 1 || (now - S.ptr.last < 1200) || Math.hypot(vx, vy) > 0.002 || (now - S.stir.last < 1500);
    // 桌面：过桥光、搅动的余波也算；手机上这两样在 30 帧下一样顺，不为它们拉满（夜里它们几乎一直在，等于永远满帧）
    const active = busy || (!S.lite && (pAmp > 0.01 || fluidLive()));
    rBusy = busy;
    return show ? 240 : Math.min(S.lite ? (active ? 60 : 30) : ((S.eco && !active && !need) ? 30 : 120), hostFps);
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
    S.tSun.update(dt); S.L.update(dt);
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
    if (S.intro < 1) S.intro = Math.min(1, S.intro + dt / 2.4);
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
    if (cap >= 30 && !show && lastRender && !S.fixedRes && skipPerf-- <= 0) {
      perfN++; if (now - lastRender > (cap > 30 ? 24 : 46)) slowN++;
      if (perfN >= 40) { if (slowN >= 26 && dynK > 0.5) { dynK = Math.max(0.5, dynK * 0.82); resize(); } perfN = slowN = 0; }
    }
    const frameDt = lastRender ? Math.min(0.1, (now - lastRender) / 1000) : 1 / 60;
    lastRender = now; need = false;
    draw(S.simTime, frameDt, now);
    if (PF.on) { mark(null); PF.frames++; profPoll(); }
    try { if (window.__fluxFrame) window.__fluxFrame(); } catch {}
    frames++;
    if (now - fpsT > 1000) { fps = frames * 1000 / (now - fpsT); frames = 0; fpsT = now; }
    if (first) { first = false; if (intro) intro.ready = true; if (opt.onFirstFrame) opt.onFirstFrame(); }
  }

  function draw(time, dt, now) {
    const tS = S.tSun.v, pal = palette(tS);
    // 太阳：白天在拱圈里，黄昏沉到圆心，夜里在地平线下很深处
    const el = CAM.elDay - (CAM.elDay + 0.035) * sstep(0, 0.56, tS) - 0.21 * sstep(0.46, 1, tS);
    const sunDir = [Math.cos(el) * Math.sin(CAM.az), Math.sin(el), -Math.cos(el) * Math.cos(CAM.az)];
    const sunUp = sstep(-0.045, 0.01, el);
    const sunCol = mul(pal.sun, pal.sunI * sunUp);
    const D = CAM.D;
    // 底片镜头：固定不动。画面先照原样算一遍，颗粒的位置、颜色、深度都从这张底片里取
    const f0 = norm(sub(CAM.aim, CAM.pos)), r0 = norm(cross(f0, [0, 1, 0])), u0 = cross(r0, f0);
    const refRot = new Float32Array([r0[0], r0[1], r0[2], u0[0], u0[1], u0[2], -f0[0], -f0[1], -f0[2]]);
    const refTan = [CAM.tanX * OS, CAM.tanY * OS];
    const refView = [r0[0], u0[0], -f0[0], 0, r0[1], u0[1], -f0[1], 0, r0[2], u0[2], -f0[2], 0, -dot(r0, CAM.pos), -dot(u0, CAM.pos), dot(f0, CAM.pos), 1];
    const refVP = mat4mul(perspective(2 * Math.atan(CAM.tanY * OS), W / H, 0.3, 4000), refView);
    // 实时镜头：只用来把颗粒投到屏幕上。视差之外，它自己也在缓缓游走——左右摇、上下浮、前后推拉，三个周期互不相同，
    // 近处的水面、中间的桥、远处的天因此一直有相对运动
    const br = reduced ? 0 : 1;
    const swayX = (Math.sin(time * 0.09) * 0.6 + Math.sin(time * 0.041 + 1.7) * 0.4) * CAMV.sx * br;
    const swayY = Math.sin(time * 0.067 + 0.6) * CAMV.sy * br;
    const dolly = Math.sin(time * 0.053 + 2.1) * CAMV.dolly * br;
    const lc = liveCam(CAM, (S.ptr.x * CAMV.px + swayX) * CAM.lat, -S.ptr.y * CAMV.py + swayY, dolly);
    const pos = lc.pos, f = lc.f, r = lc.r, u = lc.u;
    const camRot = new Float32Array([r[0], r[1], r[2], u[0], u[1], u[2], -f[0], -f[1], -f[2]]);
    const view = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, pos), -dot(u, pos), dot(f, pos), 1];
    const proj = perspective(CAM.fovY, W / H, 0.3, 4000);
    // 开机推镜：和流光同一台相机（drift.js 的 Dd / (Dd + Z·(1 − e))），以门心为原点缩放。直接乘进投影矩阵，颗粒的三遍都跟着缩
    const cam = intro && intro.active ? intro.cam : null;
    let zoom = [0, 0, 1];
    if (cam) {
      zoom = [cam.cx / cssW * 2 - 1, 1 - cam.cy / cssH * 2, 2.4 / (2.4 + cam.Z * (1 - cam.e))];
      for (let c = 0; c < 4; c++) {
        const w = proj[c * 4 + 3];
        proj[c * 4] = zoom[2] * proj[c * 4] + zoom[0] * (1 - zoom[2]) * w;
        proj[c * 4 + 1] = zoom[2] * proj[c * 4 + 1] + zoom[1] * (1 - zoom[2]) * w;
      }
    }
    // 镜头脚下那块水面这一帧画不画：画面下沿（含开机推镜的拉远）看到的水面比它的远端还远一截时，它整块在画面外。
    // 留一成余量给布朗运动（近处的水面颗粒前后最多挪自己距离的 7%）和点径
    const zx = (1 + Math.abs(zoom[0]) * (1 - zoom[2])) / zoom[2], zy = (-1 - zoom[1] * (1 - zoom[2])) / zoom[2];
    footOn = bottomReach(lc, CAM, WAT.fh, zy, zx) < WAT.split * 1.12;
    const nDots = footOn ? PT.n : PT.nFar;
    const seams = seamLevels(time);
    const raw = S.raw;
    const common = {
      uTime: time, uSunDir: sunDir, uSunCol: sunCol, uSeam: seams.out, uSeamSum: seams.sum, uSeamCol: SEAM_COL, uFogDen: pal.fogDen,
      // 精修：光场与雾纹（光层、悬尘共用）
      uBeamLen: TUNE.beamLen, uBeamSpread: TUNE.beamSpread, uHaloAmt: TUNE.halo, uCoreAmt: TUNE.core, uBeamAmt: TUNE.beam,
      uMistFlow: reduced ? 0 : TUNE.mistFlow, uMistContrast: TUNE.mistContrast, uMistScale: TUNE.mistScale, uNoise3: NOISE_UNIT, uMistLo: S.lite ? 1 : 0,
      // 景深：光羽往镜头挪（光层、颗粒共用）。挪的量按镜头到桥的距离 D 折算（以桌面 78 米为准）；
      // 竖屏上镜头横移按 lat 收小了（视野窄，挪多了底片边上露空），就让光羽多挪一些，同样的指针位移甩开的幅度才跟得上桌面。
      // 乘缝光进度：白天不挪（白天的尘照着太阳的光束排，挪了就对不上）
      uHome: CAM.pos, uCorK: Math.max(TUNE.corK, 0) * (CAM.D / 78) * lerp(1.8, 1, clamp((CAM.lat - 0.45) / 0.55, 0, 1)) * S.L.v,
      uCorMax: clamp(TUNE.corMax, 0.1, 0.7) * CAM.D, uCorSide: TUNE.corSide,
    };
    frameNo++;
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);

    // 手机档：底片（和它上面的体积光）不必每帧重算——水波、云、雾都走得慢，颗粒又一直在自己抖。
    // 换主题时隔一帧算一次，平时隔两帧（30 帧下每秒 10 次）；桌面每帧都算。
    const tweening = S.tSun.moving || S.L.moving;
    const steps = S.lite ? 28 : S.quality === 2 ? 52 : 40;   // 两处体积光沿视线走几步
    // 手机档隔帧（换主题时）或隔两帧才重算底片，体积光挪到下一帧算（刚换渲染目标时同一帧都算）：两样挤在同一帧，那一帧最重
    const filmNow = !S.lite || raw || ++filmAge > (tweening ? 1 : 2);
    if (filmNow) filmAge = 0;
    const volNow = !S.lite || raw || filmAge === 1 || (filmNow && RT.refFresh);
    if (filmNow) {
    mark('film');
    // 1. 底片：SDF 光线步进（拱 + 水面反射再步进一次 + 解析雾），分辨率很低（星星不在这里画，交给颗粒）
    pass(P.main, RT.ref, Object.assign({}, common, {
      uRes: [RT.ref.w, RT.ref.h], uCamPos: CAM.pos, uCamRot: refRot, uTanFov: refTan, uYaw: Math.atan2(f0[0], -f0[2]),
      uZen: pal.zen, uMid: pal.mid, uHor: pal.hor, uGlow: pal.glow, uFogCol: pal.fog, uWater: pal.water, uRidge: pal.ridge,
      uCloudLit: pal.cl, uCloudShade: pal.cs, uStars: raw ? pal.stars : 0, uCloudAmt: pal.cloud, uAmb: pal.amb, uCaus: pal.caus * sunUp, uWind: TUNE.wave,
      uPulse: [S.pulse.theta, S.pulse.amp * S.L.v, 1.7], uCalm: TUNE.calm,
    }));
    }
    if (volNow) {
    mark('vol');
    // 2. 底片上的体积光（底片的一半分辨率）+ 模糊
    pass(P.vol, RT.volA, Object.assign({}, common, {
      uOutRes: [RT.volA.w, RT.volA.h], uCamPos: CAM.pos, uCamRot: refRot, uTanFov: refTan,
      uSunAmt: pal.shafts * sunUp, uGlowAmt: pal.glowAmt * 1.15, uSteps: steps,
    }), { uScene: RT.ref.tex });
    pass(P.blur, RT.volB, { uOutRes: [RT.volB.w, RT.volB.h], uDir: [1.4 / RT.volA.w, 0] }, { uTex: RT.volA.tex });
    pass(P.blur, RT.volA, { uOutRes: [RT.volA.w, RT.volA.h], uDir: [0, 1.4 / RT.volB.h] }, { uTex: RT.volB.tex });
    }
    // 底片颜色的时域平滑（精修）：颗粒到这一张取色。水面倒影随浪变得快，一颗颗粒取到的颜色每帧都在跳；平滑过的只是缓缓起伏。
    // 底片镜头不动，平滑不会糊出拖影；换主题时整体晚零点一两秒，看不出来。
    // 每帧都走（只是一遍底片分辨率的混合，很便宜）：手机档底片三帧才重算一次，平滑要是也跟着三帧走一步，颜色就是一跳一跳的
    {
      const RS = RT.refS, kE = TUNE.filmEma > 0 ? clamp(1 - Math.pow(1 - TUNE.filmEma, Math.max(dt, 1 / 240) * 60), 0.02, 1) : 1;
      pass(P.refs, RS.write, { uOutRes: [RS.write.w, RS.write.h], uK: RT.refFresh ? 1 : kE }, { uCur: RT.ref.tex, uPrev: RS.read.tex, uVol: RT.volA.tex });
      RS.swap(); RT.refFresh = false;
    }

    let layer = RT.dots.tex;
    if (!raw) {
      mark('fluid');
      // 3. 流体场：指针划过搅一下；换主题时太阳像一根手指，拖着悬浊液沉下去或浮上来；夜里过桥的光带起一道尾流
      if (FLD) {
        // 每个指针各自从自己上一帧的位置划到现在的位置（多指时各搅各的；同一根手指的前后两帧才连成一笔）
        for (const [id, q] of S.stir.pts) {
          const here = (q.inside && now - q.last < 80) ? [q.x, q.y] : null;
          if (here && q.prev) {
            const dx = here[0] - q.prev[0], dy = here[1] - q.prev[1];
            if (dx !== 0 || dy !== 0) {
              // 原站：划得越快力度越大（每秒 500 像素起，到 1 万像素翻倍）
              const boost = 1 + sstep(500, 1e4, Math.hypot(dx, dy) / Math.max(dt, 1e-4));
              const F = FL.force * boost * (reduced ? 0.25 : 1);
              fluidSplat(here[0], here[1], dx * F, dy * F, FL.radius * 50, q.prev[0], q.prev[1]);
            }
          }
          q.prev = here;
          if (q.gone) S.stir.pts.delete(id);
        }
        if (!reduced && !cam) {
          dragFluid('sun', sunUp > 0.02 && S.tSun.moving ? project(refVP, add(CAM.pos, mul(sunDir, 1000)), OS) : null, 2.2, 150);
          const th = S.pulse.theta, lit = S.pulse.amp > 0.03 && Math.sin(th) > 0;
          // 手机档过桥光不搅液体：夜里它每 9 秒走一趟、搅完液体还要活 5 秒，几乎一直在解流体，颗粒也要每颗多取一次流速
          const pl = lit && !S.lite;
          dragFluid('pulse', pl ? project(refVP, [9.3 * Math.cos(th), 9.3 * Math.sin(th), 1.5], OS) : null, 0.42, 42);
          dragFluid('pulse2', pl ? project(refVP, [9.3 * Math.cos(th), -9.3 * Math.sin(th), 1.5], OS) : null, 0.26, 42);
        }
        stepFluid(dt);
      }
      const live = fluidLive();
      const fluidTex = FLD ? FLD.vel.read.tex : RT.ref.tex;
      mark('light');
      // 4. 光体积：白天步进太阳的光束，夜里直接求十六片缝光；再糊两遍
      const shaftAmt = pal.shafts * sunUp;
      const LA = RT.lightA, LB = RT.lightB;
      // 手机档隔一帧步进一次：它是一层很柔的光，晚一帧看不出来。步进出来的放在 lightR，累积和模糊每帧都做（便宜），否则光层一跳一跳地变
      const LR = RT.lightR;
      const lightU = Object.assign({}, common, {
        uOutRes: [LA.w, LA.h], uCamPos: pos, uCamRot: camRot, uTanFov: [CAM.tanX, CAM.tanY], uDRef: D, uZoom: zoom,
        uSunAmt: shaftAmt, uGlowAmt: pal.glowAmt, uFanAmt: FAN_AMT, uShaft: SHAFT_AMT, uReflK: 0.5,
        uFluidK: live ? 0.25 * K.stir : 0, uDrift: reduced ? 0 : time * 0.11, uSteps: shaftAmt > 0.001 ? (S.lite ? 14 : steps) : 0,
        uNSteps: seams.sum > 0.001 ? (S.lite ? Math.max(8, Math.round(TUNE.nSteps * 0.3)) : TUNE.nSteps) : 0, uFrame: frameNo, uTyn: 0.022 * TUNE.tyn,
      });
      // 第三版：颗粒按「此刻看到的光 ÷ 原位看到的光」改亮暗，所以原位镜头也要算一遍光层（同一份光场、同一组抖动，只换镜头）。
      // 夜里、外圈有纵深时才算；开机推镜时不算（整幅画面在缩放，比值没意义）
      // 手机档：陀螺仪几乎没动时（偏移 < 0.015，手机放着、或拿稳了几秒偏移漏回中心）比值本来就是 1，不算原位那一遍；偏移到 0.08 渐渐全开。
      // 镜头自己的游走不算在里面（幅度只有视差的三成，光羽倾得很少）
      const relW = S.lite ? sstep(0.015, 0.08, S.parallax ? Math.hypot(S.ptr.x, S.ptr.y) : 0) : 1;
      const relight = !cam && TUNE.relight > 0 && seams.sum > 0.001 && TUNE.corK > 0 && relW > 0;
      if (!S.lite || ++lightAge > 1) {
        lightAge = 0;
        pass(P.light, LR, lightU, { uFluid: fluidTex });
      } else if (relight && (lightAge === 1 || RT.homeFresh)) {
        // 手机档：实时那一遍隔帧走，原位这一遍走在空出来的那一帧，不挤在同一帧
        pass(P.light, RT.homeR, Object.assign({}, lightU, { uCamPos: CAM.pos, uCamRot: refRot, uZoom: [0, 0, 1], uSteps: 0, uSunAmt: 0 }), { uFluid: fluidTex });
      }
      if (relight && !S.lite) pass(P.light, RT.homeR, Object.assign({}, lightU, { uCamPos: CAM.pos, uCamRot: refRot, uZoom: [0, 0, 1], uSteps: 0, uSunAmt: 0 }), { uFluid: fluidTex });
      if (relight) {
        const HH = RT.homeH;
        const kH = RT.homeFresh ? 1 : clamp(1 - Math.pow(1 - 0.22, dt * 60), 0.06, 1);
        pass(P.acc, HH.write, { uOutRes: [HH.write.w, HH.write.h], uK: kH }, { uCur: RT.homeR.tex, uPrev: HH.read.tex });
        HH.swap(); RT.homeFresh = false;
        pass(P.medblur, RT.homeB, { uOutRes: [LB.w, LB.h], uDir: [1.3 / LA.w, 0], uResolve: 0 }, { uTex: HH.read.tex });
        pass(P.medblur, RT.homeA, { uOutRes: [LA.w, LA.h], uDir: [0, 1.3 / LB.h], uResolve: 0 }, { uTex: RT.homeB.tex });
      } else RT.homeFresh = true;
      // 时域累积（精修）：推镜、刚换渲染目标时不累积，直接用这一帧
      {
        const HL = RT.lightH;
        const kAcc = (RT.lightFresh || cam) ? 1 : clamp(1 - Math.pow(1 - 0.22, dt * 60), 0.06, 1);
        pass(P.acc, HL.write, { uOutRes: [HL.write.w, HL.write.h], uK: kAcc }, { uCur: LR.tex, uPrev: HL.read.tex });
        HL.swap(); RT.lightFresh = false;
        pass(P.medblur, LB, { uOutRes: [LB.w, LB.h], uDir: [1.3 / LA.w, 0], uResolve: 0 }, { uTex: HL.read.tex });
        pass(P.medblur, LA, { uOutRes: [LA.w, LA.h], uDir: [0, 1.3 / LB.h], uResolve: 0 }, { uTex: LB.tex });
      }
      // 颗粒的全部参数。夜 / 昼各一组，按「这会儿天有多亮」在两组之间过渡；标了「原站」的是照搬的数值
      const light = Math.max(pal.hor[0], pal.hor[1], pal.hor[2]);
      const dayness = sstep(0.1, 0.6, light);
      const nl = (night, day) => lerp(night, day, dayness);
      const cm = [lerp(pal.hor[0], pal.sun[0], 0.35), lerp(pal.hor[1], pal.sun[1], 0.35), lerp(pal.hor[2], pal.sun[2], 0.35)];
      const cmMax = Math.max(cm[0], cm[1], cm[2], 1e-4);
      const causDay = lerp(0.035, 0.5, sstep(0.0, 0.25, light)) * (1 - 0.6 * sstep(0.45, 0.8, light));
      const dayS = sstep(0.02, 0.3, shaftAmt);
      const U = Object.assign({}, common, {
        uRefSize: [RT.ref.w, RT.ref.h], uRefTan: refTan, uRefPos: CAM.pos, uRefRot: refRot, uRefVP: new Float32Array(refVP),
        uView: new Float32Array(view), uProj: new Float32Array(proj), uCamPos: pos,
        uDRef: D, uFovK: CAM.tanY / Math.tan(27.5 * Math.PI / 180),      // 原站视角 55°
        // 点径：夜里用原站 Sidekick 页的（0.015×1.45，封顶 1.8×1.45 像素），白天用首屏那组的七成
        uPointSize: nl(0.015 * 1.45, 0.034 * 1.25 * 0.7) * K.size,
        uMaxPointSize: nl(1.8038 * 1.45, 2.7589 * 1.25 * 0.8) * K.size,
        uSizeScale: sizeCss * renderScale * zoom[2],
        uFluidInfluence: live ? 0.6 * K.stir : 0,                         // 原站 Sidekick 页：0.6
        uBrown: reduced ? 0 : K.flow,
        uKeep: [nl(0.34, 0.3), 1, nl(0.34, 0.3), 1], uSeamGap: 0.02,
        uWat: [Math.log(WAT.lo), Math.log(WAT.hi), Math.log(WAT.split), Math.log(WAT.far)], uWatM: [WAT.pad, WAT.mA, WAT.mBfar, WAT.mBfoot],
        uBodyGlow: nl(0.085, 0) * pal.glowAmt, uMedClamp: nl(0.3, 1.6), uGlitter: nl(0.8, 0.9) * TUNE.glitter,
        uStars: pal.stars, uGrain: nl(2.8, 1.2), uGrainBias: nl(0.0, -0.30), uSunGlint: 0.5 * dayness * sunUp, uGlint: (1 - dayness) * TUNE.glint,
        uSat: nl(1.2, 1.6), uDay: dayness, uNightLift: 1.2,
        uSunShear: [sunDir[0] / sunDir[2] * dayS, sunDir[1] / sunDir[2] * dayS],
        uSunAmt: shaftAmt, uGlowAmt: pal.glowAmt, uBeam: 0.45, uFanAmt: FAN_DUST,
        uAper: 1.2 * K.dof,
        // 精修：扩散与旋度流（减少动态效果时都不动）
        uDiffSpd: reduced ? 0 : TUNE.diffSpd, uDiffLen: TUNE.diffLen, uDiffAxial: TUNE.diffAxial, uWaterFlow: reduced ? 0 : TUNE.waterFlow,
        uSwirl: reduced ? 0 : TUNE.swirl, uSwirlScale: TUNE.swirlScale, uSwirlSpd: TUNE.swirlSpd, uDustLit: 0.16 * TUNE.dustLit, uFilmLin: TUNE.filmLin,
        uGlowDepth: clamp(TUNE.glowDepth, 0, 1), uCorDust: TUNE.corDust * 3, uDustExtra: BEAM_DUST,
        uFlatNear: clamp(TUNE.flatNear, 0, 1), uInLife: clamp(TUNE.inLife, 0.01, 0.5), uInTravel: Math.max(TUNE.inTravel, 0),
        uRelight: relight ? TUNE.relight * relW : 0, uMEps: TUNE.mEps, uMMax: Math.max(1, TUNE.mMax), uRefOS: OS,
        uSkyLum: Math.max(...[pal.zen, pal.mid, pal.hor, pal.water].map((c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2])),
        // 光晕（原站 Sidekick 页：每颗再画一遍两倍大的）；这里只给亮的颗粒
        uHaloLo: nl(0.18, 1.05), uHaloHi: nl(1.1, 1.8), uHaloSize: 2.0, uHaloGain: 0.22 * TUNE.dotHalo, uHaloFold: S.lite ? 1 : 0,
        uMedGain: nl(0.94, 0.78), uMedSize: 6, uMedW: HDR ? 1 : 0.02,
        uIntro: 1 - Math.pow(1 - S.intro, 3),
        // 液体里游动的光：夜里用 Sidekick 页那组（尺度 2、指数 10；它深度方向压 10 倍，这里只压 4 倍，否则水面上是一排排横线），白天用首屏那组（尺度 4.05、三轴 1.5/1/2、指数 6）
        uCausticsScale: nl(2, 4.0506), uCausticsPower: nl(10, 6),
        uCausticsAxisScale: [nl(1, 1.5), 1, nl(4, 2)], uCausticsSpeed: [nl(-0.15, 0), nl(-0.1, 0.05), nl(-0.2, -0.15)],
        uCausticsColor: [nl(0.5, cm[0] / cmMax), nl(0.68, cm[1] / cmMax), nl(1.0, cm[2] / cmMax)],
        uCausticsStrength: K.caus * nl(0.085, 0.5696 * causDay), uCausticsMod: K.caus * nl(1.5, 0) * TUNE.causMod,
        uCausticsSparkle: nl(0.5, 0.08 + 0.17 * sunUp) * Math.min(K.caus, 1.5) * TUNE.sparkle,
      });
      const T = { uScene: RT.refS.read.tex, uAux: RT.ref.aux, uFluid: fluidTex, uLightL: RT.lightA.tex, uLightR: RT.homeA.tex };
      mark('medium');
      // 5. 介质：均匀取样的那批颗粒各晕开一小团，糊四遍，就是颗粒悬着的那层「液体」
      // 手机档隔一帧铺一次（糊过四遍的一层底色，晚一帧看不出来），和光体积错开，不挤在同一帧
      const M = RT.med, medNow = !S.lite || ++medAge > 1;
      if (medNow) {
        medAge = medAge > 1e6 ? 1 : 0;
        dotsBegin(U, T);
        gl.bindFramebuffer(gl.FRAMEBUFFER, M.write.fb);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        dotsDraw(M.write, 2, S.lite ? PT.n0 >> 1 : PT.n0);   // 手机档用一半颗粒：糊过四遍看不出差别，顶点着色器少跑一半
        gl.disable(gl.BLEND);
        pass(P.medblur, M.read, { uOutRes: [M.read.w, M.read.h], uDir: [1.5 / M.read.w, 0], uResolve: 0 }, { uTex: M.write.tex });
        pass(P.medblur, M.write, { uOutRes: [M.write.w, M.write.h], uDir: [0, 1.5 / M.write.h], uResolve: 0 }, { uTex: M.read.tex });
        pass(P.medblur, M.read, { uOutRes: [M.read.w, M.read.h], uDir: [1.5 / M.read.w, 0], uResolve: 0 }, { uTex: M.write.tex });
        pass(P.medblur, M.write, { uOutRes: [M.write.w, M.write.h], uDir: [0, 1.5 / M.write.h], uResolve: 1 }, { uTex: M.read.tex });
      }
      mark('dots');
      // 6. 颗粒：互相遮挡的小点。桥身是实的；其余的白天是实的，夜里只加光
      dotsBegin(medNow ? null : U, T);
      gl.bindFramebuffer(gl.FRAMEBUFFER, RT.dots.fb);
      gl.depthMask(true);
      gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      dotsDraw(RT.dots, 0, nDots);
      mark('halo');
      // 7. 光晕：亮的颗粒外面罩一圈两倍大的柔光，只加光、不写深度
      // 手机档不画这一遍：它几乎不出像素，却要把全部颗粒的顶点着色器重跑一遍（量过，和画颗粒那一遍一样贵）；柔光并进上一遍，画在同一个点的外圈（uHaloFold）
      if (!S.lite) {
        gl.depthMask(false); gl.depthFunc(gl.LEQUAL);
        gl.blendFunc(gl.ONE, gl.ONE); gl.colorMask(true, true, true, false);
        dotsDraw(RT.dots, 1, nDots);
        gl.colorMask(true, true, true, true);
      }
      gl.depthMask(true); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      mark('trail');
      // 8. 拖影（原站：强度 0.9、每帧留 0.8、亮度不到 0.2 的不留）。推镜时不留：整幅画面在缩放，拖影会成重影
      if (K.trail > 0.001 && !reduced && !cam) {
        // 景深：镜头被指针带着快移时不留拖影。拖影是给颗粒自己的游走留的；镜头一动整幅画面都在挪，近处的水面颗粒一帧挪十几个像素，
        // 留下来的不是尾巴而是一排排等距的点（现行版也有，视差幅度加大后更显眼）
        const camV = Math.hypot(S.ptr.vx, S.ptr.vy) * CAMV.px / CAM_PX0;
        pass(P.trail, RT.trail.write, { uOutRes: [W, H], uDamp: Math.pow(0.8, clamp(dt * 60, 0.25, 4)), uStrength: K.trail, uCamSup: sstep(0.05, 0.45, camV), uHasFluid: live ? 1 : 0, uThresh: 0.2 }, { uCur: RT.dots.tex, uPrev: RT.trail.read.tex, uFluid: fluidTex });
        RT.trail.swap();
        layer = RT.trail.read.tex;
      }
    }
    mark('bloom');
    // 9. 泛光。白天介质略压暗，亮部由光体积补回；被桥挡住的雾另外压暗（uShade），光束才显得出来
    // 竖屏上圆撑满了宽度，夜里缝光那一圈光束跟着放大、顶到屏幕边上，显得满：按画面宽高比收一些
    const tall = lerp(0.55, 1, sstep(0.6, 1.2, W / H));
    const dayLight = sstep(0.1, 0.6, Math.max(pal.hor[0], pal.hor[1], pal.hor[2]));
    const comp = { uRaw: raw ? 1 : 0, uOS: OS, uLightGain: K.light * lerp(tall, 0.5, dayLight), uLightFront: 0.55, uShade: Math.min(1, 0.62 * K.light) * sstep(0.02, 0.3, pal.shafts * sunUp) };
    const compTex = { uScene: RT.ref.tex, uVol: RT.volA.tex, uDots: layer, uMed: RT.med.write.tex, uLight: RT.lightA.tex };
    const B = RT.bloom;
    pass(P.pre, B[0], Object.assign({ uOutRes: [B[0].w, B[0].h], uSrcTexel: [0.5 / W, 0.5 / H], uThresh: HDR ? 0.95 : 0.8, uKnee: 0.45 }, comp), compTex);
    for (let i = 1; i < B.length; i++) pass(P.down, B[i], { uOutRes: [B[i].w, B[i].h], uSrcTexel: [1 / B[i - 1].w, 1 / B[i - 1].h] }, { uTex: B[i - 1].tex });
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = B.length - 1; i > 0; i--) pass(P.up, B[i - 1], { uOutRes: [B[i - 1].w, B[i - 1].h], uSrcTexel: [1 / B[i].w, 1 / B[i].h] }, { uTex: B[i].tex });
    gl.disable(gl.BLEND);
    mark('final');
    // 10. 合成到屏幕（色差平时几乎没有，只在流体搅动处放大到三倍；颗粒很小，色差一大每颗都会裂成红蓝两点）
    const ie = bootShow || reduced ? 1 : 1 - Math.pow(1 - clamp((now - bootT) / 1400, 0, 1), 3);
    pass(P.final, null, Object.assign({
      uOutRes: [W, H], uDbg: S.dbg || 0, uBloomAmt: pal.bloom, uExposure: lerp(0.86, 1.0, ie), uVignette: pal.vig + 0.08,
      uChroma: reduced || S.lite ? 0 : 0.0005, uChromaAngle: 1.0, uChromaFluid: (!raw && fluidLive()) ? 0.5 : 0,   // 手机档不做色差：它要把整屏合成算三遍
      uLightChroma: raw ? 0 : TUNE.lightChroma,                                                                       // 光层自己的色散只多取两次光层，手机档也做
    }, comp), Object.assign({ uBloom: B[0].tex, uFluidDbg: FLD ? FLD.vel.read.tex : RT.ref.tex }, compTex));
  }

  /* ---------- 输入 ---------- */
  // 视差的输入由宿主算好送进来（指针、手机的陀螺仪都在宿主那边）。单独打开调试时自己跟鼠标。
  // 手机的陀螺仪每秒送几十上百次，放在桌上不动时送来的一直是同一个值：目标真挪了才算「在动」，否则壁纸永远按满帧画
  const tilt = (x, y) => {
    x = clamp(+x || 0, -1.2, 1.2); y = clamp(+y || 0, -1.2, 1.2);
    if (Math.abs(x - S.ptr.tx) > 0.004 || Math.abs(y - S.ptr.ty) > 0.004) S.ptr.last = performance.now();
    S.ptr.tx = x; S.ptr.ty = y;
  };
  const standalone = (() => { try { return parent === window; } catch { return true; } })();
  // 搅动要指针在画面上的真实位置。主页里这一页不收指针事件（上面盖着图标和玻璃），所以到父页上听；
  // 主页被别的页面盖住时（宿主把帧率降到 1）不听。
  const src = standalone ? window : (() => { try { return parent; } catch { return null; } })();
  // id：鼠标 'm'，手指 't' + identifier。每个 id 一笔，按下时新建（不和别的手指、也不和自己上一笔连起来）
  const MAX_PTS = 5;
  const put = (id, cx, cy) => {
    if (hostFps <= 1) return;
    let ox = 0, oy = 0;
    if (!standalone) { try { const fr = window.frameElement.getBoundingClientRect(); ox = fr.left; oy = fr.top; } catch { return; } }
    const pts = S.stir.pts, now = performance.now();
    let q = pts.get(id);
    if (!q || q.gone) {
      if (!q && pts.size >= MAX_PTS) return;
      q = { x: 0, y: 0, last: 0, inside: false, prev: null, gone: false }; pts.set(id, q);
    }
    q.x = cx - ox; q.y = cy - oy; q.last = S.stir.last = now;
    q.inside = q.x >= 0 && q.y >= 0 && q.x <= cssW && q.y <= cssH;
    if (standalone && id === 'm') tilt((cx / innerWidth) * 2 - 1, (cy / innerHeight) * 2 - 1);
  };
  const lift = (id) => { const q = S.stir.pts.get(id); if (q) q.gone = true; };   // 下一帧把最后一段画完再删
  // 触屏不用 pointermove：主页能横滑 / 竖滚，手指一动浏览器就接管手势、发 pointercancel，之后这根手指再没有 pointermove
  // （12-06 维护者真机：只有第一帧搅得动，随即断触）。touchmove 在浏览器滚动期间照样送（只是不能 preventDefault），所以触屏走它。
  // 多点触控：每根手指按 identifier 各记一个位置、各搅各的（最多 5 根）。12-06 第一版只合用一个位置，各指轮流改写，
  // 流场每帧在两指之间来回劈一刀、画面抽搐——各指必须分开记。
  const onMove = poke((e) => { if (e.pointerType !== 'touch') put('m', e.clientX, e.clientY); });
  const onTouch = poke((e) => {
    const list = e.changedTouches, end = e.type === 'touchend' || e.type === 'touchcancel';
    for (let i = 0; i < list.length; i++) { const t = list[i]; if (end) lift('t' + t.identifier); else put('t' + t.identifier, t.clientX, t.clientY); }
    // 漏了 touchend 的手指（切后台等）：按 e.touches 清掉，免得占着名额
    if (e.touches) {
      const alive = new Set(Array.prototype.map.call(e.touches, (t) => 't' + t.identifier));
      for (const id of S.stir.pts.keys()) if (id !== 'm' && !alive.has(id)) lift(id);
    }
  });
  const TOUCH = ['touchstart', 'touchmove', 'touchend', 'touchcancel'];
  const lopt = { passive: true, capture: true };   // capture：主页里有拦冒泡的手势层也照样收得到
  try { if (src) { src.addEventListener('pointermove', onMove, lopt); for (const t of TOUCH) src.addEventListener(t, onTouch, lopt); } } catch {}
  window.addEventListener('pagehide', () => { try { if (src) { src.removeEventListener('pointermove', onMove, lopt); for (const t of TOUCH) src.removeEventListener(t, onTouch, lopt); } } catch {} });
  if (standalone) { S.parallax = true; document.addEventListener('pointerleave', poke(() => tilt(0, 0))); }
  // 尺寸停下来了：画布缓冲收成正好
  const settleSize = poke(() => {
    settleTimer = 0;
    if (!running || (canvas.width === W && canvas.height === H)) return;
    fitCanvas(false);
    paintNow();
  });
  // 尺寸变了当场补画一帧：改画布宽高会清空它，等下一个 RAF 就会闪一帧底色
  const ro = new ResizeObserver(poke((es) => {
    if (!running) return;
    // 宿主把主页 display:none（被分页盖住）时这块量出来是 0：别跟着缩成 2×2、把全部渲染目标（连流体）清掉重建，
    // 露面时尺寸原样回来就什么都不用做（12-05 真机：原来每次开 / 收分页白白 20–66ms 主线程 + 一整套纹理重新分配）。同 drift.js
    const box = es[es.length - 1]?.contentRect;
    if (box && (box.width < 2 || box.height < 2)) return;
    resize(true);
    if (need) paintNow();
  }));
  ro.observe(document.documentElement);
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
    S, K, TUNE, TUNE_DEF, setTheme, setSky, scrub, resize, tilt, fluidSplat,
    // 设置里的参数面板（宿主按 web/src/lib/wallpaperTune.svelte.js 的清单送整组值；样稿面板也用它）
    tune(o) { applyTune(o); if (camSync() && running) { resize(); frameCamera(); } if (RT) { RT.lightFresh = true; RT.homeFresh = true; } need = true; },
    get dark() { return S.tSun.v > 0.5; },
    get progress() { return S.tSun.v; },
    get stats() {
      const water = WAT ? { near: +WAT.lo.toFixed(2), full: +WAT.hi.toFixed(2), split: +WAT.split.toFixed(2), pad: +WAT.pad.toFixed(2), kFar: +WAT.kFar.toFixed(3), kFoot: +WAT.kFoot.toFixed(3) } : null;
      return { fps, W, H, n: PT.n, drawn: footOn ? PT.n : PT.nFar, water, scale: renderScale, dyn: dynK, hdr: HDR, film: RT ? [RT.ref.w, RT.ref.h] : null, stirring: fluidLive() };
    },
    setParallax(on, amp) {
      S.parallax = !!on;
      if (amp != null) S.amp = clamp(+amp || 0, 0, 2);
      if (!on) { S.ptr.tx = 0; S.ptr.ty = 0; }
      S.ptr.last = performance.now();
    },
    setFps(v) {
      settle();
      v = Number(v); hostFps = v > 0 ? v : Infinity;
      // 宿主给 1（主页被盖住）：整个帧循环停下、模拟时钟不走，画布留着最后一帧；露面时从同一相位接着走，
      // 当场同步补画一帧（同一任务里也分给玻璃），不等下一个 RAF。原来是时钟照走、每秒画一帧，回来第一帧会跳一下
      const pause = hostFps <= 1;
      if (pause === hostPaused) { kick(); return; }   // 失焦 20 ↔ 不限：帧率上限变了，重新推算
      hostPaused = pause;
      if (!running) return;
      cancelAnimationFrame(raf); raf = 0; clearTimeout(napTimer); napTimer = 0; napped = chain = false;
      if (!pause) { lastNow = performance.now(); lastRender = 0; frame(lastNow, true); }
    },
    // 各阶段平均 GPU 毫秒（每帧平摊）；reset = 读完清零
    prof(reset) {
      const o = { frames: PF.frames, total: 0 };
      for (const k in PF.sum) { o[k] = +(PF.sum[k] / Math.max(1, PF.frames)).toFixed(3); o.total += o[k]; }
      o.total = +o.total.toFixed(3);
      // 每帧总耗时的分布（只算结果都回来了的帧）：手机档有的阶段隔帧才算，平均数看不出最重的那些帧
      const ft = Object.keys(PF.ft).map(Number).filter((f) => f <= PF.done).map((f) => PF.ft[f]).sort((a, b) => a - b);
      if (ft.length) o.frame = { n: ft.length, p50: +ft[ft.length >> 1].toFixed(2), p90: +ft[Math.floor(ft.length * 0.9)].toFixed(2), max: +ft[ft.length - 1].toFixed(2) };
      if (reset) { PF.sum = {}; PF.n = {}; PF.frames = 0; PF.ft = {}; PF.done = -1; }
      return o;
    },
    set(o) {
      for (const k of ['slow', 'eco', 'still', 'raw', 'dbg', 'fixedRes']) if (k in o) S[k] = o[k];   // fixedRes：测速时不自动降分辨率
      if ('prof' in o) PF.on = !!o.prof && !!TQ;
      for (const k in K_DEF) if (k in o) K[k] = clamp(+o[k] || 0, 0, 4);
      if ('lite' in o) S.lite = !!o.lite;
      if ('quality' in o) S.quality = clamp(o.quality | 0, 0, 2);
      if ('quality' in o || 'lite' in o) dynK = 1;
      if (running) resize();
      need = true;
    },
  };

  // 会改帧率上限或模拟状态的对外接口都过一遍 poke（setFps 自己处理；只读的 dark / progress / stats / prof 不用）
  for (const k of ['setTheme', 'setSky', 'scrub', 'resize', 'tilt', 'fluidSplat', 'tune', 'setParallax', 'set']) api[k] = poke(api[k]);

  /* ---------- 启动：等着色器在后台编完 ---------- */
  const list = Object.values(P).concat(FLP ? Object.values(FLP) : []);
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
const BG = { light: '#d3d4d2', dark: '#06080d' };
document.documentElement.style.background = document.body.style.background = BG[theme];
// 开机演出里门洞后面第一眼就该是画面，不淡入
let booting = false;
try { booting = !!(host && host.__bootIntro && host.__bootIntro.active); } catch {}
if (booting) canvas.style.transition = 'none';

// 设置里调过的参数：第一帧就用上（之后宿主改了再送 tune 进来）
let tune0 = null;
try { tune0 = host && host.__wpTune ? host.__wpTune('moondust') : null; } catch { tune0 = null; }
const wp = create(canvas, { tune: tune0 && typeof tune0 === 'object' ? tune0 : undefined, onFirstFrame() { canvas.style.opacity = '1'; } });
if (wp) {
  wp.setTheme(theme, { instant: true });
  if (sky) wp.setSky(sky.t, { up: sky.up, instant: true });
  if (q.has('t')) wp.scrub(Number(q.get('t')));
  const o = {};
  if (q.get('still') === '1') { wp.S.simTime = 37; wp.S.intro = 1; o.still = true; }
  if (q.has('q')) o.quality = Number(q.get('q')) | 0;
  if (q.has('lite')) o.lite = q.get('lite') === '1';
  if (q.get('view') === 'raw') o.raw = true;
  if (q.get('prof') === '1') o.prof = true;
  if (q.get('fixedres') === '1') o.fixedRes = true;   // 测速：不自动降分辨率
  if (q.has('dbg')) o.dbg = { vol: 1, fluid: 2, med: 3, light: 4, dots: 5 }[q.get('dbg')] || 0;
  for (const k in K_DEF) if (q.has(k) && isFinite(+q.get(k))) o[k] = +q.get(k);
  if (Object.keys(o).length) wp.set(o);
  // 宿主（web/src/lib/dualWallpaper.js）认的是 window.dualWallpaper
  window.dualWallpaper = window.moondust = wp;
  window.wallpaperPropertyListener = {
    applyUserProperties() {},
    applyGeneralProperties(p) { if (p && 'fps' in p) wp.setFps(p.fps); },
  };
  window.__freeze = (t) => wp.scrub(t);
}
})();
