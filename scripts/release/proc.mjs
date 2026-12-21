// 进程相关的真实实现：查创建时间、列进程、按创建时间核对后结束进程树。执行者和锁都经这里，测试里整个换成假的。
//
// 不用 taskkill /T：它只按父进程号找子孙。父进程早已退出、父进程号悬空的进程很多（bridge 的 wscript 启动链就是），
// 谁拿到那个号再被 /T，就把整条 bridge 链一起带走。这里一律先取进程表，从根往下只认创建时间不早于父进程的子孙
// （src/runtime/proc-tree.mjs 的同一套规则），根本身还要先按 PID + 创建时间认准是自己起的那个。
import { spawnSync } from 'node:child_process';
import { descendantsOf, processTable, killChildTreeSafe } from '../../src/runtime/proc-tree.mjs';

// -EncodedCommand：脚本里的双引号、反引号经命令行传给 powershell.exe 会被拆坏，编码后原样到达
const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'];
// 输出里可能有中文路径：先把控制台输出编码定成 UTF-8，node 才能按 utf8 读对
const UTF8 = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;';
const SAME_TIME_MS = 1500;

export function ps(script, { timeoutMs = 60000, env } = {}) {
  const enc = Buffer.from(UTF8 + script, 'utf16le').toString('base64');
  const r = spawnSync('powershell.exe', [...PS, enc], { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, env });
  return { code: r.status ?? -1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

export function alive(pid) {
  if (!Number(pid)) return false;
  try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function startTime(pid) {
  if (!Number(pid)) return null;
  const r = ps(`try { [System.Diagnostics.Process]::GetProcessById(${Number(pid)}).StartTime.ToUniversalTime().ToString('o') } catch { '' }`, { timeoutMs: 30000 });
  return r.out || null;
}

// [{ pid, created, path, commandLine }]
export function listProcesses(name) {
  if (!/^[\w.-]+$/.test(name)) throw new Error(`进程名不合法：${name}`);
  const r = ps(`Get-CimInstance Win32_Process -Filter "Name='${name}'" | ForEach-Object { "{0}\`t{1}\`t{2}\`t{3}" -f $_.ProcessId, $_.CreationDate.ToUniversalTime().ToString('o'), $_.ExecutablePath, $_.CommandLine }`);
  return r.out.split(/\r?\n/).filter(Boolean).map((l) => {
    const [pid, created, path, ...cmd] = l.split('\t');
    return { pid: Number(pid), created, path, commandLine: cmd.join('\t') };
  });
}

// 纯函数：根按 PID + 创建时间认准之后，列出要结束的整棵树；认不准就给出原因、不列任何进程
export function planKill(rootPid, rootCreated, table) {
  if (!rootCreated) return { result: 'no-start-time', pids: [] };
  const root = table.find((p) => p.pid === Number(rootPid));
  if (!root) return { result: 'gone', pids: [] };
  const want = new Date(rootCreated).getTime();
  if (!Number.isFinite(want) || Math.abs(root.created - want) > SAME_TIME_MS) return { result: 'reused', pids: [] };
  return { result: 'kill', pids: descendantsOf(root.pid, table) };
}

// 结束「按 PID + 创建时间认准的那个进程」及其按创建时间核对过的子孙。创建时间不知道就不动手。
export async function killTreeVerified(pid, created, { table = processTable } = {}) {
  let rows;
  try { rows = await table(); } catch (e) { return { result: 'no-table', killed: [], error: String(e.message || e) }; }
  const plan = planKill(pid, created, rows);
  if (plan.result !== 'kill') return { result: plan.result, killed: [] };
  const killed = [];
  // 先结束子孙再结束根：根先没了，子孙的父进程号就悬空了
  for (const p of plan.pids.slice().reverse()) {
    try { process.kill(p, 'SIGKILL'); killed.push(p); } catch {}
  }
  return { result: 'killed', killed };
}

export const realProc = { pid: process.pid, alive, startTime, listProcesses, killTreeVerified, killChildTreeSafe };
