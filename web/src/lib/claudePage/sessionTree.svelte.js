// Claude 页·侧栏分组：项目组折叠、收藏优先、子会话树、组内懒加载与向服务端翻页找回老会话、临时对话区的分页。
// 子会话树里也挂别家的子会话（12-06，全 agent 协作）：数据与摆放见 ./sessionTree/peerKids.js。

import { untrack } from 'svelte';
import { api } from '../api.js';
import { session } from '../state.svelte.js';
import { IS_CSNAP } from '../csnap.js';
import { peerFamily, usePeerFamily } from '../sessionFamily.svelte.js';
import { peerKidsByParent, openersOf, peerCounts, placePeerKids } from './sessionTree/peerKids.js';
import { foldersOf, nestFamilies, famIds, peerHost, projectRows, groupedRows, foldFamilies as foldRows, pageOf } from './sessionTree/groupBlocks.js';
import { usePages, planPage, groupOf, inGroup, seedSource } from '../collab/pages.svelte.js';
import { isStarred } from '../library.svelte.js';
import { arch, isArchivedId } from '../sessionArchive.svelte.js';
import { mergeOlder, pagerFrom, serverRestOf } from '../sessionArchiveView.js';

/** @param {any} pc 页面上下文：各区段经它互相取用（getter / setter，见 ClaudePage.svelte） */
export function createSessionTree(pc) {
  // —— 项目组折叠：chevron 切换收起该项目下的会话列表（行点击=开新聊天不变）。
  // 折叠集持久化 localStorage（对象 map，$state 深代理保证 collapsed[id] 赋值可响应）。 ——
  const COLL_LS = 'bridge-claude-proj-collapsed';
  let collapsed = $state((() => { try { return JSON.parse(localStorage.getItem(COLL_LS)) || {}; } catch { return {}; } })());
  function toggleFold(e, id) {
    e.stopPropagation();
    if (collapsed[id]) delete collapsed[id]; else collapsed[id] = true;
    try { localStorage.setItem(COLL_LS, JSON.stringify(collapsed)); } catch {}
  }

  // —— 分组派生：收藏优先（收藏的会话不再重复出现在项目组里）；其余按 projectId 归入
  // 项目组。项目制下会话必有归属；万一撞上过期缓存（旧 id 对不上号）就兜进默认工作空间组。 ——
  // 临时对话不参与收藏/分组——它们在侧栏单独一区，不附属任何目录。
  const isQuickSession = (s) => !!s && pc.quickIds.has(s.projectId);
  // 刚归档、服务端列表还没反映的先藏起来（乐观，lib/sessionArchive.svelte.js 的 hidden）
  const listed = $derived(pc.sessions.filter((s) => !arch.hidden[s.id]));
  const starredIds = $derived(new Set(listed.filter((s) => isStarred(s.id) && !isQuickSession(s)).map((s) => s.id)));
  // 跟随（11-19 维护者要）：收藏了一条会话，它的子会话 / 讨论串整家跟进收藏区、挂在它下面，不再留在项目组里。
  // parentId 是顶层祖先（侧栏只缩一级），所以只认「根被收藏」；中间一层被收藏时它自己进收藏区平铺，名下的照旧跟根走。
  const follows = (s) => !!s.parentId && starredIds.has(s.parentId) && !isQuickSession(s);
  const starredAll = $derived(nestFamilies(listed.filter((s) => starredIds.has(s.id) || follows(s))));
  const starred = $derived(foldFamilies(starredAll));
  // 「临时对话」区：服务端按最近活动倒序（与普通会话按 mtime 合成一列）。折着时只放最近的 1 条（10-23 维护者：其余全收进
  // 「显示更多」，只剩 1 条也不直接放出来；只有文件的那种也一并折起），「显示更多」每次再放 PAGE_STEP 条；
  // 当前打开的那条折在后面时单独补在末尾。当前这张空白对话落在临时对话里（还没发第一条）时，区首补一行占位，看得出人在哪。
  // 服务端首页只带最近 20 条：本地放完了还有没拿到的，「显示更多」接着向服务端要（loadOlderQuick）。
  const QUICK_PAGE = 1;
  let shownQuick = $state(0);
  const quickSessions = $derived(listed.filter(isQuickSession));
  // 服务端那头还有多少条临时对话没拿到（翻到底了、或首页就是全部 → 0）
  const quickSrvRest = $derived(pagerFrom(pc.quickPager, pc.quickCut).done ? 0 : Math.max(0, pc.quickCount - quickSessions.length));
  const quickRows = $derived.by(() => {
    const n = shownQuick || QUICK_PAGE;
    // 只有文件、没有对话的那种：展开后才列；折着时只留正开着的那只
    const orph = shownQuick ? quickOrphRows : quickOrphRows.filter((o) => quickBlank && session.projectId === o.id);
    const orphRest = quickOrphRows.length - orph.length;
    if (!quickSrvRest && quickSessions.length <= n) return { rows: quickSessions, orph, rest: orphRest };
    const rows = quickSessions.slice(0, n);
    const cur = pc.curId ? quickSessions.find((s, i) => i >= n && s.id === pc.curId) : null;
    return { rows: cur ? [...rows, cur] : rows, orph, rest: quickSessions.length - rows.length - (cur ? 1 : 0) + quickSrvRest + orphRest };
  });
  function showMoreQuick() {
    shownQuick = (shownQuick || QUICK_PAGE) + PAGE_STEP;
    if (shownQuick >= quickSessions.length && quickSrvRest > 0) loadOlderQuick();
  }
  async function loadOlderQuick() {
    if (pc.quickOlderBusy) return;
    pc.quickOlderBusy = true;
    try {
      let p = pagerFrom(pc.quickPager, pc.quickCut);
      // 一页全是已经拿到的 / 没标题被滤掉的，就接着往下要，最多几页（同 loadOlder）
      for (let i = 0; i < 6 && !p.done; i++) {
        const d = await api.get(`/api/sessions?quick=2&project=${encodeURIComponent('@quick')}&before=${p.lo}&limit=${PAGE_STEP + 10}`);
        pc.noteQuick({ quickExpires: d?.quickExpires });
        const have = new Set(pc.sessions.map((s) => s.id));
        const add = (d?.sessions || []).filter((s) => !have.has(s.id));
        const lo = Number(d?.cursor) || 0;
        p = { hi: p.hi, lo: lo && lo < p.lo ? lo : p.lo, done: !d?.more || !lo || lo >= p.lo };
        if (add.length) { older = [...older, ...add]; pc.sessions = [...pc.sessions, ...add]; break; }
      }
      pc.quickPager = p;
    } catch {} finally { pc.quickOlderBusy = false; }
  }
  const quickBlank = $derived(!session.id && !!session.projectId && pc.quickIds.has(session.projectId));
  // 只有文件、没有对话的临时对话：单独列在区尾，点开 = 在那只桶里开空白对话（工作台里看得见文件），也能存为工作空间
  const quickOrphRows = $derived(pc.quickOrph.filter((o) => pc.quickIds.has(o.id) && !quickSessions.some((s) => s.projectId === o.id)));
  const orphanBlank = $derived(quickBlank && (session.projectId === pc.chosenQuick || quickOrphRows.some((o) => o.id === session.projectId)));
  function openOrphan(id) {
    pc.closeDrawer();
    pc.chosenQuick = id;
    pc.openNew(id);
  }
  // 每个项目的【全部】会话（含被收藏、跟去收藏区的；不含临时对话），照列表先后——工作组块的摆法要的是这一份
  // 默认工作空间认 def 标记（服务端保证 projects[0] 是它，但侧栏顺序可以被拖乱）；归属对不上号的兜进它
  const projectAll = $derived(projectRows(pc.realProjects, listed, isQuickSession));
  // —— 工作组块（全 agent 协作第二批）：协作空间里的项目，块落在组里本页最靠前那条会话的位置、组里其余的会话收进块里、
  // 本页没有会话参与的活动组排在项目最前；这一页全部项目一次问（lib/collab/pages.svelte.js 的 planPage）。
  // 不是协作空间的项目（协作没开、老服务端、这一家不参与）plan.space 为 null，列表与没有这一层时逐字相同。纯逻辑在 ./sessionTree/groupBlocks.js ——
  $effect(() => { if (IS_CSNAP) return; return untrack(() => usePages()); });
  // 会话列表自带的组信息（服务端给在组里的会话挂 collab）登记给数据层：组表没到 / 取失败时照它排块，第一帧就是块、不先显示成树。
  // 在组件脚本里直接登记（不放进 $effect：那要等第一帧画完），卸载时注销
  const offSeed = IS_CSNAP ? null : seedSource('claude', () => pc.sessions);
  $effect(() => () => offSeed?.());
  const plans = $derived(planPage('claude', foldersOf(pc.realProjects, projectAll), { current: pc.curId || '' }));
  /** 项目 id → 它所在的协作空间（不是为 null）：项目行的「和谁共用」看它。 */
  const spaceOfProject = $derived(new Map(pc.realProjects.map((p, i) => [p.id, (plans[i] && plans[i].space) || null])));
  // 本页有没有文件夹落在协作空间里：没有就不去问「这条会话在哪个组」——问了要读页内视图，侧栏会随每次总线事件整棵重算
  const anySpace = $derived(plans.some((p) => p && p.space));
  const gidOf = (id) => (anySpace ? groupOf('claude', id)?.id || '' : '');
  // 协作空间里在组里的会话（不管块画没画出来）：不缩进、不挂别家子会话（groupBlocks.flatIn）
  const inGrp = (id) => anySpace && inGroup('claude', id);
  // 组里全部行（一家子已排好、还没按折叠摘掉子行）；grouped = 按折叠摘过的，分页与侧栏都认它
  const groupedAll = $derived(groupedRows(pc.realProjects, projectAll, plans, { keep: (s) => !(starredIds.has(s.id) || follows(s)), gidOf, grouped: inGrp }));
  const grouped = $derived.by(() => {
    const map = new Map();
    for (const [k, list] of groupedAll) map.set(k, foldFamilies(list));
    return map;
  });
  // 官方 Desktop 同款子会话树：服务端给子会话带 parentId（顶层祖先，见 src/runtime/desktop-lineage.mjs），
  // 同组里根在场就把子行紧贴在根下面缩进一级；一家子的位置＝其中最新那条的位置（列表本就按 mtime 倒序，
  // 第一次碰到哪个成员就在哪落座）。根不在本组（不在列表里）时子会话照常平铺；根被收藏了，整家跟去收藏区。
  // childIds = 挂在根下缩进的那些行；kidCount = 根 id → 名下几条（没摘折叠前数），父行的折叠钮显示它。
  // 别家的子会话也算进父行的条数（折叠钮跟着出现）；它们不在 childIds 里（不是侧栏列表里的行）
  const famInfo = $derived.by(() => {
    const childIds = new Set(), kidCount = new Map();
    for (const list of [starredAll, ...groupedAll.values()]) {
      const ids = famIds(list);
      for (const s of list) {
        if (!s.parentId || !ids.has(s.parentId)) continue;
        childIds.add(s.id);
        kidCount.set(s.parentId, (kidCount.get(s.parentId) || 0) + 1);
      }
      for (const [root, n] of peerCounts(list.filter(peerHost), peerKids)) kidCount.set(root, (kidCount.get(root) || 0) + n);
    }
    return { childIds, kidCount };
  });

  // —— 别家的子会话（GET /api/collab/family?agent=claude，侧栏挂着才拉）——
  // peerKids：Claude 父会话 id → 名下别家的会话；openers：别家开的 Claude 会话 → 那一家（行首「谁开的」）
  $effect(() => { if (IS_CSNAP) return; return untrack(() => usePeerFamily()); });
  const peerKids = $derived(peerKidsByParent(peerFamily.links));
  const openers = $derived(openersOf(peerFamily.links));
  /** 这一段已摆好的行里，别家的叶子挂在哪一行后面（Map 行 id → 叶子 []）。工作组块不挂（组里别家的成员在块里）。 */
  const peerKidsAfter = (rows) => placePeerKids(rows.every(peerHost) ? rows : rows.filter(peerHost), peerKids, famFolded);
  /** 别家开的 Claude 会话：开它的那一家；不是回 ''。 */
  const peerOpener = (id) => openers.get(id) || '';
  const childIds = $derived(famInfo.childIds);
  const kidCount = $derived(famInfo.kidCount);

  // —— 子会话 / 讨论串折叠（11-19 维护者要）：父行尾一枚 chevron，收起后只剩父行、chevron 旁带上名下条数。
  // 折叠集按根 id 记 localStorage（同项目组折叠的写法）；收藏区与项目组共用一份。当前打开的那条子行
  // 即使折着也留在父行下面，免得切过去的会话在侧栏里「消失」。 ——
  const FAM_LS = 'bridge-claude-fam-collapsed';
  let famFolded = $state((() => { try { return JSON.parse(localStorage.getItem(FAM_LS)) || {}; } catch { return {}; } })());
  function toggleFamily(e, id) {
    e.stopPropagation();
    if (famFolded[id]) delete famFolded[id]; else famFolded[id] = true;
    try { localStorage.setItem(FAM_LS, JSON.stringify(famFolded)); } catch {}
  }
  const foldFamilies = (list) => foldRows(list, famFolded, pc.curId);
  // 项目对话（运行档位 › 项目）：它的讨论串有在等你的（审批卡 / 提问），项目行行尾亮一个红点——讨论串行滚出视野也看得见
  const projectWaiting = $derived.by(() => {
    const out = new Set();
    const proj = new Set(pc.sessions.filter((s) => s.shape === 'project').map((s) => s.id));
    if (proj.size) for (const s of pc.sessions) if (s.pending && s.spawnedBy && proj.has(s.spawnedBy)) out.add(s.spawnedBy);
    return out;
  });
  // 一家子怎么排（nestFamilies）在 ./sessionTree/groupBlocks.js：要认得工作组块的占位行

  // —— 组内懒加载：一个项目会话一多整条侧栏就被它撑满，每组先只渲染最新 PAGE 条，
  // 末尾「显示更多」每次再放 PAGE_STEP 条，全放完换成「收起」。展开数只活在本次页面里（不持久化）。
  // 截断点落在一家子中间时顺延到这家的子行放完；当前打开的会话若被折在后面，单独补在可见段末尾，
  // 免得切过去的那条在侧栏里「消失」。 ——
  const PAGE = 10, PAGE_STEP = 20;
  let shown = $state({});
  const paged = $derived.by(() => {
    const out = new Map();
    const curGid = pc.curId ? gidOf(pc.curId) : '';   // 当前会话所在的组：它可能在别的文件夹里，块在这儿
    for (const [id, list] of grouped) out.set(id, pageOf(list, { shown: shown[id], page: PAGE, childIds, curId: pc.curId, curGid }));
    return out;
  });
  function showMore(id) {
    shown[id] = (shown[id] || PAGE) + PAGE_STEP;
    // 本地这组放完了、服务端还有更早的：接着向服务端要一页
    if (shown[id] >= (grouped.get(id) || []).length && serverRest(id) > 0) loadOlder(id);
  }
  function showLess(id) { delete shown[id]; }
  // 服务端那头同理：组里本地一条都没有（整组会话都比首页截断点老），或本地放完了、服务端只剩 1 条，
  // 别让组下孤零零挂一行「显示更多」——直接替用户要回来。每个项目只自动要一次，要不回来就退回按钮。
  // 10-21：服务端首页已经顺带「整组都比截断点老」的项目的最新几条，这里多半不再触发；真要补也一次只补一个组、
  // 放到空闲时再发（以前进页同一时刻并发 5 个 ?project= 翻页，每个都让服务端全量扫一遍盘，整台服务冻住一两秒）。
  const autoOlder = new Set();
  let autoBusy = false;               // 非响应式：一次只跑一个
  let autoTick = $state(0);           // 跑完一个就拨一下，让下面的 effect 接着看下一个组
  const whenIdle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 300));
  $effect(() => {
    void autoTick;
    if (autoBusy) return;
    for (const p of pc.projects) {
      if (collapsed[p.id] || olderBusy[p.id] || autoOlder.has(p.id)) continue;
      const pg = paged.get(p.id);
      if (pg?.rest) continue;
      const rest = serverRest(p.id);
      if (rest > 0 && (!pg?.rows.length || rest <= 1)) {
        const pid = p.id;
        autoOlder.add(pid);
        autoBusy = true;
        whenIdle(() => { loadOlder(pid).finally(() => { autoBusy = false; autoTick++; }); });
        break;
      }
    }
  });

  // —— 组内翻页找回老会话（2026-10-20）：/api/sessions 只回最新 60 条活跃会话（已归档的不占名额），
  // 各项目的活跃会话总数在 projectCounts 里。本地这组放完了而服务端还有，「显示更多」就向服务端要
  // 更早的一页（?project=&before=）；拿回来的行记在 older 里，整表刷新时并回列表，不然下一次刷新就把它们冲掉了。
  // 游标不能取「本组最旧那行」：收藏、一家子补进来的老行比首页截断点早得多，拿它当 before 会把中间整段跳过。
  // 所以从服务端给的截断点 cutoff 起翻、每页接着服务端回的 cursor（lib/sessionArchiveView.js 的 pagerFrom）。 ——
  let projCounts = $state({});
  let cutoff = $state(0);           // 首页（最新 60 条）里最旧那条的 mtime；0 = 首页就是全部
  let older = [];                   // 翻页拿回来的老会话行（非响应式；并进 sessions 才上屏）
  let olderBusy = $state({});
  let pager = $state({});           // 项目 id → { hi, lo, done }：[lo, hi) 这段翻过了；done = 服务端说更早的没了
  function withOlder(list) {
    // 已归档的、所属项目已经不在了的（别处删了项目）不再并回来
    const pids = pc.projects.length ? new Set(pc.projects.map((p) => p.id)) : null;
    older = older.filter((s) => !isArchivedId(s.id) && (!pids || pids.has(s.projectId)));
    return mergeOlder(list, older);
  }
  // 会话被删（别的设备删的，总线 session.gone）/ 项目被删：列表与翻页拿回来的老行一起摘掉
  function dropRows(pred) {
    older = older.filter((s) => !pred(s));
    if (pc.sessions.some(pred)) pc.sessions = pc.sessions.filter((s) => !pred(s));
  }
  // 这个项目在服务端还有多少条没拿到（收藏的也算在已拿到里）；翻到底了、且与首页接得上就是 0
  const serverRest = (pid) => (pagerFrom(pager[pid], cutoff).done ? 0 : serverRestOf(pc.sessions, projCounts, pid));
  async function loadOlder(pid) {
    if (olderBusy[pid]) return;
    olderBusy[pid] = true;
    try {
      let p = pagerFrom(pager[pid], cutoff);
      // 一页全是已经拿到的（断档重翻、或整页都是没标题被滤掉的文件）就接着往下要，最多几页
      for (let i = 0; i < 6 && !p.done; i++) {
        const d = await api.get(`/api/sessions?project=${encodeURIComponent(pid)}&before=${p.lo}&limit=${PAGE_STEP + 10}`);
        const have = new Set(pc.sessions.map((s) => s.id));
        const add = (d?.sessions || []).filter((s) => s.projectId === pid && !have.has(s.id));
        const lo = Number(d?.cursor) || 0;
        p = { hi: p.hi, lo: lo && lo < p.lo ? lo : p.lo, done: !d?.more || !lo || lo >= p.lo };
        if (add.length) { older = [...older, ...add]; pc.sessions = [...pc.sessions, ...add]; break; }
      }
      pager[pid] = p;
    } catch {} finally { delete olderBusy[pid]; }
  }

  return {
    get COLL_LS() { return COLL_LS; },
    get collapsed() { return collapsed; }, set collapsed(v) { collapsed = v; },
    toggleFold,
    get isQuickSession() { return isQuickSession; },
    get listed() { return listed; },
    get starred() { return starred; },
    get shownQuick() { return shownQuick; }, set shownQuick(v) { shownQuick = v; },
    get quickSessions() { return quickSessions; },
    get quickRows() { return quickRows; },
    showMoreQuick,
    get quickBlank() { return quickBlank; },
    get quickOrphRows() { return quickOrphRows; },
    get orphanBlank() { return orphanBlank; },
    openOrphan,
    get grouped() { return grouped; },
    get spaceOfProject() { return spaceOfProject; },
    get childIds() { return childIds; },
    get kidCount() { return kidCount; },
    get famFolded() { return famFolded; },
    get peerKidsAfter() { return peerKidsAfter; },
    get peerOpener() { return peerOpener; },
    toggleFamily,
    get projectWaiting() { return projectWaiting; },
    get shown() { return shown; }, set shown(v) { shown = v; },
    get paged() { return paged; },
    showMore,
    showLess,
    get projCounts() { return projCounts; }, set projCounts(v) { projCounts = v; },
    get cutoff() { return cutoff; }, set cutoff(v) { cutoff = v; },
    get older() { return older; }, set older(v) { older = v; },
    get olderBusy() { return olderBusy; }, set olderBusy(v) { olderBusy = v; },
    get pager() { return pager; }, set pager(v) { pager = v; },
    withOlder,
    dropRows,
    get serverRest() { return serverRest; },
  };
}
