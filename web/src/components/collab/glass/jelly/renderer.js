// 果冻玻璃的 WebGPU 渲染器：壁纸 → 共用的模糊金字塔（壁纸换一帧做一次）→ 每块玻璃一步画完。
// 和 visuals/modules/figma-glass 的区别：那边每块玻璃各自裁背景、上传、降采样、两趟模糊、折射、几层混合，一块十来步、
// 尺寸一变中间纹理就重建；这边块的数量只加一次绘制，形状怎么变都不建新纹理。
import { DOWN, DROP, CARD_WGSL, FIELDS } from './wgsl.js';

const FMT = 'rgb10a2unorm';        // 金字塔的格式：大面积的淡渐变 8 位会出色阶
const LEVELS = 6;
const SLOT = 512;                  // 一块的 uniform 占多少字节（FIELDS × 16，向上对到 256 的倍数）
/** 高斯 σ（CSS 像素）对应金字塔的第几级（q：金字塔第 0 级每 CSS 像素几个像素） */
export const lodOf = (sigma, q) => Math.max(0, Math.min(LEVELS - 1, Math.log2(Math.max(0.01, sigma * q) / 0.85)));
/** 金字塔第 0 级多大（视口按面积封顶，再大的屏也只做这么多像素）。原生那边按同一个数建 */
export function pyramidSize(vw, vh) {
  const q = Math.min(1, Math.sqrt(1.1e6 / Math.max(1, vw * vh)));
  return { q, w: Math.max(64, Math.round(vw * q)), h: Math.max(64, Math.round(vh * q)) };
}

export class JellyRenderer {
  constructor(device) {
    this.device = device;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    const pipe = (code, format, blend) => {
      const module = device.createShaderModule({ code });
      return device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'tri' }, fragment: { module, entryPoint: 'fs', targets: [{ format, ...(blend ? { blend } : {}) }] }, primitive: { topology: 'triangle-list' } });
    };
    this.pDown = pipe(DOWN, FMT);
    this.pDrop = pipe(DROP, this.format);
    this.pCard = pipe(CARD_WGSL, this.format);
    this.data = new Float32Array(FIELDS.length * 4);
    this.at = Object.fromEntries(FIELDS.map((k, i) => [k, i * 4]));
    this.src = null; this.pyr = null; this.gen = 0; this.draws = 0;
  }
  configure(canvas) {
    const ctx = canvas.getContext('webgpu');
    ctx.configure({ device: this.device, format: this.format, alphaMode: 'premultiplied' });
    return ctx;
  }
  /** 收下一帧壁纸（画布 / 图）。动态壁纸要在它画完的同一个任务里调。map(uv)：视口 0..1 → 来源 uv 的 [缩放 x, y, 平移 x, y] */
  wall(source, w, h, map) {
    if (!this.src || this.src.width !== w || this.src.height !== h) {
      this.src?.destroy();
      this.src = this.device.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    }
    this.device.queue.copyExternalImageToTexture({ source }, { texture: this.src, premultipliedAlpha: true }, [w, h]);
    this.map = map;
    this.stale = true;
  }
  remap(map) { if (this.map && map.some((v, i) => Math.abs(v - this.map[i]) > 1e-5)) { this.map = map; this.stale = true; } }
  /** 要用到金字塔之前调：壁纸、视口、暗角都没变就什么都不做。返回版本号 */
  build(vw, vh, veil) {
    if (!this.src) return 0;
    const key = `${vw}x${vh}|${veil.from}|${veil.a}`;
    if (!this.stale && this.key === key) return this.gen;
    this.stale = false; this.key = key;
    const { q, w: W, h: H } = pyramidSize(vw, vh), dev = this.device;
    if (!this.pyr || this.pyr.tex.width !== W || this.pyr.tex.height !== H) {
      this.pyr?.tex.destroy();
      const tex = dev.createTexture({ size: [W, H], mipLevelCount: LEVELS, format: FMT, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
      const ubo = dev.createBuffer({ size: 256 * LEVELS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.pyr = { tex, ubo, q, view: tex.createView(), mips: Array.from({ length: LEVELS }, (_, i) => tex.createView({ baseMipLevel: i, mipLevelCount: 1 })), binds: [] };
    }
    const P = this.pyr, u = new Float32Array(64 * LEVELS);
    for (let i = 0; i < LEVELS; i++) {
      u.set(i ? [1, 1, 0, 0] : this.map, i * 64);
      u.set([veil.from, veil.a, i ? 0 : 1, 0, Math.max(1, W >> i), Math.max(1, H >> i), 0, 0], i * 64 + 4);
    }
    dev.queue.writeBuffer(P.ubo, 0, u);
    const enc = dev.createCommandEncoder();
    for (let i = 0; i < LEVELS; i++) {
      if (!P.binds[i] || (i === 0 && P.src !== this.src)) {
        P.binds[i] = dev.createBindGroup({ layout: this.pDown.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: P.ubo, offset: i * 256, size: 48 } }, { binding: 1, resource: this.sampler }, { binding: 2, resource: i ? P.mips[i - 1] : this.src.createView() }] });
        if (i === 0) P.src = this.src;
      }
      const rp = enc.beginRenderPass({ colorAttachments: [{ view: P.mips[i], loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
      rp.setPipeline(this.pDown); rp.setBindGroup(0, P.binds[i]); rp.draw(3); rp.end();
    }
    dev.queue.submit([enc.finish()]);
    return ++this.gen;
  }
  get q() { return this.pyr?.q || 1; }
  _draw(it, pipe, bytes, size) {
    const dev = this.device;
    if (!it.jbuf) it.jbuf = dev.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    if (it.jpyr !== this.pyr) { it.jpyr = this.pyr; it.jbind = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: it.jbuf } }, { binding: 1, resource: this.sampler }, { binding: 2, resource: this.pyr.view }] }); }
    dev.queue.writeBuffer(it.jbuf, 0, bytes);
    const enc = dev.createCommandEncoder();
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: it.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
    rp.setPipeline(pipe); rp.setBindGroup(0, it.jbind); rp.draw(3); rp.end();
    dev.queue.submit([enc.finish()]);
    this.draws++;
  }
  /** 画一块：it = { ctx, … }（缓冲与绑定记在它身上）；vs：几份 { 字段名: [4 个数] } */
  card(it, ...vs) {
    for (const v of vs) for (const k in v) this.data.set(v[k], this.at[k]);
    this._draw(it, this.pCard, this.data, SLOT);
  }
  drop(it, w, h, sigma) { this._draw(it, this.pDrop, new Float32Array([w, h, lodOf(sigma, this.q), 1, 0, 0, 0, 0]), 256); }
  static release(it) { it.jbuf?.destroy(); it.jbuf = it.jbind = it.jpyr = null; }
}
