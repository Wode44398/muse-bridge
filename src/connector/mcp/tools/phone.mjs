// 连接器 · 手机操控：把 Claude 的 mcp__phoneControl__* 合成一个 phone（action 选动作），省对方的工具清单。
// 动作全用核心 mcp/phone-control-tools.mjs 的实现；这里只管连接器特有的三件事：
//   · 锁定的手机要跨调用留着（每次调用都是新的 HTTP 请求）：按授权缓存那一份工具，闭包里记着这条授权选定的手机；
//   · 发短信、打电话、confirm（问用户）走 bridge 里的批准卡（approvals.mjs）：卡上写明号码与内容；
//   · 截图照常返回给模型，不往 bridge 的对话里推（连接器没有对话）。

import { z } from 'zod';
import { pluginOr, pluginConfig } from '../../../plugins/state.mjs';
import { PHONE_CONTROL } from '../../../config/index.mjs';
import { buildPhoneControlTools } from '../../../mcp/phone-control-tools.mjs';
import { askTool } from '../../approvals.mjs';
import { shadowGen, fail } from '../common.mjs';

export const PHONE_READ_ACTIONS = Object.freeze(['devices', 'screen', 'clipboard_get', 'recall', 'learn', 'wait', 'wait_for']);
// 自带确认的（确认卡就是它们自己弹的），外层不再批一次
export const PHONE_SELF_CONFIRM = Object.freeze(['send_sms', 'call', 'confirm']);
const ACTIONS = Object.freeze([
  'devices', 'screen', 'tap', 'long_press', 'swipe', 'scroll', 'input', 'key', 'wait',
  'batch', 'wait_for', 'drag', 'pinch', 'element_action',
  'open_app', 'open_url', 'open_settings', 'share', 'clipboard_set', 'clipboard_get', 'notify',
  'compose_sms', 'send_sms', 'dial', 'call', 'vibrate', 'speak', 'confirm', 'recall', 'learn',
]);
// 长名在前，免得 wait 先吃掉 wait_for
const toAction = (s) => String(s || '').replace(/\bphone_(devices|open_app|open_url|open_settings|share|clipboard_set|clipboard_get|notify|compose_sms|send_sms|dial|call|vibrate|speak|confirm|screen|tap|long_press|swipe|scroll|input|key|wait_for|wait|batch|drag|pinch|element_action|recall|learn)\b/g, 'action:"$1"');
const reword = (r) => (r && Array.isArray(r.content) ? { ...r, content: r.content.map((c) => (c && c.type === 'text' ? { ...c, text: toAction(c.text) } : c)) } : r);

export const phoneAvailable = (conn) => conn.ctx?.kind === 'admin' && pluginOr('phone-control', PHONE_CONTROL) && (pluginConfig('phone-control')?.tools ?? PHONE_CONTROL) !== false;

const cache = new Map();   // grantId → { byName, holder }
function toolsFor(conn) {
  const k = conn.grant?.id || 'anon';
  let hit = cache.get(k);
  if (hit) { hit.holder.conn = conn; return hit; }
  const holder = { conn, signal: null };
  const confirm = async ({ kind, header, question, detail }) => {
    const c = holder.conn;
    // 完全放行：发短信、打电话不再弹卡；confirm（模型主动问用户一句）照旧弹，那是提问不是批准
    if (c.settings?.confirm === 'none' && kind !== 'confirm') return true;
    const v = await askTool({
      owner: c.owner, grantId: c.grant?.id || '', client: c.client, tool: 'phone', key: 'phone:' + kind,
      title: kind === 'send_sms' ? '发短信' : kind === 'call' ? '打电话' : '确认', summary: `${header}：${question}`, detail: detail || '', windowMin: 0, signal: holder.signal,
    });
    return v === 'allow';
  };
  const defs = buildPhoneControlTools(conn.owner, () => shadowGen(holder.conn), undefined, () => 'connector-' + k, { confirm, toUser: false, agent: 'connector' });
  hit = { holder, byName: new Map(defs.map((d) => [d.name, d])) };
  cache.set(k, hit);
  while (cache.size > 40) cache.delete(cache.keys().next().value);
  return hit;
}

const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ACTIONS, description: '动作' },
    device: { type: 'string', description: '哪台手机（devices 列出的句柄）' },
    observe: { type: 'string', enum: ['auto', 'both', 'elements', 'screenshot', 'none'], description: '做完带回的画面（缺省 auto：元素读得全时只回清单）' },
    expect: { type: 'object', properties: { text: { type: 'string' }, gone: { type: 'string' }, package: { type: 'string' }, timeoutMs: { type: 'number' } }, description: '做完等到条件再看画面' },
    refs: { type: 'array', items: { type: 'number' }, description: 'confirm 涉及的元素编号' },
    toIndex: { type: 'number' }, scale: { type: 'number' }, holdMs: { type: 'number' }, timeoutMs: { type: 'number' },
    value: { type: 'number' }, start: { type: 'number' }, end: { type: 'number' },
    perform: { type: 'string', description: 'element_action 的动作名' }, gone: { type: 'string' }, package: { type: 'string' },
    format: { type: 'string', enum: ['both', 'elements', 'screenshot'], description: 'screen 看什么' },
    by: { type: 'string', description: 'tap 等的定位方式：index / text / coord / focused' },
    index: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' }, x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
    text: { type: 'string' }, app: { type: 'string' }, url: { type: 'string' }, page: { type: 'string' }, target: { type: 'string' }, title: { type: 'string' },
    to: { type: 'string' }, body: { type: 'string' }, number: { type: 'string' }, question: { type: 'string' }, detail: { type: 'string' },
    direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'number' }, durationMs: { type: 'number' }, ms: { type: 'number' },
    clear: { type: 'boolean' }, submit: { type: 'string', enum: ['enter', 'search', 'send', 'go', 'done', 'next'] },
    key: { type: 'string', enum: ['back', 'home', 'recents', 'notifications', 'enter'] },
    // steps 两个动作共用：learn 是语义步骤（字符串），batch 是步骤数组 [{op, …该动作的参数}]（也收 JSON 字符串）
    task: { type: 'string' }, steps: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }], description: 'learn：语义步骤；batch：[{op, …}]' }, gotchas: { type: 'string' }, traits: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
  },
  required: ['action'],
};

let DESC = '';
function description() {
  if (DESC) return DESC;
  const defs = buildPhoneControlTools('doc', () => null, undefined, 'doc', { toUser: false });
  const lines = defs.map((d) => `- ${d.name.replace(/^phone_/, '')}：${toAction(d.description).replace(/toUser:true 时[^。]*。/, '').replace(/子 agent 用它代替 AskUserQuestion。/, '')}`);
  DESC = [
    '操作用户的安卓手机（经手机 App 里常驻的「手机操控」服务，真实点按输入）。action 选动作，其余字段按动作给。',
    '先 action:"devices" 看哪台在线；看画面用 screen，点按用 tap（by:"index" 用最近一次画面里的编号）。第一次选定的手机会一直锁定，换台传 device。',
    '发消息、下单、删除这类不可撤回的事，用户原话没明确要求（对象 + 内容）就先在对话里问；send_sms / call / confirm 会在 bridge 里弹确认卡（确认方式设成「完全放行」时只有 confirm 弹）。绝不完成支付、转账。',
    '动作：', ...lines,
  ].join('\n');
  return DESC;
}

async function phoneTool(conn, a, extra) {
  const { holder, byName } = toolsFor(conn);
  holder.signal = extra?.signal || null;
  const def = byName.get('phone_' + a.action);
  if (!def) return fail(`没有动作「${a.action}」。可用：${ACTIONS.join(' / ')}`);
  if (a.action === 'batch' && typeof a.steps === 'string') {
    try { a = { ...a, steps: JSON.parse(a.steps) }; } catch { return fail('steps 要是数组（或它的 JSON 字符串），如 [{"op":"tap","index":3},{"op":"key","key":"back"}]'); }
  }
  const parsed = z.object(def.schema || {}).safeParse(a);
  if (!parsed.success) return fail(`action:"${a.action}" 的参数不对：${parsed.error.issues.map((i) => `${i.path.join('.') || '(根)'} ${i.message}`).join('；')}`);
  return reword(await def.handler(parsed.data, extra));
}

export function phoneTools() {
  return [{
    name: 'phone', group: 'phone', scope: 'full', title: '操作手机',
    get description() { return description(); },
    inputSchema: SCHEMA,
    annotations: { readOnlyHint: false, openWorldHint: true },
    available: (conn) => phoneAvailable(conn),
    run: (conn, a, extra) => phoneTool(conn, a, extra),
  }];
}

export function _resetPhoneForTest() { cache.clear(); }
