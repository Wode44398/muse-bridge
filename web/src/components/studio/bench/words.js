// 工作台里的名字：工具名、「这一版是怎么来的」。
import { t, tc } from '../../../lib/i18n.js';

export const toolName = (id) => ({ select: t('选取'), cutout: t('抠图'), vector: t('矢量'), reframe: t('画幅'), upscale: tc('studio', '放大') }[id] || id);

/** 版本说明（opOf 的结果 → 一个短语）：生成 · 改写 · 局部改写 · 抠图 · 矢量 · 画幅 · 16:9 · 放大 · 4K */
export function opLabel(op) {
  const base = { gen: t('生成'), edit: t('改写'), select: t('局部改写'), cutout: t('抠图'), vector: t('矢量'), reframe: t('画幅'), upscale: tc('studio', '放大') }[op?.k] || t('改写');
  return op?.arg ? base + ' · ' + op.arg : base;
}
/** 版本说明前面那枚线稿 */
export const opIcon = (op) => ({ gen: 'image', edit: 'edit', select: 'select', cutout: 'cutout', vector: 'vector', reframe: 'reframe', upscale: 'upscale' }[op?.k] || 'edit');
