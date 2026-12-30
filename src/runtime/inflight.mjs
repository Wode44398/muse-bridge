// 在跑轮的落盘台账 + 「被中断」留痕。
//
// 为什么需要：gen.mjs 里的 gens 全在内存。进程一死，「这个会话正在跑一轮」这件事
// 就【没有任何人知道了】——2026-08-25 那次 ARM 深度研究就是这样：12:39 最后一个
// TaskUpdate 落进 transcript，12:41 进程消失，watchdog 90 秒后把服务拉回来，但新进程
// 手里是一张白纸：transcript 干干净净地断在一个 tool_result 上，没有任何异常记录，
// 前端只能靠 reconcile 连试 4 次「落盘慢半拍」再自行收敛，页面上则是一轮永远没有下文的
// 对话——用户看到的就是「Claude 干着干着消失了」。
//
// 修法：开跑时把这一轮写进 inflight-runs.json，收尾时销账。下次启动时文件里还剩着的
// 每一条，都是上一条命没来得及销账的轮（我们既然抢到了端口，上一个进程必定已经不在）：
//   ① 往它的 transcript 追加一条【和 CLI 自己写的 API Error 记录同构】的合成消息，
//      于是重开会话时那一轮末尾有一句明确的「本轮被中断」，而不是无声无息地断掉；
//   ② 同时记进 interrupted-runs.json，/api/attach 据此直接回一个终止事件，
//      前端当场收敛，不必再走 4 轮 behind 的兜底路径。
//
// 幂等：同一个会话重新开跑会清掉它的中断标记；transcript 尾部已经有标记就不再追加。
//
// 2026-10-28 起台账还记着这一轮的请求（replay：身份头 + 请求体，与限额续跑同一个形状）、身份数据目录与
// 「这是第几次自动续跑」，外加每分钟一次心跳（beat）：启动时 restart-resume.mjs 据此替用户把被中断的轮
// 接着跑下去（设置「服务器意外重启时 › 自动继续被中断的对话」）。身份头和 claude-limit-resume.json 同级，
// 文件已 gitignore，不出本机；interrupted-runs.json 只记显示用的字段，不带它。

import { existsSync, readFileSync, writeFileSync, appendFileSync, openSync, readSync, fstatSync, closeSync, renameSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sessionPaths } from './paths.mjs';

const MARK = 'bridge_interrupted';
const NOTE = '⚠️ 这一轮没跑完：服务器在它执行到一半时退出了（崩溃或重启），本轮被中断。'
  + '已经落盘的文件和已经写进记录的内容都还在——说一句「继续」就能从这里接着往下做。';
// 死在启动准备阶段（见 notePrep）：CLI 还没起来，用户刚发的那条既没交给 Claude、也不在会话记录里。
// 让人说「继续」的话，Claude 会接着更早的内容做，所以要说明得重新发送。
const UNDELIVERED = '⚠️ 这一轮没跑完：服务器在启动准备阶段退出（崩溃或重启），最后一条消息没有送达 Claude。此前的对话内容都还在，请重新发送这条消息。';
// 尾部读多少字节够找到最后一条记录。单条记录再大（含大段 tool_result）也远不到这个量级。
const TAIL_BYTES = 512 * 1024;
// 心跳间隔：有轮在跑时每分钟把台账重写一次（只是一个时间戳），下次启动据此估出上一条命大概死在什么时候。
const BEAT_MS = 60_000;
// 「被中断」标记留多久：transcript 里的中断留痕是永久的，这张表只为 attach 当场收敛和 overview 提醒，过了几天就没意义了。
const INT_TTL_MS = 3 * 24 * 3600_000;

let FILE = '';
let INT_FILE = '';
const _live = new Map();          // composite(key, sessionId) -> rec
// 中断标记同样按 caller 分区：和 findGenBySession 一样，一个身份只看得见自己的轮。
// 不分区的话，拿到别人的会话 id 就能从 /api/attach 探出「那一轮在跑什么」（userText）。
const _interrupted = new Map();   // composite(key, sessionId) -> { key, sessionId, at, startedAt, userText, undelivered? }

// 长度前缀的复合键：key 里带冒号（'u:名字'、'c:token'），拼接必须无歧义。
const idOf = (key, sessionId) => {
  const k = String(key || '');
  return k.length + ':' + k + ':' + String(sessionId || '');
};

// 小文件原子写：先写 .tmp 再 rename，避免进程正好死在写一半时留下半截 JSON。
function writeJson(file, value) {
  if (!file) return;
  const tmp = file + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, file);
  } catch { /* 台账是尽力而为：写不下去也绝不能影响正在跑的轮 */ }
}

function readJson(file) {
  try { const v = JSON.parse(readFileSync(file, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
}

// 这一轮是谁派的（会话协作，turn-ledger 交来的探针）：每次落盘现取——在跑时父会话插进来的消息、调用号也要记上，
// 重启后自动续跑的那一轮据此照「父会话派的」收尾（restart-resume.mjs）。探针不进台账对象本身，落盘时才求值。
const _probes = new Map();        // composite(key, sessionId) -> () => family 快照 | null
function withFamily(id, r) {
  const p = _probes.get(id);
  if (!p) return r;
  let fam = null;
  try { fam = p(); } catch {}
  return fam ? { ...r, family: fam } : r;
}
const persist = () => writeJson(FILE, [..._live.entries()].map(([id, r]) => withFamily(id, r)));
const persistInt = () => writeJson(INT_FILE, [..._interrupted.values()]);

// ---- 台账读写 -------------------------------------------------------------------

// 重放请求只留续跑用得上的：正文和附件续跑时都要换掉，不必每次重写台账都背着几十 KB 的提示词。
function slimReplay(rp) {
  if (!rp || !rp.headers) return null;
  const { message, attachments, ...body } = rp.body || {};
  return { headers: rp.headers, url: rp.url || '/api/chat', body };
}

// rec: { key, sessionId, userText, startedAt, cwd, configDir, agent, dataDir, replay, resume, familyProbe }
//   replay  这一轮的 /api/chat 请求（claude.mjs 的 limitReplay；插件沙箱 / 预热没有）
//   resume  这一轮本身是第几次「重启后自动续跑」（人发的 = 0）
//   familyProbe  可省：() => { from, calls, user? } | null，这一轮是哪些会话派的 / 插过话的（落盘时现取，见 withFamily）
export function beginInflight(rec) {
  if (!FILE || !rec || !rec.sessionId || !rec.key) return;
  const id = idOf(rec.key, rec.sessionId);
  // 先作废旧的中断标记再谈台账：这个会话既然又开跑了，attach 就不该再拿上一轮的中断
  // 去掐它。放在 has() 早退之前——同一轮重复 announce（新会话拿到 id 后会再播一次）
  // 时也要保证标记已经清掉。
  if (_interrupted.delete(id)) persistInt();
  if (_live.has(id)) return;
  if (typeof rec.familyProbe === 'function') _probes.set(id, rec.familyProbe); else _probes.delete(id);
  _live.set(id, {
    key: String(rec.key),
    sessionId: String(rec.sessionId),
    agent: rec.agent || 'claude',
    userText: String(rec.userText || '').slice(0, 300),
    startedAt: rec.startedAt || Date.now(),
    cwd: rec.cwd || '',
    configDir: rec.configDir || null,
    dataDir: rec.dataDir || '',
    replay: slimReplay(rec.replay),
    resume: Math.max(0, Number(rec.resume) || 0),
    ...(rec.auto ? { auto: true } : {}),
    beat: Date.now(),
    pid: process.pid,
  });
  persist();
  armBeat();
}

let beatTimer = null;
function armBeat() {
  if (beatTimer || !_live.size) return;
  beatTimer = setInterval(() => {
    if (!_live.size) { clearInterval(beatTimer); beatTimer = null; return; }
    const now = Date.now();
    for (const r of _live.values()) r.beat = now;
    persist();
  }, BEAT_MS);
  if (beatTimer.unref) beatTimer.unref();
}

export function endInflight(key, sessionId) {
  if (!FILE || !sessionId) return;
  const id = idOf(key, sessionId);
  _probes.delete(id);
  if (_live.delete(id)) persist();
}

// 这一轮在不在「启动准备」里（起 CLI 之前清理大会话的那一步，agents/claude/prepare-resume.mjs）。
// 进程死在这一步，下一条命就不自动续：再发一次还是先过这一步，多半又死在同一处。
export function notePrep(key, sessionId, on) {
  const r = _live.get(idOf(key, sessionId));
  if (!r || ('prep' in r) === !!on) return;
  if (on) r.prep = Date.now(); else delete r.prep;
  persist();
}

// /api/attach 用：这个 caller 的这个会话，上一轮是不是被【进程中途退出】掐掉的
//（没有 gen 可挂时才问）。
export function interruptedRun(key, sessionId) {
  return sessionId ? (_interrupted.get(idOf(key, sessionId)) || null) : null;
}
// agent 接口用（overview）：这个 caller 名下最近还挂着「被中断」的会话。只读，不清标记。
// 超过 INT_TTL_MS 的不报：没人回去看的旧会话（11-07 正式服还挂着 09-26 的）只会占 agent 上下文、引它去续跑早就不要的活。
export function interruptedRunsOf(key) {
  const k = String(key || '');
  const since = Date.now() - INT_TTL_MS;
  return [..._interrupted.values()].filter((r) => r && r.key === k && (r.resuming || (r.at || 0) >= since)).map((r) => ({ ...r }));
}
export const INTERRUPT_NOTE = NOTE;
export const UNDELIVERED_NOTE = UNDELIVERED;
// 排上了重启后自动续跑（restart-resume.mjs）时 attach 回的那句：别让人以为还得自己说「继续」。
export const RESUMING_NOTE = '⚠️ 这一轮没跑完：服务器在它执行到一半时退出了（崩溃或重启）。'
  + '服务器已经恢复，马上会自动让 Claude 从中断的地方接着做。';

// 前端已经看到并收敛过了就可以清掉——避免同一条中断在每次 attach 都再播一遍。
export function clearInterrupted(key, sessionId) {
  if (sessionId && _interrupted.delete(idOf(key, sessionId))) persistInt();
}

// 这个会话的中断排没排上自动续跑（只影响 attach 的说法）。续跑真开跑时 beginInflight 会把整条标记清掉。
export function setResuming(key, sessionId, on) {
  const it = sessionId ? _interrupted.get(idOf(key, sessionId)) : null;
  if (!it || !!it.resuming === !!on) return;
  if (on) it.resuming = true; else delete it.resuming;
  persistInt();
}

// ---- 启动时收尸 -----------------------------------------------------------------

export function initInflight(root) {
  FILE = path.join(root, 'inflight-runs.json');
  INT_FILE = path.join(root, 'interrupted-runs.json');
  // 盘上那份台账属于【上一条命】，本进程的在跑集合从零开始。
  _live.clear();
  _probes.clear();

  const since = Date.now() - INT_TTL_MS;
  const saved = readJson(INT_FILE);
  for (const r of saved) {
    if (r && r.sessionId && (r.resuming || (r.at || 0) >= since)) _interrupted.set(idOf(r.key, r.sessionId), r);
  }
  if (_interrupted.size !== saved.length) persistInt();

  const orphans = readJson(FILE).filter((r) => r && r.sessionId);
  // 先清台账再留痕：留痕万一抛了，也不会在下次启动时被当成新的孤儿重复标记。
  writeJson(FILE, []);
  for (const rec of orphans) {
    try { markInterrupted(rec); }
    catch (e) { console.error('[inflight] 中断留痕失败 session=' + rec.sessionId + ':', e && e.message); }
  }
  if (orphans.length) {
    console.log(`[inflight] 上一条命有 ${orphans.length} 轮没跑完（进程中途退出），已在 transcript 留下「被中断」`);
    for (const r of orphans) console.log(`[inflight]   session=${r.sessionId} 开跑于 ${new Date(r.startedAt || 0).toLocaleString()} :: ${String(r.userText || '').slice(0, 60)}`);
  }
  return orphans;
}

function markInterrupted(rec) {
  // 服务端自动发的那几种（beginInflight 的 auto）没送达不算：那不是用户的话，说一句「继续」就是重新发送
  const undelivered = !!rec.prep && !rec.auto;
  _interrupted.set(idOf(rec.key, rec.sessionId), {
    key: String(rec.key || ''),
    sessionId: String(rec.sessionId),
    at: Date.now(),
    startedAt: rec.startedAt || 0,
    userText: String(rec.userText || '').slice(0, 300),
    ...(undelivered ? { undelivered } : {}),
  });
  persistInt();
  appendTranscriptMarker(rec, undelivered ? UNDELIVERED : NOTE);
}

// ---- transcript 留痕 -------------------------------------------------------------

// 只读文件尾部：transcript 动辄几 MB，为了拿最后一条记录整份读进来不划算。
function readTail(file, bytes = TAIL_BYTES) {
  let fd = -1;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.allocUnsafe(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } catch { return ''; }
  finally { if (fd >= 0) { try { closeSync(fd); } catch {} } }
}

// 追加一条与 CLI 自己写的 API Error 记录同构的合成 assistant 消息。
// 同构很重要：`model:"<synthetic>"` + `isApiErrorMessage:true` 正是 Claude Code 写
// 「API Error: 529 Overloaded」那类本地错误气泡用的形状，CLI 自己 resume 时按错误气泡
// 处理，bridge 的历史渲染则原样当成一条 assistant 文本显示出来。链上挂在文件最后一条
// 带 uuid 的记录后面（CLI 注入 "Continue from where you left off." 时挂的也是 attachment）。
function appendTranscriptMarker(rec, note) {
  const p = sessionPaths(rec.sessionId, rec.cwd, rec.configDir || null);
  if (!p || !existsSync(p.file)) return;

  const lines = readTail(p.file).split('\n');
  let last = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i].trim();
    if (!s) continue;
    let o; try { o = JSON.parse(s); } catch { continue; }   // 尾部截断的半行：跳过
    // 已经标过了，幂等退出；上一条让人说「继续」、这次是接着发的消息没送达，还得再说一次
    if (o && o.error === MARK && (note === NOTE || o.message?.content?.[0]?.text === note)) return;
    if (o && o.uuid && (o.type === 'assistant' || o.type === 'user' || o.type === 'attachment')) { last = o; break; }
  }
  if (!last) return;   // 找不到可挂的父记录就不硬写，宁可不留痕也不写坏这份 transcript

  const line = JSON.stringify({
    parentUuid: last.uuid,
    isSidechain: false,
    type: 'assistant',
    uuid: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    message: {
      id: 'msg_bridge_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20),
      container: null,
      model: '<synthetic>',
      role: 'assistant',
      stop_details: null,
      stop_reason: 'stop_sequence',
      stop_sequence: '',
      type: 'message',
      usage: {
        input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
        server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
        service_tier: null,
        cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
        inference_geo: null, iterations: null, speed: null,
      },
      content: [{ type: 'text', text: note }],
      context_management: null,
    },
    isApiErrorMessage: true,
    error: MARK,
    userType: last.userType || 'external',
    entrypoint: last.entrypoint || 'sdk-ts',
    cwd: last.cwd || rec.cwd || '',
    sessionId: rec.sessionId,
    version: last.version || '',
    gitBranch: last.gitBranch || '',
  });
  appendFileSync(p.file, line + '\n');
}
