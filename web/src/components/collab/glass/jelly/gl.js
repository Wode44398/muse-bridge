// 果冻玻璃的 WebGL2 渲染器：没有 WebGPU 时顶上（iPhone 上：iOS 26 以前的系统，或用 http 地址打开——浏览器只在安全来源给 WebGPU）。
// 着色器和 WebGPU 那份、安卓原生那份同一个来源（glslSrc.js 从 wgsl.js 转写），接口同 renderer.js 的 JellyRenderer，path.js 不用分两种画法。
// WebGL 的显存不能跨画布共用：金字塔和各块都在一张不上屏的画布上画，画完当场拷进各块自己的 2D 画布。
import { lodOf, pyramidSize } from './renderer.js';
import { webShaders } from './glslSrc.js';
import { FIELDS } from './wgsl.js';

const LEVELS = 6;
// 壁纸进显存前先缩到每 CSS 像素最多这么多个像素：金字塔第 0 级只有 1 个，再多也用不上；
// WebKit 从画布往显存传要先读回内存，按像素计费，动态壁纸每帧都要传
const SRC_MAX = 1;
const VS = `#version 300 es
layout(location = 0) in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

export class JellyGL {
  /** 编好着色器、试画过一遍才交出来；画不了就抛错（引擎据此退回磨砂）。错误上带 lost：途中上下文被系统收走了，不是画不了，值得重来 */
  static async create() {
    const r = new JellyGL();
    try { await r._compile(); r._prove(); } catch (e) { e.lost = r.gl.isContextLost(); r.destroy(); throw e; }
    JellyGL.worked = true;
    return r;
  }
  static worked = false;
  constructor() {
    const cv = (this.cv = document.createElement('canvas'));
    cv.width = cv.height = 64;
    const gl = (this.gl = cv.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false }));
    // 以前建得起来、这次拿不到：多半是刚回前台、别处占着，算丢了重来（见 create 的 lost），不是这台机器画不了
    if (!gl) throw Object.assign(new Error('WebGL2 不可用'), { lost: JellyGL.worked });   // i18n-ignore 只进控制台
    // 自己交还的（destroy）也会报「丢了」，那不算：引擎会当成显卡出事、又去重建一个
    this.lost = new Promise((res) => cv.addEventListener('webglcontextlost', () => { if (!this.gone) res(); }, { once: true }));
    this.fmt = gl.RGB10_A2;          // 大面积的淡渐变 8 位会出色阶；画不进去的机器退到 8 位（见 _prove）
    this.data = new Float32Array(FIELDS.length * 4);
    this.at = Object.fromEntries(FIELDS.map((k, i) => [k, i * 4]));
    this.src = null; this.pyr = null; this.gen = 0; this.draws = 0;
    this.rest = 40;                  // 毫秒。WebKit 从画布往显存传要先读回内存；闲着时每秒收二十来帧（同安卓原生那边的节奏）
  }
  async _compile() {
    const gl = this.gl, src = webShaders(), par = gl.getExtension('KHR_parallel_shader_compile');
    const make = (fs) => {
      const p = gl.createProgram();
      for (const [type, text] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); gl.deleteShader(s); }
      gl.linkProgram(p);
      return p;
    };
    const P = Object.fromEntries(Object.entries(src).map(([k, fs]) => [k, make(fs)]));
    // 能后台编译就等它编完再问结果：当场问会把主线程堵到编完为止
    if (par) for (let i = 0; i < 200 && !gl.isContextLost() && !Object.values(P).every((p) => gl.getProgramParameter(p, par.COMPLETION_STATUS_KHR)); i++) await new Promise((r) => setTimeout(r, 16));
    this.prog = {};
    for (const [k, p] of Object.entries(P)) {
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('着色器 ' + k + ' 编译失败：' + (gl.getProgramInfoLog(p) || ''));   // i18n-ignore 只进控制台
      this.prog[k] = { p, u: gl.getUniformLocation(p, 'u'), h: gl.getUniformLocation(p, 'uH') };
      gl.useProgram(p); gl.uniform1i(gl.getUniformLocation(p, 'bg'), 0);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
  }
  // 用之前试画一遍：有的驱动不报错、却什么也没画进金字塔（安卓原生那边实测遇到过），玻璃会是一块黑。
  // 四角四色的小图走完整条路（上传 → 建金字塔 → 取模糊级），读四个点，颜色和上下左右都要对得上
  _prove() {
    const t = document.createElement('canvas'), g = t.getContext('2d'), N = 64, WANT = [['#c82828', 0, 0], ['#2828c8', 1, 0], ['#28c828', 0, 1], ['#c8c8c8', 1, 1]];
    t.width = t.height = N;
    for (const [c, x, y] of WANT) { g.fillStyle = c; g.fillRect((x * N) / 2, (y * N) / 2, N / 2, N / 2); }
    const ok = () => {
      this.wall(t, N, N, [1, 1, 0, 0]); this.build(N, N, { from: 1, a: 0 });
      this._begin('drop', new Float32Array([N, N, 2, 1, 0, 0, 0, 0]), N, N);
      const gl = this.gl, px = new Uint8Array(4);
      return gl.getError() === gl.NO_ERROR && WANT.every(([c, x, y]) => {
        gl.readPixels(x ? N - 9 : 8, y ? 8 : N - 9, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px[3] === 255 && [1, 3, 5].every((k, i) => Math.abs(parseInt(c.slice(k, k + 2), 16) - px[i]) < 26);
      });
    };
    if (!ok()) { this._drop(); this.fmt = this.gl.RGBA8; if (!ok()) throw new Error('模糊金字塔画不进去'); }   // i18n-ignore 只进控制台
    this._drop(); this.src = null; this.key = ''; this.gen = 0;
  }
  configure(canvas) { return canvas.getContext('2d'); }
  /** 收下一帧壁纸（画布 / 图）。动态壁纸要在它画完的同一个任务里调。map：视口 0..1 → 来源 uv 的 [缩放 x, y, 平移 x, y] */
  wall(source, w, h, map) {
    const gl = this.gl, k = Math.min(1, Math.max((SRC_MAX * innerWidth) / (w * Math.abs(map[0])), (SRC_MAX * innerHeight) / (h * Math.abs(map[1]))));
    let from = source;
    if (k < 0.95) {
      const W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(h * k));
      const c = (this.small ||= document.createElement('canvas')), g = (this.smallG ||= c.getContext('2d', { alpha: false }));
      if (c.width !== W) c.width = W;
      if (c.height !== H) c.height = H;
      g.imageSmoothingQuality = 'medium';
      g.drawImage(source, 0, 0, W, H);
      from = c; w = W; h = H;
    }
    if (!this.tex) { this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex); this._linear(gl.LINEAR); } else gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
    this.src = { width: w, height: h };
    this.map = map;
    this.stale = true;
  }
  remap(map) { if (this.map && map.some((v, i) => Math.abs(v - this.map[i]) > 1e-5)) { this.map = map; this.stale = true; } }
  /** 要用到金字塔之前调：壁纸、视口、暗角都没变就什么都不做。返回版本号 */
  build(vw, vh, veil) {
    if (!this.src) return 0;
    const key = `${vw}x${vh}|${veil.from}|${veil.a}`;
    if (!this.stale && this.key === key) return this.gen;
    const { q, w: W, h: H } = pyramidSize(vw, vh), gl = this.gl;
    if (!this.pyr || this.pyr.w !== W || this.pyr.h !== H) { this._drop(); this._pyramid(W, H, q); }
    this.stale = false; this.key = key;
    const P = this.pyr, u = new Float32Array(12);
    gl.disable(gl.BLEND);
    gl.useProgram(this.prog.down.p);
    for (let i = 0; i < LEVELS; i++) {
      const w = Math.max(1, W >> i), h = Math.max(1, H >> i);
      gl.bindFramebuffer(gl.FRAMEBUFFER, P.fbo[i]);
      gl.viewport(0, 0, w, h);
      gl.bindTexture(gl.TEXTURE_2D, i ? P.tex : this.tex);
      if (i) this._levels(i - 1, i - 1, gl.LINEAR);          // 读上一级、写这一级：可读的范围限在上一级，不和正在写的打架
      u.set(i ? [1, 1, 0, 0] : this.map); u.set([veil.from, veil.a, i ? 0 : 1, 0, w, h, 0, 0], 4);
      gl.uniform4fv(this.prog.down.u, u);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindTexture(gl.TEXTURE_2D, P.tex);
    this._levels(0, LEVELS - 1, gl.LINEAR_MIPMAP_LINEAR);
    return ++this.gen;
  }
  get q() { return this.pyr?.q || 1; }
  _pyramid(w, h, q) {
    const gl = this.gl, tex = gl.createTexture(), fbo = [];
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, LEVELS, this.fmt, w, h);
    this._linear(gl.LINEAR);
    for (let i = 0; i < LEVELS; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, (fbo[i] = gl.createFramebuffer()));
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, i);
    }
    this.pyr = { tex, fbo, w, h, q };
  }
  _drop() {
    if (!this.pyr) return;
    for (const f of this.pyr.fbo) this.gl.deleteFramebuffer(f);
    this.gl.deleteTexture(this.pyr.tex);
    this.pyr = null; this.stale = true;
  }
  _linear(min) {
    const gl = this.gl, T = gl.TEXTURE_2D;
    gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(T, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(T, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(T, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  _levels(min, max, filter) {
    const gl = this.gl, T = gl.TEXTURE_2D;
    gl.texParameteri(T, gl.TEXTURE_BASE_LEVEL, min); gl.texParameteri(T, gl.TEXTURE_MAX_LEVEL, max); gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, filter);
  }
  /** 在离屏画布左下角 w × h 的一片上画 */
  _begin(name, data, w, h) {
    const gl = this.gl, c = this.cv, P = this.prog[name];
    // 只长不缩：各块大小不同，按每块的尺寸重建画布太折腾
    if (c.width < w) c.width = w;
    if (c.height < h) c.height = h;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, this.pyr.tex);
    gl.useProgram(P.p);
    gl.uniform4fv(P.u, data);
    if (P.h) gl.uniform1f(P.h, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  _show(it, w, h) {
    const g = it.ctx;
    g.globalCompositeOperation = 'copy';
    g.drawImage(this.cv, 0, this.cv.height - h, w, h, 0, 0, w, h);
    this.draws++;
  }
  /** 画一块：it = { ctx（2D）, … }；vs：几份 { 字段名: [4 个数] } */
  card(it, ...vs) {
    if (!it.ctx) return;
    for (const v of vs) for (const k in v) this.data.set(v[k], this.at[k]);
    const { width: w, height: h } = it.ctx.canvas;
    this._begin('card', this.data, w, h);
    this._show(it, w, h);
  }
  drop(it, w, h, sigma) {
    if (!it.ctx) return;
    this._begin('drop', new Float32Array([w, h, lodOf(sigma, this.q), 1, 0, 0, 0, 0]), w, h);
    this._show(it, w, h);
  }
  /** 不用了：上下文当场交还（浏览器同时只给十来个，等垃圾回收不知要多久） */
  destroy() {
    this.gone = true;
    this.src = this.pyr = null;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.cv.width = this.cv.height = 1;
    if (this.small) this.small.width = this.small.height = 1;
  }
}
