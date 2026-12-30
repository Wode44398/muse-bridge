// 外部子智能体：ChatGPT 账号的会话把活派给模型中心的型号。
// 不走 Codex 自己的 spawn_agent：一个 app-server 进程只有一个提供方，而且 ChatGPT 账号上派给子智能体的任务说明由 OpenAI 加密，别家模型读不到。
// 这里由 bridge 的工具收下明文任务，在模型中心那个进程里开一条线程跑完，把最后的答复交回去。
// 权限、工作目录、计划模式跟派它的那一轮走；要批准的命令弹在派它的对话里；那一轮不管怎么结束，它都跟着停：没人看得到、停得了的不能留着跑。
import { genEmit } from '@bridge/core/runtime/gen.mjs';
import { fitEffort } from '@bridge/core/collab/models.mjs';
import { codexSearchPolicy } from '@bridge/core/runtime/model-hub/search/index.mjs';
import { agentPolicy } from '@bridge/core/runtime/dispatch-agents.mjs';
import * as approvals from '../approvals/index.mjs';
import { behaviorThreadParams, reasoningSummaryOf } from '../settings.mjs';
import { memoryConfig } from '../settings/host-memory.mjs';
import { compactLimitFor } from '../compact.mjs';
import { codexMemoryRoots, codexMemorySection } from '../collab-memory.mjs';
import { codexEfforts } from '../hub/catalog.mjs';
import { hubCatalog, hubEffort, hubRoute, hubTurnModel, resolveHubModel } from '../hub/provider.mjs';
import { touch } from '../pool/hosts.mjs';
import { callHandler, namespaceSpec } from '../tools/hub.mjs';
import { SEARCH_GROUP } from '../tools/groups/basic.mjs';
import { PROJECTLESS } from '../projectless.mjs';
import { agentEnded, agentPath, agentStarted, extAgent, extAgentsOf } from './ledger.mjs';

// 这两档不给子智能体：Ultra 会自己再往下派，Persistent 会一直跑
export const NOT_FOR_AGENTS = new Set(['ultra', 'persistent']);
const SEARCH_NS = 'bridge_search';

/** 此刻不能派的原因（给模型看）；能派回 ''。 */
export function whyNoExternal(ctx) {
  const p = agentPolicy(ctx, 'codex');
  return p.subagent && p.pool === 'hub' ? '' : '用户没有允许派模型中心的型号（设置 › Codex › 子智能体调用策略 › 可用模型）。改用 spawn_agent。';
}

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
/** 型号名 → 「<服务>/<型号>」。也认型号本名和显示名，指得出唯一一个才算。 */
export function pickModel(ctx, want) {
  if (resolveHubModel(want, ctx)) return String(want);
  const all = hubCatalog(ctx).flatMap((s) => s.models.map((m) => ({ ...m, service: s.name })));
  const hits = all.filter((m) => same(m.model, want) || same(m.label, want));
  if (hits.length === 1) return hits[0].id;
  const list = (hits.length ? hits : all).slice(0, 60).map((m) => `${m.id}（${m.label} · ${m.service}）`).join('\n');
  throw new Error(!all.length ? '模型中心里没有给 Codex 用的模型。' : `${hits.length ? `有 ${hits.length} 个型号叫「${want}」` : `模型中心里没有「${want}」`}，model 要写下面左边的完整写法：\n${list}`);
}

function pickEffort(spec, want) {
  const levels = codexEfforts(spec?.efforts).filter((e) => !NOT_FOR_AGENTS.has(e));
  return (levels.length && want && fitEffort(want, levels)) || hubEffort(spec, NOT_FOR_AGENTS.has(want) ? '' : want, 'medium');
}

// 取了名、线程还没开出来的：并行派的几个不能撞名
const naming = new Set();
/** 名字在同一个会话里不重复，用户靠它分清谁是谁。 */
function nameFor(ctx, parent, want) {
  const base = String(want || '').trim().replace(/[\s/\\]+/g, '_').slice(0, 40) || 'agent';
  const used = new Set(extAgentsOf(ctx, parent).map((a) => a.name));
  let name = base;
  for (let i = 2; used.has(name) || naming.has(parent + '/' + name); i++) name = `${base}_${i}`;
  return name;
}

const BRIEF = (name) => `你是主智能体派出的子智能体「${name}」。只完成收到的任务；你看不到主对话，缺信息时写明缺什么，不向用户提问。最后一条回复就是交给主智能体的全部结果：写清结论、依据和改过的文件。`;

// 逐轮附带，说过的会留在它的历史里：离开计划模式后接着用同一个，要说一句撤回
const PLANNING = '主对话正处于计划模式：只调查和分析，不改任何文件，不执行会改变状态的操作。';
const PLANNED = '计划模式已结束，先前「只调查、不改文件」的限制取消，按收到的任务执行。';

async function threadOf(ctx, { cwd, name, turnModel, home, projectless }) {
  const b = behaviorThreadParams(), sp = codexSearchPolicy({ viaHub: true, callerKind: ctx.kind });
  const search = sp.active && sp.mode === 'dynamic' ? await namespaceSpec(SEARCH_GROUP, ctx, cwd) : null;
  const limit = compactLimitFor(b.compactFrac, turnModel, { home });
  const instructions = [
    BRIEF(name),
    search && `联网查询用 ${SEARCH_NS}.web_search。`,
    b.instructions && '## 用户的自定义指令\n' + b.instructions,
    !projectless && codexMemorySection(ctx, cwd),
  ].filter(Boolean).join('\n\n');
  return { params: {
    developerInstructions: instructions,
    ...(search ? { dynamicTools: [search] } : {}),
    config: {
      ...b.config, ...memoryConfig({ generate: false, allowTools: true }),
      ...(search ? { web_search: 'disabled' } : {}), ...(limit ? { model_auto_compact_token_limit: limit } : {}),
      suppress_unstable_features_warning: true,
      agents: { enabled: false },   // 不再往下派：名册与停止都只管这一层
      features: { ...approvals.homeFeatures({ userInputInDefaultMode: false }), memories: false },
    },
  } };
}

const ENDS = { completed: 'done', interrupted: 'stopped' };
const RESULT_MAX = 100_000;

/**
 * 跑一个外部子智能体，等它答完。
 * @param {object} args { task_name?, message, model?, reasoning_effort?, agent_id? }：给了 agent_id 就接着用那一个（带着它自己的上下文）
 * @param {{ callId?: string, signals?: (AbortSignal|null)[] }} o  callId = 这次工具调用的条目号，对话里那一行的 id；signals = 用户停止之外还要跟着停的
 * @returns {Promise<{ text: string, isError: boolean }>} 第一行是「agent_id=…」，主线程接着用同一个时填它
 */
export async function runExtAgent(ctx, gen, args, { callId = '', signals = [] } = {}) {
  const message = String(args.message || '').trim();
  if (!message) throw new Error('message 不能为空');
  const old = args.agent_id ? extAgent(ctx, args.agent_id) : null;
  if (args.agent_id && old?.parent !== gen.sessionId) throw new Error('这个对话没有派过这个子智能体，去掉 agent_id 另派一个。');
  if (old?.status === 'running') throw new Error('这个子智能体还在跑，等它答完再发。');
  if (!old && !args.model) throw new Error('要写 model。');

  const model = args.model ? pickModel(ctx, args.model) : old.model;
  const effort = pickEffort(resolveHubModel(model, ctx)?.spec, args.reasoning_effort || old?.effort);
  const route = hubRoute(ctx, { model }), { server } = route;
  const { turnModel } = hubTurnModel(ctx, model, null, effort);
  const name = old?.name || nameFor(ctx, gen.sessionId, args.task_name);
  const slot = gen.sessionId + '/' + name, projectless = gen.projectId === PROJECTLESS;
  const plan = gen.planMode ? PLANNING : old?.planned ? PLANNED : '';
  const stop = AbortSignal.any([gen.abort.signal, ...signals.filter(Boolean)]);
  const send = (ev) => genEmit(gen, ev);
  const approve = approvals.approvalHandler(ctx, { getGen: () => gen, send: (ev) => send(ev?.type === 'perm_request' ? { ...ev, agent: name } : ev), signal: stop });
  // 搜索工具按「这一轮」认调用者：给它自己的一份，别的中枢工具它没有
  const own = { agent: 'codex', sessionId: '', turnId: '', ctxKey: gen.ctxKey, cwd: gen.cwd, approvalPolicy: gen.approvalPolicy, sandbox: gen.sandbox, abort: { signal: stop }, events: [], subscribers: new Set(), done: false };
  const searching = callHandler(ctx, () => own);

  let id = '', status = 'error';
  naming.add(slot);
  try {
    const thread = await threadOf(ctx, { cwd: gen.cwd, name, turnModel, home: route.home, projectless });
    const r = await server.runTurn({
      message, threadId: old?.id || null, model: turnModel, effort, cwd: gen.cwd, sandbox: gen.sandbox, approvalPolicy: gen.approvalPolicy,
      thread, writableRoots: projectless ? [] : codexMemoryRoots(ctx, gen.cwd), signal: stop,
      turn: { summary: reasoningSummaryOf(), ...(plan ? { additionalContext: { 'bridge.plan': { kind: 'application', value: plan } } } : {}) },
      onServerRequest: [(req) => (req?.params?.namespace === SEARCH_NS ? searching(req) : undefined), approve],
      onSession: (tid) => {
        id = own.sessionId = tid;
        agentStarted(tid, { owner: ctx.key, parent: gen.sessionId, name, model, effort, planned: !!gen.planMode }, callId);
        naming.delete(slot);
        send({ type: 'tool', tool: { kind: 'subagent', id: callId || tid, activity: old ? 'interacted' : 'started', agentThreadId: tid, agentPath: agentPath(name) } });
      },
      onTurnStarted: (turnId) => { own.turnId = turnId; },
      // 名册的「正在做什么」与实时转录：bridge 自己接着的轮不进 agentLive，要另喂一份
      onNotification: (method, params) => { approve.onNotification(method, params); server.agentLive.note(method, params); },
    });
    status = ENDS[r.status] || 'error';
    const text = String(r.text || '').slice(0, RESULT_MAX), bad = status !== 'done';
    return { isError: bad, text: [`agent_id=${id} name=${name}`, bad && `没有完成：${r.errorMsg || (status === 'stopped' ? '被停止' : '未知错误')}`, text].filter(Boolean).join('\n\n') };
  } finally {
    own.done = true;
    naming.delete(slot);
    if (id) agentEnded(id, status);
    touch(route.key);   // 长任务刚跑完别被空闲回收
  }
}
