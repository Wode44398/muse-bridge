// 整机处理器占用：两次读取之间的平均值，整机为 100。os.loadavg() 在 Windows 上恒为 0，不能当占用用。
// 不自己计时：有人看概况时才有人问，两次问之间就是采样间隔。
import os from 'node:os';

const MIN_MS = 1000;        // 几个页面同时在问时，间隔太短的平均值没有意义，沿用上一次的
const MAX_MS = 60_000;      // 隔了太久：平均到的是没人看的那一段，不算此刻。回 null，看的人隔一秒再问就有了

function times(cpus) {
  let busy = 0, all = 0;
  for (const { times: x } of cpus) {
    const sum = x.user + x.nice + x.sys + x.irq + x.idle;
    all += sum;
    busy += sum - x.idle;
  }
  return { busy, all };
}

/** @returns {(now?: number) => number | null} 头一次问、或隔了太久再问时回 null */
export function cpuReader(read = () => os.cpus()) {
  let last = null, value = null;
  return (now = Date.now()) => {
    if (last && now - last.at < MIN_MS) return value;
    const t = { ...times(read()), at: now };
    const fresh = last && now - last.at <= MAX_MS && t.all > last.all;
    value = fresh ? Math.min(100, Math.max(0, Math.round(((t.busy - last.busy) / (t.all - last.all)) * 1000) / 10)) : null;
    last = t;
    return value;
  };
}
export const cpuPercent = cpuReader();
