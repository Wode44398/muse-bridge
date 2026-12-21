// 拉起脱离当前进程树的执行者。
// · 经 WMI（Win32_Process.Create）起：新进程的父亲是 WmiPrvSE，不在 bridge 或会话的进程树里，
//   bridge 重启结束自己的子进程时带不走它，会话收尾时也不算会话的后台任务；
// · 外面包一层 conhost.exe --headless：默认终端是 Windows Terminal 时，新控制台会交给一个共用的
//   WindowsTerminal.exe -Embedding 托管，它一退出挂在上面的进程全被关掉（idle-restart.ps1 的等待脚本就这么无声死过）。
import path from 'node:path';
import { ps } from './proc.mjs';
import { writeJson } from './store.mjs';

// 执行者经 WMI 起来时拿到的是注册表里的默认环境，不是会话的：把找得到 node / git / npm 和临时目录要用的几项带过去，
// 会话里别的变量（代理地址之类）不带
const ENV_KEYS = ['PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'ComSpec', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)'];

export function snapshotEnv(env = process.env) {
  const out = {};
  for (const k of ENV_KEYS) {
    const hit = Object.keys(env).find((x) => x.toLowerCase() === k.toLowerCase());
    if (hit && env[hit]) out[k] = env[hit];
  }
  return out;
}

const quote = (s) => {
  s = String(s);
  if (s.includes('"')) throw new Error(`参数里不能有双引号：${s}`);
  return /[\s&()^|<>]/.test(s) ? `"${s}"` : s;
};

export function buildCommandLine({ node = process.execPath, script, args = [], systemRoot = process.env.SystemRoot || 'C:\\Windows' }) {
  const conhost = path.join(systemRoot, 'System32', 'conhost.exe');
  return [conhost, '--headless', node, script, ...args].map(quote).join(' ');
}

// 返回 conhost 的 PID（执行者 node 的 PID 由它自己写进锁文件）
export function spawnDetached({ script, args, cwd, envFile }) {
  if (envFile) writeJson(envFile, snapshotEnv());
  const commandLine = buildCommandLine({ script, args });
  // 命令行经环境变量交给 PowerShell，不拼进脚本：路径里的空格、引号不用再转义一层
  const r = ps('$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:BR_CMDLINE; CurrentDirectory = $env:BR_CWD }; "$($r.ReturnValue) $($r.ProcessId)"',
    { env: { ...process.env, BR_CMDLINE: commandLine, BR_CWD: cwd }, timeoutMs: 60000 });
  const m = /^(\d+) (\d+)/m.exec(r.out);
  if (!m || m[1] !== '0') return { ok: false, commandLine, out: r.out || r.err };
  return { ok: true, pid: Number(m[2]), commandLine };
}

export function applyEnvFile(env, file, readJson) {
  const saved = readJson(file);
  if (!saved) return false;
  for (const [k, v] of Object.entries(saved)) if (v) env[k] = v;
  return true;
}
