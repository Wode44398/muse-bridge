// 预热：打开新对话页、点开老会话、输入框获得焦点时，让服务端先把线程备好（POST /api/codex/prewarm）。
// 线程刚建 / 刚载进进程时 Codex 要先做插件同步、连 WebSocket、预热请求，第一轮首字要等这一串（新线程实测 4–16s，
// 视代理节点）；提前做掉，发出去就跟续聊一样快。服务端立刻回、活在后台做，失败了发消息时照常现建现载。
import { codexApi } from '../api.js';
import { codex } from './state.svelte.js';
import { PERMS, permOf } from './catalog.svelte.js';
import { codexPresets } from '../promptPresets.svelte.js';

// 服务端备用线程 10 分钟有效：同样的条件 5 分钟内不重复打
const SAME_WITHIN_MS = 5 * 60_000;
let lastKey = '';
let lastAt = 0;

export function prewarm() {
  const isNew = !codex.sessionId;
  if (isNew && !codex.projectId) return;
  const perm = PERMS[permOf()] || PERMS.auto;
  const body = isNew
    ? { projectId: codex.projectId, codexModel: codex.model || undefined, codexApproval: perm.approval, codexSandbox: perm.sandbox, codexPromptPreset: codexPresets.draftPreset() || undefined }
    : { sessionId: codex.sessionId };
  const key = JSON.stringify(body);
  const now = Date.now();
  if (key === lastKey && now - lastAt < SAME_WITHIN_MS) return;
  lastKey = key;
  lastAt = now;
  codexApi.prewarm(body).catch(() => { lastKey = ''; });
}

/** 新对话发出去了：备用线程被接手，下一次打开新对话页要重新备。 */
export function prewarmUsed() {
  lastKey = '';
}
