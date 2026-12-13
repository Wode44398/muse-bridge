// 液态皮肤（WebGL2）：把烘好的圆钮玻璃贴图（visuals/ios27/nav32-*，按屏幕缩放取图、贴图像素对设备像素 1:1）
// 「穿」到任意一个会变形的形状上。
//
// 做法：每个像素算到形状的有向距离 d（<0 在内）和法线 n（距离场的梯度），去圆钮贴图上找「同一个距离、同一个朝向」的那一点：
//   取样点 = 圆心 + n ×（半高 + d）。圆钮静止时这个映射就是恒等，画出来和贴图逐像素一样；
//   胶囊的直边取的是圆钮正上 / 正下那一列，弧端取的是同角度的那段弧——边缘高光、内侧厚度、外侧投影都跟着轮廓走。
// 所以两块融到一起时长出来的颈子、被拉细的身体、鼓出来的水滴，边缘都带着和按钮完全相同的高光：纯色底上看得见液面，
// 从按钮到液滴到菜单始终是同一种材料。
//
// 形状 = 若干圆角矩形图元，按组做二次平滑并集（smin，k 越大颈子越粗），组与组之间是普通并集（不粘连）。
// 图元：{ x, y, w, h, r, k（和本组前面已经合起来的形状融合的半径；0＝硬并集）, g（组号）, a（这一组的不透明度）,
//        body（菜单本体：只画贴边 bodyDepth 那么深的一圈，里面交给下面的实时折射玻璃；投影也只按它算）}
// 按钮贴图的那圈立体渐变铺满的是整枚 32px 圆钮：原样穿到一大块面板上，会成贴边十几像素宽的一圈厚边（像压出来的塑料托盘）。
// 所以本体只取贴图最外面那一两像素（高光细线），液滴还小的时候才用完整的按钮材质（调用方按大小给 bodyDepth）。
// 平滑并集在两块重合处会胀 k/4，平行的两条边间距小于 k 时会结出横向的「蹼」：静止的东西 k 一律给 0，
// 要相连的两块只经一段细颈相连（调用方按组安排），见 files/desktop/fdLiquidPour.js。
const MAXP = 24;

const VS = `#version 300 es
in vec2 a; out vec2 vp;
uniform vec2 uSize;
void main(){ vp = (a * .5 + .5) * uSize; vp.y = uSize.y - vp.y; gl_Position = vec4(a, 0., 1.); }`;

const FS = `#version 300 es
precision highp float;
in vec2 vp; out vec4 o;
uniform sampler2D uTex;
uniform float uTexCss;      // 贴图边长（CSS 像素）
uniform float uHalf;        // 贴图里那枚圆钮的半高（CSS 像素）
uniform int uN;
uniform vec4 uR[${MAXP}];   // 中心 x, y, 半宽, 半高
uniform vec4 uP[${MAXP}];   // 圆角, 融合半径 k, 组号, 是否菜单本体
uniform float uA[${MAXP}];  // 不透明度（按组取）
uniform float uBodyDepth;   // 菜单本体从边缘往里画多深（CSS 像素；≥ 半高＝完整的按钮材质）
uniform float uBodyFill;    // 菜单本体贴边那一圈以内的按钮材质还留多少（液滴还小时 1；长大后淡到 0，露出底下的菜单玻璃）
uniform float uBodyA;       // 菜单本体这一层皮肤的不透明度（停稳后交给菜单自己的玻璃装饰）
uniform vec4 uShadow;       // 菜单本体的投影：开关, 不透明度, 下移, 模糊
uniform vec3 uShadowRgb;

float sdRR(vec2 p, vec4 R, float r){
  vec2 q = abs(p - R.xy) - R.zw + r;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r;
}
float smin(float a, float b, float k){
  if (k <= 0.) return min(a, b);
  float e = max(k - abs(a - b), 0.);
  return min(a, b) - e * e * .25 / k;
}
// 整个形状的距离；顺带给出「只算菜单本体」的距离（决定内部填充）和离得最近那一组的不透明度
void field(vec2 p, out float d, out float dBody, out float al){
  d = 1e5; dBody = 1e5; al = 1.;
  float acc = 1e5; float g = -1.; float ga = 1.;
  for (int i = 0; i < ${MAXP}; i++){
    if (i >= uN) break;
    vec4 R = uR[i]; vec4 P = uP[i];
    float di = sdRR(p, R, min(P.x, min(R.z, R.w)));
    if (P.z != g){ if (acc < d) { d = acc; al = ga; } acc = di; g = P.z; ga = uA[i]; }
    else { acc = smin(acc, di, P.y); ga = max(ga, uA[i]); }
    if (P.w > .5) dBody = min(dBody, di);
  }
  if (acc < d) { d = acc; al = ga; }
}
float dist(vec2 p){ float a, b, c; field(p, a, b, c); return a; }
float bodyDist(vec2 p){
  float d = 1e5;
  for (int i = 0; i < ${MAXP}; i++){ if (i >= uN) break; if (uP[i].w > .5) d = min(d, sdRR(p, uR[i], min(uP[i].x, min(uR[i].z, uR[i].w)))); }
  return d;
}

void main(){
  vec2 p = vp;
  float d, dBody, al;
  field(p, d, dBody, al);
  float T = uTexCss * .5;
  vec4 sh = vec4(0.);
  if (uShadow.x > 0.) {
    float ds = bodyDist(p - vec2(0., uShadow.z));
    float s = 1. - smoothstep(-uShadow.w * .35, uShadow.w, ds);
    sh = vec4(uShadowRgb, 1.) * (uShadow.y * s * s) * smoothstep(-1., 1.5, d);
  }
  if (d > T - uHalf) { o = sh; return; }
  // 法线：距离场中心差分（半个 CSS 像素）
  float e = .5;
  float dxp = dist(p + vec2(e, 0.)), dxm = dist(p - vec2(e, 0.)), dyp = dist(p + vec2(0., e)), dym = dist(p - vec2(0., e));
  vec2 n = vec2(dxp - dxm, dyp - dym);
  float L = length(n) / (2. * e);
  // 两块之间（形状外面）那条折痕上，中心差分左右抵消成 0：改用单侧差分，取变化大的那一侧（两侧取到的是镜像的同一圈，不出接缝）
  if (d > -1. && L < .7) { vec2 gF = vec2(dxp - d, dyp - d), gB = vec2(d - dxm, d - dym); n = dot(gF, gF) > dot(gB, gB) ? gF : gB; L = 1.; }
  float Ln = length(n);
  n = Ln > 1e-6 ? n / Ln : vec2(0., -1.);
  // 平滑并集内部的鞍点：梯度变小、方向乱跳，那里把取样点收回圆心（内部本来就是均匀的填充）
  float rr = clamp(uHalf + d, 0., T - .5) * (d < -1. ? smoothstep(.15, .6, L) : 1.);
  vec4 c = texture(uTex, (vec2(T) + n * rr) / uTexCss);   // 预乘 alpha
  // 菜单本体：只留贴边 uBodyDepth 那一圈；颈子、胶囊（离本体远于形状边的地方）照旧是完整的按钮材质
  float bodyW = 1. - smoothstep(.5, 4., dBody - d);
  // 里面整层淡出（不是从中间往外缩着空出来：那样会先露出一道颜色更深的芯）
  float bodyKeep = uBodyA * max(smoothstep(-uBodyDepth - 1., -uBodyDepth, d), uBodyFill);
  c *= mix(1., bodyKeep, bodyW);
  o = (c + sh * (1. - c.a)) * al;
}`;

export class Skin {
  /** canvas：铺在要画的那一块上面的画布 */
  constructor(canvas) {
    this.cv = canvas;
    this.w = this.h = 0; this.dpr = 1; this.tex = null; this.img = null;
    this.R = new Float32Array(MAXP * 4); this.P = new Float32Array(MAXP * 4); this.A = new Float32Array(MAXP);
    this.init();
  }
  init() {
    const gl = (this.gl = this.cv.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false }));
    if (!gl) throw new Error('webgl2 unavailable');
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    gl.useProgram(pr);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'a');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {};
    for (const k of ['uSize', 'uTex', 'uTexCss', 'uHalf', 'uN', 'uR', 'uP', 'uA', 'uBodyDepth', 'uBodyFill', 'uBodyA', 'uShadow', 'uShadowRgb']) this.u[k] = gl.getUniformLocation(pr, k);
    this.tex = gl.createTexture();
    if (this.img) this.setTexture(this.img, this.texCss, this.half);
  }
  /** img：已解码的贴图；texCss：贴图边长（CSS 像素）；half：贴图里那枚圆钮的半高（CSS 像素） */
  setTexture(img, texCss, half) {
    this.img = img; this.texCss = texCss; this.half = half;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  resize(w, h, dpr) {
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.width = Math.max(1, Math.round(w * dpr)); this.cv.height = Math.max(1, Math.round(h * dpr));
    this.cv.style.width = w + 'px'; this.cv.style.height = h + 'px';
  }
  /** prims：见文件头；opt：{ bodyDepth（贴边那一圈多深）, bodyFill（那一圈以内还留多少按钮材质，缺省 1）, bodyA, shadow: { a, dy, blur, rgb } } */
  draw(prims, opt = {}) {
    const gl = this.gl;
    if (!this.img || gl.isContextLost()) return;
    const n = Math.min(prims.length, MAXP);
    // 同组的图元要挨着：按组号稳定排序
    const ps = prims.slice(0, n).map((p, i) => [p, i]).sort((a, b) => (a[0].g - b[0].g) || (a[1] - b[1])).map((a) => a[0]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = ps[i];
      this.R[i * 4] = p.x + p.w / 2; this.R[i * 4 + 1] = p.y + p.h / 2; this.R[i * 4 + 2] = Math.max(p.w / 2, .01); this.R[i * 4 + 3] = Math.max(p.h / 2, .01);
      this.P[i * 4] = p.r ?? Math.min(p.w, p.h) / 2; this.P[i * 4 + 1] = p.k || 0; this.P[i * 4 + 2] = p.g || 0; this.P[i * 4 + 3] = p.body ? 1 : 0;
      this.A[i] = p.a ?? 1;
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + p.w); y1 = Math.max(y1, p.y + p.h);
    }
    gl.viewport(0, 0, this.cv.width, this.cv.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!n) return;
    // 只画图元外包（加上贴图外扩与投影）那一块：画布铺满整个主区，静止时只有一条工具栏
    const s = opt.shadow, pad = this.texCss / 2 - this.half + 2, D = this.dpr;
    const bx0 = Math.max(0, Math.floor((x0 - pad) * D)), bx1 = Math.min(this.cv.width, Math.ceil((x1 + pad) * D));
    const by0 = Math.max(0, Math.floor((y0 - pad) * D)), by1 = Math.min(this.cv.height, Math.ceil((y1 + pad + (s ? s.dy + s.blur : 0)) * D));
    if (bx1 <= bx0 || by1 <= by0) return;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(bx0, this.cv.height - by1, bx1 - bx0, by1 - by0);
    gl.uniform2f(this.u.uSize, this.w, this.h);
    gl.uniform1i(this.u.uTex, 0);
    gl.uniform1f(this.u.uTexCss, this.texCss);
    gl.uniform1f(this.u.uHalf, this.half);
    gl.uniform1i(this.u.uN, n);
    gl.uniform4fv(this.u.uR, this.R); gl.uniform4fv(this.u.uP, this.P); gl.uniform1fv(this.u.uA, this.A);
    gl.uniform1f(this.u.uBodyDepth, opt.bodyDepth ?? this.texCss);
    gl.uniform1f(this.u.uBodyFill, opt.bodyFill ?? 1);
    gl.uniform1f(this.u.uBodyA, opt.bodyA ?? 1);
    gl.uniform4f(this.u.uShadow, s ? 1 : 0, s ? s.a : 0, s ? s.dy : 0, s ? s.blur : 1);
    const rgb = s?.rgb || [0, 0, 0];
    gl.uniform3f(this.u.uShadowRgb, rgb[0], rgb[1], rgb[2]);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  destroy() { try { this.gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {} }
}

// JS 这边的同一套距离（给实时折射玻璃的距离场用；与着色器同一套公式）
export function sdRR(px, py, p) {
  const hw = p.w / 2, hh = p.h / 2, r = Math.min(p.r ?? Math.min(hw, hh), hw, hh);
  const qx = Math.abs(px - (p.x + hw)) - hw + r, qy = Math.abs(py - (p.y + hh)) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
