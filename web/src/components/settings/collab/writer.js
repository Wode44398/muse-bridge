// 设置 ›「协作」的写队列（纯 JS，无 rune，node --test 直接测）。
//
// 为什么要排队：POST /api/collab/space 里的 agents 与 limits 是整份替换。按点击那一刻的登记各算各的请求体，
// 连拨两个开关（先关 Claude、紧接着关 Codex）时两发分别是「只关 Claude」与「只关 Codex」，后到的那发把前一发冲掉。
// 做法：
//   · 同一个协作空间的写排成一列，一次只在路上一发；每发轮到时才按「上一发落定后的登记」算请求体
//     （上一发的回包里有完整条目，直接拿它当下一发的底）；
//   · 每一发记的是「意图」（关 Claude、maxLive 改成 9……），不是请求体：界面显示 = 已落定的登记 + 还在排队 / 路上的意图依次叠上去，
//     开关点下去当场就是新状态，落定时值不变，不会先滑回去再滑过来；
//   · 中间一发失败：只丢掉它自己的意图，前面已落定的不动，后面的照常按落定值算——失败的那一项自然回到原值，别的改动都在。
// 意图：{ type: 'agent', id, on } | { type: 'limit', k, value /* null = 恢复默认 */ } | { type: 'limits' /* 四项一起恢复默认 */ }
//     | { type: 'ask', on } | { type: 'debug', on } | { type: 'mem', dir /* '' = 恢复自动判定 */ } | { type: 'on' } | { type: 'off' }
import { agentsWith, limitsWith, spaceBody, offBody, normPath, cleanSpaces } from './core.js';

/**
 * 一个意图在某份登记上的请求体：{ ok: true, body } | { ok: false, reason }（越界、关最后一家这类，不发）。c = { available, defaults, range }。
 * 登记为 null（空间是关着的，例如排在前面的「关闭」已经落定）：除了开 / 关，别的意图一律不发（reason 'off'）——
 * 改项的请求体都带 on: true，发出去会把空间重新打开、而且只带这一项设置。
 */
export function intentBody(path, entry, it, c = {}) {
  const type = it && it.type;
  if (!entry && type !== 'on' && type !== 'off') return { ok: false, reason: 'off' };
  const e = entry;
  switch (type) {
    case 'agent': {
      const r = agentsWith(e.agents === undefined ? null : e.agents, c.available, it.id, it.on);
      return r.ok ? { ok: true, body: spaceBody(path, { agents: r.agents }) } : r;
    }
    case 'limit': {
      const r = limitsWith(e.limits === undefined ? null : e.limits, it.k, it.value, c.defaults, c.range);
      return r.ok ? { ok: true, body: spaceBody(path, { limits: r.limits }) } : r;
    }
    case 'limits': return { ok: true, body: spaceBody(path, { limits: null }) };
    case 'ask': return { ok: true, body: spaceBody(path, { askFirst: !!it.on }) };
    case 'debug': return { ok: true, body: spaceBody(path, { debug: !!it.on }) };
    case 'mem': return { ok: true, body: spaceBody(path, { memoryDir: String(it.dir || '') }) };
    case 'on': return { ok: true, body: spaceBody(path) };
    case 'off': return { ok: true, body: offBody(path) };
    default: return { ok: false, reason: 'unknown' };
  }
}

/** 意图落在一份登记上之后的样子（关掉回 null）。算不出请求体的意图原样返回。 */
export function applyIntent(path, entry, it, c = {}) {
  const b = intentBody(path, entry, it, c);
  if (!b.ok) return entry || null;
  if (!b.body.on) return null;
  const base = entry || { path, key: '', since: 0, askFirst: false, debug: false, agents: null, memoryDir: '', memorySource: '', limits: null };
  const x = { ...base };
  for (const k of ['agents', 'limits', 'askFirst', 'debug']) if (k in b.body) x[k] = b.body[k];
  if ('memoryDir' in b.body) { x.memoryDir = b.body.memoryDir; x.memorySource = b.body.memoryDir ? 'pinned' : ''; }
  return x;
}

// 界面上先显示出来的意图：开关、派发前确认、上限。记忆目录（自动判定由服务端定）与开 / 关整个空间（关之前有确认框）不先显示
const SHOWN = new Set(['agent', 'limit', 'limits', 'ask', 'debug']);
/** 已落定的登记叠上排队中的意图（按先后），给界面显示用。 */
export function foldIntents(path, entry, intents, c = {}) {
  let e = entry || null;
  for (const it of intents || []) if (it && SHOWN.has(it.type) && e) e = applyIntent(path, e, it, c);
  return e;
}

/**
 * 写队列。send(body) → Promise<{ space, … }>（POST /api/collab/space）；ctx() → { available, defaults, range }（每发轮到时现取）；
 * onSuccess(path, body, res) 一发落定（先于 onChange，这样界面换成新登记的同一刻才撤掉那个意图）；onChange(path) 这个空间的队列变了。
 * enqueue(path, entry, intent) → Promise<{ ok, error?, reason?, body? }>；entry = 调用方眼下已落定的那条登记（队列空着时拿它当底）。
 */
export function createSpaceWriter({ send, ctx = () => ({}), onSuccess = () => {}, onChange = () => {} }) {
  const qs = new Map();   // normPath → { path, base, ops: [{ intent, resolve }] }
  function enqueue(path, entry, intent) {
    const k = normPath(path);
    let q = qs.get(k);
    if (!q) { q = { path, base: entry || null, ops: [] }; qs.set(k, q); }
    return new Promise((resolve) => {
      q.ops.push({ intent, resolve });
      onChange(path);
      if (q.ops.length === 1) run(k, q);
    });
  }
  async function run(k, q) {
    while (q.ops.length) {
      const op = q.ops[0];
      const c = ctx() || {};
      const b = intentBody(q.path, q.base, op.intent, c);
      let res;
      if (!b.ok) res = { ok: false, reason: b.reason };
      else {
        try {
          const r = await send(b.body);
          if (!b.body.on) q.base = null;
          else if (r && r.space && typeof r.space === 'object') q.base = cleanSpaces({ spaces: [{ ...r.space, key: (q.base && q.base.key) || r.space.key || '' }] }).spaces[0] || applyIntent(q.path, q.base, op.intent, c);
          else q.base = applyIntent(q.path, q.base, op.intent, c);
          res = { ok: true, body: b.body };
          try { onSuccess(q.path, b.body, r); } catch {}
        } catch (e) {
          res = { ok: false, error: e };
        }
      }
      q.ops.shift();
      if (!q.ops.length) qs.delete(k);
      try { onChange(q.path); } catch {}
      op.resolve(res);
    }
  }
  return {
    enqueue,
    /** 这个空间排着 / 在路上的意图（先后顺序）。 */
    pending: (path) => { const q = qs.get(normPath(path)); return q ? q.ops.map((o) => o.intent) : []; },
    /** 有没有哪个空间还在写。 */
    busy: () => qs.size > 0,
  };
}
