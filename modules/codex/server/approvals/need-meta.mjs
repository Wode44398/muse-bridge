// 在跑表 need 上的结构化对象（全 agent 协作前端落地方案 S3）：一张 Codex 卡（events.mjs 造的 perm_request / question 事件）
// → { obj?, tool? }。obj = 待批准的命令或路径原文（≤120 字，空白压成一个空格），tool = 工具名。纯函数。
//
// 从哪取：
//   命令审批（preview.kind 'command'）     obj = preview.command（去掉外壳包装）  tool = 'commandExecution'
//   改文件审批（'edit'）                   obj = 第一个文件的路径                tool = 'fileChange'
//   权限审批（'fields'）                   obj = 第一个要读写的路径（没有路径就不带） tool = 'permissions'
//   MCP 工具审批（'mcp'）                  obj = 参数里的命令 / 路径 / 地址（没有就不带） tool = 'mcp__<服务>__<工具>'
//   工具中枢自己问的（'tool'）             obj = 同上                            tool = '<命名空间>.<工具>'
//   提问卡（type 'question'）              不带 obj                               tool = 来源（request_user_input / mcp_form / mcp_url）
//
// 卡片登记在核心的 sessionQuestions 里（cards.mjs presentCard）：条目对象原样不动，结构化对象挂在一张以条目为键的 WeakMap 上，
// 卡收掉、条目没人引用了就跟着回收——条目本身的形状（别处会读、会序列化）不变。

import { shownCommand } from './events.mjs';

const MAX_OBJ = 120;
const oneLine = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const clip = (s) => { const v = oneLine(s); return v.length > MAX_OBJ ? v.slice(0, MAX_OBJ - 1) + '…' : v; };

// 参数行 [[键, 值], …] 里最能说明「要动什么」的那一个：命令优先，其次路径，再次地址
const ARG_KEYS = [/^(command|cmd|commandline)$/i, /^(path|file|file_?path|filename|dir|directory|target|targetfile|absolutepath)$/i, /^(url|uri|link|href)$/i];
function objOfFields(fields) {
  const rows = Array.isArray(fields) ? fields.filter((r) => Array.isArray(r) && typeof r[1] === 'string' && r[1].trim()) : [];
  for (const re of ARG_KEYS) {
    const hit = rows.find((r) => re.test(String(r[0] || '')));
    if (hit) return hit[1];
  }
  return '';
}

/** 一张卡的事件 → { obj?, tool? }（只带有值的字段）；认不出回 {}。 */
export function codexNeedMeta(ev) {
  if (!ev || typeof ev !== 'object') return {};
  const out = {};
  const put = (k, v) => { const s = clip(v); if (s) out[k] = s; };
  if (ev.type === 'question') {
    put('tool', ev.codex && ev.codex.source);
    return out;
  }
  const p = ev.preview && typeof ev.preview === 'object' ? ev.preview : {};
  switch (p.kind) {
    // 去掉 powershell -Command / sh -c 那层包装，只留真正要跑的那一句（同卡片标题、前端 displayCommand）
    case 'command': put('obj', shownCommand(p.command)); break;
    case 'edit': put('obj', Array.isArray(p.files) && p.files[0] ? p.files[0].path : ''); break;
    case 'fields': {
      const rows = Array.isArray(p.fields) ? p.fields : [];
      const hit = rows.find((r) => Array.isArray(r) && r[0] !== 'network' && typeof r[1] === 'string' && r[1].trim());
      // 多个路径是换行拼起来的：只取第一个
      if (hit) put('obj', String(hit[1]).split('\n')[0]);
      break;
    }
    case 'mcp': case 'tool': put('obj', objOfFields(p.fields)); break;
    default: break;
  }
  put('tool', ev.tool);
  return out;
}

const metaByEntry = new WeakMap();
/** 登记卡片时调：把这张卡的结构化对象挂到 sessionQuestions 的条目上（不改条目）。 */
export function noteCardNeed(entry, ev) {
  try { if (entry && typeof entry === 'object') metaByEntry.set(entry, codexNeedMeta(ev)); } catch {}
}
/** 协作驱动读：这个条目的 { obj?, tool? }，没登记过回 null。 */
export function cardNeedOf(entry) {
  try { return entry && typeof entry === 'object' ? metaByEntry.get(entry) || null : null; } catch { return null; }
}
