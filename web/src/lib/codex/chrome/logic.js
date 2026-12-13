// Codex 分页外框（窄栏 / 侧栏 / 顶栏 / 首页 / 窄栏几页）用到的纯逻辑：不碰 DOM、不碰 i18n，便于单测。
// 文案由组件按这里给的记号自己拼（t('{n} 小时', { n }) 之类），这样英文界面也走字典。

/** 线程按项目分组。项目认不出来的（项目被删了、别的号建的）按它自带的 projectName 归成一组，再没有就归「其它」。
 *  返回 [{ key, id, name, branch, path, known, sessions }]：已知项目按 projects 的顺序在前，认不出的按名字排在后。
 *  项目里没有线程也照样列出来（可以在里面开新线程）。 */
export function groupSessions(projects = [], sessions = []) {
  const byId = new Map();
  const out = [];
  for (const p of projects) {
    const g = { key: 'p:' + p.id, id: p.id, name: p.name || '', branch: p.branch || '', path: p.path || '', known: true, sessions: [] };
    byId.set(p.id, g);
    out.push(g);
  }
  const loose = new Map();
  for (const s of sessions) {
    if (s.projectId && byId.has(s.projectId)) { byId.get(s.projectId).sessions.push(s); continue; }
    const name = s.projectName || '';
    const k = 'n:' + name;
    if (!loose.has(k)) loose.set(k, { key: k, id: '', name, branch: '', path: '', known: false, sessions: [] });
    loose.get(k).sessions.push(s);
  }
  const byTime = (a, b) => (b.mtime || 0) - (a.mtime || 0);
  for (const g of out) g.sessions.sort(byTime);
  const rest = [...loose.values()].sort((a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1) || a.name.localeCompare(b.name));
  for (const g of rest) g.sessions.sort(byTime);
  return [...out, ...rest];
}

/**
 * 侧栏里的工作组块（分页里的工作组，数据层见 lib/collab/pages.svelte.js 与 pagesCore.js 的三条约定）：
 * 交给 planPage('codex', …) 的文件夹表——侧栏的【全部】项目，照侧栏的先后，每个带它【全部】线程的 id（约定 ①：先套摆法）。
 * 认不出来的那几组（known 为假：项目被删了、别的号建的）没有项目 id 也没有目录，不会是协作空间。
 */
export function sideFolders(groups = []) {
  return groups.map((g) => ({
    ...(g.known && g.id ? { id: g.id } : {}),
    ...(g.known && g.path ? { path: g.path } : {}),
    ids: g.sessions.map((s) => s.id),
  }));
}

/**
 * 每个项目要画的东西：plans = planPage 给的那一份（与 groups 等长）；arrange = pagesCore.arrangeRows。
 * → groups 的每一项多带 space（这个项目所在的协作空间，不是协作空间为 null——文件夹行出不出标识看它）
 *   和 items（[{ kind: 'group', gid, key, row } | { kind: 'row', key, row }]：块算一行，锚点那条线程原位换成块，
 *   收进块里的其余线程不画，本页没有线程参与、正在活动的组排在最前）。
 * 搜索时（searching 为真）不套摆法：搜的是线程标题，结果照原来一条条列出来，块不参加。
 * 没开协作、不是协作空间的项目：space 为 null，items 就是原来的线程列表（逐条、同样的键）。
 */
export function arrangeSide(groups = [], plans = [], arrange, { searching = false } = {}) {
  return groups.map((g, i) => {
    const plan = plans[i] || null;
    const space = plan ? plan.space || null : null;
    const items = !searching && plan && typeof arrange === 'function'
      ? arrange(plan, g.sessions, (s) => s && s.id)
      : g.sessions.map((s) => ({ kind: 'row', key: String(s.id), row: s }));
    return { ...g, space, items };
  });
}

/** 侧栏搜索：标题或项目名里有关键字就算命中（不分大小写）。q 空 = 全命中。 */
export function matches(session, groupName, q) {
  const k = String(q || '').trim().toLowerCase();
  if (!k) return true;
  return String(session?.title || '').toLowerCase().includes(k) || String(groupName || '').toLowerCase().includes(k);
}

/** 标题按关键字切段，命中的那一段 hit=true（只标第一处，和 demo 一样）。 */
export function markParts(text, q) {
  const s = String(text ?? '');
  const k = String(q || '').trim().toLowerCase();
  if (!k) return [{ text: s, hit: false }];
  const i = s.toLowerCase().indexOf(k);
  if (i < 0) return [{ text: s, hit: false }];
  return [
    ...(i > 0 ? [{ text: s.slice(0, i), hit: false }] : []),
    { text: s.slice(i, i + k.length), hit: true },
    ...(i + k.length < s.length ? [{ text: s.slice(i + k.length), hit: false }] : []),
  ];
}

/** 侧栏行尾的时间：多久以前。返回 { unit, n }，unit ∈ now | min | hour | yesterday | day | week | date（date 时 n = 时间戳）。 */
export function ago(mtime, now = Date.now()) {
  const ms = Number(mtime) || 0;
  if (!ms) return null;
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return { unit: 'now', n: 0 };
  if (s < 3600) return { unit: 'min', n: Math.floor(s / 60) };
  if (s < 86400) return { unit: 'hour', n: Math.floor(s / 3600) };
  const day0 = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((day0(now) - day0(ms)) / 86400000);
  if (days <= 1) return { unit: 'yesterday', n: 1 };
  if (days < 7) return { unit: 'day', n: days };
  if (days < 35) return { unit: 'week', n: Math.floor(days / 7) };
  return { unit: 'date', n: ms };
}

/** 状态列的记号：store 的 leadOf → theme.css 的 data-st（error 在样式里叫 err；write 在侧栏上也算「在想」）。 */
export function leadToken(lead) {
  if (lead === 'error') return 'err';
  if (lead === 'write') return 'think';
  return lead === 'think' || lead === 'exec' || lead === 'ask' || lead === 'unread' ? lead : '';
}

/** 一条线程所有轮的改动合计（顶栏改动计数）。summarize = turns.js 的 turnSummary。 */
export function diffTotal(turns = [], summarize) {
  let a = 0, d = 0;
  for (const turn of turns || []) {
    if (!turn) continue;
    try { const s = summarize(turn); a += s.a || 0; d += s.d || 0; } catch {}
  }
  return { a, d };
}

/** 前后翻线程的两个键能不能按。 */
export function historyEnds(history = [], at = -1) {
  return { back: at > 0, fwd: at >= 0 && at < history.length - 1 };
}

/** 收起的项目（localStorage 里存的是收起的那些 id，默认展开）。 */
export function parseFolded(raw) {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 500) : [];
  } catch { return []; }
}

export function toggleFolded(list = [], key) {
  return list.includes(key) ? list.filter((x) => x !== key) : [...list, key];
}

/* ---------------- 首页标志：发第一句时整朵云收成思考小球 ---------------- */

// 标志 viewBox 149..567（418 单位），中心 (358, 358)。云的轮廓 = 起点 + 14 段三次贝塞尔（CodexLogo 里的官方线稿原样），
// 沿路径方向（屏幕坐标）角度单调递增：四个大瓣、四个小瓣，瓣与瓣之间一个凹角。
export const LOGO_VB = 418;
export const LOGO_C = 358;
export const CLOUD_D = 'M247.429 247.43C257.73 208.911 292.871 180.543 334.638 180.543C359.555 180.543 382.115 190.64 398.449 206.964C405.906 204.97 413.743 203.905 421.829 203.905C471.681 203.906 512.096 244.32 512.096 294.173C512.096 302.259 511.031 310.096 509.037 317.553C525.361 333.887 535.458 356.446 535.458 381.364C535.458 423.131 507.09 458.271 468.571 468.572C458.271 507.091 423.131 535.459 381.364 535.459C356.446 535.459 333.886 525.362 317.552 509.037C310.095 511.031 302.258 512.097 294.172 512.097C244.319 512.097 203.906 471.682 203.906 421.829C203.906 413.743 204.969 405.905 206.963 398.448C190.639 382.115 180.543 359.555 180.543 334.638C180.543 292.871 208.91 257.73 247.429 247.43Z';
export const GLYPH_GT = 'M276.533 309.154L303.468 357.831C304.433 359.575 304.412 361.698 303.414 363.423L276.533 409.854';
export const GLYPH_UL = 'M436.706 408.738H370.021';

/** 只有 M / C / Z 的路径 → { start:[x, y], segs:[[c1x, c1y, c2x, c2y, x, y], …] }。 */
export function parseCubic(d) {
  const nums = (String(d).match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).map(Number);
  const segs = [];
  for (let i = 2; i + 6 <= nums.length; i += 6) segs.push(nums.slice(i, i + 6));
  return { start: nums.slice(0, 2), segs };
}

const f2 = (n) => Math.round(n * 100) / 100;
/** 拼回路径字符串。两头命令个数一样（M + n×C + Z），CSS 的 d 才能逐帧插值。 */
export function cubicPath({ start, segs }) {
  return `M${f2(start[0])} ${f2(start[1])}` + segs.map((s) => 'C' + s.map(f2).join(' ')).join('') + 'Z';
}

/** 绕中心按 k 缩放整条路径。 */
export function scaleCubic(p, k, c = LOGO_C) {
  const m = (v) => c + (v - c) * k;
  return { start: p.start.map(m), segs: p.segs.map((s) => s.map(m)) };
}

/**
 * 同样结构（同样多段）的正圆：每个端点落在原端点的方向上、半径 r，控制点按圆弧 4/3·tan(Δ/4)·r 放在切线上。
 * 端点方向不变，变形时每个瓣是径向松开，不会转着拧过去。
 */
export function circleLike(p, r, c = LOGO_C) {
  const pts = [p.start, ...p.segs.map((s) => [s[4], s[5]])];
  const th = pts.map(([x, y]) => Math.atan2(y - c, x - c));
  for (let i = 1; i < th.length; i++) while (th[i] <= th[i - 1]) th[i] += 2 * Math.PI;
  const at = (a) => [c + r * Math.cos(a), c + r * Math.sin(a)];
  const segs = [];
  for (let i = 0; i < p.segs.length; i++) {
    const a0 = th[i], a1 = th[i + 1], k = (4 / 3) * Math.tan((a1 - a0) / 4) * r;
    const [x0, y0] = at(a0), [x1, y1] = at(a1);
    segs.push([x0 - k * Math.sin(a0), y0 + k * Math.cos(a0), x1 + k * Math.sin(a1), y1 - k * Math.cos(a1), x1, y1]);
  }
  return { start: at(th[0]), segs };
}

// 收成小球时的尺寸（viewBox 单位）：外壳描边 20.6（= 原件 41.2 宽描边被蒙版只留里半边），
// 影子不用蒙版，改成居中描边、轮廓往里收半个笔画；收成的圆外径 132，核长到 118、压进外壳那一圈里，两条抗锯齿的边不并排、不留缝。
export const MORPH = { stroke: 20.6, inset: 0.938, disc: 132, core: 118 };

/** 变形两头的路径：云（往里收半个笔画）→ 同结构的正圆（描边中线半径 = 外径 − 半个笔画）。 */
export function morphPaths() {
  const cloud = parseCubic(CLOUD_D);
  return {
    from: cubicPath(scaleCubic(cloud, MORPH.inset)),
    to: cubicPath(circleLike(cloud, MORPH.disc - MORPH.stroke / 2)),
  };
}

/**
 * 小球从 from 飞到 to（同一坐标系里的中心点 {x, y}）的关键帧：二次贝塞尔走一道往上鼓的缓弧，
 * 位置、大小各按自己的曲线（ease / easeScale：t → 进度），一起采样成 n+1 帧（帧间线性，动画本身用 linear）。
 * 返回 [{ x, y, s }]（相对 from 的位移与缩放）。bend = 弧往外鼓多少（占直线距离的比例）。
 */
export function arcFrames(from, to, { n = 24, bend = 0.2, s0 = 1, s1 = 0.25, ease = (t) => t, easeScale = (t) => t } = {}) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  // 两条法线里挑朝上的那条（同高时朝右）：先往上走、再顺着弧收进落点
  let px = -dy / dist, py = dx / dist;
  if (py > 0 || (py === 0 && px < 0)) { px = -px; py = -py; }
  const cx = dx / 2 + px * bend * dist, cy = dy / 2 + py * bend * dist;
  const out = [];
  for (let i = 0; i <= n; i++) {
    const u = ease(i / n), v = 1 - u;
    out.push({
      x: 2 * v * u * cx + u * u * dx + 0,
      y: 2 * v * u * cy + u * u * dy + 0,
      s: s0 + (s1 - s0) * easeScale(i / n),
    });
  }
  return out;
}

/* ---------------- 窄栏几页 ---------------- */

/** 产物：从各线程的消息里收集助手交出来的附件，按线程分组（每组按出现顺序，同一路径只留一份）。 */
export function collectArtifacts(threads = []) {
  const out = [];
  for (const th of threads) {
    const seen = new Set();
    const items = [];
    for (const m of th?.messages || []) {
      if (m?.role !== 'assistant') continue;
      for (const a of m.attachments || []) {
        if (!a?.path || seen.has(a.path)) continue;
        seen.add(a.path);
        items.push({ path: a.path, name: a.name || String(a.path).split(/[\\/]/).pop() || '', kind: a.kind || '' });
      }
    }
    if (items.length) out.push({ id: th.id, title: th.title || '', mtime: th.mtime || 0, items });
  }
  return out;
}

/** 定时任务分两组：工作文件夹落在某个 Codex 项目里的在前（同一个仓库），其余在后。 */
export function splitRoutines(routines = [], projects = []) {
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const roots = projects.map((p) => ({ p, root: norm(p.path) })).filter((x) => x.root);
  const inProject = [], other = [];
  for (const r of routines) {
    const cwd = norm(r.cwd);
    const hit = cwd ? roots.find((x) => cwd === x.root || cwd.startsWith(x.root + '/')) : null;
    if (hit) inProject.push({ routine: r, project: hit.p });
    else other.push({ routine: r, project: null });
  }
  return { inProject, other };
}

/** 并发上限地跑一串异步任务，结果按原顺序（失败的那项是 null）。 */
export async function pool(items, limit, fn) {
  const out = new Array(items.length).fill(null);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const k = i++;
      try { out[k] = await fn(items[k], k); } catch { out[k] = null; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
