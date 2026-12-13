// Figma「Clear Glass」WebGPU 移植：着色器与管线状态全部来自 figma-shaders.js（Figma 运行时原件），
// 本文件只做胶水——uniform 打包、管线/绑定组创建、纹理调度，以及 loop-Blinn 需要的 CPU 端路径三角化。
// 绘制顺序逐条对照截获的 Figma 指令流（见 README.md「渲染序列」）。
import { FIGMA_SHADERS, FIGMA_PIPELINES } from './figma-shaders.js';

// ---------- WGSL UniformBlock 布局（uniform 地址空间规则） ----------
const TYPES = {
  f32: [4, 4, 'f', 1], i32: [4, 4, 'i', 1], u32: [4, 4, 'u', 1],
  'vec2<f32>': [8, 8, 'f', 2], 'vec3<f32>': [12, 16, 'f', 3], 'vec4<f32>': [16, 16, 'f', 4],
  'mat3x3<f32>': [48, 16, 'm3', 9],
};
function parseUniformBlock(code) {
  const m = code.match(/struct UniformBlock\{([^}]*)\}/);
  if (!m) return null;
  const fields = {};
  let off = 0;
  for (const part of m[1].split(/,(?![^<]*>)/)) {
    const mm = part.trim().match(/^(\w+):(.+)$/);
    if (!mm) continue;
    const [size, align, kind, n] = TYPES[mm[2].trim()];
    off = Math.ceil(off / align) * align;
    fields[mm[1]] = { off, kind, n };
    off += size;
  }
  return { fields, size: Math.ceil(off / 16) * 16 };
}
function packUniforms(layout, values, dv, base) {
  for (const [name, v] of Object.entries(values)) {
    const f = layout.fields[name];
    if (!f) throw new Error('UniformBlock 无字段 ' + name);   // i18n-ignore 内部错误，调用方只打日志
    const p = base + f.off;
    if (f.kind === 'm3') {
      // mat3x3 按列存，每列 16 字节对齐；v 为 [[c0],[c1],[c2]]
      for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) dv.setFloat32(p + c * 16 + r * 4, v[c][r], true);
    } else if (f.n === 1) {
      if (f.kind === 'i') dv.setInt32(p, v, true); else if (f.kind === 'u') dv.setUint32(p, v, true); else dv.setFloat32(p, v, true);
    } else {
      for (let k = 0; k < f.n; k++) dv.setFloat32(p + k * 4, v[k], true);
    }
  }
}
function parseBindings(code) {
  // 返回 {group: {binding: 'uniform'|'texture'|'sampler'}}
  const out = {};
  const re = /@group\((\d+)\)@binding\((\d+)\)var(<uniform>)?\s*\w+:([\w<>]+)/g;
  let m;
  while ((m = re.exec(code))) {
    const g = +m[1], b = +m[2];
    (out[g] ||= {})[b] = m[3] ? 'uniform' : /^texture/.test(m[4]) ? 'texture' : 'sampler';
  }
  return out;
}

// Figma 内部 BlendMode 枚举（blendTileCustom 的 type_，已按着色器分支逐一核对）
export const BLEND = { NORMAL: 1, DARKEN: 2, MULTIPLY: 3, LINEAR_BURN: 4, COLOR_BURN: 5, LIGHTEN: 6, SCREEN: 7, LINEAR_DODGE: 8, COLOR_DODGE: 9, OVERLAY: 10, SOFT_LIGHT: 11, HARD_LIGHT: 12, DIFFERENCE: 13, EXCLUSION: 14, HUE: 15, SATURATION: 16, COLOR: 17, LUMINOSITY: 18 };

// ---------- Figma 平滑圆角路径（corner smoothing） ----------
// 与 glass 着色器的 cornerSmoothings 截断一致：smoothing ≤ min(w,h)/2 / r − 1
function cornerParams(r, smoothing, budget) {
  if (r <= 0) return null;
  r = Math.min(r, budget);
  const s = Math.max(0, Math.min(smoothing, budget / r - 1));
  const p = Math.min((1 + s) * r, budget);
  const rad = (d) => (d * Math.PI) / 180;
  const arcMeasure = 90 * (1 - s);
  const arc = Math.sin(rad(arcMeasure / 2)) * r * Math.SQRT2;
  const alpha = (90 - arcMeasure) / 2;
  const p34 = r * Math.tan(rad(alpha / 2));
  const beta = 45 * s;
  const c = p34 * Math.cos(rad(beta));
  const d = c * Math.tan(rad(beta));
  const b = (p - arc - c - d) / 3;
  const a = 2 * b;
  return { r, s, p, a, b, c, d, arc };
}
export function effectiveSmoothing(w, h, r, smoothing) {
  const budget = Math.min(w, h) / 2;
  const rr = Math.min(r, budget);
  return rr > 0 ? Math.max(0, Math.min(smoothing, budget / rr - 1)) : 0;
}
// 生成闭合多边形（节点坐标，y 向下），曲线按 px 容差细分
function squirclePolygon(x, y, w, h, r, smoothing, segs = 24) {
  const pts = [];
  const cp = cornerParams(r, smoothing, Math.min(w, h) / 2);
  let cx = 0, cy = 0;
  const move = (px, py) => { cx = px; cy = py; pts.push([x + cx, y + cy]); };
  const line = (px, py) => move(px, py);
  const cubic = (x1, y1, x2, y2, x3, y3) => { // 相对坐标
    const sx = cx, sy = cy;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs, u = 1 - t;
      const bx = u * u * u * sx + 3 * u * u * t * (sx + x1) + 3 * u * t * t * (sx + x2) + t * t * t * (sx + x3);
      const by = u * u * u * sy + 3 * u * u * t * (sy + y1) + 3 * u * t * t * (sy + y2) + t * t * t * (sy + y3);
      pts.push([x + bx, y + by]);
    }
    cx = sx + x3; cy = sy + y3;
  };
  const arcTo = (ox, oy, dx, dy) => { // 圆心(ox,oy) 顺时针到相对终点
    const ex = cx + dx, ey = cy + dy;
    let a0 = Math.atan2(cy - oy, cx - ox), a1 = Math.atan2(ey - oy, ex - ox);
    while (a1 < a0) a1 += Math.PI * 2;
    const rr = Math.hypot(cx - ox, cy - oy);
    for (let i = 1; i <= segs; i++) { const t = a0 + ((a1 - a0) * i) / segs; pts.push([x + ox + rr * Math.cos(t), y + oy + rr * Math.sin(t)]); }
    cx = ex; cy = ey;
  };
  if (!cp) { move(0, 0); line(w, 0); line(w, h); line(0, h); return pts; }
  const { r: R, p, a, b, c, d, arc } = cp;
  move(w - p, 0);
  cubic(a, 0, a + b, 0, a + b + c, d); arcTo(w - R, R, arc, arc); cubic(d, c, d, b + c, d, a + b + c);
  line(w, h - p);
  cubic(0, a, 0, a + b, -d, a + b + c); arcTo(w - R, h - R, -arc, arc); cubic(-c, d, -(b + c), d, -(a + b + c), d);
  line(p, h);
  cubic(-a, 0, -(a + b), 0, -(a + b + c), -d); arcTo(R, h - R, -arc, -arc); cubic(-d, -c, -d, -(b + c), -d, -(a + b + c));
  line(0, p);
  cubic(0, -a, 0, -(a + b), d, -(a + b + c)); arcTo(R, R, arc, -arc); cubic(c, -d, b + c, -d, a + b + c, -d);
  return pts;
}
// 形状 = 节点矩形按 spread 外扩（半径同步 +spread）、再平移 offset
function shapeFor(node, spread = 0, dx = 0, dy = 0) {
  const r = node.radius > 0 ? Math.max(0, node.radius + spread) : 0;
  return { x: -spread + dx, y: -spread + dy, w: node.w + spread * 2, h: node.h + spread * 2, r, smoothing: node.smoothing };
}

// ---------- 渲染器 ----------
const QUAD = [0, 0, 1, 0, 0, 1, 1, 1];
export class FigmaGlassRenderer {
  static async create(canvas, opts = {}) {
    if (!navigator.gpu) throw new Error('此浏览器不支持 WebGPU');   // i18n-ignore 同上
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    const r = new FigmaGlassRenderer(device, canvas, opts);
    return r;
  }
  constructor(device, canvas, opts) {
    this.device = device;
    this.canvas = canvas;
    this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    if (canvas) {
      this.ctx = canvas.getContext('webgpu');
      this.ctx.configure({ device, format: this.canvasFormat, alphaMode: 'premultiplied' });
    }
    this.samplers = {
      linear: device.createSampler({ label: 'LinearClampSampler', magFilter: 'linear', minFilter: 'linear' }),
      nearest: device.createSampler({ label: 'NearestClampSampler', magFilter: 'nearest', minFilter: 'nearest' }),
    };
    // 顶点：瓦片四边形（stride 20：pos.xy + 占位 klm），copyTile 用 stride 8
    const q20 = new Float32Array(20);
    for (let i = 0; i < 4; i++) q20.set([QUAD[i * 2], QUAD[i * 2 + 1], 0, 0, 0], i * 5);
    this.quad20 = this.buffer(q20, GPUBufferUsage.VERTEX);
    this.quad8 = this.buffer(new Float32Array(QUAD), GPUBufferUsage.VERTEX);
    this.dummy = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.layouts = {};
    this.bindInfo = {};
    for (const [name, sh] of Object.entries(FIGMA_SHADERS)) {
      this.layouts[name] = parseUniformBlock(sh.fragment) || parseUniformBlock(sh.vertex);
      const bv = parseBindings(sh.vertex), bf = parseBindings(sh.fragment);
      this.bindInfo[name] = { 0: { ...(bv[0] || {}), ...(bf[0] || {}) }, 1: { ...(bv[1] || {}), ...(bf[1] || {}) } };
    }
    this.modules = {};
    this.pipelines = {};
    this.texPool = new Map();
    // 跨帧缓存（只缓存与背景无关、逐帧算出来也一模一样的东西，画面逐像素不变）：
    // 形状顶点、绑定组与纹理视图、常驻 uniform 缓冲，以及每种尺寸一套「静态图层」（形状遮罩、投影、内阴影）。
    // 逐帧壁纸下每块玻璃每帧原来要重新三角化十来次形状、建约 80 个绑定组、跑四遍「填形状→两次模糊→放大」，
    // 而这些只取决于玻璃的尺寸与参数。localStorage bridge-perf-legacy=1 退回逐帧全量重算（A/B 对照用）。
    let legacy = false;
    try { legacy = globalThis.localStorage?.getItem('bridge-perf-legacy') === '1'; } catch {}
    this.cacheStatic = opts.cacheStatic ?? !legacy;
    // 中间纹理按尺寸留几套、静态图层留几套。缺省照旧（主页 Dock / 胶囊同时只有两三种尺寸）；
    // 协作通知块（components/collab/glass）十来块、好几种尺寸共用一个实例，要留多一些，否则互相挤掉、每画一块全部重建
    this.maxSizes = opts.maxSizes ?? 3;
    this.maxStatic = opts.maxStatic ?? 4;
    // 填充层（非 NORMAL 的那几张）也进静态图层缓存：每帧省下一到两个整块的模板填充步骤，代价是每套尺寸多两张瓦片大小的纹理。
    // 主页 / 桌面 Dock 同时只有两三种尺寸，开；协作通知块一个实例要留十几种尺寸，缺省不开
    this.cacheFills = !!opts.cacheFills;
    this._vb = new Map();          // 形状 → 顶点缓冲（LRU）
    this._bg = new Map();          // 绑定组（LRU）
    this._views = new WeakMap();   // 纹理 → 视图
    this._ids = new WeakMap();     // GPU 对象 → 编号（绑定组缓存的键）
    this._nextId = 1;
    this._static = new Map();      // 静态图层（LRU，每项一组专用纹理）
    this._ubuf = null; this._ubufSize = 0; this._ubufGen = 0;
    this._uBytes = null; this._uUsed = 0;
  }
  oid(o) { let id = this._ids.get(o); if (!id) { id = this._nextId++; this._ids.set(o, id); } return id; }
  view(t) {
    if (!this.cacheStatic) return t.createView();
    let v = this._views.get(t);
    if (!v) { v = t.createView(); this._views.set(t, v); }
    return v;
  }
  lruGet(map, k) { const v = map.get(k); if (v !== undefined) { map.delete(k); map.set(k, v); } return v; }
  lruSet(map, k, v, cap, drop) {
    map.set(k, v);
    while (map.size > cap) { const [k0, v0] = map.entries().next().value; map.delete(k0); drop?.(v0); }
  }
  buffer(data, usage) {
    const b = this.device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(b, 0, data);
    return b;
  }
  module(name, stage) {
    const k = name + '.' + stage;
    return (this.modules[k] ||= this.device.createShaderModule({ label: name, code: FIGMA_SHADERS[name][stage] }));
  }
  bgl(name, group) {
    const info = this.bindInfo[name][group];
    const entries = Object.entries(info).map(([b, kind]) => ({
      binding: +b,
      visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
      ...(kind === 'uniform' ? { buffer: { type: 'uniform' } } : kind === 'texture' ? { texture: { sampleType: 'float' } } : { sampler: { type: 'filtering' } }),
    }));
    return this.device.createBindGroupLayout({ entries });
  }
  // key = 'shader/BLEND'；override 用于本移植自己加的变体（最终上屏的格式与混合）
  pipeline(key, override) {
    const pk = key + (override ? JSON.stringify(override) : '');
    if (this.pipelines[pk]) return this.pipelines[pk];
    const base = FIGMA_PIPELINES[key] || FIGMA_PIPELINES[override && override.from];
    if (!base) throw new Error('没有管线变体 ' + key);   // i18n-ignore 同上
    const name = base.shader;
    const g0 = this.bgl(name, 0), g1 = Object.keys(this.bindInfo[name][1]).length ? this.bgl(name, 1) : null;
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: g1 ? [g0, g1] : [g0] });
    const desc = {
      label: key,
      layout,
      vertex: { module: this.module(name, 'vertex'), entryPoint: 'main', buffers: base.buffers },
      fragment: {
        module: this.module(name, 'fragment'), entryPoint: 'main',
        targets: [{ format: (override && override.format) || base.format, blend: (override && override.blend) || base.colorBlend, writeMask: base.writeMask }],
      },
      primitive: base.primitive,
    };
    if (base.depthStencil && !(override && override.noStencil)) desc.depthStencil = base.depthStencil;
    // copyTile 原件不带模板；给它挂上与其余瓦片管线同样的「恒通过、不写」模板状态，才能和它们并进同一个渲染步骤（见 endFrame）。
    // 这个状态对颜色输出没有任何影响
    else if (override && override.stencil) desc.depthStencil = FIGMA_PIPELINES['blendTileSimple/COPY'].depthStencil;
    const p = { gpu: this.device.createRenderPipeline(desc), g0, g1, name, stencil: !!desc.depthStencil, pk };
    this.pipelines[pk] = p;
    return p;
  }

  // ---- 纹理池（同尺寸 rgba8unorm 中间纹理，全部与瓦片同大小，和 Figma 一样） ----
  // 按尺寸分组存、最多留 3 种尺寸（最久没用的整组销毁）：手机主页一个渲染器轮流画入口方块和
  // 右上胶囊两种尺寸，不必每画一块就把另一种的整套纹理重建；桌面 Dock 拖窗口时尺寸一直在变，
  // 旧尺寸照样很快被挤掉，不会越攒越多。
  sizeKey() {
    const sk = this.PW + 'x' + this.PH;
    const order = (this._sizes ||= []);
    const i = order.indexOf(sk);
    if (i !== order.length - 1) {
      if (i >= 0) order.splice(i, 1);
      order.push(sk);
      while (order.length > this.maxSizes) {
        const old = order.shift();
        for (const [k, t] of this.texPool) if (k.endsWith('@' + old)) { t.destroy(); this.texPool.delete(k); }
      }
    }
    return sk;
  }
  tex(tag) {
    const k = tag + '@' + this.sizeKey();
    let t = this.texPool.get(k);
    if (!t) {
      t = this.device.createTexture({
        label: tag, size: [this.PW, this.PH], format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
      });
      this.texPool.set(k, t);
    }
    return t;
  }
  stencilTex() {
    const k = 'stencil@' + this.sizeKey();
    let t = this.texPool.get(k);
    if (!t) {
      t = this.device.createTexture({ size: [this.PW, this.PH], format: 'stencil8', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      this.texPool.set(k, t);
    }
    return t;
  }
  // 多块画布共用一个设备：各配一个上屏 context，render() 经 context 参数指定画到哪块
  configure(canvas) {
    const ctx = canvas.getContext('webgpu');
    ctx.configure({ device: this.device, format: this.canvasFormat, alphaMode: 'premultiplied' });
    return ctx;
  }

  // ---- 一帧的指令录制 ----
  beginFrame() {
    this.enc = this.device.createCommandEncoder();
    if (this.cacheStatic) {
      if (!this._uBytes) { this._uBytes = new ArrayBuffer(256 * 512); this._uDV = new DataView(this._uBytes); }
      else if (this._uUsed) new Uint8Array(this._uBytes, 0, this._uUsed).fill(0);
      this.uniformBytes = this._uBytes; this.uniformDV = this._uDV;
    } else {
      this.uniformBytes = new ArrayBuffer(256 * 512);
      this.uniformDV = new DataView(this.uniformBytes);
    }
    this.uniformSlot = 0;
    this.pendingDraws = [];
  }
  slot(name, values) {
    const layout = this.layouts[name];
    const base = this.uniformSlot * 256;
    if (base + 256 > this.uniformBytes.byteLength) throw new Error('uniform 槽位不足');   // i18n-ignore 同上
    packUniforms(layout, values, this.uniformDV, base);
    this.uniformSlot++;
    return { offset: base, size: layout.size };
  }
  // pass(target, load, draws[])；draw = {key, override, u, tex:[t0,t1,t2], samplers:[...], vb, count}
  pass(target, load, draws, clear = [0, 0, 0, 0]) {
    this.pendingDraws.push({ target, load, draws, clear });
  }
  // 同一块常驻缓冲被每块玻璃轮流 writeBuffer→submit：队列按序执行，后一次写入排在前一次提交之后，互不覆盖
  uniformBuffer(need) {
    if (!this._ubuf || this._ubufSize < need) {
      this._ubuf?.destroy();
      this._ubufSize = Math.max(need, this._ubufSize * 2, 256 * 64);
      this._ubuf = this.device.createBuffer({ size: this._ubufSize, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this._ubufGen++;
    }
    return this._ubuf;
  }
  bindGroup(key, make) {
    let g = this.lruGet(this._bg, key);
    if (!g) { g = make(); this.lruSet(this._bg, key, g, 1024); }
    return g;
  }
  // 相邻两步画到同一张纹理、后一步接着画（load）而且不读这张纹理时，并成一个渲染步骤：绘制的先后、混合、输入都不变，
  // 结果逐像素相同（同一步里的中间结果和分步存回纹理一样按目标格式量化）。手机 GPU 是分块渲染，每多一个步骤就要把整张
  // 瓦片从显存读进片上、再写回去一遍，一块玻璃每帧原来十几步，带宽和驱动开销都按步数算。
  // 模板：瓦片管线都是「恒通过、不写」，模板填充的覆盖那一步会把自己写过的模板清回 0，所以合并后模板只在开头清一次也一样；
  // 一个步骤里的管线要么都带模板、要么都不带（不带的 copyTile 不能和带的并），按这个分组
  mergedPasses() {
    const out = [];
    const stencilOf = (p) => (p.draws.length ? p.draws.some((d) => this.pipeline(d.key, d.override).stencil) : null);
    for (const p of this.pendingDraws) {
      const prev = out[out.length - 1];
      if (prev && p.load && prev.target === p.target && !p.draws.some((d) => d.tex && d.tex.includes(p.target))) {
        const a = stencilOf(prev), b = stencilOf(p);
        if (a === null || b === null || a === b) { prev.draws.push(...p.draws); continue; }
      }
      out.push({ target: p.target, load: p.load, clear: p.clear, draws: p.draws.slice() });
    }
    return out;
  }
  endFrame() {
    const dev = this.device;
    const need = Math.max(256, this.uniformSlot * 256);
    const cache = this.cacheStatic;
    const ubuf = cache ? this.uniformBuffer(need) : dev.createBuffer({ size: need, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(ubuf, 0, this.uniformBytes, 0, need);
    if (cache) this._uUsed = need;
    for (const p of this.mergedPasses()) {
      const view = cache ? this.view(p.target) : p.target.createView();
      const needStencil = p.draws.some((d) => this.pipeline(d.key, d.override).stencil);
      const rp = this.enc.beginRenderPass({
        colorAttachments: [{ view, loadOp: p.load ? 'load' : 'clear', storeOp: 'store', clearValue: { r: p.clear[0], g: p.clear[1], b: p.clear[2], a: p.clear[3] } }],
        ...(needStencil ? { depthStencilAttachment: { view: this.stencilTex().createView(), stencilLoadOp: 'clear', stencilStoreOp: 'discard', stencilClearValue: 0 } } : {}),
      });
      for (const d of p.draws) {
        const pl = this.pipeline(d.key, d.override);
        rp.setPipeline(pl.gpu);
        const make0 = () => dev.createBindGroup({ layout: pl.g0, entries: [{ binding: 0, resource: { buffer: ubuf, offset: d.u.offset, size: d.u.size } }] });
        rp.setBindGroup(0, cache ? this.bindGroup(`0|${pl.pk}|${this._ubufGen}|${d.u.offset}|${d.u.size}`, make0) : make0());
        if (pl.g1) {
          const info = this.bindInfo[pl.name][1];
          const res = Object.entries(info).map(([b, kind]) => {
            const i = Math.floor(+b / 2);
            return kind === 'texture' ? [+b, d.tex[i] || this.dummy, 1] : [+b, this.samplers[(d.samplers && d.samplers[i]) || 'nearest'], 0];
          });
          const make1 = () => dev.createBindGroup({ layout: pl.g1, entries: res.map(([b, r, isTex]) => ({ binding: b, resource: isTex ? this.view(r) : r })) });
          rp.setBindGroup(1, cache ? this.bindGroup(`1|${pl.pk}|${res.map((x) => this.oid(x[1])).join(',')}`, make1) : make1());
        }
        rp.setVertexBuffer(0, d.vb || (pl.name === 'copyTile' ? this.quad8 : this.quad20));
        rp.draw(d.count || 4);
      }
      rp.end();
    }
    dev.queue.submit([this.enc.finish()]);
    if (!cache) ubuf.destroy?.();
  }

  // ---- 坐标：节点坐标(单位) ↔ 瓦片 uv；ds = 以瓦片中心缩放的降采样比例（Figma 的 tileExpansionScale 语义） ----
  clipMatrix(ds = 1) {
    const { TW, TH, PL, PT } = this;
    const sx = (2 * ds) / TW, sy = (2 * ds) / TH;
    return { sx, sy, tx: ds * ((2 * PL) / TW - 1), ty: ds * ((2 * PT) / TH - 1) };
  }
  // loop-Blinn 两步填充：模板非零环绕 + cover（Figma 的 loopBlinnSolidPaint / solidColorPaintLoopBlinn 原件）
  fillPathDraws(shape, color, alpha, ds = 1) {
    const vk = this.cacheStatic ? [shape.x, shape.y, shape.w, shape.h, shape.r, shape.smoothing].join() : null;
    let hit = vk && this.lruGet(this._vb, vk);
    if (!hit) {
      const pts = squirclePolygon(shape.x, shape.y, shape.w, shape.h, shape.r, shape.smoothing);
      const verts = new Float32Array((pts.length - 2) * 3 * 5);
      let o = 0;
      for (let i = 1; i < pts.length - 1; i++) {
        for (const p of [pts[0], pts[i], pts[i + 1]]) { verts.set([p[0], p[1], 0, 1, 1], o); o += 5; } // klm=(0,1,1)：非曲线三角形，恒不丢弃
      }
      hit = { vb: this.buffer(verts, GPUBufferUsage.VERTEX), n: verts.length / 5 };
      if (vk) this.lruSet(this._vb, vk, hit, 256, (h) => h.vb.destroy());
      else this._frameBuffers.push(hit.vb);
    }
    const vb = hit.vb;
    const m = this.clipMatrix(ds);
    const pad = 1;
    const bx = shape.x - pad, by = shape.y - pad, bw = shape.w + pad * 2, bh = shape.h + pad * 2;
    const vt = [[m.sx, 0, 0], [0, m.sy, 0], [m.tx, m.ty, 1]];
    const ct = [[m.sx * bw, 0, 0], [0, m.sy * bh, 0], [m.sx * bx + m.tx, m.sy * by + m.ty, 1]];
    const u = { vertexTransform: vt, coverTransform: ct, color, alpha };
    return [
      { key: 'loopBlinnSolidPaint/KEEP', u: this.slot('loopBlinnSolidPaint', u), vb, count: hit.n },
      { key: 'solidColorPaintLoopBlinn/PREMULTIPLIED', u: this.slot('solidColorPaintLoopBlinn', u) },
    ];
  }
  fillPath(target, shape, color, alpha, ds = 1) { this.pass(target, false, this.fillPathDraws(shape, color, alpha, ds)); }
  blit(key, target, load, uniforms, tex, samplers) {
    const name = FIGMA_PIPELINES[key].shader;
    this.pass(target, load, [{ key, u: this.slot(name, uniforms), tex, samplers }]);
  }
  // 三角核分离模糊：count = 模糊半径(单位) × 模糊纹理上每单位像素数（与 Figma 截获值吻合）
  blurChain(src, blurRadius, ds, tmpA, tmpB) {
    const count = blurRadius * this.S * ds;
    this.blit('unclampedBlurTile/COPY', tmpA, false, { quad: [0, 0, 1, 1], blurDelta: [1 / this.PW, 0], count }, [src], ['linear']);
    this.blit('unclampedBlurTile/COPY', tmpB, false, { quad: [0, 0, 1, 1], blurDelta: [0, 1 / this.PH], count }, [tmpA], ['linear']);
    return tmpB;
  }
  chooseDs(blurRadius) { const c = blurRadius * this.S; return c > 32 ? 32 / c : 1; }
  centered(ds) { return [0.5 - ds / 2, 0.5 - ds / 2, 0.5 + ds / 2, 0.5 + ds / 2]; }
  // 形状 → 模糊 → 回放到全分辨率（投影 / 内阴影共用；Figma：loopBlinn@低分辨率 → blur×2 → upscaleTile）
  blurredShape(shape, color, alpha, blurRadius, out) {
    const ds = blurRadius > 0 ? this.chooseDs(blurRadius) : 1;
    const A = this.tex('sA');
    this.fillPath(A, shape, color, alpha, ds);
    if (blurRadius <= 0) return A;
    const B = this.blurChain(A, blurRadius, ds, this.tex('sB'), this.tex('sC'));
    this.blit('upscaleTile/PREMULTIPLIED', out, false, { quad: [0, 0, 1, 1], source: this.centered(ds), preserveOpaqueDitherAlpha: 1 }, [B], ['linear']);
    return out;
  }

  // ---------- 静态图层：只取决于玻璃尺寸与参数、与背景无关的中间结果，按尺寸缓存 ----------
  // 与逐帧路径完全同一串指令画出来（同样的着色器、同样的输入），只是画进专用纹理、下一帧直接用，所以逐像素相同。
  // 形状遮罩被每一步复用；投影与内阴影各要「填形状 → 两次模糊 → 放大」；内阴影还要再乘一次遮罩。
  // 填充层（LINEAR_DODGE / LUMINOSITY 那两张）只在 cacheFills 开着时缓存（见构造函数），否则照旧逐帧画，省显存。
  // edgeBleed > 0（由调用方用 CSS clip-path 裁回精准圆角时）：玻璃高光与内阴影的掩码外扩几像素，
  // 防止 1-bit 非抗锯齿模板边在双线性采样 / 合成器缩放时把外侧未打光的暗底色渗进弧边高光，
  // 形状内（sd ≤ 0）像素与原版逐像素一致；背景填充与投影仍用原形状，不改模糊采样结果。
  staticLayers(scene, node, main, fs, glassLayerOn, edgeBleed = 0) {
    const key = JSON.stringify([node.w, node.h, node.radius, node.smoothing, this.PL, this.PT, this.PR, this.PB, this.S, this.PW, this.PH, edgeBleed, fs.shadows, glassLayerOn ? scene.innerShadows : 0, this.cacheFills ? fs.fills : 0]);
    let e = this.lruGet(this._static, key);
    if (e) return e;
    const mk = (label) => this.device.createTexture({
      label, size: [this.PW, this.PH], format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });
    const black = [0, 0, 0, 1];
    e = { mask: mk('st-mask'), cmask: edgeBleed > 0 ? mk('st-cmask') : null, shadows: [], inner: [], fills: [] };
    this.fillPath(e.mask, main, black, 1);
    // 非 NORMAL 填充的那张「形状 × 颜色」图（逐帧路径画进 tex('paint')，见 render 第 2 步）；NORMAL 的直接画在瓦片上，不需要
    if (this.cacheFills) {
      for (const f of fs.fills) {
        if (f.blend === 'NORMAL') { e.fills.push(null); continue; }
        const T = mk('st-fill');
        this.fillPath(T, main, [f.color[0], f.color[1], f.color[2], 1], f.opacity);
        e.fills.push(T);
      }
    }
    if (e.cmask) this.fillPath(e.cmask, shapeFor(node, edgeBleed), black, 1);
    for (const s of fs.shadows) {
      const shp = shapeFor(node, s.spread, s.x, s.y);
      const col = [s.color[0], s.color[1], s.color[2], 1];
      const T = mk('st-shadow');
      if (s.radius > 0) this.blurredShape(shp, col, s.color[3], s.radius, T);
      else this.fillPath(T, shp, col, s.color[3]);
      e.shadows.push(T);
    }
    const innerMask = e.cmask || e.mask;
    for (const s of glassLayerOn ? scene.innerShadows : []) {
      const shp = shapeFor(node, -s.spread, s.x, s.y);
      const U = this.blurredShape(shp, black, 1, s.radius, this.tex('sU'));
      const I = mk('st-inner');
      const c = s.color;
      this.blit('maskInnerShadowTile/PREMULTIPLIED', I, false, { quad: [0, 0, 1, 1], color: [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]] }, [U, innerMask]);
      e.inner.push(I);
    }
    // 主页手机上同时只有两三种尺寸（入口方块、右上胶囊、入场鼓包时的低超采样），留 4 套够轮换
    this.lruSet(this._static, key, e, this.maxStatic, (o) => { o.mask.destroy(); o.cmask?.destroy(); o.shadows.forEach((t) => t.destroy()); o.inner.forEach((t) => t.destroy()); o.fills.forEach((t) => t?.destroy()); });
    return e;
  }

  // ---------- 场景：Figma「Clear Glass」组件（Fill + Shadow 层 + Glass Effect 层） ----------
  // scene = { node:{w,h,radius,smoothing}, margin, pad?, scale, background:{texture?}, fillShadow:{shadows[], fills[]}, glass:{...}, innerShadows[] }
  //   pad = { l, t, r, b }（可选）：瓦片四边各留多少（缺省四边都是 margin）。尺寸每帧在变的玻璃（协作详情卡的变形）
  //         用它把瓦片钉在一个固定大小里、形状在里面变——中间纹理、静态图层、上屏画布都不用每帧按新尺寸重建。
  //   cacheLayers = false：这一次不按尺寸缓存静态图层（形状每帧在变时，缓存只会每帧新建一套纹理），照逐帧路径画进共用纹理
  render(scene, { target, pageColor = [0, 0, 0, 0], present = true, context = this.ctx, edgeBleed = 0, cacheLayers = true } = {}) {
    const node = scene.node;
    this.M = scene.margin;
    const pad = scene.pad;
    this.PL = pad ? pad.l : this.M; this.PT = pad ? pad.t : this.M;
    this.PR = pad ? pad.r : this.M; this.PB = pad ? pad.b : this.M;
    this.TW = node.w + this.PL + this.PR;
    this.TH = node.h + this.PT + this.PB;
    this.S = scene.scale;
    this.PW = Math.round(this.TW * this.S);
    this.PH = Math.round(this.TH * this.S);
    this._frameBuffers = [];
    this.beginFrame();
    // 瓦片在两张纹理之间轮换：自定义混合（LUMINOSITY、LINEAR_BURN 等）要同时读「此刻的瓦片」和写新瓦片，
    // 原来是先整块拷一份再写回原纹理，现在直接读当前这张、写进另一张，再把两张对调——读到的像素一样，少一个整块的拷贝步骤
    let F = this.tex('F'), Falt = this.tex('orig');
    const swap = () => { const t = F; F = Falt; Falt = t; };
    const main = shapeFor(node);
    const black = [0, 0, 0, 1];

    const fs = scene.fillShadow && !scene.fillShadow.hidden ? scene.fillShadow : { shadows: [], fills: [] };
    const g = scene.glass;
    const glassLayerOn = g && !scene.glassHidden;
    const bleed = edgeBleed > 0 ? Math.min(edgeBleed, Math.max(0, Math.min(this.PL, this.PT, this.PR, this.PB) - 1)) : 0;
    const clipShape = bleed > 0 ? shapeFor(node, bleed) : main;
    const st = this.cacheStatic && cacheLayers ? this.staticLayers(scene, node, main, fs, glassLayerOn, bleed) : null;
    // 形状遮罩：有缓存直接用缓存那张；没有就本帧画一次、后面几处共用（原来每用一次重画一遍，内容完全相同）。
    // 在画瓦片之前先画好，瓦片上相邻的几步才并得成一步（见 endFrame）
    let mk = null, cmk = null;
    const maskTex = () => mk || (mk = st ? st.mask : (this.fillPath(this.tex('mask'), main, black, 1), this.tex('mask')));
    const clipMaskTex = () => {
      if (bleed <= 0) return maskTex();
      return cmk || (cmk = st ? st.cmask : (this.fillPath(this.tex('cmask'), clipShape, black, 1), this.tex('cmask')));
    };
    if (fs.shadows.length || glassLayerOn) maskTex();
    if (glassLayerOn) clipMaskTex();

    // 0) 瓦片起点：透明（画布页面色不参与混合，最后才合成）；若有背景图层则先画进来。
    //    background.quad（可选）：背景纹理铺在瓦片的哪一块（copyTile 的 quad 语义：[x0, y0, x1, y1]，-1..1，y 朝下），
    //    调用方直接从源画布按整像素裁一块拷进来时，用它把小数部分的偏移和越出源画布的部分对回去；缺省铺满整块。
    //    background.veil（可选）：一张「黑色 × 透明度」的预乘纹理，铺满瓦片、按 PREMULTIPLIED 盖在背景上（主页的暗角）
    const bg = scene.background;
    if (bg && bg.texture) {
      const draws = [{ key: 'copyTile/COPY', override: { from: 'copyTile/COPY', stencil: true }, u: this.slot('copyTile', { quad: bg.quad || [-1, -1, 1, 1] }), tex: [bg.texture], samplers: ['linear'] }];
      if (bg.veil) draws.push({ key: 'copyTile/COPY', override: { from: 'copyTile/COPY', stencil: true, blend: FIGMA_PIPELINES['glass/PREMULTIPLIED'].colorBlend }, u: this.slot('copyTile', { quad: [-1, -1, 1, 1] }), tex: [bg.veil], samplers: ['linear'] });
      this.pass(F, false, draws);
    } else {
      this.pass(F, false, []);
    }

    // 1) Fill + Shadow 层的投影（按效果列表顺序）；图层可整体隐藏（校准用例 C-glass）
    for (const [si, s] of fs.shadows.entries()) {
      const shp = shapeFor(node, s.spread, s.x, s.y);
      const col = [s.color[0], s.color[1], s.color[2], 1];
      if (s.blend === 'NORMAL') {
        // maskKnockoutShadowTile：阴影 × (形状外)，PREMULTIPLIED 叠到 F
        const U = st ? st.shadows[si] : s.radius > 0 ? this.blurredShape(shp, col, s.color[3], s.radius, this.tex('sU')) : (this.fillPath(this.tex('sU'), shp, col, s.color[3]), this.tex('sU'));
        this.blit('maskKnockoutShadowTile/PREMULTIPLIED', F, true, { quad: [0, 0, 1, 1] }, [U, maskTex()]);
      } else {
        // 自定义混合：Sh=阴影；Bl=blendTileCustom(Sh over 此刻的瓦片)；新瓦片=KnockoutPassThrough(Bl, 此刻的瓦片, 形状)
        let Sh;
        if (st) Sh = st.shadows[si];
        else if (s.radius > 0) Sh = this.blurredShape(shp, col, s.color[3], s.radius, this.tex('sU'));
        else { Sh = this.tex('sU'); this.fillPath(Sh, shp, col, s.color[3]); }
        const Bl = this.tex('blend');
        this.blit('blendTileCustom/COPY', Bl, false, { quad: [0, 0, 1, 1], type_: BLEND[s.blend], alpha: 1 }, [Sh, F]);
        this.blit('maskKnockoutShadowTilePassThrough/COPY', Falt, false, { quad: [0, 0, 1, 1], useBinaryKnockoutMask: 1 }, [Bl, F, maskTex()]);
        swap();
      }
    }
    // 2) Fill + Shadow 层的填充
    for (const [fi, f] of fs.fills.entries()) {
      if (f.blend === 'NORMAL') {
        // 普通填充直接 PREMULTIPLIED 画到 F（blendTileCustom 没有 NORMAL 分支）
        this.pass(F, true, this.fillPathDraws(main, [f.color[0], f.color[1], f.color[2], 1], f.opacity));
        continue;
      }
      let P = st && st.fills[fi];
      if (!P) { P = this.tex('paint'); this.fillPath(P, main, [f.color[0], f.color[1], f.color[2], 1], f.opacity); }
      if (f.blend === 'LINEAR_DODGE') {
        this.blit('blendTileSimple/LINEAR_DODGE', F, true, { quad: [0, 0, 1, 1], alpha: 1 }, [P]);
      } else {
        this.blit('blendTileCustom/COPY', Falt, false, { quad: [0, 0, 1, 1], type_: BLEND[f.blend], alpha: 1 }, [P, F]);
        swap();
      }
    }

    // 3) Glass Effect 层：背景（此刻的 F）→ 降采样 → 三角核模糊 ×2 → glass → 按形状遮罩写回
    if (glassLayerOn) {
      let ds = g.frost > 0 ? this.chooseDs(g.frost) : 1;
      let src = F;
      if (ds < 1) {
        // 逐级 ≥0.5 的 downscaleTile（单次双线性采样），内容以瓦片中心缩放
        let cur = 1, ping = [this.tex('dsA'), this.tex('dsB')], k = 0;
        while (cur > ds + 1e-6) {
          const next = Math.max(ds, cur / 2);
          const dst = ping[k++ % 2];
          this.blit('downscaleTile/COPY', dst, false, { quad: this.centered(next), source: this.centered(cur) }, [src], ['linear']);
          src = dst; cur = next;
        }
      }
      const blurred = g.frost > 0 ? this.blurChain(src, g.frost, ds, this.tex('gA'), this.tex('gB')) : src;
      const G = this.tex('glassOut');
      const { TW, TH, PL, PT } = this;
      this.blit('glass/PREMULTIPLIED', G, false, {
        nodeToTileSpace: [[1 / TW, 0, 0], [0, 1 / TH, 0], [PL / TW, PT / TH, 1]],
        tileToNodeSpace: [[TW, 0, 0], [0, TH, 0], [-PL, -PT, 1]],
        quad: [0, 0, 1, 1],
        cornerRadii: Array(4).fill(Math.min(main.r, Math.min(node.w, node.h) / 2)),
        cornerSmoothings: Array(4).fill(effectiveSmoothing(node.w, node.h, node.radius, node.smoothing)),
        tintColor: [0, 0, 0, 0],
        directCompositeBackgroundColor: [0, 0, 0, 0],
        nodeSpaceCenterPoint: [node.w / 2, node.h / 2],
        maskTextureSize: 1,
        hasUniformCorners: 1,
        tileExpansionScale: ds,
        splay: g.splay,
        frameRotation: 0,
        refractionIntensity: g.refraction,
        refractionDistance: g.depth,
        lightIntensity: g.lightIntensity,
        lightAngle: (g.lightAngle * Math.PI) / 180,
        bevelSize: g.bevel ?? 1,   // 高光环宽（Figma 面板没有这一项；协作通知块的材质用它，别处不传 = 1）
        chromaticAberration: g.dispersion * 0.2,
        directComposite: 0,
        textureMaskDirectComposite: 0,
      }, [blurred, this.dummy], ['linear', 'linear']);
      // Figma 在同一 pass 里紧跟一次 0.4% 黑色形状填充（截获序列 1179–1191）
      this.pass(F, true, [
        { key: 'maskBackgroundBlurTile/COPY', u: this.slot('maskBackgroundBlurTile', { quad: [0, 0, 1, 1] }), tex: [G, clipMaskTex()] },
        ...this.fillPathDraws(clipShape, black, 0.004),
      ]);
    }

    // 4) Glass Effect 层的内阴影：(1 − 模糊(外扩平移形状)) × 形状 × 颜色，再按混合模式合成
    for (const [ii, s] of (glassLayerOn ? scene.innerShadows : []).entries()) {
      let I;
      if (st) I = st.inner[ii];
      else {
        const shp = shapeFor(node, -s.spread, s.x, s.y);
        const U = this.blurredShape(shp, black, 1, s.radius, this.tex('sU'));
        I = this.tex('inner');
        const c = s.color;
        this.blit('maskInnerShadowTile/PREMULTIPLIED', I, false, { quad: [0, 0, 1, 1], color: [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]] }, [U, clipMaskTex()]);
      }
      if (s.blend === 'LINEAR_DODGE') {
        this.blit('blendTileSimple/LINEAR_DODGE', F, true, { quad: [0, 0, 1, 1], alpha: 1 }, [I]);
      } else if (s.blend === 'NORMAL') {
        this.pass(F, true, [{ key: 'blendTileSimple/COPY', override: { from: 'blendTileSimple/COPY', blend: FIGMA_PIPELINES['glass/PREMULTIPLIED'].colorBlend }, u: this.slot('blendTileSimple', { quad: [0, 0, 1, 1], alpha: 1 }), tex: [I] }]);
      } else {
        this.blit('blendTileCustom/COPY', Falt, false, { quad: [0, 0, 1, 1], type_: BLEND[s.blend], alpha: 1 }, [I, F]);
        swap();
      }
    }

    // 5) 上屏：页面色打底 + copyTile（本移植加的变体：目标格式=画布格式，混合=PREMULTIPLIED over）
    if (present && context) {
      const cv = context.getCurrentTexture();
      this.pendingDraws.push({
        target: cv, load: false, clear: pageColor,
        draws: [{ key: 'copyTile/COPY', override: { from: 'copyTile/COPY', format: this.canvasFormat, blend: FIGMA_PIPELINES['glass/PREMULTIPLIED'].colorBlend }, u: this.slot('copyTile', { quad: [-1, -1, 1, 1] }), tex: [F], samplers: ['linear'] }],
      });
    }
    if (target) {
      this.pendingDraws.push({
        target, load: false, clear: pageColor,
        draws: [{ key: 'copyTile/COPY', override: { from: 'copyTile/COPY', blend: FIGMA_PIPELINES['glass/PREMULTIPLIED'].colorBlend }, u: this.slot('copyTile', { quad: [-1, -1, 1, 1] }), tex: [F], samplers: ['linear'] }],
      });
    }
    this.endFrame();
    const bufs = this._frameBuffers;
    this.device.queue.onSubmittedWorkDone().then(() => bufs.forEach((b) => b.destroy()));
    return F;
  }

  // 读回瓦片像素（rgba8，premultiplied），用于与 Figma 导出图逐像素比对
  async readback(tex) {
    const bpr = Math.ceil((tex.width * 4) / 256) * 256;
    const buf = this.device.createBuffer({ size: bpr * tex.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [tex.width, tex.height]);
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const out = new Uint8ClampedArray(tex.width * tex.height * 4);
    for (let y = 0; y < tex.height; y++) out.set(src.subarray(y * bpr, y * bpr + tex.width * 4), y * tex.width * 4);
    buf.unmap(); buf.destroy();
    return out;
  }
}

// 截获文件里 Notification - Collapsed 的全部参数（来源：Figma 插件 API 读数 + 渲染时 uniform 实测）
export const NOTIFICATION_SCENE = {
  node: { w: 386, h: 68, radius: 23, smoothing: 0.6 },
  margin: 40,
  scale: 2,
  fillShadow: {
    shadows: [
      { blend: 'NORMAL', radius: 15, x: 0, y: 8, spread: 0, color: [0, 0, 0, 0.02] },
      { blend: 'LINEAR_BURN', radius: 0, x: 0, y: 0, spread: 0.5, color: [0.8, 0.8, 0.8, 1] },
      { blend: 'LINEAR_BURN', radius: 0, x: -1.25, y: 0, spread: -0.75, color: [0.81569, 0.81569, 0.81569, 1] },
      { blend: 'LINEAR_BURN', radius: 0, x: 1.25, y: 0, spread: -0.75, color: [0.81569, 0.81569, 0.81569, 1] },
    ],
    fills: [
      { blend: 'LINEAR_DODGE', color: [0.06275, 0.06275, 0.06275], opacity: 1 },
      { blend: 'LUMINOSITY', color: [1, 1, 1], opacity: 0.04 },
    ],
  },
  glass: { frost: 6, refraction: 0.7, depth: 30, dispersion: 0.2, lightAngle: 0, lightIntensity: 0.4, splay: 0.2 },
  innerShadows: [
    { blend: 'LINEAR_BURN', radius: 30, x: 0, y: 40, spread: -40, color: [0.90196, 0.90196, 0.90196, 1] },
    { blend: 'LINEAR_DODGE', radius: 10, x: 0, y: -40, spread: -40, color: [0.15686, 0.15686, 0.15686, 1] },
    { blend: 'LINEAR_DODGE', radius: 10, x: 0, y: 40, spread: -40, color: [0.15686, 0.15686, 0.15686, 1] },
  ],
};

// 校准用例：文件「Glass Calibration」页 calib4/wall15（413×68、半径 1000、图片背景图层；参数取自插件 API）
export const WALL15_SCENE = {
  node: { w: 413, h: 68, radius: 1000, smoothing: 0.6 },
  margin: 40,
  scale: 2,
  fillShadow: {
    shadows: [
      { blend: 'NORMAL', radius: 15, x: 0, y: 8, spread: 0, color: [0, 0, 0, 0.02] },
      { blend: 'LINEAR_BURN', radius: 0, x: 0, y: 0, spread: 0.5, color: [0.9098, 0.9098, 0.9098, 1] },
      { blend: 'LINEAR_BURN', radius: 0, x: -1.25, y: 0, spread: -0.75, color: [0.81569, 0.81569, 0.81569, 1] },
      { blend: 'LINEAR_BURN', radius: 0, x: 1.25, y: 0, spread: -0.75, color: [0.81569, 0.81569, 0.81569, 1] },
    ],
    fills: [
      { blend: 'NORMAL', color: [0, 0, 0], opacity: 0.25 },
      { blend: 'NORMAL', color: [1, 1, 1], opacity: 0.25 },
      { blend: 'LINEAR_DODGE', color: [0.26667, 0.26667, 0.26667], opacity: 0.6 },
      { blend: 'LUMINOSITY', color: [0.97255, 0.97255, 0.97255], opacity: 0.2 },
    ],
  },
  glass: { frost: 6, refraction: 0.7, depth: 30, dispersion: 0.2, lightAngle: 0, lightIntensity: 0.25, splay: 0.2 },
  innerShadows: NOTIFICATION_SCENE.innerShadows,
};
