<script lang="ts">
  import { WIDE_MQ } from "../../lib/breakpoints.ts";
  // 侧栏：项目与会话。项目的身份是工作空间绝对路径（Windows 不分大小写），显示名 = 文件夹名。
  // 桌面（docked）常驻左栏；手机 / 宽屏临时拉出时住在抽屉里（选了会话就收）。
  //
  // 结构：字标 · 主页（嵌入时）· 新对话 · 搜索 · 快照对话 · 项目（可折叠，会话缩进挂下面）· 正文命中（搜索时，K10）·
  //       加载更多 · 已隐藏的项目（唯一的回收入口）· 设置。
  // 删会话是两步：桌面点一下垃圾桶 → 变成「删除」再点一次；手机左滑露出「删除」再点。服务端删除不可撤销。
  import { onDestroy, onMount, untrack, type Snippet } from "svelte";
  import {
    app,
    openSettings,
    canRefSessions,
    canReorderProjects,
    canSaveQuick,
    hostPickWorkspace,
    importProject,
    loadMoreSessions,
    newChat,
    newChatInProject,
    newQuickChat,
    openSession,
    removeSession,
    renameProject,
    reorderProjects,
    saveQuickAsProject,
    setProjectFlags,
    toast,
    type ProjectMeta,
    type SessionMeta,
  } from "../../lib/state.svelte.ts";
  import { dnd, dragScrollGuard, dragSource, dropTarget, type DragPayload } from "../../lib/dnd.svelte.ts";
  import { insertionIndex, reorderZone } from "../../lib/reorder.ts";
  import { haptic } from "../../lib/touch.ts";
  import { collapse } from "../../lib/motion.ts";
  import { searchSessions, type SessionSearchHit } from "../../lib/api.ts";
  import Icon from "../ui/Icon.svelte";
  import IconButton from "../ui/IconButton.svelte";
  import Mark from "../brand/Mark.svelte";
  import Wordmark from "../brand/Wordmark.svelte";
  import ThemeMark from "../brand/ThemeMark.svelte";
  import FamilyList from "./FamilyList.svelte"; // 会话协作：子会话挂在父会话下
  import { t, tc, tr } from "../../lib/i18n.ts";
  // ── 会话管理（lib/sessmgmt.svelte.ts）：会话行的菜单（重命名 / 归档）与底部的「已归档」。本文件里的改动只有这几处，都标了「会话管理」──
  import SessionMenu from "./SessionMenu.svelte";
  import ArchivedSection from "./ArchivedSection.svelte";
  // 按区域拆出去的子组件与模块（sidebar/）
  import SessionRow from "./sidebar/SessionRow.svelte";
  import BodyHits from "./sidebar/BodyHits.svelte";
  import HiddenProjects from "./sidebar/HiddenProjects.svelte";
  import ProjectMenu from "./sidebar/ProjectMenu.svelte";
  import QuickMenu from "./sidebar/QuickMenu.svelte";
  import type { SessionRows } from "./sidebar/rows.ts";
  import { canArchive, canRename } from "../../lib/sessmgmt.svelte.ts";
  // 分页里的工作组：嵌在 bridge 里时由宿主交进来（lib/collab-host.svelte.ts）；独立运行时 collabHost.h 为空，下面几处都照原样
  import { collabDark, collabHost } from "../../lib/collab-host.svelte.ts";
  import { fadeOverflow } from "../../lib/fade-overflow.ts"; // 项目名放不下：右缘渐隐，不出省略号

  let {
    docked = false,
    onToggle,
    onClose,
    onHome = null,
    sidebarFoot = null,
  }: {
    docked?: boolean;
    onToggle?: () => void;
    onClose?: () => void;
    onHome?: (() => void) | null;
    // 宿主（App 的 sidebarFoot 透传）放在底栏设置按钮上方的内容：整宽、不加外框
    sidebarFoot?: Snippet | null;
  } = $props();

  let query = $state("");
  let searchEl: HTMLInputElement | undefined = $state();
  const COLLAPSED_KEY = "harness.collapsed";
  let collapsed = $state(new Set<string>(readCollapsed()));
  let rowMenu = $state<{ project: ProjectMeta; anchor: HTMLElement } | null>(null);
  let showHidden = $state(false);
  let quickBusy = $state(false);
  // 快照的操作菜单（右键快照那一块 / 行尾 ⋯）：存为工作空间、新建快照
  let quickMenu = $state<HTMLElement | null>(null);
  // 项目就地改名：正在改的那个项目（路径键）与输入框里的草稿
  let renaming = $state<string | null>(null);
  let renameDraft = $state("");
  // 两步删除：armed = 已经点过一次、等第二次的那条（3 秒后自动撤销）；swiped = 手机上左滑开着的那条
  let armed = $state<string | null>(null);
  let swiped = $state<string | null>(null);
  // 会话管理：会话行菜单（桌面右键、触屏左滑后的「更多」）
  let sessMenu = $state<{ s: SessionMeta; anchor: HTMLElement } | null>(null);
  const sessMenuOk = $derived(canArchive() || canRename());
  function openSessMenu(s: SessionMeta, e: MouseEvent, viaCtx: boolean) {
    if (!sessMenuOk || (viaCtx && !mouseCtx(e))) return;
    e.preventDefault();
    e.stopPropagation();
    showSessMenu(s, e.currentTarget as HTMLElement);
  }
  function showSessMenu(s: SessionMeta, anchor: HTMLElement) {
    haptic("light");
    swiped = null;
    sessMenu = { s, anchor };
  }
  let armTimer = 0;

  function readCollapsed(): string[] {
    try {
      const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  // ── 项目模型 ─────────────────────────────────────────────────────────────────────────
  const pathKey = (p: string) => (app.info?.platform === "win32" ? (p || "").toLowerCase() : p || "");
  const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);
  const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
  const q = $derived(query.trim().toLowerCase());

  // 快照对话（服务端 quick.ts）：一次性桶伪装成的项目——不属于任何项目、不共用记忆、只列最新一条
  // 它的名字是服务端给的「临时对话」：显示（和按显示名搜）都过一道 tr
  const quickProj = $derived(app.projects.find((p) => p.quick) ?? null);
  const quickName = $derived(quickProj ? tr(quickProj.name) : "");
  // 快照区的会话：服务端标了 quick 的（哪只桶都算——别的设备换了快照桶，这边还在跑 / 刚聊完的那条不能丢），
  // 加上落在当前桶里的（旧后端没有 quick 标记、刚发出去还没进服务端列表的那一行）
  const isQuickSession = (s: SessionMeta) => Boolean(s.quick) || (!!quickProj && samePath(s.workspace, quickProj.path));
  const quickSessions = $derived(app.sessions.filter(isQuickSession));
  // 当前桶里那条（「存为工作空间」存的就是它）
  const quickSession = $derived(quickProj ? (quickSessions.find((s) => samePath(s.workspace, quickProj.path)) ?? null) : null);
  const quickShown = $derived(
    !q || !quickProj || quickProj.name.toLowerCase().includes(q) || quickName.toLowerCase().includes(q)
      ? quickSessions
      : quickSessions.filter((s) => (s.title ?? "").toLowerCase().includes(q)),
  );
  const quickVisible = $derived(Boolean(quickProj) && (!q || quickShown.length > 0 || quickName.toLowerCase().includes(q)));

  // 全部项目：注册表 + 从会话与当前配置里补出来的隐式项目（旧后端 / 刚升级时历史不消失）；
  // 快照桶不算项目（否则会拼出一个 UUID 名的项目）；已隐藏的在注册表里带着标记，不会被补回来。
  const allProjects = $derived.by(() => {
    const rows = app.projects.filter((p) => !p.quick);
    const known = new Set(rows.map((p) => pathKey(p.path)));
    const paths = [app.config?.workspace, ...app.sessions.filter((s) => !s.quick).map((s) => s.workspace)].filter(Boolean) as string[];
    for (const path of paths) {
      if (known.has(pathKey(path))) continue;
      if (quickProj && samePath(path, quickProj.path)) continue;
      rows.push({ id: pathKey(path), name: baseName(path), path, createdAt: 0, exists: true });
      known.add(pathKey(path));
    }
    return rows.filter((p) => {
      if (!q) return true;
      if (p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)) return true;
      return app.sessions.some((s) => samePath(s.workspace, p.path) && (s.title || "").toLowerCase().includes(q));
    });
  });
  // 置顶的排最前；区内保持服务端次序（稳定排序）——服务端按「后置顶的更靠上」与侧栏里拖出来的位次排好了。
  // 旧服务端没有拖动排序：置顶区照旧按置顶时刻（后置顶的更靠上），刚置顶的不用等刷新就到最上面
  const projects = $derived.by(() => {
    const byServer = canReorderProjects();
    return allProjects
      .filter((p) => !p.hidden)
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (byServer ? 0 : (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0)));
  });
  const hiddenProjects = $derived(allProjects.filter((p) => p.hidden));

  function sessionsFor(project: ProjectMeta, filtered = true): SessionMeta[] {
    const rows = app.sessions.filter((s) => samePath(s.workspace, project.path));
    const f = filtered ? q : "";
    if (!f || project.name.toLowerCase().includes(f) || project.path.toLowerCase().includes(f)) return rows;
    return rows.filter((s) => (s.title || "").toLowerCase().includes(f));
  }

  const currentWs = $derived(app.config?.workspace ?? "");
  // 显示名认注册表（改过名的、快照存成的工作空间——后者目录名是 UUID），没登记过才退回文件夹名
  const currentName = $derived.by(() => {
    if (!currentWs) return "";
    if (quickProj && samePath(currentWs, quickProj.path)) return quickName;
    return app.projects.find((p) => samePath(p.path, currentWs))?.name ?? baseName(currentWs);
  });
  // 只有第一次、手里什么都没有时才显示「加载中」（以前每轮收尾刷新列表，整个侧栏都闪一下）
  const firstLoad = $derived((app.sessionsLoading || app.projectsLoading) && !app.sessions.length && !app.projects.length);

  // ── K10（D5）：正文命中——标题与项目名之外，按会话正文再搜一遍（服务端扫看得见的正文；能力位 "session-search"）──────
  // 输入停 250ms 才发、只认最新一次；上面已经按标题列出来的不再重复；手里有上一次的结果就先留着（静默刷新）。
  const canSearchBody = $derived(Boolean(app.compat?.caps?.includes("session-search")));
  let bodyHits = $state<SessionSearchHit[]>([]);
  let bodyBusy = $state(false);
  $effect(() => {
    const text = q;
    if (!canSearchBody || text.length < 2) {
      bodyHits = [];
      bodyBusy = false;
      return;
    }
    const ctl = new AbortController();
    bodyBusy = true;
    const timer = window.setTimeout(() => {
      searchSessions(text, ctl.signal).then(
        (items) => {
          if (ctl.signal.aborted) return;
          bodyHits = items;
          bodyBusy = false;
        },
        () => {
          if (ctl.signal.aborted) return;
          bodyHits = [];
          bodyBusy = false;
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  });
  const shownIds = $derived.by(() => {
    const ids = new Set<string>();
    if (quickVisible) for (const s of quickShown) ids.add(s.id);
    for (const p of projects) for (const s of sessionsFor(p)) ids.add(s.id);
    return ids;
  });
  const bodyOnly = $derived(bodyHits.filter((h) => !shownIds.has(h.id)));
  // ── 项目块长按（鼠标按住拖）排序（能力位 "project-order"；搜索过滤时不排——列表不全）────────────────────────
  // 置顶区、非置顶区各排各的（lib/reorder.ts）；插入线画在项目块的上下沿（伪元素，不占位——占位会把列表挤动、落点来回跳）。
  const canReorder = $derived(canReorderProjects() && !q);
  let navEl: HTMLElement | undefined = $state();
  let listEl: HTMLDivElement | undefined = $state();
  let dropAt = $state<number | null>(null);
  // 抽屉模式下拖工作空间：在抽屉内上下拖仍用于排序，拖出右缘自动收起抽屉露出身后的输入框以便直接引用
  $effect(() => {
    if (docked || !dnd.on || dnd.kind !== "project" || !navEl) return;
    const x = dnd.x;
    const r = untrack(() => navEl!.getBoundingClientRect());
    if (x > r.right + 6) untrack(leave);
  });
  const zoneItems = () => projects.map((p) => ({ id: p.id, pinned: Boolean(p.pinned) }));
  function headRects(): { top: number; bottom: number }[] {
    if (!listEl) return [];
    return [...listEl.querySelectorAll<HTMLElement>("section.proj[data-pid] > .prow")].map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
  }
  const projectPayload = (project: ProjectMeta): DragPayload => ({
    kind: "project",
    id: project.id,
    title: project.name,
    path: project.path,
    pinned: Boolean(project.pinned),
  });
  const projectDrop = $derived({
    key: "project-order",
    accept: (p: DragPayload) => p.kind === "project" && canReorder,
    label: t("移至此处"),
    over: (p: DragPayload, pt: { y: number }) => {
      const at = insertionIndex(headRects(), pt.y, zoneItems(), p.id);
      dropAt = reorderZone(zoneItems(), p.id, at) ? at : null;
    },
    leave: () => (dropAt = null),
    drop: (p: DragPayload) => {
      const at = dropAt;
      dropAt = null;
      if (at === null) return;
      const order = reorderZone(zoneItems(), p.id, at);
      if (!order) return;
      const pathOf = new Map(projects.map((x) => [x.id, x.path]));
      void reorderProjects(order.map((id) => pathOf.get(id) ?? "").filter(Boolean));
    },
  });

  // ── 会话块：长按（鼠标按住拖）拎起来——拖进输入框 = 引用那个对话（能力位 "session-refs"）；宽屏拖进正文区 = 分屏
  // 手机上抽屉挡着输入框：一拎起来就收抽屉（拖拽不因拖源卸载而断，见 lib/dnd）
  const wideMq = matchMedia(WIDE_MQ);
  let wideNow = $state(wideMq.matches);
  onMount(() => {
    const on = (e: MediaQueryListEvent) => (wideNow = e.matches);
    wideMq.addEventListener("change", on);
    return () => wideMq.removeEventListener("change", on);
  });
  const canDragSessions = $derived(canRefSessions() || wideNow);
  // 显示用的会话标题：服务端会给坏档 / 回滚恢复 / 新版本只读的会话写中文标题（「[已从检查点恢复] …」等），过一道 tr；
  // 搜索照旧按原标题匹配
  const titleOf = (s: { title?: string }) => tr(s.title?.trim() ?? "") || t("（空会话）");
  const sessionPayload = (s: { id: string; title?: string; provider?: string; workspace?: string }): DragPayload => ({
    kind: "session",
    id: s.id,
    title: titleOf(s),
    ...(s.provider ? { provider: s.provider } : {}),
    ...(s.workspace ? { workspace: s.workspace } : {}),
  });
  function sessionDrag(s: { id: string; title?: string; provider?: string; workspace?: string }) {
    return {
      key: `s:${s.id}`,
      payload: () => sessionPayload(s),
      disabled: !canDragSessions || swiped === s.id,
      onStart: () => {
        swiped = null;
        armed = null;
        leave();
      },
    };
  }

  // 命中所在的项目名（快照桶显示它自己的名字）
  function hitProject(ws?: string): string {
    if (!ws) return "";
    if (quickProj && (samePath(ws, quickProj.path) || quickSessions.some((s) => samePath(s.workspace, ws)))) return quickName;
    return allProjects.find((p) => samePath(p.path, ws))?.name ?? baseName(ws);
  }

  // ── 动作 ─────────────────────────────────────────────────────────────────────────────
  function leave() {
    if (!docked) onClose?.();
  }
  function toggleProject(id: string) {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    collapsed = next;
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      /* ignore */
    }
  }
  function pick(id: string) {
    if (swiped) {
      swiped = null;
      return;
    }
    haptic("light");
    void openSession(id);
    leave();
  }
  function fresh() {
    haptic("light");
    newChat();
    leave();
  }
  async function freshFor(project: ProjectMeta, e?: Event) {
    e?.stopPropagation();
    haptic("light");
    await newChatInProject(project);
    leave();
  }
  function openQuick() {
    if (!quickProj) return;
    if (quickSession) pick(quickSession.id);
    else void freshFor(quickProj);
  }
  async function newQuickSnap(e?: Event) {
    e?.stopPropagation();
    if (quickBusy) return;
    quickBusy = true;
    haptic("light");
    try {
      await newQuickChat();
      leave();
    } finally {
      quickBusy = false;
    }
  }
  // 右键只认鼠标：触屏长按在安卓上也会发 contextmenu，那是「拎起拖动」的手势，不抢（触屏走行尾 ⋯）
  const mouseCtx = (e: MouseEvent) => {
    const pt = (e as PointerEvent).pointerType;
    return pt ? pt === "mouse" || pt === "pen" : matchMedia("(pointer: fine)").matches;
  };
  function quickCtx(e: MouseEvent) {
    if (!mouseCtx(e) || !canSaveQuick()) return;
    e.preventDefault();
    haptic("light");
    quickMenu = e.currentTarget as HTMLElement;
  }
  function openQuickMenu(e: MouseEvent) {
    e.stopPropagation();
    haptic("light");
    const anchor = e.currentTarget as HTMLElement;
    quickMenu = quickMenu === anchor ? null : anchor;
  }
  async function saveQuick() {
    quickMenu = null;
    if (quickBusy) return;
    quickBusy = true;
    haptic("medium");
    try {
      const p = await saveQuickAsProject();
      // 存好的项目展开着，那条对话就在眼前
      if (p && collapsed.has(p.id)) toggleProject(p.id);
    } finally {
      quickBusy = false;
    }
  }
  function projectCtx(project: ProjectMeta, e: MouseEvent) {
    if (!mouseCtx(e) || renaming) return;
    e.preventDefault();
    haptic("light");
    rowMenu = { project, anchor: e.currentTarget as HTMLElement };
  }
  // 就地改名：项目名变成输入框，回车 / 失焦保存，Esc 放弃；留空 = 恢复成文件夹名
  function startRename(project: ProjectMeta) {
    rowMenu = null;
    haptic("light");
    renaming = pathKey(project.path);
    renameDraft = project.name;
  }
  async function commitRename(project: ProjectMeta) {
    if (renaming !== pathKey(project.path)) return;
    renaming = null;
    await renameProject(project, renameDraft);
  }
  function renameKey(project: ProjectMeta, e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      void commitRename(project);
    } else if (e.key === "Escape") {
      e.preventDefault();
      renaming = null;
    }
  }
  const focusSelect = (el: HTMLInputElement) => {
    el.focus();
    el.select();
  };
  function arm(id: string, e: Event) {
    e.stopPropagation();
    if (armed === id) {
      void del(id);
      return;
    }
    haptic("light");
    armed = id;
    clearTimeout(armTimer);
    armTimer = window.setTimeout(() => (armed = null), 3000);
  }
  async function del(id: string, e?: Event) {
    e?.stopPropagation();
    armed = null;
    swiped = null;
    clearTimeout(armTimer);
    haptic("medium");
    await removeSession(id);
  }
  function openRowMenu(project: ProjectMeta, e: MouseEvent) {
    e.stopPropagation();
    haptic("light");
    const anchor = e.currentTarget as HTMLElement;
    rowMenu = rowMenu?.project.id === project.id ? null : { project, anchor };
  }
  async function togglePin(project: ProjectMeta) {
    rowMenu = null;
    haptic("light");
    await setProjectFlags(project, { pinned: !project.pinned });
  }
  async function hideProject(project: ProjectMeta) {
    rowMenu = null;
    haptic("medium");
    if (await setProjectFlags(project, { hidden: true })) toast(t("已隐藏「{name}」，可在列表底部恢复", { name: project.name }));
  }
  // 「设为 / 取消 / 加入协作空间」：判断、请求、取消之前的确认框都在宿主那边（四个分页共用）；被拒绝时这边用提示条说一句
  async function toggleCollab(project: ProjectMeta) {
    rowMenu = null;
    haptic("light");
    const r = await collabHost.h?.runSpaceSwitch?.("dimensio", { id: project.id, path: project.path, name: project.name });
    if (r && !r.ok && !r.cancelled && r.error) toast(r.error);
  }
  function openMemory(project: ProjectMeta) {
    rowMenu = null;
    haptic("light");
    app.memoryFor = { path: project.path, name: project.name };
    app.memoryFromSettings = false;
    app.sheet = "memory";
    leave();
  }
  // 新建项目 = 选一个文件夹当工作空间（唯一的路）。bridge 在场由宿主接管选择器，独立运行用自带的目录对话框。
  async function addProject() {
    haptic("light");
    const pickDir = hostPickWorkspace();
    if (!pickDir) {
      app.projectModal = true;
      return;
    }
    let dir = "";
    try {
      dir = await pickDir();
    } catch {
      dir = "";
    }
    if (!dir) return;
    try {
      await importProject(dir);
      leave();
    } catch (e: any) {
      toast(t("创建失败：{reason}", { reason: tr(String(e?.message ?? e)) }));
    }
  }

  // ── 会话行与正文命中读写的东西：左滑开着的那条、两步删除等着的那条，以及行上的动作 ──────────────
  const rows: SessionRows = {
    get swiped() {
      return swiped;
    },
    set swiped(v) {
      swiped = v;
    },
    get armed() {
      return armed;
    },
    get sessMenuOk() {
      return sessMenuOk;
    },
    pick,
    arm,
    del,
    openSessMenu,
    sessionDrag,
    titleOf,
  };

  // ── 分页里的工作组（嵌在 bridge 里才有，collabHost.h 为空时这一段什么都不做）──────────────────────────────────────
  // 协作空间的项目行右侧是「和谁共用」（收起时加计数）；项目里属于同一个工作组的会话收成一块（宿主的 SideGroups），
  // 块落在它本页最靠前那条会话的位置，本页没有会话参与、正在活动的组排在项目最前。怎么摆由宿主一页一次问全（planPage：
  // 全部项目、每个项目里的全部会话——不带搜索过滤——照侧栏的先后），再逐个项目 arrangeRows；不是协作空间的项目照原样。
  // 搜索时不套摆法（同 Antigravity、Codex 两页）：结果照原来一条条列，项目行的标识照旧。
  // 页内视图的订阅（宿主的 usePages）只在 untrack 里调：它会先读再写页内视图，被这个 effect 追踪上就会自己把自己标脏、反复重跑
  $effect(() => {
    const h = collabHost.h;
    if (h) return untrack(() => h.use());
  });
  const collabPlans = $derived.by(() => {
    const h = collabHost.h;
    if (!h) return null;
    return h.planPage(
      "dimensio",
      projects.map((p) => ({ id: p.id, path: p.path, ids: sessionsFor(p, false).map((s) => s.id) })),
    );
  });
  // 会话列表自带的组信息（bridge 反代给会话列表挂的 collab）登记给宿主：组表没到 / 取失败时照它排块，协作空间里第一帧就是块。
  // 在组件脚本里直接登记（宿主在挂 dimensio 之前就交进来了；不放进 $effect：那要等第一帧画完），卸载时注销
  const offSeed = collabHost.h?.seedSource?.("dimensio", () => app.sessions, (s: SessionMeta) => s.id) ?? null;
  onDestroy(() => offSeed?.());
  // 在不在某个工作组里（不管块画没画出来）：协作空间里在组里的会话不缩进、不挂 bridge 子会话（collab-inpage.ts familyBlockRows）
  const collabGrouped = (agent: string, id: string): boolean => !!collabHost.h?.inGroup?.(agent, id);
  // 这一页画出来了的块（各项目摆法里的锚点与排在最前的组）：bridge 子会话「已进块」只认这些
  const collabShown = $derived(new Set((collabPlans ?? []).flatMap((p) => [...p.anchors.values(), ...p.top])));
  function collabGidOf(agent: string, id: string): string | null {
    const G = collabHost.h?.groupOf(agent, id) as { id?: string } | null | undefined;
    return G?.id && collabShown.has(G.id) ? G.id : null;
  }
  // 交给 FamilyList 的：进了块的会话摘掉（锚点那一行留着，由 FamilyList 换成块），以及块落在哪
  function collabRows(project: ProjectMeta, i: number) {
    const h = collabHost.h;
    const plan = collabPlans?.[i] ?? null;
    if (!h || !plan || !plan.space || q) return { rows: sessionsFor(project), blocks: null };
    const rows = h.arrangeRows(plan, sessionsFor(project, false)).flatMap((x) => (x.row ? [x.row] : []));
    return { rows, blocks: { anchors: plan.anchors, hidden: plan.hidden, top: plan.top, gidOf: collabGidOf, grouped: collabGrouped } };
  }
  // 块里本页的会话：点了照侧栏原来的打开（收抽屉、关左滑）；长按 / 右键在那一行上开原来的会话菜单
  const openFromBlock = (id: string) => pick(id);
  // 块里本页的会话也能拎起来拖进输入框引用 / 拖进正文分屏（同普通会话行的 dragSource）。手指长按 = 拎起，
  // 块里那一行按住不再出菜单（普通行的菜单也不靠长按：手机左滑、电脑右键），右键照旧
  // 块里别家的行（mine 为假）不是 dimensio 的会话：拖法交给宿主（只当拖源，拖进哪一家的输入栏都是引用那段对话），
  // 宿主没给就不能拖——绝不能把别家的 id 当成 dimensio 的会话拎起来
  function dndFromBlock(target: { agent?: string; sessionId?: string; title?: string; mine?: boolean }) {
    const id = target?.sessionId;
    if (!id) return null;
    if (target.mine === false || (target.agent && target.agent !== "dimensio")) {
      return collabHost.h?.foreignRowDnd?.({ agent: String(target.agent ?? ""), sessionId: id, title: target.title ?? "" }) ?? null;
    }
    const s = app.sessions.find((x) => x.id === id) ?? { id, title: target.title ?? "" };
    return { acts: [[dragSource, sessionDrag(s)]], lifted: dnd.on && dnd.sourceKey === `s:${id}` };
  }
  function menuFromBlock(target: { sessionId?: string }, info: { el?: HTMLElement | null }) {
    const s = app.sessions.find((x) => x.id === target?.sessionId);
    if (!s || !sessMenuOk || !info?.el) return;
    showSessMenu(s, info.el);
  }

  onMount(() => {
    const onDown = (e: PointerEvent) => {
      if (!swiped) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest(`[data-row="${CSS.escape(swiped)}"]`)) return;
      swiped = null;
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      clearTimeout(armTimer);
    };
  });
</script>

{#snippet sessionRow(s: SessionMeta)}
  <SessionRow {s} {rows} />
{/snippet}

<!-- 分页里的工作组：一个块（宿主的 SideGroups；FamilyList 在锚点 / 项目最前调它） -->
{#snippet groupBlock(gid: string)}
  {#if collabHost.h}
    {@const H = collabHost.h}
    <H.SideGroups agent="dimensio" gids={[gid]} selected={app.chat.id ?? ""} dark={collabDark()} onopen={openFromBlock} onmenu={menuFromBlock} dnd={dndFromBlock} />
  {/if}
{/snippet}

<nav class="sb" bind:this={navEl} class:docked class:drawer={!docked} aria-label={t("项目与会话")}>
  <header class="band">
    <span class="brand"><ThemeMark size={19} /><Wordmark height={17} /></span>
    {#if docked}
      <IconButton icon="panel" label={t("收起侧栏")} size={32} onclick={() => onToggle?.()} />
    {:else}
      <IconButton icon="close" label={t("关闭侧栏")} size={32} onclick={() => onClose?.()} />
    {/if}
  </header>

  <div class="top">
    {#if onHome}
      <button class="nav" onclick={onHome}>
        <Icon name="arrowL" size={17} />
        <span class="nav-t">{t("主页")}</span>
      </button>
    {/if}
    <button class="nav new" onclick={fresh}>
      <Icon name="edit" size={17} />
      <span class="nav-t">{t("新对话")}</span>
      {#if currentName}<span class="nav-h">{currentName}</span>{/if}
    </button>
    {#if app.features.sessions}
      <label class="search">
        <Icon name="search" size={15} />
        <input bind:this={searchEl} bind:value={query} placeholder={t("搜索项目或对话")} aria-label={t("搜索项目或对话")} enterkeyhint="search" />
        {#if query}
          <button class="clr" aria-label={t("清空")} onclick={() => (query = "")}><Icon name="close" size={13} stroke={2} /></button>
        {/if}
      </label>
    {/if}
  </div>

  <div class="scroll" bind:this={listEl} use:dragScrollGuard use:dropTarget={projectDrop}>
    {#if !app.features.sessions}
      <p class="hint">{app.connError ? t("无法连接服务器，历史会话暂不可用") : t("需重启 dimensio 服务后才能查看历史会话")}</p>
    {:else if firstLoad}
      <p class="hint loading"><Mark size={14} live /> {t("正在加载…")}</p>
    {:else}
      {#if quickProj && quickVisible}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <section class="proj quick" class:current={samePath(currentWs, quickProj.path)} oncontextmenu={quickCtx}>
          <div class="prow">
            <button class="prow-main" onclick={openQuick}>
              <span class="picon"><Icon name="bolt" size={16} /></span>
              <span class="pname" use:fadeOverflow>{quickName}</span>
            </button>
            {#if canSaveQuick()}
              <div class="pacts" class:on={!!quickMenu} data-no-drag>
                <button class="pact" class:on={!!quickMenu} title={t("快照操作")} aria-label={t("快照操作")} aria-expanded={!!quickMenu} onclick={openQuickMenu}>
                  <Icon name="more" size={16} />
                </button>
              </div>
            {/if}
            <button class="pact" disabled={quickBusy} title={t("新建快照（替换当前的临时空间）")} aria-label={t("新建快照")} onclick={(e) => newQuickSnap(e)}>
              <Icon name="plus" size={16} />
            </button>
          </div>
          <div class="sessions">
            {#if quickShown.length}
              {#each quickShown as s (s.id)}
                {@render sessionRow(s)}
              {/each}
            {:else}
              <p class="pempty">{t("用于独立的小任务")}</p>
            {/if}
          </div>
        </section>
      {/if}

      <div class="sec">
        <span>{tc("dimensio", "项目")}</span>
        <button class="sec-add" title={t("新建项目")} aria-label={t("新建项目")} disabled={!app.features.projects} onclick={addProject}>
          <Icon name="plus" size={15} />
        </button>
      </div>

      {#if projects.length === 0}
        <p class="hint">
          {hiddenProjects.length
            ? t("所有项目均已隐藏，可在下方「已隐藏的项目」中恢复")
            : q
              ? canSearchBody && q.length >= 2
                ? t("项目名称与对话标题中均无匹配结果")
                : t("没有匹配的项目或对话")
              : t("暂无项目。点击「＋」选择文件夹。")}
        </p>
      {/if}

      {#each projects as project, i (project.id)}
        {@const open = !collapsed.has(project.id) || Boolean(q)}
        {@const all = sessionsFor(project, false)}
        <section
          class="proj"
          data-pid={project.id}
          class:current={samePath(currentWs, project.path)}
          class:missing={!project.exists}
          class:lifting={dnd.on && dnd.sourceKey === `p:${project.id}`}
          class:drop-before={dropAt === i}
          class:drop-after={dropAt === projects.length && i === projects.length - 1}
        >
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="prow"
            oncontextmenu={(e) => projectCtx(project, e)}
            use:dragSource={{
              key: `p:${project.id}`,
              payload: () => projectPayload(project),
              disabled: (!canReorder && !(app.features.files && project.exists)) || renaming === pathKey(project.path),
            }}
          >
            {#if renaming === pathKey(project.path)}
              <div class="prow-main renaming" data-no-drag>
                <span class="picon"><Icon name={open ? "folderOpen" : "folder"} size={16} /></span>
                <input
                  class="pname-edit"
                  bind:value={renameDraft}
                  use:focusSelect
                  maxlength="80"
                  placeholder={baseName(project.path)}
                  aria-label={t("项目名称")}
                  onkeydown={(e) => renameKey(project, e)}
                  onblur={() => commitRename(project)}
                />
              </div>
            {:else}
              <button class="prow-main" onclick={() => toggleProject(project.id)} title={project.path} aria-expanded={open}>
                <span class="picon"><Icon name={open ? "folderOpen" : "folder"} size={16} /></span>
                <span class="pname" use:fadeOverflow>{project.name}</span>
                {#if project.pinned}<span class="ppin" title={t("已置顶")}><Icon name="pin" size={12} /></span>{/if}
              </button>
            {/if}
            {#if collabHost.h && collabPlans?.[i]?.space && renaming !== pathKey(project.path)}
              <!-- 分页里的工作组：协作空间的项目行右侧「和谁共用」，项目收起时加计数（不是协作空间时不产生节点） -->
              {@const H = collabHost.h}
              <!-- 点这些标志 = 展开 / 收起（维护者 12-10）；桌面上行内动作与条数平时不占位，悬停才把标志往左挤 -->
              <span class="pbadge" data-no-drag><H.SpaceBadge agent="dimensio" space={collabPlans?.[i]?.space ?? null} counts={!open} expanded={open} ontoggle={() => toggleProject(project.id)} dark={collabDark()} /></span>
            {/if}
            {#if all.length && renaming !== pathKey(project.path)}<span class="pcount" aria-hidden="true">{all.length}</span>{/if}
            <div class="pacts" class:on={rowMenu?.project.id === project.id} class:off={renaming === pathKey(project.path)} data-no-drag>
              <button class="pact" disabled={!project.exists} title={t("在「{name}」中新建对话", { name: project.name })} aria-label={t("在 {name} 中新建对话", { name: project.name })} onclick={(e) => freshFor(project, e)}>
                <Icon name="edit" size={15} />
              </button>
              <button
                class="pact"
                class:on={rowMenu?.project.id === project.id}
                title={t("项目操作")}
                aria-label={t("{name} 的项目操作", { name: project.name })}
                aria-expanded={rowMenu?.project.id === project.id}
                onclick={(e) => openRowMenu(project, e)}
              >
                <Icon name="more" size={16} />
              </button>
            </div>
          </div>
          {#if open}
            {@const fam = collabRows(project, i)}
            <div class="sessions" transition:collapse>
              <!-- 会话协作：FamilyList 按父子关系排（子会话缩进挂在父会话下），每一行仍是上面的 sessionRow；
                   分页里的工作组（嵌在 bridge 里、协作空间）：进了块的会话由宿主摆好，块经 group 画 -->
              <FamilyList rows={fam.rows} row={sessionRow} blocks={fam.blocks} group={groupBlock}>
                {#snippet empty()}
                  <p class="pempty">{q ? t("没有匹配的对话") : project.exists ? t("暂无对话") : t("文件夹已不存在")}</p>
                {/snippet}
              </FamilyList>
            </div>
          {/if}
        </section>
      {/each}

      <!-- K10（D5）：正文命中（标题里没有、正文里提到过的对话），带一段前后文 -->
      {#if canSearchBody && q.length >= 2}
        <BodyHits {bodyHits} {bodyOnly} {bodyBusy} {hitProject} {rows} />
      {/if}

      {#if app.sessionsMore}
        <button class="more" disabled={app.sessionsLoading} onclick={() => loadMoreSessions()}>
          {app.sessionsLoading
            ? t("加载中…")
            : app.sessionsTotal >= 0
              ? t("加载更早的会话（剩余 {n} 个）", { n: app.sessionsTotal - app.sessions.length })
              : t("加载更早的会话")}
        </button>
      {/if}

      <!-- 会话管理：已归档的对话 -->
      <ArchivedSection {q} onpick={pick} />

      {#if hiddenProjects.length > 0}
        <HiddenProjects projects={hiddenProjects} bind:open={showHidden} />
      {/if}
    {/if}
  </div>

  <footer class="foot">
    {#if sidebarFoot}
      <div class="foot-slot">{@render sidebarFoot()}</div>
    {/if}
    <button class="nav" onclick={openSettings}>
      <Icon name="gear" size={17} />
      <span class="nav-t">{t("设置")}</span>
      {#if app.config && !app.config.hasKey}<span class="warn-dot" title={t("尚未填写 API Key")}></span>{/if}
    </button>
  </footer>
</nav>

{#if rowMenu}
  {@const target = rowMenu.project}
  <ProjectMenu
    anchor={rowMenu.anchor}
    {target}
    onclose={() => (rowMenu = null)}
    onnew={() => { rowMenu = null; void freshFor(target); }}
    onrename={() => startRename(target)}
    ontogglepin={() => togglePin(target)}
    onmemory={() => openMemory(target)}
    onhide={() => hideProject(target)}
    oncollab={() => toggleCollab(target)}
  />
{/if}

{#if sessMenu}
  <SessionMenu session={sessMenu.s} anchor={sessMenu.anchor} onclose={() => (sessMenu = null)} />
{/if}

{#if quickMenu}
  <QuickMenu anchor={quickMenu} {quickSession} {quickBusy} onclose={() => (quickMenu = null)} onsave={saveQuick} onnew={() => { quickMenu = null; void newQuickSnap(); }} />
{/if}

<style>
  .sb {
    display: flex;
    flex-direction: column;
    height: 100%;
    color: var(--text);
    font-size: var(--fs-base);
    user-select: none;
  }
  .band {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: calc(var(--hx-band) + var(--sat, 0px));
    padding: var(--sat, 0px) 8px 0 18px;
  }
  /* 桌面壳：侧栏头在窗口拖拽区里，只有按钮可点——字标区域留给拖窗 */
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-left: -3px;
    color: var(--text);
    padding-top: 2px;
  }
  .drawer .band {
    height: calc(52px + var(--sat, 0px));
  }

  .top {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 8px 8px;
  }
  .nav {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 36px;
    padding: 0 10px;
    border-radius: 10px;
    color: var(--text);
    text-align: left;
    transition: background-color var(--t-fast) var(--ease);
  }
  .nav :global(.hx-icon) {
    color: var(--text2);
  }
  .nav-t {
    flex: none;
  }
  .nav-h {
    flex: 1;
    min-width: 0;
    margin-left: 2px;
    font-size: var(--fs-sm);
    color: var(--text3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
  }
  .nav:active {
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    margin-top: 4px;
    padding: 0 10px;
    border-radius: 10px;
    color: var(--text3);
    background: color-mix(in srgb, var(--text) 4.5%, transparent);
    transition:
      background-color var(--t-fast) var(--ease),
      box-shadow var(--t-fast) var(--ease);
    cursor: text;
  }
  .search:focus-within {
    background: var(--surface);
    box-shadow: 0 0 0 1px var(--border2);
  }
  .search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    font-size: var(--fs-md);
    user-select: text;
  }
  .search input::placeholder {
    color: var(--text3);
  }
  .clr {
    display: inline-flex;
    padding: 3px;
    border-radius: 6px;
    color: var(--text3);
  }

  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 2px 8px 16px;
    mask-image: linear-gradient(to bottom, transparent 0, black 10px, black calc(100% - 18px), transparent 100%);
  }
  .hint {
    margin: 8px 10px;
    font-size: var(--fs-md);
    line-height: 1.6;
    color: var(--text3);
  }
  .hint.loading {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .sec {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 30px;
    margin-top: 10px;
    /* 右 4：「新建项目」的中心落在离行尾 17，同下面各行的行尾图标 */
    padding: 0 4px 0 10px;
    font-size: var(--fs-sm);
    font-weight: 500;
    color: var(--text3);
  }
  .sec-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border-radius: 8px;
    color: var(--text3);
    transition:
      background-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .sec-add:disabled {
    opacity: 0.4;
  }

  /* 项目 */
  .proj {
    position: relative;
    margin-top: 2px;
    transition: opacity var(--t-fast) var(--ease);
  }
  /* 被拎起来的那一块留在原位淡着（幽灵跟着手走）；插入线是墨色细线，画在上下沿、不占位 */
  .proj.lifting {
    opacity: 0.35;
  }
  .proj.drop-before::before,
  .proj.drop-after::after {
    content: "";
    position: absolute;
    left: 8px;
    right: 8px;
    height: 2px;
    border-radius: 2px;
    background: var(--accent);
    pointer-events: none;
  }
  .proj.drop-before::before {
    top: -2px;
  }
  .proj.drop-after::after {
    bottom: -3px;
  }
  .proj.quick {
    margin-top: 4px;
  }
  .prow {
    position: relative;
    display: flex;
    align-items: center;
    gap: 2px;
    height: 34px;
    border-radius: 10px;
    transition: background-color var(--t-fast) var(--ease);
  }
  /* 行内动作（新对话、更多）：触屏常显；桌面上平时不占位，悬停 / 键盘聚焦 / 菜单开着时从零宽长出来、把名字往左挤，条数让位（见文件末尾）。
     「更多」的中心离行尾 17（同会话行的删除键）；名字停在「新对话」笔画前 4px（笔画左缘离行尾 52.7，往回收 11 / 桌面 13 ——
     桌面上让了位的条数还在排版流里，多一格间距） */
  .pacts {
    display: flex;
    align-items: center;
    gap: 1px;
    margin-left: -11px;
    padding-right: 3px;
    transition: opacity var(--t-fast) var(--ease);
  }
  .prow-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 100%;
    padding: 0 6px 0 10px;
    text-align: left;
    color: var(--text);
  }
  .picon {
    display: inline-flex;
    color: var(--text3);
    transition: color var(--t-fast) var(--ease);
  }
  .current .picon {
    color: var(--accent);
  }
  /* 项目名：放不下时右缘渐隐（lib/fade-overflow.ts），不出省略号；停在右边第一样东西（标志、条数、行内动作）前 4px（维护者 12-11） */
  .pname {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    font-weight: 500;
  }
  /* 就地改名：输入框顶替项目名，同字号同字重，一道墨色下划线标出正在编辑 */
  .prow-main.renaming {
    padding-right: 10px;
  }
  .pname-edit {
    flex: 1;
    min-width: 0;
    height: 24px;
    padding: 0 2px;
    border: 0;
    border-bottom: 1px solid var(--accent);
    border-radius: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 500;
    outline: none;
    user-select: text;
  }
  /* 下划线就是焦点指示，不再叠全局那圈朱色焦点框 */
  .pname-edit:focus-visible {
    outline: none;
  }
  .pname-edit::placeholder {
    color: var(--text3);
    font-weight: 400;
  }
  .pacts.off {
    display: none;
  }
  .ppin {
    display: inline-flex;
    margin-left: -5px;
    color: var(--text3);
  }
  .pcount {
    flex: none;
    font-size: var(--fs-xs);
    color: var(--text3);
    font-variant-numeric: tabular-nums;
    transition: opacity var(--t-fast) var(--ease);
  }
  /* 条数：在排版流里，离名字 / 标志 4px，右缘离行尾 8（同会话行的时间那一列）。原来浮在行尾，名字后面平时空着一格隐形的行内动作（60px）。
     触屏不出 */
  .prow .pcount {
    margin: 0 6px 0 -4px;
    pointer-events: none;
  }
  @media not (hover: hover) {
    .prow .pcount {
      display: none;
    }
  }
  /* 快照对话那一行的「新建快照」一直露着：中心同样落在离行尾 17 */
  .prow > .pact {
    margin-right: 3px;
  }
  .pact {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    color: var(--text3);
    transition:
      opacity var(--t-fast) var(--ease),
      background-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .pact.on {
    background: color-mix(in srgb, var(--text) 8%, transparent);
    color: var(--text);
  }
  .pact:disabled {
    opacity: 0.35;
  }
  .missing .prow-main {
    opacity: 0.55;
  }
  /* 会话缩进挂在项目下：小标对齐项目名的起点 */
  .sessions {
    --hx-sess-indent: 25px; /* FamilyList 里的工作组块往回收这一档：头行的标志对着项目图标那一列 */
    padding: 1px 0 6px var(--hx-sess-indent);
  }
  /* 分页里的工作组：协作空间的项目行右侧「和谁共用」（宿主的 SpaceBadge，不是协作空间时里面是空的）。
     紧跟名字（4px），后面的条数 / 行内动作离最后一枚 4px；桌面上什么都不跟时（没有条数、动作收着）最后一枚的中心离行尾 16.5 */
  .pbadge {
    flex: none;
    display: inline-flex;
    align-items: center;
    margin-left: -4px;
    padding: 0 5px 0 0;
  }
  .pbadge:empty {
    display: none;
  }
  /* 桌面：条数平时站在行尾（标志在它前面）；悬停 / 键盘聚焦 / 菜单开着时条数收起、行内动作从零宽长出来，把名字和标志往左挤
    （维护者 12-10 起只有协作空间的行这样，12-11 起所有项目行都这样）。触屏照旧：动作常显、条数不出 */
  @media (hover: hover) and (pointer: fine) {
    .prow .pcount {
      max-width: 40px;
      overflow: hidden;
      transition:
        opacity var(--t-fast) var(--ease),
        max-width 0.2s cubic-bezier(0.3, 0.9, 0.3, 1),
        margin 0.2s cubic-bezier(0.3, 0.9, 0.3, 1);
    }
    .prow:not(:has(.pcount)) .pbadge {
      padding-right: 8px;
      transition: padding-right 0.2s cubic-bezier(0.3, 0.9, 0.3, 1);
    }
    .prow .pacts {
      max-width: 0;
      padding-right: 0;
      margin-left: 0;
      overflow: hidden;
      transition:
        opacity var(--t-fast) var(--ease),
        max-width 0.2s cubic-bezier(0.3, 0.9, 0.3, 1),
        padding-right 0.2s cubic-bezier(0.3, 0.9, 0.3, 1),
        margin-left 0.2s cubic-bezier(0.3, 0.9, 0.3, 1);
    }
    .prow:hover .pcount,
    .prow:has(:focus-visible) .pcount,
    .prow:has(.pacts.on) .pcount {
      max-width: 0;
      margin: 0;
    }
    .prow:not(:has(.pcount)):is(:hover, :has(:focus-visible), :has(.pacts.on)) .pbadge {
      padding-right: 5px;
    }
    .prow:hover .pacts,
    .prow:has(:focus-visible) .pacts,
    .prow .pacts.on {
      max-width: 64px;
      padding-right: 3px;
      margin-left: -13px;
    }
  }
  .pempty {
    margin: 2px 0 4px;
    padding: 6px 10px;
    font-size: var(--fs-sm);
    color: var(--text3);
  }

  .more {
    width: 100%;
    margin-top: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    font-size: var(--fs-sm);
    color: var(--text3);
    text-align: left;
    transition:
      background-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }

  .foot {
    flex: none;
    padding: 6px 8px calc(10px + var(--sab, 0px));
  }
  /* 宿主内容：整宽一列，不加边框 / 底色 / 内边距 */
  .foot-slot {
    display: flex;
    flex-direction: column;
    min-width: 0;
    width: 100%;
  }
  .warn-dot {
    width: 7px;
    height: 7px;
    margin-left: auto;
    margin-right: 2px;
    border-radius: 50%;
    background: var(--warn);
  }

  /* 悬停：只给精确指针。行内动作桌面上悬停才浮现（占位不变，布局不跳）；触屏常显、删会话靠左滑。 */
  @media (hover: hover) and (pointer: fine) {
    .nav:hover,
    .prow:hover,
    .more:hover:not(:disabled) {
      background: color-mix(in srgb, var(--text) 5%, transparent);
    }
    .sec-add:hover:not(:disabled),
    .pact:hover:not(:disabled) {
      background: color-mix(in srgb, var(--text) 8%, transparent);
      color: var(--text);
    }
    .pacts {
      opacity: 0;
    }
    .prow:hover .pacts,
    .prow:has(:focus-visible) .pacts,
    .pacts.on {
      opacity: 1;
    }
    .prow:hover .pcount,
    .prow:has(:focus-visible) .pcount,
    .prow:has(.pacts.on) .pcount {
      opacity: 0;
    }
  }
</style>
