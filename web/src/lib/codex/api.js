// Codex 分页用到的接口（契约以《Codex 翻修方案》第十五节为准，字段只加不改名）。
import { api } from '../api.js';

const enc = encodeURIComponent;

export const codexApi = {
  history: (filter, signal) => api.post('/api/codex/journal/history', filter, { signal }),
  git: (project, op, data = {}) => api.post('/api/codex/journal/git', { project, op, ...data }),
  sessions: () => api.get('/api/codex/sessions'),
  projects: () => api.get('/api/codex/projects'),
  createProject: (path) => api.post('/api/codex/project/create', { name: '', path }),
  /** 侧栏项目菜单与拖放排序：都只动项目表，成功带回最新的 { projects } */
  renameProject: (id, name) => api.post('/api/codex/project/rename', { id, name }),
  deleteProject: (id) => api.post('/api/codex/project/delete', { id }),
  orderProjects: (ids) => api.post('/api/codex/project/order', { ids }),
  session: (id) => api.get('/api/codex/session?id=' + enc(id)),
  turns: (id, { cursor = '', limit = 30 } = {}) =>
    api.get(`/api/codex/thread/turns?session=${enc(id)}&limit=${limit}&sort=desc` + (cursor ? '&cursor=' + enc(cursor) : '')),
  deleteSession: (id) => api.post('/api/codex/session/delete', { id }),
  /** 引用线程：整理成 Markdown 落进 uploads，回 { path, name, count } */
  quoteSession: (id, title = '') => api.post('/api/codex/session/quote', { id, ...(title ? { title } : {}) }),
  /** 预热：{ sessionId } 把老会话载进进程；{ projectId, codexModel, codexApproval, codexSandbox } 给新对话备线程。回 202 */
  prewarm: (body) => api.post('/api/codex/prewarm', body),
  /** 新对话的预计上下文占用与自动压缩点：请求体同预热；带 sessionId 只回压缩点 */
  draftContext: (body) => api.post('/api/codex/draft-context', body),
  prediction: (sessionId, turnId, signal) => api.post('/api/codex/prediction', { sessionId, turnId }, { signal }),
  stop: (sessionId) => api.post('/api/codex/stop', sessionId ? { sessionId } : {}),
  /** 线程操作：fork / revert / compact / steer / rename / archive / unarchive / review / shell / migrate / queue/* / goal */
  op: (op, session, body = {}) => api.post('/api/codex/thread/' + op, { session, ...body }),
  /** 派生的子智能体（只读）：名册、更早的轮、实时流的地址 */
  agents: (session) => api.get('/api/codex/subagents?session=' + enc(session)),
  agentTurns: (session, agent, cursor) => api.get(`/api/codex/subagents/turns?session=${enc(session)}&agent=${enc(agent)}&cursor=${enc(cursor)}`),
  agentStreamPath: (session, agent) => `/api/codex/subagents/stream?session=${enc(session)}&agent=${enc(agent)}`,
  queue: (session) => api.get('/api/codex/thread/queue?session=' + enc(session)),
  active: () => api.get('/api/codex/active'),
  models: () => api.get('/api/codex/models'),
  pool: () => api.get('/api/codex/pool'),
  poolActive: (id) => api.post('/api/codex/pool/active', { id }),
  usage: (account) => api.get('/api/codex/usage' + (account ? '?account=' + enc(account) : '')),
  settings: () => api.get('/api/codex/settings'),
  saveSettings: (patch) => api.post('/api/codex/settings', patch),
  answer: (qid, payload) => api.answer(qid, payload),
};
