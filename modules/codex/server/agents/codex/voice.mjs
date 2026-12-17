// 语音消息：输入栏里按住说的那一段（附件 kind:'voice'）不当文件列给 Codex 用工具去看，
// 而是作为 localAudio 输入直接交给模型听。只有模型目录里标了 audio 的型号收——别的型号拿到这段录音只会回一句「听不了」，
// 所以发之前先查，不收就照实拒掉。
// 订阅通道透传 Responses，只接受服务明确声明的音频能力。

import { cachedModels } from '../../models/catalog.mjs';

const VOICE_FILE = /\.wav$/i;      // 前端录的是 16kHz 单声道 WAV（实测 Codex 收）
const MAX_PEAKS = 64;
const MAX_MS = 3_600_000;

/** 请求里一条附件的语音字段（时长、波形柱）；不是语音返回 {}。波形只是画气泡用的，夹到 0..1、最多 64 根。 */
export function voiceFieldsOf(item) {
  if (!item || item.kind !== 'voice' || !VOICE_FILE.test(String(item.path || ''))) return {};
  const ms = Math.max(0, Math.min(MAX_MS, Math.round(Number(item.ms) || 0)));
  const peaks = (Array.isArray(item.peaks) ? item.peaks : []).slice(0, MAX_PEAKS)
    .map((v) => Math.max(0, Math.min(1, Math.round((Number(v) || 0) * 1000) / 1000)));
  return { voice: true, ms, peaks };
}

/** 这一轮附件里的语音（已整理成 userAttachments 的形状）→ 路径数组。 */
export const voicePaths = (userAttachments) => (userAttachments || []).filter((a) => a && a.kind === 'voice').map((a) => a.path);

/** 这个号上的这个型号收不收音频。目录没拉到当不收（宁可拒，也不让模型对着一段它听不了的录音瞎答）。 */
export function hearsAudio(accountId, model, { viaHub = false, spec } = {}) {
  if (viaHub) return Array.isArray(spec?.inputModalities) && spec.inputModalities.includes('audio');
  const m = (cachedModels(accountId) || []).find((x) => x.model === model || x.id === model);
  return !!m && Array.isArray(m.inputModalities) && m.inputModalities.includes('audio');
}

/** 不收音频时这一轮的结果（同 runTurn 失败时的形状）。 */
export function voiceRefused(threadId) {
  return { text: '', threadId: threadId || null, status: 'failed', isError: true, errorMsg: '这个型号不能直接听语音，换一个支持语音的型号（如 GPT-6.3 Astra）再发', usage: null };
}
