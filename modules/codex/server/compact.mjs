// 上下文窗口与自动压缩线：用量卡的占用条画多长、默认在哪压缩、滑块拖过以后该给线程多大的线。
//
// 资料表里的窗口 Codex 只用 95%（thread/tokenUsage 报的 modelContextWindow 就是打过折的），默认在原窗口的 90% 处压缩；
// 线程级 config 的 model_auto_compact_token_limit 只能把线往前提，给得比 90% 大会被夹回来（0.180 实测）。
// 线只在线程载进进程时收，已经载着的由 runtime/turn.mjs 的 unloadIfStale 卸下再载。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CODEX_MODEL_DEFAULT } from '@bridge/core/config/capabilities.mjs';
import { lowestCompactAt } from '@bridge/core/runtime/ctx-usage.mjs';
import { windowInfoFor } from './prompt/official.mjs';

const RAW_DEFAULT = 272_000;   // 资料表里没有的型号，Codex 按通用资料算

/** 这个号的 config.toml 里写的窗口（号池建号时给 ChatGPT 号写了目录允许的最大值）；没写是 0 */
function configWindow(home) {
  try {
    const top = readFileSync(path.join(home, 'config.toml'), 'utf8').split(/^\s*\[/m)[0];
    return Number(/^\s*model_context_window\s*=\s*([\d_]+)/m.exec(top)?.[1].replaceAll('_', '')) || 0;
  } catch { return 0; }
}

/** → { window: 界面上的「共多少」, compactAt: 默认压缩点 } */
export function windowOf(model, { home = null } = {}) {
  const m = windowInfoFor(model || CODEX_MODEL_DEFAULT, { home }) || {};
  const want = (home && configWindow(home)) || m.window || RAW_DEFAULT;
  const raw = m.max ? Math.min(want, m.max) : want;
  const line = Math.floor(raw * 0.9);
  return { window: Math.floor(raw * (m.percent || 95) / 100), compactAt: m.limit ? Math.min(m.limit, line) : line };
}

/** 滑块存的比例（占「共多少」的几成）→ 线程要带的压缩线；没拖过、拖到默认点及以右是 null（不带，由 Codex 自己定）。 */
export function compactLimitFor(frac, model, { home = null } = {}) {
  if (!(typeof frac === 'number' && frac > 0 && frac < 1)) return null;
  const { window, compactAt } = windowOf(model, { home });
  const at = Math.max(lowestCompactAt(window), Math.round(frac * window));
  return at < compactAt ? at : null;
}
