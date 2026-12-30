// R12（K16 / N12，hermes 的图片阶梯退役）：历史图片以前每次请求都整张重发，直到被压缩掉——正式服一个会话每个请求带
// 50 MB 图片 base64、累计上传约 12.7 GB，全部经家里 PC 的代理出站；切到 Anthropic 会直接撞 32 MB 的请求上限（413 不可重试，
// 会话报废）。两件事：
//   · 退役阶梯：一次请求里的图片（工具图 + 用户上传的）超过 provider 的额度（张数、base64 字节，目录里配）才动手，一次退一批
//     最老的工具图（每批 8 张，最近 3 张不动）；用户上传的只占额度、永不退役。退役标在转录的图片块上（retired），之后每次请求
//     的字节都一样——只在退役那一刻断一次缓存，不像「只留最近 N 张」那样每来一张新图就改写一次前缀。
//   · 入模前降采样：工具图（截图、Read 读的图、视频抽帧）长边超过 2000px 或体积过大就缩小再进转录；原图在工作区里，
//     Read 带 fullRes:true 可以要原图。
import { coreModule } from "../core-link.ts";
import type { Block } from "./turn.ts";

type Image = Extract<Block, { t: "image" }>;

export const DEFAULT_MEDIA_BUDGET = { maxImages: 20, maxBytes: 24_000_000 } as const;
export const RETIRE_BATCH = 8;
export const RETIRE_FLOOR = 3; // 最近这么多张工具图不退
export const MAX_EDGE = 2_000; // 入模图片的长边上限（px）
const KEEP_BYTES = 1_500_000; // 长边没超但文件超过这么大也重新编码

export interface MediaItem {
  block: Image;
  bytes: number; // base64 字节
  retirable: boolean; // 工具图 = true；用户上传的 = false
}

// 超额才退：按时间顺序从最老的工具图起，一次退一批，直到回到额度以内或没有可退的（最近 keepRecent 张不退，默认 RETIRE_FLOOR）。
export function planRetirement(
  items: readonly MediaItem[],
  budget: { maxImages: number; maxBytes: number; keepRecent?: number },
): Image[] {
  let count = items.length;
  let bytes = items.reduce((n, i) => n + i.bytes, 0);
  if (count <= budget.maxImages && bytes <= budget.maxBytes) return [];
  const tools = items.filter((i) => i.retirable);
  const pool = tools.slice(0, Math.max(0, tools.length - (budget.keepRecent ?? RETIRE_FLOOR)));
  const out: Image[] = [];
  while ((count > budget.maxImages || bytes > budget.maxBytes) && pool.length) {
    for (const i of pool.splice(0, RETIRE_BATCH)) {
      out.push(i.block);
      count--;
      bytes -= i.bytes;
    }
  }
  return out;
}

export function retiredText(name?: string): string {
  return `[image${name ? ` ${name}` : ""} retired to keep the request small — run the tool again or Read the file again if you need to see it]`;
}
// 超了单张上限、缩放又一时用不了的图，这一次请求先换成这句（state.ts 的 heldImages）
export function heldText(name?: string): string {
  return `[image${name ? ` ${name}` : ""} left out of this request: it is over the size limit and resizing is not available at the moment; it will be sent once resizing works again]`;
}

// ── 入模前降采样 ─────────────────────────────────────────────────────────────
// 解码在 bridge 核心的图片子进程里做（src/runtime/image-pool.mjs）：坏图把解码器弄崩时不会带走本进程。
type Step = [name: string, ...args: unknown[]];
interface ImagePool {
  imageMetadata(input: Buffer): Promise<{ width?: number; height?: number }>;
  renderImage(input: Buffer, steps: Step[]): Promise<Buffer>;
}
let poolCore: ImagePool | null = null;
export function _setImagePoolForTest(p: ImagePool | null): void {
  poolCore = p;
}
function pool(): ImagePool {
  try {
    return (poolCore ??= coreModule<ImagePool>("runtime/image-pool.mjs"));
  } catch (e) {
    throw Object.assign(e as Error, { code: "IMAGE_UNAVAILABLE" });
  }
}
const inside = (edge: number): Step => ["resize", { width: edge, height: edge, fit: "inside", withoutEnlargement: true }];
const ON_WHITE: Step = ["flatten", { background: "#ffffff" }];

// 不是图的问题：子进程起不来、没装 sharp，或正赶上更新依赖。都是马上就回的。
// 超时不算：真有张图每次都解不完的话，当成一时用不了会让每次请求都白等一分钟
const unavailable = (e: unknown): boolean => (e as { code?: string })?.code === "IMAGE_UNAVAILABLE";

// 图解不开是常事，不记；子进程起不来或没装 sharp 时所有图都不再缩小，说一次
let warned = false;
function noteUnavailable(e: unknown): void {
  if (warned || !unavailable(e)) return;
  warned = true;
  console.error(`[media] image resizing is not available, tool images go to the model unscaled: ${(e as Error).message}`);
}

// 工具图进转录之前：长边超过 MAX_EDGE 或体积过大就缩小（不放大），PNG 缩完仍大就转 JPEG；fullRes 的不缩。
// maxImageBytes = 当前模型的单张上限（解码后字节）：「体积过大」的线取它与 KEEP_BYTES 中小的那个，缩完仍超就继续压
// （fullRes 也一样——超了上限原图根本发不出去）。解不开的图（格式不认、数据坏）原样放过——宁可多发，不丢；
// 真超了上限的，发请求前 state.fitImagesToLimit 还会再兜一次。返回的块不再带 fullRes。
export async function downsampleForModel(block: Block, maxImageBytes?: number): Promise<Block> {
  if (block.t !== "image") return block;
  const { fullRes, ...rest } = block;
  if (!rest.data) return rest;
  const limit = maxImageBytes && maxImageBytes > 0 ? maxImageBytes : Infinity;
  if (fullRes) {
    if (Buffer.byteLength(rest.data, "base64") <= limit) return rest;
    const fitted = await fitImageBytes(Buffer.from(rest.data, "base64"), limit).catch(() => null);
    return fitted ? { ...rest, mime: fitted.mime, data: fitted.data.toString("base64") } : rest;
  }
  const keep = Math.min(KEEP_BYTES, limit);
  try {
    const input = Buffer.from(rest.data, "base64");
    const meta = await pool().imageMetadata(input);
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    if (!w || !h || (Math.max(w, h) <= MAX_EDGE && input.length <= keep)) return rest;
    let out = rest.mime === "image/png" ? await pool().renderImage(input, [inside(MAX_EDGE), ["png"]]) : null;
    let mime = "image/png";
    if (!out || out.length > keep) {
      out = await pool().renderImage(input, [inside(MAX_EDGE), ON_WHITE, ["jpeg", { quality: 85 }]]);
      mime = "image/jpeg";
    }
    if (out.length > limit) {
      const fitted = await fitImageBytes(out, limit).catch(() => null);
      if (fitted) return { ...rest, mime: fitted.mime, data: fitted.data.toString("base64") };
    }
    return { ...rest, mime, data: out.toString("base64") };
  } catch (e) {
    noteUnavailable(e);
    return rest;
  }
}

// 把一张图压到 maxBytes（解码后字节）以内：先 JPEG 降质量（85 → 70 → 55），还超就每次把长边缩到 3/4 再试，长边低于
// 256px 还压不下来就放弃。不放大、不超过 MAX_EDGE。图解不开、压不下来回 null（调用方退役这张图或原样放过）。
// 缩放一时用不了则抛错：那不是图的问题，别当成压不下来。
const FIT_QUALITIES = [85, 70, 55] as const;
const FIT_MIN_EDGE = 256;
export async function fitImageBytes(input: Buffer, maxBytes: number): Promise<{ data: Buffer; mime: "image/jpeg" } | null> {
  if (!(maxBytes > 0)) return null;
  try {
    const meta = await pool().imageMetadata(input);
    let edge = Math.min(MAX_EDGE, Math.max(meta.width ?? 0, meta.height ?? 0));
    if (!edge) return null;
    while (edge >= FIT_MIN_EDGE) {
      for (const quality of FIT_QUALITIES) {
        const out = await pool().renderImage(input, [inside(edge), ON_WHITE, ["jpeg", { quality }]]);
        if (out.length <= maxBytes) return { data: out, mime: "image/jpeg" };
      }
      edge = Math.floor(edge * 0.75);
    }
    return null;
  } catch (e) {
    noteUnavailable(e);
    if (unavailable(e)) throw e;
    return null;
  }
}

// 「这张图太大」的报错里读出上限（字节）：OpenAI 系「rejects images larger than 1048576 bytes」、Anthropic「image exceeds
// 5 MB maximum: 5300000 bytes > 5242880 bytes」。读不出来回 null。
export function parseImageByteLimit(text: string): number | null {
  const num = (s: string) => Number(s.replace(/,/g, ""));
  const bytes =
    /(?:larger than|exceeds?(?: the)?|more than|maximum(?: of| is)?|limit(?: of| is)?|max(?:imum)? size(?: of| is)?)\s*(\d[\d,]*)\s*bytes/i.exec(text) ??
    /bytes\s*>\s*(\d[\d,]*)\s*bytes/i.exec(text) ??
    />\s*(\d[\d,]*)\s*bytes/i.exec(text);
  if (bytes) {
    const n = num(bytes[1]);
    if (n > 0) return n;
  }
  const mb = /(\d+(?:\.\d+)?)\s*(MiB|MB)\s*(?:maximum|max|limit)/i.exec(text) ?? /(?:maximum|max|limit)(?: of| is)?\s*(\d+(?:\.\d+)?)\s*(MiB|MB)/i.exec(text);
  if (mb) {
    const n = Number(mb[1]) * (mb[2].toLowerCase() === "mib" ? 1_048_576 : 1_000_000);
    if (n > 0) return Math.floor(n);
  }
  return null;
}
