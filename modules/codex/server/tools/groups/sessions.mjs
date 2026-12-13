// 工具中枢 · 会话协作：Codex 会话开别的会话（Claude 缺省；协作驱动能当派活目标的几家都行）、和它们互发消息、看它们的汇报。
// 运行时在核心 runtime/session-family.mjs，经三个通用口 openSessionFor / sendFor / infoFor（第 3 期 S5b）。
//
// 和 Claude 的 mcp__sessions__* 的区别（与 agy 的同名组同口径）：
//   · 开 Claude 会话只开 fresh（Codex 的线程 Claude 分叉不了），工作目录 = 这个 Codex 会话的项目目录，或 project 指定的 Claude 项目；
//     开别家会话时 project 填那一家的项目（名字 / id / 绝对路径），不填就开在这个 Codex 会话的目录里；模型 / 档位交给那一家的驱动认；
//   · 不出 offer / proposal 卡片（Codex 分页不认那几种帧）：用户设置是「直接开始」就照开；「先问我 / 只在我要求时」档下
//     offer / own_initiative 不开，回一句话让模型先在对话里问；
//   · 协作空间开着「先问我」时，start_session / send_message 先弹审批卡（mustAsk，hub.mjs 执行；不给「始终允许」）；空间外照旧免卡；
//   · 汇报、消息、回执由内核的收件箱攒着，唤醒时交给 Codex 的协作驱动（collab.mjs：在跑插话、空闲无头开一轮）。
// 动态工具随线程冻结：老线程的 start_session 没有 agent / effort 参数，调进来时照常按开 Claude 会话处理。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { pluginOn } from '@bridge/core/plugins/state.mjs';
import { claudeDriver } from '@bridge/core/collab/claude-driver.mjs';
import { tierOf } from '@bridge/core/collab/models.mjs';
import {
  openSessionFor, sendFor, infoFor, resolveTarget, projectChoices, familyAgentTurnStart, familyAgentTurnEnded, reportModeOf, REPORT_PARAM_DESC,
} from '@bridge/core/runtime/session-family.mjs';
import { spawnTargets, labelOf } from '@bridge/core/collab/drivers.mjs';
import { resultText } from '@bridge/core/collab/instructions.mjs';
import { getProposal, updateProposal, TASK_ID_RE } from '@bridge/core/runtime/session-proposals.mjs';
import { sessionPolicy } from '@bridge/core/mcp/session-tools.mjs';
import { identityOfCtx } from '@bridge/core/runtime/identity.mjs';
import { relayTurn } from '../deliver.mjs';
import { onCodexTurnStart, onCodexTurnEnd, onCodexUserTurn } from '../turn-hooks.mjs';
import { collabAskFirst } from '../collab-ask.mjs';
import { codexTitleOf } from '../../collab.mjs';

const MIN_BACKGROUND = 80;
const MAX_BRIEF = 32_000;
const STATE_TXT = { working: '正在干活', idle: '空闲' };
const out = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

// —— 轮边界（第 3 期：内核的通用回调；不再用 registerFamilyAgent 垫片）——
// 开工：真人发话 = 连续自动续清零、攒着的汇报稍后送；转来的轮只告诉内核「开工了」（父会话在 dimensio 那边时它要知道）。
// 新会话首轮开工时还没有线程 id：那一轮由内核自己发起（开会话），不需要这一下。
onCodexTurnStart((ctx, gen, { relay }) => {
  try { if (gen?.sessionId) familyAgentTurnStart(ctx, 'codex', gen.sessionId, { user: !relay }); } catch {}
});
// 认领的轮后来认出是用户在 Codex 里排队的那条（D9）：补一次真人发话
onCodexUserTurn((ctx, gen) => {
  try { if (gen?.sessionId) familyAgentTurnStart(ctx, 'codex', gen.sessionId, { user: true }); } catch {}
});
// 收工：交给内核（汇报给父会话、结案调用、发回执、收件箱里有东西就送过来）。Codex 的状态 → 内核的三种
const STATUS = { completed: 'done', interrupted: 'stopped' };
onCodexTurnEnd((ctx, gen, info) => {
  try {
    if (!gen?.sessionId) return;
    const status = gen.abort?.signal?.aborted && info?.status !== 'completed' ? 'stopped' : (STATUS[info?.status] || 'failed');
    familyAgentTurnEnded(ctx, 'codex', gen, { status, text: String(info?.text || '') });
  } catch {}
});

const START_DESC = `Start a separate session for a piece of work, only when the user asks to run something separately / in parallel. By default it is a Claude session (shown in the Claude page sidebar); "agent" picks another agent. The user can open, talk to and stop it in that agent's page. No confirmation cards: the call starts it or says why not. It cannot see this conversation, so prompt + background must say everything. When its turn ends, its report arrives here as a new message and you continue — never poll or wait.`;

function startText(r, cwd) {
  const where = r.project ? `它在 Claude 项目「${r.project.name}」（${r.project.path}）里干活` : `它和你在同一个目录（${cwd}）里干活，只提交它自己改的文件`;
  return `已开出 Claude 子会话「${r.title}」（id: ${r.id}，name: ${r.name}），它正在后台干活，用户能在 Claude 分页的侧栏里点开它。${where}；它看不到这段对话和你没提交的改动。它这一轮结束时 bridge 会把它的汇报转给你（你在跑就插进当前这一轮，空闲就开新一轮）——别轮询、别等：用一句话告诉用户已经交给它了，然后结束这一轮或接着做别的。要追加指示用 send_message（to="${r.name}"）。`;
}

// 能派给的几家（开 Claude 永远在；其余按协作驱动登记表与这个身份能不能用）
function agentChoices(ctx) {
  let list = [];
  try { list = spawnTargets(ctx); } catch { list = []; }
  const ids = ['claude'];
  for (const d of list) if (d && d.agent && !ids.includes(d.agent)) ids.push(d.agent);
  return { ids, drivers: list };
}
function agentDesc(drivers, ids) {
  const parts = ids.map((id) => {
    const d = drivers.find((x) => x.agent === id);
    const hint = d && d.hint ? ` — ${String(d.hint).slice(0, 80)}` : '';
    return `"${id}" = ${d?.label || labelOf(id)}${id === 'claude' ? ' (default)' : ''}${hint}`;
  });
  // 跨 agent 开会话不限协作空间：空间外按默认上限（另加层数这一道），空间里按那个空间配的上限与「先问我」
  return `Which agent runs the new session: ${parts.join('; ')}. Inside a collaboration space folder that space's limits and ask-first setting apply.`;
}

export function makeCodexSessionsMcp({ ctx, getGen }) {
  const policy = sessionPolicy(ctx);
  const sidOf = () => { const g = getGen && getGen(); return g && g.sessionId; };
  const caller = (gen) => ({ agent: 'codex', sid: gen.sessionId, cwd: gen.cwd || '', gen });
  const { ids: agentIds, drivers } = agentChoices(ctx);
  return createSdkMcpServer({
    name: 'codex-sessions',
    version: '1.0.0',
    tools: [
      tool('start_session', START_DESC, {
        title: z.string().describe('Under 60 characters; names the task (shown in the sidebar).'),
        prompt: z.string().describe('The brief: the task, the files or area, what done looks like.'),
        background: z.string().describe(`At least ${MIN_BACKGROUND} characters: overall goal, decisions and constraints so far.`),
        initiation: z.enum(['user_asked', 'offer', 'own_initiative']).optional().describe('Who wants it; default "user_asked".'),
        agent: z.enum(agentIds).optional().describe(agentDesc(drivers, agentIds)),
        project: z.string().optional().describe('Claude: a Claude project name or id (list_sessions lists them). Other agents: that agent\'s project name / id or a folder\'s absolute path. Omit to use this folder.'),
        name: z.string().optional().describe('Short handle ([a-z0-9-], ≤24).'),
        model: z.string().optional().describe(`Optional model id of the chosen agent, or "auto:top" / "auto:hard" / "auto:normal" / "auto:light" (hardest / hard / routine / mechanical) to pick by difficulty without knowing its model ids: bridge resolves it per that agent's dispatch ladder, or opens its default model with a matching effort when it has none (never fails). Each agent's concrete models and efforts: bridge operation collab.agents. Omit for its default.`),
        effort: z.string().optional().describe('Optional reasoning effort for the chosen agent (its own levels); omit for its default.'),
        report: z.enum(['together', 'each']).optional().describe(REPORT_PARAM_DESC),
      }, async (a) => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没建立好（没有会话 id），先回复用户一句，下一轮再开。', true);
        if (relayTurn(gen)) return out('没有开：这一轮是 bridge 转来的消息（子会话汇报、会话间消息或 CI 事件）开的，不是用户发起的，这种轮里不替用户开新会话。真值得单独做就在回复里提一句，等用户开口。', true);
        const initiation = a.initiation || 'user_asked';
        if (initiation !== 'user_asked' && policy !== 'direct') {
          return out(policy === 'onRequest'
            ? '没有开：用户的设置是只在他明说时才开新会话。这件事就在这里做，或者在回复里用一句话提议。'
            : initiation === 'offer'
              ? '没有开：用户的设置是新会话要先问他。先在对话里问一句「另开一个会话做，还是就在这里做」，用户选另开再带 initiation:"user_asked" 调一次；没选就在这里做。'
              : '没有开：用户的设置是新会话要先问他。在回复里用一句话提议这件后续工作，用户同意了再带 initiation:"user_asked" 调。', true);
        }
        const title = String(a.title || '').trim().slice(0, 60);
        const prompt = String(a.prompt || '').trim();
        const background = String(a.background || '').trim();
        if (!title) return out('title 要给：60 字以内的任务名。', true);
        if (!prompt) return out('要给 prompt：交给新会话的完整任务说明（任务、涉及的文件或范围、做到什么算完）。', true);
        if (background.length < MIN_BACKGROUND) return out(`新会话看不到这段对话，background 至少 ${MIN_BACKGROUND} 个字符：整体目标、已经定下的事和约束、这一块在整件事里的位置。`, true);
        if (prompt.length + background.length > MAX_BRIEF) return out(`任务说明加背景太长了（${prompt.length + background.length} > ${MAX_BRIEF} 个字符），精简一下，新会话自己会读文件。`, true);
        // 老线程（动态工具冻结在加 agent 参数之前）调进来没有 agent：照旧开 Claude 会话
        const agent = typeof a.agent === 'string' && a.agent ? a.agent : 'claude';
        if (!agentIds.includes(agent)) return out(`没有开：「${agent}」现在不能当派活目标（没开，或这个账号没有）。能派给：${agentIds.join(' / ')}。`, true);
        const cwd = gen.cwd || '';
        const project = a.project ? String(a.project).trim().slice(0, 300) : undefined;
        const each = reportModeOf(a.report) === 'each' ? { report: 'each' } : {};   // 12-13：分开汇报
        // 身份按这个会话的主人现拼（不再写死管理员）；拼不出（账号停用）就交 null，由会话协作报「找不到登录身份」
        let who = null;
        try { who = identityOfCtx(ctx); } catch {}
        const from = { agent: 'codex', sid, cwd, title: codexTitleOf(ctx, sid) };
        if (agent === 'claude') {
          // Claude：模型 / 档位按 Claude 驱动的 normalize 认（同原来的白名单），结果文案不变
          const { model, effort, note } = claudeDriver.normalize(ctx, { model: a.model, effort: a.effort });
          const r = await openSessionFor(ctx, who, from, { agent: 'claude', title, prompt, background, name: a.name, model, effort, ...(project ? { project } : {}), ...each });
          if (!r.ok) return out('没能开出子会话：' + r.reason, true);
          return out(startText(r, cwd)
            // auto:<档>（12-09）：说明落到哪（或没有阶梯按默认模型开）；其余照旧的两句
            + (tierOf(a.model) && note ? `（${note}）` : '')
            + (a.model && !model && !tierOf(a.model) ? `（model「${a.model}」不是 Claude 认的模型，按默认模型开的。）` : '')
            + (a.effort && !effort ? `（effort「${a.effort}」不是 Claude 的档位，按默认档位开的。）` : ''));
        }
        // 别家：模型 / 档位交给那一家的驱动认（normalize），结果文案四家共用（协作说明 resultText，hub 再过一遍改口）
        const r = await openSessionFor(ctx, who, from, { agent, title, prompt, background, name: a.name, model: a.model, effort: a.effort, ...(project ? { project } : {}), ...each });
        return out(resultText('start', r, 'codex'), !r.ok);
      }),
      tool('send_message', 'Send a message to a session you are linked with: one you started (or its siblings / parent), one you exchanged calls with, or — inside a collaboration space — any session of the same folder written as "<agent>:<id>". "to" = its id, name or call id (call_xxxxxxxx) from list_sessions / start_session. If it is working the message joins its current turn; if idle it is woken. Its reply comes back here as a new message, so do not poll. A message is not the user speaking.', {
        to: z.string().describe('Session id, name, call id (call_xxxxxxxx), or "<agent>:<id>" inside a collaboration space.'),
        message: z.string().describe('Self-contained text.'),
      }, async (a) => {
        const gen = getGen && getGen();
        if (!gen?.sessionId) return out('当前会话还没有 id。', true);
        const text = String(a.message || '').trim();
        if (!text) return out('message 不能为空。', true);
        const r = await sendFor(ctx, caller(gen), { to: String(a.to || '').trim(), text });
        return out(resultText('send', r, 'codex'), !r.ok);
      }),
      tool('list_sessions', 'List the sessions linked with this conversation (started from it, its siblings, ones you exchanged calls with: id, name, agent, title, working or idle, start of the latest reply) and the user\'s Claude projects for start_session project.', {}, async () => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没有 id。');
        const f = await infoFor(ctx, caller(gen), { reports: true });
        const line = (s) => {
          const who = s.agent && s.agent !== 'claude' ? `（${labelOf(s.agent)}）` : '';
          return `- [${s.relation}] ${s.title || '（无标题）'}${who} — id: ${s.id}${s.name ? `，name: ${s.name}` : ''}${s.callId ? `，调用: ${s.callId}` : ''}，${STATE_TXT[s.state] || s.state}${s.each ? '，分开汇报' : ''}${s.report ? `\n  最新回复开头：${s.report.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`;
        };
        const rows = [...(f.children || []), ...(f.siblings || [])];
        const parent = f.parent ? [f.parent] : [];
        const linked = f.linked || [];
        const projs = projectChoices(ctx);
        const ptail = projs.length ? `\n用户的 Claude 项目（start_session 的 project 填名字或 id）：\n${projs.map((p) => `- ${p.name} — id: ${p.id}，${p.path}${p.def ? '（默认工作空间）' : ''}`).join('\n')}` : '';
        const blocks = [
          rows.length ? '你开的会话：\n' + rows.map(line).join('\n') : '这个会话还没开过子会话。',
          parent.length ? '开你的会话：\n' + parent.map(line).join('\n') : '',
          linked.length ? '有过往来的会话：\n' + linked.map(line).join('\n') : '',
        ].filter(Boolean);
        return out(blocks.join('\n') + ptail);
      }),
      tool('read_session', 'Read the latest reply (up to ~6000 characters) of a session you are linked with — to check a result before telling the user it is done.', {
        to: z.string().describe('Session id, name or call id (call_xxxxxxxx) from list_sessions.'),
      }, async (a) => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没有 id。', true);
        const to = String(a.to || '').trim();
        const c = caller(gen);
        const target = resolveTarget(ctx, sid, to, { agent: 'codex', cwd: c.cwd });
        const info = target ? (await infoFor(ctx, c, { ids: [to], reports: true, max: 6000 }))[to] : null;
        if (!target || !info) return out(`找不到和你有关的会话「${a.to}」，用 list_sessions 看 id 和 name。`, true);
        const who = info.agent && info.agent !== 'claude' ? `（${labelOf(info.agent)}）` : '';
        return out(info.report ? `会话 ${target}${who} 最新一条回复：\n\n${info.report}` : '这个会话还没有回复（可能刚开跑）。');
      }),
      tool('dismiss_task', 'Withdraw a session card by its task_id. The Codex page shows no cards (start_session starts or refuses at once), so normally there is nothing to withdraw.', {
        task_id: z.string().describe('task_xxxxxxxx'),
      }, async (a) => {
        const sid = sidOf();
        const id = String(a.task_id || '').trim();
        const p = sid && TASK_ID_RE.test(id) ? getProposal(ctx, id) : null;
        if (!p || p.parent !== sid) return out(`这个会话里没有 task_id 为 ${id || '(空)'} 的待开始任务：Codex 这边不出卡片，没有要撤回的。`);
        if (p.status === 'pending' || p.status === 'unanswered' || p.status === 'start_failed') {
          updateProposal(ctx, id, { status: 'dismissed', reason: 'withdrawn' });
          return out(`任务 ${id} 已撤回。`);
        }
        return out(`任务 ${id} 已经不在等待中（${p.status}），什么都没改。`);
      }),
    ],
  });
}

export const SESSIONS_GROUP = Object.freeze({
  key: 'sessions',
  description: '会话协作：开别的会话（缺省 Claude，也能开别家）做并行的活、给它们发消息、看它们的汇报。',
  // 同 agy：会话协作按这个会话主人的身份开会话，但本期仍只给管理员（成员准入另做审查）
  available: (ctx) => pluginOn('session-tools') && ctx?.kind === 'admin',
  build: ({ ctx, getGen }) => makeCodexSessionsMcp({ ctx, getGen }),
  // 「先问我」：开会话 / 发消息先弹卡（转来的轮里 start_session 反正会被拒，不为它弹卡），见 ../collab-ask.mjs
  mustAsk: (ctx, gen, t) => {
    if (t !== 'start_session' && t !== 'send_message') return false;
    if (t === 'start_session' && relayTurn(gen)) return false;
    return collabAskFirst(ctx, gen);
  },
});
