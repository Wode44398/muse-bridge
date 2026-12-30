// 候选的生成与排序（纯函数，node:test 直接测）。输入是面板此刻的状态 S 和各来源的数据，输出 { groups, mode, hint? }。
//
// 一条候选：{ key, kind, ref, title, seg（标题按命中切成的段）, sub, … }
//   kind：session 会话 / file 文件 / setting 设置项 / cmd 命令 / page 分页 / routine 定时任务 / manual 手册
//         / ask 交给 agent / nl 一句话解析成的操作 / ctx 带入的上下文 / opt 分步填参数时的一个选项 / more「再显示 n 条」
// 排序 = 匹配分 + 常用与最近 + 当前所在页面的那一家优先 + 待处理的优先。
import { prep, matchItem, terms, segments } from './match.js';
import { AGENT_KEYS, ROUTINE_KEYS } from './aliases.js';

export const SCOPES = [
  { id: 'all', ch: '' }, { id: 'cmd', ch: '>' }, { id: 'ses', ch: '@' }, { id: 'file', ch: '#' }, { id: 'set', ch: ':' }, { id: 'help', ch: '?' },
];
// 中文输入法下打出来的是全角符号，一样认
export const PREFIX = { '>': 'cmd', '》': 'cmd', '＞': 'cmd', '@': 'ses', '＠': 'ses', '#': 'file', '＃': 'file', ':': 'set', '：': 'set', '?': 'help', '？': 'help' };

const ST_BOOST = { need: 26, run: 14, err: 10, done: 8, idle: 0 };

// 预处理过的标题缓存（键 → { sig, ix }）：打字时每次都要对全部候选，分词和拼音只做一次
const IX = new Map();
function ixOf(key, label, sub, keys) {
  const sig = label + '|' + (sub || '') + '|' + (keys || '');
  const hit = IX.get(key);
  if (hit && hit.sig === sig) return hit.ix;
  const ix = { P: prep(label), S: sub ? prep(sub) : null, K: keys ? String(keys).split(/\s+/).filter(Boolean).map(prep) : null };
  IX.set(key, { sig, ix });
  if (IX.size > 4000) for (const k of [...IX.keys()].slice(0, 1000)) IX.delete(k);
  return ix;
}
const tail = (p) => String(p || '').split('/').filter(Boolean).pop() || '';
const dirOf = (p) => String(p || '').split('/').slice(0, -1).join('/');

const sKey = (s) => 'ses:' + s.agent + ':' + s.id;
const sessionItem = (s, m, extra) => ({ key: sKey(s), kind: 'session', ref: s, title: s.title, seg: segments(s.title, m?.idx), sub: s.project, ...extra });
const fileItem = (f, m) => ({ key: 'file:' + f.rel, kind: 'file', ref: f, title: tail(f.rel), seg: segments(tail(f.rel), m?.idx), sub: dirOf(f.rel) });
const setItem = (d, m) => ({ key: 'set:' + d.id, kind: 'setting', ref: d, title: d.label, seg: segments(d.label, m?.idx), sub: d.sec });
const cmdItem = (c, m) => ({ key: 'cmd:' + c.id, kind: 'cmd', ref: c, title: c.label, seg: segments(c.label, m?.idx), sub: c.group });
const pageItem = (p, m) => ({ key: 'page:' + p.id, kind: 'page', ref: p, title: p.label, seg: segments(p.label, m?.idx), sub: '' });
const routineItem = (r, m, sub) => ({ key: 'rt:' + r.id, kind: 'routine', ref: r, title: r.name || r.prompt || '', seg: segments(r.name || r.prompt || '', m?.idx), sub });
const manualItem = (x, m) => ({ key: 'man:' + x.id, kind: 'manual', ref: x, title: x.title, seg: segments(x.title, m?.idx), sub: x.sub || x.summary || '' });

function cap(S, groupId, items, n) {
  if (items.length <= n || S.expanded[groupId]) return items;
  return [...items.slice(0, n), { key: 'more:' + groupId, kind: 'more', group: groupId, n: items.length - n, title: S.L.more(items.length - n) }];
}

/** 这条会话的常用与最近分 */
function fre(S, key, mtime) {
  const ageMin = Math.max(0, (S.now - (mtime || 0)) / 60000);
  return S.useScore(key) + 30 * Math.exp(-ageMin / 2000);
}

function idleView(S) {
  const g = [], L = S.L.group, sc = S.scope;
  const mine = (s) => (S.pageAgent && s.agent === S.pageAgent ? 1 : 0);
  const live = S.sessions.filter((s) => !s.archived);
  const byRecent = (a, b) => (b.mtime || 0) - (a.mtime || 0);
  if (sc === 'all') {
    if (S.ctx) g.push({ id: 'ctx', label: L.ctx, ctx: S.ctx, items: S.ctxItems });
    const order = { need: 0, err: 1, done: 2 };
    const todo = live.filter((s) => s.st in order).sort((a, b) => order[a.st] - order[b.st] || byRecent(a, b));
    if (todo.length) g.push({ id: 'todo', label: L.todo, items: cap(S, 'todo', todo.map((s) => sessionItem(s)), 5) });
    const run = live.filter((s) => s.st === 'run').sort((a, b) => mine(b) - mine(a) || byRecent(a, b));
    if (run.length) g.push({ id: 'run', label: L.run, items: cap(S, 'run', run.map((s) => sessionItem(s)), 5) });
    if (!S.sys) {
      const next = S.routines.filter((r) => r.enabled && r.nextRun).sort((a, b) => a.nextRun - b.nextRun).slice(0, 2);
      if (next.length) g.push({ id: 'next', label: L.next, items: next.map((r) => routineItem(r, null, S.L.routineSub(r))) });
    }
    // 系统级小窗空着的时候只摆「等着你的」和「在跑的」：它是一条输入条，不该一呼出就铺一屏
    if (S.sys) return { groups: g, mode: 'idle', hint: '' };
    const recent = live.filter((s) => s.st === 'idle').sort((a, b) => mine(b) - mine(a) || fre(S, sKey(b), b.mtime) - fre(S, sKey(a), a.mtime)).slice(0, 4);
    const files = S.files.recent.slice(0, 2).map((f) => fileItem(f));
    if (recent.length || files.length) g.push({ id: 'recent', label: L.recent, items: [...recent.map((s) => sessionItem(s)), ...files] });
    if (!g.length) g.push({ id: 'page', label: L.page, items: S.pages.map((p) => pageItem(p)) });
  } else if (sc === 'cmd') {
    const by = new Map();
    for (const c of S.commands) { if (!by.has(c.group)) by.set(c.group, []); by.get(c.group).push(cmdItem(c)); }
    for (const [label, items] of by) g.push({ id: 'cmd:' + label, label, items });
  } else if (sc === 'ses') {
    const all = [...live].sort((a, b) => mine(b) - mine(a) || ST_BOOST[b.st] - ST_BOOST[a.st] || byRecent(a, b));
    if (all.length) g.push({ id: 'ses', label: L.sesAll, items: cap(S, 'ses', all.map((s) => sessionItem(s)), 12) });
  } else if (sc === 'file') {
    if (S.files.recent.length) g.push({ id: 'file', label: L.fileRecent, items: S.files.recent.map((f) => fileItem(f)) });
  } else if (sc === 'set') {
    const by = new Map();
    for (const d of S.settings) { if (!by.has(d.sec)) by.set(d.sec, []); by.get(d.sec).push(setItem(d)); }
    for (const [label, items] of by) g.push({ id: 'set:' + label, label, items: cap(S, 'set:' + label, items, 8) });
  } else if (sc === 'help') {
    if (S.manual.chapters.length) g.push({ id: 'help', label: L.help, items: S.manual.chapters.map((c) => manualItem(c)) });
  }
  return { groups: g, mode: 'idle', hint: g.length ? '' : S.L.idleHint[sc] || '' };
}

function searchView(S, q, tsIn) {
  const sc = S.scope, L = S.L.group;
  let ts = tsIn;
  const want = (k) => sc === 'all' || sc === k;
  // 会话范围里，第一个词是某家 agent 的名字时当作筛选
  let only = '';
  if (sc === 'ses' && ts.length) {
    const a = Object.keys(AGENT_KEYS).find((id) => ts[0].length >= 2 && AGENT_KEYS[id].split(' ').some((n) => n.startsWith(ts[0])));
    if (a) { only = a; ts = ts.slice(1); }
  }
  const buckets = [];
  const add = (id, label, rows, n) => { if (rows.length) { rows.sort((a, b) => b.score - a.score); buckets.push({ id, label, best: rows[0].score, rows, n }); } };

  if (want('ses')) {
    const title = [], arch = [], seen = new Set();
    for (const s of S.sessions) {
      if (only && s.agent !== only) continue;
      const m = ts.length ? matchItem(ts, ixOf(sKey(s), s.title, s.project, AGENT_KEYS[s.agent])) : { score: 0, idx: [], via: 'title' };
      if (!m) continue;
      seen.add(sKey(s));
      // 只靠 agent 名 / 项目名对上的（标题没命中）：状态和常用的加分打四折，别压过真正叫这个名字的东西
      const bonus = (fre(S, sKey(s), s.mtime) + ST_BOOST[s.st] + (s.agent === S.pageAgent ? 8 : 0)) * (m.via === 'title' || !ts.length ? 1 : 0.4);
      (s.archived ? arch : title).push({ score: m.score + bonus, it: sessionItem(s, m) });
    }
    // 正文里搜到的（服务端回来的）：标题已经命中的不重复列
    const body = [];
    if (S.remote && S.remote.q === q) {
      for (const r of S.remote.rows) {
        if (only && r.agent !== only) continue;
        if (seen.has(sKey(r))) continue;
        const live = S.sessions.find((s) => s.agent === r.agent && s.id === r.id);
        const s = live || { ...r, st: 'idle', need: null, act: null };
        body.push({ score: 18 + fre(S, sKey(s), s.mtime), it: sessionItem(s, null, { snip: r.snippet, tier: 'body' }) });
      }
    }
    if (sc === 'ses') {
      add('ses', only ? S.L.agentSessions(only) : L.title, title, 8);
      add('ses-body', L.body, body, 6);
      add('ses-arch', L.arch, arch, 3);
    } else add('ses', L.ses, [...title, ...body.map((r) => ({ ...r, score: r.score * 0.8 }))], 4);
  }
  if (want('cmd')) add('cmd', L.cmd, S.commands.map((c) => { const m = matchItem(ts, ixOf('cmd:' + c.id, c.label, c.group, c.keys)); return m && { score: m.score + 6 + S.useScore('cmd:' + c.id), it: cmdItem(c, m) }; }).filter(Boolean), sc === 'cmd' ? 12 : 3);
  if (want('set')) add('set', L.set, S.settings.map((d) => {
    const m = matchItem(ts, ixOf('set:' + d.id, d.label, d.sec, (d.keys || '') + ' ' + (d.options || []).map((o) => o[1]).join(' ')));
    return m && { score: m.score + (d.ctl === 'go' ? 0 : 4) + S.useScore('set:' + d.id), it: setItem(d, m) };
  }).filter(Boolean), sc === 'set' ? 12 : 3);
  if (want('file')) {
    const pool = new Map();
    for (const f of S.files.recent) pool.set(f.rel, f);
    for (const f of S.files.rows) pool.set(f.rel, f);
    add('file', L.file, [...pool.values()].map((f) => { const m = matchItem(ts, ixOf('file:' + f.rel, tail(f.rel), dirOf(f.rel), '')); return m && { score: m.score + S.useScore('file:' + f.rel), it: fileItem(f, m) }; }).filter(Boolean), sc === 'file' ? 12 : 3);
  }
  if (sc === 'all') {
    add('page', L.page, S.pages.map((p) => { const m = matchItem(ts, ixOf('page:' + p.id, p.label, '', p.keys)); return m && { score: m.score + 10 + S.useScore('page:' + p.id), it: pageItem(p, m) }; }).filter(Boolean), 3);
    add('rt', L.rt, S.routines.map((r) => { const m = matchItem(ts, ixOf('rt:' + r.id, r.name || r.prompt || '', '', ROUTINE_KEYS)); return m && { score: m.score, it: routineItem(r, m, S.L.routineSub(r)) }; }).filter(Boolean), 2);
  }
  if (sc === 'help' && S.manual.q === q && S.manual.hits.length) {
    buckets.push({ id: 'help', label: L.help, best: 1, rows: S.manual.hits.map((h, i) => ({ score: 100 - i, it: manualItem(h) })), n: 8 });
  } else if (sc === 'help') {
    add('help', L.help, S.manual.chapters.map((c) => { const m = matchItem(ts, ixOf('man:' + c.id, c.title, c.summary, c.id)); return m && { score: m.score, it: manualItem(c, m) }; }).filter(Boolean), 8);
  }

  buckets.sort((a, b) => b.best - a.best);
  const g = [];
  const sentence = sc === 'all' && !!S.nl;
  if (sentence) g.push({ id: 'nl', label: L.nl, items: [{ key: 'nl', kind: 'nl', title: q }] });
  // 全部范围：把跨类别分数最高的一条提到最上面
  if (sc === 'all' && buckets.length && buckets[0].best >= 34 && !sentence) {
    const top = buckets[0].rows.shift();
    g.push({ id: 'top', label: L.top, items: [top.it] });
    if (!buckets[0].rows.length) buckets.shift();
  }
  for (const b of buckets) g.push({ id: b.id, label: b.label, items: cap(S, b.id, b.rows.map((r) => r.it), b.n) });
  if (sc === 'all' && S.canAsk) g.push({ id: 'ask', label: L.ask, items: [{ key: 'ask', kind: 'ask', title: q }] });
  const pending = (want('ses') && S.searching.ses) || (want('file') && S.searching.file);
  return { groups: g, mode: 'search', hint: g.length ? '' : pending ? S.L.searching : S.L.none };
}

// 分步填参数：列表 = 这一步的选项
function flowView(S) {
  const f = S.flow, p = f.cmd.params[f.step];
  const q = S.q.trim(), ts = terms(q);
  const opts = p.options ? p.options(S.model, f.args) || [] : [];
  const rows = opts.map((o) => { const m = matchItem(ts, ixOf('opt:' + f.cmd.id + ':' + p.id + ':' + o.id, o.label, '', '')); return m && { score: m.score, it: { key: 'opt:' + o.id, kind: 'opt', ref: o, title: o.label, seg: segments(o.label, m.idx), sub: o.sub || '' } }; }).filter(Boolean);
  if (ts.length) rows.sort((a, b) => b.score - a.score);
  const items = rows.map((r) => r.it);
  if (p.free && q && !opts.some((o) => o.label === q)) items.unshift({ key: 'opt:__free', kind: 'opt', ref: { id: '__free', label: q, free: true }, title: q, seg: [{ t: q, on: false }], sub: '' });
  return { groups: items.length ? [{ id: 'opt', label: p.label, items }] : [], mode: 'flow', hint: items.length ? p.note || '' : p.hint || '' };
}

export function buildView(S) {
  if (S.flow) return flowView(S);
  const q = S.q.trim();
  const ts = terms(q);
  return ts.length ? searchView(S, q, ts) : idleView(S);
}
