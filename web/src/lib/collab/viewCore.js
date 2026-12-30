// 主页通览的视图模型（纯函数，无 rune，node --test 直接测）。
//
// 总览快照加总线增量（workspaces / runs / recent / groups，形状见服务端 src/collab/presence.mjs、groups/derive.mjs）
// → 派生出「工作空间 / 工作组 / 行」，形状沿用样稿的 world（spaces / groups / sess，行的 st / step / need），
// 只把行的键换成稳定键。动效不直接绑总线事件，只认前后两份视图的差（diffFx）——断线重连、首帧、别的设备上的操作都走同一条路。
//
// View = {
//   spaces: [{ id /* 工作空间键 */, name, path, collab, temp, open, groups: [gid], loose: [sid], stats, live }],
//   groups: { [gid]: { id, ws, goal, planner /* sid */, members: [sid], open, vacant, kind, strict, progress: { done, total } } },
//   sess:   { [sid]: { id, ref, agent, sessionId, ws, group, role: 'planner' | 'member' | null, title,
//                      st: 'run' | 'need' | 'bg' | 'paused' | 'done' | 'seen' | 'err' | 'idle',
//                      need: null | { kind: 'permission' | 'question' | 'vacant', text, mono },
//                      todo?: 'deliver' | 'ask', answer?, joined?, halt?   // 见下面「组员的答复」「全组暂停」
//                      step: null | { k, t, mono, w }, t0, calledBy, result, unreadAt, depth } },
//   wakeAt,        // > 0：到那一刻要再派生一次（有活动在排队等最短停留）
//   unknownWs,     // 总览与 wsInfo 里都没有的工作空间键（调用方据此重拉一次总览）
// }
//
// 状态怎么定（从上往下，命中即止）：
//   在 runs 里：need 非空 → need；state 是 background → bg（step.bgPhase 区分已回答、停滞；旧服务端只给后台任务数）；其余 → run（当前活动，经 stepCore 的节奏）。
//   规划者不在 runs 里（它自己这一轮已经结束）：最近结局是失败且未读 → err；组里还有成员在干活 → bg（「等待 {n} 项回报」，
//                      n = 还没回报的直属成员数，和右侧「已回报 / 派出」对得上；step.w 是 'reports'，环按成员分段见 segsOf）；
//                      最近结局是完成且未读 → done；规划者空缺 → need（kind: 'vacant'，待接任）；看过的结局 → seen；否则 idle。
//   成员不在 runs 里：会话没了（live: gone）→ 不显示；已回报 → seen；最近结局是失败且未读、或调用失败 / 被停 / 被拒 → err；
//                    最近结局是完成且未读 → done；组那边说它还在干活（两份推送差了一拍）→ run / bg；否则 idle。
//   散会话不在 runs 里：最近结局未读 → done / err（看过的不出现）。
// 全组暂停（组的 paused）：因暂停而停下的组员、没在跑的规划者 → paused。停下会在调用台账里记成 stopped，不单列这一态的话整组
//   都画成「失败」。停下不留最近结局，所以暂停之后出现的未读结局是真的（用户又直接和它说了话）：照原样画，暂停之前就失败的、
//   没停下来还在跑的也是；规划者那一行这时带 halt，界面在第二行前面补上「已暂停」。
//   继续之后组员逐个叫起来，还没轮到的那几个调用仍是 stopped：从 paused 过来的先画成没有动静，不闪一下「失败」。
// 因断网停下的组员（offline）→ bg，step.w 是 'offline'：它会自己接着做，不是失败；没有在跑，所以不计入运行中的个数。
// 组员的答复（todo / answer）：todo = 交回了答复、派它的那一方还没回应；'ask' 是请规划者决定。全组都已回报、规划者也没在忙时，
//   普通的交付不再标——规划者收尾时不会逐个回话，照标的话做完的组里每一行都挂着「未处理」。
// 同一个会话只出现一次：规划者身份优先于成员身份（它在别的组里又被列成成员时，那边不画）；同一个会话被列成两个组的规划者时
// 只认先到的那个组，后到的那个组整组不画（它的成员照散会话处理）；同一个成员被列进两个组时只算先到的那个组。服务端保证不给，这里是防御。
// 右侧那一栏的起点 t0 =「进入当前状态的时刻」：运行中是这一轮的开始；待处理 / 后台是看到它变成这样的那一刻
//（服务端给了 need.at 就用它；首次见到就已经是这样的，用这一轮的开始）；已完成 / 失败是结局时刻。

import { classifyStep, nextShown } from './stepCore.js';
import { plainOfRelay, hasEnvelope, RELAY_NOTE } from './envelope.js';

export const HOLD_MS = 450;            // 协作空间里新冒出来的会话先等这么久（等工作组那份推送把它归进组）
export const SPAWN_GAP_MS = 450;       // 一次来了几个新成员：飞滴依次错开（样稿的间隔）
export const EMPTY_COLLAB_MAX = 2;     // 空着的协作空间只显示最近用过的这么多个
export const TEMP_SPACE = '~temp';     // 没有工作目录的会话并进「临时对话」；总览里没有临时桶时现造的那一个的键

// 界面上要出现的那几句（中性术语）。调用方（hub）传自己的 words，里面走 i18n；这里的缺省值给单测与回放台用。
const DEFAULT_WORDS = {
  think: () => '思考中', // i18n-ignore
  plan: () => '计划', // i18n-ignore
  write: () => '生成回复', // i18n-ignore
  bgTasks: (n) => `${n} 项后台任务`, // i18n-ignore
  bgRunning: () => '后台运行中', // i18n-ignore
  bgAnswered: () => '已回答，后台运行中', // i18n-ignore
  bgStalled: () => '后台长时间无进展', // i18n-ignore
  bgReports: (n) => `后台运行中 · 待回报 ${n} 项`, // i18n-ignore
  stalledReports: (n) => `后台停滞 · 待回报 ${n} 项`, // i18n-ignore
  reports: (n) => `等待 ${n} 项回报`, // i18n-ignore
  more: (n) => `等 ${n} 项`, // i18n-ignore
  paused: () => '已暂停', // i18n-ignore
  offline: () => '等待网络恢复', // i18n-ignore
  temp: () => '临时对话', // i18n-ignore
  relayed: () => '来自其他会话的消息', // i18n-ignore
  tr: (s) => s,                        // 服务端给的句子（报错、题面、认不出类型的活动）过一遍运行时翻译
};

export const EMPTY_VIEW = Object.freeze({ spaces: [], groups: {}, sess: {}, wakeAt: 0, unknownWs: [], count: 0, _alias: {}, _refs: new Set() });

const arr = (v) => (Array.isArray(v) ? v : []);
const baseName = (p) => { const s = String(p || '').replace(/[\\/]+$/, ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(i + 1) : s; };
const num = (v) => Number(v) || 0;

const NEED_KIND = { permission: 'permission', plan: 'permission', peer: 'permission', question: 'question', offer: 'question' };
const FAILED_CALL = new Set(['failed', 'stopped', 'refused']);
const RUNNING = new Set(['run', 'need', 'bg']);
const FRESH_RE = /^[a-z][a-z0-9-]*:new:/;   // 还没拿到会话 id 的引用：'<agent>:new:<startedAt>'

/** 这一行是「规划者自己这一轮已经结束、只是在等成员回报」（环按成员分段、第二行「等待 {n} 项回报」）。 */
export const awaitingReports = (s) => !!s && s.role === 'planner' && s.st === 'bg' && !!s.step && s.step.w === 'reports';

/** 因断网停下、等恢复后自动继续。 */
export const waitingNet = (s) => !!s && s.st === 'bg' && !!s.step && s.step.w === 'offline';
/** 算作「运行中」的行：本体在跑，或本体已停、后台任务还在跑（等回报的规划者、等网络恢复的组员不算）。 */
export const isRunning = (s) => !!s && (s.st === 'run' || (s.st === 'bg' && !awaitingReports(s) && !waitingNet(s)));

function wsInfoMap(v) {
  if (v instanceof Map) return v;
  const out = new Map();
  if (Array.isArray(v)) { for (const w of v) if (w && w.key) out.set(w.key, w); }
  else if (v && typeof v === 'object') { for (const [k, w] of Object.entries(v)) if (w) out.set(k, { key: k, ...w }); }
  return out;
}

function goalSummary(goal) {
  const line = String(goal || '').replace(/\s+/g, ' ').trim();
  return line.length > 200 ? line.slice(0, 199).replace(/[\uD800-\uDBFF]$/, '') + '…' : line;
}

// 别家被转来消息开的会话，标题没有时服务端回落到 userText——是「转发前缀 + 信封」的半截原文，这里剥成正文开头
function plainTitle(title, userText, words) {
  const raw = String(title || '');
  if (!raw.startsWith(RELAY_NOTE) && !hasEnvelope(raw)) return raw || plainOfRelay(userText || '');
  // 两处都截在信封的开标签里、取不到正文：给一句中性的说明，不露原文
  return plainOfRelay(raw) || plainOfRelay(userText || '') || words.relayed();
}

function showStep(cur, words) {
  if (!cur) return null;
  if (cur.w === 'think') return { k: '', t: words.think(), mono: false, w: 'think' };
  if (cur.w === 'write') return { k: '', t: words.write(), mono: false, w: 'write' };
  if (!cur.k) return { k: '', t: words.tr(cur.t), mono: false, w: cur.w };
  return { k: cur.k, t: cur.t, mono: cur.mono, w: cur.w };
}

const call0 = (m) => (m && m.call) || null;
// 组里最近一个直属成员回报的时刻（调用的结束时刻，没有就用它那条结局的时刻）；没有回 0
function lastReportAt(g, recByRef) {
  let at = 0;
  for (const m of arr(g.members)) {
    if (!m || !m.reported) continue;
    at = Math.max(at, num(m.call && m.call.endedAt) || num((recByRef.get(m.ref) || {}).at));
  }
  return at;
}

const blank = (o) => ({
  id: '', ref: '', agent: '', sessionId: '', ws: '', group: null, role: null, title: '', st: 'idle',
  need: null, step: null, t0: 0, calledBy: null, result: '', unreadAt: 0, depth: 0, _shown: null, _turn: 0, ...o,
});

// 进入当前状态的时刻：上一份里已经是这个状态就沿用；上一份里是别的状态 = 刚变过来；头一回见到用 fallback
const enteredAt = (was, st, turn, now, fallback) => (was && was.st === st && was._turn === turn && was.t0 ? was.t0 : was ? now : fallback || now);

// 工具名给人看的写法：MCP 工具「mcp__服务__工具」写成「服务.工具」，其余原样
const toolLabel = (name) => { const m = /^mcp__(.+?)__(.+)$/.exec(name); return m ? `${m[1]}.${m[2]}` : name; };
function applyRun(r, run, was, { now, words }) {
  r._turn = num(run.startedAt);
  const started = r._turn || now;
  if (run.need) {
    r.st = 'need';
    const obj = typeof run.need.obj === 'string' ? run.need.obj.trim() : '';
    const raw = run.need.kind || '';
    const tool = typeof run.need.tool === 'string' ? run.need.tool.trim() : '';
    // 标签（待批准 / 待回复）后面那一句：有命令 / 路径原文就写它；计划只写「计划」；待批准而没有原文的写工具名。
    // 不把服务端给审批卡用的原句（Claude wants to use … / Claude proposed a plan / 计划待批准）接在标签后面
    const byTool = !obj && raw === 'permission' && !!tool;
    const text = obj || (raw === 'plan' ? words.plan() : byTool ? toolLabel(tool) : words.tr(String(run.need.text || '')));
    r.need = { kind: NEED_KIND[raw] || 'question', text, mono: !!obj || byTool, raw, tool, ...(run.need.id ? { id: String(run.need.id) } : {}), ...(run.need.userOnly ? { userOnly: true } : {}) };
    r.t0 = num(run.need.at) || enteredAt(was, 'need', r._turn, now, started);
  } else if (run.state === 'background') {
    r.st = 'bg';
    const n = num(run.bg) + num(run.subagents);
    // 只认服务端的停滞判定，不能用后台总时长推断进展。没有阶段结果的旧服务端仍按任务数显示。
    const since = num(run.bgSince);
    const phase = run.bgStalled === true ? 'stalled' : since > 0 ? 'answered' : '';
    const text = phase === 'stalled' ? words.bgStalled() : phase === 'answered' ? words.bgAnswered() : n > 0 ? words.bgTasks(n) : words.bgRunning();
    r.step = { k: 'wait', t: text, mono: false, w: 'bg', n, ...(phase && { bgPhase: phase }) };
    r.t0 = since > 0 ? since : enteredAt(was, 'bg', r._turn, now, started);
  } else {
    r.st = 'run';
    // 开工、从等人 / 后台回来、换了一轮：立刻跟，不受节奏限制
    const fresh = !was || was.st !== 'run' || was._turn !== r._turn;
    r._shown = nextShown(fresh ? null : was._shown, classifyStep(run.step, run.agent), now);
    // 刚开工、第一步活动还没到（一两秒）：第二行先写中性的「思考中」，不空着——和随后到的「想」是同一份，到了也不闪
    r.step = showStep(r._shown.cur, words) || { k: '', t: words.think(), mono: false, w: 'think' };
    r.t0 = started;
  }
  return r;
}
function applyOutcome(r, rec, words) {
  r.st = rec.outcome === 'error' ? 'err' : 'done';
  r.result = words.tr(String(rec.text || ''));
  r.t0 = num(rec.at);
  return r;
}

// 保留上一份的先后，新来的排在后面（newFirst：排在前面）
function reorder(ids, prevIds, newFirst = false) {
  const set = new Set(ids);
  const kept = arr(prevIds).filter((x) => set.has(x));
  const had = new Set(kept);
  const fresh = ids.filter((x) => !had.has(x));
  return newFirst ? [...fresh, ...kept] : [...kept, ...fresh];
}

/**
 * 派生视图。
 *   input = { workspaces, runs, recent, groups, wsInfo?（推送随带的 [{ key, path, name, temp }]，数组或按键的表）, now,
 *             fold: { spaces: {}, groups: {} }, held?: Set<ref>,
 *             words?（界面用词，见 DEFAULT_WORDS）, recency?: { <工作空间键>: 最近有动静的时刻 } }
 *   prev  = 上一份视图（稳定键、先后顺序、活动的节奏、t0 都靠它接续；首份传 null）
 */
export function deriveView(input = {}, prev = null) {
  const now = num(input.now) || Date.now();
  const words = { ...DEFAULT_WORDS, ...(input.words || {}) };
  const foldS = (input.fold && input.fold.spaces) || {}, foldG = (input.fold && input.fold.groups) || {};
  const held = input.held instanceof Set ? input.held : new Set(arr(input.held));
  const wsList = arr(input.workspaces).filter((w) => w && w.key);
  const wsByKey = new Map(wsList.map((w) => [w.key, w]));
  const info = wsInfoMap(input.wsInfo);
  const runs = arr(input.runs).filter((r) => r && r.ref && !held.has(r.ref));
  const recent = arr(input.recent).filter((r) => r && r.ref);
  const groups = arr(input.groups).filter((g) => g && g.id);
  const runByRef = new Map(runs.map((r) => [r.ref, r]));
  const recByRef = new Map();
  for (const r of recent) if (!recByRef.has(r.ref)) recByRef.set(r.ref, r);   // 同一会话只认最新一条（服务端已按新旧排好）
  const prevSess = (prev && prev.sess) || {}, prevAlias = (prev && prev._alias) || {};
  const prevRefs = prev && prev._refs instanceof Set ? prev._refs : null;
  const ctx = { now, words };
  // 这一份输入里出现过的全部引用（下一份据此认出「头一回出现的引用」）
  const refs = new Set();
  for (const r of arr(input.runs)) if (r && r.ref) refs.add(r.ref);
  for (const r of recent) refs.add(r.ref);

  // 临时对话：总览里的临时桶；总览里还没有它时认推送随带的 wsInfo（否则没有工作目录的会话另起一个桶，主页上出现两个「临时对话」）
  const tempWs = wsList.find((w) => w.temp) || [...info.values()].find((w) => w && w.key && w.temp) || null;
  const TEMP = tempWs ? tempWs.key : TEMP_SPACE;
  const spaceId = (key) => key || TEMP;

  // —— 稳定键：一般就是 ref。新会话的 ref 先是 '<agent>:new:<startedAt>'、拿到 id 后变成 '<agent>:<id>'，
  //    同一家、同一个 startedAt 的两条认作同一行（沿用旧键），否则这一行会退场再进场、还多演一次飞滴 ——
  const alias = {};
  const owner = new Map();     // 行的键 → 占着它的引用（一个键只给一个引用）
  // 上一份里「还没拿到 id」的行，这一份的在跑表里已经没有那条引用：等着被认领
  const orphans = new Map();
  for (const s of Object.values(prevSess)) if (s.ref && FRESH_RE.test(s.ref) && !runByRef.has(s.ref)) orphans.set(s.id, s);
  const keyOf = (ref) => {
    if (alias[ref]) return alias[ref];
    let sid = prevAlias[ref] && prevSess[prevAlias[ref]] ? prevAlias[ref] : '';
    if (!sid) {
      const run = runByRef.get(ref);
      if (run) {
        if (run.sessionId && run.startedAt) {
          const fresh = `${run.agent}:new:${run.startedAt}`;
          const k = prevAlias[fresh] || fresh;
          if (orphans.has(k) && orphans.get(k).ref === fresh) sid = k;
        }
      } else if (prevRefs && !prevRefs.has(ref) && recByRef.has(ref)) {
        // 拿到 id 的同一帧就结束了：在跑表里已经没有它，只剩一条头一回出现的最近结局（结局不带那一轮的开始时刻）。
        // 认给同一家、同一个工作空间里、在这条结局之前开工的那一行；有几行时取开工最晚的
        const rec = recByRef.get(ref);
        const at = num(rec.at), ws = spaceId(rec.ws);
        let best = null;
        for (const o of orphans.values()) {
          if (o.agent !== rec.agent || o.ws !== ws || !(o._turn > 0) || o._turn > at) continue;
          if (!best || o._turn > best._turn) best = o;
        }
        if (best) sid = best.id;
      }
    }
    if (!sid || (owner.has(sid) && owner.get(sid) !== ref)) sid = ref;
    owner.set(sid, ref);
    orphans.delete(sid);
    return (alias[ref] = sid);
  };
  // 在跑的先认领（开始时刻对得上，是准的），最近结局后认领（只能按先后猜）
  for (const r of runs) keyOf(r.ref);
  const bucket = new Map();   // 工作空间 id → { groups, loose, cwd }
  const into = (id, cwd) => {
    let b = bucket.get(id);
    if (!b) bucket.set(id, (b = { groups: [], loose: [], cwd: '' }));
    if (cwd && !b.cwd) b.cwd = cwd;
    return b;
  };

  const sess = {};
  const outGroups = {};
  const placed = new Set();   // 已经归进某个组的 ref
  // 规划者的引用 → 组（先到先得）。见文件头「同一个会话只出现一次」
  const plannerOf = new Map();
  for (const g of groups) { const p = g.planner; if (p && p.ref && !p.vacant && !plannerOf.has(p.ref)) plannerOf.set(p.ref, g.id); }

  // —— 工作组：规划者那一行 + 全部成员平铺在它下面（members 是整棵子树，样稿的调用树只画一层）——
  for (const g of groups) {
    const ws = spaceId(g.ws);
    const p = g.planner || {};
    const vacant = !!p.vacant || !p.ref;
    if (!vacant && plannerOf.get(p.ref) !== g.id) continue;   // 这个会话已经是前面某个组的规划者
    const counts = g.counts || {};
    const pSid = vacant ? `planner:${g.id}` : keyOf(p.ref);
    const prevG = prev && prev.groups ? prev.groups[g.id] : null;
    const G = {
      id: g.id, ws, goal: goalSummary(g.goal), planner: pSid, members: [], open: foldG[g.id] !== false, vacant,
      kind: g.kind || 'goal', strict: !!g.strict, createdAt: num(g.createdAt),
      progress: { done: num(counts.reported), total: num(counts.sent) },
      ...(g.paused === true ? { paused: true, pausedAt: num(g.pausedAt) } : {}),
      ...(g.quiet === true ? { quiet: true } : {}),   // 规划者是后台会话
      _unread: [],
      _gone: [],   // 会话已经没了、不画那一行的直属成员：各自在环上那一段的状态（segsOf 用，环的段数才和「已回报 / 派出」对得上）
    };
    into(ws, g.cwd).groups.push(g.id);
    // 这个时刻的结局是不是暂停造成的（服务端先记下暂停再动手停）。项目对话的组不带 pausedAt，分不清先后，照原来的画
    const byPause = (at) => !!G.pausedAt && at >= G.pausedAt;

    const was = prevSess[pSid];
    const run = vacant ? null : runByRef.get(p.ref);
    const rec = vacant ? null : recByRef.get(p.ref);
    const P = blank({
      id: pSid, ref: vacant ? '' : p.ref, agent: vacant ? '' : p.agent || '', sessionId: vacant ? '' : p.sessionId || '',
      ws, group: g.id, role: 'planner', title: G.goal || String(p.title || ''), depth: 1, unreadAt: rec && rec.unread ? num(rec.at) : 0,
    });
    if (!vacant) placed.add(p.ref);
    if (rec && rec.unread) G._unread.push({ ref: rec.ref, at: num(rec.at) });
    sess[pSid] = P;

    // 折叠时只看得见规划者：等成员状态落定再写等待原因，不能只看工作组那份计数。
    let background = 0, stalled = false, offline = 0;
    const mem = [];
    for (const m of arr(g.members)) {
      if (!m || !m.ref) continue;
      if (plannerOf.has(m.ref) || placed.has(m.ref)) continue;   // 它是某个组的规划者，或已经算在前面的组里
      placed.add(m.ref);
      const mrun = runByRef.get(m.ref), mrec = recByRef.get(m.ref);
      // 成员的未读结局不管这一行画不画都记着：看过规划者 = 整组看过，要一并标掉，否则组会因为它再挂 30 分钟
      if (mrec && mrec.unread) G._unread.push({ ref: m.ref, at: num(mrec.at) });
      if (!mrun && m.live === 'gone') {
        if ((num(m.depth) || 2) <= 2) G._gone.push(m.reported ? 'seen' : call0(m) && FAILED_CALL.has(call0(m).state) ? 'err' : 'idle');
        continue;
      }
      const sid = keyOf(m.ref);
      if (sess[sid]) continue;
      const mwas = prevSess[sid];
      const call = m.call || null;
      const M = blank({
        id: sid, ref: m.ref, agent: m.agent || '', sessionId: m.sessionId || '', ws, group: g.id, role: 'member', calledBy: pSid,
        title: String(m.title || '') || (mrun ? plainTitle(mrun.title, mrun.userText, words) : '') || String((mrec && mrec.title) || m.name || ''),
        depth: num(m.depth) || 2, unreadAt: mrec && mrec.unread ? num(mrec.at) : 0,
        // 成员自己的工作目录（服务端补了才有；在跑的取在跑表里的）：认「住在组的协作空间外面」用（pagesCore.memberAway）
        ...((m.cwd || (mrun && mrun.cwd)) ? { cwd: String(m.cwd || mrun.cwd) } : {}),
        ...(m.via === 'joined' ? { joined: true } : {}),
        ...(m.todo && m.answer ? { todo: m.answer.kind === 'ask' ? 'ask' : 'deliver', answer: words.tr(String(m.answer.text || '')) } : {}),
      });
      const live = m.live === 'working' || m.live === 'background';
      // 因暂停停下的调用：记住它（_due = 停下的时刻），直到这条会话有了新的调用——继续之后、再次暂停都还认得，不当成失败
      const end = num(call && call.endedAt);
      if (!mrun && !live && !m.reported && call && call.state === 'stopped' && (byPause(end) || (mwas && mwas._due > 0 && mwas._due === end))) {
        M._due = end;
        if (mrec && mrec.unread && num(mrec.at) > end) applyOutcome(M, mrec, words);   // 停下之后它自己又有了没看过的结局
        else if (G.paused) { M.st = 'paused'; M.t0 = G.pausedAt || end; }
        else M.st = 'idle';
      }
      // 被暂停停下、但调用记录看不出来的：用户自己开的那一轮，或早已回报、又被用户叫起来的
      else if (G.paused && m.halted === true && !mrun && !live) { M.st = 'paused'; M.t0 = G.pausedAt || now; }
      else if (m.offline === true && !(mrun && (mrun.need || mrun.state !== 'background'))) {
        M.st = 'bg';
        M.step = { k: 'offline', t: words.offline(), mono: false, w: 'offline' };
        M.t0 = waitingNet(mwas) ? mwas.t0 : num(call && call.endedAt) || num(mrec && mrec.at) || now;
      } else if (mrun) applyRun(M, mrun, mwas, ctx);
      else if (m.reported) { M.st = 'seen'; M.result = words.tr(String((call && call.result) || (mrec && mrec.text) || '')); M.t0 = num(call && call.endedAt) || num(mrec && mrec.at); }
      else if ((mrec && mrec.outcome === 'error' && mrec.unread) || (call && FAILED_CALL.has(call.state))) {
        M.st = 'err';
        M.result = words.tr(String((mrec && mrec.outcome === 'error' && mrec.text) || (call && call.result) || (mrec && mrec.text) || ''));
        M.t0 = num(mrec && mrec.outcome === 'error' && mrec.at) || num(call && call.endedAt) || enteredAt(mwas, 'err', 0, now, now);
      } else if (mrec && mrec.outcome === 'done' && mrec.unread) applyOutcome(M, mrec, words);
      // 在跑表里没有、组那边却说它在干活（两份推送差了一拍）：照组说的画，免得规划者写着「等待 1 项回报」而它显示成闲置。
      // 上一份里它就是这个状态的话，起点、这一轮的开始、正显示的活动都原样接着——在「在跑表里」与「只有组说它在干活」之间
      // 来回时是同一轮，时长不能从 5 分钟跳成刚刚再跳回去，第二行也不该空一拍
      else if (live) {
        M.st = m.live === 'working' ? 'run' : 'bg';
        if (mwas && mwas.st === M.st && !waitingNet(mwas)) {
          M._turn = mwas._turn; M.step = mwas.step; M.t0 = mwas.t0 || now;
          // 节奏照样往前走一拍：排着的那个值到点就换上，due 不会停在过去（否则 wakeAt 落在过去，调用方会一直重算）
          if (mwas._shown) { M._shown = nextShown(mwas._shown, null, now); M.step = showStep(M._shown.cur, words) || mwas.step; }
        } else M.t0 = now;
      }
      else { M.st = 'idle'; M.t0 = mwas ? mwas.t0 : 0; }
      if (waitingNet(M)) offline++;
      else if (M.st === 'bg') {
        background++;
        stalled ||= M.step?.bgPhase === 'stalled';
        // 在跑表比组表先到时，旧一轮的已回报不能算作这次后台任务的最终回报。
        if (m.reported && !m.noCall && M.depth === 2 && G.progress.done > 0) G.progress.done--;
        M.step ||= { k: 'wait', t: words.bgRunning(), mono: false, w: 'bg', n: 0 };
        // 知道在等什么就写它（停滞的照旧写停滞）。服务端最多给 3 条，总数以在跑表的为准
        const tasks = arr(m.tasks).filter(Boolean);
        // 总数单独放在 tail：任务的说明往往是一整条命令，接在后面会先被截掉
        const n = Math.max(tasks.length, num(mrun && mrun.bg));
        if (tasks.length && M.step.bgPhase !== 'stalled') M.step = { ...M.step, k: 'wait', t: String(tasks[0]), task: true, ...(n > 1 ? { tail: words.more(n) } : {}) };
      }
      sess[sid] = M;
      mem.push(sid);
    }
    if (run) applyRun(P, run, was, ctx);
    else if (rec && rec.outcome === 'error' && rec.unread) applyOutcome(P, rec, words);
    // 项目对话的组不带 pausedAt，暂停也不一定停下在跑的：还有组员在跑时照原来的画，只补 halt
    else if (G.paused && !vacant && !(rec && rec.outcome === 'done' && rec.unread) && (G.pausedAt || !(num(counts.working) > 0 || background))) {
      P.st = 'paused';
      P.step = { k: 'pause', t: words.paused(), mono: false, w: 'paused' };
      P.t0 = G.pausedAt || enteredAt(was, 'paused', 0, now, num(g.lastAt));
    } else if (num(counts.working) > 0 || background || offline) {
      P.st = 'bg';
      // 还没回报的直属成员数（= 派出 − 已回报）；直属的都回报了、只剩更深一层的成员在干活时，用服务端数的在干活的数
      const n = Math.max(0, G.progress.total - G.progress.done) || num(p.waiting) || num(counts.working) || background || offline;
      const text = stalled ? words.stalledReports(n) : background ? words.bgReports(n) : words.reports(n);
      P.step = { k: 'wait', t: text, mono: false, w: 'reports', n, ...(background && { bgPhase: stalled ? 'stalled' : 'running' }) };
      P.t0 = enteredAt(was, 'bg', 0, now, num(g.lastAt) || num(g.createdAt));
    } else if (p.wake === true) {
      // 回报已到、规划者这一轮还没开出来（服务端说马上要唤醒它）：照在跑画，不闪它上一轮的结局；轮一开出来就接上在跑表。
      // 第二行是中性的「思考中」（同想的那一种），不空着；右侧时长接着数：从「等待回报」转过来的沿用它进入等待的时刻，
      // 已经在这一态的沿用自己的起点，头一回见到用最近一个成员回报的时刻
      P.st = 'run';
      P.step = showStep({ k: '', t: '', mono: false, w: 'think' }, words);
      const waited = was && was._turn === 0 && was.t0 && (was.st === 'run' || awaitingReports(was)) ? was.t0 : 0;
      P.t0 = waited || lastReportAt(g, recByRef) || num(g.lastAt) || now;
    } else if (rec && rec.outcome === 'done' && rec.unread) applyOutcome(P, rec, words);
    else if (vacant) { P.st = 'need'; P.need = { kind: 'vacant', text: '', mono: false, raw: 'vacant', tool: '' }; P.t0 = enteredAt(was, 'need', 0, now, num(g.lastAt)); }
    else if (rec) { P.st = 'seen'; P.result = words.tr(String(rec.text || '')); P.t0 = num(rec.at); }
    else { P.st = 'idle'; P.t0 = was ? was.t0 : 0; }
    if (G.paused && P.st !== 'paused') P.halt = true;
    if (G.progress.total > 0 && G.progress.done >= G.progress.total && P.st !== 'run' && P.st !== 'need' && P.st !== 'bg') {
      for (const id of mem) if (sess[id].todo === 'deliver') { delete sess[id].todo; delete sess[id].answer; }
    }
    G.members = reorder(mem, prevG && prevG.members);
    outGroups[g.id] = G;
  }

  // —— 散会话：在跑的，加上未读的最近结局里不属于任何组的 ——
  for (const run of runs) {
    if (placed.has(run.ref)) continue;
    const sid = keyOf(run.ref);
    if (sess[sid]) continue;
    const ws = spaceId(run.ws);
    sess[sid] = applyRun(blank({ id: sid, ref: run.ref, agent: run.agent || '', sessionId: run.sessionId || '', ws, title: plainTitle(run.title, run.userText, words) }), run, prevSess[sid], ctx);
    into(ws, run.cwd).loose.push(sid);
  }
  for (const rec of recByRef.values()) {
    if (!rec.unread || placed.has(rec.ref) || runByRef.has(rec.ref)) continue;
    const sid = keyOf(rec.ref);
    if (sess[sid]) continue;
    const ws = spaceId(rec.ws);
    sess[sid] = applyOutcome(blank({ id: sid, ref: rec.ref, agent: rec.agent || '', sessionId: rec.sessionId || '', ws, title: plainTitle(rec.title, '', words), unreadAt: num(rec.at) }), rec, words);
    into(ws, rec.cwd).loose.push(sid);
  }

  // —— 工作空间：开了协作的，加上有行的。顺序照总览，新冒出来的排在后面，之后不再挪 ——
  let cand = wsList.filter((w) => w.collab || bucket.has(w.key)).map((w) => w.key);
  const unknownWs = [];
  for (const id of bucket.keys()) {
    if (cand.includes(id)) continue;
    cand.push(id);
    if (id !== TEMP_SPACE && !wsByKey.has(id) && !info.has(id)) unknownWs.push(id);
  }
  // 空着的协作空间只留最近用过的几个（上线当天旧插件导入的就有 5 个）；其余等有活动再出现
  const idle = cand.filter((id) => !bucket.has(id));
  if (idle.length > EMPTY_COLLAB_MAX) {
    const recency = input.recency || {};
    const score = (id) => { const c = wsByKey.get(id).collab || {}; return Math.max(num(recency[id]), num(c.memory && c.memory.latest && c.memory.latest.at), num(c.since)); };
    const keep = new Set(idle.map((id, i) => ({ id, i, s: score(id) })).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, EMPTY_COLLAB_MAX).map((x) => x.id));
    cand = cand.filter((id) => bucket.has(id) || keep.has(id));
  }
  const prevSpaces = new Map(arr(prev && prev.spaces).map((s) => [s.id, s]));
  const spaces = reorder(cand, [...prevSpaces.keys()]).map((id) => {
    const w = wsByKey.get(id) || info.get(id) || null;
    const b = bucket.get(id) || { groups: [], loose: [], cwd: '' };
    const was = prevSpaces.get(id);
    // 组：新建的排在最前（同样稿的「新目标」），原有的先后不动
    const hadG = new Set(arr(was && was.groups));
    const freshG = b.groups.filter((x) => !hadG.has(x)).sort((x, y) => outGroups[y].createdAt - outGroups[x].createdAt);
    const keptG = arr(was && was.groups).filter((x) => b.groups.includes(x));
    return {
      id,
      name: (w && w.name) || (id === TEMP_SPACE ? words.temp() : baseName(b.cwd) || baseName(id) || id),
      path: (w && w.path) || b.cwd || '',
      collab: !!(w && w.collab), temp: !!(w && w.temp) || id === TEMP_SPACE, open: foldS[id] !== false,
      groups: [...freshG, ...keptG], loose: reorder(b.loose, was && was.loose),
      stats: null, live: false,
    };
  });

  let wakeAt = 0;
  for (const s of Object.values(sess)) if (s._shown && s._shown.due > 0 && (!wakeAt || s._shown.due < wakeAt)) wakeAt = s._shown.due;
  const view = { spaces, groups: outGroups, sess, wakeAt, unknownWs, count: Object.keys(sess).length, _alias: alias, _refs: refs };
  for (const sp of spaces) { sp.stats = spaceStats(view, sp); sp.live = sp.stats.active || sp.groups.length > 0; }
  return view;
}

// —— 读（同样稿的那几个，改成从视图里取）。参数顺序 (view, x)；写反了也认 ——
const isView = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.spaces) && !!v.sess;
const pair = (a, b) => (isView(a) ? [a, b] : [b, a]);

const RANK = { need: 0, err: 1, run: 2, bg: 3, done: 4, paused: 4.5, seen: 5, idle: 6 };
/** 行的先后只按「轮到谁」排：待处理最前，失败、运行中、后台、已完成未读、已暂停、已回报、闲置依次往后；同一档保持原来的先后。 */
export function byUrgency(a, b) {
  const [view, ids] = pair(a, b);
  const sess = (view && view.sess) || {};
  return arr(ids).map((id, i) => ({ id, i, r: RANK[sess[id] && sess[id].st] ?? 9 })).sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.id);
}

/**
 * 一个工作空间的状态计数：{ run, need, done, err, total, active }。run = 运行中，含本体已停、后台任务仍在运行的；
 * 规划者自己这一轮已经结束、只是在等成员回报的那一行不算进 run——在跑的是成员，各自已经算过（5 个成员在跑就是 5，不是 6）。
 * 规划者自己也在跑时照算。total 是全部行数。
 */
export function spaceStats(a, b) {
  const [view, sp] = pair(a, b);
  const ids = rowsOf(view, sp);
  let run = 0, need = 0, done = 0, err = 0;
  for (const id of ids) {
    const s = view.sess[id];
    const st = s && s.st;
    if (isRunning(s)) run++;
    else if (st === 'need') need++;
    else if (st === 'done') done++;
    else if (st === 'err') err++;
  }
  return { run, need, done, err, total: ids.length, active: run + need + done + err > 0 };
}

/** 一个工作空间里的全部行（组的规划者与成员在前，散会话在后）。 */
export function rowsOf(view, sp) {
  if (!view || !sp) return [];
  const out = [];
  for (const gid of arr(sp.groups)) { const G = view.groups[gid]; if (G) out.push(G.planner, ...G.members); }
  out.push(...arr(sp.loose));
  return out.filter((id) => view.sess[id]);
}

const SEG_RANK = { seen: 0, done: 0, need: 1, err: 2 };
/**
 * 规划者的环按直属成员分段：各段的状态，已回报的排前面。G 可以是组对象或组 id。
 * 段数 = 右侧「已回报 / 派出」的分母（服务端的 counts.sent）：会话已经没了、不画那一行的成员也占一段，
 * 按它的调用结果算已回报 / 失败 / 未回报（未回报画成进行中的淡段）。两边仍对不上（服务端计数与成员表差了一拍）时按分母补齐或截掉末尾。
 */
export function segsOf(a, b) {
  const [view, g] = pair(a, b);
  const G = typeof g === 'string' ? view && view.groups[g] : g;
  if (!view || !G) return [];
  const direct = arr(G.members).map((m) => view.sess[m]).filter((s) => s && s.depth <= 2);
  const out = [...direct.map((s) => s.st || 'run'), ...arr(G._gone)].sort((x, y) => (SEG_RANK[x] ?? 3) - (SEG_RANK[y] ?? 3));
  const total = num(G.progress && G.progress.total);
  if (total > 0) { while (out.length < total) out.push('idle'); out.length = total; }
  return out;
}

/** 组的回报进度 { done, total } =「已回报 / 派出」，只数直属（服务端的 counts.reported / counts.sent）。g 可以是组 id 或组对象。 */
export function groupProgress(a, b) {
  const [view, g] = pair(a, b);
  const G = typeof g === 'string' ? view && view.groups[g] : g;
  return G && G.progress ? { done: G.progress.done, total: G.progress.total } : { done: 0, total: 0 };
}

/** 按会话找行：{ ref } 或 { agent, sessionId }；只给 sessionId 时四家里找（各家的 id 都是随机串，撞不上）。找不到回 null。 */
export function findRow(view, { ref = '', agent = '', sessionId = '' } = {}) {
  if (!view) return null;
  if (ref) { const sid = (view._alias && view._alias[ref]) || ref; if (view.sess[sid]) return view.sess[sid]; }
  if (!sessionId) return null;
  for (const s of Object.values(view.sess)) if (s.sessionId === sessionId && (!agent || s.agent === agent)) return s;
  return null;
}

/**
 * 看过这一行时该标哪几条：[{ ref, at }]（at = 那条结局的时刻）。散会话与成员只标自己；
 * 规划者连同组里所有还有未读结局的成员一起标（含会话已经没了、这里不画的）。
 */
export function seenRefsFor(view, sid) {
  const s = view && view.sess[sid];
  if (!s) return [];
  const out = new Map();
  const add = (ref, at) => { if (ref && at > 0 && !/^[a-z0-9-]+:new:/.test(ref)) out.set(ref, Math.max(at, out.get(ref) || 0)); };
  add(s.ref, s.unreadAt);
  if (s.role === 'planner') for (const u of arr(view.groups[s.group] && view.groups[s.group]._unread)) add(u.ref, u.at);
  return [...out].map(([ref, at]) => ({ ref, at }));
}

/**
 * 前后两份视图的差 → 动效事件。首份（prev 为空）不发。
 *   { type: 'spawn', sid, from: 'dock:<agent>' | 'row:<sid>', delay }   新会话：散会话 / 规划者从 Dock 上那一家的图标飞来；成员从规划者那一行飞来，
 *                                                                       一次来了几个就依次错开 SPAWN_GAP_MS
 *   { type: 'report', from, to }                                        成员变成已回报：一颗珠子回到规划者
 *   { type: 'knock', sid }                                              变成待处理 / 已完成 / 失败：敲一下
 */
export function diffFx(prev, next) {
  if (!prev || !next) return [];
  const out = [];
  const lane = new Map();
  for (const [sid, s] of Object.entries(next.sess)) {
    const was = prev.sess[sid];
    if (!was) {
      if (s.calledBy) {
        if (!RUNNING.has(s.st) && s.st !== 'idle') { if (s.st === 'done' || s.st === 'err') out.push({ type: 'knock', sid }); continue; }
        const from = 'row:' + s.calledBy;
        // 规划者自己也是这一拍才出现的：等它那一滴先落下
        const n = lane.has(from) ? lane.get(from) : prev.sess[s.calledBy] ? 0 : 1;
        lane.set(from, n + 1);
        out.push({ type: 'spawn', sid, from, delay: n * SPAWN_GAP_MS });
      } else if (RUNNING.has(s.st) && s.agent) out.push({ type: 'spawn', sid, from: 'dock:' + s.agent, delay: 0 });
      else if (s.st === 'done' || s.st === 'err') out.push({ type: 'knock', sid });
      continue;
    }
    if (was.st === s.st) continue;
    if (s.st === 'seen') { if (s.role === 'member' && s.calledBy) out.push({ type: 'report', from: sid, to: s.calledBy }); }
    else if (s.st === 'need' || s.st === 'done' || s.st === 'err') out.push({ type: 'knock', sid });
  }
  return out;
}

/**
 * 「新行等一等」：在跑表与工作组是两条推送，同一次变化里工作组那条晚到 100–300ms——新成员会先当成散会话长出来、再跳进组里。
 * 所以新出现的 ref 如果落在协作空间里、又不在当前任何组里，先扣住，等下一份工作组推送或 HOLD_MS 到点再放（已有的行变状态不等）。
 * held = 上一次的返回值（Map<ref, 放行时刻>）；返回新的。服务端同一拍带上 groups（S1）之后调用方不走这条。
 */
export function holdNewRefs(held, { runs, groups, workspaces, prev, now }) {
  const out = new Map();
  const inGroup = new Set();
  for (const g of arr(groups)) {
    if (g && g.planner && g.planner.ref) inGroup.add(g.planner.ref);
    for (const m of arr(g && g.members)) if (m && m.ref) inGroup.add(m.ref);
  }
  const collab = new Set(arr(workspaces).filter((w) => w && w.collab).map((w) => w.key));
  const shown = new Set(Object.values((prev && prev.sess) || {}).map((s) => s.ref));
  const t = num(now) || Date.now();
  for (const r of arr(runs)) {
    if (!r || !r.ref || inGroup.has(r.ref) || shown.has(r.ref)) continue;
    if (r.sessionId && shown.has(`${r.agent}:new:${r.startedAt}`)) continue;   // 同一轮刚拿到 id：这一行已经画着
    if (!collab.has(r.ws)) continue;
    const until = held && held.has(r.ref) ? held.get(r.ref) : t + HOLD_MS;
    if (until > t) out.set(r.ref, until);
  }
  return out;
}
