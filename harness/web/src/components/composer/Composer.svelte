<script lang="ts">
  // 输入框：一张浮起的卡，与对话列同宽同中线，钉在底部（离底 14px + 安全区；手机软键盘弹起时贴住键盘上沿）。
  //  · 卡里从上到下：回应卡片的说明 / 目标模式的选项 · 附件芯片 · 文本域 · 底行
  //  · 底行：左 = ＋附件；右 = 型号胶囊（厂商小标 + 型号 + 思考档）· 发送键。
  //    运行档位、访问范围、离开、目标、电脑、本机模型以前也是底行的胶囊，维护者 11-07 让它们全部离开输入框，
  //    现在住在顶栏右上角那颗按钮点开的上下文面板里（shell/RunButton + sheets/RunSettings）
  //  · 卡的高度随内容平滑生长（smoothHeight；内容贴底——长高时从上沿露出来，底行和发送键原地不动）
  //  · 型号菜单渲染在卡外（G3）；斜杠面板从卡的上沿浮出、与卡同宽
  //  · 粘贴挂在 window 上（不用先点输入框），只在目标位于本应用 .hxroot 内时接管（嵌入 bridge 时不截胡宿主的输入框）
  //  · 拖文件：与 Claude 分页一样，必须拖进输入框这张卡才接（卡上描墨 + 一层「松开，添加为附件」）；页面上有文件在拖、
  //    还没到卡上时，卡的细线深一档指个位置；在卡外松手什么都不做（也不让浏览器把文件当网页打开）
  //
  // 草稿跟着会话走（chat.draft，N42 / U4；分屏时两格各是各的）。停着一张卡时，草稿【开始写的那一刻】它就停着，发送就回应它
  //（权限卡 = 拒绝并附上这段话、提问 = 作答、计划 = 退回并附意见，N43）；之后才停进来的卡不算。敲键盘的时刻记给停靠区
  //（正在打字就先不停新卡）。
  import { onMount, untrack } from "svelte";
  import {
    addSessionRef,
    app,
    builtinBlocked,
    canRefSessions,
    goalAvailable,
    loadCommands,
    findModel,
    modelsOf,
    modelSpeeds,
    speedWant,
    runBuiltin,
    send,
    slashCommands,
    toast,
  } from "../../lib/state.svelte.ts";
  import { completion, paletteItems, parseBuiltin, slashQuery, type Builtin, type PaletteItem } from "../../lib/slash.ts";
  import { pendingCards, replyHint, replyPlaceholder, replyTarget } from "../../lib/card-dock.ts";
  import { attachUp, chatKey, dropEntries, pasteEntries, uploadEntries } from "../../lib/attach.svelte.ts";
  import type { IconName } from "../../lib/icons.ts";
  import { haptic } from "../../lib/touch.ts";
  import { fade, smoothHeight } from "../../lib/motion.ts";
  import { dnd, dropTarget, type DragPayload } from "../../lib/dnd.svelte.ts";
  import { usePane } from "../../lib/pane.ts";
  import { t, tr } from "../../lib/i18n.ts";
  import Icon from "../ui/Icon.svelte";
  import Chip from "../ui/Chip.svelte";
  import IconButton from "../ui/IconButton.svelte";
  import Button from "../ui/Button.svelte";
  import VendorLogo from "../brand/VendorLogo.svelte";
  import AttachChips from "./AttachChips.svelte";
  import GoalOptions from "./GoalOptions.svelte";
  import SendButton from "./SendButton.svelte";
  import SlashPalette from "./SlashPalette.svelte";
  import ModelMenu from "./ModelMenu.svelte";
  // 会话管理：稍后发送（Ctrl / ⌘ + 回车）、Tab 输入建议（空输入框的灰字）
  import ComposerExtras from "./ComposerExtras.svelte";
  import { chipMarquee } from "../../lib/chip-marquee.ts";
  import { composerKey, suggestionFor } from "../../lib/sessmgmt.svelte.ts";
  // 分页里的工作组：嵌在 bridge 里时由宿主交进来（lib/collab-host.svelte.ts）；独立运行时 collabHost.h 为空，底行照原样
  import { collabDark, collabHost } from "../../lib/collab-host.svelte.ts";
  import { openFamilySession } from "../../lib/session-family.svelte.ts";
  // @ts-ignore —— bridge 的共用库（JS、没有类型声明）：速度档的规则与图形四个分页共用一份
  import { TIER_NAME, effectiveTier, speedSvg } from "../../../../../web/src/lib/speedTier.js";

  // 分屏：这一格的会话（没分屏 = app.chat）。显示一律认它；动作走 state 里的函数（作用于 app.chat）——点进这一格、焦点
  // 落进这一格时它先成为 app.chat（ChatPane 捕获阶段挪焦点），所以两者此刻是同一个
  const pane = usePane();
  let ta: HTMLTextAreaElement | undefined = $state();
  let card: HTMLDivElement | undefined = $state();
  const paletteId = `hx-slash-${Math.random().toString(36).slice(2, 8)}`;

  // ── 环境 ────────────────────────────────────────────────────────────────────────────────
  // 触屏：回车是换行、发送靠按钮（Q3：接上 / 拔掉键盘时跟着变，不再只在挂载时算一次）。
  // kb：手机软键盘弹起——卡贴住键盘上沿，不再垫底部安全区。
  const coarseMq = matchMedia("(pointer: coarse)");
  let coarse = $state(coarseMq.matches);
  let kb = $state(false);
  onMount(() => {
    const onCoarse = (e: MediaQueryListEvent) => (coarse = e.matches);
    coarseMq.addEventListener("change", onCoarse);
    // 软键盘：同一个物理朝向下见过的最大可视高度，比它矮了一截就当键盘弹着（resizes-content 下布局已经让出了键盘的位置）
    const vv = window.visualViewport;
    const tallest: Record<string, number> = {};
    const onViewport = () => {
      if (!vv) return;
      const key = screen.orientation?.type ?? "any";
      tallest[key] = Math.max(tallest[key] ?? 0, vv.height);
      kb = coarse && tallest[key] - vv.height > 120;
    };
    onViewport();
    vv?.addEventListener("resize", onViewport);
    return () => {
      coarseMq.removeEventListener("change", onCoarse);
      vv?.removeEventListener("resize", onViewport);
    };
  });

  // 没有调用方（首页示例已去掉，维护者说别加回），留着无害
  export function fill(text: string) {
    pane.chat.draft = text;
    ta?.focus();
  }

  // M3：退回来的话（没送达 / 插话被退回 / 撤回 / 卡片没送达 / 改写）接进输入框，已经在打的字留在前面，接完清掉。
  // 只依赖 app.refill——读草稿走 untrack，免得 effect 读写同一个 $state 自己触发自己（G2）。
  $effect(() => {
    const back = app.refill;
    if (back == null) return;
    app.refill = null;
    untrack(() => {
      app.chat.draft = app.chat.draft.trim() ? `${app.chat.draft}\n${back}` : back; // 退回的话属于有焦点的那一格
    });
  });

  // ── 草稿与回应对象（P10 / N43）──────────────────────────────────────────────────────────
  const hasText = $derived(Boolean(pane.chat.draft.trim()));
  function onInput(e: Event) {
    const c = pane.chat;
    c.lastInputAt = Date.now(); // 停靠区：正在打字就先不停新卡
    const value = (e.currentTarget as HTMLTextAreaElement).value;
    if (!value.trim()) c.draftTarget = undefined; // 草稿清空 → 忘掉
    else if (c.draftTarget === undefined) c.draftTarget = c.dockedCardId; // 草稿开始写的这一刻停着谁（可能没有）
  }
  const pendingNow = $derived(pendingCards(pane.chat.timeline, pane.chat.running));
  const dockedCard = $derived(pendingNow.find((x) => x.id === pane.chat.dockedCardId) ?? null);
  const target = $derived(hasText ? replyTarget(pane.chat.draftTarget, pane.chat.dockedCardId, pendingNow) : null);
  const targetIcon = $derived<IconName>(target?.kind === "permission" ? "shield" : target?.kind === "ask" ? "question" : "todo");
  function asSteer() {
    haptic("light");
    pane.chat.draftTarget = null;
    ta?.focus();
  }

  // O7（K64）：目标模式——开着时发出去的这条就是目标（运行中、回应卡片时不给开；与 lib/run-settings.ts 的 goalState 同一条）。
  // 开关在上下文面板里
  const goalOn = $derived(goalAvailable() && !pane.chat.running && !target && Boolean(pane.chat.goalDraft?.on));

  // 运行中也能发：发送 = 插话（附件不能插话——注入点只吃文字，运行中只看有没有字）
  const canSend = $derived(pane.chat.running ? hasText : hasText || pane.chat.attachments.length > 0 || pane.chat.refs.length > 0);
  const sendKind = $derived<"send" | "steer" | "reply">(target ? "reply" : pane.chat.running ? "steer" : "send");

  // 会话管理：输入建议当占位灰字（停着卡的时候让位给回应提示）
  const suggestion = $derived(dockedCard || hasText ? "" : suggestionFor(pane.chat));
  const placeholder = $derived(
    suggestion ? suggestion : dockedCard && !hasText
      ? replyPlaceholder(dockedCard)
      : goalOn
        ? t("写下要达成的目标——没达成会自动一轮轮接着做")
        : pane.chat.running
          ? t("运行中——可以插话纠偏，它会在下一步读到")
          : app.config
            ? t("描述要做的事")
            : t("连接中…"),
  );

  // ── 底行胶囊的内容 ───────────────────────────────────────────────────────────────────────
  // 全局配置跟着有焦点的那一格；分屏里没焦点的那一格显示它自己的快照（新对话没有快照，照旧按全局）
  const shownCfg = $derived(pane.focused || !pane.chat.cfg ? app.config : { ...app.config, ...pane.chat.cfg });
  const models = $derived(app.info ? modelsOf(shownCfg?.provider) : []);
  const curModel = $derived(findModel(models, shownCfg?.model)); // 认目录别名：旧会话存着 strata-orca 也显示现行型号名
  const modelLabel = $derived<string>(tr(curModel?.label ?? shownCfg?.model ?? "…")); // 型号名来自服务端 catalog（个别带中文注）
  const thinking = $derived<string>(shownCfg?.thinking ?? "off");
  // effortLabels 是服务端 catalog 的数据（开关式档位写「开启」、自定义服务的档名），这里只拿来比对 / 按运行时文案翻译
  const effLabel = $derived<string | undefined>(curModel?.effortLabels?.[thinking]);
  // 模型自带思考（自定义服务标了 alwaysThinks）：当前这档关不掉——这一档什么都不发（「默认」档、没有档位），或者根本不在
  // 这个型号的档里（没经 clamp 的旧值，同样什么都不发）——胶囊照实写，不能显示成没在思考。哪些档关不掉由服务端算好给
  // autoThinkAt（看这一档真发不发东西），不比对档名文字：关闭档叫「关闭」「Off」还是「不思考」都一样
  const alwaysOn = $derived(
    curModel?.alwaysThinks === true &&
      (!(curModel.efforts ?? []).includes(thinking) || (Array.isArray(curModel.autoThinkAt) && curModel.autoThinkAt.includes(thinking))),
  );
  const thinkingShown = $derived(thinking !== "off" || alwaysOn);
  const thinkingLabel = $derived(
    alwaysOn ? t("模型自带思考") : effLabel === "开启" /* i18n-ignore */ ? t("思考") : effLabel && effLabel !== "默认" /* i18n-ignore */ ? tr(effLabel) : thinking,
  );
  // 速度档是全局设置（记「想要的档」、不进会话快照），胶囊上画这个型号上生效的档（往下就近）：Standard 不画，
  // Fast 一枚闪电、Ultrafast 两枚（样稿 speed-tier-demo 的 DimStage .mspd）。只画图形，档名进 aria-label
  const speedShown = $derived<string>(effectiveTier(speedWant(app.config), modelSpeeds(shownCfg?.provider, shownCfg?.model)));
  const modelAria = $derived(
    (thinkingShown ? t("模型：{model}，思考：{effort}", { model: modelLabel, effort: thinkingLabel }) : t("模型：{model}", { model: modelLabel })) +
      (speedShown !== "standard" ? ` · ${TIER_NAME[speedShown]}` : ""),
  );
  const vid = $derived(shownCfg?.provider ?? "anthropic");

  // ── 协作芯片（嵌在 bridge 里、这个会话的工作空间是协作空间时才有；宿主的 CollabChip / CollabPop）────────────────
  // 芯片是「看」：这条会话在工作组里是分段环 +「已回报 / 派出」，否则是这个协作空间此刻的计数。点开的卡挂在卡片外那层 .anchor
  //（相对定位、不裁切，斜杠面板的先例），锚点是芯片自己；点卡里本页的会话照常打开，别家的由宿主跳过去。
  const collabWs = $derived(shownCfg?.workspace ?? "");
  const collabSpace = $derived.by(() => {
    const h = collabHost.h;
    if (!h || !collabWs) return null;
    const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
    const proj = app.projects.find((p) => !p.quick && norm(p.path) === norm(collabWs));
    return h.spaceOf("dimensio", { ...(proj ? { id: proj.id } : {}), path: collabWs }) ?? null;
  });
  // 页内视图的订阅（宿主的 usePages）只在 untrack 里调：它会先读再写页内视图，被这个 effect 追踪上就会自己把自己标脏、反复重跑
  $effect(() => {
    const h = collabHost.h;
    if (h) return untrack(() => h.use());
  });
  let collabOpen = $state(false);
  let collabChip = $state<HTMLElement | null>(null);
  // 换了会话 / 换了协作空间（或不在协作空间里了）/ 宿主撤掉了：卡收起
  const collabKey = $derived(collabSpace ? String((collabSpace as { key?: unknown }).key ?? "") : "");
  $effect(() => {
    void pane.chat.id;
    void collabKey;
    void collabHost.h;
    untrack(() => (collabOpen = false));
  });
  // 和斜杠面板互斥（两张都从输入框上沿长出来，叠在一起）：打开协作卡时收起斜杠面板，斜杠面板出来时收起协作卡
  function toggleCollab(v: boolean) {
    collabOpen = v;
    if (v && slashOpen) closeSlash();
  }
  const openOwnSession = (id: string) => void openFamilySession(id, "dimensio");

  // ── 型号菜单（锚点 = 型号胶囊；再点一次收起）──────────────────────────────────────────────
  // 菜单第一次打开才挂、之后一直挂着只切 open：它从胶囊里长出来、收起时缩回胶囊，收起动画要放得完
  let modelAnchor = $state<HTMLElement | null>(null);
  let modelOpen = $state(false);
  function toggleModel(e: MouseEvent) {
    haptic("light");
    modelAnchor = e.currentTarget as HTMLElement;
    modelOpen = !modelOpen;
  }
  function openAttach() {
    haptic("light");
    app.sheet = "attach";
  }

  // ── 斜杠面板（E3 / G7）：聚焦、以 / 开头还没敲空格时出现；回应卡片时不出；Esc 关掉的那一截草稿不再弹 ─────────
  let focused = $state(false);
  let slashSel = $state(0);
  let slashClosedFor = $state<string | null>(null);
  const slashQ = $derived(target ? null : slashQuery(pane.chat.draft));
  const slashOpen = $derived(slashQ !== null && focused && slashClosedFor !== pane.chat.draft);
  const slashItems = $derived(
    slashOpen
      ? paletteItems(slashQ ?? "", slashCommands.list?.skills ?? [], slashCommands.list?.packages ?? [], { disabled: builtinBlocked })
      : [],
  );
  $effect(() => {
    if (slashOpen) untrack(() => void loadCommands()); // 打开时取技能清单（一分钟内不重取）
  });
  $effect(() => {
    void slashQ;
    slashSel = 0; // 候选变了就回到第一项
  });
  function closeSlash() {
    slashClosedFor = pane.chat.draft;
  }
  $effect(() => {
    if (slashOpen) untrack(() => (collabOpen = false));
  });

  async function runSlashBuiltin(b: Builtin, args: string) {
    const chat = pane.chat;
    const idle = !chat.running;
    if (!(await runBuiltin(b, args))) return; // 用不了（已提示为什么）：话留在输入框里
    // Q1：/goal 目标 发出去时撞上并发上限，send() 只弹提示、没起这一轮——话留着（目标开关已经开了），不清
    if (b.id === "goal" && args && idle && !chat.running) return;
    chat.draft = "";
    chat.draftTarget = undefined;
  }
  function pickSlash(item: PaletteItem) {
    // 不带参数的内置命令：选中即执行；其余补成「/名字 」接着写
    if (item.kind === "builtin" && !item.builtin.argHint) {
      void runSlashBuiltin(item.builtin, "");
      return;
    }
    pane.chat.draft = completion(item);
    ta?.focus();
  }

  // ── 发送（U1：Enter 与点按同一条路，发出后冷却 800ms，连点 / 连按只发一次）─────────────────────
  let cooling = $state(false);
  let coolTimer = 0;
  function submit() {
    if (!canSend || cooling) return;
    const chat = pane.chat;
    const text = chat.draft;
    // E3：内置命令（/new、/compact、/handoff、/goal 目标）是界面动作，不发给模型；/技能名 照常发出、由服务端展开
    const builtin = !target && !chat.attachments.length ? parseBuiltin(text) : null;
    if (builtin) {
      void runSlashBuiltin(builtin.builtin, builtin.args);
      return;
    }
    const to = target?.id ?? null;
    const keepTarget = chat.draftTarget;
    const wasRunning = chat.running;
    const queued = chat.pendingSteers.length;
    chat.draft = "";
    chat.draftTarget = undefined;
    cooling = true;
    clearTimeout(coolTimer);
    coolTimer = window.setTimeout(() => (cooling = false), 800);
    haptic("light");
    void send(text, to);
    // Q1：send() 有两种情况会原样退回、只弹一句提示——同时在跑的已经有 3 个；这一轮的会话还没建立就插话。
    // 以前草稿已经清了，这段话就丢了。不在这里照抄它的判断：发出之后同步核对——空闲时应当已经起了一轮，
    // 运行中应当已经进了待送达托盘；都没有就把话放回来（回应卡片那条路没送达时 send() 自己会放回来）。
    const took = to !== null || (wasRunning ? chat.pendingSteers.length > queued : chat.running);
    if (!took) {
      chat.draft = text;
      chat.draftTarget = keepTarget;
    }
  }

  function onKey(e: KeyboardEvent) {
    // Q2：输入法组字中的回车 / 方向键不算——Safari 提交组字的那一下回车 isComposing 是 false，但 keyCode 是 229
    const composing = e.isComposing || e.keyCode === 229;
    if (slashOpen && slashItems.length && !composing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = slashItems.length;
        slashSel = (slashSel + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        pickSlash(slashItems[Math.min(slashSel, slashItems.length - 1)]);
        return;
      }
    }
    // （Esc 一般先被浮层栈接走、关掉面板；这里兜底）
    if (slashOpen && e.key === "Escape") {
      e.preventDefault();
      closeSlash();
      return;
    }
    // 会话管理：Ctrl / ⌘ + 回车 = 稍后发送（运行中）；Tab 填入建议、Esc 收起建议
    if (composerKey(e, pane.chat, composing)) return;
    // 桌面：回车发送、Shift+回车换行；触屏：回车就是换行
    if (e.key === "Enter" && !e.shiftKey && !coarse && !composing) {
      e.preventDefault();
      submit();
    }
  }

  // ── 粘贴 / 拖放 → 附件（G4 / G5）────────────────────────────────────────────────────────
  // 监听挂 window；输入框看不见（被 keep-alive 藏起来）时不接管；目标不在本应用里（嵌入 bridge 时宿主的输入框）不截胡。
  function visible(): boolean {
    return Boolean(ta && ta.isConnected && ta.getBoundingClientRect().width > 0);
  }
  function inScope(el: EventTarget | null): boolean {
    if (!el || el === document.body || el === document.documentElement) return true;
    const root = ta?.closest(".hxroot");
    return Boolean(root && el instanceof Node && root.contains(el));
  }
  function onPaste(e: ClipboardEvent) {
    if (!pane.focused || !app.features.files || !visible()) return; // 分屏：只有有焦点的那一格接（附件进 app.chat）
    const entries = pasteEntries(e);
    if (!entries.length) return; // 纯文字照常粘贴
    if (!inScope(e.target)) return;
    e.preventDefault(); // 有文件时不往输入框里贴路径文字
    void uploadEntries(entries);
  }
  // 拖文件进卡：只认操作系统拖来的文件（宿主工作空间里拖出来的那种带 application/x-bridge-ws，由宿主自己的落点接）
  let dragOver = $state(false); // 文件正悬在卡上
  let fileDrag = $state(false); // 页面上有文件在拖（还没到卡上也算）——卡的细线深一档
  let dragDepth = 0;
  let fileDragTimer = 0;
  const hasFiles = (e: DragEvent) => {
    const types = Array.from(e.dataTransfer?.types ?? []);
    return types.includes("Files") && !types.includes("application/x-bridge-ws");
  };
  const canDrop = () => app.features.files && visible();
  function cardDrop(node: HTMLElement) {
    const enter = (e: DragEvent) => {
      if (!hasFiles(e) || !canDrop()) return;
      e.preventDefault();
      dragDepth++;
      dragOver = true;
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e) || !canDrop()) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      dragOver = true;
    };
    // 进出成对计数：在卡里的子元素之间移动不算离开（子元素的 dragenter 先于上一个的 dragleave 到）
    const leave = () => {
      if (!dragOver) return;
      if (--dragDepth <= 0) {
        dragDepth = 0;
        dragOver = false;
      }
    };
    const drop = async (e: DragEvent) => {
      const ok = hasFiles(e) && canDrop() && e.dataTransfer;
      dragDepth = 0;
      dragOver = false;
      fileDrag = false;
      if (!ok) return;
      e.preventDefault();
      e.stopPropagation();
      const chat = pane.chat; // 拖到哪一格的卡上就进哪一格的会话
      // dropEntries 必须在 drop 的同步阶段调用（它先一口气取完 entry，再异步遍历；文件夹最多收 300 个）
      const entries = await dropEntries(e.dataTransfer!);
      void uploadEntries(entries, chat);
      ta?.focus({ preventScroll: true });
    };
    node.addEventListener("dragenter", enter);
    node.addEventListener("dragover", over);
    node.addEventListener("dragleave", leave);
    node.addEventListener("drop", drop);
    return {
      destroy() {
        node.removeEventListener("dragenter", enter);
        node.removeEventListener("dragover", over);
        node.removeEventListener("dragleave", leave);
        node.removeEventListener("drop", drop);
      },
    };
  }
  // window 兜底：卡外不接（光标显示不可放），在卡外松手也不让浏览器把文件当网页打开；dragover 持续触发，停了 150ms 就当拖走了
  function onWinDragOver(e: DragEvent) {
    if (!hasFiles(e) || !canDrop() || !inScope(e.target)) return;
    clearTimeout(fileDragTimer);
    fileDragTimer = window.setTimeout(() => (fileDrag = dragOver = false), 150);
    fileDrag = true;
    if (e.defaultPrevented) return; // 卡（或宿主的落点）已经接了
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  }
  function onWinDrop(e: DragEvent) {
    clearTimeout(fileDragTimer);
    fileDrag = false;
    dragOver = false;
    dragDepth = 0;
    if (!e.defaultPrevented && hasFiles(e) && inScope(e.target)) e.preventDefault();
  }
  function onDragEnd() {
    clearTimeout(fileDragTimer);
    fileDrag = dragOver = false;
    dragDepth = 0;
  }

  // ── 把侧栏的会话块 / 工作空间拖进来 = 引用对话或文件夹 ────────────────────────────────────────
  const refDropKey = `ref-${paletteId}`;
  const normFolderPath = (raw: string) => raw.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  const foldFolderPath = (raw: string) => (app.info?.platform === "win32" ? normFolderPath(raw).toLowerCase() : normFolderPath(raw));
  const refDropOk = (p: DragPayload) => {
    if (p.kind === "session") return canRefSessions() && p.id !== pane.chat.id;
    if (p.kind === "project") return app.features.files && Boolean(p.path);
    return false;
  };
  const refDropLabel = (p: DragPayload) => (p.kind === "project" ? t("引用文件夹「{name}」", { name: p.title }) : t("引用这个对话"));
  function onRefDrop(p: DragPayload) {
    if (p.kind === "project" && p.path) {
      const folderPath = normFolderPath(p.path);
      const key = foldFolderPath(folderPath);
      if (pane.chat.attachments.some((x) => foldFolderPath(x) === key)) {
        toast(t("这个文件夹已经引用过了"));
        return;
      }
      pane.chat.attachments = [...pane.chat.attachments, folderPath];
      haptic("light");
      toast(t("已引用文件夹「{name}」", { name: p.title }));
      ta?.focus({ preventScroll: true });
      return;
    }
    if (addSessionRef(pane.chat, { id: p.id, title: p.title, ...(p.provider ? { provider: p.provider } : {}) })) {
      haptic("light");
      ta?.focus({ preventScroll: true });
    }
  }
  const refOver = $derived(dnd.on && dnd.overKey === refDropKey);
  const refCandidate = $derived(
    dnd.on && ((dnd.kind === "session" && canRefSessions() && dnd.id !== pane.chat.id) || (dnd.kind === "project" && app.features.files)),
  );

  // ── 动作 ──────────────────────────────────────────────────────────────────────────────
  // G8：旧 WebView 没有 field-sizing: content → JS 自增高兜底（程序化清空 / 填入也要重排；新内核直接跳过）
  function autosize(node: HTMLTextAreaElement, _value: string) {
    const native = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");
    if (native) return {};
    const fit = () => {
      node.style.height = "auto";
      node.style.height = `${node.scrollHeight}px`; // CSS 的 max-height 负责封顶，超出后内部滚动
    };
    node.addEventListener("input", fit);
    requestAnimationFrame(fit);
    return {
      update() {
        requestAnimationFrame(fit);
      },
      destroy() {
        node.removeEventListener("input", fit);
      },
    };
  }
  // 点在卡片的空白处（底行中间、边距）= 点输入框
  function padFocus(node: HTMLElement) {
    const down = (e: PointerEvent) => {
      const hit = e.target as Element | null;
      if (!hit || hit.closest("button, a, input, textarea, select, label, [role='option']")) return;
      e.preventDefault();
      ta?.focus();
    };
    node.addEventListener("pointerdown", down);
    return {
      destroy() {
        node.removeEventListener("pointerdown", down);
      },
    };
  }
</script>

<svelte:window onpaste={onPaste} ondragover={onWinDragOver} ondragend={onDragEnd} ondrop={onWinDrop} />

{#snippet vendorMark()}<VendorLogo skin={vid} size={15} />{/snippet}
{#snippet modelText()}
  <span class="mlab">
    <span class="mname" use:chipMarquee><span>{modelLabel}</span></span>
    {#if thinkingShown}<span class="mdot" aria-hidden="true">·</span><span class="meff">{thinkingLabel}</span>{/if}
    {#if speedShown !== "standard"}<span class="mspd" aria-hidden="true">{@html speedSvg(speedShown)}</span>{/if}
  </span>
{/snippet}

<div class="composer" class:kb>
  <div class="anchor">
    {#if slashOpen}
      <SlashPalette id={paletteId} items={slashItems} selected={slashSel} onpick={pickSlash} onhover={(i) => (slashSel = i)} onclose={closeSlash} />
    {/if}
    {#if collabHost.h && collabOpen && collabSpace}
      <!-- 协作芯片点开的卡：挂在这一层（相对定位、不裁切），从芯片上长出来 -->
      {@const H = collabHost.h}
      <H.CollabPop anchor={collabChip} agent="dimensio" sessionId={pane.chat.id ?? ""} space={collabSpace} dark={collabDark()} onopen={openOwnSession} onclose={() => (collabOpen = false)} />
    {/if}

    <div
      class="card"
      class:focus={focused}
      class:refable={refCandidate}
      class:refover={refOver}
      class:fileable={fileDrag && !dragOver}
      class:fileover={dragOver}
      bind:this={card}
      use:smoothHeight
      use:cardDrop
      use:dropTarget={{ key: refDropKey, accept: refDropOk, label: refDropLabel, drop: onRefDrop }}
    >
      <div class="inner" use:padFocus>
        {#if target}
          <!-- P10（N43）：这段话发出去就回应上面那张卡；不想这样就改回插话 -->
          <div class="reply" in:fade={{ duration: 160 }} out:fade={{ duration: 120 }}>
            <span class="ric"><Icon name={targetIcon} size={15} /></span>
            <span class="rtext">{replyHint(target)}</span>
            <Button size="sm" variant="ghost" onclick={asSteer}>{t("改为插话")}</Button>
          </div>
        {:else if goalOn && pane.chat.goalDraft}
          <div in:fade={{ duration: 160 }} out:fade={{ duration: 120 }}><GoalOptions /></div>
        {/if}

        {#if pane.chat.attachments.length || pane.chat.refs.length || attachUp.items.some((x) => x.chat === chatKey(pane.chat))}
          <div in:fade={{ duration: 160 }} out:fade={{ duration: 120 }}><AttachChips /></div>
        {/if}

        <textarea
          bind:this={ta}
          bind:value={pane.chat.draft}
          data-sel-composer
          use:autosize={pane.chat.draft}
          rows="1"
          {placeholder}
          aria-label={t("输入消息")}
          aria-autocomplete="list"
          aria-controls={slashOpen ? paletteId : undefined}
          aria-activedescendant={slashOpen && slashItems.length ? `${paletteId}-${slashSel}` : undefined}
          enterkeyhint={coarse ? "enter" : "send"}
          onkeydown={onKey}
          oninput={onInput}
          onfocus={() => (focused = true)}
          onblur={() => (focused = false)}
        ></textarea>

        <div class="bar">
          <div class="lead">
            {#if app.features.files}
              <span class="ctl"><IconButton icon="plus" label={t("添加文件")} size={32} iconSize={18} onclick={openAttach} /></span>
            {/if}
          </div>
          <div class="tail">
            {#if app.config}
              <!-- 型号胶囊也是换厂商的入口（菜单最后一项；顶栏已经没有厂商按钮） -->
              <span class="ctl mwrap">
                <Chip
                  leading={vendorMark}
                  children={modelText}
                  chevron
                  open={modelOpen}
                  label={modelAria}
                  title={t("模型与思考深度")}
                  onclick={toggleModel}
                />
              </span>
            {/if}
            {#if collabHost.h && collabSpace}
              <!-- 协作芯片（不是协作空间、协作功能没开时宿主的组件不产生节点） -->
              {@const H = collabHost.h}
              <span class="ctl collab"><H.CollabChip agent="dimensio" sessionId={pane.chat.id ?? ""} space={collabSpace} open={collabOpen} dark={collabDark()} bind:el={collabChip} ontoggle={toggleCollab} /></span>
            {/if}
            <ComposerExtras {hasText} {coarse} onfilled={() => ta?.focus()} />
            <SendButton
              kind={sendKind}
              disabled={!canSend || cooling}
              label={target ? t("回应卡片") : pane.chat.running ? t("插话") : t("发送")}
              title={target ? replyHint(target) : pane.chat.running ? t("插话：它会在下一步读到这条") : undefined}
              onclick={submit}
            />
          </div>
        </div>
      </div>
      {#if dragOver}
        <!-- 文件悬在卡上：一层提示（不接指针，拖放事件穿到卡上） -->
        <div class="dropveil" aria-hidden="true" in:fade={{ duration: 120 }} out:fade={{ duration: 140 }}>
          <span class="dv-ic"><Icon name="upload" size={18} stroke={1.8} /></span>
          <span class="dv-t">{t("松开，添加为附件")}</span>
        </div>
      {/if}
    </div>
  </div>
</div>

<!-- G3：菜单不渲染在卡片里（MorphPanel 自己挪到 .hxroot 下） -->
{#if modelAnchor}
  <ModelMenu open={modelOpen} anchor={modelAnchor} onclose={() => (modelOpen = false)} />
{/if}

<style>
  .composer {
    position: relative;
    z-index: 2;
    flex: none;
    width: 100%;
    max-width: 760px;
    margin: 0 auto;
    padding: 0 20px calc(14px + var(--sab, 0px));
  }
  .composer.kb {
    padding-bottom: 8px;
  }
  .anchor {
    position: relative;
  }

  /* 卡：浮起的一张纸——更白的纸色、一圈细线、上沿一道高光（纸的厚度）、暖墨投影。
     聚焦时细线与投影各深一档，不加粗框。内容贴底（smoothHeight 动的是卡的高度） */
  .card {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    border-radius: 22px;
    background: var(--surface);
    box-shadow:
      inset 0 1px 0 var(--sheen),
      0 0 0 1px var(--border),
      var(--shadow-1);
    transition: box-shadow var(--t-med) var(--ease);
  }
  .card.focus {
    box-shadow:
      inset 0 1px 0 var(--sheen),
      0 0 0 1px var(--border2),
      var(--shadow-2);
  }
  /* 侧栏正拎着一个会话：卡的细线深一档（这里能放）；拖到卡上方：墨色描边 + 一层淡墨（松手就引用） */
  .card.refable {
    box-shadow:
      inset 0 1px 0 var(--sheen),
      0 0 0 1px var(--border2),
      var(--shadow-1);
  }
  .card.refover {
    background: linear-gradient(var(--accent-soft), var(--accent-soft)), var(--surface);
    box-shadow:
      inset 0 1px 0 var(--sheen),
      0 0 0 1.5px var(--accent),
      var(--shadow-2);
  }
  /* 页面上有文件在拖：卡的细线深一档、投影提一档（指个位置：拖到这里）；悬在卡上：墨色描边 + 一层淡墨与提示 */
  .card.fileable {
    box-shadow:
      inset 0 1px 0 var(--sheen),
      0 0 0 1px var(--border2),
      var(--shadow-2);
  }
  .card.fileover {
    box-shadow:
      inset 0 1px 0 var(--sheen),
      0 0 0 1.5px var(--accent),
      var(--shadow-2);
  }
  .card {
    position: relative;
  }
  .dropveil {
    position: absolute;
    inset: 0;
    z-index: 3;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border-radius: inherit;
    background: linear-gradient(var(--accent-soft), var(--accent-soft)), color-mix(in srgb, var(--surface) 90%, transparent);
    color: var(--accent);
    font-size: var(--fs-base);
    font-weight: 500;
    pointer-events: none;
  }
  .dv-ic {
    display: inline-flex;
  }
  .inner {
    flex: none;
    min-width: 0;
    padding: 8px 8px 8px 10px;
  }

  /* 回应卡片的说明 */
  .reply {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 0 4px 6px;
    font-size: var(--fs-sm);
    line-height: var(--lh-ui);
    color: var(--accent);
  }
  .ric {
    display: inline-flex;
    flex: none;
  }
  .rtext {
    flex: 1;
    min-width: 0;
  }

  textarea {
    display: block;
    width: 100%;
    margin: 0;
    padding: 6px;
    border: 0;
    outline: 0;
    resize: none;
    background: none;
    color: var(--text);
    caret-color: var(--live);
    font-family: inherit;
    font-size: var(--fs-body);
    line-height: 1.6;
    field-sizing: content;
    min-height: calc(1.6em + 12px);
    max-height: min(calc(8 * 1.6em + 12px), 38vh);
    max-height: min(calc(8 * 1.6em + 12px), 38dvh);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  textarea::placeholder {
    color: var(--text3);
  }
  textarea:focus-visible {
    outline: none;
  }

  /* 底行 */
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding-top: 2px;
  }
  .lead {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
    min-width: 0;
  }
  .tail {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
  }
  .ctl {
    display: inline-flex;
    flex: none;
    min-width: 0;
  }
  /* 型号胶囊是底行唯一会让的：地方不够时型号名先省略 */
  .mwrap {
    flex: 0 1 auto;
  }
  .mwrap > :global(button) {
    min-width: 0;
  }
  /* 协作芯片：自己不缩（让路的仍是型号名）；宿主的组件没出节点时不占底行的间隔 */
  .ctl.collab:empty {
    display: none;
  }
  .mlab {
    display: flex;
    align-items: baseline;
    min-width: 0;
  }
  /* 型号名放不下：右缘渐隐 + 循环滚动播放（lib/chip-marquee.ts，与 bridge 其它分页同规格），不用省略号；
     思考深度（.meff）flex:none 永远显示全 */
  .mname {
    min-width: 2.5em;
    overflow: hidden;
    white-space: nowrap;
  }
  .mdot {
    flex: none;
    margin: 0 5px;
    color: var(--text3);
  }
  .meff {
    flex: none;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-weight: 400;
    color: var(--text3);
  }
  /* 生效的速度档：跟在思考深度后面的一枚图形（13px、text3 色，不另写档名） */
  .mspd {
    flex: none;
    display: inline-grid;
    align-self: center;
    width: 13px;
    height: 13px;
    margin-left: 6px;
    color: var(--text3);
  }
  .mspd :global(svg) {
    width: 13px;
    height: 13px;
  }
  /* 触屏：底行控件看着 30–32，点得到 40+（伪元素外扩触控区，不改外观） */
  @media (pointer: coarse) {
    .ctl > :global(button) {
      position: relative;
    }
    .ctl > :global(button)::after {
      content: "";
      position: absolute;
      inset: -5px -2px;
    }
  }

  @media (max-width: 599px), (max-width: 699px) and (max-device-aspect-ratio: 699/1000) {
    .composer {
      padding-left: 12px;
      padding-right: 12px;
    }
  }
</style>
