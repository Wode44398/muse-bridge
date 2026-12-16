// 连接器 · 派活给 bridge 里的 Claude：delegate 开一个新会话（或往已有会话里接着说），delegate_check 等结果、回答它的提问。
// 适合多步重活：bridge 里的 Claude 在服务器上有全套本地工具、子 agent 与 Workflow，一轮能跑几十分钟；连接器这边单次调用最长约 3 分钟，
// 所以 delegate 最多等 wait_sec（默认 60、上限 150）就先回会话 id，之后用 delegate_check 接着等。
// 这些会话和用户自己开的一样出现在 bridge 的会话列表里（用户能点进去看、插话）。底层就是 chat.send / chat.wait / chat.answer 操作。

import { callOp, OpError } from '../../../agent-api/registry.mjs';
import { opEnv } from './bridge-ops.mjs';
import { text, fail, oneLine } from '../common.mjs';

const MAX_WAIT = 150;

// 操作回来的 next / 提示里说的是 chat.*：换成这边的工具名
function forModel(r) {
  const o = { ...r };
  if (o.next) o.next = String(o.next).replace(/chat\.wait/g, 'delegate_check').replace(/chat\.answer/g, 'delegate_check 的 answer').replace(/chat\.send/g, 'delegate(session)');
  if (Array.isArray(o.pending)) o.pending = o.pending.map((p) => ({ ...p, answerWith: p.answerWith ? 'delegate_check(session, answer:{id, …}) —— ' + p.answerWith : undefined }));
  return o;
}
const json = (o) => text(JSON.stringify(forModel(o), null, 1));
const errText = (e) => (e instanceof OpError ? `${e.code}：${e.message}${e.hint ? '（' + e.hint + '）' : ''}` : String(e?.message || e));

async function delegateTool(conn, a, extra) {
  const task = String(a.task || '').trim();
  if (!task) return fail('缺少 task');
  const wait = Math.min(Math.max(0, Number(a.wait_sec ?? 60)), MAX_WAIT);
  const args = { message: task, wait };
  if (a.session) { args.sessionId = String(a.session); args.whenBusy = a.when_busy === 'steer' ? 'steer' : 'queue'; }
  else {
    if (a.project) args.project = String(a.project);
    if (a.worktree === true) args.worktree = true;
  }
  if (a.model) args.model = String(a.model);
  if (a.effort) args.effort = String(a.effort);
  try {
    const r = await callOp(conn.ctx, 'chat.send', args, opEnv(conn, extra?.signal || null));
    return json({ ...r, ...(r.status === 'running' ? { next: `bridge 里的 Claude 还在做：用 delegate_check(session:"${r.sessionId}") 接着等；用户也能在 bridge 的会话列表里看它` } : {}) });
  } catch (e) { return fail(errText(e)); }
}

async function checkTool(conn, a, extra) {
  const sid = String(a.session || '').trim();
  if (!sid) {
    // 不带会话：列出还在等人回答的（连接器派出去的与用户自己的都算）
    try { return json(await callOp(conn.ctx, 'chat.pending', {}, opEnv(conn, extra?.signal || null))); } catch (e) { return fail(errText(e)); }
  }
  const env = opEnv(conn, extra?.signal || null);
  try {
    if (a.answer && typeof a.answer === 'object') {
      await callOp(conn.ctx, 'chat.answer', a.answer, env);
    }
    if (a.stop === true) return json(await callOp(conn.ctx, 'chat.stop', { sessionId: sid }, env));
    const wait = Math.min(Math.max(0, Number(a.wait_sec ?? 60)), MAX_WAIT);
    return json(await callOp(conn.ctx, 'chat.wait', { sessionId: sid, timeout: wait }, env));
  } catch (e) { return fail(errText(e)); }
}

export function delegateTools() {
  return [
    {
      name: 'delegate', group: 'delegate', scope: 'bridge', title: '将任务委派给 Bridge 中的 Claude',
      description: '把一件事交给 bridge 里的 Claude 去做（它在服务器上有完整的本地工具、子 agent、Workflow，按用户在 bridge 里的设置干活，能连续跑很久）。'
        + '不带 session = 开新会话（project 选项目，可选 worktree:true 先切 git worktree）；带 session = 在那个会话里接着说（它正在跑时默认排队，when_busy:"steer" 插进当前这一轮）。'
        + `最多等 wait_sec 秒（默认 60，上限 ${MAX_WAIT}）：做完就带回复返回，没做完先回会话 id，再用 delegate_check 等。task 要写全——它看不到你这边的对话。会话会出现在用户的 bridge 会话列表里。`,
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', maxLength: 100000, description: '交代的事（完整说明：目标、相关文件路径、做完的标准）' },
          session: { type: 'string', description: '接着哪个会话说；不填开新会话' },
          project: { type: 'string', description: '新会话开在哪个项目（bridge_call projects.list 的 id）' },
          worktree: { type: 'boolean' },
          model: { type: 'string', description: '模型 id（bridge_call chat.models 查）；不填用 bridge 的默认' },
          effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
          when_busy: { type: 'string', enum: ['queue', 'steer'] },
          wait_sec: { type: 'integer', minimum: 0, maximum: MAX_WAIT },
        },
        required: ['task'], additionalProperties: false,
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
      run: (conn, a, extra) => delegateTool(conn, a, extra),
    },
    {
      name: 'delegate_check', group: 'delegate', scope: 'bridge', title: '看派出去的活',
      description: '等 delegate 派出去的会话：做完（status=done，带 reply）、出错、被停、在等人回答（needs_input，带 pending）或到点（running，带目前的进度），先到先回。'
        + 'answer = 回答它的提问或审批（{id, answers:[…]} 或 {id, decision:"once"|"always"|"deny"…}，id 来自 pending），答完接着等；stop:true 停掉它这一轮；不带 session 列出所有在等人回答的。',
      inputSchema: {
        type: 'object',
        properties: {
          session: { type: 'string' },
          wait_sec: { type: 'integer', minimum: 0, maximum: MAX_WAIT },
          answer: { type: 'object', description: 'chat.answer 的参数：{ id, answers? | decision? | feedback? | cancel? }', additionalProperties: true },
          stop: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      run: (conn, a, extra) => checkTool(conn, a, extra),
    },
  ];
}

export const delegateSummary = (a) => (a.session ? `接着会话 ${String(a.session).slice(0, 8)} 说：` : '新会话：') + oneLine(a.task, 240);
