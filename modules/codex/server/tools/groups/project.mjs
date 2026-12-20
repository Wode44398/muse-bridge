// 工具中枢 · 项目记忆：Codex 会话读写所属项目的共享记忆（复用 Claude 项目对话的 mcp/project-tools.mjs，
// 存在 <dataDir>/project-memory/<项目 id>/，MEMORY.md 是索引）。
// 只碰 bridge 自己的数据目录，没有对外副作用。

import { PROJECTLESS } from '../../projectless.mjs';
import { makeProjectMcp } from '@bridge/core/mcp/project-tools.mjs';

const SAFE_ID = /^[A-Za-z0-9-]{1,80}$/;

/** 一轮所属的项目记忆 id；拿不到返回 ''。 */
export function codexMemoryProjectId(gen) {
  const pid = String(gen?.projectId || '');
  return pid && pid !== PROJECTLESS && SAFE_ID.test(pid) ? 'codex-' + pid : '';
}

export const PROJECT_GROUP = Object.freeze({
  key: 'project',
  description: '项目记忆：读写这个 Codex 项目里各会话共用的记忆（决定、约定、长期偏好、踩过的坑）。',
  // 同 agy：数据目录是主机的，只给管理员
  available: (ctx) => ctx?.kind === 'admin' && !!ctx?.dataDir && !ctx.projectless,
  build: ({ ctx, getGen }) => makeProjectMcp({ ctx, projectId: () => codexMemoryProjectId(getGen && getGen()) }),
});
