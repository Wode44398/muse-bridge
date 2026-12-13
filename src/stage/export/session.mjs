// 一个会话的主链记录 → 剧本里的一个会话（轮、块），外加素材文件与时长清单。
//
// 怎么对应：
//   · 真·用户消息开一轮；CLI 自己因后台任务完成通知续起的轮并进上一轮（演员在同一轮里等工作流跑完）。
//   · 思考 → think（CLI 落盘时正文已清空，只留时长）；正文 → text（同一次回复里相邻的合成一块）。
//   · 工具调用 + 它的 tool_result → tool；Workflow → workflow（逐 agent 进度读会话目录里的 workflows/<runId>.json）；
//     Agent / Task → agent；AskUserQuestion → ask。
//   · 审批读 tool_result 记录上的 permissionDecision：用户批准 → approve: click（录制时光标去点），用户拒绝 → deny；
//     被钩子 / 规则拦下的不是审批卡，照原样落成出错的工具结果。
//   · 时间：轮的 at 用真实时刻（相对开演）；块与块之间的间隔、工具耗时按真实值但设上限（真实值都列进时长清单，改写时参考）。

import fs from 'node:fs';
import path from 'node:path';

const GAP_MAX = 3000, TOOL_MAX = 10_000, WF_MAX = 30_000, AGENT_MAX = 15_000, THINK_MAX = 6000;
const ASSET_CHARS = 2000;

const ms = (v) => `${Math.max(0, Math.round(v / 100) * 100)}ms`;
const tsOf = (r) => (r && r.timestamp ? Date.parse(r.timestamp) || 0 : 0);
const textOf = (c) => {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.map((b) => (b && b.type === 'text' ? b.text : b && b.type === 'image' ? '[图片]' : '')).join('');
};
// 用户消息里 bridge / CLI 拼进去的东西（提醒、命令包裹、附件说明）不算用户说的话
const userText = (r) => {
  const c = r.message && r.message.content;
  const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
  return blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string' && !/^\s*</.test(b.text)).map((b) => b.text).join('\n').trim();
};

// 宿主替别的会话开的轮：会话间消息、子会话停下后的汇报。导出成 send: auto（演员只认队首，不看正文）
const ENVELOPE = /^\s*<(session-message|side-sessions-event)\b/;

/**
 * links：{ spawnOf(toolUseId) → 子会话剧本 id | null, sessionOf(to) → 目标会话剧本 id | null }，
 * 两头都在这次导出里时，开子会话 / 发消息才导成 spawn / message 块，否则照普通工具导。
 */
export function exportSession({ records, sid, id, sessionDir, at0, assets, links = {} }) {
  const turns = [];
  const timing = [];
  const pending = new Map();   // tool_use id -> { block, ts }
  let turn = null;
  let lastEnd = 0;
  let title = '';
  let lastTextMsg = '';

  const push = (block, ts) => {
    if (!turn) return null;   // 第一条真·用户消息之前的东西（预热、命令）不导
    const gap = lastEnd ? ts - lastEnd : 0;
    if (turn.blocks.length && gap > 0) block.gap = ms(Math.min(gap, GAP_MAX));
    if (gap > GAP_MAX) timing.push({ where: `${turn.id} 第 ${turn.blocks.length + 1} 块前`, real: gap, used: GAP_MAX });
    turn.blocks.push(block);
    lastEnd = ts;
    return block;
  };
  const bigText = (text, name) => {
    if (typeof text !== 'string' || text.length <= ASSET_CHARS) return text;
    const rel = `assets/${name}.txt`;
    assets.set(rel, text);
    return { file: rel };
  };

  for (const r of records) {
    const ts = tsOf(r);
    if (r.type === 'ai-title' && r.aiTitle) { title = title || r.aiTitle; continue; }
    if (r.type === 'custom-title' && r.customTitle) { title = r.customTitle; continue; }
    if (r.type === 'queue-operation' && typeof r.content === 'string' && r.content.includes('<task-notification>')) { noteNotification(r.content, ts); continue; }
    if (r.type === 'system' && r.subtype === 'compact_boundary') { push({ compact: { trigger: (r.compactMetadata && r.compactMetadata.trigger) || 'auto' } }, ts); continue; }
    if (r.type !== 'user' && r.type !== 'assistant') continue;
    const content = r.message && Array.isArray(r.message.content) ? r.message.content : [];

    if (r.type === 'user') {
      for (const b of content) if (b && b.type === 'tool_result') finishTool(b, r, ts);
      if (r.isMeta) continue;
      const raw = typeof (r.message && r.message.content) === 'string' ? r.message.content : textOf(content);
      if (raw.includes('<task-notification>')) { noteNotification(raw, ts); continue; }
      if (ENVELOPE.test(raw)) {
        turn = { id: `${id}.l${turns.length + 1}`, at: ts, user: raw.trim(), send: 'auto', blocks: [] };
        turns.push(turn);
        lastEnd = ts;
        continue;
      }
      const text = userText(r);
      if (!text || content.some((b) => b && b.type === 'tool_result')) continue;
      turn = { id: `${id}.l${turns.length + 1}`, at: ts, user: text, send: 'type', blocks: [] };
      turns.push(turn);
      lastEnd = ts;
      continue;
    }

    for (const b of content) {
      if (!b) continue;
      if (b.type === 'thinking') {
        const real = Number(r.thinkingDurationMs) || 1500;
        push({ think: '', dur: ms(Math.min(real, THINK_MAX)) }, ts);
        if (real > THINK_MAX) timing.push({ where: `${turn ? turn.id : id} 思考`, real, used: THINK_MAX });
      } else if (b.type === 'text' && b.text) {
        const prev = turn && turn.blocks[turn.blocks.length - 1];
        if (prev && prev.text != null && lastTextMsg === r.message.id) { prev.text += b.text; lastEnd = ts; }
        else push({ text: b.text }, ts);
        lastTextMsg = r.message.id;
        continue;
      } else if (b.type === 'tool_use') {
        const block = toolBlock(b);
        if (push(block, ts)) pending.set(b.id, { block, ts, name: b.name });
      }
      lastTextMsg = '';
    }
  }

  function toolBlock(b) {
    const input = b.input && typeof b.input === 'object' ? b.input : {};
    if (b.name === 'Workflow') return { workflow: { name: String(input.name || 'workflow'), agents: [] }, _input: input };
    if (b.name === 'Agent' || b.name === 'Task') {
      return { agent: { type: String(input.subagent_type || 'general-purpose'), description: String(input.description || ''), prompt: String(input.prompt || ''), ...(input.model ? { model: String(input.model) } : {}) } };
    }
    if (b.name === 'AskUserQuestion') return { ask: Array.isArray(input.questions) ? input.questions : [] };
    if (b.name === 'mcp__sessions__start_session') {
      const child = links.spawnOf && links.spawnOf(b.id);
      if (child) return { spawn: { session: child, ...(input.title ? { title: String(input.title) } : {}), ...(input.model ? { model: String(input.model) } : {}), ...(input.prompt ? { prompt: String(input.prompt) } : {}), ...(input.background ? { background: String(input.background) } : {}) } };
    }
    if (b.name === 'mcp__sessions__send_message') {
      const to = links.sessionOf && links.sessionOf(String(input.to || ''), sid);
      if (to) return { message: { to, text: String(input.message || '') } };
    }
    return { tool: b.name, input };
  }

  function finishTool(b, r, ts) {
    const p = pending.get(b.tool_use_id);
    if (!p) return;
    pending.delete(b.tool_use_id);
    const blk = p.block;
    const pd = r.permissionDecision;
    const real = ts - p.ts;
    const tur = r.toolUseResult && typeof r.toolUseResult === 'object' ? r.toolUseResult : null;
    if (pd && /^user/.test(pd.source || '')) blk.approve = pd.decision === 'reject' ? 'deny' : 'click';
    if (blk.workflow) return fillWorkflow(blk, tur, p.ts);
    if (blk.agent) {
      blk.agent.result = bigText(textOf(b.content).replace(/\n*agentId:[\s\S]*$/, ''), `${p.block.agent.description || 'agent'}-${b.tool_use_id.slice(-6)}`);
      if (tur && tur.totalTokens) blk.agent.tokens = tur.totalTokens;
      const d = (tur && tur.totalDurationMs) || real;
      blk.dur = ms(Math.min(d, AGENT_MAX));
      if (d > AGENT_MAX) timing.push({ where: `子 agent「${blk.agent.description}」`, real: d, used: AGENT_MAX });
      return;
    }
    if (blk.spawn || blk.message) { blk.dur = ms(Math.min(Math.max(real, 200), 2000)); return; }
    if (blk.ask) {
      const ans = tur && tur.answers && typeof tur.answers === 'object' ? Object.values(tur.answers) : [];
      if (ans.length) blk.answer = { pick: String(ans[0]) };
      return;
    }
    blk.result = bigText(textOf(b.content), `${blk.tool}-${b.tool_use_id.slice(-6)}`);
    if (b.is_error) blk.error = true;
    // 有审批的：真实耗时里含着等人点卡片的时间，不可信，用固定值
    const d = blk.approve ? 1200 : real;
    blk.dur = ms(Math.min(Math.max(d, 200), TOOL_MAX));
    if (!blk.approve && real > TOOL_MAX) timing.push({ where: `工具 ${blk.tool}（${(blk.input && blk.input.description) || ''}）`, real, used: TOOL_MAX });
  }

  // 工作流：逐 agent 的起止、模型、token 读会话目录里的 workflows/<runId>.json（CLI 自己的运行记录，保留期比 .output 长）
  function fillWorkflow(blk, tur, ts) {
    const runId = tur && tur.runId;
    let wf = null;
    if (runId && sessionDir) { try { wf = JSON.parse(fs.readFileSync(path.join(sessionDir, 'workflows', runId + '.json'), 'utf8')); } catch { /* 没有记录 */ } }
    const w = blk.workflow;
    w.name = String((tur && tur.workflowName) || (wf && wf.workflowName) || w.name);
    w.description = String((wf && wf.summary) || (tur && tur.summary) || '');
    w.phases = (wf && Array.isArray(wf.phases) ? wf.phases : []).map((ph) => ({ title: String(ph.title), ...(ph.detail ? { detail: String(ph.detail) } : {}) }));
    const start0 = (wf && wf.startTime) || ts;
    const agents = (wf && Array.isArray(wf.workflowProgress) ? wf.workflowProgress : []).filter((x) => x && x.type === 'workflow_agent');
    w.agents = agents.map((a, i) => ({
      id: `a${i + 1}`,
      label: String(a.label || `agent-${i + 1}`),
      ...(a.phaseTitle ? { phase: String(a.phaseTitle) } : {}),
      ...(a.model ? { model: String(a.model) } : {}),
      start: ms(Math.max(0, (a.startedAt || start0) - start0)),
      dur: ms(a.durationMs || 1000),
      tokens: Number(a.tokens) || 0,
      toolCalls: Number(a.toolCalls) || 0,
      ...(a.resultPreview ? { result: String(a.resultPreview).slice(0, 400) } : {}),
    }));
    if (!w.agents.length) w.agents = [{ id: 'a1', label: 'agent', start: '0ms', dur: '5000ms' }];
    if (wf && wf.result != null) w.result = bigText(typeof wf.result === 'string' ? wf.result : JSON.stringify(wf.result, null, 2), `workflow-${w.name}`);
    const real = (wf && wf.durationMs) || 0;
    blk.dur = ms(Math.min(real || WF_MAX, WF_MAX));
    if (real > WF_MAX) timing.push({ where: `工作流「${w.name}」`, real, used: WF_MAX });
    delete blk._input;
  }

  function noteNotification() { /* 完成通知的状态已经在 workflows/<runId>.json 里；续起的那一轮并进上一轮 */ }

  for (const t of turns) for (const b of t.blocks) delete b._input;
  return {
    session: { id, ...(title ? { title } : {}), live: turns.map(({ at, ...t }) => t) },
    timing,
    firstAt: turns.length ? turns[0].at : at0,
  };
}
