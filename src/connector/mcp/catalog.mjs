// 连接器的工具目录与调用总闸。
//   toolsFor(conn)：这条连接能用的全部工具（按授权档、功能开关、在不在线过滤），连接器自带的 + 复用 bridge 进程内的。
//   invokeTool(conn, name, args, extra)：调一件工具——先过「要不要在 bridge 里批」（risk），再执行，最后记一笔调用记录、截断超长结果。
// 工具规格：{ name, group, scope: 'bridge'|'full', title, description, inputSchema, annotations, risk?(conn, args), available?(conn), describe?(conn), run(conn, args, extra) }
// risk 回 null = 不用批；回 { title, summary, detail?, key } = 要批（key 是「同类」的口径：批准时选了时间窗，同一授权里同 key 的这段时间都免批）。

import { contextTools } from './tools/context.mjs';
import { memoryTools } from './tools/memory.mjs';
import { fileTools } from './tools/files.mjs';
import { shellTools } from './tools/shell.mjs';
import { repoTools } from './tools/repo.mjs';
import { bridgeOpsTools, opAccess, fullOnlyOp } from './tools/bridge-ops.mjs';
import { delegateTools, delegateSummary } from './tools/delegate.mjs';
import { phoneTools, PHONE_READ_ACTIONS, PHONE_SELF_CONFIRM } from './tools/phone.mjs';
import { hostedTools } from './hosted.mjs';
import { askTool } from '../approvals.mjs';
import { bridgeConfirms } from '../settings.mjs';
import { recordCall } from '../audit.mjs';
import { capResult, scrubShadow, fail, oneLine, briefArgs } from './common.mjs';
import { isSensitivePath } from './sensitive.mjs';
import { resolvePath } from './tools/files.mjs';

const APPROVE_DECISIONS = new Set(['once', 'always', 'auto', 'accept']);

// 连接器自带工具的「要不要批」
const sensitive = (c, p) => { try { return isSensitivePath(resolvePath(c, p)); } catch { return false; } };
const NATIVE_RISK = {
  read_file: (c, a) => (sensitive(c, a.path) ? { title: '读取凭据等敏感文件', summary: String(a.path), key: 'read_sensitive' } : null),
  write_file: (c, a) => ({ title: '在服务器上写入文件', summary: `${a.overwrite ? '覆盖' : '新建'} ${a.path}（${Buffer.byteLength(String(a.content || ''), 'utf8')} 字节）`, detail: String(a.content || '').slice(0, 1500), key: 'write_file' }),
  edit_file: (c, a) => ({ title: '在服务器上修改文件', summary: `${a.path}${a.replace_all ? '（全部替换）' : ''}`, detail: `- ${String(a.old_string || '').slice(0, 700)}\n+ ${String(a.new_string || '').slice(0, 700)}`, key: 'edit_file' }),
  run_command: (c, a) => ({ title: '在服务器上执行命令', summary: oneLine(a.command, 500), detail: `${a.shell || (process.platform === 'win32' ? 'powershell' : 'bash')} · ${a.cwd || c.ctx.cwd}${a.background ? ' · 后台' : ''}`, key: 'run_command' }),
  bridge_call: (c, a) => {
    if (c.scope !== 'full' && fullOnlyOp(String(a.op || ''))) return null;   // 本档不给的操作执行时直接拒，不必先弹一张注定作废的卡
    const fileOp = /^files\./.test(String(a.op || '')) && a.args && ['path', 'from', 'to', 'dir'].some((k) => a.args[k] && sensitive(c, a.args[k]));
    if (opAccess(a.op) === 'read' && !fileOp) return null;
    return { title: fileOp ? `Bridge 操作 ${a.op}（敏感文件）` : `Bridge 操作 ${a.op}`, summary: briefArgs(a.args, 400), key: 'bridge_call:' + a.op };
  },
  delegate: (c, a) => ({ title: '将任务委派给 Bridge 中的 Claude', summary: delegateSummary(a), key: 'delegate' }),
  delegate_check: (c, a) => (a.answer && typeof a.answer === 'object' && APPROVE_DECISIONS.has(String(a.answer.decision || ''))
    ? { title: '代你批准 Bridge 中 Claude 的一步操作', summary: `会话 ${String(a.session || '').slice(0, 8)} · ${a.answer.decision}`, key: 'delegate_answer' } : null),
  phone: (c, a) => (PHONE_READ_ACTIONS.includes(a.action) || PHONE_SELF_CONFIRM.includes(a.action) ? null
    : { title: '操作手机', summary: `${a.action}${a.app ? ' ' + a.app : ''}${a.url ? ' ' + a.url : ''}${a.text ? ' · ' + oneLine(a.text, 80) : ''}${a.index != null ? ' #' + a.index : ''}`, key: 'phone' }),
};

function nativeTools() {
  return [...contextTools(), ...memoryTools(), ...fileTools(), ...shellTools(), ...repoTools(), ...bridgeOpsTools(), ...delegateTools(), ...phoneTools()]
    .map((t) => ({ ...t, risk: t.risk || NATIVE_RISK[t.name] || null }));
}

/** 这条连接的全部工具规格（去重：先到先得）。 */
export async function toolsFor(conn) {
  const out = [];
  const seen = new Set();
  const push = (t) => { if (!seen.has(t.name)) { seen.add(t.name); out.push(t); } };
  for (const t of nativeTools()) {
    if (t.scope === 'full' && conn.scope !== 'full') continue;
    if (typeof t.available === 'function') { let ok = false; try { ok = !!t.available(conn); } catch {} if (!ok) continue; }
    // 派活要 Claude 对这个身份开着
    if (t.group === 'delegate' && !(conn.ctx.agents || []).includes('claude')) continue;
    push(t);
  }
  try { for (const t of await hostedTools(conn)) push(t); } catch (e) { console.warn('[connector] 列进程内工具失败：', e?.message || e); }
  return out;
}

/** MCP tools/list 的形状。 */
export function listShape(conn, specs) {
  return specs.map((t) => {
    const extra = typeof t.describe === 'function' ? (() => { try { return t.describe(conn); } catch { return ''; } })() : '';
    return {
      name: t.name,
      ...(t.title ? { title: t.title } : {}),
      description: extra ? `${t.description}\n${extra}` : t.description,
      inputSchema: t.inputSchema && t.inputSchema.type === 'object' ? t.inputSchema : { type: 'object', properties: {} },
      ...(t.annotations ? { annotations: t.annotations } : {}),
    };
  });
}

const VERDICT_TEXT = {
  deny: (r) => `用户在 bridge 里拒绝了这一步（${r.title}），没有执行。别换个工具绕过去；需要的话在对话里问用户。`,
  expired: (r) => `用户没有在约 2 分钟内在 bridge 里批准这一步（${r.title}），没有执行。请用户打开 bridge（手机通知，或 App 里的「连接器请求」卡片）批准后再试；`
    + '也可以请用户在 设置 › Agent 接入 › MCP 接入 里把确认方式改成只在客户端确认。',
  cancelled: (r) => `这一步（${r.title}）的批准请求被取消了（连接断开或调用被取消），没有执行。`,
};

/**
 * 调一件工具。spec 由调用方从 toolsFor 里找好；args 是 MCP 传来的参数对象。
 * extra：{ signal }（对方断开 / 取消时中止）。返回 MCP CallToolResult。
 */
export async function invokeTool(conn, spec, args, extra = {}) {
  const t0 = Date.now();
  const a = args && typeof args === 'object' ? args : {};
  const base = { owner: conn.owner, grant: conn.grant?.id || '', client: conn.client || '', tool: spec.name };
  let risk = null;
  try { risk = spec.risk ? spec.risk(conn, a) : null; } catch { risk = { title: spec.title || spec.name, summary: briefArgs(a), key: spec.name }; }
  if (risk && bridgeConfirms(conn.settings)) {
    const verdict = await askTool({
      owner: conn.owner, grantId: conn.grant?.id || '', client: conn.client || '', tool: spec.name, key: risk.key || spec.name,
      title: risk.title || spec.title || spec.name, summary: risk.summary || '', detail: risk.detail || '', windowMin: conn.settings?.windowMin || 0,
      signal: extra.signal || null,
    });
    if (verdict !== 'allow') {
      recordCall({ ...base, summary: risk.summary || briefArgs(a), result: verdict === 'deny' ? 'denied' : verdict, ms: Date.now() - t0 });
      return { isError: true, content: [{ type: 'text', text: (VERDICT_TEXT[verdict] || VERDICT_TEXT.deny)(risk) }] };
    }
  }
  let result;
  try {
    result = await spec.run(conn, a, extra);
  } catch (e) {
    result = fail(`${spec.name} 出错：${String(e?.message || e).slice(0, 800)}`);
  } finally { scrubShadow(conn); }
  if (!result || !Array.isArray(result.content)) result = fail(`${spec.name} 没有返回结果`);
  recordCall({ ...base, summary: risk ? risk.summary : briefArgs(a), result: result.isError ? 'error' : 'ok', ms: Date.now() - t0, ...(risk ? { approved: true } : {}) });
  return capResult(result);
}
