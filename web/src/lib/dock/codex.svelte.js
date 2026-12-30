// Codex 分页的工作区宿主：共用工具（按项目，即会话的 cwd 作用域）+「子智能体」一张专属卡（跟着正在看的线程）。
// 记忆卡：Codex 没有自己的文件式记忆库，只在协作空间里出现、看共用记忆（门禁见 ./collabMemory.svelte.js）。
import { untrack } from 'svelte';
import { tc } from '../i18n.js';
import { createDockHost } from './host.svelte.js';
import { buildTools } from './tools.js';
import { collabMemoryAt } from './collabMemory.svelte.js';
import { workbenchKeys } from '../pluginUi.svelte.js';
import { dockIcon } from '../dockIcons.js';

const KEYS = ['review', 'term', 'files', 'browser', 'memory', 'agents'];
// agentStack = 子智能体卡里一层层点进去的转录（空 = 停在列表）；agentBase = 其中几层是从对话里直接点开带进来的：
// 系统返回只退人在卡里自己点进去的那几层，退到这儿就该回对话了
export const codexHost = createDockHost({
  id: 'codex',
  initialView: 'review',
  keys: () => [...KEYS, ...workbenchKeys('codex')],
  sortable: () => ['term', 'review', 'agents', 'browser', 'files', 'memory'],
  colOf: (k) => (k === 'term' || k === 'review' || k === 'agents' ? 'a' : 'b'),
  extra: { agentStack: [], agentBase: 0 },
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
  own: [{ key: 'agents', label: tc('codex', '子智能体'), closeLabel: tc('codex', '关闭子智能体'), icon: dockIcon('agents'), col: 'a' }],
});

const state = codexHost.state;
/** 打开子智能体卡：给了 id 直接看它的转录，不给停在列表。 */
export function openCodexAgents(id = '') {
  state.agentStack = id ? [id] : [];
  state.agentBase = state.agentStack.length;
  codexHost.open('agents');
}
/** 卡里往下点一层。 */
export function pushCodexAgent(id) {
  if (id && state.agentStack.at(-1) !== id) state.agentStack = [...state.agentStack, id];
}
export function popCodexAgent() {
  state.agentStack = state.agentStack.slice(0, -1);
  state.agentBase = Math.min(state.agentBase, state.agentStack.length);
}
/** 正在看的线程换了：转录不属于新的这条，退回列表。放在这里而不在工作区组件里：折叠屏开合会重挂组件，那时线程没换，要留在原处。 */
export function setCodexDockSession(sid) {
  const next = /^[A-Za-z0-9_-]{1,80}$/.test(sid || '') ? sid : '';
  untrack(() => {
    if (state.sessionId === next) return;
    Object.assign(state, { sessionId: next, agentStack: [], agentBase: 0 });
  });
}
