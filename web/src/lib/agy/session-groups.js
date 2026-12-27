// Antigravity 会话侧栏分组、同名项目父路径消歧、本地链接解析与终端命令工作目录前缀剥离。

import { t } from '../i18n.js';

function startOfDayMs(nowMs) {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function timeBucketOf(updatedMs, nowMs = Date.now()) {
  const today0 = startOfDayMs(nowMs);
  const yesterday0 = today0 - 86_400_000;
  if (updatedMs >= today0) return 'today';
  if (updatedMs >= yesterday0) return 'yesterday';
  return 'older';
}

export function timeBucketLabel(bucket) {
  if (bucket === 'today') return t('今天');
  if (bucket === 'yesterday') return t('昨天');
  return t('更早');
}

export function isDaemonPseudoPath(p = '') {
  const norm = String(p || '').trim();
  if (!norm) return false;
  return /(?:^|[\\/])daemon-cwd(?:[\\/]|$)/i.test(norm);
}

export function normCmpDir(p = '') {
  let s = String(p || '').trim().replace(/^file:\/\/\/?/i, '/');
  try { if (s.includes('%')) s = decodeURIComponent(s); } catch {}
  s = s.replace(/\\/g, '/');
  if (/^\/[A-Za-z]:(\/|$)/.test(s)) s = s.slice(1);
  if (!/^[A-Za-z]:\/$/.test(s) && s !== '/') s = s.replace(/\/+$/, '');
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s;
}

// 侧栏工作空间拖动排序：把 targetPath 挪到插入位 toIndex（0..paths.length）。位置未变返回 null。
export function moveOrderPath(paths, targetPath, toIndex) {
  const list = Array.isArray(paths) ? paths.filter(Boolean) : [];
  const key = normCmpDir(targetPath);
  if (!key) return null;
  const from = list.findIndex((p) => normCmpDir(p) === key);
  if (from < 0) return null;
  const clamped = Math.max(0, Math.min(list.length, Number(toIndex) || 0));
  const dest = clamped > from ? clamped - 1 : clamped;
  if (dest === from) return null;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(dest, 0, item);
  return next;
}

// 剥离 agy 在执行命令前拼上的 Set-Location "<会话目录>"; 或 cd "<会话目录>" && 前缀，
// 供卡片标题与审批卡紧凑展示真实命令（展开详情里仍保留原始完整命令；切往子目录的 cd 保持原样不剥离）。
export function stripWorkspaceCdPrefix(rawCmd = '', sessionCwd = '') {
  let cur = String(rawCmd || '').trim();
  if (!cur) return '';
  const targetNorm = normCmpDir(sessionCwd);
  for (let step = 0; step < 3; step++) {
    const m = /^(?:Set-Location|Push-Location|chdir|cd|sl)\s+(?:-(?:LiteralPath|Path)\s+|\/d\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:;|&&)\s*([\s\S]+)$/i.exec(cur);
    if (!m) break;
    const dirArg = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    const rest = (m[4] || '').trim();
    if (!rest) break;
    const argNorm = normCmpDir(dirArg);
    const matchesSession = Boolean(targetNorm && argNorm === targetNorm);
    const isAutoAbsSetLoc = !targetNorm && /^Set-Location\s+/i.test(cur) && (/^[A-Za-z]:[\\/]/.test(dirArg) || dirArg.startsWith('/'));
    if (!matchesSession && !isAutoAbsSetLoc) break;
    cur = rest;
  }
  return cur;
}

function cleanAncestorSegments(fullPath) {
  const segs = String(fullPath || '').split(/[\\/]+/).filter(Boolean);
  if (segs.length <= 1) return [];
  return segs.slice(0, -1).filter((seg, idx) => {
    // 过滤 iCloud~md~obsidian 等容器内部段，保留上层可读目录名（如 iCloudDrive）
    if (/^icloud~/i.test(seg) && idx > 0) return false;
    return Boolean(seg);
  });
}

// 对同名项目组（如 D:\Notes 与 ...\iCloudDrive\iCloud~md~obsidian\Claude）计算最短可区分父路径提示
export function disambiguateProjectGroups(groups = []) {
  const byName = new Map();
  for (const g of groups) {
    if (!g || g.unassigned || !g.name) continue;
    const k = String(g.name).toLowerCase();
    const list = byName.get(k) || [];
    list.push(g);
    byName.set(k, list);
  }

  for (const list of byName.values()) {
    if (list.length <= 1) continue;
    const ancList = list.map((g) => cleanAncestorSegments(g.path));
    for (let i = 0; i < list.length; i++) {
      const anc = ancList[i];
      if (!anc.length) continue;
      let hint = anc[anc.length - 1];
      for (let depth = 1; depth <= Math.min(3, anc.length); depth++) {
        const candidate = anc.slice(-depth).join('/');
        const dup = ancList.some((other, j) => j !== i && other.length >= depth && other.slice(-depth).join('/').toLowerCase() === candidate.toLowerCase());
        if (!dup) {
          hint = candidate;
          break;
        }
      }
      list[i].parentHint = hint;
      list[i].displayName = `${list[i].name} · ${hint}`;
    }
  }
  return groups;
}

export function groupSessionsByProjectAndTime(
  sessions = [],
  projects = [],
  query = '',
  nowMs = Date.now(),
  { primaryLimit = 5, order = [] } = {}
) {
  const q = String(query || '').trim().toLowerCase();
  const projList = Array.isArray(projects) ? projects : [];
  const projById = new Map(projList.map((p) => [p.id, p]));
  const projByPath = new Map();
  for (const p of projList) {
    const k = normCmpDir(p?.path || '');
    if (k && !projByPath.has(k)) projByPath.set(k, p);
  }
  const filtered = (Array.isArray(sessions) ? sessions : []).filter((s) => {
    if (!s || s.hidden) return false;
    const cleanCwd = isDaemonPseudoPath(s.cwd) ? '' : (s.cwd || '');
    if (!q) return true;
    const hay = `${s.title || ''}\n${cleanCwd ? (s.projectName || '') : ''}\n${cleanCwd}`.toLowerCase();
    return hay.includes(q);
  });

  const timeMap = new Map([['today', []], ['yesterday', []], ['older', []]]);
  const projBuckets = new Map();
  // 收藏的会话单独放在侧栏最上面一组，不在下面按文件夹分的组里重复出现（同 Claude 侧栏）
  const favorites = [];
  // 对话（不属于任何项目 / 文件夹，服务端标 standalone）：单独一组、平铺按时间倒序，不占文件夹组的名额（同 Claude 侧栏的临时对话）
  const standalone = [];

  for (const s of filtered) {
    const ms = Number(s.updatedMs) || Date.parse(s.updatedAt || '') || 0;
    if (s.favorite) { favorites.push(s); continue; }
    const tb = timeBucketOf(ms, nowMs);
    timeMap.get(tb).push(s);
    if (s.standalone) { standalone.push(s); continue; }

    const cleanCwd = isDaemonPseudoPath(s.cwd) ? '' : String(s.cwd || '').trim();
    const proj = (s.projectId ? projById.get(s.projectId) : null)
      || (cleanCwd ? projByPath.get(normCmpDir(cleanCwd)) : null);
    const isUnassigned = !proj && !s.projectId && !cleanCwd;
    const pid = isUnassigned
      ? '__other__'
      : (proj?.id || s.projectId || `cwd:${cleanCwd.toLowerCase()}`);
    const label = isUnassigned
      ? t('其他')
      : (proj?.name || (cleanCwd && s.projectName && !/^daemon-cwd$/i.test(s.projectName) ? s.projectName : '') || cleanCwd.split(/[\\/]/).filter(Boolean).pop() || t('其他'));
    const pathStr = isUnassigned ? '' : (proj?.path || cleanCwd || '');

    if (!projBuckets.has(pid)) {
      projBuckets.set(pid, {
        key: pid,
        projectId: proj?.id || s.projectId || null,
        name: label,
        path: pathStr,
        pinned: Boolean(proj?.pinned),
        pinnedAt: Number(proj?.pinnedAt) || 0,
        unassigned: isUnassigned,
        defaultCollapsed: isUnassigned,
        latestMs: ms,
        sessions: [],
        byTime: new Map([['today', []], ['yesterday', []], ['older', []]]),
      });
    }
    const group = projBuckets.get(pid);
    if (ms > group.latestMs) group.latestMs = ms;
    group.sessions.push(s);
    group.byTime.get(tb).push(s);
  }

  // 未归属目录的「其他」分组始终排在侧栏底部且默认折叠；有手动排序时按 order 排（不在 order 里的新目录排前面），否则置顶在前 + 最近活跃倒序
  const orderIdx = new Map();
  if (Array.isArray(order)) {
    for (let i = 0; i < order.length; i++) {
      const k = normCmpDir(order[i]);
      if (k && !orderIdx.has(k)) orderIdx.set(k, i);
    }
  }
  const byProject = [...projBuckets.values()]
    .sort((a, b) => {
      if (a.unassigned !== b.unassigned) return a.unassigned ? 1 : -1;
      if (orderIdx.size > 0) {
        const ka = normCmpDir(a.path);
        const kb = normCmpDir(b.path);
        const ia = ka && orderIdx.has(ka) ? orderIdx.get(ka) : -1;
        const ib = kb && orderIdx.has(kb) ? orderIdx.get(kb) : -1;
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0 !== ib >= 0) return ia < 0 ? -1 : 1;
      }
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned && a.pinnedAt !== b.pinnedAt) return b.pinnedAt - a.pinnedAt;
      return b.latestMs - a.latestMs;
    })
    .map((g) => ({
      key: g.key,
      projectId: g.projectId,
      name: g.name,
      displayName: g.name,
      parentHint: '',
      path: g.path,
      pinned: g.pinned,
      pinnedAt: g.pinnedAt,
      unassigned: g.unassigned,
      defaultCollapsed: g.defaultCollapsed,
      count: g.sessions.length,
      timeGroups: ['today', 'yesterday', 'older']
        .filter((k) => g.byTime.get(k).length > 0)
        .map((k) => ({ key: k, label: timeBucketLabel(k), items: g.byTime.get(k) })),
    }));

  disambiguateProjectGroups(byProject);

  const realGroups = byProject.filter((g) => !g.unassigned);
  const otherProjects = byProject.filter((g) => g.unassigned);
  const pinnedCount = realGroups.filter((g) => g.pinned).length;
  const cap = Math.max(1, Number(primaryLimit) || 5, pinnedCount);
  const primaryProjects = realGroups.slice(0, cap);
  const moreProjects = realGroups.slice(cap).map((g) => ({ ...g, defaultCollapsed: true }));

  const byTime = ['today', 'yesterday', 'older']
    .filter((k) => timeMap.get(k).length > 0)
    .map((k) => ({ key: k, label: timeBucketLabel(k), items: timeMap.get(k) }));

  const msOf = (s) => Number(s.updatedMs) || Date.parse(s.updatedAt || '') || 0;
  standalone.sort((a, b) => msOf(b) - msOf(a));

  return {
    total: filtered.length,
    favorites,
    standalone,
    byProject,
    primaryProjects,
    moreProjects,
    otherProjects,
    byTime,
  };
}

// —— 侧栏里的工作组（全 agent 协作第二批）——
// 数据层（lib/collab/pages.svelte.js）一页问一次怎么摆：planPage('agy', 全部文件夹) → 每个文件夹一项 { space, anchors, hidden, top }；
// 再用 arrangeRows 把一个文件夹的全部会话排成要画的东西（块算一行），最后才截「前 N 条」（约定 ①：先套摆法、再截）。
// 下面三个是这一页的接法：文件夹交给数据层时长什么样、搜索时只留标识不摆块、摆完之后怎么截。

const flatSessions = (g) => (Array.isArray(g?.timeGroups) ? g.timeGroups.flatMap((tg) => (Array.isArray(tg.items) ? tg.items : [])) : []);

/**
 * 侧栏的文件夹组 → 交给 planPage 的文件夹：{ id?, path?, ids }，照侧栏的先后；ids = 这个文件夹里的【全部】会话 id（照列表的先后）。
 * id 是这一页的项目 id（agy 项目表里的那个，与服务端给协作总览的 projects.agy.id 同一套）；只认目录的组（cwd:…）只给 path。
 * 「其他」组（没有目录）什么都不给，数据层回 null——它不会是协作空间；「对话」区与「收藏」不在文件夹组里，不交。
 */
export function collabFolders(groups = []) {
  return (Array.isArray(groups) ? groups : []).map((g) => {
    const f = { ids: flatSessions(g).map((s) => String(s.sessionId || '')).filter(Boolean) };
    if (g && !g.unassigned && g.projectId) f.id = String(g.projectId);
    if (g && !g.unassigned && g.path) f.path = String(g.path);
    return f;
  });
}

/**
 * planPage 的结果按组的 key 收成 Map。blocks 为假（侧栏在搜索）时只留 space（文件夹行照样出「和谁共用」），
 * 不摆块——搜索结果是逐条的会话，块会把命中的行收进去、还会在最前面多出活动的组。
 */
export function collabPlansByKey(groups = [], plans = [], { blocks = true } = {}) {
  const out = new Map();
  (Array.isArray(groups) ? groups : []).forEach((g, i) => {
    const p = Array.isArray(plans) ? plans[i] : null;
    if (!g || !p) return;
    out.set(g.key, blocks ? p : { space: p.space || null, anchors: new Map(), hidden: new Set(), top: [] });
  });
  return out;
}

/**
 * 摆好的一个文件夹（arrangeRows 的结果）截成「前 limit 条」：块算一行。
 *   expanded   用户点过「再显示」：全给
 *   currentId  当前打开的会话：它落在截掉的那一段里时补在末尾（它是普通行就补那一行，它在某个块里就补那个块）
 *   currentGid 当前会话所在的工作组 id（不在组里给 ''）
 * → { shown, rest }：要画的、截掉了几条
 */
export function peekArranged(arranged = [], { limit = 8, expanded = false, currentId = '', currentGid = '' } = {}) {
  const all = Array.isArray(arranged) ? arranged : [];
  if (expanded || all.length <= limit) return { shown: all, rest: 0 };
  const head = all.slice(0, limit);
  const cur = (currentId || currentGid) ? all.slice(limit).find((it) => (it.kind === 'row' ? !!currentId && it.key === currentId : !!currentGid && it.gid === currentGid)) : null;
  const shown = cur ? [...head, cur] : head;
  return { shown, rest: all.length - shown.length };
}

/**
 * 块里本页会话的菜单（长按 / 右键）：会话行上「…」那张里除「隐藏对话」之外的几项——收藏 / 重命名 / 删除（点两次确认）。
 * 不给「隐藏对话」：隐藏是整理列表的动作，工作组块照组的真实成员画、不受本页隐藏影响，在块里点了那一行也还在，看上去没反应。
 * 块里没有会话行可以就地改名，重命名交给 onRename 弹改名框。confirm = 删除已点过一次，这一项变成「确认删除」。
 * 回 AgyContextMenu 的条目。
 */
export function blockSessionMenu({ favorite = false, confirm = false, group = [], onFavorite, onRename, onDelete } = {}) {
  return [
    { id: 'fav', label: favorite ? t('取消收藏') : t('收藏'), icon: 'star', onclick: () => onFavorite?.(!favorite) },
    { id: 'rename', label: t('重命名'), icon: 'edit', onclick: () => onRename?.() },
    ...(group.length ? [{ sep: true }, ...group.map((it) => ({ id: 'group-' + it.key, label: it.label, svg: it.svg, disabled: it.busy, onclick: it.run }))] : []),
    { sep: true },
    { id: 'delete', label: confirm ? t('确认删除') : t('删除'), icon: 'delete', danger: true, onclick: () => onDelete?.(confirm) },
  ];
}

export function resolveAgyLocalLink(href = '', sessionCwd = '') {
  let raw = String(href || '').trim();
  if (!raw || /^(?:https?:|mailto:|tel:|data:|javascript:|#)/i.test(raw)) return null;
  if (/^file:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      raw = decodeURIComponent(u.pathname || '');
      if (/^\/[A-Za-z]:/.test(raw)) raw = raw.slice(1);
    } catch {}
  } else {
    try { raw = decodeURIComponent(raw); } catch {}
    if (/^\/[A-Za-z]:[\\/]/.test(raw)) raw = raw.slice(1);
  }
  raw = raw.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
  if (!raw) return null;
  if (/^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.startsWith('/')) {
    return raw;
  }
  if (!sessionCwd) return raw;
  const sep = sessionCwd.includes('\\') ? '\\' : '/';
  return sessionCwd.replace(/[\\/]+$/, '') + sep + raw.replace(/^\.[\\/]/, '').replace(/[\\/]/g, sep);
}
