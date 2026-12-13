// 工作台的工具按目录卡的真能力点亮（方案 §13.1）。只认后端真有的五样接口；没有哪个模型做得了的工具整个不出现。
//   选取：卡上 inputs.mask（任务素材 role:'mask'，要配正好一张 edit）
//   抠图：background 参数有 transparent 选项
//   矢量：task 参数有 svg 选项
//   画幅：有比例参数（aspectRatio 枚举 / format:'aspect' 枚举 / type:'size' 的比例格）
//   放大：task 参数有 upscale 选项；档位 = imageSize 里放大时成立的那几档
// 五样都是「按当前这一版改」，所以都要卡收「改这张图」（edit）。
import { optionOk } from '../params.js';
import { sizeGrid } from '../size.js';

export const TOOLS = ['select', 'cutout', 'vector', 'reframe', 'upscale'];

const specOf = (model, key) => (model?.params || []).find((s) => s && s.key === key) || null;
const hasOpt = (spec, v) => !!spec && Array.isArray(spec.options) && spec.options.some((o) => o && o.value === v);
const takesEdit = (model) => (model?.inputs?.images?.roles || []).includes('edit');

/** 比例参数：{ key, type: 'enum' | 'size', ratios: ['16:9'…] } 或 null（「自动」不算一个比例） */
export function aspectSpec(model) {
  const list = model?.params || [];
  const en = list.find((s) => s && s.type === 'enum' && (s.key === 'aspectRatio' || s.format === 'aspect'));
  if (en) {
    const ratios = (en.options || []).map((o) => o?.value).filter((v) => typeof v === 'string' && /^\d+(\.\d+)?:\d+(\.\d+)?$/.test(v));
    if (ratios.length) return { key: en.key, type: 'enum', ratios, spec: en };
  }
  const sz = list.find((s) => s && s.type === 'size');
  const grid = sz ? sizeGrid(sz) : null;
  if (grid?.ratios?.length) return { key: sz.key, type: 'size', ratios: grid.ratios, spec: sz };
  return null;
}

/** 放大能到的档位（imageSize 里放大任务下成立、且不是「默认」的那几项） */
export function upscaleTiers(model) {
  const spec = specOf(model, 'imageSize');
  if (!spec) return [];
  const ctx = { task: 'upscale', $edit: true };
  return (spec.options || []).filter((o) => o && o.value && optionOk(o, model?.id || '', ctx)).map((o) => String(o.value));
}

/**
 * 这个模型在工作台里能做哪些工具。回 { select, cutout, vector, reframe, upscale }：
 * 选取 / 抠图 / 矢量是布尔；画幅是 aspectSpec() 的结果或 null；放大是 { tiers } 或 null。
 */
export function benchCaps(model) {
  const none = { select: false, cutout: false, vector: false, reframe: null, upscale: null };
  if (!model || !takesEdit(model)) return none;
  const task = specOf(model, 'task');
  const tiers = hasOpt(task, 'upscale') ? upscaleTiers(model) : [];
  return {
    select: model.inputs?.mask === true,
    cutout: hasOpt(specOf(model, 'background'), 'transparent'),
    vector: hasOpt(task, 'svg'),
    reframe: aspectSpec(model),
    upscale: tiers.length ? { tiers } : null,
  };
}

/** 这个模型能不能做这个工具 */
export const canDo = (model, tool) => !!benchCaps(model)[tool];

/** 目录里能做这个工具的模型（保持目录顺序） */
export function whoCan(models, tool) {
  return (models || []).filter((m) => canDo(m, tool));
}

/** 工作台上出现哪些工具：目录里至少有一个模型做得了的（没有任何模型能做的不出现、不放占位键） */
export function benchTools(models) {
  return TOOLS.filter((tool) => whoCan(models, tool).length > 0);
}
