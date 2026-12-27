// 网络中断后自动继续（设置 › Claude「网络中断时 › 网络恢复后自动继续」，默认开）。
//
// 出口断了、代理节点被拒（403 地区拦截）时，在跑的会话会一起停在报错上，等人回来逐个叫醒。这里替人等：
// 一轮以网络类错误收尾就记一条待续，探到网络恢复后在服务端替用户发一句「继续」。发法与限额续跑、重启续跑相同——
// 经 claude-queue.replayChat 把那一轮的 /api/chat 重放一次，正看着这个会话的设备由 run.start 自动挂上直播。
//
// 护栏：
//   · 只认确凿的网络错误（networkFailure），认不准的一律按不是：误判会变成对着鉴权、额度、模型错误反复重发。
//   · 全局只有一个探测循环，有条目才跑；连续两次通过才放行，免得在时断时续的节点上来回开跑。
//   · 同一会话连续因断网续跑最多 10 次，第二次起逐次多等一会：探测走的是另一条连接，可能它通了、真请求还是被拦。
//   · 真人发了新消息、会话被停下、设置关了、超过 12 小时，条目作废。会话自己已经又跑起来的不重放，看那一轮的结局。
//   · 子会话的失败汇报先扣着（holdNetReport）：父会话多半同样断着网，报过去只会把它一次次叫醒。放弃续跑时再补送。
//   · 别的会话在这期间把它叫醒了：那一轮就当作续跑——带上被中断那一轮的 family，条目留着等它的结局。
//   · 清单落盘（DATA_ROOT/claude-net-resume.json，含身份头，已 gitignore）：重启后接着等，所以不必为它们推迟重启。
import path from 'node:path';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { DATA_ROOT, sessionPaths } from './paths.mjs';
import { busPublish } from './bus.mjs';
import { findGenBySession } from './gen.mjs';
import { replayChat } from './claude-queue.mjs';
import { getClaudeSettings } from './claude-settings.mjs';
import { restartPending } from './restart-resume.mjs';
import { freshDispatcher } from './net-proxy.mjs';

const MAX_ATTEMPTS = 10;
const GIVE_UP_MS = 12 * 3600_000;
const PROBE_MIN_MS = 15_000;
const PROBE_MAX_MS = 2 * 60_000;
const PROBE_GROW = 1.5;
const PASSES = 2;                     // 连续通过这么多次才算恢复
const PROBE_TIMEOUT_MS = 10_000;
const STAGGER_MS = 3_000;             // 多个会话错开发，别同一秒冷起一串 CLI
const AGAIN_MS = 60_000;              // 已续跑过 n 次的，再等 n 分钟（封顶下一行）才放行
const AGAIN_MAX_MS = 10 * 60_000;
const RETRY_MS = 10_000;              // 重放口还没好 / 并发满了：隔这么久再试
const MAX_TRIES = 6;
const START_WAIT_MS = 8_000;          // SSE 头 200 之后也可能紧跟一个错误帧就收了：最多等这么久看它真的开跑
const STALE_FIRE_MS = 60_000;         // 标成「在续」却一直没有活着的轮：那次开跑没成，放回去接着等

/** 续跑时发给模型的那句话。 */
export const NET_TEXT = '刚才网络中断，现在已恢复，请从中断的地方继续；中断前在跑的命令、后台任务可能没跑完，先核对现状。';
/** 别的会话的消息先把它叫醒时，附在那条消息后面的一句。 */
const NET_NOTE = '（上一轮因网络中断没有做完：处理完上面的内容后，请从中断的地方继续；中断前在跑的命令、后台任务可能没跑完，先核对现状。）';

// —— 分类 ——

// CLI 报连接问题的固定开头（claude.exe 2.1.3xx 的 formatApiErrorMessage 与流中断那几句）。只认开头：回答正文里提到这些词不算。
const LINK_LOST = new RegExp('^(?:' + [
  'Request blocked before it reached Anthropic',
  'Connection error\\b', 'Connection dropped\\b', 'Connection refused\\b', 'Connection lost\\b',
  'Connection to the API was lost', 'Connection closed before the response finished',
  "Can['’]t reach the API server", 'No internet route', "Couldn['’]t connect through your proxy", 'Unable to connect to API',
  'Request timed out', 'No response from API',
  'The response stopped arriving', 'The response stalled before', 'Part of the response never arrived',
  'Your computer went to sleep',
].join('|') + ')', 'i');
// 证书问题是配置错误，等多久都不会自己好
const CERT = /\bSSL\b|certificate/i;
// SDK 抛出来的异常里的系统错误码。本机回环地址的不算：那是 bridge 自己的某个服务没起来
const NET_CODE = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET))\b|\bfetch failed\b|\bsocket hang up\b/i;
// 写不进 CLI 的管道、CLI 自己退出，也会带 ECONNRESET 之类的码，与网络无关
const LOCAL = /\b(?:write|spawn)\s+E[A-Z]+\b|\bEPIPE\b|exited with code|127\.0\.0\.1|localhost|\[?::1\]?/i;

/**
 * 这段错误是不是「网络类中断」。raw = CLI 的 result 文字，或 SDK 抛出的异常对象。
 * 带 HTTP 状态码的都是上游答复过的（鉴权、额度、过载、普通 403……），不算；例外只有两种：
 * 按出口地址拒绝的 403，和 bridge 自己的上游代理连不上 Anthropic 时回给 CLI 的 502。
 */
export function networkFailure(raw) {
  const thrown = !!raw && typeof raw === 'object';
  let s = String(raw == null ? '' : (thrown ? raw.message || '' : raw)).trim();
  s = s.replace(/^Claude Code returned an error result:\s*/i, '').replace(/^Failed to authenticate\.?\s*/i, '');
  const api = /^API Error:?\s*/i.test(s);
  s = s.replace(/^API Error:?\s*/i, '');
  if (!s) return false;
  if (/^403\b/.test(s)) return /request not allowed/i.test(s);
  if (/^502\b/.test(s)) return /bridge 上游代理连不上 Anthropic/.test(s);
  if (/^\(?\d{3}\b/.test(s)) return false;
  if (LINK_LOST.test(s)) return !CERT.test(s);
  if (!thrown || api) return false;
  const code = String((raw.cause && raw.cause.code) || raw.code || '');
  return !LOCAL.test(s) && (NET_CODE.test(s) || NET_CODE.test(code));
}

// —— 探测 ——

const UPSTREAM = String(process.env.BRIDGE_CLAUDE_UPSTREAM || 'https://api.anthropic.com').replace(/\/+$/, '');

/** 官方接口对这个不带凭据的请求回了什么 → 算不算通。401 是正常答复；403 是按出口地址拒绝；5xx 是对面有问题，也先不续。 */
export const probePassed = (status) => (status >= 200 && status < 300) || [400, 401, 404, 405, 429].includes(status);

// 不带任何凭据的轻请求，不花额度。每次新建连接、用完即弃：断网时留在连接池里的旧连接多半已经死了，借来探不准；
// 也不碰订阅号上游代理那个连接池（那条路 bridge 不另发自己的请求）。
async function probeAnthropic() {
  const dispatcher = freshDispatcher();
  const ac = new AbortController();
  let timer;
  const ask = fetch(UPSTREAM + '/v1/models?limit=1', {
    headers: { 'anthropic-version': '2023-06-01' }, redirect: 'manual', signal: ac.signal, ...(dispatcher ? { dispatcher } : {}),
  }).then((r) => { r.body?.cancel().catch(() => {}); return probePassed(r.status); }, () => false);
  try {
    // 超时要能直接赢下来：DNS / 建连阶段的请求 abort 不一定立刻掐得断
    return await Promise.race([ask, new Promise((r) => { timer = setTimeout(() => r(false), PROBE_TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
    ac.abort();
    dispatcher?.destroy().catch(() => {});
  }
}

// —— 状态 ——

const defaultDeps = {
  probe: probeAnthropic,
  now: () => Date.now(),
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimeout: (t) => clearTimeout(t),
  // 只看身份的数据目录（同 restart-resume）
  enabledFor: (e) => getClaudeSettings({ dataDir: e.dataDir || '' }).autoResumeOnNetwork !== false,
  hasTranscript: (e) => { const p = sessionPaths(e.sid, e.cwd, e.configDir || null); return !!p && existsSync(p.file); },
};
let deps = { ...defaultDeps };

let file = '';
// entries: `${key}|${sid}` → { key, sid, replay, family, dataDir, cwd, configDir, since, after, attempt, firing, firedAt, report }
//   firing = 续跑的那一轮（或别的会话先叫起来的那一轮）已经在跑，等它的结局；report = 扣着没送的失败汇报 { text }
let state = { entries: {} };
const fires = new Map();   // 已放行、错开排着发的
const tries = new Map();
const loop = { timer: null, gap: PROBE_MIN_MS, passes: 0, nextAt: 0, busy: false };
const K = (key, sid) => key + '|' + sid;
const short = (sid) => String(sid || '').slice(0, 8);
const all = () => Object.entries(state.entries);

// 放弃续跑时把扣下的失败汇报补送出去（agents/claude/net-interrupt.mjs 注入；直接引会话协作会成环）
let reporter = null;
export function setNetResumeReporter(fn) { reporter = typeof fn === 'function' ? fn : null; }

function load() {
  if (file) return;
  file = path.join(DATA_ROOT, 'claude-net-resume.json');
  try {
    if (existsSync(file)) {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      state = { entries: j && j.entries && typeof j.entries === 'object' ? j.entries : {} };
    }
  } catch { state = { entries: {} }; }
}
function save() {
  try {
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, file);
  } catch (e) { console.log('[net-resume] 落盘失败:', e && e.message); }
}

// 前端看的一份（不含身份头）
const view = (e) => (e ? { since: e.since, attempt: e.attempt || 0, status: e.firing ? 'resuming' : 'waiting' } : null);
const publish = (e, st = view(e)) => busPublish(e.key, { type: 'net_resume', sessionId: e.sid, state: st });

function unfire(k) { const t = fires.get(k); if (t !== undefined) deps.clearTimeout(t); fires.delete(k); }

// 会话有一轮活着（空闲压缩那种维护动作不算）：被中断的活由它的结局来答，把 family 接上去，不另外补送
function handOver(e) {
  const g = liveGen(e);
  if (!g || (g.family && g.family.origin && g.family.origin.kind === 'idle-compact')) return false;
  adoptFamily(g, e.family);
  return true;
}
function adoptFamily(g, f) {
  if (!f) return;
  for (const s of f.from || []) (g.familyTouched ||= new Set()).add(s);
  for (const c of f.calls || []) (g.familyCalls ||= new Set()).add(c);
  if (f.user) g.userTouched = true;
}

// 条目作废。report：扣着的汇报怎么补送（'failed' | 'stopped'，空 = 不送）。有活着的轮就由它汇报；
// 标着「在续」但还没占到位的照样补送——条目一撤，那次续跑就不许开了（netClaimed）。
function drop(k, why, report = '') {
  const e = state.entries[k];
  if (!e) return;
  unfire(k); tries.delete(k);
  delete state.entries[k];
  save();
  publish(e, null);
  if (why) console.log(`[net-resume] ${short(e.sid)} 不再等待网络恢复（${why}）`);
  if (report && !handOver(e) && e.report && reporter) {
    try { reporter(e, report); } catch (err) { console.log('[net-resume] 补送汇报出错:', err && err.message); }
  }
}

// 会话 id 与调用号去重合并（会话协作 turnFamilyOf 的形状 { from, calls, user? }）
function mergeFamily(a, b) {
  if (!a && !b) return null;
  const uni = (x, y) => [...new Set([...(x || []), ...(y || [])])].slice(0, 20);
  const from = uni(a?.from, b?.from), calls = uni(a?.calls, b?.calls);
  return from.length || calls.length ? { from, calls, ...(a?.user || b?.user ? { user: true } : {}) } : null;
}
/** 落盘的那份 → 挂在一轮上的 family：不附收件箱、不清连续计数，from 含父会话时照「父会话派的」汇报（同 restart-resume）。 */
export function netFamily(f) {
  if (!f) return null;
  return { origin: { kind: 'net', from: [...(f.from || [])] }, calls: [...(f.calls || [])], ...(f.user ? { userTouched: true } : {}) };
}

// —— 探测循环 ——

function schedule(ms) {
  if (loop.timer) deps.clearTimeout(loop.timer);
  loop.nextAt = deps.now() + ms;
  loop.timer = deps.setTimeout(() => { loop.timer = null; tick().catch((e) => console.log('[net-resume] 探测出错:', e && e.message)); }, ms);
}
function wakeLoop() {
  loop.gap = PROBE_MIN_MS;
  loop.passes = 0;
  if (!loop.busy) schedule(PROBE_MIN_MS);
}

const liveGen = (e) => { const g = findGenBySession(e.key, e.sid); return g && !g.done ? g : null; };
// 说完话、只在等后台任务的会话接得住新的一轮（挂起接力），不算「已经在跑」
const idleHold = (g) => typeof g.idleHold === 'function' && !!g.idleHold();

function housekeep() {
  const now = deps.now();
  for (const [k, e] of all()) {
    if (e.firing) {
      if (now - (e.firedAt || 0) > STALE_FIRE_MS && !liveGen(e)) { e.firing = false; save(); publish(e); }
    } else if (now - e.since > GIVE_UP_MS) drop(k, '已超过 12 小时', 'failed');
    else if (!enabledFor(e)) drop(k, '设置已关', 'failed');
  }
}
// 没有能放行的条目时歇多久：等到最早能放行的那条，没有就两分钟后再看
function restMs() {
  const now = deps.now();
  const left = all().filter(([k, e]) => !e.firing && !fires.has(k)).map(([, e]) => e.after - now);
  return Math.max(1_000, Math.min(PROBE_MAX_MS, ...left));
}
const enabledFor = (e) => { try { return deps.enabledFor(e) !== false; } catch { return true; } };

async function tick() {
  if (loop.busy) return;
  housekeep();
  const waiting = all().filter(([k, e]) => !e.firing && !fires.has(k));
  if (!all().length) { loop.nextAt = 0; return; }
  const now = deps.now();
  if (!waiting.some(([, e]) => e.after <= now)) {
    // 眼下没有能放行的（都在续、或刚续过还要多等一会）：不发探测，过一会再看
    schedule(restMs());
    return;
  }
  let ok = false;
  const gap = loop.gap;
  loop.busy = true;
  try { ok = (await deps.probe()) === true; } catch {} finally { loop.busy = false; }
  if (!ok) {
    loop.passes = 0;
    // 探测途中又有会话断网会把间隔拨回起点（wakeLoop），那就不放宽
    if (loop.gap >= gap) loop.gap = Math.min(PROBE_MAX_MS, Math.round(gap * PROBE_GROW));
    schedule(loop.gap);
    return;
  }
  loop.passes += 1;
  if (loop.passes < PASSES) { schedule(PROBE_MIN_MS); return; }
  loop.passes = 0;
  loop.gap = PROBE_MIN_MS;
  const due = all().filter(([k, e]) => !e.firing && !fires.has(k) && e.after <= deps.now());
  if (due.length) console.log(`[net-resume] 网络已恢复，${due.length} 个会话将依次自动继续`);
  due.forEach(([k], i) => queueFire(k, i * STAGGER_MS));
  schedule(restMs());
}

function queueFire(k, ms) {
  unfire(k);
  fires.set(k, deps.setTimeout(() => { fires.delete(k); fire(k).catch((e) => console.log('[net-resume] 发送出错:', e && e.message)); }, ms));
}

async function fire(k) {
  const e = state.entries[k];
  if (!e || e.firing) return;
  if (!enabledFor(e)) return drop(k, '设置已关', 'failed');
  if (!deps.hasTranscript(e)) return drop(k, '找不到会话记录', 'failed');
  const before = findGenBySession(e.key, e.sid);
  if (before && !before.done && !idleHold(before)) {
    // 它自己又跑起来了（后台任务完成的通知、别的终端发来的消息）：不重放，那一轮的结局算数
    e.firing = true;
    e.firedAt = deps.now();
    save();
    return publish(e);
  }
  e.attempt += 1;
  e.firing = true;
  e.firedAt = deps.now();
  save();
  publish(e);
  const { headers, url, body } = e.replay;
  let r;
  try {
    r = await replayChat({
      headers, url: url || '/api/chat',
      // 清掉只属于原请求的东西（同 restart-resume）
      body: {
        ...body, sessionId: e.sid, message: NET_TEXT, attachments: [],
        priority: undefined, worktree: undefined, outputStyle: undefined, limitResume: undefined, restartResume: undefined,
        netResume: e.attempt,
      },
      ...(e.family ? { family: netFamily(e.family) } : {}),
    });
  } catch (err) { r = { status: 500, detail: String((err && err.message) || err) }; }
  // 没开跑成：这一次不算数，放回去；busy / 重放口没就绪的过一会再试，别的错误交还给人
  const failed = (why, again) => {
    if (state.entries[k] !== e || !e.firing) return;
    e.attempt -= 1;
    e.firing = false;
    const n = (tries.get(k) || 0) + 1;
    tries.set(k, n);
    if (!again || n >= MAX_TRIES) return drop(k, why, 'failed');
    save();
    publish(e);
    queueFire(k, RETRY_MS);
  };
  if (!r || !r.status) return failed('重放口未就绪', true);
  if (r.status >= 400) {
    let why = `状态 ${r.status}`;
    try { const j = JSON.parse(r.detail || '{}'); if (j.error) why += '：' + j.error; } catch {}
    return failed('没能发出，' + why, false);
  }
  const t0 = Date.now();
  while (Date.now() - t0 < START_WAIT_MS) {
    const g = findGenBySession(e.key, e.sid);
    if (g && g !== before) break;
    if (r.res && r.res.writableEnded) {
      const txt = (r.res.chunks || []).join('');
      if (/"type":"error"/.test(txt)) {
        const m = txt.match(/"message":"([^"]{1,300})"/);
        return failed('没能开跑：' + (m ? m[1] : '未知原因'), /"kind":"busy"/.test(txt));
      }
      break;
    }
    await new Promise((res) => setTimeout(res, 120));
  }
  tries.delete(k);
  console.log(`[net-resume] ${short(e.sid)} 网络恢复，已自动继续（第 ${e.attempt} 次）`);
}

// —— 一轮的边界（agents/claude 调）——

/**
 * 一轮（或挂起的一段）以网络类错误收尾：记一条待续。返回 { since, attempt, status }；
 * 不续（设置关着、没有重放身份、次数用尽）返回 null，调用方照普通错误处理。
 */
export function noteNetFailure({ key, sid, replay, family = null, dataDir = '', cwd = '', configDir = null }) {
  load();
  const k = K(key, sid);
  const prev = state.entries[k];
  // 不续的，旧条目留给调用方接着调的 noteNetSettled 收：它要把被中断的活接到这一轮上，才报得出去
  if (!replay || !replay.headers || !enabledFor({ dataDir })) return null;
  const attempt = prev ? prev.attempt || 0 : 0;
  if (attempt >= MAX_ATTEMPTS) { console.log(`[net-resume] ${short(sid)} 又断在网络上，已连续自动继续 ${MAX_ATTEMPTS} 次，不再继续`); return null; }
  const now = deps.now();
  const { message: _m, attachments: _a, ...body } = replay.body || {};
  unfire(k);
  const e = state.entries[k] = {
    key, sid, replay: { headers: replay.headers, url: replay.url || '/api/chat', body },
    family: mergeFamily(prev && prev.family, family), dataDir, cwd, configDir,
    // 续跑过又断的从头计时；同一次断网里再报一次错的不重计
    since: prev && !prev.firing ? prev.since : now,
    after: now + Math.min(attempt * AGAIN_MS, AGAIN_MAX_MS),
    attempt, firing: false, report: (prev && prev.report) || null,
  };
  save();
  publish(e);
  console.log(`[net-resume] ${short(sid)} 网络中断，恢复后自动继续${attempt ? `（已连续 ${attempt} 次）` : ''}`);
  wakeLoop();
  return view(e);
}

/**
 * 这个会话要开跑新一轮了。真人发的（auto 为假）：条目作废，扣着的失败汇报补送。
 * 自动发起的（own = 本模块自己的续跑，或别的会话把它叫醒）：那一轮接上被中断的活。quiet = 消息里已经说了要继续，不附说明。
 * 返回 { family, note, gone }：family = 这一轮该挂的，note = 要附在消息后面的一句（可能为空），
 * gone = 本模块发的续跑，条目却在路上被撤了（会话刚被停下）：不许再开跑。
 */
export function noteNetTurnStart(key, sid, { auto = false, own = false, quiet = false, family = null } = {}) {
  load();
  const k = K(key, sid);
  const e = state.entries[k];
  if (own && !netClaimed(key, sid)) return { family, note: '', gone: true };
  if (!e) return { family, note: '' };
  if (!auto) { drop(k, '用户已接手', 'failed'); return { family, note: '' }; }
  unfire(k);
  e.firing = true;
  e.firedAt = deps.now();
  save();
  publish(e);
  let fam = family;
  if (e.family) {
    if (!family || !family.origin) fam = netFamily(e.family);
    else {
      const m = mergeFamily({ from: family.origin.from, calls: family.calls }, e.family);
      fam = { ...family, origin: { ...family.origin, from: m.from }, calls: m.calls, ...(e.family.user ? { userTouched: true } : {}) };
    }
  }
  return { family: fam, note: quiet || own ? '' : NET_NOTE };
}
/** 本模块发出的那次续跑还算数吗（发出到占位之间可能要等旧进程退，这时会话可能被停下）。 */
export function netClaimed(key, sid) { load(); return state.entries[K(key, sid)]?.firing === true; }

/**
 * 会话跑出了一个不是断网的结局（答完一段，或别的错误）：断网那件事翻篇。gen = 跑出它的那一轮——
 * 它可能不是经请求开的（CLI 自己被后台通知叫起来），被中断的活在这里接上，由它汇报、结案。
 */
export function noteNetSettled(key, sid, gen = null) {
  load();
  const k = K(key, sid);
  const e = state.entries[k];
  if (!e) return;
  if (gen) adoptFamily(gen, e.family);
  drop(k, '');
}
/** 一轮以断网收尾并结清了：条目回到「在等」。 */
export function noteNetRearmed(key, sid) {
  load();
  const e = state.entries[K(key, sid)];
  if (e && e.firing) { e.firing = false; save(); publish(e); }
}

/**
 * 子会话的失败汇报要不要先扣着（session-family/turn.mjs 收尾时问）。排着自动续就扣下，返回 true：
 * 这一轮的调用也不结案，由续跑的那一轮接着答。
 */
export function holdNetReport(key, sid, { family = null, text = '' } = {}) {
  load();
  const e = state.entries[K(key, sid)];
  if (!e) return false;
  e.family = mergeFamily(e.family, family);
  e.report = { text: String(text || '').slice(0, 2_000) };
  save();
  return true;
}

// —— 对外 ——

/** 这个会话在等网络恢复吗：null | { since, attempt }。续跑的那一轮已经开跑时回 null（它在跑）。 */
export function netWaiting(key, sid) {
  load();
  const e = state.entries[K(key, sid)];
  return e && !e.firing ? { since: e.since, attempt: e.attempt || 0 } : null;
}

/** 会话被停下：取消等着的续跑，正在跑的这一轮之后再断网也不续。返回原来是不是在等。 */
export function cancelNetResume(key, sid) {
  load();
  const g = findGenBySession(key, sid);
  if (g && !g.done) g.netOff = true;
  const k = K(key, sid);
  const had = !!state.entries[k];
  drop(k, '会话已停止', 'stopped');
  return had;
}

/** 有会话在等时，下一次探测的时刻（独立实例的平台据此别让它睡过去）。 */
export const netProbeTimes = () => (all().some(([, e]) => !e.firing) ? [loop.nextAt || deps.now()] : []);

/**
 * 服务启动：接着等（要排在 initRestartResume 之后）。orphans = initInflight 返回的上一条命没跑完的轮：
 * 重启续跑接手的让给它；它没接的（设置关着、次数用尽）也不由这里绕过去，补送汇报后作罢。
 */
export function initNetResume(orphans = []) {
  load();
  for (const [, e] of all()) e.firing = false;
  save();
  for (const rec of orphans || []) {
    if (!rec || !rec.key || !rec.sessionId) continue;
    const taken = restartPending(rec.key, rec.sessionId);
    drop(K(rec.key, rec.sessionId), taken ? '改由重启后自动继续处理' : '服务重启打断了续跑', taken ? '' : 'failed');
  }
  housekeep();
  const n = all().length;
  if (n) { console.log(`[net-resume] ${n} 个会话在等待网络恢复`); wakeLoop(); }
  return n;
}

// —— 单测用 ——
export function _setDepsForTest(o) { deps = { ...defaultDeps, ...(o || {}) }; }
export const _entryForTest = (key, sid) => { load(); return state.entries[K(key, sid)] || null; };
/** 丢掉内存里的一切，下次从盘上重读（模拟重启）；wipe = 连盘上的一起清。 */
export function _resetForTest({ wipe = true } = {}) {
  if (wipe) { load(); state = { entries: {} }; save(); }
  for (const k of [...fires.keys()]) unfire(k);
  if (loop.timer) deps.clearTimeout(loop.timer);
  Object.assign(loop, { timer: null, gap: PROBE_MIN_MS, passes: 0, nextAt: 0, busy: false });
  tries.clear();
  file = '';
  state = { entries: {} };
}
