// Codex 分页的工作区宿主：共用工具，按项目（会话的 cwd）作用域。
// 记忆卡：Codex 没有自己的文件式记忆库，只在协作空间里出现、看共用记忆（门禁见 ./collabMemory.svelte.js）。
import { tc } from '../i18n.js';
import { createDockHost } from './host.svelte.js';
import { buildTools } from './tools.js';
import { collabMemoryAt } from './collabMemory.svelte.js';
import { workbenchKeys } from '../pluginUi.svelte.js';

const KEYS = ['review', 'term', 'files', 'browser', 'memory'];
export const codexHost = createDockHost({
  id: 'codex',
  initialView: 'review',
  keys: () => [...KEYS, ...workbenchKeys('codex')],
  sortable: () => ['term', 'review', 'browser', 'files', 'memory'],
  colOf: (k) => (k === 'term' || k === 'review' ? 'a' : 'b'),
  caps: { filesRoot: 'ws', previewHost: 'codex-workspace' },
});
Object.defineProperty(codexHost, 'collabMemory', { get: () => collabMemoryAt(codexHost.state.ws, codexHost.state.meta?.worktree), enumerable: true });

// Codex 把审阅叫「更改」
export const codexTools = () => buildTools({
  order: KEYS,
  host: 'codex',
  over: {
    review: { label: tc('codex', '更改'), closeLabel: tc('codex', '关闭更改') },
    files: { label: tc('codex', '文件'), closeLabel: tc('codex', '关闭文件') },
  },
});
