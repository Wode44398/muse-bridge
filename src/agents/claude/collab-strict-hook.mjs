// 工作组的严格模式（只派活不动手；协作第 4 期，设计文档第 6 节 Claude 那一行、第 7.4 节）：Claude 规划者的 PreToolUse 钩子。
//
// 挂法（options.mjs）：只在会话在协作空间里（协作说明非空，plan.collabOn）时挂——条件和协作说明相同，协作空间一开一关本来就让
// 会话冷起，挂不挂这个钩子不额外引起冷起；协作空间外不挂，钩子表和以前逐字相同。
// 钩子在权限模式之前跑：绕过权限档也拦（项目对话的只读 Bash 钩子就是这么拦的）。
//
// 每次调用现查 strictFor（collab/groups/strict.mjs，只查索引）：严格开关是用户在组上随时拨的，开了之后下一次工具调用就按严格判。
//   · 不是严格 → 放行（{ continue: true }，后面照常走权限审批）；
//   · 严格 → strictVerdict 判：放行的照常走（只读 Bash 由组模块补上 --no-optional-locks，经 updatedInput 传回、同项目对话的只读钩子
//     一样直接放行）；拒的回 deny，理由是 strictDenyText(组号) + 这一次为什么不行。子 agent（Task / Agent）不在放行表里，一并拒——
//     不然规划者能借 worker 动手；已经在跑的子 agent 的工具调用（带 agent_id）同样按严格判。
//   · 计划模式的进出（EnterPlanMode / ExitPlanMode）不算动手，严格时也放行（不然开着计划模式的规划者出不来）。
//
// project = 这是项目对话（CLI 协调者模式）：它的工具本来就被协调者白名单硬裁过（看、问、派活），Bash 另有只读钩子，worker 是它
// 本来就有的帮手。所以这里对它只管白名单里新补的 mcp__bridge__call（第 7.4 节）：按操作过滤——读的、chat.send、chat.stop、
// collab.board_set 放，其余拒。项目对话在协作空间里天然是严格的规划者，还没派过活（还不是规划者）时也照这个口径拦。
//
// 判断不了（12-06 改，第 4 期审查：原来出错一律放行）：钩子自己出错、strictFor 抛错、或 strictFor 回了「不确定」的标记时，
// 读类工具照放（交给后面的权限审批，不替它直接放行），写类 / 执行类 / 起子 agent 的一律拒，理由是 UNSURE_TEXT——
// 宁可这一次不做，也不让严格模式的规划者在判断坏掉的时候动手。明确不严格的正常路径仍然什么都不改（{ continue: true }）。
// 「不确定」的标记由组模块给（strictFor 在自己出错时回）；字段名对上 unsure / uncertain / unknown / error 任一为真就算，
// 没有这个标记时按它原来的返回处理——两边谁先合进来都不出错。

import { strictFor, strictVerdict, strictDenyText, STRICT_ALLOW } from '../../collab/groups/strict.mjs';
import { getOp } from '../../agent-api/registry.mjs';
import { readonlyCommandVerdict, PATCHED_NOTE } from '../../runtime/readonly-shell.mjs';

const PASS = Object.freeze({ continue: true });
const PLAN_TOOLS = new Set(['EnterPlanMode', 'ExitPlanMode']);
const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
export const UNSURE_TEXT = '判断不了这个会话是不是严格模式的规划者，稳妥起见这一次不执行（只读的查看照常）。稍后再试，或者告诉用户。';

// 判断不了时照放的「读类」：看文件 / 搜索 / 看网页 / 问用户 / 记待办 / 查手册、会话工具里只看不派的、读类 bridge 操作、只读的 git / gh 查询。
// 其余（写文件、跑命令、起子 agent、开会话、发消息、写类 bridge 操作、MCP 的动手工具……）一律算写类 / 执行类
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'mcp__search__web_search', 'ToolSearch', 'AskUserQuestion', 'TodoWrite', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'mcp__bridge__manual', 'EnterPlanMode', 'ExitPlanMode', 'mcp__sessions__list_sessions', 'mcp__sessions__read_session']);
const unsureOf = (st) => !!(st && (st.unsure || st.uncertain || st.unknown || st.error));
function readOnlyCall(name, input, opAccess) {
  if (READ_TOOLS.has(name)) return true;
  const ti = input && typeof input === 'object' ? input : {};
  if (name === 'mcp__bridge__call') {
    try { return String((opAccess ? opAccess(String(ti.op || '')) : getOp(String(ti.op || ''))?.access) || '') === 'read'; } catch { return false; }
  }
  if (name === 'Bash') { try { return readonlyCommandVerdict(ti.command).ok === true; } catch { return false; } }
  return false;
}
// 判断不了时：读类交给后面照常走（不替它放行），其余拒
function unsureVerdict(name, input, opAccess) {
  try { return readOnlyCall(name, input, opAccess) ? PASS : deny(UNSURE_TEXT); } catch { return deny(UNSURE_TEXT); }
}

/**
 * PreToolUse 钩子。ctx = 这一轮的身份；getGen() = 眼下这一轮的 gen（拿会话 id：钩子入参没带时用它）；
 * project = 项目对话（只按操作过滤 mcp__bridge__call，见文件头）；opAccess = bridge 操作的读写（测试用，缺省查操作登记表）；
 * strictOf = 判严格的函数（测试用，缺省 strictFor）。
 */
export function makeCollabStrictHook({ ctx, getGen, project = false, opAccess, strictOf = strictFor } = {}) {
  return async (input) => {
    let name = '';
    try { name = input && typeof input.tool_name === 'string' ? input.tool_name : ''; } catch { name = ''; }
    try {
      if (!name) return PASS;
      if (project && name !== STRICT_ALLOW.bridgeCall) return PASS;
      if (!project && PLAN_TOOLS.has(name)) return PASS;
      let sid = '', sidLost = false;
      try { sid = (input && input.session_id) || (getGen && getGen()?.sessionId) || ''; } catch { sid = (input && input.session_id) || ''; sidLost = !sid; }
      let st;
      try { st = sidLost ? { strict: false, group: null, unsure: true } : sid ? strictOf(ctx, 'claude', sid) : { strict: false, group: null }; }
      catch (e) { console.warn('[collab] 判严格模式出错，这一次按判断不了处理：', (e && e.message) || e); st = { strict: false, group: null, unsure: true }; }
      if (unsureOf(st) && !st.strict) return unsureVerdict(name, input && input.tool_input, opAccess);
      if (!project && !st.strict) return PASS;
      const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
      const v = strictVerdict('claude', name, ti, opAccess ? { opAccess } : {});
      if (!v.allow) return deny(strictDenyText(st.group || '') + (v.reason ? `（这一次：${v.reason}）` : ''));
      if (name === STRICT_ALLOW.shell && v.command) {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: /^git(\s|$)/.test(v.command) ? `严格模式下的只读查询（${PATCHED_NOTE}）` : '严格模式下的只读查询', updatedInput: { ...ti, command: v.command, run_in_background: false } } };
      }
      return PASS;
    } catch (e) {
      console.warn('[collab] 严格模式钩子出错，这一次按判断不了处理：', (e && e.message) || e);
      let ti = null;
      try { ti = input && input.tool_input; } catch { ti = null; }
      return name ? unsureVerdict(name, ti, opAccess) : PASS;
    }
  };
}
