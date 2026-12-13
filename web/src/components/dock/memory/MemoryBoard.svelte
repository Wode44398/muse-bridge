<script>
  // 记忆板：工作台「记忆」卡的正文。条目再多也不长成一条——记忆按索引小节分成等宽的「版」，排成报纸那样的几栏，
  // 一版不超过一屏；缩放只换细节（远景缩印小样、中景标题、近景全卡）。版面算法 lib/memoryBoard/layout.js，
  // 数据模型 model.js，板面引擎 board.js（命令式 DOM）；这里管浮在板上的控件、浮层与阅读面板。
  //
  // 控件不做通栏，各是一枚浮着的胶囊：左上 项目（点开切换，内容由宿主给）+ 所在位置；右上 搜索 · 排列 · 常驻上下文 · 更多；
  // 左下 最近改动；右下 上一版 / 下一版 · 缩放（触屏只留翻版和倍率，缩放靠捏合）。
  // 阅读面板（reader，宿主给：现成的 md 查看器或 dimensio 的详情）：卡片窄于 860 时从被点的卡原地长出来、盖满；
  // 宽了就停在右边，板留在左边，换一篇时板跟着飞到那张卡、连出它的关联。
  import './board.css';
  import { untrack } from 'svelte';
  import { createBoard, whoMark, esc } from '../../../lib/memoryBoard/board.js';
  import { layoutBoard } from '../../../lib/memoryBoard/layout.js';
  import { buildBoardModel, fmtTok, TYPES } from '../../../lib/memoryBoard/model.js';
  import { typeLabel } from '../../../lib/memoryTree.js';
  import { relTime } from '../../../lib/format.js';
  import { pushBackLayer } from '../../../lib/nav.js';
  import { reduced } from '../../../lib/motion.js';
  import { screenOn } from '../../../lib/state.svelte.js';
  import { screenOf, agentName, AGENT_ORDER } from '../../../lib/collab/agents.js';
  import { copyText } from '../../../lib/clipboard.js';
  import { t, tc } from '../../../lib/i18n.js';

  let {
    graph = null, books = null, memoryDir = '', host = 'claude', dark = false, name = '', loading = false,
    status = null,          // snippet：盖在板上的说明（出错 / 共用记忆用不了）；左上的项目胶囊照样在，能切走
    project = null,         // snippet(close)：项目胶囊点开的那张菜单
    notice = '',            // 项目胶囊下面一行小字
    recent = null,          // { ref, label, who, at, gone }：共用记忆台账里的最近改动（没有就用板上最新的一篇）
    searchBody = null,      // (q) => Promise<Map<ref, 摘录>>：正文搜索；null = 这个来源不搜正文
    dir = '', dirNote = '', // 复制路径用
    pvOn = false, pvId = '', reader = null,
    onopen, onopenfile, onrefresh, onkey = '',
  } = $props();

  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  const MODE_LS = 'bridge.memory.board.mode';
  let mode = $state((() => { try { return ['index', 'time', 'type'].includes(localStorage.getItem(MODE_LS)) ? localStorage.getItem(MODE_LS) : 'index'; } catch { return 'index'; } })());

  let rootEl = $state(), boardHost = $state(), pvEl = $state();
  let board = null;
  let model = $state.raw(null);   // 整份换掉才算变（不做深层代理：四百篇的 Map 不必包一层）
  let mver = $state(0);
  let lod = $state('far'), pct = $state(100);
  let size = $state({ w: 0, h: 0 });
  const wide = $derived(size.w >= 860);

  // —— 板面引擎 ——
  $effect(() => {
    if (!boardHost) return;
    const b = createBoard(boardHost, {
      onOpen: (id, el) => open(id, !!el),
      onHover: (id, el) => hover(id),
      onHold: (id) => showPeek(id, true),
      onFocus: (id) => { if (id) showPeek(id, false); else hidePeek(); },
      onBlank: () => { hidePeek(); closePop(); if (searching && !q) closeSearch(); },
      onTouch: () => { hidePeek(); closePop(); },
      onPan: () => hidePeek(),
      onDive: () => hidePeek(),
      onCamera: (cam) => { const v = Math.round(cam.k * 100); if (v !== pct) pct = v; crumbSoon(); if (peek && !peek.touch) hidePeek(); },
      onSettle: () => crumbsNow(),
      onLod: (l) => { lod = l; crumbSoon(); },
      onResize: (w, h) => { size = { w, h }; untrack(() => { relayout(false, true); }); },
      onSearch: () => openSearch(),
      onEscape: () => { if (pop) { closePop(); return true; } if (searching) { closeSearch(); return true; } return false; },
    });
    board = b;
    size = b.size;
    untrack(() => rebuild(true));
    return () => { b.destroy(); board = null; };
  });

  // 数据变了就重建（静默重拉也走这里）：机位不动；有改动的卡过一道墨
  let lastKey = '', lastStamp = new Map(), lastSig = '', hadGraph = false, hadBooks = false;
  $effect(() => {
    graph; books; memoryDir; host; onkey;
    untrack(() => rebuild(false));
  });
  // 板上看得见的东西的签名：静默重拉回来的数据一字没变（关掉阅读面板、别的目录有改动都会重拉）就不重建
  const sigOf = (m) => [...m.notes.values()].map((n) => [n.id, n.mtime, n.title, n.hook, n.whoKey, n.who?.sure ? 1 : 0, n.sheet, n.tray, n.dead.length, n.tok || 0, (n.readers || []).join()].join('\u0001')).join('\u0002')
    + '\u0003' + JSON.stringify(books?.load || null);
  function rebuild(first) {
    if (!board) return;
    const prev = lastStamp;
    const next = buildBoardModel(graph, books, { host, memoryDir });
    const scope = onkey + '|' + memoryDir;
    const sig = sigOf(next);
    if (!first && scope === lastKey && sig === lastSig && !!graph === hadGraph && !!books === hadBooks) { model = next; mver++; return; }
    lastSig = sig;
    const keepCur = board.current;
    model = next;
    lastStamp = new Map([...model.notes.values()].map((n) => [n.id, n.mtime]));
    board.setModel(model);
    board.setLayout(layoutBoard(model.arrange(mode), board.size), {});
    mver++;
    // 换了项目 / 来源，或者图从「还没到」变成「到了」：重新入场；只是手册后到：在全景就重新取景；其余是静默重拉，机位不动
    const fresh = first || scope !== lastKey || (!!graph && !hadGraph);
    const booksCame = !!books && !hadBooks;
    lastKey = scope; hadGraph = !!graph; hadBooks = !!books;
    if (fresh) { view = { overview: true, sheet: '' }; board.enter(); }
    else {
      if (booksCame && view.overview) board.flyTo(board.homeCam());
      // 静默重拉：新写的、改过的卡过一道墨（只挑看得见的）；刚才看的那张的描边接着留
      for (const [id, m] of lastStamp) if (prev.size && prev.has(id) && prev.get(id) !== m && board.cardVisible(id)) board.pulse(id);
      const cur = pvOn && pvId ? pvId : keepCur;
      if (cur && board.has(cur)) board.setCurrent(cur);
    }
    crumbKey = null;
    crumbsNow();
  }

  // —— 排列 ——
  let view = { overview: true, sheet: '' };   // 机位每次落稳时记一笔（换卡片尺寸后照这个取景）
  function relayout(animate, keepView) {
    if (!board || !model) return;
    const sheetId = view.sheet, wasOverview = view.overview;
    board.setLayout(layoutBoard(model.arrange(mode), board.size), { animate });
    crumbKey = null;
    if (keepView) {
      const p = !wasOverview && sheetId ? board.layout.parts.find((x) => x.sheet.id === sheetId) : null;
      if (pvOn && wide && pvId && board.has(pvId)) board.flyTo(board.cardCam(pvId), { jump: true });
      else if (p) board.flyTo(board.partCam(p), { jump: true });
      else board.flyTo(board.fitAllCam(), { jump: true });
    }
    crumbsNow();
  }
  function setMode(m) {
    if (m === mode) return;
    mode = m;
    try { localStorage.setItem(MODE_LS, m); } catch { /* 隐私模式 */ }
    relayout(true, false);
    board?.fitAll({ dur: 620 });
  }

  // —— 所在位置（面包屑）：跟着机位变，点哪一级飞到哪一级 ——
  let crumbs = $state([]);
  let crumbKey = null, crumbT = 0, crumbLast = 0;
  function crumbSoon() {
    const now = performance.now();
    if (now - crumbLast > 160) { crumbLast = now; crumbsNow(); }
    else { clearTimeout(crumbT); crumbT = setTimeout(crumbsNow, 170); }
  }
  function crumbsNow() {
    if (!board || !model || !board.layout) return;
    const w = board.where();
    view = { overview: !!w.overview, sheet: w.part ? w.part.sheet.id : '' };
    const out = [];
    if (!w.overview && w.part) {
      const s = w.part.sheet;
      if (s.eyebrow) for (const e of s.eyebrow.split(' › ')) out.push({ t: e, kind: 'eyebrow' });
      out.push({ t: s.title + (w.part.parts > 1 ? ` ${w.part.part}/${w.part.parts}` : ''), kind: 'part', part: w.part });
      if (w.seg && w.seg.title) out.push({ t: w.seg.title, kind: 'seg', part: w.part, seg: w.seg });
    }
    const key = out.map((c) => c.kind + c.t).join('|');
    if (key === crumbKey) return;
    crumbKey = key;
    crumbs = out;
  }
  $effect(() => () => clearTimeout(crumbT));
  function goCrumb(c) {
    if (c.kind === 'part') board.fitPart(c.part);
    else if (c.kind === 'seg') { const pc = board.partCam(c.part); board.flyTo({ k: pc.k, x: pc.x, y: board.inset.t + 6 - (c.seg.y - 6) * pc.k }); }
    else {
      // 上面那一级（「分区索引」）：把这一级下的几版一起框进来
      const ps = board.layout.parts.filter((p) => (p.sheet.eyebrow || '').split(' › ').includes(c.t));
      if (!ps.length) return;
      const x0 = Math.min(...ps.map((p) => p.x)), y0 = Math.min(...ps.map((p) => p.y)) - 50, x1 = Math.max(...ps.map((p) => p.x + p.w)), y1 = Math.max(...ps.map((p) => p.y + p.h));
      const s = board.size, ins = board.inset, aw = s.w - ins.l - ins.r, ah = s.h - ins.t - ins.b;
      const k = Math.min(board.layout.kSheet, aw / (x1 - x0), ah / (y1 - y0));
      board.flyTo({ k, x: ins.l + (aw - (x1 - x0) * k) / 2 - x0 * k, y: ins.t + (ah - (y1 - y0) * k) / 2 - y0 * k });
    }
  }
  const stats = $derived.by(() => { mver; return model ? model.stats : { notes: 0, dead: 0, loose: 0 }; });

  // —— 浮层（同一时间只开一个；点外面、Esc、拖画布都会收）——
  let pop = $state('');
  let popClosing = $state('');
  let popAnchor = $state(0);
  function closePop() {
    if (!pop) return;
    const was = pop;
    pop = '';
    if (was === 'ctx') board?.setOrder(null);
    if (!reduced()) { popClosing = was; setTimeout(() => { if (popClosing === was) popClosing = ''; }, 120); }
  }
  function togglePop(name, e) {
    if (pop === name) { closePop(); return; }
    closePop();
    hidePeek();
    if (e?.currentTarget && rootEl) {
      const r = e.currentTarget.getBoundingClientRect(), h = rootEl.getBoundingClientRect();
      popAnchor = r.left - h.left + r.width / 2;
    }
    pop = name;
    if (name === 'ctx') untrack(openCtx);
  }
  $effect(() => {
    if (!pop) return;
    const down = (e) => {
      const p = rootEl?.querySelector('.pop:not(.leaving)');
      if (p && !p.contains(e.target) && !e.target.closest?.('[data-pop]')) {
        closePop();
        // 浮层开着时点板面：这一下只收浮层，不落到底下的卡片上
        if (board?.el.contains(e.target)) { e.stopPropagation(); e.preventDefault(); }
      }
    };
    window.addEventListener('pointerdown', down, true);
    const off = pushBackLayer(closePop);
    return () => { window.removeEventListener('pointerdown', down, true); off(); };
  });
  function onRootKey(e) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (pop) { closePop(); e.preventDefault(); }
    else if (peek) { hidePeek(); e.preventDefault(); }
  }
  const arrPos = $derived(Math.max(10, Math.min(size.w - 236, popAnchor - 136)));

  // —— 搜索：右上那枚胶囊原地展开成输入框；不符合的卡淡下去 ——
  let searching = $state(false), q = $state(''), qEl = $state();
  let filt = $state({ types: [], by: [], age: 0, issue: '' });
  let bodyHits = $state(null), bodyT = 0, bodySeq = 0;
  let act = $state(-1);
  function openSearch(issue = '') {
    if (!model) return;
    closePop(); hidePeek();
    filt = { types: [], by: [], age: 0, issue };
    if (!searching) {
      searching = true;
      if (!board.isOverview()) { lastView = { ...board.cam }; board.fitAll(); }
    }
    q = '';
    setTimeout(() => qEl?.focus(), 30);
  }
  function closeSearch() {
    if (!searching) return;
    searching = false; q = ''; bodyHits = null; act = -1;
    board?.setDim(null); board?.setHit('');
    qEl?.blur();
  }
  $effect(() => { if (searching) return pushBackLayer(closeSearch); });
  // 正文：停手 220ms 再问服务端
  $effect(() => {
    const s = q.trim();
    clearTimeout(bodyT);
    if (!searching || !s || !searchBody) { bodyHits = null; return; }
    const my = ++bodySeq;
    bodyT = setTimeout(() => {
      searchBody(s).then((m) => { if (my === bodySeq) bodyHits = m; }, () => {});
    }, 220);
    return () => clearTimeout(bodyT);
  });
  const filterSets = $derived({ types: new Set(filt.types), by: new Set(filt.by), age: filt.age, issue: filt.issue });
  const res = $derived.by(() => {
    mver;
    if (!searching || !model) return null;
    const r = model.search(q, filterSets, bodyHits);
    const active = !!r.query || r.filtered;
    return { ...r, active, shown: (active ? r.list : r.list.slice().sort((a, b) => b.mtime - a.mtime).slice(0, 12)).slice(0, 80) };
  });
  $effect(() => {
    const r = res;
    untrack(() => {
      act = -1;
      board?.setHit('');
      board?.setDim(r && r.active ? new Set(r.list.map((x) => x.id)) : null);
    });
  });
  const toggleIn = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  function chip(kind, v) {
    if (kind === 'ty') filt = { ...filt, types: toggleIn(filt.types, v) };
    else if (kind === 'by') filt = { ...filt, by: toggleIn(filt.by, v) };
    else if (kind === 'age') filt = { ...filt, age: filt.age === v ? 0 : v };
    else filt = { ...filt, issue: filt.issue === v ? '' : v };
    if (!coarse) qEl?.focus();
  }
  const haveTypes = $derived.by(() => { mver; const s = new Set(); if (model) for (const n of model.notes.values()) if (n.kind === 'note' && TYPES.includes(n.type)) s.add(n.type); return TYPES.filter((x) => s.has(x)); });
  const haveBy = $derived.by(() => { mver; const s = new Set(); if (model) for (const n of model.notes.values()) if (n.kind === 'note' && n.whoKey) s.add(n.whoKey); return [...AGENT_ORDER, 'user'].filter((x) => s.has(x)); });
  let resEl = $state();
  function pick(i, fly) {
    if (!res || !res.shown.length) return;
    act = Math.max(0, Math.min(res.shown.length - 1, i));
    const id = res.shown[act].id;
    resEl?.querySelector(`[data-i="${act}"]`)?.scrollIntoView({ block: 'nearest' });
    if (board.has(id)) { board.setHit(id); if (fly) board.flyToCard(id); }
  }
  function onQKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearch(); board?.el.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); pick(act + 1, true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pick(act - 1, true); }
    else if (e.key === 'Enter' && res?.shown.length) { e.preventDefault(); fromSearch(res.shown[Math.max(0, act)].id); }
  }
  // 先飞到那张卡，落稳了再从它身上长出阅读面板
  function fromSearch(id) {
    closeSearch();
    lastView = null;
    if (board.has(id)) board.flyToCard(id, { done: () => open(id, true) });
    else open(id, false);
  }
  const hl = (text, s) => {
    const raw = String(text || '');
    if (!s) return esc(raw);
    const i = raw.toLowerCase().indexOf(s);
    return i < 0 ? esc(raw) : esc(raw.slice(0, i)) + '<mark>' + esc(raw.slice(i, i + s.length)) + '</mark>' + esc(raw.slice(i + s.length));
  };
  const whereOf = (n) => (n.kind === 'book' ? t('手册') + ' › ' + n.show : [n.eyebrow, n.sheet, n.tray].filter(Boolean).join(' › ') || (n.index ? t('索引文件') : ''));

  // —— 全景 ↔ 刚才那一版 ——
  let lastView = null;
  function toggleFit() {
    if (board.isOverview() && lastView) { board.flyTo(lastView); lastView = null; }
    else { if (!board.isOverview()) lastView = { ...board.cam }; board.fitAll(); }
  }

  // —— 先看一眼（悬停 / 长按 / 键盘选中）——
  let peek = $state(null), hoverT = 0;
  function hover(id) {
    clearTimeout(hoverT);
    if (!id) { if (peek && !peek.touch) hidePeek(); return; }
    const n = model?.notes.get(id);
    if (!n) return;
    if (board.lod === 'near' && n.kind === 'note') { if (peek && !peek.touch) hidePeek(); return; }
    hoverT = setTimeout(() => showPeek(id, false), peek ? 60 : 240);
  }
  function hidePeek() { clearTimeout(hoverT); peek = null; }
  function showPeek(id, touch) {
    const n = model?.notes.get(id), r = board?.cardRect(id);
    if (!n || !r) return;
    const W = 268, H = 150;
    const cx = r.left + r.width / 2;
    const left = Math.max(8, Math.min(size.w - W - 8, cx - W / 2));
    const above = r.top - H - 10 >= 52;
    peek = { id, n, touch, left, top: above ? r.top - 10 : Math.min(size.h - 8, r.top + r.height + 10), above, px: Math.max(8, Math.min(92, (cx - left) / W * 100)) };
  }
  $effect(() => { if (peek?.touch) return pushBackLayer(hidePeek); });
  $effect(() => () => clearTimeout(hoverT));
  const peekRel = $derived.by(() => { mver; if (!peek || !model) return 0; const r = model.related(peek.id); return r.out.length + r.in.length; });

  // —— 打开：宿主开阅读面板；这里记下从哪张卡长出来 ——
  let fromRect = null;
  function open(id, fromCard) {
    const n = model?.notes.get(id);
    if (!n) return;
    hidePeek(); closePop();
    fromRect = fromCard && board?.has(id) ? board.cardRect(id) : null;
    // 画廊顺序 = 板上的阅读顺序（同一类：记忆翻记忆、手册翻手册）
    const order = board?.layout ? board.layout.order.filter((x) => x.startsWith(id.slice(0, 2))) : [];
    onopen?.(id, { order: order.includes(id) ? order : [id] });
  }

  // —— 常驻上下文：这一家开工时自动读进来的几份、先后与分量 ——
  const ctxAgents = $derived(AGENT_ORDER.filter((a) => (books?.agents || []).includes(a) && screenOn(screenOf(a))));
  let ctxAgent = $state(untrack(() => host));
  $effect(() => { if (ctxAgents.length && !ctxAgents.includes(ctxAgent)) ctxAgent = ctxAgents.includes(host) ? host : ctxAgents[0]; });
  const chain = $derived.by(() => { mver; return model && pop === 'ctx' ? model.loadChain(ctxAgent) : []; });
  const ctxTotal = $derived(chain.reduce((s, c) => s + (c.tok || 0), 0));
  let ctxHover = $state(-1);
  let prevDigits = '';
  const digits = $derived.by(() => {
    const s = fmtTok(ctxTotal);
    const out = [...s].map((ch, i) => ({ ch, roll: !!prevDigits && prevDigits[i] !== ch, i }));
    prevDigits = s;
    return out;
  });
  let ctxSeg = $state();
  let thumb = $state({ x: 0, w: 0 });
  $effect(() => {
    ctxAgent; pop;
    untrack(() => requestAnimationFrame(() => {
      const on = ctxSeg?.querySelector('[aria-checked="true"]');
      if (on) thumb = { x: on.offsetLeft, w: on.offsetWidth };
    }));
  });
  $effect(() => {
    if (pop !== 'ctx' || !board || !model) return;
    const map = new Map();
    chain.forEach((c, i) => { if (c.id.startsWith('h:')) map.set(c.id, i + 1); });
    untrack(() => board.setOrder(map));
  });
  function openCtx() {
    if (!board?.layout) return;
    // 让「手册」那一版落在浮层下面看得到的地方
    const bk = board.layout.parts.find((p) => p.sheet.kind === 'books');
    if (!bk) return;
    requestAnimationFrame(() => {
      const el = rootEl?.querySelector('.pop-ctx');
      const save = board.inset.t;
      if (!wide && el) board.inset.t = Math.min(size.h * 0.6, el.offsetTop + el.offsetHeight + 10);
      board.fitPart(bk);
      board.inset.t = save;
    });
  }
  function ctxOpen(c) {
    closePop();
    if (c.id) open(c.id, board?.has(c.id));
    else onopenfile?.(c.open);
  }
  const ctxFoot = $derived(
    ctxAgent === 'claude' ? (books?.notes?.claude === 'sandbox' ? t('当前身份的 Claude 会话不读 CLAUDE.md。') : t('用户全局 → 从上级目录到项目，每层 CLAUDE.md、.claude/CLAUDE.md、规则、CLAUDE.local.md → 记忆总索引（前 200 行、25 KB 以内）。工作目录里的 AGENTS.md 不读。'))
      : ctxAgent === 'codex' ? t('当前账号目录里的 AGENTS.md → 从 git 根到工作目录逐层的 AGENTS.md（每层一份，合计 32 KB 以内）。')
        : ctxAgent === 'agy' ? t('~/.gemini 里的 GEMINI.md、AGENTS.md → 从仓库根到工作目录逐层的 GEMINI.md、AGENTS.md 与常驻规则（单份 24 KB 以内；先后依据官方文档，未逐行核实）。')
          : t('从 git 根到工作目录逐层的 AGENTS.md 与 CLAUDE.md → GUIDE.md（先全局、后项目）。'));

  // —— 最近改动：点一下飞到那张卡 ——
  const rec = $derived.by(() => {
    mver;
    if (recent && recent.ref) return { id: 'm:' + recent.ref, label: recent.label, who: recent.who, at: recent.at, gone: !!recent.gone };
    const n = model?.latest();
    return n ? { id: n.id, label: n.title, who: n.who, at: n.mtime, gone: false } : null;
  });
  function goRecent() {
    if (!rec || rec.gone || !board?.has(rec.id)) return;
    board.flyToCard(rec.id, { done: () => board.pulse(rec.id) });
  }

  // —— 更多 ——
  let keysOpen = $state(false), copied = $state(false);
  async function copyDir() {
    if (await copyText(dir)) { copied = true; setTimeout(() => { copied = false; closePop(); }, 700); }
  }

  // —— 阅读面板 ——
  // 停在哪：卡片宽于 860 → 右边一栏（板留在左边）；否则盖满
  const pvRect = $derived(wide
    ? (() => { const w = Math.max(400, Math.min(560, Math.round(size.w * 0.44))); return { left: size.w - w - 10, top: 10, width: w, height: size.h - 20, r: 16, dock: true }; })()
    : { left: 0, top: 0, width: size.w, height: size.h, r: 0, dock: false });
  const docked = $derived(pvOn && pvRect.dock);
  $effect(() => { const d = docked, w = pvRect.width; untrack(() => { board?.setDock(d ? w + 10 : 0); }); });
  let curT = 0;
  $effect(() => {
    const on = pvOn, id = pvId;
    untrack(() => {
      if (!board) return;
      clearTimeout(curT);
      if (on) {
        board.setCurrent(id && board.has(id) ? id : '');
        if (pvRect.dock && id && board.has(id)) board.flyToCard(id);
      } else {
        // 回到板上后，那张卡的描边多留一会儿，好找回刚才看的是哪张
        curT = setTimeout(() => board?.setCurrent(''), 1500);
      }
    });
  });
  $effect(() => () => clearTimeout(curT));
  // 打开：外框从卡片的矩形长到面板的矩形（里面按最终尺寸排好，只被裁着，不拉伸）；停靠时从右边滑进来
  let wasOn = false;
  $effect(() => {
    const on = pvOn;
    untrack(() => {
      const el = pvEl;
      if (on && !wasOn && el && !reduced()) {
        const R = pvRect;
        if (!R.dock && fromRect) {
          const f = fromRect;
          const ins = [Math.max(0, f.top - R.top), Math.max(0, R.left + R.width - f.left - f.width), Math.max(0, R.top + R.height - f.top - f.height), Math.max(0, f.left - R.left)];
          const rr = 11 * (board?.cam.k || 1);
          el.animate([{ clipPath: `inset(${ins.map((v) => v + 'px').join(' ')} round ${rr}px)` }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], { duration: 360, easing: 'cubic-bezier(.2,.8,.2,1)' });
        } else el.animate([{ opacity: 0, transform: R.dock ? 'translateX(24px)' : 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      wasOn = on;
      if (!on) fromRect = null;
    });
  });
  // 关闭：查看器演关闭动画时（根上挂 vw-closing）外框缩回那张卡；卡不在视野里就只淡出
  $effect(() => {
    const el = pvEl;
    if (!el) return;
    const mo = new MutationObserver(() => {
      const closing = el.querySelector('.vw-root.vw-closing');
      if (!closing || el._shrinking || reduced()) return;
      el._shrinking = true;
      setTimeout(() => { el._shrinking = false; }, 400);
      const R = pvRect;
      const id = pvId;
      if (!R.dock && id && board?.cardVisible(id)) {
        const f = board.cardRect(id);
        const ins = [Math.max(0, f.top - R.top), Math.max(0, R.left + R.width - f.left - f.width), Math.max(0, R.top + R.height - f.top - f.height), Math.max(0, f.left - R.left)];
        const rr = 11 * board.cam.k;
        el.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)' }, { clipPath: `inset(${ins.map((v) => v + 'px').join(' ')} round ${rr}px)` }], { duration: 260, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'forwards' })
          .finished.then((a) => a.cancel?.(), () => {});
      } else if (R.dock) el.animate([{ transform: 'none' }, { transform: 'translateX(24px)' }], { duration: 220, easing: 'cubic-bezier(.5,0,.9,.4)', fill: 'forwards' }).finished.then((a) => a.cancel?.(), () => {});
    });
    mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  });

  const glyph = {
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="6.2"/><path d="M15.7 15.7L20 20"/></svg>',
    arrange: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4.5" y="5" width="6.5" height="5.2" rx="1.4"/><rect x="13" y="5" width="6.5" height="5.2" rx="1.4"/><rect x="4.5" y="13.8" width="6.5" height="5.2" rx="1.4"/><rect x="13" y="13.8" width="6.5" height="5.2" rx="1.4"/></svg>',
    ctx: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.2l7.6 3.9L12 12 4.4 8.1z"/><path d="M4.4 12L12 15.9l7.6-3.9M4.4 15.9L12 19.8l7.6-3.9"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="6" cy="12" r="1.55"/><circle cx="12" cy="12" r="1.55"/><circle cx="18" cy="12" r="1.55"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 10l4.5 4.5 4.5-4.5"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6.5L8.5 12l5.5 5.5"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 6.5l5.5 5.5-5.5 5.5"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M6.5 12h11"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M6.5 12h11M12 6.5v11"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 12.5l4.2 4.2L18.5 7.5"/></svg>',
    aIndex: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 6.5h4M5 12h4M5 17.5h4M12 6.5h7M12 12h7M12 17.5h5"/></svg>',
    aTime: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="7.5"/><path d="M12 7.8V12l2.8 1.9"/></svg>',
    aType: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4.5 7.5h6.2l1.6 2h7.2v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/><path d="M4.5 7.5v-1a1 1 0 0 1 1-1h4.2l1 2"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z"/><path d="M14 3.5V8h4M10 12.5h5M10 16h3.5"/></svg>',
    fit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 9.5V6a1 1 0 0 1 1-1h3.5M14.5 5H18a1 1 0 0 1 1 1v3.5M19 14.5V18a1 1 0 0 1-1 1h-3.5M9.5 19H6a1 1 0 0 1-1-1v-3.5"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="8.5" y="8.5" width="10.5" height="10.5" rx="2"/><path d="M15.5 8.5V6.5a1.5 1.5 0 0 0-1.5-1.5H6.5A1.5 1.5 0 0 0 5 6.5V14a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>',
    keys: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3.5" y="7" width="17" height="10.5" rx="2.2"/><path d="M7 10.6h.01M10.3 10.6h.01M13.7 10.6h.01M17 10.6h.01M8 14h8"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M10 7.5l-2 2a3.2 3.2 0 0 0 4.5 4.5l.6-.6M14 16.5l2-2A3.2 3.2 0 0 0 11.5 10l-.6.6M4.5 4.5l15 15"/></svg>',
    reload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12a7 7 0 1 1-2.05-4.95"/><path d="M19.2 4.8v4.4h-4.4"/></svg>',
  };
  const MODES = [
    { m: 'index', label: () => t('按索引'), sub: () => t('照总索引的小节分版'), icon: glyph.aIndex },
    { m: 'time', label: () => t('按时间'), sub: () => t('最近改动的排在前面'), icon: glyph.aTime },
    { m: 'type', label: () => t('按类型'), sub: () => t('反馈、项目、参考各成一版'), icon: glyph.aType },
  ];
  const KEYS = () => (coarse
    ? [[t('单指拖'), t('平移，松手带惯性')], [t('双指捏'), t('缩放')], [t('双击空白'), t('全景 ↔ 这一版')], [t('点卡片'), t('远景推近、看得清就打开')], [t('长按卡片'), t('先看钩子')]]
    : [[t('滚轮'), t('以指针为锚缩放')], [t('拖动'), t('平移')], [t('双击空白'), t('全景 ↔ 这一版')], ['← ↑ → ↓', t('在卡片间移动')], ['Enter', t('打开')], ['[  ]', t('上一版 / 下一版')], ['/', t('搜索')], ['0', t('全景')], ['Esc', t('返回')]]);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="mboard" class:dark class:coarse class:searching class:wide class:narrow={size.w - (docked ? pvRect.width + 10 : 0) < 620} class:docked
  style="--dock:{docked ? pvRect.width + 10 : 0}px" bind:this={rootEl} onkeydown={onRootKey}>
  <div class="mb-host" class:off={!!status} bind:this={boardHost}></div>

  <div class="mb-hud">
    <div class="cap cap-l">
      {#if project}
        <button class="proj" class:on={pop === 'proj'} data-pop aria-haspopup="menu" aria-expanded={pop === 'proj'} title={dir} onclick={(e) => togglePop('proj', e)}>
          <span>{name}</span>{@html glyph.chev}
        </button>
      {:else}
        <span class="proj static"><span>{name}</span></span>
      {/if}
      {#if !status}
        <div class="crumbs">
          {#if !crumbs.length}<span class="tot">{t('{n} 篇', { n: stats.notes })}</span>{/if}
          {#each crumbs as c (c.kind + c.t)}
            <span class="crumb"><button type="button" title={c.t} onclick={() => goCrumb(c)}>{c.t}</button></span>
          {/each}
        </div>
      {/if}
    </div>
    {#if notice}<div class="notice" role="status">{notice}</div>{/if}

    {#if !status}
      <div class="cap cap-r" style="--n:{ctxAgents.length ? 4 : 3}">
        <button class="ib s" aria-label={tc('claude', '搜索记忆')} title={tc('claude', '搜索记忆') + '   /'} onclick={() => openSearch()}>{@html glyph.search}</button>
        <input class="q" bind:this={qEl} bind:value={q} type="search" enterkeyhint="search" placeholder={searchBody ? t('搜索标题、钩子、正文') : t('搜索标题与钩子')}
          aria-label={tc('claude', '搜索记忆')} autocomplete="off" spellcheck="false" onkeydown={onQKey} tabindex={searching ? 0 : -1} />
        <span class="qn">{res && res.active ? res.list.length : ''}</span>
        <button class="ib x" aria-label={t('关闭搜索')} title={t('关闭搜索') + '   Esc'} onclick={closeSearch}>{@html glyph.close}</button>
        <button class="ib tool" class:on={pop === 'arr'} data-pop aria-label={t('排列')} title={t('排列')} aria-haspopup="menu" aria-expanded={pop === 'arr'} onclick={(e) => togglePop('arr', e)}>{@html glyph.arrange}</button>
        {#if ctxAgents.length}
          <button class="ib tool" class:on={pop === 'ctx'} data-pop aria-label={t('常驻上下文')} title={t('常驻上下文')} aria-haspopup="dialog" aria-expanded={pop === 'ctx'} onclick={(e) => togglePop('ctx', e)}>{@html glyph.ctx}</button>
        {/if}
        <button class="ib tool" class:on={pop === 'more'} data-pop aria-label={t('更多')} title={t('更多')} aria-haspopup="menu" aria-expanded={pop === 'more'} onclick={(e) => togglePop('more', e)}>{@html glyph.more}</button>
      </div>

      {#if rec}
        <button class="recent" disabled={rec.gone} title={t('最近改动') + ' · ' + rec.label} onclick={goRecent}>
          {#key rec.id + ':' + rec.at}
            <span class="slot">{@html whoMark(rec.who)}<span class="t" class:gone={rec.gone}>{rec.label}</span><span class="w">{relTime(rec.at)}</span></span>
          {/key}
        </button>
      {/if}

      <div class="cap zoom" role="group" aria-label={t('翻版与缩放')}>
        <button class="ib" aria-label={t('上一版')} title={t('上一版') + '   ['} onclick={() => board?.hop(-1)}>{@html glyph.prev}</button>
        <button class="ib" aria-label={t('下一版')} title={t('下一版') + '   ]'} onclick={() => board?.hop(1)}>{@html glyph.next}</button>
        <i class="div"></i>
        <button class="ib zo" aria-label={tc('memory', '缩小')} title={tc('memory', '缩小') + '   −'} onclick={() => board?.zoomBy(1 / 1.3)}>{@html glyph.minus}</button>
        <button class="pct" title={t('全景') + '   0'} onclick={toggleFit}>{pct}%</button>
        <button class="ib zo" aria-label={tc('memory', '放大')} title={tc('memory', '放大') + '   +'} onclick={() => board?.zoomBy(1.3)}>{@html glyph.plus}</button>
      </div>
    {/if}

    <!-- —— 浮层 —— -->
    {#if pop === 'proj' || popClosing === 'proj'}
      <div class="pop pop-proj" class:leaving={popClosing === 'proj' && pop !== 'proj'} role="menu">{@render project?.(closePop)}</div>
    {/if}
    {#if pop === 'arr' || popClosing === 'arr'}
      <div class="pop pop-arr" class:leaving={popClosing === 'arr' && pop !== 'arr'} role="menu" style="left:{arrPos}px">
        <div class="pop-h">{t('排列')}</div>
        {#each MODES as o (o.m)}
          <button class="mi" role="menuitemradio" aria-checked={o.m === mode} onclick={() => { setMode(o.m); setTimeout(closePop, 200); }}>
            <span class="ic">{@html o.icon}</span><span class="tx"><b>{o.label()}</b><i>{o.sub()}</i></span><span class="ck">{@html glyph.check}</span>
          </button>
        {/each}
      </div>
    {/if}
    {#if pop === 'ctx' || popClosing === 'ctx'}
      <div class="pop pop-ctx" class:leaving={popClosing === 'ctx' && pop !== 'ctx'} role="dialog" aria-label={t('常驻上下文')}>
        <div class="ctx-h"><b>{t('常驻上下文')}</b><span>{t('每次会话开头自动载入')}</span></div>
        {#if ctxAgents.length > 1}
          <div class="seg" role="radiogroup" aria-label={t('哪一家')} bind:this={ctxSeg}>
            {#each ctxAgents as a (a)}
              <button role="radio" aria-checked={a === ctxAgent} title={agentName(a)} onclick={() => { ctxAgent = a; }}>{@html whoMark({ who: 'agent', agent: a, sure: true })}<span>{agentName(a)}</span></button>
            {/each}
            <i class="thumb" style="width:{thumb.w}px;translate:{thumb.x}px 0"></i>
          </div>
        {/if}
        <div class="ctx-total"><span class="num">{#each digits as d (d.i + d.ch)}<span class:roll={d.roll} style="animation-delay:{d.i * 28}ms">{d.ch}</span>{/each}</span><span class="u">{t('tokens（约）')}</span></div>
        <div class="ctx-bar" class:hov={ctxHover >= 0}>{#each chain as c, i (i)}<i class:h={i === ctxHover} style="flex-grow:{Math.max(1, c.tok)}"></i>{/each}</div>
        <div class="ctx-list">
          {#each chain as c, i (c.name + i)}
            <button class="ctx-row" style="--i:{i}" onpointerenter={() => { ctxHover = i; }} onpointerleave={() => { ctxHover = -1; }} onclick={() => ctxOpen(c)}>
              <span class="no">{i + 1}</span>
              <span class="tx"><b>{c.name}</b><i>{c.what}{c.lines ? ' · ' + t('{n} 行', { n: c.lines }) : ''}{c.cut ? ' · ' + t('截断') : ''}</i></span>
              <span class="tk">{fmtTok(c.tok)}</span>
            </button>
          {:else}
            <div class="res-empty">{t('这个目录里没有 {name} 会自动读的说明文件', { name: agentName(ctxAgent) })}</div>
          {/each}
        </div>
        <div class="ctx-foot">{ctxFoot}</div>
      </div>
    {/if}
    {#if pop === 'more' || popClosing === 'more'}
      <div class="pop pop-more" class:leaving={popClosing === 'more' && pop !== 'more'} role="menu">
        {#if model?.rootId}
          <button class="mi" role="menuitem" onclick={() => open(model.rootId, false)}><span class="ic">{@html glyph.doc}</span><span class="tx"><b>{tc('claude', '打开总索引')}</b><i>{model.notes.get(model.rootId)?.ref}</i></span></button>
        {/if}
        <button class="mi" role="menuitem" onclick={() => { closePop(); board?.fitAll(); }}><span class="ic">{@html glyph.fit}</span><span class="tx"><b>{t('全景')}</b></span><kbd>0</kbd></button>
        {#if stats.dead || stats.loose}
          <button class="mi" role="menuitem" onclick={() => { closePop(); openSearch(stats.dead ? 'dead' : 'loose'); }}><span class="ic">{@html glyph.warn}</span><span class="tx"><b>{tc('claude', '检查死链与未索引')}</b><i>{t('死链 {d} 篇 · 未索引 {l} 篇', { d: stats.dead, l: stats.loose })}</i></span></button>
        {/if}
        {#if onrefresh}<button class="mi" role="menuitem" onclick={() => { closePop(); onrefresh(); }}><span class="ic">{@html glyph.reload}</span><span class="tx"><b>{t('刷新')}</b></span></button>{/if}
        {#if dir}
          <div class="sep"></div>
          <button class="mi" role="menuitem" onclick={copyDir}><span class="ic">{@html copied ? glyph.check : glyph.copy}</span><span class="tx"><b>{copied ? t('已复制') : tc('claude', '复制记忆目录路径')}</b><i class="mono">{dir}</i>{#if dirNote}<i>{dirNote}</i>{/if}</span></button>
        {/if}
        <div class="sep"></div>
        <button class="mi" role="menuitem" aria-expanded={keysOpen} onclick={() => { keysOpen = !keysOpen; }}><span class="ic">{@html glyph.keys}</span><span class="tx"><b>{coarse ? t('手势') : t('键盘与手势')}</b></span></button>
        {#if keysOpen}<div class="keys">{#each KEYS() as [k, v] (k)}<kbd>{k}</kbd><span>{v}</span>{/each}</div>{/if}
      </div>
    {/if}

    {#if searching && res}
      <div class="pop pop-search" role="dialog" aria-label={tc('claude', '搜索记忆')}>
        <div class="chips">
          {#each haveTypes as ty (ty)}<button class="chip" class:on={filt.types.includes(ty)} aria-pressed={filt.types.includes(ty)} onclick={() => chip('ty', ty)}>{typeLabel(ty)}</button>{/each}
          {#if haveTypes.length}<i class="gap"></i>{/if}
          {#each [1, 7, 30] as d (d)}<button class="chip" class:on={filt.age === d} aria-pressed={filt.age === d} onclick={() => chip('age', d)}>{d === 1 ? t('24 小时内') : t('{n} 天内', { n: d })}</button>{/each}
          {#if haveBy.length > 1}
            <i class="gap"></i>
            {#each haveBy as a (a)}<button class="chip" class:on={filt.by.includes(a)} aria-pressed={filt.by.includes(a)} onclick={() => chip('by', a)}>{@html whoMark(a === 'user' ? { who: 'user', sure: true } : { who: 'agent', agent: a, sure: true })}<span>{a === 'user' ? t('用户') : agentName(a)}</span></button>{/each}
          {/if}
          {#if stats.dead || stats.loose}
            <i class="gap"></i>
            {#if stats.dead}<button class="chip" class:on={filt.issue === 'dead'} onclick={() => chip('is', 'dead')}>{tc('claude', '死链 {n}', { n: stats.dead })}</button>{/if}
            {#if stats.loose}<button class="chip" class:on={filt.issue === 'loose'} onclick={() => chip('is', 'loose')}>{tc('claude', '未索引 {n}', { n: stats.loose })}</button>{/if}
          {/if}
        </div>
        <div class="res" bind:this={resEl}>
          {#if !res.active}<div class="res-h">{t('最近改动')}</div>{/if}
          {#each res.shown as r, i (r.id)}
            {@const n = model.notes.get(r.id)}
            <button class="r" class:act={i === act} data-i={i} onclick={() => fromSearch(r.id)} onpointerenter={(e) => { if (e.pointerType === 'mouse' && board?.has(r.id)) board.setHit(r.id); }}>
              <i class="hd" class:n={n.hue == null} style={n.hue == null ? '' : `--h:${n.hue}`}></i>
              <span class="main">
                <span class="t">{@html hl(n.kind === 'book' ? n.show : n.title, res.query)}</span>
                {#if whereOf(n)}<span class="p">{whereOf(n)}</span>{/if}
                {#if r.snip || n.hook}<span class="s">{@html hl(r.snip || n.hook, res.query)}</span>{/if}
              </span>
              <span class="side"><span>{relTime(n.mtime)}</span>{@html whoMark(n.who)}</span>
            </button>
          {:else}
            <div class="res-empty">{tc('claude', '没有找到相关的记忆')}</div>
          {/each}
          {#if res.active && res.list.length > res.shown.length}<div class="res-h">{t('还有 {n} 篇，继续输入缩小范围', { n: res.list.length - res.shown.length })}</div>{/if}
        </div>
      </div>
    {/if}

    {#if peek}
      {@const n = peek.n}
      <div class="peek" class:touch={peek.touch} class:above={peek.above} style="left:{peek.left}px;top:{peek.top}px;--px:{peek.px}%">
        <div class="p">{#if n.hue != null}<i class="hd" style="--h:{n.hue}"></i>{/if}<span>{n.kind === 'book' ? t('手册') : whereOf(n)}</span></div>
        <div class="t">{n.kind === 'book' ? n.show : n.title}</div>
        {#if n.kind === 'book' ? n.h1 : n.hook}<div class="s">{n.kind === 'book' ? n.h1 : n.hook}</div>{/if}
        <div class="m">
          {#if n.type}<span class="ty">{typeLabel(n.type)}</span>{/if}
          {@html whoMark(n.who)}
          <span>{relTime(n.mtime)}</span>
          {#if n.kind === 'book'}<span>{t('约 {n} tokens', { n: fmtTok(n.tok) })}</span>{:else if peekRel}<span>{tc('claude', '关联 {n}', { n: peekRel })}</span>{/if}
        </div>
        {#if peek.touch}
          <div class="acts">
            {#if peekRel}<button onclick={() => { const id = peek.id; hidePeek(); board.setCurrent(id); if (board.lod === 'far') board.flyToCard(id); }}>{t('看关联')}</button>{/if}
            <button class="pri" onclick={() => open(peek.id, true)}>{t('打开')}</button>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  {#if status}
    <div class="mb-state">{@render status()}</div>
  {:else if loading && !graph && !books}
    <div class="mb-state skel-wrap" aria-busy="true">
      {#each Array(Math.max(2, Math.min(4, Math.floor(size.w / 180)))) as _, c (c)}
        <div class="skel-col">{#each [0, 1, 2] as r (r)}<i class="skel" style="--i:{c * 3 + r};height:{70 + ((c * 37 + r * 53) % 140)}px"></i>{/each}</div>
      {/each}
    </div>
  {/if}

  <div class="mb-pv" class:on={pvOn} class:dock={pvRect.dock} bind:this={pvEl}
    style="left:{pvRect.left}px;top:{pvRect.top}px;width:{pvRect.width}px;height:{pvRect.height}px;border-radius:{pvRect.r}px">
    {@render reader?.()}
  </div>
</div>
