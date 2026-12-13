// 输出速度（tok/s）：Claude 分页状态行、子 agent 行、工作流卡 / 详情里那个「每秒出多少 token」的数。
//
// 三个来源，口径各自说清：
//   · 主线程（makeStreamRate）：SDK 的 stream_event 逐帧到，能精确算。每条 API 消息的生成时长 =
//     首个内容块开始 → message_delta（流尾，带这条消息最终的 output_tokens），速度 = 输出 / 生成时长，
//     不含排队与首字前的等待（TTFT）。流到一半的读数是粗估：已流出的字符按「中日韩字 0.8、其余 0.27
//     token/字」折算，再乘每条消息收尾时用真实 output_tokens 校准出的系数；思考内容被隐去时只看得见正文，
//     粗估照样按可见部分算，收尾那一下再改回真值。
//   · 子 agent / 工作流 agent（makeTranscriptRate + tailTranscript）：它们的流增量不转发，只能读转录
//     <会话>/subagents[/workflows/<wf>]/agent-<id>.jsonl：api-request 行的时间戳 = 这次请求发出，
//     同一 message.id 的最后一个 assistant 块的时间戳 = 这条消息结束，usage.output_tokens 每块都是终值
//     （12-09 实测 1000+ 条消息无一例外）。所以这里的生成时长【含】首字前等待——同一个模型，子 agent
//     的读数会比主线程低一点（本机 Qwen 这类首字慢的低得多）。只读新增字节；api-request-blob 之类的大行
//     只看行头认类型，不解析。
//   · 工作流聚合（workflowRate）：所有 agent 的消息按 [请求发出, 消息结束] 均摊到时间轴上，最近 12 秒
//     的吞吐 = 现值；还在生成的请求（发了请求、还没落 assistant）按这个 agent 上一条的速度补进窗口，
//     不然窗口尾巴永远少半截。全程均值 = 总输出 / 墙钟时长；曲线按桶给（≤90 桶）。
//
// 收尾的值落一份到 <数据根>/claude-rates/<会话>.json（saveRates），历史重建（刷新、换设备）从这里读回，
// 刷新前后同一张卡不丢数。只落数字，不落内容。

import { openSync, readSync, closeSync, fstatSync, statSync, readFileSync, writeFileSync, mkdirSync, renameSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from './paths.mjs';

const r1 = (v) => Math.round(v * 10) / 10;
const CJK_RE = /[⺀-鿿가-힯豈-﫿＀-￯]/g;
export function countCjk(s) { const m = typeof s === 'string' ? s.match(CJK_RE) : null; return m ? m.length : 0; }
/** 字符数 → token 粗估（只给流到一半的实时读数用）。 */
export function estTokens(chars, cjk) { return Math.max(0, cjk) * 0.8 + Math.max(0, chars - cjk) * 0.27; }

// ───────────────────────── 主线程：按流计速 ─────────────────────────

/**
 * 主线程的流式计速器（一个进程一个，换轮 resetTurn）。begin / block / delta / end 按 stream_event 顺序喂；
 * delta / end 返回要发给前端的 rate 帧（{ type:'rate', tps, live, avg }）或 null。
 * opts.emitMs：实时读数的最小间隔；opts.minLiveMs：开始流出多久之后才给实时读数（太早的读数抖）。
 */
export function makeStreamRate({ emitMs = 500, minLiveMs = 700 } = {}) {
  let msg = null;          // 当前这条 API 消息
  let k = 0;               // 粗估 → 真值的校准系数（0 = 还没校准过，按 1 用）
  let sumOut = 0, sumMs = 0;
  let last = 0, lastEmit = 0;
  const avg = () => (sumMs > 0 ? r1((sumOut / sumMs) * 1000) : 0);
  const frame = (tps, live) => ({ type: 'rate', tps: r1(tps), live, avg: avg() });
  const api = {
    resetTurn() { msg = null; sumOut = 0; sumMs = 0; last = 0; lastEmit = 0; },
    begin(now) { msg = { t0: now, first: 0, vis: 0, chars: 0, cjk: 0, think: false, thinkChars: 0 }; },
    block(type, now) {
      if (!msg) api.begin(now);
      if (!msg.first) msg.first = now;
      if (type === 'thinking' || type === 'redacted_thinking') msg.think = true;
    },
    delta(d, now) {
      if (!d || typeof d !== 'object') return null;
      const s = d.type === 'text_delta' ? d.text : d.type === 'thinking_delta' ? d.thinking : d.type === 'input_json_delta' ? d.partial_json : '';
      if (typeof s !== 'string' || !s) return null;
      if (!msg) api.begin(now);
      if (!msg.first) msg.first = now;
      if (!msg.vis) msg.vis = now;
      msg.chars += s.length;
      msg.cjk += countCjk(s);
      if (d.type === 'thinking_delta') msg.thinkChars += s.length;
      const span = now - msg.vis;
      if (span < minLiveMs || now - lastEmit < emitMs) return null;
      const est = estTokens(msg.chars, msg.cjk) * (k || 1);
      if (est < 6) return null;
      last = (est / span) * 1000;
      lastEmit = now;
      return frame(last, true);
    },
    end(out, now) {
      const m = msg;
      msg = null;
      if (!m || !(out > 0)) return null;
      // 校准：这条消息的内容全都看得见（没有被隐去的思考）才拿来校准，夹在 0.3–3 倍之间、指数平滑
      if (out >= 20 && m.chars >= 40 && !(m.think && m.thinkChars === 0)) {
        const ratio = Math.min(3, Math.max(0.3, out / Math.max(1, estTokens(m.chars, m.cjk))));
        k = k ? k * 0.6 + ratio * 0.4 : ratio;
      }
      const ms = now - (m.first || m.t0);
      if (out >= 8 && ms >= 250) { last = (out / ms) * 1000; sumOut += out; sumMs += ms; }
      if (!(last > 0)) return null;
      lastEmit = now;
      return frame(last, false);
    },
    get avg() { return avg(); },
    get last() { return last; },
  };
  return api;
}

// ───────────────────────── 子 agent：读转录 ─────────────────────────

/** 一个 agent 转录的尾随状态（file 可先空着，找到再填）。 */
export function makeTranscriptRate(file = '') {
  return { file, off: 0, rest: '', pend: 0, msgs: new Map(), readAt: 0, lastEnd: 0, lastTps: 0, final: false };
}

// 行头认类型（不解析整行）：api-request 行以 {"type":"api-request" 开头；assistant 行的 message 在顶层 type 之前，
// 且 message 里 role 排在 content 前面——前面几个键都是标量，所以「第一个 { 之后、第二个 { 之前」能看到 role。
const REQ_HEAD_RE = /^\{"type":"api-request"/;
const ASST_HEAD_RE = /^\{[^{]*"message":\{[^{}]*"role":"assistant"/;
const TS_RE = /"timestamp":"([^"]{10,40})"/;
const CHUNK = 1 << 20;

function eatLine(st, line) {
  const head = line.slice(0, 400);
  if (REQ_HEAD_RE.test(head)) {
    const ts = TS_RE.exec(head);
    const t = ts ? Date.parse(ts[1]) : NaN;
    if (Number.isFinite(t)) st.pend = t;
    return;
  }
  if (!ASST_HEAD_RE.test(head)) return;
  let j;
  try { j = JSON.parse(line); } catch { return; }
  const m = j && j.message;
  if (!m || typeof m !== 'object') return;
  const t = Date.parse(j.timestamp);
  const out = Number(m.usage && m.usage.output_tokens) || 0;
  const id = typeof m.id === 'string' && m.id ? m.id : '';
  if (!id || !Number.isFinite(t)) return;
  let rec = st.msgs.get(id);
  if (!rec) {
    rec = { s: st.pend && st.pend <= t ? st.pend : 0, e: t, o: out };
    st.pend = 0;
    st.msgs.set(id, rec);
  } else {
    if (t > rec.e) rec.e = t;
    if (out > rec.o) rec.o = out;
  }
  if (rec.e >= st.lastEnd) {
    st.lastEnd = rec.e;
    const ms = rec.s ? rec.e - rec.s : 0;
    if (rec.o >= 8 && ms >= 250) st.lastTps = (rec.o / ms) * 1000;
  }
}

/**
 * 读 st.file 新增的部分（距上次 < minGapMs 不读，force 例外）。返回 true = 读到了新行。
 * 文件变短（被重写）就从头再来；单次最多读 maxBytes，读不完下次接着读。
 */
export function tailTranscript(st, now, { minGapMs = 1500, force = false, maxBytes = 16 * CHUNK } = {}) {
  if (!st || !st.file) return false;
  if (!force && now - st.readAt < minGapMs) return false;
  st.readAt = now;
  let fd;
  try {
    fd = openSync(st.file, 'r');
    const size = fstatSync(fd).size;
    if (size < st.off) { st.off = 0; st.rest = ''; st.pend = 0; st.msgs.clear(); st.lastEnd = 0; st.lastTps = 0; }
    if (size === st.off) return false;
    const buf = Buffer.alloc(Math.min(CHUNK, size - st.off));
    let budget = maxBytes;
    let got = false;
    while (st.off < size && budget > 0) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - st.off), st.off);
      if (n <= 0) break;
      st.off += n;
      budget -= n;
      const text = st.rest + buf.toString('utf8', 0, n);
      const lines = text.split('\n');
      st.rest = lines.pop() || '';
      // 半行超过 4MB（巨型 api-request-blob）：只留行头够认类型，正文丢掉——这种行本来也不解析
      if (st.rest.length > 4 * CHUNK) st.rest = st.rest.slice(0, 400);
      for (const l of lines) if (l) { eatLine(st, l); got = true; }
    }
    return got;
  } catch { return false; /* 文件还没建 / 被删 */ } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ } }
}

/** 尾随状态 → { tps, avg, out, live }：tps = 最近一条消息的速度，avg = 输出总数 / 生成总时长，live = 有请求在等回答。 */
export function transcriptStats(st) {
  let out = 0, ms = 0;
  for (const r of st.msgs.values()) {
    const d = r.s ? r.e - r.s : 0;
    if (d >= 250 && r.o > 0) { out += r.o; ms += d; }
  }
  return {
    tps: r1(st.lastTps || 0),
    avg: ms > 0 ? r1((out / ms) * 1000) : 0,
    out,
    live: !st.final && st.pend > 0 && st.pend >= st.lastEnd,
  };
}

// ───────────────────────── 工作流聚合 ─────────────────────────

const WIN_MS = 12_000;
const MAX_BUCKETS = 90;

/**
 * 工作流里所有 agent 的尾随状态 → { tps, avg, peak, out, step, series }。
 * t0 = 工作流开始（任务 startedAt；没有就取最早的请求），end = 已结束时的结束时刻（在跑传 0）。
 * series[i] = 第 i 个桶（step 毫秒）里的平均 tok/s，只给已经走完的桶；tps 在跑时是最近 12 秒的吞吐。
 */
export function workflowRate(states, now, { t0 = 0, end = 0 } = {}) {
  const list = [...states];
  let start = t0 > 0 ? t0 : Infinity, lastEnd = 0, out = 0;
  for (const st of list) for (const r of st.msgs.values()) {
    if (!r.s || r.e <= r.s || !(r.o > 0)) continue;
    if (r.s < start) start = r.s;
    if (r.e > lastEnd) lastEnd = r.e;
    out += r.o;
  }
  if (!Number.isFinite(start) || !(out > 0)) return null;
  const stop = end > 0 ? Math.max(end, lastEnd) : now;
  const span = Math.max(1, stop - start);
  // 现值：窗口 [stop-W, stop] 里均摊到的输出 + 在飞的请求（按该 agent 上一条速度估）
  let tps = 0;
  if (!(end > 0)) {
    const w0 = Math.max(start, now - WIN_MS);
    const wl = now - w0;
    if (wl > 0) {
      let win = 0;
      for (const st of list) {
        for (const r of st.msgs.values()) {
          if (!r.s || r.e <= r.s || !(r.o > 0)) continue;
          const ov = Math.min(r.e, now) - Math.max(r.s, w0);
          if (ov > 0) win += (r.o * ov) / (r.e - r.s);
        }
        if (!st.final && st.pend > 0 && st.pend >= st.lastEnd && st.lastTps > 0) {
          const from = Math.max(st.pend, w0);
          if (now > from) win += (st.lastTps * (now - from)) / 1000;
        }
      }
      tps = (win / wl) * 1000;
    }
  }
  // 曲线：桶宽取整秒、至少 2 秒，桶数封顶；只出走完的桶
  const step = Math.max(2000, Math.ceil(span / MAX_BUCKETS / 1000) * 1000);
  const n = Math.max(0, Math.min(MAX_BUCKETS, Math.floor(span / step) + (end > 0 ? 1 : 0)));
  const acc = new Array(n).fill(0);
  if (n) {
    for (const st of list) for (const r of st.msgs.values()) {
      if (!r.s || r.e <= r.s || !(r.o > 0)) continue;
      const per = r.o / (r.e - r.s);
      let i = Math.max(0, Math.floor((r.s - start) / step));
      for (; i < n; i++) {
        const b0 = start + i * step, b1 = b0 + step;
        if (b0 >= r.e) break;
        const ov = Math.min(r.e, b1) - Math.max(r.s, b0);
        if (ov > 0) acc[i] += per * ov;
      }
    }
  }
  const series = acc.map((v) => Math.round((v / step) * 1000));
  const peak = series.reduce((a, v) => (v > a ? v : a), 0);
  return { tps: r1(tps), avg: r1((out / span) * 1000), peak: Math.max(peak, Math.round(tps)), out, step, series };
}

// ───────────────────────── 一个运行的全部 agent ─────────────────────────

const ID_RE = /^[\w-]{1,64}$/;
const LOCATE_RETRY_MS = 3000;

/**
 * 一个 Claude 进程（run）名下所有子 agent / 工作流 agent 的计速。subDir() = <会话>/subagents（可能暂时拿不到）。
 *   agent(taskId, now, { force })        → Agent 工具的子 agent：{ tps, avg, out, live } | null
 *   workflow(taskId, progress, now, opt) → 给快照里每个 workflow_agent 挂 rate，返回 { progress, rate }
 *   finish(taskId)                       → 收尾时的最终值（落盘用）
 */
export function makeRunRates(subDir) {
  const agents = new Map();   // agentId → 尾随状态
  const flows = new Map();    // 工作流 taskId → { ids: Set, t0, end }
  let wfDirs = null, wfDirsAt = 0;
  const dirOf = () => { try { return subDir() || ''; } catch { return ''; } };
  const locate = (id, workflow, now, fresh = false) => {
    const dir = dirOf();
    if (!dir) return '';
    if (!workflow) {
      const f = path.join(dir, 'agent-' + id + '.jsonl');
      try { if (statSync(f).isFile()) return f; } catch { /* 还没建 */ }
      return '';
    }
    if (!wfDirs || fresh || now - wfDirsAt > LOCATE_RETRY_MS) {
      try { wfDirs = readdirSync(path.join(dir, 'workflows')).slice(0, 500); } catch { wfDirs = []; }
      wfDirsAt = now;
    }
    for (const d of wfDirs) {
      const f = path.join(dir, 'workflows', d, 'agent-' + id + '.jsonl');
      try { if (statSync(f).isFile()) return f; } catch { /* 不在这个工作流目录 */ }
    }
    return '';
  };
  // 文件没找到时隔 LOCATE_RETRY_MS 再找（agent 刚起、转录还没建）；收尾那一下（eager）不等
  const stateOf = (id, workflow, now, eager = false) => {
    let st = agents.get(id);
    if (!st) { st = makeTranscriptRate(''); st.lookAt = 0; agents.set(id, st); }
    if (!st.file && (eager || now - st.lookAt >= LOCATE_RETRY_MS)) { st.lookAt = now; st.file = locate(id, workflow, now, eager); }
    return st;
  };
  return {
    agent(taskId, now, { force = false, final = false } = {}) {
      if (typeof taskId !== 'string' || !ID_RE.test(taskId)) return null;
      const st = stateOf(taskId, false, now, force);
      if (!st.final) {
        tailTranscript(st, now, { force });
        if (final) st.final = true;
      }
      const s = transcriptStats(st);
      return s.out > 0 || s.tps > 0 ? s : null;
    },
    workflow(taskId, progress, now, { startedAt = 0, done = false } = {}) {
      if (!Array.isArray(progress)) return { progress, rate: null };
      let fl = flows.get(taskId);
      if (!fl) { fl = { ids: new Set(), t0: startedAt || 0, end: 0, rate: null, rateAt: 0 }; flows.set(taskId, fl); }
      if (!fl.t0 && startedAt) fl.t0 = startedAt;
      if (done && !fl.end) fl.end = now;
      const next = progress.map((e) => {
        if (!e || e.type !== 'workflow_agent' || typeof e.agentId !== 'string' || !ID_RE.test(e.agentId)) return e;
        fl.ids.add(e.agentId);
        const settled = e.state === 'done' || e.state === 'error';
        const known = agents.get(e.agentId);
        const st = known && known.final ? known : stateOf(e.agentId, true, now, done);
        if (!st.final) {
          // agent 报完成后转录的最后几行可能晚一点才落盘：完成满 3 秒（或整个工作流结束）才封账、不再读
          if (settled && !st.settledAt) st.settledAt = now;
          const close = settled && !!st.file && now - st.settledAt >= 3000;
          tailTranscript(st, now, { force: close || done });
          if (close) st.final = true;
        }
        const s = transcriptStats(st);
        return s.out > 0 || s.tps > 0 ? { ...e, rate: s } : e;
      });
      if (done) {
        // 快照里没列出的（.output 过期、只剩前面帧里见过的）也读到底；封账留给 close()——
        // 完成通知到的那一刻，最后一个 agent 的最后几行转录可能还没落盘
        for (const id of fl.ids) {
          const st = agents.get(id);
          if (st && !st.final) tailTranscript(st, now, { force: true });
        }
      }
      // 聚合值要扫全部消息：在跑时同一个工作流 1 秒内只算一次（进度帧一秒能来十几条）
      if (done || !fl.rate || now - fl.rateAt >= 1000) {
        fl.rate = workflowRate([...fl.ids].map((id) => agents.get(id)).filter(Boolean), now, { t0: fl.t0, end: fl.end });
        fl.rateAt = now;
      }
      return { progress: next, rate: fl.rate };
    },
    /**
     * 收尾后过一会儿再读一遍、封账（调用方在完成通知后 ~2 秒调）：转录是 CLI 异步落盘的，完成通知到的那一刻
     * 最后一条消息常常还不在盘上（一条消息就干完活的子 agent 会整个读空）。返回同 snapshot 的形状。
     */
    close(taskId, now) {
      const fl = flows.get(taskId);
      const ids = fl ? [...fl.ids] : [taskId];
      for (const id of ids) {
        if (typeof id !== 'string' || !ID_RE.test(id)) continue;
        const st = agents.get(id) || (fl ? null : stateOf(id, false, now, true));
        if (!st || st.final) continue;
        if (!st.file) st.file = locate(id, !!fl, now, true);
        tailTranscript(st, now, { force: true });
        st.final = true;
      }
      if (fl) fl.rate = workflowRate(ids.map((id) => agents.get(id)).filter(Boolean), now, { t0: fl.t0, end: fl.end || now });
      return this.snapshot(taskId, now);
    },
    /** 已经算过的值（不再读盘）：工作流 → { rate, agents:{id:stats} }，子 agent → stats。 */
    snapshot(taskId, now) {
      const fl = flows.get(taskId);
      if (fl) {
        const out = {};
        for (const id of fl.ids) { const st = agents.get(id); if (st) { const s = transcriptStats(st); if (s.out > 0) out[id] = { tps: s.tps, avg: s.avg, out: s.out }; } }
        const rate = workflowRate([...fl.ids].map((id) => agents.get(id)).filter(Boolean), now, { t0: fl.t0, end: fl.end || now });
        return rate || Object.keys(out).length ? { rate, agents: out } : null;
      }
      const st = agents.get(taskId);
      if (!st) return null;
      const s = transcriptStats(st);
      return s.out > 0 ? { tps: s.tps, avg: s.avg, out: s.out } : null;
    },
  };
}

// ───────────────────────── 落盘（历史重建读回） ─────────────────────────

const SID_RE = /^[0-9a-f-]{8,64}$/i;
let storeRoot = '';
const rootDir = () => storeRoot || path.join(DATA_ROOT, 'claude-rates');
/** 测试用：换落盘目录。 */
export function setRateStoreRoot(dir) { storeRoot = dir || ''; }

/** 会话 sid 的已存速度 → { [taskId]: … }；没有就 {}。 */
export function loadRates(sid) {
  if (!SID_RE.test(String(sid || ''))) return {};
  try {
    const j = JSON.parse(readFileSync(path.join(rootDir(), sid + '.json'), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

/** 记一个任务的最终速度（合进这个会话的文件；先写临时文件再改名，读的人不会读到半截）。 */
export function saveRates(sid, taskId, value) {
  if (!SID_RE.test(String(sid || '')) || typeof taskId !== 'string' || !ID_RE.test(taskId) || !value) return false;
  try {
    const dir = rootDir();
    mkdirSync(dir, { recursive: true });
    const all = loadRates(sid);
    all[taskId] = value;
    const file = path.join(dir, sid + '.json');
    const tmp = file + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify(all));
    renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/**
 * 历史重建：把存下的速度挂回任务（工作流挂 task.rate + 各 agent 记录的 rate；子 agent 挂 task.rate）。
 * 先按 taskId 找，找不到再按工具行 id（toolUseId）找——子 agent 的 taskId 在历史里不一定回填得上。
 */
export function applySavedRates(t, saved, toolUseId = '') {
  if (!t || !saved) return;
  const v = (t.taskId && saved[t.taskId]) || (toolUseId && saved[toolUseId]);
  if (!v || typeof v !== 'object') return;
  if (t.taskType === 'local_workflow' || v.agents) {
    if (v.rate) t.rate = v.rate;
    if (v.agents && Array.isArray(t.progress)) {
      t.progress = t.progress.map((e) => (e && e.type === 'workflow_agent' && v.agents[e.agentId] ? { ...e, rate: { ...v.agents[e.agentId], live: false } } : e));
    }
  } else if (v.out > 0) {
    t.rate = { tps: v.tps || 0, avg: v.avg || 0, out: v.out, live: false };
  }
}
