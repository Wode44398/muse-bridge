// 严格模式（只派活不动手，协作第 4 期，设计文档第 6 节；本期只做 Claude 规划者，见第 14 节第 1 条）。
//
//   strictFor(ctx, agent, sid)          这个会话此刻是不是开着严格模式的规划者：{ strict, group }（只查索引，O(1)）
//   STRICT_ALLOW                        放行的范围（Claude 的工具名）
//   strictVerdict(agent, tool, input, { opAccess })   一次工具调用放不放：{ allow: true } | { allow: false, reason }
//   strictDenyText(groupId)             拒绝时给模型看的话
// Claude 的项目对话（CLI 协调者模式）做规划者时天然严格（kind:'project'）。别家本期没有拦法：strictVerdict 对别家一律放行
// 并带 unsupported: true（lifecycle 不让别家规划者开严格，所以正常走不到）。

import { getOp } from '../../agent-api/registry.mjs';
import { readonlyCommandVerdict } from '../../runtime/readonly-shell.mjs';
import { groupOfSession, groupsIndexError, idForPlanner } from './derive.mjs';
import { tryRecordsRaw } from './store.mjs';
import { spaceFor } from '../spaces.mjs';
import { samePath } from '../paths.mjs';
import { isProjectPlanner } from './project.mjs';

// 原则：严格模式的规划者能「看、问、派活、沟通」，不能自己动手。下面每一类就是这四样；没列到的一律拒
//（CLI 自带的 SendMessage、Task / Agent / Workflow 这类会起 worker 的、以及认不出的工具）。
export const STRICT_ALLOW = Object.freeze({
  tools: Object.freeze([
    // 看
    'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'ToolSearch', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'mcp__bridge__manual',
    'ListAgents', 'mcp__pr__get_status', 'mcp__device__inspect',
    // 统一搜索（模型中心 › 搜索资源设成外置 MCP 时，原生 WebSearch 被禁用、改由它搜；只读）
    'mcp__search__web_search',
    // 问、记待办、进出计划模式（只是换模式）、加载技能说明（技能里真要动手的调用仍然逐个过这张表）
    'AskUserQuestion', 'TodoWrite', 'EnterPlanMode', 'ExitPlanMode', 'Skill',
    // 后台任务的收尾与读输出（新旧两套名字）
    'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'KillBash',
    // 新式任务清单（记待办的另一套名字，不起 worker）
    'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet',
  ]),
  // 派活与沟通（bridge 的会话工具）、图表、项目记忆（协调者本来就有）
  prefixes: Object.freeze(['mcp__sessions__', 'mcp__visualize__', 'mcp__project__']),
  shell: 'Bash',                         // 只放行只读的 git / gh 查询（runtime/readonly-shell.mjs）
  bridgeCall: 'mcp__bridge__call',       // bridge 操作：access 为 read 的，加上 bridgeOps 这几个写操作
  bridgeOps: Object.freeze(['chat.send', 'chat.stop', 'collab.board_set', 'collab.release_wait', 'collab.group_pause', 'collab.group_resume', 'collab.group_add', 'collab.group_remove']),
  // 按入参里的 action 判的共享工具：只读的动作放，会操作 / 改东西的、认不出的拒。动作名照各工具的定义：
  // 浏览器 runtime/browser-actions.mjs 的 BROWSER_ACTIONS，终端 mcp/terminal-tools.mjs，工作区 mcp/workspace-tools.mjs
  byAction: Object.freeze({
    // 截图、读页面、找元素、读正文、看 console / network、列标签页、等页面出现某段字；batch 要每一步都在这里面、且都不带 tab。
    // 不放：navigate / back / forward / reload / click / type / key / scroll / hover / long_press / drag / pinch / eval /
    // resize / tab_new / tab_select / tab_close / close / upload / set_value
    mcp__browser__browser: Object.freeze(['read_page', 'screenshot', 'console', 'network', 'tabs', 'find', 'page_text', 'wait_for']),
    // 看状态、读屏、等屏幕出现某段字。不放：run / write / keys / resize（接管尺寸）/ restart
    mcp__terminal__terminal: Object.freeze(['status', 'read', 'wait']),
    // 看用户此刻在看什么、截用户的画面、取未保存的草稿，把一个文件弹到用户眼前（preview：给用户看成果，属于沟通）。不放：move（改路径）、goto / refresh（替用户翻界面）
    mcp__workspace__workspace: Object.freeze(['view', 'screenshot', 'draft', 'preview']),
  }),
});
const ALLOW_TOOLS = new Set(STRICT_ALLOW.tools);
const BY_ACTION = new Map(Object.entries(STRICT_ALLOW.byAction).map(([k, v]) => [k, new Set(v)]));
const ALLOW_OPS = new Set(STRICT_ALLOW.bridgeOps);

/**
 * 这个会话此刻是不是开着严格模式的规划者：{ strict: boolean, group: id | null }。
 * 判不出来（推导出错、这里出错）时多带 unsure: true（strict 为 false）——怎么处置由调用方（严格钩子）定，这里不替它放行或拒。
 */
// 严不严格只取决于组记录（复核：推导出错时不能把整个账号协作空间里的会话都判成「不确定」）：
//   · 记录里 strict 为真、没归档、planner 就是这个会话、记录所在的协作空间还开着 → 严格，组号取记录的；
//     归档的组不再约束它的规划者（目标收尾了；归档只有用户能做，会话自己归不了档。复核：归档后仍判严格，
//     而这个组已经不在缺省列表里，用户找不到去哪关）；
//   · Claude 项目对话（天然严格）：它是协作空间里某个组的规划者才算（空间外的项目对话不成组）；推导出错时按严格算，宁严勿松；
//   · 其余不严格。只有连组记录都读不了时才回 unsure。
export function strictFor(ctx, agent, sid) {
  const a = agent || 'claude';
  try {
    const recs = tryRecordsRaw(ctx);
    if (recs === null) return { strict: false, group: null, unsure: true };
    const mine = recs.filter((r) => r.planner && r.planner.sid === sid && (r.planner.agent || 'claude') === a);
    const open = (r) => { const sp = r.space ? spaceFor(ctx, r.space) : null; return !!sp && samePath(sp.path, r.space); };
    const hit = mine.find((r) => r.strict && !r.archived && open(r));
    if (hit) return { strict: true, group: hit.id };
    const rec = mine.find((r) => !r.archived) || mine[0] || null;
    const broken = groupsIndexError(ctx);
    const me = broken ? null : groupOfSession(ctx, a, sid);
    const planner = me && me.role === 'planner' ? me : null;
    if (isProjectPlanner(ctx, a, sid)) {
      if (planner) return { strict: true, group: planner.id };
      if (broken) return { strict: true, group: rec ? rec.id : idForPlanner(ctx, a, sid) };
    }
    return { strict: false, group: planner ? planner.id : null };
  } catch (e) { console.warn('[collab] 判严格模式出错（回不确定）：', e?.message || e); return { strict: false, group: null, unsure: true }; }
}

export function strictDenyText(groupId = '') {
  return `严格模式：你是工作组${groupId ? ' ' + groupId + ' ' : ''}的规划者，只派活不动手。要改文件、跑命令就派给组员（start_session / send_message），或者告诉用户请他关掉严格模式。`;
}

// 按动作判的共享工具：action 在只读表里才放。浏览器的 batch 要每一步都是只读的；浏览器动作带 tab 会先把那个标签切到前台
//（改了用户看着的那个共享浏览器），也拒
function actionVerdict(name, ti) {
  const ok = BY_ACTION.get(name);
  const act = String(ti.action || '');
  const deny = (a) => ({ allow: false, reason: `${name} 的动作 ${a || '（没写）'} 会操作或改东西` });
  const hasTab = (x) => !!x && x.tab !== undefined && x.tab !== null;
  if (name === 'mcp__browser__browser') {
    if (act === 'batch') {
      const steps = Array.isArray(ti.actions) ? ti.actions : [];
      if (!steps.length) return deny('batch（没有步骤）');
      for (const st of steps) {
        const a = String((st && st.action) || '');
        if (!ok.has(a)) return deny(`${a || '（没写）'}（batch 里）`);
        if (hasTab(st)) return deny(`${a}（batch 里带 tab，会切换前台标签）`);
      }
      return { allow: true };
    }
    if (hasTab(ti)) return deny(`${act}（带 tab，会切换前台标签）`);
  }
  return ok.has(act) ? { allow: true } : deny(act);
}

// bridge 操作的读写：默认查操作登记表（agent-api/registry.mjs getOp）；调用方可以自己给（测试 / 钩子里另有来源时）
function defaultOpAccess(name) { try { return getOp(String(name || ''))?.access || ''; } catch { return ''; } }

/**
 * 一次工具调用在严格模式下放不放（只判工具本身，不看这个会话是不是严格——那是 strictFor 的事）。
 * agent 不是 claude：{ allow: true, unsupported: true }。
 * opts.opAccess(name) → 'read' | 'write' | ''：bridge 操作的读写（缺省查登记表）。
 */
export function strictVerdict(agent, tool, input = {}, { opAccess = defaultOpAccess } = {}) {
  if ((agent || 'claude') !== 'claude') return { allow: true, unsupported: true };
  const name = String(tool || '');
  if (ALLOW_TOOLS.has(name) || STRICT_ALLOW.prefixes.some((p) => name.startsWith(p))) return { allow: true };
  const ti = input && typeof input === 'object' ? input : {};
  if (name === STRICT_ALLOW.shell) {
    let v = null;
    try { v = readonlyCommandVerdict(ti.command); } catch { v = { ok: false, reason: '认不出这条命令' }; }
    return v && v.ok ? { allow: true, command: v.command } : { allow: false, reason: `只读的 git / gh 查询以外的命令不能跑（${(v && v.reason) || '认不出'}）` };
  }
  if (BY_ACTION.has(name)) return actionVerdict(name, ti);
  if (name === STRICT_ALLOW.bridgeCall) {
    const op = String(ti.op || '');
    if (ALLOW_OPS.has(op)) return { allow: true };
    let acc = '';
    try { acc = String(opAccess(op) || ''); } catch { acc = ''; }
    return acc === 'read' ? { allow: true } : { allow: false, reason: `Bridge 操作 ${op || '（未指定）'} 为写操作，严格模式下不允许执行` };
  }
  return { allow: false, reason: `${name || '这个工具'} 是动手的工具` };
}
