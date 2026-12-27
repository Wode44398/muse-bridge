// 真的 agy 程序走成员这一套（BRIDGE_AGY_IT=1 才跑，不花额度、不联网）：登录文件它认不认、换账号以后续不续得上、用尽时它怎么说、
// 用量问不问得到、还想连哪些地方。只有「进沙箱」那一步换成直接起，挂载用目录联接代替；参数和沙箱里是同一份（launch.mjs seatPlan）。
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { api, chat, ctxOf, every, idOf, launch, limits, memberDir, own, prefer, quiet, reset, root, seats, started, tokenDoc, until, useProgram } from '../testing/member-harness.mjs';

const { agyInstalled, locateAgy } = await import('../acp/binary.mjs');
const skip = process.env.BRIDGE_AGY_IT === '1' && agyInstalled() ? false : '要 BRIDGE_AGY_IT=1 和本机的 Antigravity 程序';
const alice = idOf('alice'), HOUR = 3600e3, at = (h) => new Date(Date.now() + h * HOUR).toISOString();

// 假的 Google 内部接口：够它起会话、答一句、报用量。asked 记下每句话是谁的账号问的、带着哪几句历史
const asked = [];
let dry = '', left = 0;   // 哪个账号用尽了；这时接口给的剩余量，null = 不带这个数
const model = (id, displayName, n) => [id, { displayName, model: 'MODEL_PLACEHOLDER_M' + n, supportsThinking: true, maxTokens: 1048576, maxOutputTokens: 65536, modelProvider: 'MODEL_PROVIDER_GOOGLE', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', tokenizerType: 'LLAMA_WITH_SPECIAL' }];
const bucket = (id, name, window, left, h) => ({ bucketId: id, displayName: name, window, ...(left == null ? {} : { remainingFraction: left }), resetTime: at(h) });
const MODELS = { models: Object.fromEntries([model('gemini-3.8-flash-high', 'Gemini 3.8 Flash (High)', 1001), model('gemini-3.8-flash-low', 'Gemini 3.8 Flash (Low)', 1002)]), defaultAgentModelId: 'gemini-3.8-flash-high', agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ['gemini-3.8-flash-high', 'gemini-3.8-flash-low'] }] }] };
const SPENT = { error: { code: 429, message: 'You have exhausted your capacity on this model. Your quota will reset after 3h0m0s.', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'QUOTA_EXHAUSTED', domain: 'cloudcode-pa.googleapis.com' }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '10800s' }] } };
const google = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const what = /v1internal:(\w+)/.exec(req.url)?.[1] || '', who = String(req.headers.authorization || '').replace('Bearer ya29.', '');
  const say = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (what === 'streamGenerateContent') {
    // 它自己起的小请求（会话标题之类）不算：只记带着我们说的话的
    const lines = [...new Set(body.match(/第.句/g) || [])];
    if (who === dry) return say(SPENT, 429);
    asked.push([who, lines]);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    return res.end('data: ' + JSON.stringify({ response: { candidates: [{ content: { role: 'model', parts: [{ text: '好' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 2, totalTokenCount: 102 }, modelVersion: 'gemini-3.8-flash' }, traceId: 't' }) + '\r\n\r\n');
  }
  if (what === 'loadCodeAssist') return say({ currentTier: { id: 'free-tier', name: 'Antigravity' }, cloudaicompanionProject: 'proj-fake', allowedTiers: [{ id: 'free-tier', isDefault: true }] });
  if (what === 'fetchUserInfo') return say({ email: who + '@example.test', userSettings: {} });
  if (what === 'fetchAvailableModels') return say(MODELS);
  if (what === 'retrieveUserQuotaSummary') return say({ groups: [{ displayName: 'Gemini Models', buckets: [bucket('gemini-5h', 'Five-Hour Limit', '5h', who === dry ? left : 0.75, 3), bucket('gemini-weekly', 'Weekly Limit', 'weekly', 0.4, 70)] }, { displayName: 'Claude and GPT models', buckets: [bucket('3p-5h', 'Five-Hour Limit', '5h', 0.6, 2)] }] });
  say({});
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
google.unref();

// 只记不通的代理：看它还想连谁，也保证一个字节都出不去
const outside = [];
const wall = http.createServer((req, res) => { outside.push(new URL(req.url).host); res.writeHead(403); res.end(); });
wall.on('connect', (req, socket) => { outside.push(req.url); socket.on('error', () => {}); socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'); });
await new Promise((r) => wall.listen(0, '127.0.0.1', r));
wall.unref();
const via = `http://127.0.0.1:${wall.address().port}`;

let n = 0;
useProgram((seat, top) => {
  const dir = path.join(root, 'it', `${++n}-${seat.slot}`), home = path.join(dir, 'home'), data = seats.agyData(seat.member);
  for (const d of ['AppData/Roaming', 'AppData/Local', 'tmp']) mkdirSync(path.join(home, d), { recursive: true });
  symlinkSync(top, path.join(dir, 'antigravity-cli'), 'junction');
  symlinkSync(path.join(seats.agyRoot(seat.member), 'config'), path.join(dir, 'config'), 'junction');
  if (!seat.temp) for (const k of seats.KEEP) { rmSync(path.join(top, k), { recursive: true, force: true }); symlinkSync(path.join(data, k), path.join(top, k), 'junction'); }
  const { args } = launch.seatPlan(seat, { top });
  args[args.indexOf('--gemini-dir') + 1] = dir;
  args[args.indexOf('--log-file') + 1] = path.join(dir, 'acp.log');
  const keep = Object.fromEntries(['windir', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'SystemDrive'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  return { file: locateAgy().file, args: [...args, '--cloud_code_endpoint', `http://127.0.0.1:${google.address().port}`],
    env: { ...keep, USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'), SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22', HTTPS_PROXY: via, HTTP_PROXY: via, NO_PROXY: '127.0.0.1,localhost' } };
});
// 每个会话它另起一个进程：Windows 上只停掉父的会留下孤儿，按自己起的那几棵收
const reap = () => { if (process.platform === 'win32') for (const s of started) { try { execFileSync('taskkill', ['/PID', String(s.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }); } catch {} } };
const login = (who, label) => own.addOwn(alice, 'agy', { label, kind: 'google', secret: { files: { 'antigravity-oauth-token': tokenDoc(who, at(1)) } }, meta: { email: who + '@example.test' } }).id;
beforeEach(async () => { reap(); await reset(); asked.length = outside.length = 0; dry = ''; });
after(async () => { reap(); await quiet(); });

test('自己的 Google 账号：登录文件它认；换到另一个账号接着聊，历史是全的；用量两组都问得到；明文不落在成员目录里', { skip, timeout: 90_000 }, async () => {
  const [one, two] = [login('a1', '甲号'), login('a2', '乙号')], ctx = ctxOf('alice');
  const r = await chat(ctx, '第一句');
  assert.equal(r.text, '好', r.error);
  own.setActiveOwn(alice, 'agy', two);
  const next = await chat(ctx, '第二句', r.sid);
  assert.equal(next.text, '好', next.error);
  // 它另外还会自己发几个小请求（起标题之类），同样的不重复数
  const turns = asked.filter(([, l]) => l.length).map(([who, l]) => who + l.length);
  assert.deepEqual([...new Set(turns)], ['a11', 'a22'], '第二个账号上带着前面那句');
  const q = await api('alice', 'GET /api/agy/quota');
  assert.equal(q.account?.id ?? two, two);
  assert.ok(q.buckets.length >= 3, JSON.stringify(q.buckets));
  assert.doesNotMatch(every(memberDir(alice)), /refresh-a[12]|ya29\.a[12]/);
  void one;
});

test('用尽：官方不报错、只说一句，认得出来；照选的自动换到下一个，接着做完；第一个记成用尽', { skip, timeout: 90_000 }, async () => {
  const [one] = [login('a1', '甲号'), login('a2', '乙号')], ctx = ctxOf('alice');
  prefer('alice', { autoNext: true });
  const r = await chat(ctx, '第一句');
  assert.equal(r.text, '好', r.error);
  dry = 'a1'; left = null;
  const m = await chat(ctx, '第二句', r.sid);
  assert.equal(m.text.trim(), '好', m.error);
  assert.deepEqual(m.switched.map((s) => [s.fromLabel, s.toLabel, s.reason]), [['甲号', '乙号', '原账号已达用量上限']]);
  assert.equal(asked.at(-1)[0], 'a2');
  assert.ok(limits.cooling(one, 'gemini')?.until > Date.now());
});

test('自己的 API Key：经环境变量给它，直接去问 Gemini 的公开接口，不经 Google 登录那一套', { skip, timeout: 60_000 }, async () => {
  own.addOwn(alice, 'agy', { label: 'Key', kind: 'apikey', secret: { apiKey: 'AIzaSy-alice-key-0123456789' } });
  const ctx = ctxOf('alice'), job = chat(ctx, '第一句').catch(() => null);
  await until(() => outside.some((h) => h.startsWith('generativelanguage.googleapis.com')), 40_000);
  reap();
  await job;
  assert.deepEqual(asked, [], '没有拿它去问登录用的那个接口');
  assert.doesNotMatch(every(memberDir(alice)), /AIzaSy-alice-key/);
});
