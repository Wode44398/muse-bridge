// 附件分段上传（服务端能力位 upload-chunks）。
//
// 为什么：手机在外网经 Cloudflare 隧道访问时，单个请求体超过 100MB 会被 Cloudflare 直接拒掉——整个文件一个请求发的
// 老做法，超过约 100MB 的录像、压缩包就传不上去。现在前端把大文件切成约 32MB 的段，同一个上传 id 按偏移量顺序发：
//   POST /api/files/upload?path=<工作区相对路径>&sessionId=<可选>&uploadId=<id>&offset=<这段的起点>[&last=1]
// 每段追加写到服务端自己的暂存目录（paths.ts 的 uploadStagingDir）里的 <id>.part；最后一段（last=1）到齐后交给
// files.ts 的 saveUpload，按单发同样的规则（路径守卫、会话附件目录同名加序号）落成正式文件，返回同样的 { path, size }。
// 不带 uploadId 的老请求不走这里，行为完全不变（老 apk、旧页面还在用）。
//
// 守则：
//   · id 只认安全字符（UPLOAD_ID_RE），暂存文件名 = id + ".part"，再用 path.relative 兜一道，id 写不出暂存目录；
//   · 每段都先过一遍 Sandbox 解析目标路径——路径不合法第一段就拒，不会白传几个 G；
//   · 偏移量必须正好等于已收到的字节数（offset=0 = 从头开始，清掉同 id 的旧暂存）；不连续回 409 并带 expected；
//   · 已收 + 这段 超过 MAX_UPLOAD_BYTES 回 413，并丢掉暂存；同一 id 同时只许一段在写（并发回 409）；
//   · 一段中途断了（客户端掉线、超限）就删掉暂存——前端不续传，一段失败整个上传报错，下次从头来；
//   · 长时间没续上的暂存按修改时间过期清理（有分段请求进来时顺手扫，最多十分钟扫一次）。
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MAX_UPLOAD_BYTES, saveUpload } from "./files.ts";
import { uploadStagingDir } from "./paths.ts";
import { Sandbox } from "./sandbox.ts";

export const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
// 暂存多久没动就算放弃了：一段 32MB 按 50KB/s 也只要十一分钟，两小时没续上的不会再续
export const STALE_PART_MS = 2 * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 10 * 60 * 1000;

const LIMIT_MSG = `file exceeds the ${MAX_UPLOAD_BYTES / 1024 / 1024 / 1024} GB upload limit`;

// 正在写的上传 id（同一 id 并发两段会把偏移量写乱；清理也跳过它们）
const active = new Set<string>();
let lastSweep = 0;

export interface ChunkRequest {
  root: string; // 落点工作区（会话的或全局的，由路由决定）
  rel: string; // 工作区相对路径（同单发的 path）
  uploadId: string;
  offset: string; // 查询串原样传进来，这里校验
  last: boolean;
  contentLength?: number; // 请求头声明的这段长度（有就先挡一道 413，没有就边收边数）
  body: Readable | Buffer;
}

export interface ChunkResult {
  status: number;
  body: Record<string, unknown>;
}

function partPath(uploadId: string): string | null {
  if (!UPLOAD_ID_RE.test(uploadId)) return null;
  const dir = path.resolve(uploadStagingDir());
  const file = path.resolve(dir, `${uploadId}.part`);
  return path.relative(dir, file) === `${uploadId}.part` ? file : null;
}

class TooLarge extends Error {}

export async function receiveChunk(req: ChunkRequest): Promise<ChunkResult> {
  const part = partPath(req.uploadId);
  if (!part) return { status: 400, body: { error: "invalid uploadId" } };
  if (!/^\d{1,16}$/.test(req.offset)) return { status: 400, body: { error: "invalid offset" } };
  const offset = Number(req.offset);
  if (!req.rel) return { status: 400, body: { error: "path query parameter is required" } };

  const sandbox = new Sandbox(req.root);
  try {
    sandbox.resolve(req.rel, { forWrite: true }); // 路径守卫先过：不合法的第一段就拒，不白传
  } catch (e) {
    return { status: 400, body: { error: (e as Error).message } };
  }

  void sweepStaleParts();

  if (active.has(req.uploadId)) return { status: 409, body: { error: "another chunk of this upload is in progress" } };
  active.add(req.uploadId);
  try {
    if (offset + (req.contentLength ?? 0) > MAX_UPLOAD_BYTES) {
      await fs.rm(part, { force: true }).catch(() => {});
      return { status: 413, body: { error: LIMIT_MSG } };
    }
    const have = offset === 0 ? 0 : ((await fs.stat(part).catch(() => null))?.size ?? -1);
    if (offset !== 0 && have !== offset) {
      // 不连续（丢了一段、重复发、暂存已过期被清）：告诉前端服务端手里有多少（没有暂存 = 0）
      return { status: 409, body: { error: "chunk offset does not match the bytes received so far", expected: Math.max(have, 0) } };
    }

    await fs.mkdir(path.dirname(part), { recursive: true });
    let size = offset;
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > MAX_UPLOAD_BYTES) cb(new TooLarge(LIMIT_MSG));
        else cb(null, chunk);
      },
    });
    const src = Buffer.isBuffer(req.body) ? Readable.from([req.body]) : req.body;
    try {
      // offset=0 从头写（清掉同 id 的旧暂存），其余追加
      await pipeline(src, count, createWriteStream(part, { flags: offset === 0 ? "w" : "a" }));
    } catch (e) {
      await fs.rm(part, { force: true }).catch(() => {});
      if (e instanceof TooLarge) return { status: 413, body: { error: LIMIT_MSG } };
      return { status: 400, body: { error: `upload chunk failed: ${(e as Error).message}` } };
    }

    if (!req.last) return { status: 200, body: { ok: true, received: size } };
    try {
      // saveUpload 无论成败都会删掉暂存
      return { status: 200, body: await saveUpload(sandbox, req.rel, { file: part }) };
    } catch (e) {
      return { status: 400, body: { error: (e as Error).message } };
    }
  } finally {
    active.delete(req.uploadId);
  }
}

// 清理长时间没续上的暂存（中途放弃、客户端断网、页面被关）。force = 不看节流（测试用）。
export async function sweepStaleParts(opts: { force?: boolean; maxAgeMs?: number; now?: number } = {}): Promise<number> {
  const now = opts.now ?? Date.now();
  if (!opts.force && now - lastSweep < SWEEP_EVERY_MS) return 0;
  lastSweep = now;
  const maxAge = opts.maxAgeMs ?? STALE_PART_MS;
  let dir: string;
  try {
    dir = uploadStagingDir();
  } catch {
    return 0;
  }
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith(".part")) continue;
    if (active.has(name.slice(0, -".part".length))) continue;
    const file = path.join(dir, name);
    const st = await fs.stat(file).catch(() => null);
    if (!st?.isFile() || now - st.mtimeMs < maxAge) continue;
    await fs.rm(file, { force: true }).catch(() => {});
    removed++;
  }
  return removed;
}
