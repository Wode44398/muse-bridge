// @ts-check
// 数值行：几十档以内用步进；范围大的、可以留空的（不限、跟随默认）直接填。
import { t } from '../../lib/i18n.js';

/** @typedef {{ min?: number, max?: number, step?: number, empty?: string }} Range */
/** 步进走得完：有头有尾、不超过三十档，也没有「空着」这个值 @param {Range} r */
export const steppable = (r) => r.empty === undefined && r.min !== undefined && r.max !== undefined && (r.max - r.min) / (r.step || 1) <= 30;
/** 框里写的字 → 值。空着是 null @param {string} s */
export const readNumber = (s) => (s.trim() ? Number(s.trim()) : null);
/** 不合格的原因；合格回空串 @param {Range} r @param {string} s */
export function numberCheck({ min, max, step = 1, empty }, s) {
  const v = s.trim();
  if (!v) return empty === undefined ? t('请填写数字') : '';
  const n = Number(v);
  if (!/^-?\d+(\.\d+)?$/.test(v) || (Number.isInteger(step) && Number.isInteger(min ?? 0) && !Number.isInteger(n))) return Number.isInteger(step) ? t('需为整数') : t('需为数字');
  if (min !== undefined && max !== undefined && (n < min || n > max)) return t('需在 {a} 到 {b} 之间', { a: min, b: max });
  if (min !== undefined && n < min) return t('不能小于 {n}', { n: min });
  return max !== undefined && n > max ? t('不能大于 {n}', { n: max }) : '';
}
