// 续聊前的「单写者」判活：同一个 Claude 会话若正被 bridge 之外的活进程持有（官方 Desktop、
// 终端里的 claude CLI），bridge 再 resume 就会分叉 jsonl——对方进程内存里还是旧链，下一轮挂在
// 自己的叶子上，bridge 这一轮在「叶子→parentUuid 主链」重建里直接消失；对方正在生成时两边还会
// 并发追加同一个文件。
//
// 判据是 CLI 自己维护的本机会话注册表 ~/.claude/sessions/<pid>.json（除子会话外无条件登记，
// 进程退出即删）。bridge 自己拉起的 SDK 进程 entrypoint 是 sdk-*，不算外部持有者。
// 注册表读不了/格式不对一律 fail-open（返回 null），不因判活故障挡住正常续聊。

import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const REG_DIR = path.join(os.homedir(), '.claude', 'sessions');

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e?.code === 'EPERM'; }   // EPERM = 进程在、只是没权限发信号
}

const LABELS = { 'claude-desktop': 'Claude Desktop', cli: 'Claude Code 终端' };

// 返回 { pid, entrypoint, label, status, name } 或 null（没有外部持有者）。
export function findExternalHolder(sessionId, regDir = REG_DIR) {
  if (!sessionId) return null;
  let files;
  try { files = readdirSync(regDir).filter((f) => /^\d+\.json$/.test(f)); } catch { return null; }
  for (const f of files) {
    let j;
    try { j = JSON.parse(readFileSync(path.join(regDir, f), 'utf8')); } catch { continue; }
    if (!j || j.sessionId !== sessionId) continue;
    const ep = String(j.entrypoint || '');
    if (ep.startsWith('sdk-')) continue;           // bridge 自己（及其他 SDK 宿主）的进程
    const pid = Number(j.pid);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !pidAlive(pid)) continue;
    return {
      pid,
      entrypoint: ep || 'unknown',
      label: LABELS[ep] || ep || '另一个 Claude 进程',
      status: j.status === 'busy' ? 'busy' : 'idle',
      name: typeof j.name === 'string' ? j.name : '',
    };
  }
  return null;
}

// —— 接管：结束「Desktop 里只是开着、没在生成」的那个进程，让 bridge 续聊 ——
// Desktop 启动时会自动选中最近的会话并在后台预热一个 `claude --resume=<id>`（用户没在那边打过字也会占着），
// 单写者判活据此挡住 bridge。空闲（idle）的 Desktop 进程内存里没有未落盘的东西，结束它不丢数据；
// Desktop 下次在那边发消息会重新 resume、读到含 bridge 这几轮的完整 transcript。
// 只接管 Desktop 的空闲进程：正在生成（busy）的会真分叉；终端 CLI 是用户亲手开的，不替人关。
export function canTakeOver(holder) {
  return !!holder && holder.entrypoint === 'claude-desktop' && holder.status === 'idle';
}

async function cmdlineOf(pid) {
  if (process.platform === 'win32') {
    return await new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
      { timeout: 10_000, windowsHide: true }, (err, out) => resolve(err ? '' : String(out || '').trim()));
    });
  }
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); } catch { return ''; }
}

// 返回 { ok: true } 或 { ok: false, reason }。pid 必须仍是这个会话的 Desktop 空闲持有者，且命令行里确有
// `--resume=<sessionId>`（防 pid 复用误杀）。只结束这一个进程，不带 /T 连坐子树（见 taskkill 误杀的旧账）。
export async function releaseExternalHolder(sessionId, pid, {
  regDir = REG_DIR,
  readCmdline = cmdlineOf,
  kill = (p) => process.kill(p),
  waitMs = 5000,
} = {}) {
  const holder = findExternalHolder(sessionId, regDir);
  if (!holder || holder.pid !== pid) return { ok: true, already: true };   // 已经不占了
  if (!canTakeOver(holder)) return { ok: false, reason: holder.status === 'busy' ? 'busy' : 'not_desktop' };
  const cmd = await readCmdline(pid);
  if (!cmd || !cmd.includes(`--resume=${sessionId}`)) return { ok: false, reason: 'cmdline_mismatch' };
  try { kill(pid); } catch (e) { if (e?.code !== 'ESRCH') return { ok: false, reason: 'kill_failed' }; }
  const until = Date.now() + waitMs;
  while (pidAlive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  if (pidAlive(pid)) return { ok: false, reason: 'still_alive' };
  // 强杀不会走 CLI 的退出清理，登记文件留着；进程已死、判活本来就跳过它，顺手删掉免得 pid 复用后误认
  try {
    const f = path.join(regDir, `${pid}.json`);
    const j = JSON.parse(readFileSync(f, 'utf8'));
    if (j && j.sessionId === sessionId) rmSync(f, { force: true });
  } catch {}
  return { ok: true };
}
