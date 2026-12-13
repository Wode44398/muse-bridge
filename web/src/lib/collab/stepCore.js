// 在跑的那一行「当前活动」：归类与节奏（纯函数，无 rune）。
//
// 归类：服务端的 step = { kind: think | tool | write | wait, text, at }（src/collab/step.mjs）。界面上活动类型画成图形、后面只写对象：
//   k ∈ shell 运行命令 | edit 编辑 | read 读取 | search 检索 | view 查看媒体 | plan 规划 | wait 等待 | ''（不带图形，只写文字）
//   服务端补了结构化字段（step.act / step.obj）就直接用；没有就按文本前缀分——Claude、dimensio 是「<工具名>：<摘要>」，
//   Codex 是「运行：…」「改文件：…」这类短语（modules/codex/server/agents/codex/stream.mjs 的 codexStepText），
//   Antigravity 是 ACP 工具的标题（自由文本，认不出就不带图形）。
//   想 / 写（think / write）没有图形也没有对象：w 标出是哪一种，界面用自己的词条显示「思考中」「生成回复」，
//   不显示服务端给的中文句子。
//
// 节奏：跟着 agent 状态演的东西不能逐事件跟（一两秒换一个工具，画面就成了抽搐）。服务端已经限到每账号每秒最多推一次，这里再加一层：
//   · 每个显示值最短停留 MIN_DWELL_MS；停留期间来的新值只记最后一个，到点再换；
//   · 想 / 写不顶掉正在显示的工具活动，超过 YIELD_MS 没有新的工具活动才让位；
//   · 同一类活动、对象也相同的不算换；
//   · 开工、等人、收工立刻跟——调用方在这三下把 shown 传 null 重新起算。

const ACTS = new Set(['shell', 'edit', 'read', 'search', 'view', 'plan', 'wait']);
const MONO = new Set(['shell', 'edit', 'read']);
const MEDIA_RE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif|ico|mp4|mov|webm|mkv|avi|m4v|mp3|wav|m4a|flac|ogg|aac)$/i;

// Claude / dimensio 的工具名 → 活动类型
const TOOL_ACT = {
  Bash: 'shell', PowerShell: 'shell', Terminal: 'shell', DeviceShell: 'shell', BashOutput: 'shell', KillShell: 'shell',
  Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
  Read: 'read', ReadPage: 'read', NotebookRead: 'read',
  Grep: 'search', Glob: 'search', WebSearch: 'search', WebFetch: 'search', ToolSearch: 'search',
  TodoWrite: 'plan', Task: 'plan', Agent: 'plan', ExitPlanMode: 'plan', Workflow: 'plan', UpdateGoal: 'plan',
  StartSession: 'plan', SendMessage: 'plan', ListSessions: 'plan', ReadSession: 'plan', StopSession: 'plan', MarkResolved: 'plan',
};
const baseName = (p) => { const s = String(p || '').replace(/[\\/]+$/, ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(i + 1) : s; };
const make = (k, t, w = 'tool') => ({ k, t: String(t || '').trim(), mono: MONO.has(k), w });

function byToolName(name, summary) {
  let act = Object.prototype.hasOwnProperty.call(TOOL_ACT, name) ? TOOL_ACT[name] : '';
  // 会话工具（mcp__sessions__start_session 等）与写看板（bridge 操作 collab.board_set）都算规划
  if (!act && (/^mcp__sessions__/.test(name) || /collab\.board/.test(summary) || /collab\.board/.test(name))) act = 'plan';
  if (!act) return make('', summary || name);
  if (act === 'read' && MEDIA_RE.test(summary)) act = 'view';
  const obj = act === 'edit' || act === 'read' || act === 'view' ? baseName(summary) : summary;
  return make(act, obj);
}

// Codex 的短语（冒号是全角）
const CODEX_PREFIX = [['运行：', 'shell'], ['改文件：', 'edit'], ['搜索：', 'search']]; // i18n-ignore：服务端协议里的原文
function byCodexText(text) {
  for (const [p, act] of CODEX_PREFIX) if (text.startsWith(p)) return make(act, text.slice(p.length));
  if (text === '改文件') return make('edit', ''); // i18n-ignore
  if (text === '更新计划') return make('plan', ''); // i18n-ignore
  if (text === '看图') return make('view', ''); // i18n-ignore
  return make('', text);
}

/**
 * 一步 → { k, t, mono, w }；没有可显示的回 null。
 *   k：活动类型（见文件头），'' = 不带图形；t：对象（命令 / 文件名 / 检索词；可为 ''）；mono：对象用等宽字体；
 *   w：'tool' | 'think' | 'write' | 'wait'（节奏与词条用：think / write 的 k 与 t 都是 ''，界面自己给词）。
 */
export function classifyStep(step, agent = '') {
  if (!step || typeof step !== 'object') return null;
  const kind = step.kind;
  if (kind === 'think' || kind === 'write') return { k: '', t: '', mono: false, w: kind };
  if (kind === 'wait') return { k: 'wait', t: '', mono: false, w: 'wait' };
  if (kind !== 'tool') return null;
  // 服务端补丁 S2：结构化的类型与对象
  if (typeof step.act === 'string' && step.act) {
    const act = ACTS.has(step.act) ? step.act : '';
    const obj = typeof step.obj === 'string' ? step.obj : '';
    return make(act, obj || (act ? '' : String(step.text || '')));
  }
  const text = String(step.text || '').trim();
  if (!text) return null;
  if (agent === 'codex') return byCodexText(text);
  if (agent === 'agy') return make('', text);
  const i = text.indexOf('：');
  const name = i >= 0 ? text.slice(0, i) : text;
  // 工具名不带空白；带了说明这不是「<工具名>：<摘要>」的写法，整句当文字
  if (/\s/.test(name)) return make('', text);
  return byToolName(name, i >= 0 ? text.slice(i + 1).trim() : '');
}

// 每个显示值最短停留。方案写的是 2.5 秒，但同一节又要求「每秒一个工具的快手活，一分钟换不超过 20 回」——
// 60 / 2.5 = 24 回，两条算不拢；取 3 秒（一分钟至多 19 回），两条都满足。
export const MIN_DWELL_MS = 3000;
export const YIELD_MS = 8000;

const toolish = (x) => !!x && (x.w === 'tool' || x.w === 'wait');
export const sameStep = (a, b) => !!a && !!b && a.k === b.k && a.t === b.t && a.w === b.w;

/**
 * 节奏。shown = { cur, since, pend, tool, toolAt, due }（上一次的返回值；null = 重新起算，来什么立刻显示什么）；
 * incoming = classifyStep 的结果（null = 这一轮还没有活动）；nowMs = 此刻。
 * 返回新的 shown：cur 是界面该显示的那一个；due > 0 表示到那一刻还得再调一次（有值在排队）。
 */
export function nextShown(shown, incoming, nowMs) {
  const now = Number(nowMs) || 0;
  // pend = 最后记下的那个值；tool = 它是想 / 写时，在它之前记下、还没显示过的那个工具活动（别让一句「在想」把它盖掉）
  const s = shown
    ? { cur: shown.cur || null, since: shown.since || 0, pend: shown.pend || null, tool: shown.tool || null, toolAt: shown.toolAt || 0, last: shown.last || null }
    : { cur: null, since: 0, pend: null, tool: null, toolAt: 0, last: null };
  if (incoming) {
    // 同一个值被重推（每次推送都带着当前这一步）不算新的工具活动
    if (toolish(incoming) && !sameStep(incoming, s.last)) s.toolAt = now;
    s.last = incoming;
    if (!s.cur) { s.cur = incoming; s.since = now; s.pend = null; s.tool = null; }
    else if (sameStep(incoming, s.cur)) { s.pend = null; s.tool = null; }
    else if (toolish(incoming)) { s.pend = incoming; s.tool = null; }
    else { if (toolish(s.pend)) s.tool = s.pend; s.pend = incoming; }
  }
  let due = 0;
  for (let i = 0; i < 2 && s.pend; i++) {
    // 想 / 写排在工具活动后面：工具活动静了 YIELD_MS 才让位；这期间先把排着的工具活动（如果有）换上去
    const soft = !toolish(s.pend) && toolish(s.cur) && now < s.toolAt + YIELD_MS;
    const cand = soft ? s.tool : s.pend;
    const at = s.since + MIN_DWELL_MS;
    if (cand && now >= at) {
      s.cur = cand; s.since = now; s.tool = null;
      if (!soft) s.pend = null;
      continue;   // 换过之后再看一眼还有没有在排的，好给出下一次的 due
    }
    due = cand ? at : Math.max(at, s.toolAt + YIELD_MS);
    break;
  }
  return { ...s, due };
}
