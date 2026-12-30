// 子 agent / 工作流 agent「点名的型号」与「实际答话的型号」的比对。纯函数，不碰状态；显示名在 claudeProviders.svelte.js。
export const isClaudeName = (id) => /^(claude-|opus|sonnet|haiku|fable)/i.test(typeof id === 'string' ? id.trim() : '');

// 没有点名具体型号的写法：短别名落到哪一版由 CLI 或服务的对应表定，auto:<档> 由 bridge 按阶梯定
const UNPINNED = /^(?:(?:opus|sonnet|haiku|fable|default|inherit)(?:\[[^\]]+\])?|auto:.*)$/i;

/**
 * 同一个型号的几种写法归成一个。只去掉已知的外壳：服务前缀、厂商前缀、上下文标记、速度后缀、路由后缀、发布日期。
 * 余下的必须整串相等：gpt-5 与 gpt-5-mini、qwen4:8b 与 qwen4:32b 是不同的型号，不能按前缀当成一致。
 */
function canon(id) {
  return id.trim().toLowerCase()
    .replace(/^custom:[^:]*:/, '')
    .replace(/^.*\//, '')
    .replace(/\[1m\]$/, '')
    .replace(/@(?:fast|ultrafast)$/, '')
    .replace(/:(?:free|nitro|floor|online|extended|exacto|beta|thinking)$/, '')
    .replace(/[-@](?:20\d{6}|20\d\d-\d\d-\d\d)$/, '');
}

/** 点名的与实际的不是同一个型号 → { requested, served }；一致、没点名具体型号、还没有实际记录 → null。 */
export function agentModelMismatch(id, served) {
  const requested = typeof id === 'string' ? id.trim() : '';
  const actual = typeof served === 'string' ? served.trim() : '';
  if (!requested || !actual || actual.startsWith('<') || UNPINNED.test(requested)) return null;
  return canon(requested) === canon(actual) ? null : { requested, served: actual };
}
