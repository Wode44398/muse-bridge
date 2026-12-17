// 后台 shell / Monitor 任务的输出末尾（任务面板展开一条命令时看的那段）。
//
// 首选这一轮活着的控制通道（控制请求 get_task_output，见 agents/claude/controls.mjs 的 taskOutput）；
// 通道不在（这一轮已收、进程已退）时退回读 CLI 自己落的输出文件
// <tmp>/claude/<项目哈希>/<sid>/tasks/<taskId>.output——后台 shell 跑着时也是往这里写。
// 两条路给前端的形状相同：{ output, totalBytes, truncated, live }。
import { openSync, readSync, closeSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { TASK_ROOTS, isTaskOutputPath } from './tool-summary.mjs';

// 与 get_task_output 同口径：最多给末尾 8 KiB
export const TAIL_BYTES = 8 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const SID_RE = /^[0-9a-fA-F-]{8,}$/;

// 终端控制序列（颜色、光标移动、OSC 标题）界面上只会是乱码：按纯文本显示前剥掉。
// \r 单独出现（进度条原地刷新）只留最后一段，与终端里看到的一致。
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
export function cleanTaskOutput(s) {
  const t = String(s == null ? '' : s).replace(ANSI_RE, '');
  return t.split('\n').map((line) => {
    const body = line.endsWith('\r') ? line.slice(0, -1) : line;
    const i = body.lastIndexOf('\r');
    return i >= 0 ? body.slice(i + 1) : body;
  }).join('\n');
}

// 控制通道回包 → 前端形状。0.3.347 起回包带 task_id：和请求的不一致说明是同一会话另一个客户端的回包，丢掉（null）。
export function fromControlReply(r, taskId) {
  if (!r || typeof r !== 'object' || typeof r.output !== 'string') return null;
  if (r.task_id && String(r.task_id) !== String(taskId)) return null;
  const total = Number(r.total_bytes);
  return { output: cleanTaskOutput(r.output), totalBytes: Number.isFinite(total) ? total : Buffer.byteLength(r.output), truncated: !!r.truncated, live: true };
}

// 找这条任务的输出文件：项目哈希目录名不可知，逐个看任务根下的子目录。sid / taskId 都按白名单校验过，
// 拼出来的路径不会离开任务根（再过一道 isTaskOutputPath）。roots 可注入，测试用。
export function findTaskOutputFile(sid, taskId, roots = TASK_ROOTS) {
  if (!SID_RE.test(String(sid || '')) || !ID_RE.test(String(taskId || ''))) return null;
  for (const root of roots) {
    let names = [];
    try { names = readdirSync(root); } catch { continue; }
    for (const n of names.slice(0, 2000)) {
      const f = path.join(root, n, sid, 'tasks', taskId + '.output');
      try { if (statSync(f).isFile() && (roots !== TASK_ROOTS || isTaskOutputPath(f))) return f; } catch { /* 不在这个项目下 */ }
    }
  }
  return null;
}

// 读文件末尾 max 字节。从中间切开时开头可能落在 UTF-8 多字节字符中间：跳过开头的续字节再解码。
export function readTaskOutputTail(file, max = TAIL_BYTES) {
  let fd;
  try {
    const st = statSync(file);
    if (!st.isFile()) return null;
    const size = st.size;
    const start = Math.max(0, size - max);
    const buf = Buffer.alloc(size - start);
    fd = openSync(file, 'r');
    const n = readSync(fd, buf, 0, buf.length, start);
    let from = 0;
    if (start > 0) while (from < n && from < 4 && (buf[from] & 0xc0) === 0x80) from++;
    return { output: cleanTaskOutput(buf.toString('utf8', from, n)), totalBytes: size, truncated: start > 0, live: false };
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ } }
}
