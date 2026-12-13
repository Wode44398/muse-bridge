// 语音消息的几样纯函数：把录下的音量收成气泡里的柱子、时长怎么写、文件怎么起名。不碰 DOM / Svelte，有单测。

export const STEP = 50;          // 每 50ms 记一格音量（录音时波形一秒走 20 格）
export const MIN_MS = 500;       // 录了不到这么久的不发（刚按住就松了）
export const MAX_MS = 300_000;   // 一条最长 5 分钟（录音器到点自己停）

/**
 * 线性音量（RMS，0..1）→ 画波形用的高度（0..1）。按分贝走：−52dB 以下是底，−8dB 到顶。
 * 人说话的响度本来就是按倍数变的，照线性值画，轻声几乎看不见、稍响就顶满。
 */
export function levelOf(rms) {
  if (!(rms > 0)) return 0;
  const db = Math.max(0, Math.min(1, (20 * Math.log10(rms) + 52) / 44));
  return Math.pow(db, 1.5);      // 再把上半截拉开一点：一句话里的轻重才分得出来
}

/** 气泡里画几根柱子：时长越长气泡越长（3 秒 ≈ 23 根，20 秒以上封顶 56 根）。 */
export const barCount = (ms) => Math.max(16, Math.min(56, Math.round(16 + (ms / 1000) * 2.4)));

/**
 * 把每 50ms 一格的音量收成 n 根柱子。每根取这一段的平均，再把「最轻 … 最响」拉开到 0.14 … 1：
 * 真人说话时音量大多挤在上半截，照原值画出来是一排差不多高的柱子，看不出哪里停顿、哪里重音。
 * 整段都很轻（最响的也不到 0.25）时不拉开，免得把底噪放大成满格。
 */
export function peaksOf(samples, ms) {
  const n = barCount(ms);
  const out = new Array(n).fill(0);
  if (!samples.length) return out;
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * samples.length) / n), b = Math.max(a + 1, Math.floor(((i + 1) * samples.length) / n));
    let sum = 0, c = 0;
    for (let k = a; k < b && k < samples.length; k++) { sum += samples[k]; c++; }
    out[i] = c ? sum / c : 0;
  }
  const hi = Math.max(...out), lo = Math.min(...out);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  if (hi < 0.25) return out.map((v) => r3(v / 0.25));
  const span = Math.max(0.08, hi - lo);
  return out.map((v) => r3(0.14 + 0.86 * Math.pow(Math.max(0, (v - (hi - span)) / span), 1.5)));
}

/** 0:07、1:23 */
export function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/** 语音文件名带着时长：侧车里没记到（别处打开、老记录）时也能认出这是语音、多长。 */
export const voiceFileName = (ms) => `codex-voice-${Math.max(0, Math.round(ms))}ms.wav`;
const NAME_RE = /codex-voice-(\d+)ms\.wav$/i;      // 上传后磁盘上的名字前面多一段时间戳
/** 路径或文件名 → 时长毫秒；不是语音文件返回 null。 */
export function voiceMsOfName(name) {
  const m = NAME_RE.exec(String(name || ''));
  return m ? Number(m[1]) : null;
}

/** 没有波形记录时的柱子：按路径算出一条稳定的起伏（同一条语音每次画出来一样）。 */
export function fallbackPeaks(seed, ms) {
  const n = barCount(ms);
  let h = 2166136261;
  for (const c of String(seed || '')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const out = [];
  for (let i = 0; i < n; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) + i;
    const r = ((h >>> 8) & 0xffff) / 0xffff;
    const edge = Math.min(1, Math.min(i + 1, n - i) / 3);
    out.push(Math.round((0.25 + 0.75 * r) * edge * 1000) / 1000);
  }
  return out;
}
