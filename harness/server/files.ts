import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Sandbox } from "./sandbox.ts";

// Workspace file access for the UI's attach feature: list directories for the
// workspace picker, and accept raw-body uploads from the device. Everything
// goes through the Sandbox (escape + secret guard), same as the agent's tools.

export interface FileEntry {
  name: string;
  dir: boolean;
  size: number;
  mtimeMs: number;
}

const LIST_CAP = 500;

export async function listDir(
  sandbox: Sandbox,
  rel: string,
): Promise<{ path: string; entries: FileEntry[]; truncated: boolean }> {
  const abs = sandbox.resolve(rel.trim() || ".");
  const dirents = await fs.readdir(abs, { withFileTypes: true });
  const entries: FileEntry[] = [];
  let truncated = false;
  for (const d of dirents) {
    if (entries.length >= LIST_CAP) {
      truncated = true;
      break;
    }
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = await fs.stat(path.join(abs, d.name));
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {
      // racing delete / permission — list the name anyway
    }
    entries.push({ name: d.name, dir: d.isDirectory(), size, mtimeMs });
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { path: sandbox.rel(abs), entries, truncated };
}

// U4（K08、#16）：附件归会话。以前粘贴 / 拖拽 / 上传一律落进用户项目的 uploads/——成了项目里的未跟踪文件，出现在
// 审阅面板、被影子检查点快照、可能被 agent 的 git add -A 一并提交，同名还互相覆盖，也从不回收。现在落在会话工作区的
// .dimensio/uploads/<会话 id 或草稿 id>/ 下：目录里放一个只有「*」的 .gitignore（git 把整个目录连同它自己当作忽略，
// 不管仓库根在哪、不碰用户自己的 .gitignore）；同名不覆盖，自动加序号；删会话时连同它引用的附件目录一起删。
// 老会话里的 uploads/… 照旧可读（老客户端照旧往那儿传，原来的覆盖语义不变）。
export const SESSION_UPLOADS_DIR = ".dimensio/uploads";
export const UPLOAD_KEY_RE = /^[A-Za-z0-9_-]{6,80}$/;

// 工作区相对路径落在会话附件目录里的话，返回它属于哪个会话 / 草稿（目录名）；否则 null
export function uploadKeyOf(rel: string): string | null {
  const m = /^\.dimensio\/uploads\/([^/]+)\//.exec(rel.replace(/\\/g, "/"));
  return m && UPLOAD_KEY_RE.test(m[1]) ? m[1] : null;
}

async function ensureUploadsIgnored(root: string): Promise<void> {
  const sentinel = path.join(root, ".dimensio", "uploads", ".gitignore");
  if (await fs.stat(sentinel).catch(() => null)) return;
  await fs.mkdir(path.dirname(sentinel), { recursive: true });
  await fs.writeFile(sentinel, "# dimensio 的会话附件：不进版本库（随会话删除回收）\n*\n");
}

async function freeName(abs: string): Promise<string> {
  if (!(await fs.stat(abs).catch(() => null))) return abs;
  const dir = path.dirname(abs);
  const ext = path.extname(abs);
  const stem = path.basename(abs, ext);
  for (let n = 1; n < 1000; n++) {
    const candidate = path.join(dir, `${stem}-${n}${ext}`);
    if (!(await fs.stat(candidate).catch(() => null))) return candidate;
  }
  throw new Error(`too many files named ${stem}${ext}`);
}

// 单个上传文件的上限。以前是 express.raw 整块读进内存、30 MB 封顶——录音、视频、压缩包一拖就「上传失败」；
// 现在边收边写盘（先写临时名，收完再改名，断了不留半截文件），上限只防把磁盘写爆。
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024;

// body 也可以是 { file }：服务端自己已经收齐的一个暂存文件（分段上传的 .part，见 upload-chunks.ts）——同盘直接改名搬过去，
// 跨盘（数据目录和工作区不在一个盘）退回按流复制；无论成败，暂存文件最后都不留。
export type UploadBody = Buffer | Readable | { file: string };

export async function saveUpload(
  sandbox: Sandbox,
  rel: string,
  body: UploadBody,
): Promise<{ path: string; size: number }> {
  let abs = sandbox.resolve(rel, { forWrite: true });
  const existing = await fs.stat(abs).catch(() => null);
  if (existing?.isDirectory()) {
    throw new Error(`${sandbox.rel(abs)} is a directory`);
  }
  const sessionScoped = uploadKeyOf(sandbox.rel(abs)) !== null;
  if (sessionScoped) {
    await ensureUploadsIgnored(sandbox.root);
    abs = await freeName(abs); // 同名不覆盖：report.pdf → report-1.pdf
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  if (Buffer.isBuffer(body)) {
    await fs.writeFile(abs, body);
    return { path: sandbox.rel(abs), size: body.length };
  }
  if (!Buffer.isBuffer(body) && "file" in body) return moveStagedUpload(sandbox, abs, sessionScoped, body.file);
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}-${Date.now()}.part`);
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) cb(new Error(`file exceeds the ${MAX_UPLOAD_BYTES / 1024 / 1024 / 1024} GB upload limit`));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(body, count, createWriteStream(tmp));
    if (sessionScoped) abs = await freeName(abs); // 收的时间可能很长，改名前再避一次同名
    await fs.rename(tmp, abs);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  return { path: sandbox.rel(abs), size };
}

async function moveStagedUpload(
  sandbox: Sandbox,
  abs: string,
  sessionScoped: boolean,
  staged: string,
): Promise<{ path: string; size: number }> {
  try {
    const { size } = await fs.stat(staged);
    if (size > MAX_UPLOAD_BYTES) throw new Error(`file exceeds the ${MAX_UPLOAD_BYTES / 1024 / 1024 / 1024} GB upload limit`);
    try {
      await fs.rename(staged, abs); // 老路径 uploads/… 同名覆盖（与单发一致）；会话附件目录上面已经避过同名
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
      const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}-${Date.now()}.part`);
      try {
        await pipeline(createReadStream(staged), createWriteStream(tmp));
        if (sessionScoped) abs = await freeName(abs); // 跨盘复制可能很久，改名前再避一次同名
        await fs.rename(tmp, abs);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    }
    return { path: sandbox.rel(abs), size };
  } finally {
    await fs.rm(staged, { force: true }).catch(() => {});
  }
}

// 删会话时回收它的附件目录：会话自己的那个，加上转录里引用到的（新会话第一条消息的附件在草稿 id 目录里）。
// 只删 <ws>/.dimensio/uploads/<key>/ 这一层里的东西，key 必须是合法的目录名。
export async function deleteUploadDirs(root: string, keys: Iterable<string>): Promise<number> {
  const base = path.resolve(root, SESSION_UPLOADS_DIR);
  let removed = 0;
  for (const key of new Set(keys)) {
    if (!UPLOAD_KEY_RE.test(key)) continue;
    const dir = path.resolve(base, key);
    if (path.relative(base, dir) !== key) continue;
    if (!(await fs.stat(dir).catch(() => null))) continue;
    await fs.rm(dir, { recursive: true, force: true });
    removed++;
  }
  return removed;
}
