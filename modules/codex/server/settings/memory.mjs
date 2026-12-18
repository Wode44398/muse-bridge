// 原生记忆属于各账号的 CODEX_HOME。只读写指定键，不把完整 config（可能含连接凭据）送到页面。
export async function memorySettings(server) {
  const { config } = await server.request('config/read', {});
  const feature = config?.features?.memories;
  if (typeof feature !== 'boolean') throw Object.assign(new Error('此版本的 Codex 不支持记忆设置'), { status: 409 });
  const m = config.memories || {};
  return {
    enabled: feature && m.generate_memories !== false && m.use_memories !== false,
    allowTools: !(m.disable_on_external_context ?? m.no_memories_if_mcp_or_web_search ?? false),
  };
}

export async function updateMemory(server, patch) {
  const entries = Object.entries(patch || {});
  if (entries.length !== 1 || typeof entries[0][1] !== 'boolean' || !['enabled', 'allowTools'].includes(entries[0][0])) {
    throw Object.assign(new Error('无效的记忆设置'), { status: 400 });
  }
  const [[key, value]] = entries;
  await memorySettings(server);
  const edits = key === 'enabled'
    ? ['features.memories', 'memories.generate_memories', 'memories.use_memories'].map(keyPath => ({ keyPath, value }))
    : [{ keyPath: 'memories.disable_on_external_context', value: !value }];
  const result = await server.request('config/batchWrite', {
    edits: edits.map(edit => ({ ...edit, mergeStrategy: 'upsert' })), reloadUserConfig: true,
  });
  const current = await memorySettings(server);
  if (result.status === 'okOverridden' || current[key] !== value) {
    throw Object.assign(new Error('记忆设置受其他配置限制'), { status: 409 });
  }
  return current;
}
