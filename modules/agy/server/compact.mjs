// 自动压缩线：Antigravity 在哪压缩由模型目录里每个型号的 checkpointer 实验项决定（max_token_limit）。
// 目录经过 bridge 的上游代理（pool/upstream.mjs），所以两件事都在这里做：
//   · 主机账号用 Gemini 时把线放到接近原生窗口（openLine），记下来给界面当「共多少」（context-limits.mjs）；
//   · 用户在用量弹层里拖过滑块，就把线按比例往前提。放开后的那条线是默认值，也是最大值。
// agy 每开一个会话进程现取一次目录：新会话立刻按新线走；已挂着的会话下一轮重新挂载（acp/client.mjs noteCatalogChanged）。
import path from 'node:path';
import { lowestCompactAt } from '@bridge/core/runtime/ctx-usage.mjs';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { BYOK_PREFIX } from './byok/catalog.mjs';
import { DEFAULT_CHECKPOINT_VARIANT, hasCheckpointVariants, noteServedLimits, parseAvailableModelLimits } from './context-limits.mjs';
import { loadAgySettings } from './settings.mjs';

const CP = 'CASCADE_USE_EXPERIMENT_CHECKPOINTER';
// 离窗口至少留这么多：一步里几个工具可能一起带回几万 token，真超了 Google 直接拒，agy 不会自己压缩恢复，对话就卡在报错上
const RESERVE = 131_072;

/**
 * 官方的线 → 放开后的线。只放 Gemini：它的输入与输出各算各的（真账号实测 96 万输入、输出上限 26 万照收）。
 * 上限是「窗口 − 单次输出上限」：agy 自己取它和压缩线里小的那个，设得再高也在那里压（1.6 实测）。
 * Claude 的输入输出合在一个窗口里，官方的 84 万已经是窗口减去输出再减去写摘要的量；外接模型按 token 计费，线由 byok/ 定。
 */
export function openLine(id, m, line) {
  if (m?.apiProvider !== 'API_PROVIDER_GOOGLE_GEMINI' || String(id).startsWith(BYOK_PREFIX)) return line;
  const window = Number(m.maxTokens) || 0, out = Number(m.maxOutputTokens) || 0;
  return Math.max(line, window - Math.max(out, RESERVE));
}

let hostFrac = () => loadAgySettings(path.join(DATA_ROOT, 'agy')).compactFrac;

/** 目录里每条开着的线过一遍 fn(型号, 条目, 线) → 新的线；改过才回 true */
function eachLine(j, fn) {
  let touched = false;
  for (const [id, m] of Object.entries(j.models)) {
    const ex = m?.modelExperiments?.experiments;
    for (const k of Object.keys(ex || {})) {
      if (k !== CP && !k.startsWith(CP + '/')) continue;
      try {
        const c = JSON.parse(ex[k].stringValue), line = Number(c.max_token_limit);
        if (c.enabled === false || !(line > 0)) continue;
        const next = fn(id, m, line);
        if (next === line) continue;
        c.max_token_limit = String(next);
        // 压缩后至少留多少：官方配比约是线的两成，线提前了它也不能比线还大
        if (Number(c.token_threshold) > Math.floor(next * 0.2)) c.token_threshold = String(Math.floor(next * 0.2));
        ex[k] = { ...ex[k], stringValue: JSON.stringify(c) };
        touched = true;
      } catch {}
    }
  }
  return touched;
}

/** 要交给 agy 的目录（JSON 文本，已加上外接模型）→ 按放开的线与压缩点改过的；不用改、认不得的形状原样返回。 */
export function applyCompactLimits(text, scope = 'host') {
  let j;
  try { j = JSON.parse(text); } catch { return text; }
  const lines = () => parseAvailableModelLimits(j, { checkpointVariant: hasCheckpointVariants(j) ? DEFAULT_CHECKPOINT_VARIANT : '' });
  const official = lines();
  if (!Object.keys(official).length) return text;
  // 放开与滑块都只给主机账号：成员用的是服主的额度，共用一份目录
  noteServedLimits('member', official, scope !== 'member');
  if (scope !== 'host') return text;
  const opened = eachLine(j, openLine);
  noteServedLimits('host', lines());
  const frac = hostFrac();
  const moved = !!frac && eachLine(j, (_id, _m, line) => Math.max(lowestCompactAt(line), Math.round(line * frac)));
  return opened || moved ? JSON.stringify(j) : text;
}

export function _setCompactFracForTest(frac) { hostFrac = () => frac ?? null; }
