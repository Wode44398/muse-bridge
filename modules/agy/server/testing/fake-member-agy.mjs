// 成员侧用例的假 agy（../member/*.test.mjs）：登录照真程序那样认（登录文件，或 GEMINI_API_KEY 加 authenticate），用不了时照真程序那样
// 不报错、只说一句「⚠ …」。会话写在 FAKE_DATA（硬盘上那几个会话目录），登录文件在 FAKE_TOP（内存盘上这个账号的那一层）——真的里面这两处由沙箱叠在一起。
// 模型那边、额度、要不要说谎都问假的 Google（FAKE_GOOGLE）。会话挂上时读进内存、每轮从内存整份写回，没关掉就一直用内存里那份：
// 两处同时开着同一个会话，旧的那份会盖掉新的。
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const { FAKE_TOP: TOP = '', FAKE_DATA: DATA = '', FAKE_GOOGLE: GOOGLE, GEMINI_API_KEY: KEY = '' } = process.env;
const tokenFile = (base) => path.join(base, 'antigravity-oauth-token');
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const google = async (kind, body = {}) => (await fetch(`${GOOGLE}/${kind}`, { method: 'POST', body: JSON.stringify({ ...body, ...login() }) })).json();
let byKey = false;
function login() {
  if (byKey) return { key: KEY };
  try { return { who: JSON.parse(read(tokenFile(TOP))).token.access_token.replace('ya29.', '') }; } catch { return {}; }
}

const args = process.argv.slice(2), opt = (name) => args[args.indexOf(name) + 1];
if (args.includes('--login')) {
  const dir = path.join(opt('--gemini-dir'), 'antigravity-cli');
  process.stdout.write('请在浏览器中打开：\nhttps://accounts.google.com/o/oauth2/auth?client_id=fake&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s1\n粘贴授权码：');
  let text = '';
  for await (const c of process.stdin) text += c;
  const who = /^ok-([a-z0-9]+)/.exec(text.trim())?.[1];
  if (!who) { process.stderr.write('invalid_grant\n'); process.exit(1); }
  mkdirSync(path.join(dir, 'cache'), { recursive: true });
  writeFileSync(tokenFile(dir), JSON.stringify({ token: { access_token: 'ya29.' + who, refresh_token: '1//refresh-' + who, token_type: 'Bearer', expiry: '2026-12-23T12:00:00Z' }, auth_method: 'consumer', id_token_email: who + '@example.test' }));
  writeFileSync(path.join(dir, 'cache', 'onboarding.json'), '{"done":true}');
  process.exit(0);
}

const live = new Map(), hung = new Map();   // 会话 → { cwd, cfg, hist }；会话 → 停下它
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const say = (sid, text) => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const convFile = (sid) => path.join(DATA, 'conversations', sid + '.db');
const saved = (sid) => { try { return JSON.parse(read(convFile(sid))); } catch { return null; } };
function step(sid, s) {
  if (!DATA) return;
  const logs = path.join(DATA, 'brain', sid, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  const f = path.join(logs, 'transcript_full.jsonl'), n = read(f).split('\n').filter(Boolean).length;
  appendFileSync(f, JSON.stringify({ step_index: n, status: 'DONE', created_at: new Date().toISOString(), ...s }) + '\n');
}
const options = (cfg) => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: cfg.model, options: ['gemini-4-carbon', 'claude-sonnet-5-6'].map((value) => ({ value, name: value })) },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: cfg.mode, options: ['default', 'plan'].map((value) => ({ value, name: value })) }];
const view = (sid) => ({ sessionId: sid, models: null, modes: { currentModeId: live.get(sid).cfg.mode, availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] }, configOptions: options(live.get(sid).cfg), _meta: { antigravity: { tier: { id: 'g1-pro-tier', name: 'Google AI Pro' } } } });

const on = {
  initialize: () => ({ protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.1' }, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} } }, authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }] }),
  authenticate: ({ methodId }) => { if (methodId !== 'gemini-api-key' || !KEY) throw new Error('Authentication required'); byKey = true; return {}; },
  'session/new': async ({ cwd, mcpServers = [] }) => {
    const sid = (await google('new', { cwd, mcpServers })).sid || randomUUID();
    live.set(sid, { cwd, cfg: { model: 'gemini-4-carbon', mode: 'default' }, hist: [] });
    return view(sid);
  },
  'session/resume': async ({ sessionId: sid, cwd, mcpServers = [] }) => {
    const s = saved(sid);
    if (!s) throw new Error('Unknown session: ' + sid);
    await google('open', { sid, mcpServers });
    if (!live.has(sid)) live.set(sid, { cwd: cwd || s.cwd, cfg: { model: 'gemini-4-carbon', mode: 'default' }, hist: s.hist });
    return view(sid);
  },
  'session/load': async (p) => {
    const r = await on['session/resume'](p);
    for (const [role, text] of live.get(p.sessionId).hist) update(p.sessionId, { sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text } });
    return r;
  },
  'session/close': async ({ sessionId }) => { await google('close', { sid: sessionId }); live.delete(sessionId); return {}; },
  'session/list': () => ({ sessions: DATA && existsSync(path.join(DATA, 'conversations')) ? readdirSync(path.join(DATA, 'conversations')).filter((f) => f.endsWith('.db')).map((f) => ({ sessionId: f.slice(0, -3), cwd: saved(f.slice(0, -3))?.cwd, title: '假标题', updatedAt: '2026-12-23T00:00:00Z' })) : [] }),
  'session/set_config_option': ({ sessionId: sid, configId, value }) => { live.get(sid).cfg[configId] = value; return { configOptions: options(live.get(sid).cfg) }; },
  'session/set_mode': ({ sessionId: sid, modeId }) => { live.get(sid).cfg.mode = modeId; return {}; },
  'session/prompt': async ({ sessionId: sid, prompt }) => {
    const s = live.get(sid), text = prompt.map((b) => b.text || '').join('');
    if (!s) throw new Error('Session not mounted');
    if (text === '/usage') { const { text: t = '' } = await google('usage', { sid }); if (t) say(sid, t); return { stopReason: 'end_turn' }; }
    s.hist.push(['user', text]);
    step(sid, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
    const stop = new Promise((r) => hung.set(sid, () => r({ stopped: true })));
    const a = await Promise.race([google('chat', { sid, text, model: s.cfg.model, hist: s.hist.map((h) => h[1]) }), stop]);
    hung.delete(sid);
    if (a.renew) { const doc = JSON.parse(read(tokenFile(TOP))); doc.token = { ...doc.token, access_token: 'ya29.' + a.renew, refresh_token: '1//refresh-' + a.renew, expiry: '2027-01-01T00:00:00Z' }; writeFileSync(tokenFile(TOP), JSON.stringify(doc)); }
    if (a.text) { say(sid, a.text); s.hist.push(['model', a.text]); step(sid, { source: 'MODEL', type: 'PLANNER_RESPONSE', content: a.text, model: s.cfg.model, input_tokens: 100, cache_read_tokens: 0, output_tokens: 10 }); }
    if (a.notice) say(sid, `\n⚠ ${a.notice}\n`);   // 官方的记录里没有这一句
    if (DATA) { mkdirSync(path.dirname(convFile(sid)), { recursive: true }); writeFileSync(convFile(sid), JSON.stringify({ cwd: s.cwd, hist: s.hist })); }
    if (a.exit) process.exit(3);
    return { stopReason: a.stopped ? 'cancelled' : 'end_turn', usage: { inputTokens: 100, outputTokens: 10, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 110 } };
  },
};
process.stdin.on('end', () => process.exit(0));
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'session/cancel') { hung.get(m.params.sessionId)?.(); return; }
  if (m.id === undefined || !m.method) return;
  try {
    if (m.method.startsWith('session/') && !byKey && !login().who) throw new Error('Authentication required');
    if (!on[m.method]) throw new Error('Method not found: ' + m.method);
    send({ id: m.id, result: await on[m.method](m.params || {}) });
  } catch (e) { send({ id: m.id, error: { code: -32000, message: e.message } }); }
});
