// agy 派子代理时能指定的模型：invoke_subagent 的 Model 参数除了 inherit / flash_lite / flash / pro，还收模型的显示名
// （「Gemini Helium (High)」，一个名字就是「型号 + 档位」；外接模型也在内），可选项由它启动时拉的模型目录定，写别的名字会被拒。
// 所以上游代理把目录交给 agy 的那一刻记一份（pool/upstream.mjs），子代理调用策略按它排（dispatch.mjs）。
// 落盘是为了 bridge 重启后、agy 还没再拉目录的那一会儿：说明只在挂载会话时收，这时给空的，那条会话就一直没有。
import path from 'node:path';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { readJson, writeJson } from '@bridge/core/jsonfile.mjs';
import { looksByok, resolveByok } from './byok/catalog.mjs';

const FILE = path.join(DATA_ROOT, 'agy', 'subagent-models.json');
let seen = null;   // { host?: 条目[], member?: 条目[] }
// 清单变了隔这么久再通知：多半是某条会话的进程刚起、正在拉目录，它的说明已经按旧清单拼好、但还没挂上，马上通知会漏掉它
const SETTLE_MS = 15_000;
let changed = () => {};
/** fn(scope)：能派的模型变了（扩展启动时接上，让已挂着的会话下一轮重新带说明） */
export function onSubagentModels(fn) { changed = fn; }
const load = () => (seen ??= readJson(FILE, null) || {});

/**
 * 目录 → 条目 [{ model, label, kind, names }]。分组的型号一条，names 是 档位 → 显示名（先后照目录，第一个是默认档）；
 * 不分组的 names 只有 '' 一项。kind：gemini / native（内置的其他厂商）/ byok（外接）。
 */
export function parseSubagentModels(text, scope = 'host') {
  const j = JSON.parse(text), groups = Object.entries(j.groupedModels || {}), out = new Map();
  const ids = (j.agentModelSorts || []).flatMap((s) => (s.groups || []).flatMap((g) => g.modelIds || []));
  for (const id of new Set(ids)) {
    const m = j.models?.[id];
    // 停用的（当前套餐没有的）agy 不让派；外接模型的速度档别名和本体同名，本体在前
    if (!m?.displayName || m.disabled || (looksByok(id) && resolveByok(id, scope)?.speed)) continue;
    const hit = groups.map(([gid, g]) => [gid, g, (g.supportedThinkingLevels || []).find((l) => id === `${gid}-${l.thinkingSuffix}`)]).find((x) => x[2]);
    const [model, label, effort] = hit ? [hit[0], hit[1].displayName || hit[0], hit[2].thinkingSuffix] : [id, m.displayName, ''];
    const kind = looksByok(id) ? 'byok' : m.apiProvider === 'API_PROVIDER_GOOGLE_GEMINI' ? 'gemini' : 'native';
    if (!out.has(model)) out.set(model, { model, label, kind, names: {} });
    out.get(model).names[effort] = m.displayName;
  }
  return [...out.values()];
}

/** 上游代理把目录交给 agy 时记一笔 */
export function noteSubagentModels(text, scope) {
  try {
    const list = parseSubagentModels(text, scope), all = load();
    if (!list.length || JSON.stringify(all[scope]) === JSON.stringify(list)) return;
    seen = { ...all, [scope]: list };
    writeJson(FILE, seen);
    setTimeout(() => changed(scope), SETTLE_MS).unref?.();
  } catch (e) { console.warn('[agy] 子代理可选的模型没认出来：', e?.message || e); }
}

export const subagentModels = (scope = 'host') => load()[scope] || [];
export function _setSubagentModelsForTest(v) { seen = v; }
