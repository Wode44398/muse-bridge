// 自动模式拦下的动作，用户事后点「允许一次 / 始终允许」（CLI 2.1.347 终端里 Claude 因为被拦而停下时的
// ctrl+x o / ctrl+x y，bridge 版放在被拦的那条工具行上）。
//
// 流程：前端 POST /api/claude/denied/allow（routes/claude-denied.mjs）→ 这里登记一张【一次性通行证】，「始终允许」
// 另把精确规则写进会话工作目录的 .claude/settings.local.json → 前端随后替用户发一条「已允许，请重新执行」的消息
//（真人点的，origin human；自动模式的安全检查据此认作用户授权）→ Claude 重试同一个调用时，PreToolUse 钩子认出
// 通行证、回 allow 并销掉。钩子放行不成（CLI 对宿主钩子的放行另有规矩）也不要紧：那条用户消息本身就是授权，
// 「始终允许」写下的精确规则在自动模式下照样算数（2.1.326 起只有宽泛规则交给安全检查）。
// 通行证按 账号|会话 分开、10 分钟过期、只认同一工具 + 同一命令 / 路径 / 地址。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const TTL_MS = 10 * 60_000;
const MAX_PER_SESSION = 20;
const passes = new Map();   // key|sid -> [{ tool, match, exp }]

const stable = (v) => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
};

/** 同一个调用的认法：命令 / 路径 / 地址；别的工具比整份入参（键排序后）。 */
export function matchKeyOf(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  if (tool === 'Bash' || tool === 'PowerShell') return String(i.command || '').trim();
  if (typeof i.file_path === 'string') return i.file_path;
  if (typeof i.notebook_path === 'string') return i.notebook_path;
  if (typeof i.url === 'string') return i.url;
  return stable(i);
}

function prune(list, now) { return list.filter((p) => p.exp > now); }

export function grantPass(key, sid, tool, input, now = Date.now()) {
  if (!key || !sid || !tool) return false;
  const k = key + '|' + sid;
  const list = prune(passes.get(k) || [], now);
  list.push({ tool: String(tool), match: matchKeyOf(tool, input), exp: now + TTL_MS });
  passes.set(k, list.slice(-MAX_PER_SESSION));
  return true;
}

/** 有对得上的通行证就销掉并返回 true。 */
export function takePass(key, sid, tool, input, now = Date.now()) {
  if (!key || !sid) return false;
  const k = key + '|' + sid;
  const list = prune(passes.get(k) || [], now);
  const m = matchKeyOf(tool, input);
  const i = list.findIndex((p) => p.tool === tool && p.match === m);
  if (i < 0) { if (list.length) passes.set(k, list); else passes.delete(k); return false; }
  list.splice(i, 1);
  if (list.length) passes.set(k, list); else passes.delete(k);
  return true;
}

/**
 * 「始终允许」写的规则：只给能写成精确规则的几类——命令（整条命令原样）、网页抓取（按域名）、MCP 工具（整个工具）。
 * 别的工具（改文件等）只能「允许一次」：按路径写规则在自动模式下意义不大，按工具写又太宽。
 */
export function ruleFor(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(i.command || '').trim();
    // 多行命令、带右括号的写不成可靠的规则（规则语法按括号收尾）；带 * 的会被当成通配、放宽成一类命令，也不写
    if (!cmd || cmd.length > 1000 || /[\r\n]/.test(cmd) || cmd.includes(')') || cmd.includes('*')) return null;
    return `${tool}(${cmd})`;
  }
  if (tool === 'WebFetch') {
    try { const h = new URL(String(i.url || '')).hostname; return h ? `WebFetch(domain:${h})` : null; } catch { return null; }
  }
  if (typeof tool === 'string' && /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/.test(tool)) return tool;
  return null;
}

/** 把一条 allow 规则并进 <cwd>/.claude/settings.local.json（已有就不重复）。文件坏了不覆盖，抛错。 */
export function addLocalAllowRule(cwd, rule) {
  const dir = path.join(cwd, '.claude');
  const file = path.join(dir, 'settings.local.json');
  let doc = {};
  if (existsSync(file)) {
    const raw = readFileSync(file, 'utf8').replace(/^﻿/, '');
    doc = raw.trim() ? JSON.parse(raw) : {};
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('settings.local.json is not an object');
  }
  const perms = doc.permissions && typeof doc.permissions === 'object' ? doc.permissions : (doc.permissions = {});
  const allow = Array.isArray(perms.allow) ? perms.allow : (perms.allow = []);
  if (allow.includes(rule)) return { file, added: false };
  allow.push(rule);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  return { file, added: true };
}

/** PreToolUse 钩子：这个会话有对得上的通行证就放行（并销掉）；没有就不表态。 */
export function makeDeniedPassHook({ key, sid }) {
  return async (input) => {
    try {
      if (!input || input.hook_event_name !== 'PreToolUse') return {};
      const s = typeof sid === 'function' ? sid() : sid;
      if (!takePass(key, s, input.tool_name, input.tool_input)) return {};
      console.log('[claude] denied-pass: user-allowed retry of', input.tool_name);
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'The user allowed this action after auto mode blocked it.' } };
    } catch { return {}; }
  };
}
