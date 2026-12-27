// 处理成员文件的外部小工具（ffmpeg、ffprobe、PDF、LibreOffice、解压打包）：在他的沙箱里跑，没有网络，
// 除了他自己的目录，只多看得到这一次的输出位置。不进沙箱的身份一切照旧。
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, promises as fsp, renameSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { boxed, memberSpawn } from './spawn.mjs';

// 服务进程按 PATH 找得到的程序，沙箱里不一定在同一条 PATH 上：先认出是哪个文件，再连同它一起挂进去
const found = new Map();
function locate(cmd) {
  if (path.isAbsolute(cmd)) return cmd;
  if (found.has(cmd) && existsSync(found.get(cmd))) return found.get(cmd);
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const full = path.join(dir, cmd);
    try { accessSync(full, constants.X_OK); found.set(cmd, full); return full; } catch {}
  }
  return '';
}

/**
 * 同 child_process.spawn，file = 要处理的那个文件（或目录、身份），由它认出是谁的。
 * out = 这次的输出目录（可写）；readable = 另外要读的文件；programs = 程序不在 /usr 里时它所在的目录。
 */
export function toolSpawn(file, cmd, args, options = {}, { out = '', readable = [], programs = [] } = {}) {
  if (!boxed(file)) return spawn(cmd, args, options);
  const bin = locate(cmd);
  // 没装这个程序：和不进沙箱时一样以 ENOENT 收场，调用方据此记「没装」
  if (!bin) return spawn('/nonexistent/' + path.basename(cmd), [], {});
  return memberSpawn(file, bin, args, options, { writable: out ? [out] : [], readable, programs: [bin, ...programs] });
}

/** 工具写出来的东西只认真的普通文件：被做过手脚的输入可能把沙箱里的程序带偏，写成一条指向别处的链接。 */
export function plainOutput(file) {
  try { const st = lstatSync(file); return st.isFile() && st.nlink === 1; } catch { return false; }
}

/**
 * 给这次工具准备输出位置。输出在各人共用的缓存目录里时，进沙箱的不能把整个缓存目录挂进去：
 * 给它一个单独的目录，跑完把文件挪到 dest。run(to, dir)：to = 该写到哪，dir = 传给 toolSpawn 的 out。
 */
export async function withToolOutput(file, dest, run) {
  if (!boxed(file)) { await run(dest, ''); return; }
  const dir = mkdtempSync(path.join(path.dirname(dest), '.box-'));
  const to = path.join(dir, path.basename(dest));
  try {
    await run(to, dir);
    if (!existsSync(to)) return;
    if (!plainOutput(to)) throw new Error('工具写出来的不是普通文件');
    renameSync(to, dest);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const IMAGE_MAX = 80 << 20;
/** 交给 sharp 的图：它自己按路径打开文件，绕过了目录护栏，成员的图一律先由我们读出来再给它。 */
export async function imageSource(file) {
  if (!boxed(file)) return file;
  const st = await fsp.stat(file);
  if (!st.isFile() || st.size > IMAGE_MAX) throw new Error('图片过大');
  return fsp.readFile(file);
}
