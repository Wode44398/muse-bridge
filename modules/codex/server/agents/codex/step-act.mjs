// 在跑表「最近一步」的结构化活动（全 agent 协作前端落地方案 S2）：一个 Codex 工具条目（runtime/turn.mjs toolEvent 的形状）
// → { act, obj }。act ∈ shell | edit | read | search | view | plan | other；obj = 命令 / 文件名 / 检索词（不带动词，≤120 字）。
// 纯函数，只看条目本身；拿不准的归 other。经 collab/step.mjs recordStep 的第五个参数记到 gen.collabStep 上。
//
// 映射表：
//   command        Codex 自己解析好的 commandActions 全是读 / 列目录 / 搜索时：有搜索 → search（obj = 检索词，没有就取路径），
//                  否则 → read（obj = 文件名，列目录取目录名）；其余（含 unknown、混着写操作的）→ shell（obj = 整条命令：去掉
//                  powershell -Command / sh -c 那层包装，空白压成一个空格）
//   file_change    → edit（obj = 第一个文件的文件名）
//   web_search     → search（obj = 检索词）
//   todo           → plan
//   image_view     → view（obj = 图片文件名）
//   mcp            → other（obj = 服务.工具）
//   bridge_tool    会话协作（命名空间 bridge_sessions）：start_session → plan（obj = 标题）；send_message → plan（obj = 发给谁：只留
//                  派生时起的名字，parent / 会话 id 这类内部写法不显示，核心 collab/step.mjs targetObj）；
//                  read_session → read（obj 同上）；list_sessions → read（obj 空）；configure_session / stop_session → plan
//                  （obj 同 send_message）；manage_session → 看信息（action 缺省或 info）read、其余 plan（obj 同上）；dismiss_task 照旧 other。
//                  外部子智能体（bridge_agents）→ plan（obj = 名字）；bridge.call 的 op collab.board_set → plan（obj 空）；其余 bridge 工具 / 操作 → other（obj = 工具名）
//   dynamic_tool   → other（obj = 工具名）
//   （Codex 没有「装载 / 查找工具」这类内部动作的条目，不用排除）
//   collab_agent / subagent / image_generation / review / compaction / 其余 → other

import path from 'node:path';
import { shownCommand } from '../../approvals/events.mjs';
import { targetObj } from '@bridge/core/collab/step.mjs';

export const STEP_ACTS = Object.freeze(['shell', 'edit', 'read', 'search', 'view', 'plan', 'other']);
const MAX_OBJ = 120;

const oneLine = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const clip = (s) => { const v = oneLine(s); return v.length > MAX_OBJ ? v.slice(0, MAX_OBJ - 1) + '…' : v; };
// Windows / POSIX 两种分隔符都认（Codex 在哪台机器上跑都可能报另一种写法）
const baseName = (p) => { const v = oneLine(p).replace(/[\\/]+$/, ''); return v ? path.win32.basename(v) : ''; };

const EXPLORE = new Set(['read', 'listFiles', 'search']);

function commandAct(t) {
  const acts = Array.isArray(t.commandActions) ? t.commandActions.filter((a) => a && typeof a === 'object') : [];
  if (acts.length && acts.every((a) => EXPLORE.has(a.type))) {
    const s = acts.find((a) => a.type === 'search');
    if (s) return { act: 'search', obj: clip(s.query || s.path || '') };
    const a = acts[0];
    return { act: 'read', obj: clip(a.type === 'read' ? (a.name || baseName(a.path)) : (baseName(a.path) || a.path || '')) };
  }
  return { act: 'shell', obj: clip(shownCommand(t.command)) };
}

// 会话协作类的 bridge 工具（命名空间 bridge_sessions，tools/groups/sessions.mjs）与 bridge.call 的 collab.board_set：
// 开会话 / 发消息 → plan（obj = 标题 / 目标原样），读会话 / 列会话 → read（obj = 目标或空），改看板 → plan。认不出回 null。
function bridgeToolAct(t) {
  const a = t.args && typeof t.args === 'object' ? t.args : {};
  if (t.namespace === 'bridge_sessions') {
    switch (t.tool) {
      case 'start_session': return { act: 'plan', obj: clip(a.title) };
      case 'send_message':
      case 'configure_session':
      case 'stop_session': return { act: 'plan', obj: targetObj(a.to) };
      case 'read_session': return { act: 'read', obj: targetObj(a.to) };
      case 'manage_session': return { act: String(a.action ?? '').trim() && String(a.action).trim() !== 'info' ? 'plan' : 'read', obj: targetObj(a.to) };
      case 'list_sessions': return { act: 'read', obj: '' };
      default: return null;
    }
  }
  if (t.namespace === 'bridge_agents') return { act: 'plan', obj: clip(a.task_name) };
  if (t.namespace === 'bridge' && t.tool === 'call' && a.op === 'collab.board_set') return { act: 'plan', obj: '' };
  return null;
}

/** 一个 Codex 工具条目 → { act, obj }；不是对象回 null。 */
export function codexStepMeta(t) {
  if (!t || typeof t !== 'object') return null;
  switch (t.kind) {
    case 'command': return commandAct(t);
    case 'file_change': { const c = Array.isArray(t.changes) ? t.changes[0] : null; return { act: 'edit', obj: clip(baseName(c && c.path)) }; }
    case 'web_search': return { act: 'search', obj: clip(t.query) };
    case 'todo': return { act: 'plan', obj: '' };
    case 'image_view': return { act: 'view', obj: clip(baseName(t.path)) };
    case 'mcp': return { act: 'other', obj: clip([t.server, t.tool].filter(Boolean).join('.')) };
    case 'bridge_tool': return bridgeToolAct(t) || { act: 'other', obj: clip(t.tool || t.name || '') };
    case 'dynamic_tool': return { act: 'other', obj: clip(t.tool || t.name || '') };
    default: return { act: 'other', obj: '' };
  }
}
