// 记忆板的数据模型（纯函数，不碰 DOM；model.test.js 直接测）。
// 输入：服务端给的图（runtime/memory-graph.mjs 的结果；共用记忆同形、多带 files[rel].edit；dimensio 来源由
// lib/dimensioMemory.js 映射成同形）+ 手册清单（GET /api/memory/handbooks 的结果）。
// 输出：
//   notes        每一张卡（记忆一篇 = 'm:<ref>'，手册一份 = 'h:<n>'）的元数据
//   arrange(m)   三种排列各自的「版」：index 照索引的小节、time 按改动时间、type 按类型（喂给 layout.js）
//   search()     标题 / 名字 / 钩子；正文命中由服务端搜好传进来（bodyHits）
//   related()    链出 / 被链接（双链与没成为索引边的链接）
//   loadChain()  某一家 agent 开工时自动载入的几份（常驻上下文）
import { t } from '../i18n.js';
import { typeLabel, editOf } from '../memoryTree.js';

// 每一版一个低饱和的色相（只出现在版名前和卡片角上的小点；共用卡，不取任何一家的品牌色）
export const HUES = [245, 155, 95, 15, 300, 200, 125, 340];
export const TYPES = ['feedback', 'user', 'project', 'reference'];
const DAY = 864e5;
const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** 改动时间 → 远景小样的墨色档（a0 = 24 小时内，卡角有一颗墨点） */
export const ageClass = (ms, now = Date.now()) => { const d = (now - ms) / DAY; return d < 1 ? 'a0' : d < 7 ? 'a1' : d < 30 ? 'a2' : 'a3'; };
/** 约略 token 数的写法：1234 → 1.2k */
export const fmtTok = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n || 0)));

/**
 * 一篇的「谁改的」：协作空间里的台账（files[rel].edit）优先，其次 frontmatter 的 last_edited_by（自报的，记作不确定）。
 * → { who: 'agent' | 'user' | 'unknown', agent, sure, at } | null
 */
export function whoOf(f) {
  if (!f) return null;
  if (f.edit) return editOf(f.edit);
  if (f.by) return editOf({ by: f.by, at: f.mtime, sure: false });
  return null;
}
/** 筛选用的键：四家的 id / 'user' / ''（认不出） */
export const whoKey = (w) => (!w ? '' : w.who === 'agent' ? w.agent : w.who === 'user' ? 'user' : '');

/**
 * graph：图（可为 null = 还没有记忆）；books：手册清单 { books: [...], load: { claude: [...], … } }（可为 null）。
 * opts.host = 这张卡挂在哪一家的分页（中景卡片只给「不是这一家改的」挂标志）。
 */
export function buildBoardModel(graph, books = null, opts = {}) {
  const files = (graph && graph.files) || {};
  const notes = new Map();
  const byName = new Map();
  for (const [ref, f] of Object.entries(files)) {
    const who = whoOf(f);
    const n = {
      id: 'm:' + ref, kind: 'note', ref, title: f.label || ref, name: f.name || ref.replace(/\.md$/i, ''),
      hook: f.hook || f.description || '', desc: f.description || '', type: f.type || '', mtime: f.mtime || 0,
      who, whoKey: whoKey(who), size: f.size || 0, lines: f.lines || 0, dead: f.dead || [], ins: f.in || 0, outs: f.out || 0,
      hue: null, sheet: '', tray: '', eyebrow: '', index: false, loose: false,
    };
    notes.set(n.id, n);
    for (const k of [n.name, ref, ref.replace(/\.md$/i, '')]) if (k && !byName.has(k.toLowerCase())) byName.set(k.toLowerCase(), n.id);
  }

  // —— 手册：每一份一张「书」卡 ——
  const bookList = [];
  for (const h of (books && books.books) || []) {
    const n = {
      id: 'h:' + h.id, kind: 'book', ref: h.id, title: h.name, name: h.name, group: h.group || h.name, path: h.path, dir: h.dir, show: h.show || h.path,
      scope: h.scope || '', readers: h.readers || [], outline: h.outline || [], h1: h.title || '', excerpt: h.excerpt || '',
      hook: h.show || h.path || '', desc: [h.title, ...(h.outline || []).map((o) => o.t)].filter(Boolean).join(' '), type: '', mtime: h.mtime || 0, who: null, whoKey: '', size: h.size || 0, lines: h.lines || 0,
      tok: h.tok || 0, dead: [], ins: 0, outs: 0, hue: null, sheet: t('手册'), tray: h.name, eyebrow: '', index: false, loose: false,
    };
    notes.set(n.id, n);
    bookList.push(n);
  }

  // —— 照索引排：一个「全是单篇、或单篇 + 小节」的节点 = 一版；更深的层级写进版头上面那行小字 ——
  const isLeaf = (n) => n.kind === 'file' && !n.children.length;
  const simple = (n) => isLeaf(n) || (n.kind !== 'file' && n.children.every(isLeaf));
  const labelOf = (n) => (n.kind === 'file' ? files[n.ref]?.label || n.ref : n.kind === 'unindexed' ? t('未索引') : n.label || '');
  const indexSheets = [];
  let hi = 0;
  const push = (id, title, eyebrow, ref, trays, kind) => {
    const loose = kind === 'loose';
    const s = { id, title, eyebrow, hue: loose ? null : HUES[hi++ % HUES.length], ref, kind: 'notes', trays };
    for (const tr of trays) for (const nid of tr.ids) {
      const n = notes.get(nid);
      if (n) Object.assign(n, { sheet: title, tray: tr.title, hue: s.hue, eyebrow, loose });
    }
    indexSheets.push(s);
  };
  const leafIds = (list) => list.filter((c) => c.kind === 'file').map((c) => 'm:' + c.ref);
  const traysOf = (n) => {
    const out = [], direct = n.children.filter(isLeaf);
    if (direct.length) out.push({ id: 't:' + n.id, title: '', ids: leafIds(direct) });
    for (const c of n.children) if (!isLeaf(c)) out.push({ id: 't:' + c.id, title: labelOf(c), ids: leafIds(c.children) });
    return out;
  };
  const fileRef = (n) => (n.kind === 'file' && files[n.ref] ? 'm:' + n.ref : null);
  const walk = (n, crumbs, isRoot) => {
    if (n.kind === 'file' && n.children.length && notes.get('m:' + n.ref)) notes.get('m:' + n.ref).index = true;
    if (!isRoot && n.children.every(simple)) { push('s:' + n.id, labelOf(n), crumbs.join(' › '), fileRef(n), traysOf(n), n.kind === 'unindexed' ? 'loose' : ''); return; }
    const direct = n.children.filter(isLeaf);
    const rest = n.children.filter((c) => !isLeaf(c));
    const down = isRoot ? [] : [...crumbs, labelOf(n)];
    if (direct.length) {
      const title = isRoot ? (rest.some((c) => c.kind !== 'unindexed') ? t('未分组') : t('已索引')) : labelOf(n);
      push('s:' + n.id + ':direct', title, crumbs.join(' › '), isRoot ? null : fileRef(n), [{ id: 't:' + n.id + ':direct', title: '', ids: leafIds(direct) }]);
    }
    for (const c of rest) {
      if (c.kind !== 'file' && c.children.every(isLeaf)) push('s:' + c.id, labelOf(c), down.join(' › '), null, [{ id: 't:' + c.id, title: '', ids: leafIds(c.children) }], c.kind === 'unindexed' ? 'loose' : '');
      else walk(c, down, false);
    }
  };
  if (graph && graph.tree) walk(graph.tree, [], true);
  const rootId = graph && graph.rootRel && notes.has('m:' + graph.rootRel) ? 'm:' + graph.rootRel : '';
  if (rootId) notes.get(rootId).index = true;

  const bookSheet = () => {
    if (!bookList.length) return [];
    const groups = new Map();
    for (const b of bookList) { if (!groups.has(b.group)) groups.set(b.group, []); groups.get(b.group).push(b.id); }
    return [{ id: 's:books', title: t('手册'), eyebrow: '', hue: null, ref: null, kind: 'books', trays: [...groups].map(([g, ids]) => ({ id: 't:books:' + g, title: g === 'rules' ? t('规则') : g, ids })) }];
  };
  const cardNotes = () => [...notes.values()].filter((n) => n.kind === 'note' && !n.index);
  const ghost = () => ({ id: 's:ghost', title: t('记忆'), eyebrow: '', hue: null, ref: null, kind: 'ghost', trays: [] });

  function arrange(mode = 'index', now = Date.now()) {
    const list = cardNotes();
    if (!list.length) return { sheets: [...bookSheet(), ghost()] };
    if (mode === 'time') {
      const buckets = new Map();
      const key = (n) => {
        const d = (now - n.mtime) / DAY;
        if (d < 1) return t('24 小时内');
        if (d < 7) return t('7 天内');
        if (d < 30) return t('30 天内');
        const dt = new Date(n.mtime);
        return t('{y} 年 {m} 月', { y: dt.getFullYear(), m: dt.getMonth() + 1 });
      };
      for (const n of list.slice().sort((a, b) => b.mtime - a.mtime)) { const k = key(n); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(n.id); }
      return { sheets: [...bookSheet(), ...[...buckets].map(([k, ids]) => ({ id: 's:time:' + k, title: k, eyebrow: '', hue: null, ref: null, kind: 'notes', trays: [{ id: 't:time:' + k, title: '', ids }] }))] };
    }
    if (mode === 'type') {
      const out = [];
      for (const ty of [...TYPES, '']) {
        const mine = list.filter((n) => (TYPES.includes(n.type) ? n.type : '') === ty);
        if (!mine.length) continue;
        // 一类很多时按原来所在的版再分小节，免得一版几百张卡看不出头绪
        const groups = new Map();
        for (const n of mine) { const k = mine.length > 40 ? n.sheet : ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n.id); }
        out.push({ id: 's:type:' + ty, title: ty ? typeLabel(ty) : t('未标注类型'), eyebrow: '', hue: null, ref: null, kind: 'notes', trays: [...groups].map(([k, ids]) => ({ id: 't:type:' + ty + ':' + k, title: k, ids })) });
      }
      return { sheets: [...bookSheet(), ...out] };
    }
    return { sheets: [...bookSheet(), ...indexSheets] };
  }

  // —— 关联 ——
  const outs = new Map(), ins = new Map();
  for (const l of (graph && graph.links) || []) {
    const a = 'm:' + l.from, b = 'm:' + l.to;
    if (!notes.has(a) || !notes.has(b) || a === b) continue;
    if (!outs.has(a)) outs.set(a, []);
    if (!ins.has(b)) ins.set(b, []);
    if (!outs.get(a).includes(b)) outs.get(a).push(b);
    if (!ins.get(b).includes(a)) ins.get(b).push(a);
  }
  const related = (id) => ({ out: (outs.get(id) || []).filter((x) => x !== rootId), in: (ins.get(id) || []).filter((x) => !notes.get(x)?.index) });
  const resolve = (target) => {
    const s = String(target || '').replace(/\\/g, '/').toLowerCase();
    const base = s.split('/').pop();
    return byName.get(s) || byName.get(s.replace(/\.md$/i, '')) || byName.get(base) || byName.get(base.replace(/\.md$/i, '')) || '';
  };

  // —— 搜索：filter = { types: Set, by: Set, age: 天数, issue: 'dead' | 'loose' | '' }；bodyHits = Map<ref, 摘录>（服务端搜的正文） ——
  function search(q, f = null, bodyHits = null, now = Date.now()) {
    const s = String(q || '').trim().toLowerCase();
    const has = (x) => !!x && x.toLowerCase().includes(s);
    const filtered = !!(f && (f.types?.size || f.by?.size || f.age || f.issue));
    const out = [];
    for (const n of notes.values()) {
      if (n.index && !s) continue;
      if (f) {
        if (f.types?.size && !f.types.has(n.type)) continue;
        if (f.by?.size && !f.by.has(n.whoKey)) continue;
        if (f.age && (now - n.mtime) / DAY > f.age) continue;
        if (f.issue === 'dead' && !n.dead.length) continue;
        if (f.issue === 'loose' && !n.loose) continue;
      }
      let score = 1, snip = '';
      if (s) {
        const lab = n.title.toLowerCase();
        if (lab.startsWith(s)) score = 100;
        else if (lab.includes(s)) score = 80;
        else if (has(n.name) || has(n.ref) || has(n.show)) score = 60;
        else if (has(n.hook) || has(n.desc)) score = 40;
        else if (bodyHits && bodyHits.has(n.kind === 'book' ? n.id : n.ref)) { score = 20; snip = bodyHits.get(n.kind === 'book' ? n.id : n.ref) || ''; }
        else continue;
      }
      out.push({ id: n.id, score, mtime: n.mtime, snip });
    }
    out.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
    return { list: out, filtered, query: s };
  }

  // —— 常驻上下文：某一家开工时自动载入的几份，按顺序 ——
  // 条目 { id（板上那张卡；记忆总索引不上板但能打开，给它的 'm:' id；都不是为 ''）, name, what, tok, lines, cut, open: { ws, rel } }
  const sameDir = (a, b) => !!a && !!b && normPath(a) === normPath(b);
  function loadChain(agent) {
    const chain = (books && books.load && books.load[agent]) || [];
    return chain.map((e) => {
      if (e.kind === 'book') {
        const n = notes.get('h:' + e.id);
        return n ? { id: n.id, name: n.show, what: scopeText(n.scope), tok: e.tok ?? n.tok, lines: n.lines, cut: !!e.cut, open: { ws: n.dir, rel: n.name } } : null;
      }
      const here = graph && graph.rootRel === e.rel && sameDir(e.dir, opts.memoryDir) ? 'm:' + e.rel : '';
      const what = e.what === 'snapshot' ? t('共用记忆索引 · 快照') : e.what === 'collab' ? t('共用记忆索引') : t('记忆总索引');
      return { id: here, name: e.show || e.rel, what, tok: e.tok || 0, lines: e.lines || 0, cut: !!e.cut, open: { ws: e.dir, rel: e.rel } };
    }).filter(Boolean);
  }

  const cards = cardNotes();
  const stats = {
    notes: cards.length,
    dead: cards.filter((n) => n.dead.length).length,
    loose: cards.filter((n) => n.loose).length,
  };
  const latest = () => cards.reduce((a, b) => (!a || b.mtime > a.mtime ? b : a), null);
  const host = opts.host || 'claude';

  return { notes, books: bookList, rootId, arrange, related, resolve, search, loadChain, stats, latest, host, exists: !!(graph && graph.tree) };
}

export function scopeText(scope) {
  return scope === 'user' ? t('用户全局') : scope === 'parent' ? t('上级目录') : scope === 'project' ? t('项目') : scope === 'local' ? t('本地') : scope === 'sub' ? t('子目录') : '';
}
