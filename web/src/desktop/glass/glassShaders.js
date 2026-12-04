// GlassScene（桌面主页静态壁纸 + Dock 玻璃的 WebGL 合成器）的着色器，外加一个「空闲时预编译」。
//
// 为什么要预编译（2026-11-27 切明暗掉帧修复）：暗→明时 GlassScene 刚挂上，第一次 compile/link 与第一次绘制
// 要等 GPU 进程把 GLSL 翻成 HLSL 再编成显卡指令——实测主线程卡 ~100ms、紧接着上屏被堵 ~190ms。
// 同一套源码编过一次之后，GPU 进程的程序缓存与驱动的着色器缓存都会命中，以后再挂载就不卡了。
// 所以启动后空闲时在一块用完即弃的离屏画布上把这两套程序编好、各画一次，第一次切明暗也是热的。

export const VS = `#version 300 es
layout(location=0) in vec2 aPos;
uniform vec2 uRes; uniform vec4 uQuad;
out vec2 vPx;
void main(){
  vec2 px = uQuad.xy + aPos * uQuad.zw;
  vPx = px;
  vec2 c = px / uRes * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
}`;

export const FS_BG = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uRes; uniform vec2 uTexSize;
in vec2 vPx; out vec4 o;
void main(){
  float s = max(uRes.x/uTexSize.x, uRes.y/uTexSize.y);
  vec2 sz = uTexSize*s; vec2 off = (uRes-sz)*0.5;
  o = vec4(texture(uTex, clamp((vPx-off)/sz, 0.0, 1.0)).rgb, 1.0);
}`;

export const FS_PANE = /* i18n-ignore GLSL 着色器源码（注释），不是界面 */ `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uRes; uniform vec2 uTexSize;
uniform vec4 uRect; uniform float uRad; uniform float uBevel;
uniform float uRefract; uniform float uDisp; uniform float uFrost; uniform float uGlow;
uniform float uSat; uniform float uLift; uniform float uSheen; uniform float uZoom; uniform float uDispBand;
uniform float uLens;   // 1=真圆穹顶剖面(小件/球) 0=平顶宽弯折带(长条/面板)
uniform vec4 uTint;
in vec2 vPx; out vec4 o;

vec3 bg(vec2 px){
  float s = max(uRes.x/uTexSize.x, uRes.y/uTexSize.y);
  vec2 sz = uTexSize*s; vec2 off = (uRes-sz)*0.5;
  return texture(uTex, clamp((px-off)/sz, 0.001, 0.999)).rgb;
}
float sdRR(vec2 p, vec2 b, float r){
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

void main(){
  vec2 c = uRect.xy + uRect.zw * 0.5;
  vec2 hb = uRect.zw * 0.5;
  float r = min(uRad, min(hb.x, hb.y));
  vec2 p = vPx - c;
  float d = sdRR(p, hb, r);

  // 双层柔影（近实+远柔，向下垂 5px）——始终算，供边缘 AA 混合。
  // exp 永不归零：必须在绘制配额（quad 外沿）之前 smoothstep 压到 0，
  // 否则配额边界一刀切回原背景=玻璃件背后跟着一圈发黑方框。
  float dsh = sdRR(p - vec2(0.0, 5.0), hb, r);
  float win = 1.0 - smoothstep(6.0, 27.0, dsh);
  float sh = (exp(-max(dsh, 0.0) / 22.0) * 0.18 + exp(-max(dsh, 0.0) / 7.0) * 0.15) * win;
  vec3 shCol = bg(vPx) * (1.0 - sh);
  if (d > 1.0) { o = vec4(shCol, 1.0); return; }

  // SDF 梯度（指向外）
  float e = 1.0;
  vec2 g = normalize(vec2(
    sdRR(p + vec2(e, 0.), hb, r) - sdRR(p - vec2(e, 0.), hb, r),
    sdRR(p + vec2(0., e), hb, r) - sdRR(p - vec2(0., e), hb, r)) + 1e-5);

  // 两种剖面（维护者验收定案）：
  //   lens=真圆穹顶——SDF 归一化距离 x 代入 x/√(1-x²)，曲率从中心到边缘连续单调
  //   （窄 bevel 套在球上=「切掉一面打磨光滑」的生硬感，穹顶必须覆盖整个半径）；
  //   band=平顶宽弯折带（smootherstep）——长条/面板中心平整、只在边带弯折。
  float bev = uLens > 0.5 ? min(hb.x, hb.y) : uBevel;
  float t = clamp(-d / bev, 0.0, 1.0);      // 0=边缘 1=内部
  float edge = 1.0 - t;
  float s;                                   // 弯折参与度（磨砂强化/色散用）
  float mag;
  if (uLens > 0.5) {
    float xx = min(edge, 0.985);
    mag = min(xx / sqrt(1.0 - xx * xx), 3.0) * uRefract * 0.5;
    s = edge * edge;
  } else {
    s = edge * edge * edge * (edge * (edge * 6.0 - 15.0) + 10.0);
    mag = s * uRefract;
  }

  // 采样位移：可选全域微放大（uZoom，小圆件用；长条=0 内部纹丝不动）+ 弯折带向外抓取
  vec2 basePx = c + p / (1.0 + uZoom) + g * mag;

  // 磨砂：双环定分布泊松采样；弯折带内强制 ≥1.5px 扩散——既消带内锯齿颗粒，
  // 也符合苹果「弯折带略微漫射」的介质感
  vec3 col = vec3(0.0);
  float fr = max(uFrost, s * 1.5);
  // 色散只在弯折带最外段出现（uDispBand=参与色散的边带占比）
  float ds = mag * uDisp * 0.22 * smoothstep(1.0 - uDispBand, 1.0, edge);
  for (int i = 0; i < 8; i++) {
    float ring = i < 5 ? 1.0 : 0.55;
    float a = i < 5 ? 1.2566 * float(i) : 2.0944 * float(i) + 0.39;
    vec2 sp = basePx + vec2(cos(a), sin(a)) * fr * ring;
    col += vec3(bg(sp + g * ds).r, bg(sp).g, bg(sp - g * ds).b);
  }
  col /= 8.0;

  // 厚介质：饱和度提升 + 内部提亮（苹果玻璃内部隔着介质，不是生背景直出）
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(lum), col, uSat);
  col += uLift * t;

  // 菲涅尔边缘增亮 + 左上定向高光 + 对角微暗（体积感）
  float fres = pow(edge, 2.8);
  vec2 L = normalize(vec2(-0.62, -0.79));
  float spec = pow(max(dot(g, L), 0.0), 6.0) * pow(edge, 1.6);
  float dark = pow(max(dot(g, -L), 0.0), 4.0) * pow(edge, 2.0);
  col += (fres * 0.08 + spec * 0.42 - dark * 0.08) * uGlow;

  // 双层边光：粗亮 rim（原版的环是均匀的——方向性只留一点点提味）+ 内侧柔亮带
  float hair = smoothstep(2.6, 0.6, abs(d + 1.3));
  float dirw = 0.75 + 0.4 * max(dot(g, L), 0.0);
  col += hair * 0.38 * uGlow * dirw;
  col -= hair * 0.06 * uGlow * max(dot(g, -L), 0.0);
  float band = smoothstep(6.0, 2.0, -d) * smoothstep(0.4, 2.0, -d);
  col += band * 0.05 * uGlow * dirw;

  // 低频斜向 sheen（45° 大面积柔光扫过，screen 感的加法近似）
  vec2 rel = (vPx - uRect.xy) / uRect.zw;
  float sheen = pow(1.0 - clamp((rel.x + rel.y * 1.4) / 2.4, 0.0, 1.0), 2.0);
  col += uSheen * sheen * uGlow;

  // 着色（越靠内越足）
  col = mix(col, uTint.rgb, uTint.a * t);

  o = vec4(mix(col, shCol, smoothstep(-0.8, 0.8, d)), 1.0);
}`;

let warmed = false;
/** 空闲时预编译 GlassScene 的两套程序并各画一次（只做一次；失败静默——真挂载时照常编译）。 */
export function prewarmGlassShaders() {
  if (warmed) return;
  warmed = true;
  try {
    const cv = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(4, 4) : document.createElement('canvas');
    const gl = cv.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) return;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.viewport(0, 0, 4, 4);
    for (const fs of [FS_BG, FS_PANE]) {
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) continue;
      gl.useProgram(p);
      gl.uniform2f(gl.getUniformLocation(p, 'uRes'), 4, 4);
      gl.uniform2f(gl.getUniformLocation(p, 'uTexSize'), 1, 1);
      gl.uniform4f(gl.getUniformLocation(p, 'uQuad'), 0, 0, 4, 4);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);   // 画一次：驱动在首次绘制时才把着色器编成显卡指令
    }
    gl.finish();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* 预热是锦上添花 */ }
}
