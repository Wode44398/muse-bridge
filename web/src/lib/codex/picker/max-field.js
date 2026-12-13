// Ultra / Persistent 填充里那片缓缓流动的紫蓝色场：12 个高斯色团各自绕圈、按距离加权混色，再加一点颗粒。
// 着色器与配色照官方 Codex 桌面版（ModelPickerPowerSliderMaxFill）。画出来的只当亮度用——外层用 luminosity
// 混合，色相取底下那层渐变，所以同一片场在 Ultra 下是蓝紫、Persistent 下是深紫。
// 所有实例共用一个时间原点：Ultra 拉进 Persistent 时两个 canvas 交接，场的图案接得上、不跳。

const T0 = typeof performance !== 'undefined' ? performance.now() : 0;

const VERT = `
attribute vec2 aPosition;
varying vec2 vUv;
void main() {
  vUv = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform float uTime;
uniform float uLuminanceOffset;
uniform vec2 uResolution;

const vec3 COLOR_1 = vec3(0.592, 0.388, 0.945);
const vec3 COLOR_2 = vec3(0.831, 0.710, 0.953);
const vec3 COLOR_3 = vec3(0.286, 0.000, 0.404);
const vec3 COLOR_4 = vec3(0.145, 0.055, 0.478);
const vec3 COLOR_5 = vec3(0.592, 0.000, 0.996);
const vec3 COLOR_6 = vec3(0.780, 0.459, 0.914);
const vec3 COLOR_7 = vec3(0.725, 0.576, 1.000);
const vec3 COLOR_8 = vec3(0.400, 0.212, 0.820);
const vec3 COLOR_9 = vec3(0.882, 0.690, 1.000);
const vec3 COLOR_10 = vec3(0.498, 0.345, 0.957);
const vec3 COLOR_11 = vec3(0.659, 0.275, 0.910);
const vec3 COLOR_12 = vec3(0.212, 0.063, 0.400);

float grain(vec2 uv) {
  vec2 grainUv = uv * uResolution * 0.5;
  return fract(sin(dot(grainUv + uTime, vec2(12.9898, 78.233))) * 43758.5453) * 2.0 - 1.0;
}

float fieldWeight(vec2 point, vec2 center) {
  return exp(-dot(point - center, point - center) * 12.0);
}

vec3 fieldColor(vec2 rawUv) {
  const float speed = 1.25;
  vec2 uv = vec2(rawUv.x, 0.40 + rawUv.y * 0.18);
  vec2 spatialScale = vec2(1.55, 1.0);
  vec2 point = uv * spatialScale;
  vec2 center1 = vec2(0.18 + sin(uTime * speed * 0.42) * 0.18, 0.36 + cos(uTime * speed * 0.50) * 0.42) * spatialScale;
  vec2 center2 = vec2(0.34 + cos(uTime * speed * 0.62) * 0.24, 0.62 + sin(uTime * speed * 0.47) * 0.38) * spatialScale;
  vec2 center3 = vec2(0.52 + sin(uTime * speed * 0.38) * 0.28, 0.30 + cos(uTime * speed * 0.58) * 0.36) * spatialScale;
  vec2 center4 = vec2(0.70 + cos(uTime * speed * 0.54) * 0.24, 0.68 + sin(uTime * speed * 0.41) * 0.36) * spatialScale;
  vec2 center5 = vec2(0.88 + sin(uTime * speed * 0.74) * 0.16, 0.36 + cos(uTime * speed * 0.64) * 0.40) * spatialScale;
  vec2 center6 = vec2(0.12 + cos(uTime * speed * 0.48) * 0.20, 0.72 + sin(uTime * speed * 0.70) * 0.30) * spatialScale;
  vec2 center7 = vec2(0.30 + sin(uTime * speed * 0.58) * 0.22, 0.44 + cos(uTime * speed * 0.52) * 0.42) * spatialScale;
  vec2 center8 = vec2(0.46 + cos(uTime * speed * 0.68) * 0.26, 0.72 + sin(uTime * speed * 0.56) * 0.32) * spatialScale;
  vec2 center9 = vec2(0.60 + sin(uTime * speed * 0.44) * 0.28, 0.26 + cos(uTime * speed * 0.60) * 0.38) * spatialScale;
  vec2 center10 = vec2(0.76 + cos(uTime * speed * 0.50) * 0.22, 0.54 + sin(uTime * speed * 0.66) * 0.40) * spatialScale;
  vec2 center11 = vec2(0.92 + sin(uTime * speed * 0.70) * 0.15, 0.66 + cos(uTime * speed * 0.46) * 0.30) * spatialScale;
  vec2 center12 = vec2(0.06 + cos(uTime * speed * 0.40) * 0.14, 0.32 + sin(uTime * speed * 0.60) * 0.40) * spatialScale;
  float weight1 = fieldWeight(point, center1) * (0.7 + 0.3 * sin(uTime * 0.91));
  float weight2 = fieldWeight(point, center2) * (0.7 + 0.3 * cos(uTime * 1.07));
  float weight3 = fieldWeight(point, center3) * (0.7 + 0.3 * sin(uTime * 0.76));
  float weight4 = fieldWeight(point, center4) * (0.7 + 0.3 * cos(uTime * 1.18));
  float weight5 = fieldWeight(point, center5) * (0.7 + 0.3 * sin(uTime * 1.03));
  float weight6 = fieldWeight(point, center6) * (0.7 + 0.3 * cos(uTime * 0.83));
  float weight7 = fieldWeight(point, center7) * (0.7 + 0.3 * sin(uTime * 1.24));
  float weight8 = fieldWeight(point, center8) * (0.7 + 0.3 * cos(uTime * 0.96));
  float weight9 = fieldWeight(point, center9) * (0.7 + 0.3 * sin(uTime * 1.11));
  float weight10 = fieldWeight(point, center10) * (0.7 + 0.3 * cos(uTime * 0.72));
  float weight11 = fieldWeight(point, center11) * (0.7 + 0.3 * sin(uTime * 1.29));
  float weight12 = fieldWeight(point, center12) * (0.7 + 0.3 * cos(uTime * 0.88));
  float totalWeight = max(
    weight1 + weight2 + weight3 + weight4 + weight5 + weight6 +
      weight7 + weight8 + weight9 + weight10 + weight11 + weight12,
    0.0001
  );
  vec3 color = (
    COLOR_1 * weight1 + COLOR_2 * weight2 + COLOR_3 * weight3 +
    COLOR_4 * weight4 + COLOR_5 * weight5 + COLOR_6 * weight6 +
    COLOR_7 * weight7 + COLOR_8 * weight8 + COLOR_9 * weight9 +
    COLOR_10 * weight10 + COLOR_11 * weight11 + COLOR_12 * weight12
  ) / totalWeight;
  color = mix(COLOR_4, color, 0.96);
  return pow(clamp(color, vec3(0.0), vec3(1.0)), vec3(0.9));
}

void main() {
  vec3 color = fieldColor(vUv);
  color += grain(vUv) * 0.012;
  color.r += sin(uTime * 0.5) * 0.02;
  color.g += cos(uTime * 0.7) * 0.02;
  color.b += sin(uTime * 0.6) * 0.02;
  color = pow(color, vec3(0.92));
  gl_FragColor = vec4(color + uLuminanceOffset, 1.0);
}`;

const QUAD = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);

function shader(gl, type, src) {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s;
  gl.deleteShader(s);
  return null;
}

/**
 * 在 canvas 上跑这片场。lum() 每帧取亮度偏移（Persistent 着色时压暗）；still = 减少动态效果，只画一帧不动的。
 * 返回 { redraw, destroy }；没有 WebGL 时返回 null（底下的渐变照样在，只是不流动）。
 */
export function mountField(canvas, { lum = null, still = false } = {}) {
  if (typeof WebGLRenderingContext === 'undefined' || typeof ResizeObserver === 'undefined' || !canvas) return null;
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, powerPreference: 'high-performance', stencil: false });
  if (!gl) return null;
  const vs = shader(gl, gl.VERTEX_SHADER, VERT);
  const fs = shader(gl, gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl.deleteProgram(prog); return null; }
  const buf = gl.createBuffer();
  const aPos = gl.getAttribLocation(prog, 'aPosition');
  const uRes = gl.getUniformLocation(prog, 'uResolution');
  const uTime = gl.getUniformLocation(prog, 'uTime');
  const uLum = gl.getUniformLocation(prog, 'uLuminanceOffset');
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  let raf = 0;
  let dead = false;
  const time = () => (still ? 0 : (performance.now() - T0) / 1000);
  const draw = () => {
    if (dead) return;
    gl.uniform1f(uLum, lum ? lum() : 0);
    gl.uniform1f(uTime, time());
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvas.getBoundingClientRect();
    const w = Math.max(Math.round(width), 1);
    const h = Math.max(Math.round(height), 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uRes, w, h);
    draw();
  };
  const loop = () => { raf = 0; draw(); raf = requestAnimationFrame(loop); };
  const ro = new ResizeObserver(resize);
  resize();
  ro.observe(canvas);
  if (!still) raf = requestAnimationFrame(loop);
  return {
    redraw: draw,
    destroy() {
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      // 弹层每开一次都新建上下文：不主动释放会攒到浏览器的上限（约 16 个）后把最老的挤掉
      try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
    },
  };
}
