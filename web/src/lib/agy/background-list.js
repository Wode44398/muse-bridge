// 侧栏「后台」分组的数据规则：后台会话（agent 或插件开的）不进主列表，单独一份 agy.backgroundSessions。
// 状态对象与接口由调用方传入，这里不碰 Svelte。

/** 取后台会话。老服务端不认这个参数，会照回普通列表：没有 backgroundCount 就当没有后台会话。 */
export async function loadBackgroundRows(agy, api) {
  const res = await api.listSessions({ background: true });
  const known = Number.isFinite(res?.backgroundCount) && Array.isArray(res.sessions);
  agy.backgroundSessions = known ? res.sessions : [];
  agy.backgroundCount = known ? res.backgroundCount : 0;
}

/**
 * 主列表刚按 res 换过之后，对齐后台那份。服务端没收录的本地占位行里要是有后台会话，从主列表撤下。
 * 平时只记数量，展开过、或有占位行要分辨时才去取。
 */
export async function alignBackground(agy, api, res) {
  agy.backgroundCount = Number(res?.backgroundCount) || 0;
  if (!agy.backgroundCount) {
    agy.backgroundSessions = [];
    return;
  }
  const listed = new Set((res.sessions || []).map((s) => s.sessionId));
  if (agy.backgroundOpen || agy.backgroundSessions.length || agy.sessions.some((s) => !listed.has(s.sessionId))) {
    try { await loadBackgroundRows(agy, api); } catch {}
  }
  const ids = new Set(agy.backgroundSessions.map((s) => s.sessionId));
  const isStray = (s) => ids.has(s.sessionId) && !listed.has(s.sessionId);
  if (agy.sessions.some(isStray)) agy.sessions = agy.sessions.filter((s) => !isStray(s));
}

/** 按 id 找会话行，主列表在前，后台的也算。 */
export function findSessionRow(agy, sessionId) {
  const hit = (s) => s.sessionId === sessionId;
  return agy.sessions.find(hit) || agy.backgroundSessions.find(hit) || null;
}

/** 搜索时后台分组只留标题或文件夹对得上的。 */
export function filterBackgroundRows(rows, query = '') {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((s) => [s.title, s.projectName, s.cwd].some((v) => String(v || '').toLowerCase().includes(q)));
}

/** 取消后台：两份列表各挪一格。返回新的 { sessions, backgroundSessions, backgroundCount }，不在后台里的返回 null。 */
export function withoutBackground(agy, sessionId) {
  const row = findSessionRow(agy, sessionId);
  if (!row?.background) return null;
  const { background: _, ...plain } = row;
  const inMain = agy.sessions.some((s) => s.sessionId === sessionId);
  return {
    sessions: inMain ? agy.sessions.map((s) => (s.sessionId === sessionId ? plain : s)) : [plain, ...agy.sessions],
    backgroundSessions: agy.backgroundSessions.filter((s) => s.sessionId !== sessionId),
    backgroundCount: inMain ? agy.backgroundCount : Math.max(0, agy.backgroundCount - 1),
  };
}
