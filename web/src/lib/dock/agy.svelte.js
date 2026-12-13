// Antigravity 分页的工作区宿主：共用工具 + 「代理」「活动」两张专属卡；审阅卡换成它自己那份（带非 git 目录的退化视图）。
// 记忆卡：Antigravity 没有自己的文件式记忆库，只在协作空间里出现、看共用记忆（门禁见 ./collabMemory.svelte.js）。
import { tc } from '../i18n.js';
import { createDockHost } from './host.svelte.js';
import { buildTools } from './tools.js';
import { collabMemoryAt } from './collabMemory.svelte.js';
import { workbenchKeys } from '../pluginUi.svelte.js';

const KEYS = ['files', 'review', 'term', 'browser', 'memory', 'agents', 'activity'];
// agentsFocus = 代理卡定位高亮的目标 { agentId, seq }；agentStack = 压在代理列表之上的嵌套子代理转录栈（多层钻取返回）；
// swarmNav = 打开代理卡时指向 Swarm 子页与消息定位 { tab, seq, token }
// agentBase = 转录栈里有几层是从对话里直接点开时带进来的（系统返回只退人在卡里自己点进去的那几层，退到这儿就该回对话了）
export const agyHost = createDockHost({
  id: 'agy',
  initialView: 'files',
  keys: () => [...KEYS, ...workbenchKeys('agy')],
  sortable: () => ['files', 'review', 'term', 'agents', 'browser', 'memory', 'activity'],
  colOf: (k) => (k === 'browser' || k === 'memory' || k === 'activity' ? 'b' : 'a'),
  extra: { agentsFocus: null, agentStack: [], agentBase: 0, swarmNav: null },
  caps: { filesRoot: 'ws', previewHost: 'agy-workspace' },
});
const state = agyHost.state;
Object.defineProperty(agyHost, 'collabMemory', { get: () => collabMemoryAt(state.ws, state.meta?.worktree), enumerable: true });

// 图标是 Antigravity 自己那套符号字（icon = 连字名，由它的宿主片段画）；记忆卡用共用的线稿（子集字体里不一定有对应字形）
export const agyTools = () => buildTools({
  order: KEYS,
  host: 'agy',
  over: {
    files: { label: tc('agy', '文件'), closeLabel: tc('agy', '关闭文件'), icon: 'folder_open' },
    review: { label: tc('agy', '审阅'), icon: 'edit_note', own: true },
    term: { label: tc('agy', '终端'), icon: 'terminal' },
    browser: { label: tc('agy', '浏览器'), icon: 'globe' },
    memory: { iconSvg: true },
  },
  own: [
    { key: 'agents', label: tc('agy', '代理'), closeLabel: tc('agy', '关闭代理'), icon: 'smart_toy', col: 'a' },
    { key: 'activity', label: tc('agy', '活动'), closeLabel: tc('agy', '关闭活动'), icon: 'checklist', col: 'b' },
  ],
});

let focusSeq = 0;
export function openAgyAgentsPanel({ agentId = '', openTranscript = false, swarmTab = '', swarmSeq = 0 } = {}) {
  const id = String(agentId || '').trim();
  if (openTranscript && id) {
    state.agentStack = [id];
    state.agentBase = 1;
    state.agentsFocus = { agentId: id, seq: ++focusSeq };
  } else {
    state.agentStack = [];
    state.agentBase = 0;
    state.agentsFocus = id ? { agentId: id, seq: ++focusSeq } : null;
  }
  if (swarmTab || swarmSeq > 0) {
    state.swarmNav = { tab: swarmTab || (swarmSeq > 0 ? 'board' : 'overview'), seq: Number(swarmSeq) || 0, token: ++focusSeq };
  }
  agyHost.open('agents');
}
export function pushAgyAgentTranscript(agentId) {
  const id = String(agentId || '').trim();
  if (!id) return;
  if (state.agentStack[state.agentStack.length - 1] === id) return;
  state.agentStack = [...state.agentStack, id];
}
export function popAgyAgentTranscript() {
  if (!state.agentStack.length) return;
  state.agentStack = state.agentStack.slice(0, -1);
  if (state.agentStack.length < state.agentBase) state.agentBase = state.agentStack.length;
}
export function clearAgyAgentStack() {
  if (state.agentStack.length) state.agentStack = [];
  state.agentBase = 0;
  state.agentsFocus = null;
  state.swarmNav = null;
}
