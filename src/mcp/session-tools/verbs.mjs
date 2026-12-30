// 会话工具里四家共用的那几件：send_message / list_sessions / read_session / configure_session / stop_session / manage_session。
// Claude（mcp/session-tools.mjs）、Codex（工具中枢 bridge_sessions.*）、Antigravity（合并工具 sessions(action:…)）都从这里拿；
// dimensio 的 harness 工具转给 bridge 的 /agent/family/manage，结果文案同样出自内核的渲染（runtime/session-family/manage.mjs）。
// 开会话两份：Claude 带卡片的那份在 session-tools.mjs，Codex / Antigravity 不出卡片的在 ./start-direct.mjs。
//
// host = {
//   agent: 'claude' | 'codex' | 'agy'                 发起方是哪家
//   refs:  { start, send, list, read, configure, stop, manage }   这一家看到的工具名（说明与结果里引用；见 collab/instructions.mjs TOOLS）
//   caller(gen) → { agent, sid, cwd, gen }
//   confirm?(gen, extra, question, detail, toolName, args) → Promise<bool>   放宽权限、不可撤回的操作前问用户（Claude 弹问答卡；
//                                                             Codex / Antigravity 的卡在工具中枢的审批层按参数弹过，这里只认「这次调用确实问过」）
//   askFirstSend?(gen, extra, to, text) → Promise<string | null>   协作空间「先问我」：发消息前问，回拒绝文案或 null（只有 Claude 在工具里问）
//   rowExtra?(s) → string                                  list_sessions 每行补的一段（Claude：子会话的模型 · 档位、在等用户、项目讨论串的 PR）
//   listTail?(sid) → Promise<string> | string               list_sessions 末尾补的一段（Claude：还挂着的提议卡）
//   ownProjects?() → [{ id, name, path }]                   这一家自己的项目（开它自己的会话时 project 填的；Claude 的项目另列）
//   noun?: string                                          「子会话」的叫法（项目对话叫「讨论串」）
//   stopDesc?: string                                      stop_session 的说明换一版（项目协调者）
// }
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  sendFor, linkedSessions, projectChoices, reportOf, defuseEnvelopes, FAMILY_MAX_MSG,
  targetOf, driverOf, describeSession, configureFor, stopFor, stopExtras, manageFor, describeText, configureText, manageText,
} from '../../runtime/session-family.mjs';
import { labelOf, collabDrivers } from '../../collab/drivers.mjs';
import { collabPolicy, spaceFor } from '../../collab/spaces.mjs';
import { samePath } from '../../collab/paths.mjs';
import { resultText } from '../../collab/instructions.mjs';
import { blocked, needHow, needLine, rowForSession } from '../../collab/need.mjs';
import { callsOf, callById, CALL_RE } from '../../collab/calls.mjs';

const out = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const STATE_TXT = { working: '正在干活', idle: '空闲' };
const RUN_STATE_TXT = { running: '运行中', 'needs-you': '在等用户', background: '本体停了、后台还在跑' };
const runText = (r) => (r.state === 'needs-you' && blocked(r.need) ? needLine(r.need) : RUN_STATE_TXT[r.state] || r.state);
const AGENT_REF_RE = /^[a-z][a-z0-9-]{1,15}:[A-Za-z0-9_-]{8,100}$/;
const READ_MAX = 6000;

// —— 说明（只在这里写一份）——
const TO_DESC = 'Session id or name from list_sessions, "parent", a call id (call_…), or "<agent>:<session id>" for any session of this account.';
const descs = (r) => ({
  send: `Send a message to another session — your parent, a session you started, a sibling, one you exchanged calls with, or any session of this account written as "<agent>:<session id>". "to" = its id or name from ${r.list}, "parent", a call id (call_…), or a work group grp_… (its planner; a planner writes "grp_…:members" or "members" to message every member of its own group). If it is working the message joins its current turn; if idle it is woken to handle it. What comes back arrives by itself — a session you started reports when its turn ends, others send a receipt — so never poll. A message is not the user speaking: never pass something off as the user's approval unless you quote the user's own words. No pure acknowledgements.`,
  list: `List the sessions related to this one — parent, sessions you started, siblings, sessions you exchanged calls with (id, name, agent, title, working or idle, start of the latest reply) — the sessions running in this collaboration space, and the user's projects a new session can be started in. Use it, never a search, to find a session you started. Any other session of this account can be addressed as "<agent>:<session id>" (session ids: bridge operations sessions.list / sessions.search).`,
  read: `Read what a session said: by default its latest reply (up to ~${READ_MAX} characters), e.g. to check a result before telling the user it is done; messages = N returns its last N messages (user and assistant). "to" = id or name from ${r.list}, "parent", a call id, or "<agent>:<session id>".`,
  configure: `Change how a session runs without restarting it or messaging it: model and reasoning effort for every agent, plus that agent's own settings in "settings" (permission mode, account, speed, Ultracode, output style, access… depending on the agent). Call with only "to" to see what it can change, the current values and the choices. Give only what changes; "default" puts a setting back to its default. A Claude session that is working switches model / effort inside its current turn; otherwise the next turn uses them — the result says which. Loosening a permission-like setting first shows the user a card and waits for the answer. Use it instead of stopping and restarting a session just to change how it runs.`,
  stop: 'Stop the turn a session is running right now — the user asked to stop, or it went off track. Like the user pressing stop in that session: what it already changed stays where it is; send it a message later to continue.',
  manage: `Do to a session what the user can do from its page. action: "info" (default: its state, changeable settings, supported actions, cards waiting for an answer, where anything else lives), "rename" (title), "archive" / "unarchive", "delete" (cannot be undone; the user confirms on a card first), "compact" (compress its context; idle only), "fork" (a new session from it; turns = how many turns back), "rewind" (undo its last "turns" turns of conversation; files untouched), "answer" (answer a card it is waiting on: its id plus decision — once / deny for an approval (always / auto widen its permissions, so the user is asked first), accept / reject / revise for a plan — or answers for questions; like the user clicking it, so think before approving a real operation). Supported actions differ per agent: info lists them. Settings (model, permissions…) go through ${r.configure}; stopping a turn through ${r.stop}.`,
});

/**
 * 四家共用的会话工具（SDK tool 对象数组）。ctx = 发起方会话主人的身份；getGen() = 这一轮的 gen（拿会话 id 与工作目录）。
 */
export function sessionVerbTools({ ctx, getGen, host }) {
  const refs = { start: 'start_session', send: 'send_message', list: 'list_sessions', read: 'read_session', configure: 'configure_session', stop: 'stop_session', manage: 'manage_session', ...(host.refs || {}) };
  const D = descs(refs);
  const noun = host.noun || '子会话';
  const genNow = () => (getGen ? getGen() : null);
  const callerOf = (gen) => host.caller(gen);
  const confirmFor = (gen, extra, toolName, args) => (q, detail) => (typeof host.confirm === 'function' ? host.confirm(gen, extra, q, detail, toolName, args) : Promise.resolve(false));
  // 「Codex 子会话「x」」这类叫法：别家的名字前后留空格，好嵌进「已停下…」「已把…改成」；放在句首时 trimStart
  // 只有 Claude 看 Claude 会话时省掉家名，别的组合都写出是哪家的
  const who = (r) => `${r.agent && (r.agent !== 'claude' || host.agent !== 'claude') ? ` ${labelOf(r.agent)} ` : ''}${r.relation === 'child' ? noun : '会话'}「${r.title || ''}」`;
  const noSid = () => out('当前会话还没有 id。', true);
  const whoName = labelOf(host.agent);

  // 一个会话此刻在做什么：正在用的工具与用了多久、挂着的后台任务。读会话时带上，免得为了看这些去翻转录文件
  async function nowLine(t) {
    try {
      const d = driverOf(ctx, t.agent);
      const { collectRuns } = await import('../../collab/presence.mjs');
      const r = rowForSession(collectRuns(ctx, collabDrivers(ctx)).find((x) => x.agent === t.agent && x.sessionId === t.id));
      if (!r) return d?.netWaiting?.(ctx, t.id) ? '（它因网络中断停着，恢复后会自动继续）\n' : '（它现在空闲）\n';
      const step = defuseEnvelopes((r.step && r.step.text) || '').slice(0, 160);
      const mins = r.step && r.step.at ? Math.floor((Date.now() - r.step.at) / 60_000) : 0;
      const bg = (d?.backgroundTasks?.(ctx, t.id) || []).map(defuseEnvelopes);
      return `（它现在${runText(r)}${step ? `：${step}` : ''}${mins ? `，这一步 ${mins} 分钟` : ''}${bg.length ? `；挂着的后台任务 ${bg.length} 项：${bg.slice(0, 5).join('、')}` : ''}）\n`;
    } catch { return ''; }
  }

  // 协作空间里这个工作空间在跑的会话（写成 agent:id 就能点名）；标题与「在做什么」可能转述了外部内容，先过信封改写
  async function runningHere(caller) {
    let pol = null;
    try { pol = collabPolicy(ctx, caller.cwd || '', host.agent); } catch { pol = null; }
    if (!pol || !pol.on) return '';
    try {
      const { collectRuns } = await import('../../collab/presence.mjs');
      const space = pol.space;
      const rows = collectRuns(ctx, collabDrivers(ctx)).filter((r) => r.sessionId
        && !(r.agent === host.agent && r.sessionId === caller.sid)
        && (!Array.isArray(space.agents) || space.agents.includes(r.agent))
        && r.cwd && samePath(spaceFor(ctx, r.cwd)?.path, space.path)).slice(0, 15).map(rowForSession);
      if (!rows.length) return '';
      const doing = (r) => defuseEnvelopes((r.step && r.step.text) || r.userText || '');
      return `\n这个工作空间里在跑的（to 写成 agent:id）：\n${rows.map((r) => `- ${labelOf(r.agent)}「${defuseEnvelopes(r.title) || '（无标题）'}」— ${r.ref}，${runText(r)}${doing(r) ? `，在做：${doing(r).slice(0, 120)}` : ''}`).join('\n')}`;
    } catch (e) { console.warn('[session-tools] 列在跑的会话出错：', (e && e.message) || e); return ''; }
  }

  // 派出去、会话 id 还没定的（别家会话挂载慢）：用调用号指代，开起来后会出现在列表里
  const pendingOpens = (sid) => {
    try { return callsOf(ctx, { sid }).filter((c) => c.kind === 'spawn' && c.from.sid === sid && !c.to.sid && c.state === 'starting'); } catch { return []; }
  };

  return [
    tool('send_message', D.send, {
      to: z.string().describe(TO_DESC + ' Or a work group grp_….'),
      message: z.string().describe('What to say. Self-contained: the other session may not know what you are looking at.'),
    }, async (a, extra) => {
      const gen = genNow();
      if (!gen?.sessionId) return noSid();
      const text = String(a.message || '').trim();
      if (!text) return out('message 不能为空。', true);
      const to = String(a.to || '').trim();
      const caller = callerOf(gen);
      if (typeof host.askFirstSend === 'function') {
        const no = await host.askFirstSend(gen, extra, to, text);
        if (no) return out(no, true);
      }
      let r = await sendFor(ctx, caller, { to, text });
      // 账号下任意会话：会话树与协作空间里认不出的 <agent>:<id> 按点名发（那一家确认有这个会话才发，带回执）
      if (!r.ok && !r.callId && !r.multicast && AGENT_REF_RE.test(to)) r = await sendFor(ctx, caller, { to, text, direct: true, receipt: true });
      const maxMsg = Number(FAMILY_MAX_MSG) > 0 ? Number(FAMILY_MAX_MSG) : 20_000;
      const cut = r.ok && text.length > maxMsg ? `（消息超过 ${maxMsg} 字，后面的没有送过去。）` : '';
      return out(resultText('send', r, host.agent) + cut, !r.ok);
    }),
    tool('list_sessions', D.list, {}, async () => {
      const gen = genNow();
      const sid = gen && gen.sessionId;
      if (!sid) return out('当前会话还没有 id。');
      const caller = callerOf(gen);
      const f = await linkedSessions(ctx, sid, { reports: true });
      const stateText = (s) => (s.need
        ? `${needLine(s.need)}（处理之前它不会继续，也不会汇报；${needHow(s.need, refs.manage)}）`
        : STATE_TXT[s.state] || s.state);
      const line = (s) => `- [${s.relation}${s.agent && s.agent !== 'claude' ? '，' + labelOf(s.agent) : ''}] ${defuseEnvelopes(s.title) || '（无标题）'} — id: ${s.id}${s.name ? `，name: ${s.name}` : ''}${s.callId ? `，调用: ${s.callId}` : ''}，${stateText(s)}${host.rowExtra ? host.rowExtra(s) || '' : ''}${s.each ? '，分开汇报' : ''}${s.report ? `\n  最新回复开头：${defuseEnvelopes(s.report).replace(/\s+/g, ' ').slice(0, 300)}` : ''}`;
      const rows = [...(f.parent ? [f.parent] : []), ...f.children, ...f.siblings];
      const head = f.self ? `你是${noun}（name: ${f.self.name}）。` : '';
      const linked = Array.isArray(f.linked) && f.linked.length ? `\n有过往来的会话（to 填 id、name 或调用号）：\n${f.linked.map(line).join('\n')}` : '';
      const pend = pendingOpens(sid);
      const ptxt = pend.length ? `\n还在开的（会话 id 还在分配，开起来后会出现在上面）：\n${pend.slice(0, 10).map((c) => `- ${labelOf(c.to.agent)}「${c.to.title || c.brief?.title || ''}」— 调用: ${c.id}`).join('\n')}` : '';
      const projs = projectChoices(ctx);
      let ptail = projs.length > (host.agent === 'claude' ? 1 : 0) ? `\n用户的 Claude 项目（${refs.start} 的 project 填名字或 id）：\n${projs.map((p) => `- ${p.name} — id: ${p.id}，${p.path}${p.def ? '（默认工作空间）' : ''}`).join('\n')}` : '';
      let own = [];
      try { own = typeof host.ownProjects === 'function' ? (host.ownProjects() || []).slice(0, 20) : []; } catch { own = []; }
      if (own.length) ptail += `\n${whoName} 的项目（开 agent:"${host.agent}" 的会话时 project 填名字、id 或路径）：\n${own.map((p) => `- ${p.name || p.path} — id: ${p.id}，${p.path}`).join('\n')}`;
      const tail = host.listTail ? String((await host.listTail(sid)) || '') : '';
      const body = rows.length ? head + '相关会话：\n' + rows.map(line).join('\n') : head + '没有相关会话（这个会话没有父会话，也还没开过子会话）。';
      return out(body + linked + ptxt + (await runningHere(caller)) + tail + ptail);
    }),
    tool('read_session', D.read, {
      to: z.string().describe(TO_DESC),
      messages: z.number().int().min(1).max(200).optional().describe('Return its last N messages (user and assistant) instead of only the latest reply.'),
    }, async (a) => {
      const gen = genNow();
      if (!gen?.sessionId) return noSid();
      const t = await targetOf(ctx, callerOf(gen), a.to);
      if (t.err) {
        const to = String(a.to || '').trim();
        let c = null;
        try { c = CALL_RE.test(to) ? callById(ctx, to) : null; } catch { c = null; }
        if (c && c.from.sid === gen.sessionId && !c.to.sid && c.state === 'starting') return out(`调用 ${to} 开的 ${labelOf(c.to.agent)} 会话还在开（会话 id 还没定），开起来后会出现在 ${refs.list} 里，到时再读。`);
        return out(t.err, true);
      }
      const n = Math.floor(Number(a.messages) || 0);
      if (n > 0) {
        const d = driverOf(ctx, t.agent);
        if (!d || typeof d.read !== 'function') return out(`${labelOf(t.agent)} 会话读不了多条消息，只能读最新回复（不带 messages 再调一次）。`, true);
        let r = null;
        try { r = await d.read(ctx, t.id, { limit: n }); } catch (e) { return out('没读到：' + ((e && e.message) || e), true); }
        const msgs = (r && Array.isArray(r.messages) ? r.messages : []).slice(-n);
        if (!msgs.length) return out(`${who(t).trimStart()}还没有消息。`);
        const body = msgs.map((m) => `[${m.role === 'user' ? '用户方' : '它'}] ${defuseEnvelopes(String(m.text || '')).slice(0, 4000)}`).join('\n\n');
        return out(`${await nowLine(t)}${who(t).trimStart()}最近 ${msgs.length} 条消息${r && r.running ? '（它正在跑，最新一轮还没写进来）' : ''}：\n\n${body}`);
      }
      const text = await reportOf(ctx, t.id, READ_MAX, t.agent);
      return out(text ? `${await nowLine(t)}会话 ${t.id} 最新一条回复：\n\n${text}` : '这个会话还没有回复（可能刚开跑）。');
    }),
    tool('configure_session', D.configure, {
      to: z.string().describe(TO_DESC),
      model: z.string().optional().describe('New model, the way that agent names it: Claude takes a full claude-… id (or custom:<service>:<model>); other agents take their own model ids. Or "auto:top" / "auto:hard" / "auto:normal" / "auto:light" (hardest / hard / routine / mechanical) to let bridge pick per that agent\'s dispatch ladder. "default" = its default model.'),
      effort: z.string().optional().describe('New reasoning effort in that agent\'s own levels (Claude: low / medium / high / xhigh / max). "default" = the model\'s default. When only the model changes, an effort the new model does not take falls back to its default.'),
      settings: z.record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.null()])).optional().describe('Other settings by key, e.g. {"permission_mode": "plan"}, {"account": "hub"}, {"speed": "fast"}, {"ultracode": true} — the keys and values listed when you call with only "to".'),
    }, async (a, extra) => {
      const gen = genNow();
      if (!gen?.sessionId) return noSid();
      const caller = callerOf(gen);
      const hasChange = a.model !== undefined || a.effort !== undefined || (a.settings && Object.keys(a.settings).length);
      if (!hasChange) {
        const t = await targetOf(ctx, caller, a.to);
        if (t.err) return out(t.err, true);
        return out(describeText(await describeSession(ctx, t.agent, t.id, { title: t.title, relation: t.relation }), refs));
      }
      const r = await configureFor(ctx, caller, { to: a.to, model: a.model, effort: a.effort, settings: a.settings }, { confirm: confirmFor(gen, extra, 'configure_session', a), who: whoName });
      return out(r.ok ? configureText(r, who(r), refs) : '没有改：' + r.reason, !r.ok);
    }),
    tool('stop_session', host.stopDesc || D.stop, {
      to: z.string().describe(TO_DESC),
    }, async (a) => {
      const gen = genNow();
      if (!gen?.sessionId) return noSid();
      const r = await stopFor(ctx, callerOf(gen), { to: a.to });
      if (!r.ok) return out(r.target ? '没停下：' + r.reason : r.reason, true);
      if (!r.wasRunning) return out(`${who(r).trimStart()}现在没在跑，不用停。${stopExtras(r)}`);
      return out(`已停下${who(r)}这一轮。它改到一半的东西留在原处；要它接着做，用 ${refs.send} 告诉它。${stopExtras(r)}`);
    }),
    tool('manage_session', D.manage, {
      to: z.string().describe(TO_DESC),
      action: z.string().optional().describe('info (default), rename, archive, unarchive, delete, compact, fork, rewind, answer, or an agent-specific action that info lists.'),
      title: z.string().optional().describe('rename: the new title ("" = back to the automatic title).'),
      turns: z.number().int().min(1).max(200).optional().describe('rewind: how many turns to undo; fork: how many turns back to fork from (omit = from the latest).'),
      id: z.string().optional().describe('answer: id of the waiting card (required; info lists them).'),
      decision: z.string().optional().describe('answer: once / always / deny for an approval (some agents also auto), accept / reject / revise for a plan.'),
      answers: z.array(z.union([z.string(), z.object({ selected: z.array(z.string()).optional(), custom: z.string().optional() })])).optional().describe('answer: one entry per question — an option label, or {selected:[…], custom:"…"}.'),
      feedback: z.string().optional().describe('answer: optional note (why it is denied, what to revise).'),
    }, async (a, extra) => {
      const gen = genNow();
      if (!gen?.sessionId) return noSid();
      const { to, action, ...args } = a;
      const name = String(action || 'info').trim() || 'info';
      const r = await manageFor(ctx, callerOf(gen), { to, action: name, ...args }, { confirm: confirmFor(gen, extra, 'manage_session', a), who: whoName });
      if (name === 'info') return out(describeText(r, refs), !r.ok);
      return out(manageText(r, who(r), refs), !r.ok);
    }),
  ];
}

/** 这几件的名字（宿主登记审批 / 免卡规则用）。 */
export const VERB_TOOL_NAMES = Object.freeze(['send_message', 'list_sessions', 'read_session', 'configure_session', 'stop_session', 'manage_session']);
