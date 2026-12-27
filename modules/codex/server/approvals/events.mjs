// Codex 服务端请求 → 卡片事件（perm_request / question）。字段对齐 Claude 页的同名事件（方案第十五节），
// Codex 独有的放在 codex:{…} 里。只管画卡，不管等与回：那在 cards.mjs / replies.mjs。

import { clip } from '@bridge/core/runtime/tool-summary.mjs';

// 审批要看全才批得了，给得比工具行宽；diff 另给一档，长补丁截在这里比卡片里整段渲染要稳
const PREVIEW = 6000;
const DIFF = 20_000;
const VALUE = 1500;

const s = (v, n = PREVIEW) => (typeof v === 'string' ? clip(v, n) : '');

// Codex 给的命令是整条 argv 拼起来的（Windows 上带着 "C:\…\powershell.exe" -Command '…' 那层包装、路径反斜杠还是双写的）。
// 通知、卡片标题这类给人看的地方只留真正要跑的那一句；和前端 lib/codex/turns.js 的 displayCommand 同一套规则。
const SHELL_WRAP = [
  /^\s*"?[^"\s]*?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+|OutputFormat\s+\S+)\s+)*-(?:Command|c)\s+([\s\S]+)$/i,
  /^\s*"?(?:\/usr)?(?:\/bin\/)?(?:ba|z)?sh"?\s+-l?c\s+([\s\S]+)$/i,
  /^\s*"?[^"\s]*?cmd(?:\.exe)?"?\s+\/[cC]\s+([\s\S]+)$/,
];
const unquote = (v) => {
  const t = v.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.at(-1) === '"') || (t[0] === "'" && t.at(-1) === "'"))) {
    const inner = t.slice(1, -1);
    return t[0] === "'" ? inner.replace(/'\''/g, "'").replace(/''/g, "'") : inner.replace(/\\"/g, '"').replace(/`"/g, '"');
  }
  return t;
};
export function shownCommand(cmd) {
  let v = Array.isArray(cmd) ? cmd.join(' ') : String(cmd ?? '');
  for (let i = 0; i < 2; i++) {
    const re = SHELL_WRAP.find((r) => r.test(v));
    if (!re) break;
    v = unquote(re.exec(v)[1]);
  }
  return v.trim();
}
const shown = (v) => (typeof v === 'string' ? clip(v, VALUE) : clip(JSON.stringify(v ?? null), VALUE));

/** 卡片上的键值行（Claude 页 preview.kind:'fields' 同形）。 */
export function fieldRows(obj, limit = 20) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj).slice(0, limit).map(([k, v]) => [clip(k, 80), shown(v)]);
}

function permEvent({ qid, sessionId, method, requestId, params, tool, title, description = '', preview, reason = '', canAlways, mcp = null, codex = {} }) {
  return {
    type: 'perm_request', qid, sessionId: sessionId || null, toolUseId: String(params?.itemId || ''),
    tool, displayName: '', title: clip(title, 400), description: clip(description, 600),
    preview, blockedPath: '', reason: clip(reason || '', 600), reasonType: '',
    agentId: null, mcp,
    // Codex 的「本会话都允许」只在这个进程里记，不落盘：范围一律是会话级
    canAlways: !!canAlways, always: { items: [], persistent: false },
    defaultToNo: false, planMode: false, canAuto: false, at: Date.now(),
    codex: { method, requestId, itemId: params?.itemId || null, turnId: params?.turnId || null, ...codex },
  };
}

/**
 * 命令审批。canRule：卡上给不给「以后这类命令都允许」——Codex 把它写进 CODEX_HOME 的 rules/default.rules，
 * 对用这个号的所有人、所有会话长期生效，所以只有管理员拿得到。
 */
export function commandEvent({ qid, sessionId, requestId, params, canRule = false }) {
  const rule = Array.isArray(params.proposedExecpolicyAmendment) && params.proposedExecpolicyAmendment.length
    ? params.proposedExecpolicyAmendment.map(String) : null;
  const actions = Array.isArray(params.commandActions)
    ? params.commandActions.slice(0, 10).map((a) => ({ type: String(a?.type || ''), command: s(a?.command, 2000), ...(a?.path ? { path: s(a.path, 500) } : {}) }))
    : [];
  return permEvent({
    qid, sessionId, requestId, params, method: 'item/commandExecution/requestApproval',
    tool: 'commandExecution', title: 'Codex 想运行命令',
    preview: {
      kind: 'command', command: s(params.command), cwd: s(params.cwd, 500), actions,
      ...(params.additionalPermissions ? { additionalPermissions: params.additionalPermissions } : {}),
      ...(params.networkApprovalContext ? { network: params.networkApprovalContext } : {}),
    },
    reason: params.reason,
    canAlways: true,
    codex: { proposedRule: rule, canRule: !!(canRule && rule) },
  });
}

/** 改文件审批。请求本身不带改动内容，changes 取自同一 itemId 的 item/started。 */
export function fileChangeEvent({ qid, sessionId, requestId, params, changes }) {
  const files = (Array.isArray(changes) ? changes : []).slice(0, 50).map((c) => ({
    path: s(c?.path, 1000),
    kind: String(c?.kind?.type || c?.kind || ''),
    ...(c?.kind?.move_path ? { movePath: s(c.kind.move_path, 1000) } : {}),
    diff: s(c?.diff, DIFF),
  }));
  return permEvent({
    qid, sessionId, requestId, params, method: 'item/fileChange/requestApproval',
    tool: 'fileChange', title: 'Codex 想修改文件',
    preview: { kind: 'edit', files, more: Math.max(0, (changes?.length || 0) - files.length), ...(params.grantRoot ? { grantRoot: s(params.grantRoot, 1000) } : {}) },
    reason: params.reason,
    canAlways: true,
  });
}

/** 权限审批（沙箱外读写、联网）。preview 带原样的 permissions，另给一份键值行方便直接画。 */
export function permissionsEvent({ qid, sessionId, requestId, params }) {
  const p = params.permissions && typeof params.permissions === 'object' ? params.permissions : {};
  const rows = [];
  if (p.network && p.network.enabled != null) rows.push(['network', String(!!p.network.enabled)]);
  const fsp = p.fileSystem || {};
  if (Array.isArray(fsp.write) && fsp.write.length) rows.push(['write', shown(fsp.write.join('\n'))]);
  if (Array.isArray(fsp.read) && fsp.read.length) rows.push(['read', shown(fsp.read.join('\n'))]);
  for (const e of (Array.isArray(fsp.entries) ? fsp.entries : []).slice(0, 10)) {
    const where = e?.path?.path || e?.path?.pattern || e?.path?.value || '';
    if (where) rows.push([String(e.access || 'access'), shown(where)]);
  }
  return permEvent({
    qid, sessionId, requestId, params, method: 'item/permissions/requestApproval',
    tool: 'permissions', title: 'Codex 申请额外权限',
    preview: { kind: 'fields', fields: rows, cwd: s(params.cwd, 500), ...p },
    reason: params.reason,
    canAlways: true,
  });
}

/** MCP 工具调用审批（elicitation 的 _meta.codex_approval_kind === 'mcp_tool_call'）。 */
export function mcpToolEvent({ qid, sessionId, requestId, params }) {
  const meta = params._meta || {};
  const server = String(params.serverName || '');
  const tool = String(meta.tool_name || '');
  const persist = Array.isArray(meta.persist) ? meta.persist : [];
  return permEvent({
    qid, sessionId, requestId, params, method: 'mcpServer/elicitation/request',
    tool: `mcp__${server}__${tool}`, title: params.message || `Codex 想调用 ${server} 的 ${tool}`,
    description: s(meta.tool_description, 600),
    preview: {
      kind: 'mcp', server, tool, params: meta.tool_params ?? null,
      fields: fieldRows(meta.tool_params),
      ...(Array.isArray(meta.tool_params_display) && meta.tool_params_display.length ? { display: meta.tool_params_display } : {}),
    },
    mcp: { server, tool, own: false },
    canAlways: persist.includes('session'),
  });
}

/** 工具中枢自己问的工具（不经 Codex 审批）。 */
// canAlways：给不给「本会话都允许」（协作空间的「先问我」那种卡不给）
export function hubToolEvent({ qid, sessionId, namespace, tool, args, title, detail, callId, canAlways = true, userOnly = false, fields = null }) {
  const ev = permEvent({
    qid, sessionId, requestId: null, params: callId ? { itemId: String(callId) } : {}, method: 'bridge/tool',
    tool: `${namespace}.${tool}`, title: title || `Codex 想使用 ${namespace}.${tool}`,
    description: detail || '',
    preview: { kind: 'tool', namespace: String(namespace || ''), tool: String(tool || ''), fields: Array.isArray(fields) ? fields.slice(0, 20).map(([k, v]) => [clip(k, 80), shown(v)]) : fieldRows(args), ...(detail ? { detail: s(detail, 2000) } : {}) },
    canAlways: canAlways !== false,
  });
  // 只能用户本人答（会话工具要的用户同意）：agent 的 pending / answer 据此跳过
  if (userOnly) ev.userOnly = true;
  return ev;
}

/** perm_answer：卡片的结局。by 只在不是用户点的时候带（codex / abort / timeout / closed / policy）。 */
export function permAnswer(card, decision, extra = {}) {
  return { type: 'perm_answer', qid: card.qid, sessionId: card.sessionId || null, toolUseId: card.toolUseId || '', decision, at: Date.now(), ...extra };
}

// ---- 提问卡 ------------------------------------------------------------------------------

/** request_user_input → 与 AskUserQuestion 同形的提问（Codex 的题目一律单选，可另写）。 */
export function userInputEvent({ qid, sessionId, requestId, params }) {
  const questions = (Array.isArray(params.questions) ? params.questions : []).map((q) => ({
    id: String(q?.id || ''),
    header: s(q?.header, 120),
    question: s(q?.question, 2000),
    options: (Array.isArray(q?.options) ? q.options : []).map((o) => ({ label: s(o?.label, 300), description: s(o?.description, 600) })),
    multiSelect: false,
    isOther: !!q?.isOther,
    isSecret: !!q?.isSecret,
  }));
  return {
    type: 'question', qid, sessionId: sessionId || null, questions,
    codex: { method: 'item/tool/requestUserInput', source: 'request_user_input', requestId, itemId: params.itemId || null, turnId: params.turnId || null },
  };
}

/** request_user_input_async 的提问（agentMessage 里的 questions：{ title, options:string[] }）→ 同一种提问卡。 */
export function asyncInputEvent({ qid, sessionId, threadId, turnId, itemId, questions }) {
  return userInputEvent({
    qid, sessionId: sessionId || threadId, requestId: null,
    params: {
      itemId, turnId,
      questions: questions.map((q, i) => ({
        id: String(i), header: '', question: q?.title, isOther: true,
        options: (Array.isArray(q?.options) ? q.options : []).map((o) => ({ label: o, description: '' })),
      })),
    },
  });
}

// MCP 表单里布尔字段的两个选项（作答时按标签换回 true / false）
export const YES = '是';
export const NO = '否';
// 没有字段的表单、URL 授权：只问做不做
export const ACCEPT = '接受';
export const URL_DONE = '已完成';
export const DECLINE = '拒绝';

const enumOptions = (schema) => {
  if (Array.isArray(schema?.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    return schema.enum.map((v, i) => ({ value: v, label: String(names[i] ?? v) }));
  }
  const alts = Array.isArray(schema?.oneOf) ? schema.oneOf : (Array.isArray(schema?.anyOf) ? schema.anyOf : null);
  if (alts && alts.every((a) => a && Object.hasOwn(a, 'const'))) return alts.map((a) => ({ value: a.const, label: String(a.title ?? a.const) }));
  return null;
};

/**
 * MCP 表单 elicitation 的字段 → 提问。fields 与 questions 一一对应，作答时按它把选项 / 文字换回表单值。
 * @returns {{ questions:object[], fields:Array<{ key:string, kind:'enum'|'multi'|'boolean'|'number'|'integer'|'string'|'confirm', options?:Array<{value:any,label:string}>, required:boolean }> }}
 */
export function formQuestions(params) {
  const schema = params.requestedSchema && typeof params.requestedSchema === 'object' ? params.requestedSchema : {};
  const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const server = String(params.serverName || '');
  const fields = [];
  const questions = [];
  for (const [key, prop] of Object.entries(props).slice(0, 20)) {
    const header = s(prop?.title || key, 120);
    const question = s(prop?.description || prop?.title || key, 2000);
    const base = { id: key, header, question, isSecret: false, optional: !required.has(key) };
    const single = enumOptions(prop);
    const multi = prop?.type === 'array' ? enumOptions(prop.items) : null;
    if (multi) {
      fields.push({ key, kind: 'multi', options: multi, required: required.has(key) });
      questions.push({ ...base, options: multi.map((o) => ({ label: o.label, description: '' })), multiSelect: true, isOther: false });
    } else if (single) {
      fields.push({ key, kind: 'enum', options: single, required: required.has(key) });
      questions.push({ ...base, options: single.map((o) => ({ label: o.label, description: '' })), multiSelect: false, isOther: false });
    } else if (prop?.type === 'boolean') {
      fields.push({ key, kind: 'boolean', required: required.has(key) });
      questions.push({ ...base, options: [{ label: YES, description: '' }, { label: NO, description: '' }], multiSelect: false, isOther: false });
    } else {
      const kind = prop?.type === 'number' || prop?.type === 'integer' ? prop.type : 'string';
      fields.push({ key, kind, required: required.has(key) });
      const hint = prop?.default != null ? `（默认：${shown(prop.default)}）` : '';
      questions.push({ ...base, question: question + hint, options: [], multiSelect: false, isOther: true });
    }
  }
  if (!questions.length) {
    fields.push({ key: '', kind: 'confirm', required: false });
    questions.push({ id: '', header: s(server, 120), question: s(params.message, 2000), options: [{ label: ACCEPT, description: '' }, { label: DECLINE, description: '' }], multiSelect: false, isOther: false, isSecret: false });
  }
  return { questions, fields };
}

/** MCP 表单 / URL elicitation → 提问卡。URL 模式只问「打开链接办完了没有」。 */
export function elicitationEvent({ qid, sessionId, requestId, params }) {
  const server = String(params.serverName || '');
  const codex = { method: 'mcpServer/elicitation/request', requestId, turnId: params.turnId || null, serverName: server, mode: params.mode || 'form' };
  if (params.mode === 'url') {
    const url = s(params.url, 4000);
    return {
      ev: {
        type: 'question', qid, sessionId: sessionId || null, url, message: s(params.message, 2000),
        questions: [{ id: '', header: s(server, 120), question: s(params.message, 2000) || url, options: [{ label: URL_DONE, description: url }, { label: DECLINE, description: '' }], multiSelect: false, isOther: false, isSecret: false }],
        codex: { ...codex, source: 'mcp_url', elicitationId: params.elicitationId || null },
      },
      fields: null,
    };
  }
  const { questions, fields } = formQuestions(params);
  return {
    ev: { type: 'question', qid, sessionId: sessionId || null, message: s(params.message, 2000), questions, codex: { ...codex, source: 'mcp_form' } },
    fields,
  };
}

/** 提问卡收场（与 Claude 页的 answer 事件同形；by 同 perm_answer）。 */
export function questionAnswer(qid, answers, extra = {}) {
  return { type: 'answer', qid, answers: Array.isArray(answers) ? answers : null, cancelled: !Array.isArray(answers), ...extra };
}
