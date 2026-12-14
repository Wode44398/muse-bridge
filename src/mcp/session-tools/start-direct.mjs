// 不出卡片的开会话（Codex、Antigravity 共用）：这两家的页面不认 offer / 提议卡帧，Antigravity 单次工具调用还有 180 秒硬上限，
// 等不了用户点卡。用户设置是「直接开始」就照开；「先问我 / 只在我要求时」档下 offer / own_initiative 不开，回一句话让模型先在对话里问。
// 协作空间的「先问我」是另一道，在工具中枢的审批层（Codex 的 SESSIONS_GROUP.mustAsk、Antigravity 的 mcp/approval.mjs）。
// Claude 带卡片的那份在 mcp/session-tools.mjs。
//
// host（在 ./verbs.mjs 的基础上多几项）：
//   relayTurn(gen) → bool        这一轮是 bridge 转来的（汇报、会话间消息、CI 事件），没有真人在场
//   cwdOf(gen, sid) → string     这个会话的工作目录（开 Claude 会话的默认目录、判协作空间）
//   titleOf(sid) → string        这个会话的标题（进信封与子会话提示）
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { claudeDriver } from '../../collab/claude-driver.mjs';
import { tierOf } from '../../collab/models.mjs';
import { spawnTargets, labelOf } from '../../collab/drivers.mjs';
import { resultText } from '../../collab/instructions.mjs';
import { openSessionFor, reportModeOf, REPORT_PARAM_DESC } from '../../runtime/session-family.mjs';
import { identityOfCtx } from '../../runtime/identity.mjs';
import { sessionPolicy } from '../session-tools.mjs';

const MIN_BACKGROUND = 80;
const MAX_BRIEF = 32_000;
const out = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

/** 能派给的几家：Claude 排第一（缺省值），其余按协作驱动登记表与这个身份能不能用。出错就只给 Claude。 */
export function startTargets(ctx) {
  let list = [];
  try { list = spawnTargets(ctx); } catch { list = []; }
  const ids = ['claude'];
  for (const d of list) if (d && d.agent && !ids.includes(d.agent)) ids.push(d.agent);
  return { ids, drivers: list };
}

const START_DESC = (r) => `Start a separate session for a piece of work — a Claude session by default, or another agent's ("agent") — when the user asks to run something separately / in parallel (with the user's setting "start directly", also when the work belongs in its own session). It is an ordinary session in that agent's page: the user can open, talk to and stop it. No confirmation cards: the call starts it or says why not. It cannot see this conversation, so prompt + background must say everything. When its turn ends its report arrives here as a new message and you continue — never poll or wait. Later instructions go through ${r.send}; manage it afterwards with ${r.configure} / ${r.stop} / ${r.manage}.`;

export function startDirectTool({ ctx, getGen, host }) {
  const refs = { send: 'send_message', list: 'list_sessions', configure: 'configure_session', stop: 'stop_session', manage: 'manage_session', ...(host.refs || {}) };
  const policy = sessionPolicy(ctx);
  const { ids, drivers } = startTargets(ctx);
  const agentDesc = `Which agent runs it: ${ids.map((id) => {
    const d = drivers.find((x) => x.agent === id);
    const hint = d && d.hint ? ` — ${String(d.hint).replace(/\s+/g, ' ').slice(0, 80)}` : '';
    return `"${id}" = ${d?.label || labelOf(id)}${id === 'claude' ? ' (default)' : ''}${hint}`;
  }).join('; ')}. Inside a collaboration space folder that space's limits and ask-first setting apply.`;
  return tool('start_session', START_DESC(refs), {
    title: z.string().describe('Under 60 characters; names the task (shown in the sidebar).'),
    prompt: z.string().describe('The brief: the task, the files or area, what done looks like.'),
    background: z.string().describe(`At least ${MIN_BACKGROUND} characters: overall goal, decisions and constraints so far.`),
    initiation: z.enum(['user_asked', 'offer', 'own_initiative']).optional().describe('Who wants it; default "user_asked".'),
    agent: z.enum(ids).optional().describe(agentDesc),
    project: z.string().optional().describe(`Claude: a Claude project name or id (${refs.list} lists them). Other agents: that agent's project name / id or an absolute folder path. Omit to use this folder.`),
    name: z.string().optional().describe('Short handle ([a-z0-9-], ≤24).'),
    model: z.string().optional().describe('Optional model id of the chosen agent, or "auto:top" / "auto:hard" / "auto:normal" / "auto:light" (hardest / hard / routine / mechanical) to pick by difficulty without knowing its model ids: bridge resolves it per that agent\'s dispatch ladder, or opens its default model with a matching effort when it has none (never fails). Each agent\'s concrete models and efforts: bridge operation collab.agents. Omit for its default.'),
    effort: z.string().optional().describe('Optional reasoning effort in the chosen agent\'s own levels; omit for its default.'),
    report: z.enum(['together', 'each']).optional().describe(REPORT_PARAM_DESC),
  }, async (a) => {
    const gen = getGen && getGen();
    const sid = gen && gen.sessionId;
    if (!sid) return out('当前会话还没建立好（没有会话 id），先回复用户一句，下一轮再开。', true);
    // 转来的轮没有真人在场：「直接开始」档和用户在场的轮一视同仁（规划者被组员汇报叫醒后要能接着派活）；别的档不替用户开
    if (host.relayTurn(gen) && policy !== 'direct') return out('没有开：这一轮是 bridge 转来的消息（子会话汇报、会话间消息或 CI 事件）开的，不是用户发起的，这种轮里不替用户开新会话。真值得单独做就在回复里提一句，等用户开口。', true);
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
    // 冻结在加 agent 参数之前的老线程调进来没有 agent：照旧开 Claude 会话
    const agent = typeof a.agent === 'string' && a.agent ? a.agent : 'claude';
    if (!ids.includes(agent)) return out(`没有开：「${agent}」现在不能当派活目标（没开，或这个账号没有）。能派给：${ids.join(' / ')}。`, true);
    const cwd = host.cwdOf(gen, sid) || '';
    // 身份按这个会话的主人现拼；拼不出（账号停用）就交 null，由内核报「找不到登录身份」
    let who = null;
    try { who = identityOfCtx(ctx); } catch {}
    const from = { agent: host.agent, sid, cwd, title: host.titleOf(sid) || '' };
    const extra = {
      ...(a.project ? { project: String(a.project).trim().slice(0, 300) } : {}),
      ...(reportModeOf(a.report) === 'each' ? { report: 'each' } : {}),
    };
    if (agent === 'claude') {
      // Claude：模型 / 档位按 Claude 驱动的 normalize 认（认不出的丢掉、照开，结果里说一句）
      const { model, effort, note } = claudeDriver.normalize(ctx, { model: a.model, effort: a.effort });
      const r = await openSessionFor(ctx, who, from, { agent: 'claude', title, prompt, background, name: a.name, model, effort, ...extra });
      if (!r.ok) return out('没能开出子会话：' + r.reason, true);
      const where = r.project ? '' : `它和你在同一个目录（${cwd}）里干活，只提交它自己改的文件。`;
      return out(resultText('start', { ...r, agent: 'claude' }, host.agent) + where
        + (tierOf(a.model) && note ? `（${note}）` : '')
        + (a.model && !model && !tierOf(a.model) ? `（model「${a.model}」不是 Claude 认的模型，按默认模型开的。）` : '')
        + (a.effort && !effort ? `（effort「${a.effort}」不是 Claude 的档位，按默认档位开的。）` : ''));
    }
    // 别家：模型 / 档位交给那一家的驱动认（内核里调 normalize）；可能回 pending（会话 id 晚到，先用调用号指代）
    const r = await openSessionFor(ctx, who, from, {
      agent, title, prompt, background, name: a.name,
      ...(typeof a.model === 'string' && a.model.trim() ? { model: a.model.trim().slice(0, 120) } : {}),
      ...(typeof a.effort === 'string' && a.effort.trim() ? { effort: a.effort.trim().slice(0, 40) } : {}),
      ...extra,
    });
    return out(resultText('start', r, host.agent), !r.ok);
  });
}
