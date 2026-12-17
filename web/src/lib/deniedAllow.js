// 自动模式拦下的工具行上「允许一次 / 始终允许」的两个小工具（组件 components/claude/ToolRow.svelte，
// 服务端 src/agents/claude/denied-pass.mjs 与 src/routes/claude-denied.mjs）。

// 能不能写成「始终允许」的精确规则——与服务端 ruleFor 同口径（服务端说了算，这里只决定按钮出不出）。
export function deniedRuleable(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(i.command || '').trim();
    return !!cmd && cmd.length <= 1000 && !/[\r\n]/.test(cmd) && !cmd.includes(')') && !cmd.includes('*');
  }
  if (tool === 'WebFetch') { try { return !!new URL(String(i.url || '')).hostname; } catch { return false; } }
  return typeof tool === 'string' && /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/.test(tool);
}

// 点了之后替用户发的那条话：说清放行的是哪一步，让 Claude 原样重试（服务端的一次性通行证只认同一个调用）。
export function deniedRetryText(tool, input, t) {
  const i = input && typeof input === 'object' ? input : {};
  const what = (tool === 'Bash' || tool === 'PowerShell') && i.command ? '`' + String(i.command).trim().slice(0, 600) + '`'
    : i.file_path ? tool + ' ' + i.file_path
    : i.url ? tool + ' ' + i.url
    : tool;
  return t('我已允许刚才被自动模式拦下的这一步，请原样重新执行：{what}', { what });
}
