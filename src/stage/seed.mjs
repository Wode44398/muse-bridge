// 灌状态：剧本的「既往」部分在开演前写进演出实例——项目、既往会话（transcript）、标题、收藏、父子会话。
// 一律调 bridge 自己的模块函数或照 CLI 格式写 transcript，不手拼 bridge 的数据文件：格式变了，这里跟着那些函数变。

import fs from 'node:fs';
import path from 'node:path';
import { createProject } from '../claude-projects.mjs';
import { applyLibraryOp } from '../runtime/session-library.mjs';
import { addLink } from '../runtime/session-family/links.mjs';
import { createProvider, parseCustomModel } from '../runtime/claude-providers.mjs';
import { makeWriter } from './writer.mjs';
import { toolUseId, messageId, requestId, taskId as mkTaskId } from './ids.mjs';

const usage = (chars) => ({ input_tokens: 6, output_tokens: Math.max(1, Math.round(chars / 2)), cache_read_input_tokens: 31000, cache_creation_input_tokens: 400 });

export function seedScene(scene, { ctx, director }) {
  const vault = ctx.cwd;
  seedModels(scene.models || {});
  for (const p of scene.projects) {
    const dir = path.join(vault, p.dir);
    fs.mkdirSync(dir, { recursive: true });
    for (const [rel, src] of Object.entries(p.files || {})) {
      const to = path.join(dir, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.resolve(scene.baseDir, src), to);
    }
    const proj = createProject(ctx.claudeProjects, ctx, { name: p.name, path: dir });
    // 剧本项目 id → 宿主的项目 id（录制器 / 体检经 /api/chat 的 claudeProjectId 在这个项目里开新会话）
    if (proj && proj.id) director.mapId(p.id, proj.id);
  }

  for (const s of scene.sessions) {
    if (!s.past.length) continue;
    const w = makeWriter({ seed: scene.seed, key: ctx.key, sid: s.sid, cwd: director.cwdOf(s), touch: false });
    let ts = s.past[0].at ?? (s.updated ?? scene.at - 3_600_000) - 60_000 * s.past.length;
    for (const t of s.past) {
      if (t.at != null) ts = t.at;
      w.user(t.user, { ts });
      ts = writePastBlocks(w, scene, s, t, ts + 1500);
      ts += 30_000;
    }
    if (s.title) w.customTitle(s.title, ts);
    w.stamp(s.updated ?? ts);
  }

  for (const s of scene.sessions) {
    if (s.star) applyLibraryOp(ctx, { op: 'star', id: s.sid, on: true });
    // 现场里才开出来的子会话由宿主的 start_session 自己登记家族；这里只补「开演前就已经存在」的子会话
    if (s.parent && s.past.length) {
      const p = scene.sessions.find((x) => x.id === s.parent.session);
      addLink(ctx, s.sid, { parent: p.sid, parentTitle: p.title || '', title: s.title || '', name: s.parent.name || s.id, kind: s.parent.kind === 'fork' ? 'fork' : 'fresh' });
    }
  }
}

// 既往轮：不流式、不调钩子，直接按 CLI 的样子落成记录。时间按块往后排，回最后的时刻。
function writePastBlocks(w, scene, s, t, ts) {
  const seed = scene.seed;
  const key = (b) => s.sid + ':' + b.id;
  const model = t.model || s.model || scene.model;
  for (const b of t.blocks) {
    const msg = (blocks, stop, chars) => w.assistant(blocks, { msgId: messageId(seed, key(b)), reqId: requestId(seed, key(b)), model, usage: usage(chars), stopReason: stop, ts });
    if (b.kind === 'text') { msg([{ type: 'text', text: b.text }], 'end_turn', b.text.length); ts += Math.round(b.text.length / scene.pace.cps * 1000); }
    else if (b.kind === 'think') { msg([{ type: 'thinking', thinking: '', signature: 'stage' }], 'end_turn', b.text.length); ts += 2000; }
    else if (b.kind === 'tool') {
      const id = toolUseId(seed, key(b));
      const src = msg([{ type: 'tool_use', id, name: b.tool, input: b.input }], 'tool_use', 80);
      ts += b.dur ?? 1200;
      w.toolResult(id, b.result, { isError: b.isError, sourceUuid: src, ts, ...(b.approve ? { permissionDecision: b.approve === 'deny' ? 'deny' : 'allow' } : {}) });
    } else if (b.kind === 'workflow') {
      const wf = b.workflow;
      const id = toolUseId(seed, key(b));
      const tid = mkTaskId(seed, key(b));
      const src = msg([{ type: 'tool_use', id, name: 'Workflow', input: { script: `export const meta = { name: ${JSON.stringify(wf.name)}, description: ${JSON.stringify(wf.description)} }\n` } }], 'tool_use', 200);
      const outFile = w.taskOutputPath(tid);
      w.toolResult(id, `Workflow launched in background. Task ID: ${tid}\nSummary: ${wf.description}`, { sourceUuid: src, ts, toolUseResult: { status: 'async_launched', taskId: tid, taskType: 'local_workflow', workflowName: wf.name, summary: wf.description, outputFile: outFile } });
      const end = Math.max(...wf.agents.map((a) => a.start + a.dur));
      const prog = [...wf.phases.map((ph, i) => ({ type: 'workflow_phase', index: i + 1, title: ph.title })),
        ...wf.agents.map((a, i) => ({ type: 'workflow_agent', index: i + 1, label: a.label, state: 'done', tokens: a.tokens, toolCalls: a.toolCalls, durationMs: a.dur, startedAt: ts + a.start, ...(a.phase ? { phaseTitle: a.phase, phaseIndex: Math.max(0, wf.phases.findIndex((ph) => ph.title === a.phase)) + 1 } : {}), ...(a.model ? { model: a.model } : {}) }))];
      w.writeTaskOutput(tid, { taskId: tid, workflowName: wf.name, summary: wf.description, status: 'completed', agentCount: wf.agents.length, logs: [], result: wf.result || null, workflowProgress: prog, totalTokens: wf.agents.reduce((n, a) => n + a.tokens, 0), totalToolCalls: wf.agents.reduce((n, a) => n + a.toolCalls, 0) });
      ts += b.dur ?? end;
      w.notification(`<task-notification>\n<task-id>${tid}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>${outFile}</output-file>\n<status>completed</status>\n<summary>Dynamic workflow "${wf.description}" completed</summary>\n</task-notification>`, ts);
    } else if (b.kind === 'agent') {
      const a = b.agent;
      const id = toolUseId(seed, key(b));
      const src = msg([{ type: 'tool_use', id, name: 'Agent', input: { description: a.description, prompt: a.prompt, subagent_type: a.type } }], 'tool_use', 120);
      ts += b.dur ?? 8000;
      w.toolResult(id, [{ type: 'text', text: a.result }], { sourceUuid: src, ts, toolUseResult: { status: 'completed', content: [{ type: 'text', text: a.result }], totalTokens: a.tokens || 8000, totalToolUseCount: 0, totalDurationMs: b.dur ?? 8000 } });
    } else if (b.kind === 'wait') ts += b.dur || 0;
    ts += 400;
  }
  return ts;
}

// 剧本里用到的自定义服务模型：按服务 id 分组登记成主机的模型服务（地址是占位的，演员不真请求它）。
// 这样模型芯片、工作流卡、任务面板显示模型名时走的都是宿主真实的解析与显示逻辑。
function seedModels(models) {
  const byPid = new Map();
  for (const [id, label] of Object.entries(models)) {
    const m = parseCustomModel(id);
    if (!m) continue;
    if (!byPid.has(m.pid)) byPid.set(m.pid, []);
    byPid.get(m.pid).push({ id: m.mid, ...(label ? { label } : {}), kind: 'chat', enabled: true });
  }
  for (const [pid, list] of byPid) {
    const name = (list[0].label || list[0].id).split(/[ /]/)[0].slice(0, 40);
    createProvider({ name, protocol: 'anthropic', baseUrl: 'https://stage.invalid', models: list, defaultModel: list[0].id }, undefined, { id: pid });
  }
}
