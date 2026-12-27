// HDR 视频（PQ = HDR10 / HDR10+ / 杜比视界 8.1；HLG = 手机相机常见）出 SDR 画面时的色调映射。
// 流畅档转码、视频缩略帧、storyboard 共用。不做映射时，BT.2020 + PQ / HLG 的信号会被当成 BT.709 显示：
// PQ 整片发灰发闷、颜色褪掉一大截，HLG 轻一些但同样偏灰偏淡（.tmp 里用 smptehdbars 造 PQ 片对照过）。
//
// 走 CPU 的 zscale + tonemap（hable）：GPU 的 libplacebo（BT.2390 + 色域映射）出来的颜色几乎一样，
// 但每起一个 ffmpeg 要多 1–2 秒初始化 Vulkan，流畅档每次跳出缓冲区都要重开流，等不起。
// 先缩到目标尺寸再映射（映射在 float RGB 里做，4K 原尺寸做太慢）：本机 4K60 HLG → 1080p 约 1.6 倍实时，抽一帧 0.6 秒，与不映射一样。
import { toolSpawn } from '../runtime/member-box.mjs';
import { FF_INPUT_GUARD } from './file-media.mjs';

const KIND_BY_TRC = { smpte2084: 'pq', 'arib-std-b67': 'hlg' };

/** ffprobe 的 color_transfer → 'pq' | 'hlg' | ''（SDR / 没标） */
export const hdrKind = (trc) => KIND_BY_TRC[String(trc || '')] || '';

/** 接在缩放后面的映射段：线性化 → BT.709 原色 → hable 压高光 → BT.709 传递函数，出 8 位 yuv420p */
export const TONEMAP_SDR = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,'
  + 'tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';

/** 映射过的输出显式标成 BT.709，免得容器沿用源的 BT.2020 / PQ 标记让播放器再处理一遍 */
export const SDR_TAGS = Object.freeze(['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']);

/** 在已有的 -vf 段后面按需接上映射 */
export const withTonemap = (vf, kind) => (kind ? vf + ',' + TONEMAP_SDR : vf);

// 只读首个视频流的 color_transfer；按 (路径|mtime|大小) 记住结果，同一文件只问一次
const cache = new Map();
const inflight = new Map();

/** 视频的 HDR 类型：'pq' | 'hlg' | ''。ffprobe 失败（不是视频、超时）一律当 SDR，不挡后面的抽帧 / 转码 */
export function videoHdr(file, stat) {
  const key = stat ? `${file}|${stat.mtimeMs}|${stat.size}` : file;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (inflight.has(key)) return inflight.get(key);
  const job = new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = toolSpawn(file, 'ffprobe', [
        '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer', '-of', 'csv=p=0',
        ...FF_INPUT_GUARD, file,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { resolve(''); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 10_000);
    child.stdout.on('data', (d) => { if (out.length < 200) out += d; });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const kind = code === 0 ? hdrKind(out.trim().split(/\r?\n/)[0]) : '';
      if (code === 0) {
        if (cache.size > 2000) cache.clear();
        cache.set(key, kind);
      }
      resolve(kind);
    });
  }).finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}
