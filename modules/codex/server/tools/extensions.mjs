// 扩展中心给 Codex 的部分：托管技能 = 渐进披露指引（进 developerInstructions），stdio 连接器 = config.mcp_servers。
// 只给管理员会话：连接器可能带主机凭据。参数在线程首建 / 进程重启后首次 resume 时下发，改扩展后新会话才生效。

export async function extensionParams({ admin }) {
  if (!admin) return { instructions: [], mcpServers: {} };
  try {
    const { codexExtensionParams } = await import('@bridge/core/extensions.mjs');
    const ext = codexExtensionParams();
    return { instructions: ext.instructions ? [ext.instructions] : [], mcpServers: { ...(ext.mcpServers || {}) } };
  } catch (error) {
    console.warn('[codex] 扩展注入失败（跳过）：', error?.message || error);
    return { instructions: [], mcpServers: {} };
  }
}
