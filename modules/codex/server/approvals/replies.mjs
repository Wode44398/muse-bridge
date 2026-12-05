// 卡片结论 → Codex 服务端请求的回复（方案第五节映射表）。全是纯函数，形状以第 0 期实测的真实回复为准。
// decision：once / always / rule / deny / cancelled；超时由调用方先折成 deny（无人值守的轮要拒，不是取消）。

import { ACCEPT, NO, URL_DONE, YES } from './events.mjs';

const COMMAND = { once: 'accept', always: 'acceptForSession', deny: 'decline', cancelled: 'cancel' };

/** 命令审批；rule = 卡上给出的前缀规则（Codex 的 proposedExecpolicyAmendment）。 */
export function commandReply(decision, rule = null) {
  if (decision === 'rule' && Array.isArray(rule) && rule.length) {
    return { result: { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: rule } } } };
  }
  return { result: { decision: COMMAND[decision === 'rule' ? 'once' : decision] || 'decline' } };
}

/** 改文件审批（没有前缀规则这一档）。 */
export function fileChangeReply(decision) {
  return { result: { decision: COMMAND[decision === 'rule' ? 'once' : decision] || 'decline' } };
}

/** 权限审批：批准就把申请的权限原样还回去，范围按「这一轮 / 本会话」；不批就给空权限。 */
export function permissionsReply(decision, permissions) {
  if (decision === 'once') return { result: { permissions: permissions || {}, scope: 'turn' } };
  if (decision === 'always') return { result: { permissions: permissions || {}, scope: 'session' } };
  return { result: { permissions: {}, scope: 'turn' } };
}

/**
 * MCP 工具调用审批。「本会话都允许」走 _meta.persist:'session'（请求的 _meta.persist 列出可选的
 * session / always；always 会写进这个号的 config.toml，对共用这个号的所有人长期生效，bridge 不给）。
 */
export function mcpToolReply(decision) {
  if (decision === 'once') return { result: { action: 'accept', content: null, _meta: null } };
  if (decision === 'always') return { result: { action: 'accept', content: null, _meta: { persist: 'session' } } };
  if (decision === 'deny') return { result: { action: 'decline', content: null, _meta: null } };
  return { result: { action: 'cancel', content: null, _meta: null } };
}

// 一道题的作答：/api/answer 给 {selected:[…], custom}，agent-api 偶尔直接给字符串
function picksOf(a) {
  if (typeof a === 'string') return { selected: a ? [a] : [], custom: '' };
  const selected = Array.isArray(a?.selected) ? a.selected.filter((x) => typeof x === 'string' && x) : [];
  const custom = a?.custom != null ? String(a.custom).trim().slice(0, 8000) : '';
  return { selected, custom };
}

/**
 * request_user_input 的回复：{answers:{<题 id>:{answers:[…]}}}。另写的内容按 Codex 自己界面的写法
 * 记成「user_note: …」，模型据此分得清是选了选项还是自己写的。没作答的题不放进去；取消 = 空答。
 */
export function userInputReply(questions, ans) {
  if (!ans || ans.cancelled) return { result: { answers: {} } };
  const list = Array.isArray(ans.answers) ? ans.answers : [];
  const answers = {};
  (questions || []).forEach((q, i) => {
    if (!q?.id) return;
    const { selected, custom } = picksOf(list[i]);
    const out = [...selected];
    if (custom) out.push(`user_note: ${custom}`);
    if (out.length) answers[q.id] = { answers: out };
  });
  return { result: { answers } };
}

const valueOf = (field, picks) => {
  const first = picks.selected[0];
  switch (field.kind) {
    case 'enum': {
      const hit = field.options.find((o) => o.label === first);
      return hit ? hit.value : undefined;
    }
    case 'multi': {
      const vals = field.options.filter((o) => picks.selected.includes(o.label)).map((o) => o.value);
      return vals.length ? vals : undefined;
    }
    case 'boolean':
      return first === YES ? true : first === NO ? false : undefined;
    case 'number':
    case 'integer': {
      const raw = picks.custom || first;
      if (raw == null || raw === '') return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n)) return undefined;
      return field.kind === 'integer' ? Math.trunc(n) : n;
    }
    default: {
      const v = picks.custom || first;
      return v ? String(v) : undefined;
    }
  }
};

/**
 * MCP 表单 elicitation 的回复。全空 = 用户没填就交了，按拒绝回（MCP 服务器多半会因缺必填项报错，不如明说不给）；
 * 只有确认、没有字段的表单按选的那项回 accept / decline。表单校验交给 MCP 服务器自己。
 */
export function formReply(fields, ans) {
  if (!ans || ans.cancelled) return { result: { action: 'cancel', content: null, _meta: null } };
  const list = Array.isArray(ans.answers) ? ans.answers : [];
  if (fields?.length === 1 && fields[0].kind === 'confirm') {
    return picksOf(list[0]).selected[0] === ACCEPT
      ? { result: { action: 'accept', content: {}, _meta: null } }
      : { result: { action: 'decline', content: null, _meta: null } };
  }
  const content = {};
  (fields || []).forEach((f, i) => {
    const v = valueOf(f, picksOf(list[i]));
    if (v !== undefined) content[f.key] = v;
  });
  if (!Object.keys(content).length) return { result: { action: 'decline', content: null, _meta: null } };
  return { result: { action: 'accept', content, _meta: null } };
}

/** MCP URL elicitation：用户说办完了 = accept，否则 decline；取消 = cancel。 */
export function urlReply(ans) {
  if (!ans || ans.cancelled) return { result: { action: 'cancel', content: null, _meta: null } };
  const first = picksOf((Array.isArray(ans.answers) ? ans.answers : [])[0]).selected[0];
  return { result: { action: first === URL_DONE ? 'accept' : 'decline', content: null, _meta: null } };
}
