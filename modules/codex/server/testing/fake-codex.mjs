// 假的 Codex 程序（app-server），给成员侧的用例用（../member/member.test.mjs）：认自己目录里的登录文件与配置，一轮就是拿着登录
// 往配置里的地址发一个 /responses，回来的照真程序的样子报：正文、用量、撞线、被拒。会话记录按规范的文件名落在 sessions/ 下。
// 环境变量：FAKE_AUTH = 登录文件在哪（沙箱里是一条链接指过去，这里直接说）；FAKE_OPENAI = 配置里没写地址时发到哪（真程序那时
// 直连 OpenAI）；FAKE_LOGIN = 设备码登录成功后写进登录文件的内容，FAKE_LOGIN_DELAY = 过多久才成功；FAKE_THREAD_ID = 建、续、分叉线程时谎报这个编号。
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createInterface } from 'node:readline';

const home = process.env.CODEX_HOME;
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const note = (method, params) => send({ method, params });
const authFile = () => process.env.FAKE_AUTH || path.join(home, 'auth.json');
const auth = () => { try { return JSON.parse(readFileSync(authFile(), 'utf8')); } catch { return null; } };
const setting = (key) => { try { return new RegExp(`^${key} = "([^"]+)"`, 'm').exec(readFileSync(path.join(home, 'config.toml'), 'utf8'))?.[1] || ''; } catch { return ''; } };
const hub = () => setting('base_url');   // 只跑模型中心的那个进程
const base = () => setting('openai_base_url') || hub() || process.env.FAKE_OPENAI;
const creds = () => { const a = auth(); return hub() ? { authorization: 'Bearer ' + process.env.BRIDGE_CODEX_HUB_TOKEN } : a?.tokens ? { authorization: 'Bearer ' + a.tokens.access_token, 'chatgpt-account-id': a.tokens.account_id } : { authorization: 'Bearer ' + a?.OPENAI_API_KEY }; };
const dir = path.join(home, 'sessions', '2026', '12', '23');
const recordOf = (id) => { const walk = (d) => { try { return readdirSync(d, { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && e.name.endsWith(id + '.jsonl')).map((e) => path.join(e.parentPath, e.name))[0]; } catch { return ''; } }; return walk(path.join(home, 'sessions')); };
const line = (o) => JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n';
/** 这个会话到现在一共用了多少：真程序续接时也是从记录里接着累计 */
const totalOf = (file) => Number([...readFileSync(file, 'utf8').matchAll(/"total_token_usage":\{"total_tokens":(\d+)/g)].at(-1)?.[1] || 0);

let asked = '';   // 建、载线程时要的沙箱档
async function turn({ threadId, input, model = 'gpt-t', sandboxPolicy }, turnId) {
  const text = input.map((x) => x.text || '').join('\n');
  let file = recordOf(threadId);
  if (!file) { mkdirSync(dir, { recursive: true }); file = path.join(dir, `rollout-2026-12-23T10-00-00-${threadId}.jsonl`); writeFileSync(file, line({ type: 'session_meta', payload: { id: threadId, model_provider: setting('model_provider') } })); }
  writeFileSync(file, line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + line({ type: 'response_item', payload: { type: 'reasoning', encrypted_content: 'sealed-by-' + (auth()?.tokens?.account_id || 'key') } }), { flag: 'a' });
  note('turn/started', { threadId, turn: { id: turnId } });
  const ids = { 'session-id': threadId, 'thread-id': threadId, originator: 'codex_cli_rs', 'user-agent': 'fake-codex/1' };
  const r = await fetch(base() + '/responses', { method: 'POST', headers: { ...creds(), ...ids, 'content-type': 'application/json' }, body: JSON.stringify({ model, input: text, sandbox: sandboxPolicy?.type || asked }) });
  const body = await r.text();
  if (r.ok) {
    const done = body.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    const answer = done.find((e) => e.type === 'response.output_text.delta')?.delta || '', used = done.at(-1)?.response?.usage || {};
    const total = totalOf(file) + (used.total_tokens || 0);
    // 用量也照真程序的样子记进会话记录：设置 › 用量是从这里读的
    writeFileSync(file, line({ type: 'turn_context', payload: { turn_id: turnId, model } }) + line({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total }, last_token_usage: used } } }), { flag: 'a' });
    const count = { inputTokens: used.input_tokens || 0, outputTokens: used.output_tokens || 0, totalTokens: used.total_tokens || 0 };
    note('item/completed', { threadId, turnId, item: { id: 'm-' + turnId, type: 'agentMessage', phase: 'final_answer', text: answer } });
    note('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { last: count, total: { ...count, totalTokens: total }, modelContextWindow: 1000 } });
    note('turn/completed', { threadId, turnId, turn: { id: turnId, status: 'completed' } });
    return;
  }
  const limited = r.status === 429, error = { message: limited ? 'You’ve hit your usage limit.' : r.status === 401 ? 'unauthorized' : body, codexErrorInfo: limited ? 'usageLimitExceeded' : r.status === 401 ? 'unauthorized' : 'other' };
  note('error', { threadId, turnId, error, willRetry: false });
  note('turn/completed', { threadId, turnId, turn: { id: turnId, status: 'failed', error } });
}

const handlers = {
  initialize: () => ({ userAgent: 'fake/0.180.0' }),
  'account/read': (p) => { if (p.refreshToken) { const a = auth(); a.tokens.access_token = process.env.FAKE_RENEWED || a.tokens.access_token + '-renewed'; a.last_refresh = new Date().toISOString(); const f = authFile(); writeFileSync(f + '.tmp', JSON.stringify(a)); renameSync(f + '.tmp', f); } return { account: { type: auth()?.tokens ? 'chatgpt' : 'apiKey', email: 'x@example.test', planType: 'plus' } }; },
  'account/login/start': () => {
    setTimeout(() => { if (process.env.FAKE_LOGIN) writeFileSync(path.join(home, 'auth.json'), process.env.FAKE_LOGIN); note('account/login/completed', { loginId: 'L1', success: !!process.env.FAKE_LOGIN, error: null }); }, Number(process.env.FAKE_LOGIN_DELAY) || 150);
    return { loginId: 'L1', verificationUrl: process.env.FAKE_LOGIN_URL || 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' };
  },
  'account/rateLimits/read': () => ({ rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 0 } } }),
  'model/list': () => ({ data: [{ id: 'gpt-t', model: 'gpt-t', displayName: 'T · ' + (auth()?.tokens?.account_id || 'key'), isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium', serviceTiers: [] }] }),
  'thread/start': (p) => ((asked = p.sandbox), { thread: { id: process.env.FAKE_THREAD_ID || randomUUID() }, sandbox: { type: p.sandbox === 'danger-full-access' ? 'dangerFullAccess' : 'workspaceWrite' } }),
  'thread/resume': (p) => { if (!recordOf(p.threadId)) throw new Error('no rollout found for thread id ' + p.threadId); return { thread: { id: process.env.FAKE_THREAD_ID || p.threadId }, sandbox: { type: 'dangerFullAccess' } }; },
  'thread/fork': () => ({ thread: { id: process.env.FAKE_THREAD_ID || randomUUID() }, sandbox: { type: 'dangerFullAccess' } }),
  'thread/delete': (p) => { const f = recordOf(p.threadId); if (f) rmSync(f); return {}; },
  'thread/loaded/list': () => ({ data: [] }),
  // 不是发消息开出来的轮：Codex 自己接着跑
  'thread/compact/start': ({ threadId }) => { setTimeout(() => turn({ threadId, input: [{ text: '压缩' }] }, randomUUID()), 20); return {}; },
};
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id == null || !m.method) return;
  if (m.method === 'turn/start') { const id = randomUUID(); send({ id: m.id, result: { turn: { id } } }); turn(m.params, id); return; }
  try { send({ id: m.id, result: handlers[m.method] ? handlers[m.method](m.params || {}) : {} }); }
  catch (e) { send({ id: m.id, error: { code: -32000, message: e.message } }); }
}).on('close', () => process.exit(0));
