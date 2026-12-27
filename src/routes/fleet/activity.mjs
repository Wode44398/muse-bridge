// 平台只需要知道能否休眠。不要返回任务名、文件名、设备、会话或用户标识。
import { busTap } from '../../runtime/bus.mjs';
import { countLiveGens } from '../../runtime/gen.mjs';
import { modulePendingWork, moduleRunActivity } from '../../modules/registry.mjs';
import { scheduledPluginJobs, hasRunningPluginJob } from '../../plugins/schedule.mjs';
import { hasQueuedMessages } from '../../runtime/claude-queue.mjs';
import { scheduledResumes } from '../../runtime/limit-resume.mjs';
import { netProbeTimes } from '../../runtime/net-resume.mjs';
import { routineRunning, scheduledRoutineRuns } from '../../runtime/routines-runner.mjs';
import { hasOpenTerminal } from '../../runtime/claude-term.mjs';
import { hasDeviceTerminal } from '../../runtime/device-term.mjs';
import { onlineDeviceIds, deviceRuntime } from '../../runtime/device-control.mjs';
import { hasPrDuty } from '../../runtime/pr-monitor.mjs';
import { hasInflightRequest } from '../../runtime/loop-monitor.mjs';
import { hasRunningCompression } from '../file-derived.mjs';

// 仅统计请求实际在途的时间。分块之间的空隙仍需平台的空闲时间窗覆盖。
const isTransfer = (path) => /^\/(?:s|download)\/|^\/api\/(?:.*\/)?(?:files?|upload(?:-chunk)?|download|artifact|media|share-space)(?:\/|$)/.test(path);
const limitations = ['detached-processes', 'unreported-plugin-jobs', 'between-transfer-chunks', 'module-fallback-counts-as-busy'];

function signal(read) {
  try { return read(); } catch { return null; }
}

export function createActivityProbe() {
  // 注册早于扩展启动及 Studio 续跑。无需打开工作室、读作品库或启动任何引擎。
  const media = new Set();
  const dispose = busTap((owner, event) => {
    if (event?.type !== 'studio.job' || !event.id) return;
    const key = owner + '/' + event.id;
    if (['done', 'error', 'canceled'].includes(event.state)) media.delete(key);
    else media.add(key);
  });

  async function read() {
    // 只问已加载扩展的在跑钩子。等异步探针返回后再取本进程的状态，缩短误判窗口。
    const [extra, pending] = await Promise.all([moduleRunActivity().catch(() => null), modulePendingWork().catch(() => null)]);
    const work = {
      turns: signal(() => countLiveGens() > 0),
      extensions: extra ? extra.count > 0 : null,
      background: pending ? pending.busy : null,
      queued: signal(hasQueuedMessages),
      routines: routineRunning.size > 0,
      pluginJobs: signal(hasRunningPluginJob),
      terminals: signal(() => hasOpenTerminal() || hasDeviceTerminal()),
      devices: signal(() => onlineDeviceIds().some((id) => deviceRuntime(id).inflight > 0)),
      transfers: signal(() => hasRunningCompression() || hasInflightRequest(isTransfer)),
      media: media.size > 0,
    };
    // 各来源的下次执行时刻。读不到为 null，和「没有计划」（空数组）分开。
    const plans = [signal(scheduledRoutineRuns), signal(() => [...scheduledResumes(), ...netProbeTimes()]), signal(scheduledPluginJobs)];
    const [enabledRoutines, autoResume, pluginSchedules] = plans.map((list) => list && list.length > 0);
    // 约了稍后继续、或在守着 PR，但说不出一个能提前唤醒的时刻：有这类就一直开着
    const standing = { agentWakeups: pending ? pending.planned : null, pullRequests: signal(hasPrDuty) };
    const schedule = { enabledRoutines, autoResume, pluginSchedules, ...standing };
    const times = plans.flatMap((list) => list || []).filter((at) => at !== null);
    const signals = { ...work, ...schedule };
    return {
      busy: Object.values(work).includes(true),
      scheduled: Object.values(schedule).includes(true),
      // wakeable：所有计划的时刻都说得清，平台可以放心让实例睡到 nextAt 之前。只有手动任务时 nextAt 为 null，不需要唤醒。
      wakeable: plans.every(Array.isArray) && times.every(Number.isFinite) && !Object.values(standing).some((v) => v !== false),
      nextAt: times.length ? Math.min(...times) : null,
      unknown: !extra || extra.unknown || Object.values(signals).includes(null),
      signals, limitations,
    };
  }
  return { read, dispose };
}
