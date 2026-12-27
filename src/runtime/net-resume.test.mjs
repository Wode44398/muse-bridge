// 网络中断后自动继续（net-resume.mjs）：分类、探测状态机、重放参数、作废与补送、落盘读回。
// 数据根指到临时目录；探测与时钟都是假的，不碰网络。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'net-resume-'));
process.env.BRIDGE_DATA_ROOT = root;
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen, findGenBySession } = await import('./gen.mjs');
const { busTap } = await import('./bus.mjs');
const RR = await import('./restart-resume.mjs');
const NR = await import('./net-resume.mjs');

const KEY = 'admin';
const MIN = 60_000;
const P = 'aaaaaaaa-0000-4000-8000-000000000001';
const REPLAY = { headers: { authorization: 'Bearer x' }, url: '/api/chat', body: { message: '很长的原话', attachments: ['C:/a.png'], model: 'claude-opus-5-5', effort: 'high', priority: 'later', worktree: true, outputStyle: 'Concise', limitResume: true, restartResume: 2 } };

// 假时钟：advance 逐个触发到点的计时器，每个之后让出几拍，等里面的异步走完
let clock, probes, answer, on, reports, replays, reply, bus;
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
function makeClock() {
  let now = 1_800_000_000_000, id = 0;
  const q = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { q.set(++id, { at: now + ms, fn }); return id; },
    clearTimeout: (t) => q.delete(t),
    get pending() { return q.size; },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...q].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        q.delete(next[0]);
        now = next[1].at;
        next[1].fn();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}
const plug = () => NR._setDepsForTest({
  probe: async () => { probes.push(clock.now()); return answer(); },
  now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
  enabledFor: () => on, hasTranscript: () => true,
});
const offBus = busTap((key, ev) => { if (ev?.type === 'net_resume') bus.push({ sid: ev.sessionId, state: ev.state }); });
test.after(() => { offBus?.(); NR._resetForTest(); });
test.beforeEach(() => {
  if (clock) NR._resetForTest();
  clock = makeClock(); probes = []; answer = () => false; on = true; reports = []; replays = []; bus = [];
  plug();
  NR.setNetResumeReporter((e, status) => reports.push({ sid: e.sid, status, text: e.report.text, family: e.family }));
  // 缺省的重放：真的登记一轮在跑
  reply = (rq) => { live(rq.body.sessionId); return { status: 200, res: { writableEnded: false, chunks: [] } }; };
  setQueueReplayer(async (rq) => { replays.push({ ...rq, at: clock.now() }); return reply(rq); });
});

// 重启续跑要认得出会话记录（位置同 SDK 的 projects 布局）
function restartOrphan(sid) {
  const cwd = path.join(root, 'ws-' + sid), configDir = path.join(root, 'cfg');
  const dir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, sid + '.jsonl'), '{}\n');
  return { key: KEY, sessionId: sid, startedAt: Date.now(), cwd, configDir, replay: REPLAY };
}

let n = 0;
const newSid = () => `${String(++n).padStart(8, '0')}-2222-4333-8444-555555555555`;
function live(sid, extra = {}) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), ...extra };
  tryStartGen(KEY, g);
  return g;
}
const fail = (sid, o = {}) => NR.noteNetFailure({ key: KEY, sid, replay: REPLAY, ...o });

// —— 分类 ——

const BLOCKED = "API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed: usually an unsupported region, or a VPN, proxy or hosting network · signing in again won't change this · check your VPN or network and retry · supported regions: https://anthropic.com/supported-countries";

test('算网络中断的：403 出口拦截、连不上、断开、超时、DNS、代理不通', () => {
  for (const s of [
    BLOCKED,
    'Failed to authenticate. API Error: 403 {"error":{"type":"forbidden","message":"Request not allowed"}}',
    'API Error: Connection error.',
    'API Error: Connection dropped (ECONNRESET)',
    'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
    "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    'API Error: No internet route — check your connection or VPN (ENETUNREACH)',
    "API Error: Couldn't connect through your proxy (ERR_PROXY_TUNNEL) — the proxy refused the tunnel",
    'API Error: Unable to connect to API. Check your internet connection',
    'API Error: Unable to connect to API (ConnectTimeout)',
    'API Error: Connection to the API was lost (ECONNRESET). This is usually temporary — try again.',
    'API Error: Connection lost mid-response. The response above may be incomplete.',
    'API Error: Request timed out. Check your internet connection and proxy settings',
    'Request timed out',
    'API Error: No response from API (waited 11m, then 15m on the retry). If a proxy …',
    'API Error: The response stopped arriving. The response above may be incomplete.',
    'API Error: 502 bridge 上游代理连不上 Anthropic：ECONNRESET. This is a server-side issue, usually temporary',
    new Error('Claude Code returned an error result: API Error: Connection error.'),
    new Error('getaddrinfo ENOTFOUND api.anthropic.com'),
    new Error('fetch failed'),
    Object.assign(new Error('request failed'), { cause: { code: 'ETIMEDOUT' } }),
  ]) assert.equal(NR.networkFailure(s), true, String(s));
});

test('不算的：鉴权、额度、普通 403、过载、模型、上下文、证书、CLI 自己退出、正文里提到的', () => {
  for (const s of [
    '', null, undefined,
    'Not logged in · Please run /login',
    'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
    'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"Your account does not have access to Claude Code."}}',
    'API Error: Request rejected (429) · rate limited',
    "You've hit your limit · resets 3pm",
    'API Error: 529 Overloaded. This is a server-side issue, usually temporary',
    'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}',
    'API Error: 502 上游返回 502：「某服务」的线路都连不上：ECONNRESET. This is a server-side issue',
    'API Error: Server error mid-response. The response above may be incomplete.',
    'API Error: The API is temporarily unavailable',
    'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: x"}}',
    'Prompt is too long',
    'API Error: Unable to connect to API: SSL certificate has expired',
    '刚才那次构建失败是因为 Connection error，已经重试通过。',
    new Error('Claude Code process exited with code 1'),
    new Error('write EPIPE'),
    new Error('write ECONNRESET'),
    new Error('connect ECONNREFUSED 127.0.0.1:8799'),
    new Error('Claude Code returned an error result: API Error: 529 Overloaded'),
  ]) assert.equal(NR.networkFailure(s), false, String(s));
});

test('探测应答：401 / 400 / 404 算到了官方接口；403 出口拦截、5xx、407 不算', () => {
  for (const s of [200, 400, 401, 404, 429]) assert.equal(NR.probePassed(s), true, String(s));
  for (const s of [0, 302, 403, 407, 451, 500, 502, 529]) assert.equal(NR.probePassed(s), false, String(s));
});

// —— 探测状态机 ——

test('没有条目不探测；有了从 15 秒起逐次放宽、封顶 2 分钟，几条共用一个循环', async () => {
  NR.initNetResume();
  await clock.advance(10 * MIN);
  assert.equal(probes.length, 0);
  assert.equal(clock.pending, 0);
  const t0 = clock.now();
  fail(newSid()); fail(newSid());
  assert.equal(clock.pending, 1);
  await clock.advance(20 * MIN);
  const gaps = probes.map((t, i) => (t - (i ? probes[i - 1] : t0)) / 1000);
  assert.deepEqual(gaps.slice(0, 7), [15, 22.5, 33.75, 50.625, 75.938, 113.907, 120]);
  assert.ok(gaps.slice(6).every((g) => g === 120));
  assert.equal(replays.length, 0);
});

test('连续两次通过才放行，中间断一次重新数；逐条错开 3 秒', async () => {
  const seq = [true, false, true, true];
  answer = () => seq.shift() ?? false;
  const a = newSid(), b = newSid();
  fail(a); fail(b);
  await clock.advance(15_000);
  assert.equal(probes.length, 1);
  await clock.advance(15_000);            // 没过：重新数
  assert.equal(probes.length, 2);
  await clock.advance(23_000);            // 过一次
  assert.equal(probes.length, 3);
  assert.equal(replays.length, 0);
  await clock.advance(15_000);            // 连着第二次
  assert.deepEqual(replays.map((r) => r.body.sessionId), [a]);
  await clock.advance(3_000);
  assert.deepEqual(replays.map((r) => r.body.sessionId), [a, b]);
  assert.equal(replays[1].at - replays[0].at, 3_000);
});

test('重放：正文换成续跑句、原请求专属的字段清掉、挂上 family 与次数', async () => {
  answer = () => true;
  const sid = newSid();
  assert.deepEqual(fail(sid, { family: { from: [P], calls: ['call_0123abcd'], user: true } }), { since: clock.now(), attempt: 0, status: 'waiting' });
  await clock.advance(31_000);
  assert.equal(replays.length, 1);
  const { headers, url, body, family } = replays[0];
  assert.equal(headers.authorization, 'Bearer x');
  assert.equal(url, '/api/chat');
  assert.equal(body.message, NR.NET_TEXT);
  assert.deepEqual(body.attachments, []);
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.netResume, 1);
  for (const k of ['priority', 'worktree', 'outputStyle', 'limitResume', 'restartResume']) assert.equal(body[k], undefined, k);
  assert.deepEqual(family, { origin: { kind: 'net', from: [P] }, calls: ['call_0123abcd'], userTouched: true });
  // 用户自己的轮：不挂 family
  const own = newSid();
  fail(own);
  await clock.advance(3 * MIN);
  assert.equal('family' in replays.find((r) => r.body.sessionId === own), false);
});

test('在续的那一轮：netWaiting 为空；正常收尾翻篇，又断网则次数累计、逐次多等；满 10 次放弃', async () => {
  answer = () => true;
  const sid = newSid();
  fail(sid);
  for (let i = 1; i <= 10; i++) {
    const t = clock.now();
    await clock.advance(12 * MIN);
    assert.equal(replays.length, i, `第 ${i} 次`);
    assert.equal(replays.at(-1).body.netResume, i);
    if (i > 1) assert.ok(replays.at(-1).at - t >= (i - 1) * MIN, '多等');
    assert.equal(NR.netWaiting(KEY, sid), null);
    const st = fail(sid);
    if (i < 10) assert.equal(st.attempt, i);
    else assert.equal(st, null, '用尽');
    if (st) NR.noteNetRearmed(KEY, sid); else NR.noteNetSettled(KEY, sid);
    findGenBySession(KEY, sid).done = true;
  }
  assert.equal(NR._entryForTest(KEY, sid), null);
  // 一轮正常收尾就清零
  fail(sid);
  await clock.advance(MIN);
  NR.noteNetSettled(KEY, sid);
  assert.equal(NR._entryForTest(KEY, sid), null);
  assert.equal(fail(sid).attempt, 0);
});

test('总线事件：在等 → 在续 → 清掉', async () => {
  answer = () => true;
  const sid = newSid();
  fail(sid);
  await clock.advance(MIN);
  NR.noteNetSettled(KEY, sid);
  assert.deepEqual(bus.filter((e) => e.sid === sid).map((e) => e.state && [e.state.status, e.state.attempt]), [['waiting', 0], ['resuming', 1], null]);
});

// —— 作废与补送 ——

test('失败汇报先扣着；人接手、设置关掉、超过 12 小时：作废并补送失败', async () => {
  const hold = (sid) => { fail(sid, { family: { from: [P], calls: [] } }); assert.equal(NR.holdNetReport(KEY, sid, { family: { from: [P], calls: ['call_0123abcd'] }, text: BLOCKED }), true); };
  const a = newSid();
  hold(a);
  assert.equal(reports.length, 0);
  assert.deepEqual(NR.noteNetTurnStart(KEY, a, { auto: false }), { family: null, note: '' });
  assert.equal(NR.netWaiting(KEY, a), null);
  assert.deepEqual(reports, [{ sid: a, status: 'failed', text: BLOCKED, family: { from: [P], calls: ['call_0123abcd'] } }]);

  const b = newSid();
  hold(b);
  on = false;
  await clock.advance(MIN);
  assert.equal(NR.netWaiting(KEY, b), null);
  assert.deepEqual(reports.map((r) => [r.sid, r.status]), [[a, 'failed'], [b, 'failed']]);
  assert.equal(fail(newSid()), null, '设置关着就不记');
  on = true;

  const c = newSid();
  hold(c);
  await clock.advance(12 * 60 * MIN - MIN);
  assert.ok(NR.netWaiting(KEY, c));
  await clock.advance(4 * MIN);
  assert.equal(NR.netWaiting(KEY, c), null);
  assert.equal(reports.at(-1).sid, c);
  assert.equal(replays.length, 0);
  await clock.advance(5 * MIN);
  assert.equal(clock.pending, 0, '没有条目了，循环停下');
});

test('没有条目就不扣汇报', () => {
  assert.equal(NR.holdNetReport(KEY, newSid(), { text: 'x' }), false);
});

test('停下：取消待续、按「已停下」补送；正在跑的这一轮之后断网也不续', async () => {
  answer = () => true;
  const sid = newSid();
  fail(sid);
  NR.holdNetReport(KEY, sid, { text: BLOCKED });
  assert.equal(NR.cancelNetResume(KEY, sid), true);
  assert.deepEqual(reports.map((r) => r.status), ['stopped']);
  assert.equal(NR.cancelNetResume(KEY, sid), false);
  // 还有一轮活着的：由它收尾时汇报，这里不送
  const s2 = newSid(), g = live(s2);
  fail(s2, { family: { from: [P], calls: ['call_0123abcd'] } });
  NR.holdNetReport(KEY, s2, { text: BLOCKED });
  assert.equal(NR.cancelNetResume(KEY, s2), true);
  assert.equal(reports.length, 1);
  assert.equal(g.netOff, true);
  assert.deepEqual([[...g.familyTouched], [...g.familyCalls]], [[P], ['call_0123abcd']]);
  await clock.advance(5 * MIN);
  assert.equal(replays.length, 0);
});

test('到点时会话自己已经在跑：不重放，等那一轮的结局；只是说完话在等后台任务的照发', async () => {
  answer = () => true;
  const busy = newSid(), held = newSid();
  live(busy);
  live(held, { idleHold: () => true });
  fail(busy); fail(held);
  reply = () => ({ status: 200, res: { writableEnded: true, chunks: [] } });
  await clock.advance(MIN);
  assert.deepEqual(replays.map((r) => r.body.sessionId), [held]);
  assert.equal(NR.netWaiting(KEY, busy), null);
  NR.noteNetSettled(KEY, busy, findGenBySession(KEY, busy));
  assert.equal(NR._entryForTest(KEY, busy), null);
});

test('别的会话先把它叫醒：那一轮接上被中断的 family 与说明，不再另发；它也没续成就接着等', async () => {
  answer = () => true;
  const sid = newSid(), peer = newSid();
  fail(sid, { family: { from: [P], calls: ['call_0123abcd'] } });
  NR.holdNetReport(KEY, sid, { text: BLOCKED });
  const onStart = () => {};
  const r = NR.noteNetTurnStart(KEY, sid, { auto: true, family: { origin: { kind: 'inbox', from: [peer] }, calls: ['call_ffffffff'], onStart } });
  assert.deepEqual(r.family, { origin: { kind: 'inbox', from: [peer, P] }, calls: ['call_ffffffff', 'call_0123abcd'], onStart });
  assert.match(r.note, /从中断的地方继续/);
  live(sid);
  await clock.advance(5 * MIN);
  assert.equal(replays.length, 0);
  // 真人这时接手：在跑的那一轮自己会汇报，不补送旧的
  NR.noteNetTurnStart(KEY, sid, { auto: false });
  assert.equal(reports.length, 0);

  // 叫醒没开成（一直没有活着的轮）：放回去接着等
  const s2 = newSid();
  fail(s2);
  NR.noteNetTurnStart(KEY, s2, { auto: true, family: { origin: { kind: 'inbox', from: [peer] } } });
  assert.equal(NR.netWaiting(KEY, s2), null);
  await clock.advance(5 * MIN);
  assert.deepEqual(replays.map((x) => x.body.sessionId), [s2]);
});

test('忙就过 10 秒再试，6 次不成才放弃并补送；别的错误立刻放弃', async () => {
  answer = () => true;
  const a = newSid(), b = newSid();
  reply = (rq) => ({ status: 200, res: { writableEnded: true, chunks: [`data: {"type":"error","kind":"${rq.body.sessionId === a ? 'busy' : 'quota'}","message":"不行"}\n\n`] } });
  fail(a); fail(b);
  NR.holdNetReport(KEY, a, { text: 'x' }); NR.holdNetReport(KEY, b, { text: 'x' });
  await clock.advance(35_000);
  assert.deepEqual(reports.map((r) => r.sid), [b]);
  assert.deepEqual(NR.netWaiting(KEY, a), { since: NR._entryForTest(KEY, a).since, attempt: 0 }, '没开跑的不算次数');
  await clock.advance(MIN);
  assert.equal(replays.filter((r) => r.body.sessionId === a).length, 6);
  assert.deepEqual(reports.map((r) => r.sid), [b, a]);
});

// —— 落盘 ——

test('落盘不带正文与附件；重启后接着等，在续的放回去，归重启续跑管的撤掉', async () => {
  const a = newSid(), b = newSid(), c = newSid(), d = newSid(), old = newSid();
  fail(old);
  await clock.advance(11 * 60 * MIN);
  fail(a, { family: { from: [P], calls: [] } }); fail(b); fail(c); fail(d);
  NR.holdNetReport(KEY, d, { text: BLOCKED });
  RR.initRestartResume([restartOrphan(c)], { enabledFor: () => true, delayMs: 1e9 });
  NR.holdNetReport(KEY, old, { text: BLOCKED });
  NR.noteNetTurnStart(KEY, b, { auto: true });
  const f = path.join(root, 'claude-net-resume.json');
  assert.ok(existsSync(f));
  const saved = JSON.parse(readFileSync(f, 'utf8')).entries[`${KEY}|${a}`];
  assert.equal(saved.replay.headers.authorization, 'Bearer x');
  assert.equal(saved.replay.body.message, undefined);
  assert.equal(saved.replay.body.attachments, undefined);

  NR._resetForTest({ wipe: false });
  await clock.advance(2 * 60 * MIN);   // 关机两小时
  // c 归重启续跑接手；d 的续跑被重启打断、重启续跑没接（设置关着）：不绕过去，补送汇报
  assert.equal(NR.initNetResume([{ key: KEY, sessionId: c }, { key: KEY, sessionId: d }]), 2);
  assert.deepEqual(reports.map((r) => [r.sid, r.status]), [[d, 'failed'], [old, 'failed']]);
  assert.ok(NR.netWaiting(KEY, a));
  assert.ok(NR.netWaiting(KEY, b));
  assert.equal(NR.netWaiting(KEY, c), null);
  answer = () => true;
  await clock.advance(MIN);
  assert.deepEqual(replays.map((r) => r.body.sessionId), [a, b]);
  assert.deepEqual(replays[0].family.origin, { kind: 'net', from: [P] });
  RR._resetForTest();
});

test('发出之后、开跑之前会话被停下：那次续跑不许再开', async () => {
  answer = () => true;
  const sid = newSid();
  reply = () => { NR.cancelNetResume(KEY, sid); return { status: 200, res: { writableEnded: true, chunks: [] } }; };
  fail(sid);
  await clock.advance(31_000);
  assert.equal(replays.length, 1);
  assert.equal(NR.netClaimed(KEY, sid), false);
  assert.equal(NR.noteNetTurnStart(KEY, sid, { auto: true, own: true }).gone, true);
  assert.equal(NR.noteNetTurnStart(KEY, sid, { auto: true }).gone, undefined);
});

test('设置按身份的数据目录读；没有请求身份、找不到会话记录都不续', async () => {
  const dataDir = path.join(root, 'u1');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, 'claude-settings.json'), JSON.stringify({ rev: 1, values: { autoResumeOnNetwork: false } }));
  NR._setDepsForTest({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, probe: async () => true });
  assert.equal(fail(newSid(), { dataDir }), null);
  assert.equal(fail(newSid(), { replay: null }), null);
  const sid = newSid();
  assert.ok(fail(sid, { dataDir: path.join(root, 'u2'), cwd: path.join(root, 'ws') }));
  await clock.advance(MIN);
  assert.equal(replays.length, 0);
  assert.equal(NR._entryForTest(KEY, sid), null);
});
