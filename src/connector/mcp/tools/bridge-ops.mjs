// 连接器 · bridge 本身：bridge_manual 查项目手册，bridge_call 调 bridge 的操作（和 /agent/v1、bridge 里 Claude 的 mcp__bridge__call
// 同一张操作表）。经连接器来的调用算「外部 agent」（via 'connector'，没有 instance、不是从某个会话里调）：chat.send 照外部口径
// 剥掉转发前缀与内核标签，媒体组按 设置 › Media Studio 里「外部 agent」那一项放行。
// bridge 操作档（没给完全访问）不给碰电脑、文件与装代码的那几样——那些等于把服务器交出去，要用户单独授权完全访问。

import { callOp, allOps, getOp, OpError, paramSchema } from '../../../agent-api/registry.mjs';
import { manualToc, manualChapter, manualSearch, tocMarkdown, searchMarkdown } from '../../../agent-api/manual.mjs';
import { text, fail, reword } from '../common.mjs';
import '../../../agent-api/ops/index.mjs';   // 登记操作（服务端里 agent-api 插件也会 import，模块只求值一次）

// api.*：以用户本人身份调任意 /api 路由，能绕过本档不给的文件、连接器设置等，只给完全访问。
// keys.create 同理：生成的密钥等同本人登录，拿它直连就是完全访问（看、吊销不涉及越档，照给）
const FULL_ONLY = [/^devices\.run$/, /^files\./, /^api\./, /^keys\.create$/, /^plugins\.(install_github|link|scaffold|market_install|community_publish|reload)$/, /^modules\.install$/, /^server\.update$/];
export const fullOnlyOp = (name) => FULL_ONLY.some((re) => re.test(name));

export function opEnv(conn, signal = null) {
  return { via: 'connector', origin: conn.origin || '', identity: conn.identity, signal };
}

function opList(conn) {
  return allOps().filter((op) => conn.scope === 'full' || !fullOnlyOp(op.name))
    .map((op) => `${op.name}(${Object.entries(op.params || {}).map(([k, p]) => k + (p.required ? '*' : '')).join(',')})（${op.title}${op.access === 'danger' ? '，⚠' : op.access === 'write' ? '，改动' : ''}）`).join('；');
}

/** 一个操作的参数表（参数不对时附在报错里，省得再查一次手册）。 */
export function paramTable(name) {
  const op = getOp(name);
  if (!op) return '';
  const rows = Object.entries(paramSchema(op).properties).map(([k, p]) => {
    const req = (op.params[k] || {}).required ? '必填' : '可选';
    const bits = [p.type || 'any', req, p.enum ? '取值 ' + p.enum.join(' / ') : '', p.default !== undefined ? '默认 ' + JSON.stringify(p.default) : ''].filter(Boolean).join('，');
    return `- ${k}（${bits}）${p.description ? '：' + p.description : ''}`;
  });
  return `${name} 的参数：\n${rows.length ? rows.join('\n') : '（无参数）'}`;
}

// 时间戳加一份本地时间：键名像 updatedAt / createdAt / ts / time、值是毫秒（2001–2286 年）的数字，旁边加 <键>Local
const TS_KEY = /(At|Time|time|_at|^ts|Ts)$/;
const isMs = (v) => typeof v === 'number' && v > 1e12 && v < 1e13;
function localStamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const tz = `UTC${off >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${tz}`;
}
export function withLocalTimes(v, depth = 0) {
  if (depth > 12 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => withLocalTimes(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    out[k] = withLocalTimes(x, depth + 1);
    if (TS_KEY.test(k) && isMs(x) && !(k + 'Local' in v)) out[k + 'Local'] = localStamp(x);
  }
  return out;
}

export function bridgeOpsTools() {
  return [
    {
      name: 'bridge_manual', group: 'bridge', scope: 'bridge', title: '查阅 Bridge 手册',
      description: '查 bridge（用户正在用的这个 app 本身）的项目手册：界面在哪、功能怎么用、有没有某功能、各操作的参数。不带参数 = 目录；topic = 整章（如 claude、workspace、settings、routines、connector、api）；q = 关键词检索，返回最相关的几个小节。'
        + '查某个操作的参数：q=<操作名>（如 q=routines.create）。用户问「这个 app 怎么 / 在哪 / 能不能……」先查这里；手册里没有的功能就当没有，别编。',
      inputSchema: { type: 'object', properties: { topic: { type: 'string', maxLength: 40 }, q: { type: 'string', maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 10 } }, additionalProperties: false },
      annotations: { readOnlyHint: true },
      run: async (conn, a) => {
        const origin = conn.origin || '';
        if (a.topic) {
          const c = manualChapter(a.topic, conn.ctx, origin);
          return c ? text(reword(c.markdown)) : fail('没有这一章，也没有这个操作：' + a.topic + '。目录：' + manualToc(conn.ctx, origin).map((x) => x.id).join('、'));
        }
        if (a.q) return text(reword(searchMarkdown(a.q, manualSearch(a.q, conn.ctx, origin, { limit: a.limit || 4 }))));
        return text(reword(tocMarkdown(conn.ctx, origin)));
      },
    },
    {
      name: 'bridge_call', group: 'bridge', scope: 'bridge', title: '调 bridge 操作',
      description: '替用户操作 bridge 本身：调一个 bridge 操作（会话、定时任务、协作、设置、插件、反馈……）。下面目录里每个操作后的括号是参数名（* 为必填），参数不对时报错会附完整参数表；类型、取值与说明要细看再用 bridge_manual(q:"<操作名>")。'
        + '结果里毫秒时间戳（updatedAt 这类）旁边会多一个 <键>Local 的本地时间。'
        + '会改东西的操作要用户在 bridge 里批准；标 ⚠ 的（删除、花钱、不可撤回）先在对话里征得同意再调。派活给 bridge 里的 Claude 优先用 delegate。可用操作见 bridge_manual(topic:"api")。',
      inputSchema: {
        type: 'object',
        properties: { op: { type: 'string', maxLength: 60, description: '操作名，如 routines.list' }, args: { type: 'object', description: '操作的参数（对象）', additionalProperties: true } },
        required: ['op'], additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      describe: (conn) => `可用操作：${opList(conn)}`,
      run: async (conn, a, extra) => {
        const name = String(a.op || '');
        if (conn.scope !== 'full' && fullOnlyOp(name)) return fail(`${name} 要完全访问：这次授权只给了 bridge 操作。要用就请用户在客户端里重新连接、授权时勾上「完全访问」`);
        if (!getOp(name)) return fail(`没有操作「${name}」：用 bridge_manual(topic:"api") 看目录`);
        try {
          const data = await callOp(conn.ctx, name, a.args || {}, opEnv(conn, extra?.signal || null));
          return text(reword(JSON.stringify(withLocalTimes(data), null, 1)));
        } catch (e) {
          if (!(e instanceof OpError)) return fail(String(e?.message || e));
          const table = e.code === 'bad_args' ? '\n' + paramTable(name) : '';
          return fail(`${e.code}：${e.message}${e.hint ? '（' + e.hint + '）' : ''}${table}`);
        }
      },
    },
  ];
}

/** bridge_call 这一下要不要在 bridge 里批：看操作本身的 access（只读的不批）。 */
export function opAccess(name) {
  const op = getOp(String(name || ''));
  return op ? op.access : 'write';
}
