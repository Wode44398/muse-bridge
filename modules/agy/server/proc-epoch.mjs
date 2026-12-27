// 每个 agy 数据目录当前那个常驻进程是什么时候起来的。
//
// agy 转入后台的命令（run_command 的后台任务）是它进程里的子任务：进程一换（bridge 重启、agy 崩溃重拉），
// 它们就没了，但 .db 里那一步常常一直停在 RUNNING（没被重新打开的会话不会有人去收尾），
// 界面会永远显示「后台任务在跑」，空闲重启也会被它一直拦着。比进程启动更早发起的后台命令一律当作已中断。
//
// 还没记到（agy 进程还没起来）时用 bridge 自己的启动时间兜底：agy 是 bridge 的子进程，bridge 一重启它也跟着重来。
import path from 'node:path';

// 进沙箱的成员一个账号一个进程、共用一份数据目录：按最早还活着的那个算，别把别的进程里还在跑的命令当成断了的。
const starts = new Map(); // 规范化的数据目录 → 进程就绪时间（毫秒），几个进程的取最早
const alive = new Map();  // 规范化的数据目录 → Map(进程 → 就绪时间)
const BRIDGE_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);

const keyOf = (dataDir) => path.resolve(String(dataDir || '')).toLowerCase();

export function noteAgyProcessStart(dataDir, ms = Date.now(), who = null) {
  if (!dataDir) return;
  const key = keyOf(dataDir), at = Number(ms) || Date.now();
  if (!who) { starts.set(key, at); return; }
  if (!alive.has(key)) alive.set(key, new Map());
  alive.get(key).set(who, at);
  starts.set(key, Math.min(...alive.get(key).values()));
}
/** 几个进程共用一份数据目录时，其中一个没了。 */
export function noteAgyProcessGone(dataDir, who) {
  const key = keyOf(dataDir), m = alive.get(key);
  if (!m?.delete(who)) return;
  if (m.size) starts.set(key, Math.min(...m.values())); else alive.delete(key);
}

/** 比这个时间更早发起的后台命令不可能还活着 */
export function agyProcessEpoch(dataDir) {
  if (!dataDir) return BRIDGE_STARTED_AT;
  return starts.get(keyOf(dataDir)) || BRIDGE_STARTED_AT;
}
