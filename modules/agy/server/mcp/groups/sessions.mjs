// 工具中枢 · 会话协作：Antigravity 会话开别的会话（Claude / Antigravity / Codex / dimensio，看这个身份能派给哪几家）、
// 和它们互发消息（运行时在核心 runtime/session-family.mjs 的通用口 openSessionFor / sendFor / infoFor）。
//
// 和 Claude 的 mcp__sessions__* 的区别：
//   · 开 Claude 会话只开 fresh（agy 的对话 Claude 分叉不了），工作目录 = 这个 agy 会话的目录，或 project 指定的那一家的项目；
//   · 没有卡片：agy 前端不认 offer / proposal / family_link 帧，而且 agy 单次工具调用 180 秒硬上限，等不了用户点卡。
//     用户设置是「直接开始」就照开；「先问我 / 只在我要求时」档下 offer / own_initiative 不开，回一句话让模型先在对话里问；
//     协作空间里的「先问我」是另一道：在审批卡上（mcp/approval.mjs）；
//   · 开别家的会话（agent 不是 claude）：内核在 20 秒内拿不到会话 id 就回 pending，这里把调用号 call_xxx 交给模型；
//   · 子会话收工的汇报、子会话发来的消息由 session-family 的收件箱照常攒着，唤醒时交给 agy 的协作驱动（../../collab.mjs：
//     在跑就插话、插不进稍后再送，没在跑就无头开一轮）。轮边界的钩子也在那边登记。
//   · 管自己开的子会话（12-13）：configure_session 改它的模型 / 推理强度、stop_session 停下它这一轮（内核 configureFor / stopFor；
//     agy 子会话交给 ../../collab.mjs 驱动的 configure / stop）。只动自己派出去的活，审批上免卡（mcp/approval.mjs）。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { pluginOn } from '@bridge/core/plugins/state.mjs';
import { claudeDriver } from '@bridge/core/collab/claude-driver.mjs';
import { tierOf } from '@bridge/core/collab/models.mjs';
import { openSessionFor, sendFor, infoFor, resolveTarget, projectChoices, reportModeOf, REPORT_PARAM_DESC, configureFor, stopFor } from '@bridge/core/runtime/session-family.mjs';
import { spawnTargets, labelOf } from '@bridge/core/collab/drivers.mjs';
import { resultText } from '@bridge/core/collab/instructions.mjs';
import { callById, callsOf, CALL_RE } from '@bridge/core/collab/calls.mjs';
import { getProposal, updateProposal, TASK_ID_RE } from '@bridge/core/runtime/session-proposals.mjs';
import { sessionPolicy } from '@bridge/core/mcp/session-tools.mjs';
import { identityOfCtx } from '@bridge/core/runtime/identity.mjs';
import { getSessionMeta } from '../../sessions.mjs';
import { listProjects } from '../../projects.mjs';
import { RELAY_NOTE } from '../deliver.mjs';

const MIN_BACKGROUND = 80;
const SESSION_TOOLS = new Set(['start_session', 'send_message', 'list_sessions', 'read_session', 'dismiss_task', 'configure_session', 'stop_session']);
const MAX_BRIEF = 32_000;
const STATE_TXT = { working: '正在干活', idle: '空闲' };
const out = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

const agyTitle = (ctx, sid) => {
  const m = sid ? getSessionMeta(ctx?.agyDir, sid) : null;
  return String(m?.customTitle || m?.title || '').slice(0, 120);
};
// 这一轮是 bridge 转来的消息开的（子会话汇报、会话间消息、CI 事件），没有真人在场
const relayTurn = (gen) => String(gen?.userText || '').startsWith(RELAY_NOTE);

// 能派给哪几家（agent 参数的枚举）：协作驱动登记表里有写侧、这个身份能用的；Claude 排第一（缺省值）。出错 / 一家都没有就只给 Claude
function targetIds(ctx) {
  let ids = [];
  try { ids = spawnTargets(ctx).map((d) => d.agent); } catch { ids = []; }
  const rest = ids.filter((a) => a !== 'claude');
  return ['claude', ...rest];
}

// agy 看到的是合并后的 sessions 一个工具（catalog.mjs 的 AGY_TOOL_FAMILIES）：说明与回执里提到别的动作一律写
// sessions(action:"…")。尤其别写裸的 send_message——agy 自带同名工具（发给它自己的子代理）。
const START_DESC = `Start a separate session for a piece of work — a Claude session by default, or another agent's (agent) — only when the user asks to run something separately / in parallel. It is an ordinary session in that agent's page (the user can open, talk to and stop it). No confirmation cards: the call starts it or says why not. It cannot see this conversation, so prompt + background must say everything. When its turn ends, its report arrives here as a new message and you continue — never poll or wait.`;

// 管自己开的子会话（12-13）：改模型 / 推理强度、停下这一轮。都经内核 configureFor / stopFor，只认这个会话自己开的子会话
//（父子表 parent === 本会话）；不是开会话、发消息，审批上按只看的那几样免卡（mcp/approval.mjs）
const CONFIGURE_DESC = `Change the model and/or reasoning effort of a session you started — no restart, no message to it. Its next turn uses the new settings (a Claude session that is working switches inside its current turn). The user sees it on that session's model picker. Give only what changes; "default" puts model / effort back to the default. "to" = its id or name from sessions(action:"list") (only sessions you started). Use it instead of stopping and restarting a session just to change its model.`;
const STOP_DESC = 'Stop a session you started mid-turn — the user asked to stop, or it went off track. Like the user pressing stop in that session. What it already changed stays where it is; sessions(action:"send") it later to continue. "to" = its id or name from sessions(action:"list") (only sessions you started).';
const isDefault = (v) => typeof v === 'string' && /^\s*default\s*$/i.test(v);
// 工具参数 → 内核的写法：没给 = 不改（undefined）；"default" = 回到默认（null）；其余原样
const cfgArg = (v, max) => (v === undefined || v === null ? undefined : isDefault(v) ? null : String(v).trim().slice(0, max) || undefined);
const childOf = (r) => `${labelOf(r.agent)} 子会话「${r.title}」`;

function configureText(r) {
  const now = [r.model !== undefined ? `模型 ${r.model || '默认'}` : '', r.effort !== undefined ? `推理强度 ${r.effort || '默认'}` : ''].filter(Boolean).join('、');
  const when = r.applied === 'live' ? '它正在跑，这一轮剩下的部分已经按新的跑。' : '它下一轮开跑时生效（被你的 sessions(action:"send") 唤醒、或用户在那里发话时）。';
  return `已把${childOf(r)}改成：${now || '（原样）'}。${when}${r.note ? r.note : ''}`;
}
function stopText(r) {
  if (r.wasRunning === false) return `${childOf(r)}现在没在跑，不用停。`;
  return `已停下${childOf(r)}这一轮。它改到一半的东西留在原处；要它接着做，用 sessions(action:"send") 告诉它。`;
}

function startText(r, cwd) {
  const where = r.project ? `它在 Claude 项目「${r.project.name}」（${r.project.path}）里干活` : `它和你在同一个目录（${cwd}）里干活，只提交它自己改的文件`;
  return `已开出 Claude 子会话「${r.title}」（id: ${r.id}，name: ${r.name}），它正在后台干活，用户能在 Claude 分页的侧栏里点开它。${where}；它看不到这段对话和你没提交的改动。它这一轮结束时 bridge 会把它的汇报作为一条新消息转给你并让你接着干——别轮询、别等：用一句话告诉用户已经交给它了，然后结束这一轮或接着做别的。要追加指示用 sessions(action:"send")，to 填 "${r.name}"。`;
}
// 开别家会话的结果：四家共用的文案（collab/instructions.mjs resultText），pending 时补一句「开起来后会出现在列表里」
function foreignStartText(r) {
  const base = resultText('start', r, 'agy');
  if (!r.ok || !r.pending) return base;
  return `${base}它开起来后会出现在 sessions(action:"list") 里；在那之前它的会话 id 还没定，sessions(action:"send") / sessions(action:"read") 还找不到它，用调用号 ${r.callId || ''} 跟用户说起它就行。`;
}

// 这个 agy 会话的工作目录（判协作空间、开 Claude 会话的默认目录）：这一轮的 gen，取不到看侧车表
function cwdOfFor(ctx) {
  return (gen, sid) => (gen && gen.cwd) || getSessionMeta(ctx?.agyDir, sid)?.cwd || '';
}

export function makeAgySessionsMcp({ ctx, getGen }) {
  const policy = sessionPolicy(ctx);
  const sidOf = () => { const g = getGen && getGen(); return g && g.sessionId; };
  const targets = targetIds(ctx);
  const cwdOf = cwdOfFor(ctx);
  return createSdkMcpServer({
    name: 'agy-sessions',
    version: '1.0.0',
    tools: [
      tool('start_session', START_DESC, {
        title: z.string().describe('Under 60 characters; names the task (shown in the sidebar).'),
        prompt: z.string().describe('The brief: the task, the files or area, what done looks like.'),
        background: z.string().describe(`At least ${MIN_BACKGROUND} characters: overall goal, decisions and constraints so far.`),
        initiation: z.enum(['user_asked', 'offer', 'own_initiative']).optional().describe('Who wants it; default "user_asked".'),
        project: z.string().optional().describe('A project of the target agent: name, id or absolute folder path (sessions(action:"list") lists them); omit to use this folder.'),
        name: z.string().optional().describe('Short handle ([a-z0-9-], ≤24).'),
        model: z.string().optional().describe(`Optional model id of the chosen agent, or "auto:top" / "auto:hard" / "auto:normal" / "auto:light" (hardest / hard / routine / mechanical) to pick by difficulty without knowing its model ids: bridge resolves it per that agent's dispatch ladder, or opens its default model with a matching effort when it has none (never fails). Each agent's concrete models and efforts: bridge operation collab.agents. Omit for its default.`),
        agent: z.enum(targets).optional().describe(`Which agent runs it (default "claude"): ${targets.map((x) => `${x} = ${labelOf(x)}`).join(', ')}.`),
        effort: z.string().optional().describe('Optional reasoning effort in the target agent\'s own terms; omit for its default.'),
        report: z.enum(['together', 'each']).optional().describe(REPORT_PARAM_DESC),
      }, async (a) => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没建立好（没有会话 id），先回复用户一句，下一轮再开。', true);
        // 转来的轮（没有真人在场）：「直接开始」档（12-13）和用户在场的轮一视同仁（规划者被组员汇报叫醒后要能接着派活）；别的档照旧不开
        if (relayTurn(gen) && policy !== 'direct') return out('没有开：这一轮是 bridge 转来的消息（子会话汇报、会话间消息或 CI 事件）开的，不是用户发起的，这种轮里不替用户开新会话。真值得单独做就在回复里提一句，等用户开口。', true);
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
        const agent = a.agent || 'claude';
        if (!targets.includes(agent)) return out(`没有开：agent 只能是 ${targets.join(' / ')}。`, true);
        const cwd = gen.cwd || getSessionMeta(ctx.agyDir, sid)?.cwd || '';
        // 身份按这个会话的主人现拼（不再写死管理员）；拼不出（账号停用）就交 null，由会话协作报「找不到登录身份」
        let who = null;
        try { who = identityOfCtx(ctx); } catch {}
        const caller = { agent: 'agy', sid, cwd, title: agyTitle(ctx, sid) };
        const project = a.project ? { project: String(a.project).trim().slice(0, 300) } : {};
        if (reportModeOf(a.report) === 'each') project.report = 'each';   // 12-13：分开汇报（和项目一起展开进请求）
        if (agent === 'claude') {
          // Claude：模型 / 档位按 Claude 驱动的 normalize 认（认不出的丢掉、照开）；结果文案与以前一样
          const { model, effort, note } = claudeDriver.normalize(ctx, { model: a.model, effort: a.effort });
          const r = await openSessionFor(ctx, who, caller, { agent: 'claude', title, prompt, background, name: a.name, model, effort, ...project });
          if (!r.ok) return out('没能开出子会话：' + r.reason, true);
          return out(startText(r, cwd)
            // auto:<档>（12-09）：说明落到哪（或没有阶梯按默认模型开）；其余照旧的两句
            + (tierOf(a.model) && note ? `（${note}）` : '')
            + (a.model && !model && !tierOf(a.model) ? `（model「${a.model}」不是 Claude 认的模型，按默认模型开的。）` : '')
            + (a.effort && !effort ? `（effort「${a.effort}」不是 Claude 认的档位，按默认档位开的。）` : ''));
        }
        // 别家：模型 / 档位交给那一家的 normalize（内核里调）；可能回 pending（会话 id 晚到）
        const r = await openSessionFor(ctx, who, caller, {
          agent, title, prompt, background, name: a.name,
          ...(typeof a.model === 'string' && a.model.trim() ? { model: a.model.trim().slice(0, 120) } : {}),
          ...(typeof a.effort === 'string' && a.effort.trim() ? { effort: a.effort.trim().slice(0, 40) } : {}),
          ...project,
        });
        return out(foreignStartText(r), !r.ok);
      }),
      tool('send_message', 'Send a message to a session you started (or one of its siblings, or one you have exchanged messages with). "to" = its id or name from sessions(action:"list"), or a call id (call_xxxxxxxx). If it is working the message joins its current turn; if idle it is woken. Its reply comes back here as a new message, so do not poll. A message is not the user speaking.', {
        to: z.string().describe('Session id or name from sessions(action:"list"), or a call id.'),
        message: z.string().describe('Self-contained text.'),
      }, async (a) => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没有 id。', true);
        const text = String(a.message || '').trim();
        if (!text) return out('message 不能为空。', true);
        // gen：记下「这一轮主动给谁发过消息」，对方收尾时就不再补回执
        const r = await sendFor(ctx, { agent: 'agy', sid, cwd: cwdOf(gen, sid), gen }, { to: String(a.to || '').trim(), text });
        return out(resultText('send', r, 'agy'), !r.ok);
      }),
      tool('list_sessions', 'List the sessions related to this conversation — ones it started, its siblings, ones it has exchanged messages with (agent, id, name, title, working or idle, start of the latest reply) — and the projects for the project of sessions(action:"start").', {}, async () => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没有 id。');
        const f = await infoFor(ctx, { agent: 'agy', sid, cwd: cwdOf(gen, sid) }, { reports: true });
        const rows = [...(f.parent ? [f.parent] : []), ...f.children, ...f.siblings, ...(Array.isArray(f.linked) ? f.linked : [])];
        const who = (s) => (s.agent && s.agent !== 'claude' ? ` · ${labelOf(s.agent)}` : '');
        const line = (s) => `- [${s.relation}${who(s)}] ${s.title || '（无标题）'} — id: ${s.id}${s.name ? `，name: ${s.name}` : ''}${s.callId ? `，调用: ${s.callId}` : ''}，${STATE_TXT[s.state] || s.state}${s.each ? '，分开汇报' : ''}${s.report ? `\n  最新回复开头：${s.report.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`;
        const head = f.parent || (Array.isArray(f.linked) && f.linked.length) ? '相关会话：\n' : '你开的会话：\n';
        // 派出去、会话 id 还没定的（别家会话挂载慢）：用调用号指代，开起来后出现在上面
        let pend = [];
        try { pend = callsOf(ctx, { sid }).filter((c) => c.kind === 'spawn' && c.from.sid === sid && !c.to.sid && c.state === 'starting'); } catch { pend = []; }
        const ptxt = pend.length ? `\n还在开的（会话 id 还在分配，开起来后会出现在上面）：\n${pend.slice(0, 10).map((c) => `- ${labelOf(c.to.agent)}「${c.to.title || c.brief?.title || ''}」— 调用: ${c.id}`).join('\n')}` : '';
        const projs = projectChoices(ctx);
        let ptail = projs.length ? `\n用户的 Claude 项目（sessions(action:"start") 的 project 填名字或 id）：\n${projs.map((p) => `- ${p.name} — id: ${p.id}，${p.path}${p.def ? '（默认工作空间）' : ''}`).join('\n')}` : '';
        if (targets.includes('agy')) {
          const ap = listProjects(ctx.agyProjects).slice(0, 20);
          if (ap.length) ptail += `\nAntigravity 的项目（开 agent:"agy" 的会话时 project 填名字、id 或路径）：\n${ap.map((p) => `- ${p.name || p.path} — id: ${p.id}，${p.path}`).join('\n')}`;
        }
        return out((rows.length ? head + rows.map(line).join('\n') : '这个会话还没开过子会话。') + ptxt + ptail);
      }),
      tool('read_session', 'Read the latest reply (up to ~6000 characters) of a session you started (or one you have exchanged messages with) — to check a result before telling the user it is done.', {
        to: z.string().describe('Session id or name from sessions(action:"list"), or a call id.'),
      }, async (a) => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没有 id。', true);
        const to = String(a.to || '').trim();
        const caller = { agent: 'agy', sid, cwd: cwdOf(gen, sid) };
        const target = resolveTarget(ctx, sid, to, caller);
        if (!target) {
          let c = null;
          try { c = CALL_RE.test(to) ? callById(ctx, to) : null; } catch { c = null; }
          if (c && c.from.sid === sid && !c.to.sid && c.state === 'starting') return out(`调用 ${to} 开的${labelOf(c.to.agent)}会话还在开（会话 id 还没定），开起来后会出现在 sessions(action:"list") 里，到时再读。`);
          return out(`找不到你开的会话「${a.to}」，用 sessions(action:"list") 看 id 和 name。`, true);
        }
        const info = await infoFor(ctx, caller, { ids: [to], reports: true, max: 6000 });
        const text = String(info?.[to]?.report || '');
        return out(text ? `会话 ${target} 最新一条回复：\n\n${text}` : '这个会话还没有回复（可能刚开跑）。');
      }),
      tool('configure_session', CONFIGURE_DESC, {
        to: z.string().describe('Session id or name from sessions(action:"list") — one you started.'),
        model: z.string().optional().describe(`New model in the target agent's own terms (see collab.agents), or "auto:top" / "auto:hard" / "auto:normal" / "auto:light" (bridge resolves it per that agent's dispatch ladder). "default" = back to the default model. Omit to keep it.`),
        effort: z.string().optional().describe(`New reasoning effort in the target agent's own terms (for Antigravity its thought level). "default" = back to the default. Omit to keep it.`),
      }, async (a) => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没有 id。', true);
        const r = await configureFor(ctx, { agent: 'agy', sid, cwd: cwdOf(gen, sid), gen }, {
          to: String(a.to || '').trim(), model: cfgArg(a.model, 120), effort: cfgArg(a.effort, 40),
        });
        if (!r.ok) return out('没有改：' + r.reason, true);
        return out(configureText(r));
      }),
      tool('stop_session', STOP_DESC, {
        to: z.string().describe('Session id or name from sessions(action:"list") — one you started.'),
      }, async (a) => {
        const gen = getGen && getGen();
        const sid = gen && gen.sessionId;
        if (!sid) return out('当前会话还没有 id。', true);
        const r = await stopFor(ctx, { agent: 'agy', sid, cwd: cwdOf(gen, sid), gen }, { to: String(a.to || '').trim() });
        if (!r.ok) return out('没停下：' + r.reason, true);
        return out(stopText(r));
      }),
      tool('dismiss_task', 'Withdraw a session card by its task_id. Antigravity shows no cards (sessions(action:"start") starts or refuses at once), so normally there is nothing to withdraw.', {
        task_id: z.string().describe('task_xxxxxxxx'),
      }, async (a) => {
        const sid = sidOf();
        const id = String(a.task_id || '').trim();
        const p = sid && TASK_ID_RE.test(id) ? getProposal(ctx, id) : null;
        if (!p || p.parent !== sid) return out(`这个会话里没有 task_id 为 ${id || '(空)'} 的待开始任务：Antigravity 这边不出卡片，没有要撤回的。`);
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
  setting: 'sessions',
  bare: true,
  owns: (name) => SESSION_TOOLS.has(name),
  available: (ctx) => pluginOn('session-tools') && ctx?.kind === 'admin',
  // agent 参数的枚举随「能派给哪几家」变：进工具指纹（agy 只在常驻进程启动时取一次清单，变了要换一次进程才看得到）
  sig: (ctx) => targetIds(ctx).join(','),
  build: ({ ctx, getGen }) => makeAgySessionsMcp({ ctx, getGen }),
});
