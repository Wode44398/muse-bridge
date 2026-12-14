// 协作在跑表的结构化活动与待处理对象（全 agent 协作前端落地方案 S2、S3）：Antigravity 的 ACP 工具调用（events.mjs normalizeToolCall
// 规整过的 { name, kind, title, args, locations, command }）→
//   agyStepMeta(tool) = { act, obj }：act ∈ shell | edit | read | search | view | plan | other；obj = 命令 / 文件名 / 检索词（不带动词，≤120 字）
//   agyNeedMeta(perm) = { obj?, tool? }：审批卡上要批的命令或路径原文（≤120 字）、工具名
// 纯函数；拿不准的归 other。
//
// 活动映射表（先认 bridge 的会话协作工具，再按工具名认几个 ACP kind 说不准的，最后按 kind）：
//   mcp_bridge_sessions action start（或原名 start_session）→ plan（obj = 标题）；send → plan（obj = 发给谁：只留派生时起的名字，
//     parent / 会话 id 这类内部写法不显示，核心 collab/step.mjs targetObj）；read → read（obj 同上）；list → read（obj 空）；
//     configure / stop（改一个会话的设置 / 停下它这一轮）→ plan（obj 同 send）；manage（管会话：op 缺省或 info 只是看 → read，
//     改名 / 归档 / 删除 / 答卡 → plan，obj 同 send）；dismiss 照旧（other）
//   mcp_bridge_call 的 op collab.board_set → plan（obj 空）；别的 bridge 操作照旧
//   agy 自带的 invoke_subagent / send_message（它自己的子代理）不是 bridge 的会话协作，照旧 other；agy 没有「装载 / 查找工具」这类内部动作
//   工具名 task_boundary / update_steps / update_focus / notify_user / finish → plan
//   工具名 search_web → search（obj = 检索词）；read_url_content → read（obj = 网址）
//   工具名 generate_image、kind browser → other
//   kind execute                      → shell（obj = 命令行）
//   kind edit / delete / move         → edit（obj = 文件名）
//   kind read                         → 图片 / 音视频文件 view，其余 read（obj = 文件名，列目录取目录名）
//   kind search                       → search（obj = 检索词，没有就取搜索的目录名）
//   kind fetch                        → read（obj = 网址）
//   kind think / switch_mode          → plan
//   其余（other、子代理、bridge 自己的工具…）→ other（obj = 工具名）

import path from 'node:path';
import { memberToolName, expandFamilyCall } from './mcp/catalog.mjs';
import { targetObj } from '@bridge/core/collab/step.mjs';

const MAX_OBJ = 120;
const oneLine = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const clip = (s) => { const v = oneLine(s); return v.length > MAX_OBJ ? v.slice(0, MAX_OBJ - 1) + '…' : v; };
// Windows / POSIX 两种分隔符、file:// 写法都认
const baseName = (p) => { const v = oneLine(p).replace(/^file:\/\/\/?/i, '').replace(/[\\/]+$/, ''); return v ? path.win32.basename(v) : ''; };

const PLAN_NAMES = new Set(['task_boundary', 'update_steps', 'update_focus', 'notify_user', 'finish']);
const MEDIA_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|tiff?|heic|avif|mp4|mov|webm|mkv|avi|mp3|wav|m4a|ogg|flac)$/i;
// 和 guard/policy.mjs 的 PATH_KEYS / COMMAND_KEYS 同一批参数名（不含 cwd：那是在哪跑，不是动的对象）
const PATH_KEY = /^(?:path|absolutepath|targetfile|file_?path|directory(?:path)?|dir|searchdirectory|searchpath)$/i;
const COMMAND_KEYS = ['CommandLine', 'command', 'Command', 'Input', 'input'];
const QUERY_KEYS = ['Query', 'query', 'Pattern', 'pattern'];
const URL_KEY = /^(?:url|uri)$/i;

const argsOf = (t) => (t && t.args && typeof t.args === 'object' ? t.args : {});
const pick = (a, keys) => { for (const k of keys) { const v = a[k]; if (typeof v === 'string' && v.trim()) return v; } return ''; };
const pickRe = (a, re) => { for (const [k, v] of Object.entries(a)) if (re.test(k) && typeof v === 'string' && v.trim()) return v; return ''; };
function pathOf(t) {
  const loc = Array.isArray(t.locations) ? t.locations.find((l) => l && typeof l.path === 'string' && l.path.trim()) : null;
  return loc ? loc.path : pickRe(argsOf(t), PATH_KEY);
}
const commandOf = (t) => (typeof t.command === 'string' && t.command.trim() ? t.command : pick(argsOf(t), COMMAND_KEYS));

// bridge 自己的工具：mcp_bridge_<工具>（agy 给同名不同配置的另起 mcp_bridge_<8 位十六进制>_<工具>，同 presence.mjs 一并认）
const BRIDGE_TOOL_RE = /^mcp_bridge_(?:[0-9a-f]{8}_)?([a-z0-9_]+)$/;
// 会话协作类：合并工具 sessions(action) 或没合并时的原名（mcp/catalog.mjs），bridge 操作 call 的 collab.board_set。认不出回 null
function bridgeSessionAct(name, a) {
  const m = BRIDGE_TOOL_RE.exec(name);
  if (!m) return null;
  const member = memberToolName(m[1], a);
  switch (member) {
    case 'start_session': return { act: 'plan', obj: clip(a.title) };
    case 'send_message': return { act: 'plan', obj: targetObj(a.to) };
    case 'read_session': return { act: 'read', obj: targetObj(a.to) };
    case 'configure_session': case 'stop_session': return { act: 'plan', obj: targetObj(a.to) };
    case 'manage_session': {
      // 合并工具里 manage 自己的 action 写作 op（catalog.mjs renames），展开后换回原名
      const op = String((expandFamilyCall(m[1], a)?.args || a).action ?? '').trim().toLowerCase();
      return { act: !op || op === 'info' ? 'read' : 'plan', obj: targetObj(a.to) };
    }
    case 'list_sessions': return { act: 'read', obj: '' };
    case 'call': return a.op === 'collab.board_set' ? { act: 'plan', obj: '' } : null;
    default: return null;
  }
}

/** 一个 agy 工具调用 → { act, obj }；不是对象回 null。 */
export function agyStepMeta(t) {
  if (!t || typeof t !== 'object') return null;
  const name = String(t.name || '').toLowerCase();
  const a = argsOf(t);
  const sess = bridgeSessionAct(name, a);
  if (sess) return sess;
  if (PLAN_NAMES.has(name)) return { act: 'plan', obj: '' };
  if (name === 'search_web') return { act: 'search', obj: clip(pick(a, QUERY_KEYS)) };
  if (name === 'read_url_content') return { act: 'read', obj: clip(pickRe(a, URL_KEY)) };
  if (name === 'generate_image') return { act: 'other', obj: clip(t.name) };
  switch (t.kind) {
    case 'execute': return { act: 'shell', obj: clip(commandOf(t)) };
    case 'edit': case 'delete': case 'move': return { act: 'edit', obj: clip(baseName(pathOf(t))) };
    case 'read': {
      const p = pathOf(t);
      return { act: MEDIA_RE.test(oneLine(p)) ? 'view' : 'read', obj: clip(baseName(p)) };
    }
    case 'search': return { act: 'search', obj: clip(pick(a, QUERY_KEYS) || baseName(pathOf(t))) };
    case 'fetch': return { act: 'read', obj: clip(pickRe(a, URL_KEY)) };
    case 'think': case 'switch_mode': return { act: 'plan', obj: '' };
    default: return { act: 'other', obj: clip(t.name) };
  }
}

/**
 * 一张审批卡（agy 的 session/request_permission，toolCall 已规整）→ { obj?, tool? }（只带有值的）。
 * obj：命令优先（execute 类、或参数里有命令行），其次路径原文，再次网址。
 */
export function agyNeedMeta(perm) {
  const tc = perm && perm.toolCall && typeof perm.toolCall === 'object' ? perm.toolCall : null;
  if (!tc) return {};
  const out = {};
  const obj = clip(commandOf(tc) || pathOf(tc) || pickRe(argsOf(tc), URL_KEY));
  if (obj) out.obj = obj;
  const tool = clip(tc.name);
  if (tool) out.tool = tool;
  return out;
}
