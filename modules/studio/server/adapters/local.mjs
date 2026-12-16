// local 方言（图像）：本机 Qwen Image 2.1 worker（local-image.mjs；部署 / 启停在 /api/vertex/local-image/*，只有管理员）。
// 装了「本机模型」插件并接管时（model-services 的 takeover: { studio: 'local' }），状态与生成改走插件，启停归插件。
// 参数原样交给 generationSettings 校验（坏值整单 400）。续改：当前给的素材，没给就拿续改链上一张出图（同旧 handleLocalImage）。

import { LOCAL_IMAGE_MODEL, localImageStatus, generateLocalImage, generationSettings } from './local-image.mjs';
import { AdapterError } from './http.mjs';

export const localAdapter = {
  dialect: 'local',
  kinds: ['image'],

  async test() {
    const s = await localImageStatus();
    if (s.managedBy) {
      const who = s.managedBy.pluginName;
      if (s.state === 'error') throw new AdapterError(s.error || `「${who}」插件报错`);
      if (s.state === 'ready' || s.state === 'busy') return { detail: `模型就绪（由「${who}」插件管理）` };
      if (s.state === 'starting') return { detail: s.phase === 'queued' ? `排队等显卡（由「${who}」插件管理）` : `正在加载模型（由「${who}」插件管理）` };
      return { detail: `由「${who}」插件管理，生成时自动加载` };
    }
    if (!s.installed) throw new AdapterError('本机尚未安装模型。请先安装「本机模型」插件，再在插件中安装模型。');
    if (s.state !== 'ready') return { detail: s.state === 'off' ? '已安装，未启动' : `状态：${s.state}` };
    return { detail: '模型就绪' };
  },

  async listModels() { return [{ id: LOCAL_IMAGE_MODEL, label: 'Qwen Image 2.1 · 本机', kind: 'image' }]; },

  async run(req, provider, ctx) {
    const p = req.params || {};
    const opts = generationSettings({ ...p, negativePrompt: req.negative || '' });
    let images = req.inputs.filter((x) => x.role === 'edit' || x.role === 'ref').map((x) => x.data);
    if (!images.length && req.thread?.turns?.length) images = [req.thread.turns[req.thread.turns.length - 1].data];
    if (images.reduce((n, b) => n + b.length, 0) > 100_000_000) throw new AdapterError('参考图总大小超出上限');
    const results = await generateLocalImage({
      prompt: req.prompt, images, aspectRatio: p.aspectRatio || 'auto', imageSize: p.imageSize || '2K', width: p.width, height: p.height, ...opts,
      onProgress: (s) => ctx.progress({
        progress: s.steps ? Math.min(0.99, ((s.batchIndex || 1) - 1 + (s.step || 0) / s.steps) / (s.count || 1)) : undefined,
        detail: { step: s.step || 0, steps: s.steps || 0, batchIndex: s.batchIndex || 1, count: s.count || 1, phase: s.phase || '',
          // 被插件接管时：queued 排队等显卡 / loading 加载模型（pct 0–100）
          ...(Number.isFinite(s.pct) ? { pct: Math.max(0, Math.min(100, Math.round(s.pct))) } : {}), ...(s.note ? { note: String(s.note).slice(0, 120) } : {}) },
      }),
    });
    return { assets: results.map(({ bytes, mime, ...details }) => ({ bytes, mime, meta: details })) };
  },
};
