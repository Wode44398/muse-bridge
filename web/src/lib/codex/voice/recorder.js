// Codex 输入栏的录音器：只管「此刻音量多大、录了多久、最后交出一条语音」，给波形条（VoiceStrip）逐帧取数。
// 采集用 Antigravity 那一套（lib/agy/voice-recorder.js）：安卓离线壳走原生 BridgeVoice，其余走 Web Audio，
// 产出 16kHz 单声道 16-bit WAV——Codex 的 localAudio 实测收这个格式。两页共用同一份采集，只是各自的交互和画法不同。
//
// 起点是开麦完成的那一刻（start() 里记 performance.now()），之后 sample(now) 用 rAF 给的时刻算录了多久：
// 主线程卡一下之后，波形、时长、音量都照实际过去的时间补上，不会整体晚一拍。两个时刻理应同一根轴，差得离谱就退回「第一次回调起算」。
import { createVoiceRecorder } from '../../agy/voice-recorder.js';
import { STEP, MAX_MS, peaksOf, voiceFileName, levelOf } from './level.js';

export { voiceErrorMessage } from '../../agy/voice-recorder.js';

/**
 * @param {{ onAutoStop?: () => void }} o  onAutoStop：录到上限时调一次（调用方照「松开」处理）
 */
export function createRecorder({ onAutoStop = null } = {}) {
  const rec = createVoiceRecorder();
  const samples = [];            // 每 STEP 毫秒一格
  let t0 = -1, ms = 0, lastAt = -1;
  let cur = 0, live = 0;         // 正在形成的那一格的峰值；平滑过的即时音量（小球、键外那一圈）
  let done = false, capped = false;

  /** 开麦。拿不到权限 / 没有设备时抛错；等权限的工夫里已经取消，返回 false。 */
  async function start() {
    const r = await rec.start();
    if (!r || r.cancelled || done) return false;
    t0 = performance.now();
    return true;
  }

  /** 每帧调一次：把到这一刻为止该有的格子补齐。返回 { ms, live, head }（head = 正在形成的那一格）。 */
  function sample(now) {
    if (done) return { ms, live, head: cur };
    if (t0 < 0 || Math.abs(now - t0) > 36e5) t0 = now;
    ms = Math.max(0, now - t0);
    const dt = lastAt < 0 ? 1 / 60 : Math.min(0.5, Math.max(0, (now - lastAt) / 1000));
    lastAt = now;
    const v = levelOf(rec.rawLevel());
    cur = Math.max(cur, v);
    const want = Math.floor(ms / STEP);
    while (samples.length < want) { samples.push(cur); cur = v; }
    // 小球和键外那一圈跟着走的音量：抹平一点（约 60ms 追上），不然一帧一跳
    live += (v - live) * Math.min(1, dt * 16);
    if (ms >= MAX_MS && !capped) { capped = true; onAutoStop?.(); }
    return { ms, live, head: cur };
  }

  /**
   * 收尾，交出这一条：{ name, mime, ms, peaks, blob }。时长和波形当场就有（气泡马上能画）；
   * blob 是个 Promise——原生录音器要等它把文件落好才取得到，没录到东西时给 null。
   */
  function finish() {
    done = true;
    // 时长用画面上走的那个（从开麦完成起算）：采集器自己报的时长把等麦克风权限的工夫也算进去了
    const length = Math.round(ms);
    let stopped = null;
    try { stopped = rec.stop(); } catch {}      // 当场停：麦克风在松开的这一刻就放掉
    const blob = Promise.resolve(stopped).then((r) => (r && r.blob && r.blob.size ? r.blob : null), () => null);
    return { name: voiceFileName(length), mime: 'audio/wav', ms: length, peaks: peaksOf(samples, length), blob };
  }

  function cancel() {
    done = true;
    try { rec.cancel(); } catch {}
  }

  return {
    samples, start, sample, finish, cancel,
    get ms() { return ms; },
  };
}
