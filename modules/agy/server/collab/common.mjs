// 协作驱动（collab.mjs）与管会话钩子（collab/manage.mjs）共用的小件：准入、在跑的轮、按 agy 报过的配置项认模型 / 思考档。

import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { CAPABILITIES } from '@bridge/core/config/capabilities.mjs';
import { agyGenKey } from '../presence.mjs';
import { acpPrimary } from '../acp/index.mjs';
import { resolveByok } from '../byok/index.mjs';

// 和 deliver.mjs 一致：agy 只开给管理员（ctx.kind==='admin' && ctx.allowAgy !== false）
export const available = (ctx) => !!ctx && ctx.kind === 'admin' && ctx.allowAgy !== false;

/** 这个会话眼下在 gen 表里没收尾的那一轮；没有 null。 */
export const liveGen = (ctx, sid) => { const g = sid ? findGenBySession(agyGenKey(ctx?.key || 'admin'), sid) : null; return g && !g.done ? g : null; };

/** 一组配置项（agy 的 configOptions）里某一项的全部取值：[{ value, name }]（分组的选项摊平）。 */
export function configValues(opts, key) {
  const opt = (Array.isArray(opts) ? opts : []).find((c) => c && (c.id === key || c.category === key));
  const out = [];
  for (const item of (opt?.options || [])) {
    for (const x of (Array.isArray(item?.options) ? item.options : [item])) {
      if (x && x.value !== undefined) out.push({ value: String(x.value), name: String(x.name || '') });
    }
  }
  return out;
}

/** 按取值或显示名（不分大小写）认一个值；清单为空就原样收（agy 那边设置时会跳过认不出的）。 */
export function pickValue(list, want) {
  const v = String(want || '').trim();
  if (!v) return { value: undefined };
  if (!list.length) return { value: v.slice(0, 120) };
  const low = v.toLowerCase();
  const hit = list.find((x) => x.value === v) || list.find((x) => x.value.toLowerCase() === low || x.name.toLowerCase() === low);
  return hit ? { value: hit.value } : { value: undefined, miss: v.slice(0, 60) };
}

/** 进程缓存的能力目录里的配置项（还没握手过是 []）。 */
export function catalogOptions(ctx) {
  try { return acpPrimary(ctx)?.lastCatalog?.configOptions || []; } catch { return []; }
}

/**
 * 可选的模型与思考档：agy 报过的配置项，还没拿到就用静态表。
 * 外接模型的速度档别名（byok/catalog.mjs）在 agy 的模型选项里，但只是同一型号换个发法：不列给别的 agent。
 */
export function agyModelChoices(ctx) {
  const opts = catalogOptions(ctx);
  const ms = configValues(opts, 'model').filter((x) => !resolveByok(x.value, 'host')?.speed);
  const es = configValues(opts, 'thought_level');
  const cap = CAPABILITIES.agy || {};
  return {
    models: ms.length ? ms.map((x) => ({ id: x.value, label: x.name || x.value }))
      : (cap.models || []).map((m) => ({ id: m.id, label: m.name || m.id, ...(Array.isArray(m.efforts) && m.efforts.length ? { efforts: m.efforts } : {}) })),
    efforts: es.length ? es.map((x) => ({ id: x.value, label: x.name || x.value })) : (cap.efforts || []).map((e) => ({ id: e.id, label: e.name || e.id })),
  };
}
