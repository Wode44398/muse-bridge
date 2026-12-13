// transcript 写手：照 Claude Code CLI 的落盘格式往 <CLAUDE_CONFIG_DIR>/projects/<编码 cwd>/<会话>.jsonl 追加记录。
// 演员顶替的是 SDK，CLI 那一侧的落盘就得由这里补上——不写的话一轮演完侧栏那一行会消失、刷新后历史是空的、
// 用户气泡没有「回滚到此」、工作流卡重建不出来（这些都读 jsonl）。
//
// 只写 bridge 读得到的那些字段（history-parse、session-titles、transcript.mjs 用到的），不追求和 CLI 一字不差。
// 每写一条就把文件 mtime 设成演出时刻并直接播 session.touch（演出实例不看目录，见 session-watch.mjs）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionPaths, sessionsDir } from '../runtime/paths.mjs';
import { publishTouch } from '../runtime/session-watch.mjs';
import { uuidFor } from './ids.mjs';

const CLI_VERSION = '2.1.321';

export function makeWriter({ seed, key, sid, cwd, configDir = null, touch = true }) {
  const sp = sessionPaths(sid, cwd, configDir);
  if (!sp) throw new Error('bad session id ' + sid);
  fs.mkdirSync(sp.dir, { recursive: true });
  let n = 0;
  let leaf = null;
  // 续写已有文件（灌过既往、这会儿演现场）：接着最后一条 user / assistant 往下挂
  try {
    for (const line of fs.readFileSync(sp.file, 'utf8').split('\n')) {
      if (!line) continue;
      try { const o = JSON.parse(line); n++; if ((o.type === 'user' || o.type === 'assistant') && o.uuid) leaf = o.uuid; } catch { /* 坏行 */ }
    }
  } catch { /* 新文件 */ }

  const nextUuid = () => uuidFor(seed, sid + ':rec:' + (++n));
  const iso = (ts) => new Date(ts ?? Date.now()).toISOString();
  const base = (ts) => ({ isSidechain: false, userType: 'external', entrypoint: 'sdk-ts', cwd, sessionId: sid, version: CLI_VERSION, gitBranch: 'HEAD', timestamp: iso(ts) });

  function append(rec, ts) {
    fs.appendFileSync(sp.file, JSON.stringify(rec) + '\n');
    const t = (ts ?? Date.now()) / 1000;
    try { fs.utimesSync(sp.file, t, t); } catch { /* 读不到就算了 */ }
    if (touch) publishTouch(key, sid, Math.floor(t * 1000));
  }
  function chained(rec, ts, uuid) {
    const u = uuid || nextUuid();
    const r = { parentUuid: leaf, ...base(ts), ...rec, uuid: u };
    leaf = u;
    append(r, ts);
    return u;
  }

  return {
    sid, file: sp.file, subdir: sp.subdir,
    get leaf() { return leaf; },
    /** 用户消息；uuid 给了就用宿主的（回滚锚点、插话回显按它认）。 */
    user(text, { uuid, ts, permissionMode = 'default' } = {}) {
      return chained({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, permissionMode, promptSource: 'sdk', turnOrigin: 'sdk' }, ts, uuid);
    },
    /** 一次 API 回复：CLI 把每个内容块各落一条 assistant 记录，共用 message.id，依次以前一条为 parent。回最后一条的 uuid。 */
    assistant(blocks, { msgId, reqId, model, usage, stopReason = 'end_turn', ts } = {}) {
      let last = null;
      blocks.forEach((b, i) => {
        last = chained({
          type: 'assistant', requestId: reqId,
          message: { model, id: msgId, type: 'message', role: 'assistant', content: [b], stop_reason: i === blocks.length - 1 ? stopReason : null, stop_sequence: null, usage },
        }, ts);
      });
      return last;
    },
    toolResult(toolUseId, content, { isError = false, toolUseResult, sourceUuid, ts, permissionDecision } = {}) {
      return chained({
        type: 'user',
        message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content, is_error: isError }] },
        ...(toolUseResult !== undefined ? { toolUseResult } : {}),
        ...(sourceUuid ? { sourceToolAssistantUUID: sourceUuid } : {}),
        ...(permissionDecision ? { permissionDecision } : {}),
      }, ts);
    },
    /**
     * 一轮进行中读到的消息（插话、别的会话送来的）：CLI 落成 queued_command 附件记录，挂在当时的主链上但不改主链末端——
     * 历史重建把它摆成这一轮里的插话段（与直播的 steer 同形）。
     */
    steer(text, sourceUuid, ts) {
      append({ parentUuid: leaf, ...base(ts), type: 'attachment', attachment: { type: 'queued_command', prompt: text, ...(sourceUuid ? { source_uuid: sourceUuid } : {}) }, uuid: nextUuid() }, ts);
    },
    /** 后台任务完成通知（CLI 先落一条 queue-operation，历史重建从它回填任务状态）。 */
    notification(text, ts) {
      append({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(ts), sessionId: sid, content: text }, ts);
    },
    aiTitle(title, ts) { append({ type: 'ai-title', aiTitle: String(title), sessionId: sid }, ts); },
    customTitle(title, ts) { append({ type: 'custom-title', customTitle: String(title), sessionId: sid }, ts); },
    /**
     * 工作流里一个 agent 的转录（<会话>/subagents/workflows/<runId>/agent-<id>.jsonl）：宿主从这里算卡上的出字速度
     * （runtime/tok-rate.mjs 只看 api-request 行的时间与 assistant 行的 output_tokens），点开 agent 也读它。
     * 行的键序有讲究：api-request 行 type 打头；assistant 行 message 里 role 排在 content 前面（tok-rate 只看行头认类型）。
     */
    agentLog(runId, agentId, meta = {}) {
      const dir = path.join(sp.subdir, 'subagents', 'workflows', runId);
      const file = path.join(dir, 'agent-' + agentId + '.jsonl');
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.existsSync(file.replace(/\.jsonl$/, '.meta.json'))) {
        fs.writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', isBuiltIn: true, description: meta.label || '', ...(meta.phase ? { workflowPhase: meta.phase } : {}), spawnDepth: 1, ...(meta.model ? { model: meta.model } : {}) }));
      }
      let n = 0;
      // 开头一条用户消息（交代给它的任务）：真转录也是这样开头；而且文件要在 agent 开跑那一刻就在——宿主第一次找不到，
      // 要隔 3 秒才再找（runtime/tok-rate.mjs LOCATE_RETRY_MS），片子里短命的 agent 就一直没有速率
      if (!fs.existsSync(file)) {
        fs.writeFileSync(file, JSON.stringify({ parentUuid: null, isSidechain: true, agentId, type: 'user', message: { role: 'user', content: meta.prompt || meta.label || '' }, uuid: uuidFor(seed, file + ':0'), timestamp: iso(meta.at) }) + '\n');
      }
      return {
        file,
        /** 发出一次请求（真转录先落 api-request 行、回复到了再落 assistant 行；宿主据此给在飞的请求补速率）。 */
        request(t) { fs.appendFileSync(file, JSON.stringify({ type: 'api-request', timestamp: iso(t), params: { model: meta.model || '' } }) + '\n'); },
        /** 上一次请求的回复在 t 到了：生成了 out 个 token；text 不为空就作为这条回复的正文。 */
        reply(t, out, text = '') {
          n++;
          const msgId = 'msg_stage_' + agentId + '_' + n;
          fs.appendFileSync(file, JSON.stringify({ parentUuid: null, isSidechain: true, agentId, message: { model: meta.model || '', id: msgId, type: 'message', role: 'assistant', content: text ? [{ type: 'text', text }] : [], stop_reason: 'end_turn', usage: { input_tokens: 4, output_tokens: Math.max(1, Math.round(out)) } }, type: 'assistant', uuid: uuidFor(seed, file + ':' + n), timestamp: iso(t) }) + '\n');
        },
        /** 一次请求：[t0, t1] 生成了 out 个 token；text 不为空就作为这条回复的正文。 */
        message(t0, t1, out, model, text = '') {
          n++;
          const msgId = 'msg_stage_' + agentId + '_' + n;
          fs.appendFileSync(file,
            JSON.stringify({ type: 'api-request', timestamp: iso(t0), params: { model: model || '' } }) + '\n'
            + JSON.stringify({ parentUuid: null, isSidechain: true, agentId, message: { model: model || '', id: msgId, type: 'message', role: 'assistant', content: text ? [{ type: 'text', text }] : [], stop_reason: 'end_turn', usage: { input_tokens: 4, output_tokens: Math.max(1, Math.round(out)) } }, type: 'assistant', uuid: uuidFor(seed, file + ':' + n), timestamp: iso(t1) }) + '\n');
        },
      };
    },
    /** 文件 mtime 定到 ts（侧栏按它排序），不追加内容。 */
    stamp(ts) { const t = ts / 1000; try { fs.utimesSync(sp.file, t, t); } catch { /* 没有文件 */ } },
    /** 工作流 / 后台任务的 .output 放在 CLI 的任务目录里（<临时目录>/claude/<编码 cwd>/<会话>/tasks/），历史重建只认那里。 */
    taskOutputPath(taskId) {
      return path.join(os.tmpdir(), 'claude', path.basename(sessionsDir(cwd, configDir)), sid, 'tasks', taskId + '.output');
    },
    writeTaskOutput(taskId, obj) {
      const f = this.taskOutputPath(taskId);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj));
      return f;
    },
  };
}
