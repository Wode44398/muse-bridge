// 演员吐的 SDK 消息的形状。照 claude.mjs 读循环认的字段写（同 src/agents/testing/chat-kit.mjs 的做法），
// 改了读循环要认的字段时两边一起对。

export function sdkFrames(sid) {
  const base = { session_id: sid, parent_tool_use_id: null };
  return {
    base,
    ev: (event) => ({ type: 'stream_event', ...base, event }),
    sys: (subtype, extra = {}) => ({ type: 'system', subtype, session_id: sid, ...extra }),
    init: ({ model, cwd, permissionMode }) => ({
      type: 'system', subtype: 'init', ...base, model, cwd, permissionMode: permissionMode || 'default', fast_mode_state: 'off',
      tools: [], mcp_servers: [], slash_commands: [], terminal_slash_commands: [], output_style: 'default', apiKeySource: 'none',
    }),
    assistant: (uuid, message) => ({ type: 'assistant', ...base, uuid, message }),
    toolResult: (uuid, toolUseId, content, { isError = false, toolUseResult } = {}) => ({
      type: 'user', ...base, uuid,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, ...(isError ? { is_error: true } : {}) }] },
      ...(toolUseResult !== undefined ? { tool_use_result: toolUseResult } : {}),
    }),
    result: ({ text, model, usage, ms, turns }) => ({
      type: 'result', subtype: 'success', session_id: sid, is_error: false, result: text || '', num_turns: turns || 1,
      duration_ms: ms, duration_api_ms: Math.round(ms * 0.8), total_cost_usd: 0, usage,
      modelUsage: { [model]: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadInputTokens: usage.cache_read_input_tokens || 0, cacheCreationInputTokens: 0, contextWindow: 200_000 } },
    }),
  };
}

/** 一段文字按速度切成带到期时刻的片：每片约 60ms 的量（至少 1 个字），最后一片落在 t0 + 总时长。 */
export function sliceText(text, t0, { cps, dur }) {
  const chars = [...String(text || '')];
  if (!chars.length) return [];
  const total = dur != null ? dur : Math.round((chars.length / Math.max(1, cps)) * 1000);
  const step = 60;
  const n = Math.max(1, Math.min(chars.length, Math.round(total / step) || 1));
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((chars.length * i) / n), b = Math.floor((chars.length * (i + 1)) / n);
    if (b > a) out.push({ at: t0 + Math.round((total * (i + 1)) / n), text: chars.slice(a, b).join('') });
  }
  return out;
}
