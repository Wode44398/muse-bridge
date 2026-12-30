// Codex 分页「一轮」的视图模型与事件归约（纯函数，不碰 DOM / Svelte / 文案）。
// 一轮 = 你的话 + 工作记录（rows）+ 回答。实时的 SSE 事件（契约见《Codex 翻修方案》第十五节）和
// 打开旧线程时 thread/turns 给的 ThreadItem，归到同一种「工作记录行」，界面只认行，不认事件来源。
//
// 行的种类（row.kind）：
//   explore  查看了几个文件：读文件 / 列目录 / 搜代码的命令合并成一行（Codex 自己解析好的 commandActions）
//   cmd      运行了一条命令：{ cmd, cwd, status:'run'|'ok'|'fail'|'deny'|'wait', exit, ms, out }
//   edit     编辑了文件：{ files:[{ path, type, a, d, diff }], status }
//   web      搜索了网页：{ query }
//   tool     bridge 工具 / 动态工具：{ ns, tool, args, status, ok, text, ms, images }
//   mcp      MCP 工具：{ server, tool, status, err }
//   agent    子智能体：新版 { act:'started'|'interacted'|'interrupted'|'completed', threads, paths, ids }（一条活动，没有 status）；
//            老版协作工具 { tool, prompt, status, threads }
//   say      进度说明（commentary）：{ text }
//   mid      中途助手消息（异步提问 / 阶段答复 / 后面又继续工作或被插话打断的回复）：{ itemId, text, delivery, questions }
//   think    思考摘要：{ text, part }（一个 reasoning 条目一行，排在它发生的位置；part = 正在写第几段）
//   steer    你插的话：{ text }；会话协作转来的消息也是这一种，多带 relay:true（见下面 relayRow）
//   compact  压缩上下文：{ status:'run'|'ok' }，在压时由前沿写，压完才在记录里留一行；没压成的不留（Codex 的历史里也没有）
//   image    看了 / 生成了一张图：{ path, gen }
//   review   审查模式进出：{ phase, text }
//   note     提醒：{ tone:'info'|'warn'|'err', code, data }（换模型、警告、换号、额度、自动审查）

import { stripRelay } from '../collab/envelope.js';
import { relayView, fromOf } from '../collabRelay.js';
import { relayItems, reportsForTurns, sentItem } from '../collab/relayCore.js';
import { voiceMsOfName } from './voice/level.js';
import { askReplyOf } from './ask-reply.js';
import { continueOf, FAILED_TAIL } from './continue.js';

let seq = 0;
const key = () => 'k' + (++seq).toString(36) + Math.random().toString(36).slice(2, 6);

export function newTurn({ text = '', attachments = [], live = false, id = null } = {}) {
  return {
    key: key(),
    id,
    lastId: id,
    root: '',                   // 接着跑没跑成的那一轮时：那一轮的编号
    cont: null,                 // 历史里读到的、接在前一轮后面的那一段：{ why, moved }（continue.js）
    user: { text, attachments },
    rows: [],
    thinking: '',
    answer: '',
    answerId: '',               // 当前正在写的最终回答对应的 agentMessage itemId
    shown: live ? 0 : -1,       // 呈现到第几个字（-1 = 全部；实时轮由宿主按帧放字）
    status: live ? 'think' : 'done',   // think | exec | ask | write | done | error | stopped
    startedAt: live ? Date.now() : null,
    turnUsage: null,
    endedAt: null,
    plan: null,                 // { explanation, steps:[{ step, status }] }
    planText: '',               // 计划模式出的计划正文
    diff: null,                 // { files:[{ path, a, d }], a, d }
    error: null,                // { message, limit, status }
    attachments: [],            // 这一轮做出来的文件
    live,
    settled: false,             // 实时跟到了终态
    lost: false,                // 连接断了才收的口，真正的结局不知道（store/sync.js 据此补）
    adopted: false,
  };
}

/* ---------------- 命令 ---------------- */

const SHELL_WRAP = [
  // "C:\...\powershell.exe" -NoProfile -Command "npm test"   /  pwsh -c '...'
  /^\s*"?[^"\s]*?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+|OutputFormat\s+\S+)\s+)*-(?:Command|c)\s+([\s\S]+)$/i,
  // /bin/bash -lc '...'  /  bash -c "..."  /  sh -c ...  /  zsh -lc
  /^\s*"?(?:\/usr)?(?:\/bin\/)?(?:ba|z)?sh"?\s+-l?c\s+([\s\S]+)$/i,
  // cmd.exe /c ...
  /^\s*"?[^"\s]*?cmd(?:\.exe)?"?\s+\/[cC]\s+([\s\S]+)$/,
];

const unquote = (s) => {
  const t = s.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.at(-1) === '"') || (t[0] === "'" && t.at(-1) === "'"))) {
    const inner = t.slice(1, -1);
    return t[0] === "'" ? inner.replace(/'\\''/g, "'").replace(/''/g, "'") : inner.replace(/\\"/g, '"').replace(/`"/g, '"');
  }
  return t;
};

/** 去掉 powershell / bash / cmd 那层包装，只留你真正要跑的那一句（审批卡、记录里都显示这个）。 */
export function displayCommand(cmd) {
  let s = Array.isArray(cmd) ? cmd.join(' ') : String(cmd ?? '');
  for (let i = 0; i < 2; i++) {
    let hit = false;
    for (const re of SHELL_WRAP) {
      const m = re.exec(s);
      if (m) { s = unquote(m[1]); hit = true; break; }
    }
    if (!hit) break;
  }
  return s.trim();
}

const EXPLORE = new Set(['read', 'listFiles', 'search']);
const isExplore = (actions) => Array.isArray(actions) && actions.length > 0 && actions.every((a) => EXPLORE.has(a?.type));

const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

function exploreItems(actions) {
  return actions.map((a) => (
    a.type === 'read' ? { type: 'read', name: a.name || baseName(a.path), path: a.path || '' }
      : a.type === 'listFiles' ? { type: 'list', path: a.path || '' }
        : { type: 'search', query: a.query || '', path: a.path || '' }
  ));
}

const cmdStatus = (s, exit) => {
  if (s === 'inProgress' || s === 'in_progress' || s === 'running' || !s) return 'run';
  if (s === 'declined') return 'deny';
  if (s === 'failed') return 'fail';
  if (s === 'completed') return exit != null && exit !== 0 ? 'fail' : 'ok';
  return 'run';
};

/* ---------------- 改动 ---------------- */

/** 一段 diff 的增删行数。新建 / 删除文件时 Codex 给的可能是整份内容而不是 unified diff。 */
export function diffStat(diff, type = 'update') {
  const s = String(diff || '');
  if (!s) return { a: 0, d: 0 };
  const lines = s.split(/\r?\n/);
  const unified = /^@@/m.test(s) || /^(---|\+\+\+) /m.test(s);
  if (!unified) {
    const n = lines.length - (lines.at(-1) === '' ? 1 : 0);
    return type === 'delete' ? { a: 0, d: n } : { a: n, d: 0 };
  }
  let a = 0, d = 0;
  for (const l of lines) {
    if (l.startsWith('+++') || l.startsWith('---')) continue;
    if (l[0] === '+') a++;
    else if (l[0] === '-') d++;
  }
  return { a, d };
}

const changeType = (k) => (typeof k === 'string' ? k : k?.type) || 'update';

function editFiles(changes) {
  return (Array.isArray(changes) ? changes : []).map((c) => {
    const type = changeType(c.kind);
    const { a, d } = diffStat(c.diff, type);
    return { path: c.path || '', name: baseName(c.path), type, a, d, diff: c.diff || '', move: c.kind?.move_path || c.kind?.movePath || '' };
  });
}

/** 整轮 diff（turn/diff/updated）→ 按文件的增删统计。 */
export function parseTurnDiff(diff) {
  const files = [];
  let cur = null;
  for (const l of String(diff || '').split(/\r?\n/)) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l);
    if (m) {
      // 停下来提问过的一轮，diff 是几段接起来的：同一个文件只算一个
      cur = files.find((f) => f.path === m[2]);
      if (!cur) { cur = { path: m[2], name: baseName(m[2]), a: 0, d: 0 }; files.push(cur); }
      continue;
    }
    if (!cur) continue;
    if (l.startsWith('+++') || l.startsWith('---')) continue;
    if (l[0] === '+') cur.a++;
    else if (l[0] === '-') cur.d++;
  }
  return { files, a: files.reduce((s, f) => s + f.a, 0), d: files.reduce((s, f) => s + f.d, 0) };
}

/* ---------------- 行 ---------------- */

const lastRow = (turn) => turn.rows[turn.rows.length - 1];

function upsert(turn, row) {
  const i = turn.rows.findIndex((r) => r.id === row.id || r.ids?.includes(row.id));
  if (i < 0) { turn.rows.push(row); return row; }
  Object.assign(turn.rows[i], row, { id: turn.rows[i].id });
  return turn.rows[i];
}

function commandRow(turn, tool) {
  const exit = tool.exitCode ?? null;
  const status = cmdStatus(tool.status, exit);
  if (isExplore(tool.commandActions)) {
    // 同类合并：接着上一条「查看」往下记，不新开一行（数字滚一下）
    const existing = turn.rows.find((r) => r.kind === 'explore' && r.ids.includes(tool.id));
    const settle = (row) => {
      row.states[tool.id] = status;
      row.status = Object.values(row.states).includes('run') ? 'run' : 'ok';
      return row;
    };
    if (existing) return settle(existing);
    const prev = lastRow(turn);
    if (prev?.kind === 'explore' && !prev.closed) {
      prev.ids.push(tool.id);
      prev.items.push(...exploreItems(tool.commandActions));
      return settle(prev);
    }
    const row = { kind: 'explore', id: tool.id, ids: [tool.id], items: exploreItems(tool.commandActions), states: {}, status };
    turn.rows.push(row);
    return settle(row);
  }
  const prev = lastRow(turn);
  if (prev?.kind === 'explore') prev.closed = true;
  const existing = turn.rows.find((r) => r.id === tool.id);
  const row = {
    kind: 'cmd', id: tool.id,
    cmd: displayCommand(tool.command),
    cwd: tool.cwd || existing?.cwd || '',
    status,
    exit,
    ms: Number.isFinite(tool.durationMs) ? tool.durationMs : existing?.ms ?? null,
    out: tool.output != null && String(tool.output).length >= String(existing?.out || '').length ? String(tool.output) : existing?.out || '',
  };
  if (existing?.approval) row.approval = existing.approval;
  return upsert(turn, row);
}

/** 子智能体的一条活动 → 行。发消息一次一条、往往连着好几条，合成一行；启动、中断、完成各占一行。 */
function agentActivity(turn, tool) {
  const known = turn.rows.find((r) => r.id === tool.id || r.ids?.includes(tool.id));
  if (known) return known;
  const act = tool.activity || 'started', id = tool.agentThreadId || '', path = tool.agentPath || '';
  const prev = lastRow(turn);
  if (act === 'interacted' && prev?.kind === 'agent' && prev.act === act) {
    prev.ids.push(tool.id);
    if (!prev.threads.includes(id)) { prev.threads.push(id); prev.paths.push(path); }
    return prev;
  }
  turn.rows.push({ kind: 'agent', id: tool.id, ids: [tool.id], act, threads: [id], paths: [path] });
  return lastRow(turn);
}

// 子智能体在后台做完，和主线程此刻在写什么无关：不能把正在写的回答截成两段
const background = (tool) => tool.kind === 'subagent' && tool.activity === 'completed';

/** 后端已经映射过的 tool 事件（runtime/turn.mjs 的 toolEvent）→ 行。返回动到的那一行。 */
export function applyTool(turn, tool) {
  if (!tool || !tool.id) return null;
  if (background(tool)) return agentActivity(turn, tool);
  const known = turn.rows.some((r) => r.id === tool.id || r.ids?.includes(tool.id));
  const st = tool.kind === 'subagent' ? 'ok' : cmdStatus(tool.status, tool.exitCode ?? null);
  if (turn.answer && (!known || st === 'run')) archiveAnswer(turn);
  if (turn.status === 'think' || (turn.status === 'write' && (!known || st === 'run'))) turn.status = 'exec';
  switch (tool.kind) {
    case 'command':
      return commandRow(turn, tool);
    case 'file_change': {
      const prev = lastRow(turn);
      if (prev?.kind === 'explore') prev.closed = true;
      return upsert(turn, { kind: 'edit', id: tool.id, files: editFiles(tool.changes), status: cmdStatus(tool.status) });
    }
    case 'web_search':
      return upsert(turn, { kind: 'web', id: tool.id, query: tool.query || turn.rows.find((r) => r.id === tool.id)?.query || '', status: tool.query ? 'ok' : 'run' });
    case 'mcp':
      return upsert(turn, {
        kind: 'mcp', id: tool.id, server: tool.server || '', tool: tool.tool || '',
        status: tool.error ? 'fail' : cmdStatus(tool.status), err: tool.error?.message || (typeof tool.error === 'string' ? tool.error : ''),
      });
    case 'todo':
      turn.planText = String(tool.text || turn.planText || '');
      return null;
    case 'bridge_tool':
    case 'dynamic_tool': {
      const ok = typeof tool.success === 'boolean' ? tool.success : null;
      const st = cmdStatus(tool.status);
      return upsert(turn, {
        kind: 'tool', id: tool.id, ns: tool.namespace || '', tool: tool.tool || '',
        args: tool.args || null, status: ok === false && st !== 'run' ? 'fail' : st, ok,
        text: tool.text || '', ms: Number.isFinite(tool.durationMs) ? tool.durationMs : null, images: tool.images || 0,
      });
    }
    case 'subagent':
      return agentActivity(turn, tool);
    case 'collab_agent':
      return upsert(turn, { kind: 'agent', id: tool.id, tool: tool.tool || '', prompt: tool.prompt || '', status: cmdStatus(tool.status), threads: tool.receiverThreadIds || [] });
    case 'image_view':
      return upsert(turn, { kind: 'image', id: tool.id, path: tool.path || '', gen: false });
    case 'image_generation':
      return upsert(turn, { kind: 'image', id: tool.id, path: tool.path || tool.savedPath || '', gen: true, status: cmdStatus(tool.status), failure: tool.failure || null });
    case 'review':
      return upsert(turn, { kind: 'review', id: tool.id, phase: tool.phase || 'enter', text: tool.review || '' });
    case 'compaction':
      // 历史里只有压完的，不带状态
      return upsert(turn, { kind: 'compact', id: tool.id, status: tool.status ? cmdStatus(tool.status) : 'ok' });
    default:
      return null;
  }
}

function formatAsyncQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length) return '';
  return questions.map((q) => {
    const title = String(q?.title || '').trim();
    const opts = Array.isArray(q?.options) ? q.options.map((o) => String(o || '').trim()).filter(Boolean) : [];
    return [title, ...opts.map((o) => `- ${o}`)].filter(Boolean).join('\n');
  }).filter(Boolean).join('\n\n');
}

/** 之前写进 turn.answer 的一段回复后面又来了新步骤 / 插话：原地归档进 rows（kind:'mid'），把最底部交回给后续过程与前沿。 */
export function archiveAnswer(turn) {
  const txt = String(turn?.answer || '');
  if (!txt) return null;
  const prev = lastRow(turn);
  if (prev?.kind === 'explore') prev.closed = true;
  const id = 'mid:' + (turn.answerId || ('a' + turn.rows.length));
  let row = turn.rows.find((r) => r.kind === 'mid' && r.id === id);
  if (row) row.text = txt;
  else {
    row = { kind: 'mid', id, itemId: turn.answerId || '', text: txt, delivery: null, questions: null };
    turn.rows.push(row);
  }
  turn.answer = '';
  turn.answerId = '';
  turn.shown = turn.live ? 0 : -1;
  return row;
}

/** 中途助手消息（delivery:'async' 异步提问 / phase:'partial_answer' 阶段答复）：原地留在时间线，不抢占最终回答槽也不锁死写字态。 */
export function applyMidMessage(turn, ev) {
  const itemId = ev?.itemId ? String(ev.itemId) : '';
  const delivery = ev?.delivery ? String(ev.delivery) : null;
  const questions = Array.isArray(ev?.questions) && ev.questions.length ? ev.questions : null;
  const text = String(ev?.text || '');
  if (itemId && turn.answerId && turn.answerId === itemId) {
    turn.answer = '';
    turn.answerId = '';
    turn.shown = turn.live ? 0 : -1;
  } else if (turn.answer) {
    archiveAnswer(turn);
  }
  if (turn.status === 'write') turn.status = 'think';
  const id = 'mid:' + (itemId || ('m' + turn.rows.length));
  let row = turn.rows.find((r) => r.kind === 'mid' && r.id === id);
  if (!row) {
    const prev = lastRow(turn);
    if (prev?.kind === 'explore') prev.closed = true;
    row = { kind: 'mid', id, itemId, text: '', delivery, questions };
    turn.rows.push(row);
  }
  if (ev?.replace) row.text = text;
  else if (text) row.text += text;
  if (delivery) row.delivery = delivery;
  if (questions) row.questions = questions;
  if (!row.text && row.questions) row.text = formatAsyncQuestions(row.questions);
  return row;
}

/** 停在异步提问上时点了停止：面板收走，提问正文留在记录里（重开对话从历史里读到的也是这样）。 */
export function keepAsked(turn, ask) {
  if (ask?.type !== 'question' || ask.codex?.requestId != null || !ask.codex?.itemId) return null;
  return applyMidMessage(turn, { itemId: ask.codex.itemId, delivery: 'async',
    questions: ask.questions.map((q) => ({ title: q.question, options: (q.options || []).map((o) => o.label) })) });
}

/** 用户中途插话（乐观上屏 + SSE 广播 + 跨端 / 重连回放）：按 id 或末尾 pending 同文本去重。 */
export function applySteer(turn, ev) {
  const text = String(ev?.text || '').trim();
  const attachments = Array.isArray(ev?.attachments) ? ev.attachments.filter(a => a?.path) : [];
  if (!text && !attachments.length) return null;
  const id = ev?.id ? String(ev.id) : '';
  const pending = ev?.pending === true;
  let existing = id ? turn.rows.find((r) => r.kind === 'steer' && !r.relay && r.id === id) : null;
  if (!existing && !pending) {
    for (let i = turn.rows.length - 1; i >= 0; i--) {
      const r = turn.rows[i];
      if (r.kind === 'steer' && !r.relay && r.pending && norm(r.text) === norm(text)
          && (r.attachments?.length || 0) === attachments.length
          && attachments.every((a, j) => a.path === r.attachments[j].path)) { existing = r; break; }
    }
  }
  if (existing) {
    if (id) existing.id = id;
    existing.text = text;
    if (attachments.length && !existing.attachments?.length) existing.attachments = attachments;
    if (!pending) { existing.pending = false; delete existing.failed; }
    return existing;
  }
  if (turn.answer) archiveAnswer(turn);
  if (turn.status === 'write') turn.status = 'think';
  const prev = lastRow(turn);
  if (prev?.kind === 'explore') prev.closed = true;
  const row = { kind: 'steer', id: id || ('steer:' + turn.rows.length), text, ...(attachments.length ? { attachments } : {}), ...(pending ? { pending: true } : {}) };
  turn.rows.push(row);
  return row;
}

/** 进度说明（commentary）：按 itemId 累加成一行「say」。 */
export function applyCommentary(turn, itemId, text) {
  if (turn.answer) archiveAnswer(turn);
  if (turn.status === 'write') turn.status = 'think';
  const id = 'say:' + (itemId || 'c');
  let row = turn.rows.find((r) => r.id === id);
  if (!row) {
    const prev = lastRow(turn);
    if (prev?.kind === 'explore') prev.closed = true;
    row = { kind: 'say', id, text: '' };
    turn.rows.push(row);
  }
  row.text += text || '';
  return row;
}

const movedBy = (e) => ({ because: e.because || '', crossed: e.crossed || '', chose: e.chose || '', back: e.back || '', own: !!e.own, label: e.label || '' });
/**
 * 历史里的一轮：侧车记着这一轮换过号，补回那几行。跑到一半换的，joinTurns 已经在换的地方留了一行（只是不知道换到了谁），
 * 照先后填上；其余是开跑前换的，放在最前面。
 */
function addSwitches(turn, list) {
  if (!Array.isArray(list)) return;
  const data = list.map((e) => ({ from: '', to: e.to || '', reason: e.reason || 'member', ...(e.reason ? {} : movedBy(e)) }));
  const holes = turn.rows.filter((r) => r.code === 'switch' && !r.data.to), late = data.splice(Math.max(0, data.length - holes.length));
  late.forEach((d, i) => { holes[holes.length - late.length + i].data = d; });
  turn.rows.unshift(...data.map((d, i) => ({ kind: 'note', id: 'n:switch:h' + i, code: 'switch', tone: 'info', data: d })));
}

/** 哪个号因为什么没跑成 → 提醒卡认的 limit（同实时 error 事件的）；和账号无关的回 null。stuck = 侧车记的，没有就看 Codex 自己的错误分类。 */
function limitOf(info, stuck = null) {
  const why = stuck?.why || (info === 'usageLimitExceeded' ? 'limit' : info === 'unauthorized' ? 'auth' : '');
  if (!why) return null;
  return { accountId: stuck?.accountId || '', until: stuck?.until || null, switched: false, past: true, ...(why === 'auth' ? { kind: 'auth' } : {}), ...(stuck?.accountId === 'hub' ? { reason: 'hub' } : {}) };
}

function note(turn, code, data = {}, tone = 'info') {
  const row = { kind: 'note', id: 'n:' + code + ':' + turn.rows.length, code, tone, data };
  turn.rows.push(row);
  return row;
}

/**
 * 思考摘要：按 reasoning 条目归成一行「think」，排在它发生的位置（以前全堆在记录顶上一行，记录一长就滚出屏幕，
 * 看着像过程断了）。一个条目可能有几段摘要（summaryIndex），段与段之间空一行。
 */
export function applyReasoning(turn, itemId, text, part = 0) {
  if (!text) return null;
  if (turn.answer) archiveAnswer(turn);
  if (turn.status === 'write') turn.status = 'think';
  turn.thinking += text;
  const id = 'think:' + (itemId || 'r');
  let row = turn.rows.find((r) => r.id === id);
  if (!row) {
    const prev = lastRow(turn);
    if (prev?.kind === 'explore') prev.closed = true;
    row = { kind: 'think', id, text: '', part };
    turn.rows.push(row);
  } else if (part !== row.part) {
    row.text += '\n\n';
    row.part = part;
  }
  row.text += text;
  return row;
}

/* ---------------- 实时事件 ---------------- */

/**
 * 把一条 SSE 事件归进这一轮。返回给宿主的提示：
 *   { haptic?:'tick'|'text'|'done'|'error', terminal?:true, row?, ask?, askClosed? , session?, rateLimits?, ctx?, queue?, fs? }
 * text 事件只累加 turn.answer，呈现（按帧放字）由宿主做。
 */
export function applyEvent(turn, ev) {
  const out = {};
  switch (ev?.type) {
    case 'attach':
      return out;
    case 'session':
      out.session = ev;
      if (ev.adopted) turn.adopted = true;
      return out;
    case 'turn':
      // resumed：答完提问、中途换号续上的，还是同一轮。id 认第一段（回退、侧车都按它），lastId 是 Codex 此刻在跑的那段（插话、打断按它）
      if (ev.turnId) { if (!ev.resumed || !turn.id) turn.id = ev.turnId; turn.lastId = ev.turnId; }
      if (ev.root) turn.root = ev.root;
      if (ev.resumed) dropCompacting(turn);   // 上一段压到一半断的，不会再有完成通知
      return out;
    case 'text':
      if (turn.answer && ev.itemId && turn.answerId && ev.itemId !== turn.answerId) turn.answer += '\n\n';
      if (ev.itemId) turn.answerId = String(ev.itemId);
      turn.answer += ev.text || '';
      if (turn.status !== 'ask') turn.status = 'write';
      return out;
    case 'mid-message':
      out.row = applyMidMessage(turn, ev);
      out.haptic = 'tick:mid:' + (ev.itemId || '');
      return out;
    case 'steer':
      out.row = applySteer(turn, ev);
      return out;
    case 'steer-returned':
      // 这一轮收尾前没来得及交给模型：服务端已放回队列，气泡撤掉，免得看着像已经送到
      turn.rows = turn.rows.filter((r) => !(r.kind === 'steer' && !r.relay && r.id === ev.id));
      return out;
    case 'commentary':
      out.row = applyCommentary(turn, ev.itemId, ev.text);
      out.haptic = 'tick:commentary:' + (ev.itemId || '');
      return out;
    case 'reasoning':
    case 'thinking':
      out.row = applyReasoning(turn, ev.itemId, ev.text || '', ev.summaryIndex ?? 0);
      out.haptic = 'tick:reasoning:' + (ev.itemId || '') + ':' + (ev.summaryIndex ?? 0);
      return out;
    case 'tool': {
      out.row = applyTool(turn, ev.tool);
      const t = ev.tool || {};
      out.haptic = `tick:tool:${t.id || ''}:${t.status || ''}`;
      return out;
    }
    case 'command-output': {
      const row = turn.rows.find((r) => r.id === ev.itemId && r.kind === 'cmd');
      if (row) row.out = (row.out || '') + (ev.delta || '');
      out.row = row || null;
      return out;
    }
    case 'plan':
      if (Array.isArray(ev.plan)) turn.plan = { explanation: ev.explanation || '', steps: ev.plan.map((s) => ({ step: String(s.step ?? s.text ?? ''), status: String(s.status || 'pending') })) };
      else if (ev.delta) turn.planText += ev.delta;
      return out;
    case 'diff':
      turn.diff = parseTurnDiff(ev.diff);
      return out;
    case 'compacted':
      // 旧版 Codex 除了条目还会再报一次：认到同一行上，别画出两行
      out.row = turn.rows.findLast((r) => r.kind === 'compact' && r.status === 'run') || (lastRow(turn)?.kind === 'compact' ? lastRow(turn) : null);
      if (out.row) out.row.status = 'ok';
      else out.row = upsert(turn, { kind: 'compact', id: 'compact:' + (ev.turnId || turn.rows.length), status: 'ok' });
      return out;
    case 'model-rerouted':
      out.row = note(turn, 'rerouted', { from: ev.from || '', to: ev.to || '', reason: ev.reason || '' });
      return out;
    case 'warning':
      // bridge 自己按设置打开的实验特性（提问工具等）每开一条线程都会报这一句，对用户只是噪音
      if (/^Under-development features enabled/i.test(String(ev.message || ''))) return out;
      out.row = note(turn, 'warning', { message: ev.message || '' }, 'warn');
      return out;
    case 'account-switch':
      // because / crossed / chose / back / own / label：进沙箱的成员换号时带，写清为什么换、从谁的换到谁的
      out.row = note(turn, 'switch', { from: ev.from || '', to: ev.to || '', reason: ev.reason || '', ...(ev.reason === 'member' ? movedBy(ev) : {}) });
      out.accountSwitch = ev;
      return out;
    case 'approval-review':
      out.row = note(turn, 'review', { phase: ev.phase || '', review: ev.review || null });
      return out;
    case 'relay':
      // 会话协作在这一轮跑着时插进来的消息：服务端带结构化来源 source（谁发来的），正文从信封里取
      if (turn.answer) archiveAnswer(turn);
      if (turn.status === 'write') turn.status = 'think';
      out.row = upsert(turn, relayRow('relay:' + turn.rows.length, ev.text || '', ev.source));
      return out;
    case 'perm_request':
    case 'question':
      if (turn.answer) archiveAnswer(turn);
      if (ev.type === 'question') turn.asked = { type: ev.type, qid: ev.qid, codex: ev.codex, questions: Array.isArray(ev.questions) ? ev.questions : [] };
      turn.status = 'ask';
      out.ask = ev;
      out.haptic = 'tick:ask:' + (ev.qid || '');
      if (ev.type === 'perm_request') markWaiting(turn, ev);
      return out;
    case 'perm_answer':
    case 'answer':
      out.askClosed = ev;
      if (ev.type === 'perm_answer') settleApproval(turn, ev);
      else out.row = answeredRow(turn, ev);
      if (turn.status === 'ask') turn.status = turn.answer ? 'write' : 'exec';
      return out;
    case 'rate-limits':
      out.rateLimits = ev;
      return out;
    case 'context-usage':
      if (ev.turnUsage) turn.turnUsage = ev.turnUsage;
      out.ctx = ev.contextUsage || null;
      return out;
    case 'queue':
      out.queue = true;
      return out;
    case 'fs':
      out.fs = ev.path;
      return out;
    case 'done':
    case 'interrupted':
    case 'error':
      finishTurn(turn, ev);
      out.terminal = true;
      out.haptic = ev.type === 'done' ? 'done' : ev.type === 'error' ? 'error' : 'click';
      return out;
    default:
      return out;
  }
}

/** 等批准的命令：记录里先占一行「等你批准」，批了原地变成正在跑的那条命令（不再另起一行「已允许」）。 */
function markWaiting(turn, ev) {
  const itemId = ev.codex?.itemId || ev.toolUseId || ev.qid;
  const cmd = ev.preview?.kind === 'command' ? (ev.preview.command || ev.description || '') : '';
  if (!cmd || !itemId || ev.agent) return;   // 子智能体要跑的命令记在它自己的转录里
  const existing = turn.rows.find((r) => r.id === itemId);
  if (existing) { existing.status = 'wait'; existing.qid = ev.qid; return; }
  turn.rows.push({ kind: 'cmd', id: itemId, cmd: displayCommand(cmd), cwd: ev.preview?.cwd || '', status: 'wait', exit: null, ms: null, out: '', qid: ev.qid });
}

/** 答完的提问在记录里留一行「你答了：…」（处理完的决定都要在记录里看得到）。 */
function answeredRow(turn, ev) {
  const asked = turn.asked?.qid === ev.qid ? turn.asked : null;
  // 这一轮停了，不是用户跳过：留提问正文，不写「未回答」
  const kept = ev.by === 'abort' || ev.by === 'closed' ? keepAsked(turn, asked) : null;
  if (kept) return kept;
  const answers = Array.isArray(ev.answers) ? ev.answers : [];
  const picked = answers.flatMap((a) => [...(Array.isArray(a?.selected) ? a.selected : []), ...(a?.custom ? [a.custom] : [])]).map(String).filter(Boolean);
  const q = asked?.questions?.[0] || {};
  const row = { kind: 'note', id: 'answered:' + (ev.qid || turn.rows.length), code: 'answered', tone: 'info',
    data: { question: String(q.question || q.header || ''), picked, cancelled: !!ev.cancelled || !answers.length, secret: !!q.isSecret } };
  turn.rows.push(row);
  return row;
}

function settleApproval(turn, ev) {
  const row = turn.rows.find((r) => r.qid && r.qid === ev.qid);
  if (!row) return;
  const d = ev.decision;
  if (d === 'deny' || d === 'decline' || d === 'abort') { row.status = 'deny'; row.approval = 'deny'; }
  else if (d === 'once' || d === 'always' || d === 'rule' || d === 'accept') { row.approval = d; if (row.status === 'wait') row.status = 'run'; }
  else if (row.status === 'wait') row.status = 'deny';
}

/** 某段文本是否已经和最后一条中途助手消息（mid）内容一致（避免轮末 fallbackText 被重复画成最终回答）。 */
export function sameAsLastMid(turn, text) {
  const t = norm(text);
  if (!t) return false;
  const rows = turn?.rows || [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.kind === 'mid') return norm(r.text) === t;
    if (r.kind === 'steer') return false;
  }
  return false;
}

/** 没压成的不留记录。 */
function dropCompacting(turn) {
  if (turn.rows.some((r) => r.kind === 'compact' && r.status === 'run')) turn.rows = turn.rows.filter((r) => r.kind !== 'compact' || r.status !== 'run');
}

/** 收尾：ev.type 为 done | interrupted | error。 */
export function finishTurn(turn, ev) {
  turn.live = false;
  turn.endedAt = Date.now();
  if (ev.result) {
    const res = String(ev.result);
    if (turn.answer) {
      if (res.length > turn.answer.length) turn.answer = res;
    } else if (!sameAsLastMid(turn, res)) {
      turn.answer = res;
    }
  }
  if (Array.isArray(ev.attachments) && ev.attachments.length) turn.attachments = ev.attachments;
  if (ev.type === 'done') turn.status = 'done';
  else if (ev.type === 'interrupted') turn.status = 'stopped';
  else {
    turn.status = 'error';
    turn.error = { message: String(ev.message || ''), limit: ev.limit || null, status: ev.status || '' };
  }
  if (ev.type !== 'done') dropCompacting(turn);
  for (const r of turn.rows) {
    if (r.status === 'run' || r.status === 'wait') r.status = ev.type === 'done' ? 'ok' : 'stop';
    if (r.states) for (const k of Object.keys(r.states)) if (r.states[k] === 'run') r.states[k] = r.status;
  }
}

/* ---------------- 统计 ---------------- */

/** 统计一组工作记录行：用了多久、几条命令、改了几个文件、增删行数（单段 / 整轮共用）。 */
export function rowsSummary(rows = [], { diff = null, ms = null } = {}) {
  let commands = 0, explored = 0, tools = 0, moved = null, compacted = false;
  const agents = new Set();
  const files = new Map();
  for (const r of rows || []) {
    if (r.kind === 'cmd' && r.status !== 'deny') commands++;
    else if (r.kind === 'explore') explored += r.items.length;
    else if (r.kind === 'tool' || r.kind === 'mcp' || r.kind === 'web') tools++;
    else if (r.kind === 'compact') compacted = true;
    else if (r.kind === 'agent' && r.act === 'started') agents.add(r.threads[0]);
    else if (r.code === 'switch' && r.data?.reason === 'member') moved = r.data;   // 成员换了号：收起来以后也要看得到换到了谁的
    else if (r.kind === 'edit') for (const f of r.files) {
      const cur = files.get(f.path) || { path: f.path, name: f.name, a: 0, d: 0 };
      cur.a += f.a; cur.d += f.d;
      files.set(f.path, cur);
    }
  }
  let list = [...files.values()];
  // 整轮 diff 是准的（多次编辑同一文件时逐次相加会重复算）：有就以它为准
  if (diff?.files?.length) list = diff.files;
  const a = list.reduce((s, f) => s + f.a, 0), d = list.reduce((s, f) => s + f.d, 0);
  return { commands, explored, tools, files: list, a, d, ms, ...(moved ? { moved } : {}), ...(compacted ? { compacted } : {}), ...(agents.size ? { agents: agents.size } : {}) };
}

/** 收起来那一行要写的：用了多久、几条命令、改了几个文件、增删行数。 */
export function turnSummary(turn) {
  const ms = turn.startedAt && turn.endedAt ? turn.endedAt - turn.startedAt : turn.durationMs ?? null;
  return rowsSummary(turn.rows || [], { diff: turn.diff, ms });
}

/* ---------------- 历史 ---------------- */

const itemStatus = (s) => (s === 'inProgress' ? 'inProgress' : s);

/* ---------------- 会话协作转来的消息 ---------------- */

const RELAY_KIND = { brief: 'message', message: 'message', report: 'report', receipt: 'receipt' };

/**
 * 往来卡的条目（共用组件 components/collab/inpage/RelayCard.svelte 认的那种，换算在 lib/collab/relayCore.js 的 relayItems）。
 * 拉取请求的检查结果不是往来卡（回 []，LogRow 照原来的框画）。
 * 拆不出信封时的回退都在共用层：总线 codex.run 带来的 userText 是摘过的正文、不带转发前缀，按服务端给的结构化来源 source 拼一张；
 * 带前缀、认不出来源的转来文字是一张来源不明的转来卡（卡头只写「转来」）。
 */
function cardItems(text, source) {
  const r = relayItems(text, { host: 'codex', source: source && typeof source === 'object' ? source : null });
  return r.ci ? [] : r.items;
}

/**
 * 转来的消息 → 工作记录里的一行 { kind:'steer', relay:true, id, text, from, rk, notes, items, head? }。
 *   items  往来卡的条目（LogRow 一个条目画一张 RelayCard：转来 / 回报 / 回执）；拉取请求的检查结果为 []，照原来的框画
 *   text   来源认得出时是正文（消息正文 / 各条回报的正文），认不出时是去掉转发前缀的原文（检查结果的框、回退用）
 *   from   { agent, sessionId, title, name } | null（信封里 agent 为 '' 的已换成 codex）
 *   rk     message | report | receipt | ci | other；notes = 回报 / 回执逐条
 * 实时（relay 事件）、历史（以转发前缀开头的用户条目）、无头轮的开头（liveHead）都经这里，三处长得一样。
 */
export function relayRow(id, text, source = null) {
  const v = relayView(text, { source, host: 'codex' });
  const from = v?.from?.agent ? v.from : null;
  const shown = v ? (from ? v.text || v.body : v.body) : String(text || '');
  return {
    kind: 'steer', id, relay: true,
    text: shown,
    from, rk: v ? v.kind : 'other', notes: from && v ? v.notes : [],
    items: cardItems(text, source),
  };
}

/**
 * 成员这一侧的「已回报」：以转来卡开头的各轮（turn.relay 里的转来条目，一轮开头有几张就各算一项），这一轮的结果交给了谁。
 *   turns  这条线程的全部轮（照先后）；calls = 这条线程的调用台账（lib/collab/calls.svelte.js 的 callsOf('codex', 线程 id)）
 * → Map<轮的 key, [已回报那一行的条目]>（relayCore 的 sentItem，RelayCard 的 k: 'sent'）；没交回去、没有台账的轮不在里面。
 */
export function sentByTurn(turns = [], calls = []) {
  const heads = [];
  for (const turn of turns || []) {
    for (const it of turn?.relay?.items || []) if (it && it.k === 'in' && it.from) heads.push({ key: turn.key, from: it.from, call: it.call || '' });
  }
  const out = new Map();
  if (!heads.length) return out;
  const res = reportsForTurns(heads.map((h) => ({ from: h.from, ...(h.call ? { call: h.call } : {}) })), calls);
  heads.forEach((h, i) => {
    const item = sentItem(res[i]);
    if (!item) return;
    if (!out.has(h.key)) out.set(h.key, []);
    out.get(h.key).push(item);
  });
  return out;
}

/** 这条用户条目是不是 bridge 转来的（开头是转发前缀）。 */
export const isRelayed = (text) => stripRelay(text).relayed;

/**
 * 无头开的轮（别处发起、这一页挂上去看直播）开头那句 → { text: 用户气泡里的字, relay: 开头那一行 | null }。
 *   userText     总线 codex.run 的 userText（转来的轮已是正文摘要），或 /api/codex/active 的原文（带前缀与信封）
 *   relaySource  总线 codex.run 带的结构化来源（只有转来的轮有）
 * 转来的轮没有用户气泡，开头就是「来自 …」那一行；认不出来源时那一行写「来自其他会话的消息」。历史载入后换成完整的。
 */
export function liveHead(userText = '', relaySource = null) {
  const s = String(userText || '');
  if (relaySource && typeof relaySource === 'object') {
    const from = fromOf(relaySource, 'codex');
    const row = isRelayed(s) ? relayRow('relay:head', s, relaySource) : null;
    const body = row ? row.text : s;
    const items = row ? row.items : cardItems(s, relaySource);
    return { text: '', relay: { kind: 'steer', id: 'relay:head', relay: true, head: true, text: body, from: from?.agent ? from : null, rk: RELAY_KIND[relaySource.kind] || 'other', notes: [], items } };
  }
  if (!isRelayed(s)) return { text: s, relay: null };
  return { text: '', relay: { ...relayRow('relay:head', s), head: true } };
}

function dynamicToolText(items) {
  const parts = [];
  for (const it of Array.isArray(items) ? items : []) {
    if ((it?.type === 'inputText' || it?.type === 'input_text') && typeof it.text === 'string') parts.push(it.text);
  }
  return parts.join('\n');
}

function dynamicToolImages(items) {
  return (Array.isArray(items) ? items : []).filter((it) => it?.type === 'inputImage' || it?.type === 'input_image').length;
}

/** 原始 ThreadItem（thread/turns 的 itemsView:full）→ 和实时事件同形的 tool 描述。 */
export function toolFromItem(item) {
  switch (item?.type) {
    case 'commandExecution':
      return { kind: 'command', id: item.id, status: itemStatus(item.status), command: item.command, output: item.aggregatedOutput, exitCode: item.exitCode, commandActions: item.commandActions, durationMs: item.durationMs, cwd: item.cwd };
    case 'fileChange':
      return { kind: 'file_change', id: item.id, status: item.status, changes: item.changes };
    case 'mcpToolCall':
      return { kind: 'mcp', id: item.id, status: item.status, server: item.server, tool: item.tool, error: item.error };
    case 'dynamicToolCall': {
      // 派到模型中心的子智能体在 Codex 的历史里是一次工具调用，服务端标上了是哪一个；没派成的没有，照工具画
      const { agent } = item;
      if (agent) return { kind: 'subagent', id: item.id, activity: agent.again ? 'interacted' : 'started', agentThreadId: agent.id, agentPath: agent.path };
      return {
        kind: /^bridge(?:_|$)/.test(item.namespace || '') ? 'bridge_tool' : 'dynamic_tool',
        id: item.id, status: item.status, namespace: item.namespace, tool: item.tool,
        success: item.success, durationMs: item.durationMs,
        args: item.arguments && typeof item.arguments === 'object' ? item.arguments : null,
        text: dynamicToolText(item.contentItems),
        images: dynamicToolImages(item.contentItems),
      };
    }
    case 'webSearch':
      return { kind: 'web_search', id: item.id, query: item.query || item.action?.query || '' };
    case 'collabAgentToolCall':
      return { kind: 'collab_agent', id: item.id, tool: item.tool, status: item.status, prompt: item.prompt, receiverThreadIds: item.receiverThreadIds };
    case 'subAgentActivity':
      return { kind: 'subagent', id: item.id, agentThreadId: item.agentThreadId, agentPath: item.agentPath, activity: item.kind };
    case 'imageView':
      return { kind: 'image_view', id: item.id, path: item.path };
    case 'imageGeneration':
      return { kind: 'image_generation', id: item.id, status: item.status, path: item.savedPath || item.path || '', failure: item.failure || null };
    case 'enteredReviewMode':
      return { kind: 'review', id: item.id, phase: 'enter', review: item.review };
    case 'exitedReviewMode':
      return { kind: 'review', id: item.id, phase: 'exit', review: item.review };
    case 'contextCompaction':
      return { kind: 'compaction', id: item.id, ...(item.status ? { status: item.status } : {}) };
    default:
      return null;
  }
}

const userText = (item) => (Array.isArray(item?.content) ? item.content.filter((c) => c?.type === 'text').map((c) => c.text || '').join('\n') : '');
export const userImages = (item) => (Array.isArray(item?.content) ? item.content.filter((c) => c?.type === 'localImage' && c.path).map((c) => ({ path: c.path, name: baseName(c.path), kind: 'image' })) : []);

// 语音：侧车里记着时长和波形（mergeHistory 会换上去）；这里只有路径，时长从文件名里取
const userAudios = (item) => (Array.isArray(item?.content) ? item.content.filter((c) => c?.type === 'localAudio' && c.path).map((c) => ({ path: c.path, name: baseName(c.path), kind: 'voice', ms: voiceMsOfName(c.path) || 0 })) : []);

/** 一条 Codex 真实历史的轮（Turn）→ 视图模型的一轮。 */
export function turnFromHistory(t) {
  const turn = newTurn({ id: t.id || null });
  turn.startedAt = t.startedAt ? (t.startedAt < 1e12 ? t.startedAt * 1000 : t.startedAt) : null;
  turn.endedAt = t.completedAt ? (t.completedAt < 1e12 ? t.completedAt * 1000 : t.completedAt) : null;
  if (Number.isFinite(t.durationMs)) turn.durationMs = t.durationMs;
  let sawUser = false;
  let pendingFinals = [];
  const flushFinalsToMid = () => {
    if (!pendingFinals.length) return;
    for (const f of pendingFinals) {
      if (!f.text) continue;
      applyMidMessage(turn, { itemId: f.id, text: f.text, delivery: null, questions: null, replace: true });
    }
    pendingFinals = [];
  };
  for (const item of Array.isArray(t.items) ? t.items : []) {
    if (item.type === 'userMessage') {
      const txt = userText(item);
      // 会话协作转来的（开头是转发前缀）：不是你的话。首条 = 这一轮是它开的，没有用户气泡，开头就是「来自 …」那一行；
      // 后续 = 跑着时插进来的，和实时的 relay 行一样（不画成「你插的话」）
      if (isRelayed(txt)) {
        if (!sawUser) { turn.user = { text: '', attachments: [] }; turn.relay = { ...relayRow(item.id, txt), head: true }; turn.userRaw = txt; sawUser = true; }
        else { flushFinalsToMid(); turn.rows.push(relayRow(item.id, txt)); }
        continue;
      }
      const reply = sawUser ? null : askReplyOf(txt);
      if (reply) { turn.reply = reply; turn.userRaw = txt; sawUser = true; continue; }
      const cont = sawUser ? null : continueOf(txt);
      if (cont) { turn.cont = cont; turn.userRaw = txt; sawUser = true; continue; }
      if (!sawUser) { turn.user = { text: txt, attachments: [...userImages(item), ...userAudios(item)] }; sawUser = true; }
      else {
        const attachments = userImages(item);
        if (txt || attachments.length) {
          flushFinalsToMid();
          turn.rows.push({ kind: 'steer', id: item.id, text: txt, ...(attachments.length ? { attachments } : {}) });
        }
      }
      continue;
    }
    if (item.type === 'agentMessage') {
      if (item.phase === 'commentary') {
        flushFinalsToMid();
        applyCommentary(turn, item.id, item.text || '');
      } else if (item.phase === 'partial_answer' || item.delivery === 'async' || (Array.isArray(item.questions) && item.questions.length > 0)) {
        flushFinalsToMid();
        applyMidMessage(turn, {
          itemId: item.id,
          text: item.text || '',
          delivery: item.delivery || null,
          questions: Array.isArray(item.questions) && item.questions.length ? item.questions : null,
          replace: true,
        });
      } else {
        pendingFinals.push({ id: item.id || '', text: item.text || '' });
      }
      continue;
    }
    if (item.type === 'reasoning') {
      const parts = Array.isArray(item.summary) ? item.summary.filter(Boolean) : [];
      if (parts.length) {
        flushFinalsToMid();
        parts.forEach((part, i) => applyReasoning(turn, item.id, String(part || ''), i));
      }
      continue;
    }
    if (item.type === 'plan') { flushFinalsToMid(); turn.planText = item.text || ''; continue; }
    const tool = toolFromItem(item);
    if (tool) {
      if (!background(tool)) flushFinalsToMid();
      applyTool(turn, tool);
    }
  }
  turn.answer = pendingFinals.map((f) => f.text).filter(Boolean).join('\n\n');
  if (pendingFinals.length) turn.answerId = pendingFinals[pendingFinals.length - 1].id || '';
  const st = t.status;
  turn.status = st === 'interrupted' ? 'stopped' : st === 'failed' ? 'error' : st === 'inProgress' ? 'exec' : 'done';
  if (st === 'failed' && t.error) turn.error = { message: String(t.error.message || ''), limit: limitOf(t.error.codexErrorInfo), status: '' };
  if (!sawUser) turn.adopted = true;
  for (const r of turn.rows) if (r.status === 'run' && st !== 'inProgress') r.status = 'ok';
  return turn;
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/**
 * 提问的答复、没跑成接着跑的，在 Codex 那边是另起的一轮，对用户来说和前一轮是同一轮：并回去，画法与实时一致
 * （提问正文换成「已回答」那一行；接着跑的地方留一行换号或继续）。还在跑的那一段不并：它由实时事件从头重放，前一轮得留着。
 * 前一轮还在更早的一页里时先原样留着，翻出来之后再并（loadOlder 会对整串再调一次）。
 */
export function joinTurns(turns) {
  const out = [];
  for (const turn of turns) {
    const head = out[out.length - 1];
    if (!head || !(turn.reply || (turn.cont && !turn.live && turn.status !== 'exec'))) { out.push(turn); continue; }
    if (head.answer) archiveAnswer(head);
    if (turn.reply) {
      const from = head.rows.findLastIndex((r) => r.code === 'answered') + 1;
      const asked = head.rows.slice(from).filter((r) => r.kind === 'mid' && r.questions?.length);
      head.rows = head.rows.filter((r) => !asked.includes(r));
      head.rows.push({ kind: 'note', id: 'answered:' + (turn.id || head.rows.length), code: 'answered', tone: 'info',
        data: { question: String(asked[0]?.questions?.[0]?.title || ''), ...turn.reply, secret: false } }, ...turn.rows);
    } else {
      const { why, moved } = turn.cont;
      head.rows.push({ kind: 'note', id: 'cont:' + (turn.id || head.rows.length), code: moved ? 'switch' : 'continued', tone: 'info',
        data: { from: '', to: '', reason: why === 'limit' ? 'rate-limit' : why || 'picked' } }, ...turn.rows);
    }
    head.parts = [...(head.parts || [head.id]), turn.id];
    for (const k of ['answer', 'answerId', 'status', 'endedAt', 'error', 'lastId']) head[k] = turn[k];
    if (turn.planText) head.planText = turn.planText;
    if (turn.attachments.length) head.attachments = [...head.attachments, ...turn.attachments];
  }
  return out;
}

/**
 * 实时那一轮从头重放时，已经包含了历史里的 past 这一轮：同一轮撞限额后自动换号接着跑的，Codex 历史里是几轮，
 * 重放是一整轮（前半段、跟着撞掉的排队消息都在里面）。包含的要从前面拿掉，不然出现两遍。
 * 只认历史那一轮的开头：单独接着跑的一轮，编号是历史里后面那一段的，它没有你的话，拿掉前面那轮原话就不见了。
 */
export function replayed(live, past) {
  if (!live?.id || past === live || past.key === live.key) return false;
  return past.id === live.id || live.rows.some((r) => r.kind === 'steer' && r.id === 'queued:' + past.id);
}

/**
 * 打开旧线程：以 Codex 的真实历史（带工作记录）为骨架，从 bridge 侧车补上附件和产物。
 * 侧车只记 bridge 发起的轮（认领的压缩 / 审查不在里面），按用户原话顺序对上。
 * 没有真实历史（读不到、hub 线程等）时退回侧车：只有你的话和回答。
 */
export function mergeHistory(rawTurns, messages) {
  const side = [];
  const msgs = Array.isArray(messages) ? messages : [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role !== 'user') continue;
    const reply = msgs[i + 1]?.role === 'assistant' ? msgs[i + 1] : null;
    side.push({ index: side.length, turnId: reply?.record?.turnId, switches: reply?.record?.switches, stuck: reply?.record?.stuck, text: m.text || '', attachments: m.attachments || [], reply: reply?.text || '', produced: reply?.attachments || [] });
  }
  if (!Array.isArray(rawTurns) || !rawTurns.length) {
    return side.map((s) => {
      const head = liveHead(s.text);
      const turn = newTurn({ text: head.text, attachments: s.attachments, id: s.turnId || null });
      turn.sideIndex = s.index;
      if (head.relay) turn.relay = head.relay;
      turn.answer = s.reply;
      turn.attachments = s.produced;
      addSwitches(turn, s.switches);
      return turn;
    });
  }
  const turns = joinTurns(rawTurns.map(turnFromHistory));
  let j = 0;
  for (const turn of turns) {
    if (turn.adopted) continue;
    // 往后找一条原话对得上的侧车记录（侧车里可能有 Codex 历史里已被回退掉的轮）
    let k = j;
    // 转来的轮没有用户气泡（turn.user.text 为空），拿原文对（侧车里记的也是带前缀的原文）
    const said = turn.userRaw || turn.user.text;
    while (k < side.length && (side[k].turnId && turn.id ? !(turn.parts || [turn.id]).includes(side[k].turnId) : norm(side[k].text) !== norm(said))) k++;
    if (k >= side.length) continue;
    const s = side[k];
    turn.sideIndex = s.index;
    j = k + 1;
    if (s.attachments.length) turn.user.attachments = s.attachments;
    if (s.produced.length) turn.attachments = s.produced;
    addSwitches(turn, s.switches);
    // 停在提问上被停掉的轮，侧车里存的就是提问正文加一句「已停止」：提问已经在记录里了，别再画一遍
    const bare = s.reply.replace(/\n\n\*（任务已停止）\*$/, ''); // i18n-ignore：侧车里的原文
    if (turn.error) {
      // 失败原因由提醒卡说。侧车里写的是跑成了的答复，那是换号以后接着跑出来的，记在后面那一轮上，不在这里
      const said = s.reply.replace(FAILED_TAIL, '');
      if (!turn.answer && said && said !== s.reply && !sameAsLastMid(turn, said)) turn.answer = said;
      if (s.stuck) turn.error.limit = limitOf('', s.stuck);
    } else if (!turn.answer && s.reply && !sameAsLastMid(turn, bare)) turn.answer = s.reply;
  }
  return turns;
}
