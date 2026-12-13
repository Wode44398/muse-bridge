<script lang="ts">
  // 时间线（对话流）：这一格会话（pane.chat；没分屏 = 前台会话 app.chat）的唯一视图。用户 = 靠右的气泡；助手 = 素文直排在画布上；
  // 思考 / 工具 / 工具组 / 子 agent 卡 / 轮次折叠串在一条「量线」上（节点 + 节点之间的细线）；截图 / 报错 / 提示 / 卡片占位与回执各自成行。
  // 显示分组全在纯函数 lib/feed-units.ts（工具组只收只读探索、做完的轮收成一行、最近这一轮不折），这里只负责渲染。
  //
  // 滚动：贴底（离底 < 72px）时内容长高就继续贴底——跟的是内容列本身的尺寸（ResizeObserver），所以工具行状态 / 结果行、
  // Bash 尾行增长、行展开、非末条长出产物卡都跟得上（spec-A ⚠4）；翻上去时自己发了一条消息也回到底（⚠4）。
  // 内容长高时的跟底是缓动的（与 bridge Claude 分页同一套）：正文逐字淡入，视口每批「咔」地跳一行很出戏，改成每帧把视口
  // 往底部缓动（τ≈90ms；落差特别大或减弱动态效果直接到底）。切会话、自己发消息、键盘 / 容器尺寸变化照旧立刻到底。
  // 离底 > 320px 浮出「回到底部」。换会话无条件回到底部。键盘弹出 / 收起（视口变化）与时间线容器尺寸变化保持贴底。
  import { tick, untrack } from "svelte";
  import { app, rewindFrom, type ArtifactItem, type Item } from "../../lib/state.svelte.ts";
  import { feedUnits, groupEntries, type FeedUnit } from "../../lib/feed-units.ts";
  import { isPendingCard } from "../../lib/card-dock.ts";
  import { handleCopyClick } from "../../lib/copy-click.ts";
  import { fade, pop, reducedMotion, rise } from "../../lib/motion.ts";
  import { haptic } from "../../lib/touch.ts";
  import Icon from "../ui/Icon.svelte";
  import AskCard from "../cards/AskCard.svelte";
  import PermissionCard from "../cards/PermissionCard.svelte";
  import PlanCard from "../cards/PlanCard.svelte";
  import UserMessage from "./UserMessage.svelte";
  import AssistantText from "./AssistantText.svelte";
  import ThinkRow from "./ThinkRow.svelte";
  import ToolRow from "./ToolRow.svelte";
  import ToolGroup from "./ToolGroup.svelte";
  import AgentCard from "./AgentCard.svelte";
  import TurnFold from "./TurnFold.svelte";
  import CardSlot from "./CardSlot.svelte";
  import ErrorCard from "./ErrorCard.svelte";
  import Notice from "./Notice.svelte";
  import SessionCard from "./SessionCard.svelte";
  import ScreenshotCard from "./ScreenshotCard.svelte";
  import ActivityLine from "./ActivityLine.svelte";
  // 对话内嵌交互图表（ShowWidget）：单独成一张图表卡、不上量线
  import WidgetCard from "./WidgetCard.svelte";
  import { isWidgetItem } from "../../lib/widget-tools.ts";
  import { usePane } from "../../lib/pane.ts";
  import { t } from "../../lib/i18n.ts";
  // 分页里的工作组：嵌在 bridge 里时由宿主交进来（lib/collab-host.svelte.ts）；独立运行时 collabHost.h 为空，条目就是显示单元本身
  import { collabDark, collabHost, type RelayItem } from "../../lib/collab-host.svelte.ts";
  import { feedEntries, inTurns, startedTarget, type FeedEntry, type InRef } from "../../lib/collab-inpage.ts";
  import { family, openFamilySession } from "../../lib/session-family.svelte.ts";
  import { renderMarkdown } from "../../lib/markdown.ts";

  const pane = usePane(); // 分屏：这一格的会话（没分屏 = app.chat）
  // 分页里的工作组：开成了的 StartSession → 派出卡的一行（见下面「分页里的工作组」那一段）
  const outOf = (it: Item) => startedTarget(it, pane.chat.id, family);

  let { onOpenArtifact = null }: { onOpenArtifact?: ((artifact: ArtifactItem, sessionId: string) => void) | null } = $props();

  // ── 滚动：贴底 ─────────────────────────────────────────────────────────────────────
  let scroller: HTMLElement | undefined = $state();
  let stick = true; // 普通变量——刻意不做成响应式
  let showJump = $state(false);
  // 「回到底部」的平滑滚动进行中：途中的滚动事件不算用户离底；自动跟随先让它滑完（强制的回底照样立刻到）
  let gliding = false;
  let glideTimer = 0;

  export function scrollToEnd(force = false) {
    if (!scroller) return;
    if (force) {
      stick = true;
      endGlide();
    }
    if (!stick || gliding) return;
    stopFollow();
    scroller.scrollTo({ top: scroller.scrollHeight });
    // 内容不够一屏时 scrollTo 不出滚动事件：到底了就顺手收起「回到底部」（切会话不带着上一个的按钮）
    showJump = false;
  }

  // 缓动跟底：用户一往上滚（scrollTop 变小、且不是内容变短被夹的）立刻放手；跟底途中自己造成的滚动事件不重算 stick——
  // 大段内容一次到达时落差可能瞬间超过贴底容差，重算会把跟底误判成「用户离开了底部」。
  let followRaf = 0;
  let followT = 0;
  let lastTop = 0;
  function follow() {
    if (followRaf || !scroller || !stick || gliding) return;
    followT = performance.now();
    followRaf = requestAnimationFrame(stepFollow);
  }
  function stopFollow() {
    if (followRaf) cancelAnimationFrame(followRaf);
    followRaf = 0;
  }
  function stepFollow(now: number) {
    followRaf = 0;
    const el = scroller;
    if (!el || !stick || gliding || !el.clientHeight) return;
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (gap <= 1) {
      showJump = false;
      return;
    }
    const dt = Math.min(64, Math.max(1, now - followT));
    followT = now;
    let d = gap > 1600 || reducedMotion() ? gap : gap * (1 - Math.exp(-dt / 90));
    if (d < 1) d = Math.min(gap, 1);
    el.scrollTop += d;
    lastTop = el.scrollTop;
    followRaf = requestAnimationFrame(stepFollow);
  }

  function onScroll() {
    if (!scroller) return;
    const top = scroller.scrollTop;
    const gap = scroller.scrollHeight - top - scroller.clientHeight;
    if (gliding) {
      stick = true;
      lastTop = top;
      if (gap < 2) endGlide();
      return;
    }
    if (top < lastTop - 2 && gap > 2) {
      stick = false; // 用户往上滚：立刻放手
      stopFollow();
    } else if (!followRaf || gap < 72) stick = gap < 72;
    showJump = gap > 320 && !followRaf;
    lastTop = top;
  }

  function endGlide() {
    gliding = false;
    clearTimeout(glideTimer);
  }
  function jumpToEnd() {
    if (!scroller) return;
    haptic("light");
    if (reducedMotion()) {
      scrollToEnd(true);
      return;
    }
    stick = true;
    showJump = false;
    gliding = true;
    clearTimeout(glideTimer);
    // 兜底：滑动途中内容又长了（目标是点下那一刻的底）或浏览器没报完滚动事件——到点直接落到真正的底
    glideTimer = window.setTimeout(() => {
      endGlide();
      scrollToEnd();
    }, 1200);
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
  }
  // 用户自己往上翻（滚轮 / 手指往下拖）：立刻松开贴底，别和手指抢（贴底容差内也一样）；平滑滚动途中被打断同理
  let touchY = 0;
  function onWheel(e: WheelEvent) {
    if (e.deltaY < 0) {
      stick = false;
      endGlide();
      stopFollow();
    }
  }
  function onTouchStart(e: TouchEvent) {
    touchY = e.touches[0]?.clientY ?? 0;
    endGlide();
  }
  function onTouchMove(e: TouchEvent) {
    if ((e.touches[0]?.clientY ?? 0) - touchY > 6) {
      stick = false;
      stopFollow();
    }
  }

  // 1. 跟内容：条数变了、末条的字变了（每 90ms 一批的流式落地）
  $effect(() => {
    const tl = pane.chat.timeline;
    void tl.length;
    const last = tl[tl.length - 1] as { text?: string } | undefined;
    if (last) void last.text;
    tick().then(() => follow());
  });

  // 2. 切换会话（pane.chat 引用变化）：无条件回到底部 —— 旧会话的翻阅位置不该把 stick=false 带进新会话
  $effect(() => {
    void pane.chat;
    stick = true;
    tick().then(() => scrollToEnd(true));
  });

  // 3. 自己发了一条（时间线末尾新冒出一条用户消息、这一轮开跑了）：翻在上面也回到底部（spec-A ⚠4）
  let lastTail: Item | undefined;
  $effect(() => {
    const tl = pane.chat.timeline;
    const tail = tl[tl.length - 1];
    const sent = tail !== lastTail && tail?.kind === "user" && !tail.steer && pane.chat.running;
    lastTail = tail;
    if (sent) {
      stick = true;
      tick().then(() => scrollToEnd(true));
    }
  });

  // 4. P10：时间线容器自己的高度变了（输入框上方停进 / 收走一张卡、输入框长高）——原本贴着底就继续贴着
  $effect(() => {
    const el = scroller;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick) requestAnimationFrame(() => scrollToEnd());
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  // 5. 键盘弹出 / 收起（视口高度变化）时保持吸底——壳内 IME 收缩与手机浏览器都覆盖
  $effect(() => {
    const onResize = () => {
      if (stick) requestAnimationFrame(() => scrollToEnd(true));
    };
    window.visualViewport?.addEventListener("resize", onResize);
    window.addEventListener("resize", onResize);
    return () => {
      window.visualViewport?.removeEventListener("resize", onResize);
      window.removeEventListener("resize", onResize);
    };
  });

  // 6. 内容列本身长高 / 变矮（状态行、尾行输出、展开、产物卡……）：贴着底就继续贴着（缓动跟上，见上面 follow）。
  function followContent(node: HTMLElement) {
    if (typeof ResizeObserver === "undefined") return {};
    const ro = new ResizeObserver(() => {
      if (stick) follow();
    });
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }

  $effect(() => () => {
    clearTimeout(glideTimer);
    stopFollow();
  });

  // ── 显示单元 ───────────────────────────────────────────────────────────────────────
  // 工具组 / 轮次折叠的开合按 key 记（换会话时 key 不重复，不必清）
  let groupOpen = $state<Record<string, boolean>>({});
  let foldOpen = $state<Record<string, boolean>>({});
  // 精简（默认）：连续的工具调用收成一行、单独的工具行只留头行；设置里打开「显示全部工作过程」= 原来逐条平铺的样子
  const compact = $derived(!app.feedDetail);
  // 嵌在 bridge 里时（分页里的工作组，见下面那一段）：开成了的 StartSession 留成单独一条、不进工具组也不收进轮次折叠（keep），
  // 由条目换成派出卡；独立运行时不传，显示单元与原来一样
  const units = $derived(feedUnits(pane.chat.timeline, pane.chat.running, foldOpen, compact, collabHost.h ? (it) => Boolean(outOf(it)) : undefined));

  // ── 分页里的工作组（嵌在 bridge 里才有）：对话里的派出卡与成员这一侧的「已回报」 ──────────────────────────────
  //  · 自己派活：开成了的 StartSession 换成宿主的派出卡（目标就是工具行上原来那条会话链接），落在那次调用原来的位置
  //    （它不进工具组、不收进折叠，见上面 units 的 keep）；
  //    别的会话工具（SendMessage / ReadSession…）与派发确认卡不动
  //  · 以转来卡开头的一轮：这一轮的结果交回去了（宿主的调用台账说 done / collected），回答之后加一行「已回报 · 交给了谁」
  // 宿主没给时条目就是 units 逐个照搬（key 不变），下面的模板与原来一样。
  const turns = $derived.by(() => {
    const h = collabHost.h;
    if (!h) return [];
    return inTurns(units, (text) =>
      h
        .relayItems(text, { host: "dimensio" })
        .items.filter((x) => x.k === "in" && x.from?.sessionId)
        .map((x): InRef => ({ from: { agent: String(x.from?.agent ?? ""), sessionId: String(x.from?.sessionId ?? "") }, ...(x.call ? { call: String(x.call) } : {}) })),
    );
  });
  // 这条会话的调用台账：有以转来卡开头的轮才盯
  $effect(() => {
    const h = collabHost.h;
    const id = pane.chat.id;
    if (!h || !id || !turns.length) return;
    // 订阅只在 untrack 里调：调用时它会读写台账的状态，被这个 effect 追踪上就会台账一变就注销再重订
    return untrack(() => h.useCalls("dimensio", id));
  });
  const sentAfter = $derived.by(() => {
    const m = new Map<number, RelayItem[]>();
    const h = collabHost.h;
    const id = pane.chat.id;
    if (!h || !id || !turns.length) return m;
    const done = h.reportsForTurns(turns.flatMap((x) => x.refs), h.callsOf("dimensio", id));
    let i = 0;
    for (const turn of turns) {
      const items: RelayItem[] = [];
      for (const _ of turn.refs) {
        const it = h.sentItem(done[i++]);
        const to = it?.to as { agent?: string; sessionId?: string } | undefined;
        if (it && !items.some((x) => (x.to as typeof to)?.sessionId === to?.sessionId && (x.to as typeof to)?.agent === to?.agent)) items.push(it);
      }
      if (items.length) m.set(turn.end, items);
    }
    return m;
  });
  const entries = $derived<FeedEntry<RelayItem>[]>(
    collabHost.h ? feedEntries(units, outOf, sentAfter) : units.map((u) => ({ key: u.key, u })),
  );
  // 派出卡的条目（宿主 outItem 换算；同一张卡的 key 不变，换算结果跟着行变）
  const outCards = $derived.by(() => {
    const h = collabHost.h;
    const m = new Map<string, RelayItem>();
    if (!h) return m;
    for (const e of entries) {
      if (!("out" in e)) continue;
      const it = h.outItem(e.out);
      if (it) m.set(e.key, it);
    }
    return m;
  });
  const openOwn = (id: string) => void openFamilySession(id, "dimensio");

  // 新条目浮起只给「直播时一条条追加」：一次冒出一大批（附着直播时服务端整批重放这一轮、对账合并补进一截尾巴）就直接出现，
  // 不让几十条一起动；用户自己点开一轮的处理过程除外（那是展开，浮起正合适）。
  let prevCount = 0;
  let burstAt = -1;
  let expanding = false;
  $effect.pre(() => {
    const n = units.length;
    if (n - prevCount > 3 && !expanding) burstAt = performance.now();
    prevCount = n;
    expanding = false;
  });
  const riseIn = () => (performance.now() - burstAt < 60 ? { duration: 0 } : { y: 8 });
  function toggleFold(key: string) {
    expanding = !foldOpen[key];
    foldOpen[key] = !foldOpen[key];
  }

  // 量线：思考 / 工具 / 工具组 / 折叠行是线上的节点，相邻的两行接起来（活动行接在最后）
  const onRail = (u: FeedUnit) => u.f || u.g || u.a || (u.item.kind === "tool" && !isWidgetItem(u.item)) || u.item.kind === "thinking";
  // （派出卡、「已回报」不上量线：两边的节点在它们那里断开，同图表卡）
  const rails = $derived(entries.map((e) => "u" in e && onRail(e.u)));

  // 正在流的思考行此刻露在屏上（单独一行，或在展开着的 / 不套组头的工具组里）：它自己在说「思考中…」，活动行就不重复
  const thinkShown = $derived.by(() => {
    const u = units[units.length - 1];
    if (!u || !pane.chat.running || u.f || u.a) return false;
    const live = (it: Item | undefined) => it?.kind === "thinking" && it.live;
    if (!u.g) return live(u.item);
    if (!live(u.items[u.items.length - 1])) return false;
    return !compact || groupOpen[u.key] === true || groupEntries(u.items).filter((e) => e.run).length <= 1;
  });

  // U6：「接着做」只挂在时间线最后一条的失败上
  const lastItem = $derived(pane.chat.timeline[pane.chat.timeline.length - 1] ?? null);
  // 复制钮只跟最终回答
  const lastText = $derived.by(() => {
    const tl = pane.chat.timeline;
    for (let i = tl.length - 1; i >= 0; i--) if (tl[i].kind === "text") return tl[i];
    return null;
  });
  // spec-A ⚠6：历史重建把一条助手消息的产物清单挂到了它的每一段正文上——同一轮里清单一样的，只在最后那段显示
  const dupArtifacts = $derived.by(() => {
    const dup = new Set<Item>();
    const seen = new Map<string, Item>();
    for (const it of pane.chat.timeline) {
      if (it.kind === "user" && !it.steer) seen.clear();
      else if (it.kind === "text" && it.artifacts?.length) {
        const key = it.artifacts.map((a) => a.path).join("\n");
        const prev = seen.get(key);
        if (prev) dup.add(prev);
        seen.set(key, it);
      }
    }
    return dup;
  });

  // U9：用户气泡的动作行（手机点一下气泡亮 / 再点收；电脑悬停就亮）
  let actsFor = $state<Item | null>(null);
  let rewinding = false;
  async function rewind(item: Extract<Item, { kind: "user" }>) {
    if (rewinding) return;
    rewinding = true;
    actsFor = null;
    try {
      await rewindFrom(item);
    } finally {
      rewinding = false;
    }
  }
</script>

<div class="feed" in:fade|global={{ duration: 180 }}>
  <main
    class="scroller"
    bind:this={scroller}
    onscroll={onScroll}
    onwheel={onWheel}
    ontouchstart={onTouchStart}
    ontouchmove={onTouchMove}
  >
    <!-- 换会话整列重建：本地过渡只在它所在的块创建时播，重建时几百条不会一起浮起来（只有整列一层淡入）；
         之后直播追加的条目才各自浮起 -->
    {#key pane.chat}
      <!-- 点击委托：代码块的「复制」（lib/copy-click.ts），回执卡里的也算 -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="col" use:followContent onclick={handleCopyClick} in:fade={{ duration: 160 }}>
        {#each entries as e, k (e.key)}
          {#if "u" in e}
          {@const u = e.u}
          {@const rail = rails[k]}
          {@const up = rail && k > 0 && rails[k - 1]}
          {@const down = rail && (k < entries.length - 1 ? rails[k + 1] : pane.chat.running)}
          <!-- 新一轮 = 用户自己发的消息（运行中插话不算，不另起一段呼吸） -->
          <div class="u" class:rail class:user={!u.f && !u.g && !u.a && u.item.kind === "user" && !u.item.steer} in:rise={riseIn()}>
            {#if u.f}
              <TurnFold tools={u.tools} run={u.run} open={u.open} {compact} {up} {down} ontoggle={() => toggleFold(u.key)} />
            {:else if u.g}
              <ToolGroup items={u.items} live={u.live} {compact} open={groupOpen[u.key] ?? false} {up} {down} ontoggle={() => (groupOpen[u.key] = !groupOpen[u.key])} />
            {:else if u.a}
              <AgentCard items={u.items} {compact} {up} {down} />
            {:else}
              {@const item = u.item}
              {#if item.kind === "user"}
                <UserMessage
                  {item}
                  actsOn={actsFor === item}
                  ontoggle={() => (actsFor = actsFor === item ? null : item)}
                  onrewind={() => void rewind(item)}
                />
              {:else if item.kind === "text"}
                <AssistantText
                  {item}
                  final={item === lastText && !(item.live && pane.chat.running)}
                  artifacts={!dupArtifacts.has(item)}
                  {onOpenArtifact}
                />
              {:else if item.kind === "thinking"}
                <ThinkRow {item} {compact} {up} {down} />
              {:else if item.kind === "tool" && isWidgetItem(item)}
                <WidgetCard {item} />
              {:else if item.kind === "tool"}
                <ToolRow {item} {compact} {up} {down} />
              {:else if (item.kind === "ask" || item.kind === "permission" || item.kind === "plan") && isPendingCard(item, pane.chat.running)}
                <!-- P10（E1）：交互态的卡停在输入框上方（只渲染那一份），这里原位留一行；落定后照旧显示只读回执 -->
                <CardSlot {item} />
              {:else if item.kind === "ask"}
                <AskCard {item} />
              {:else if item.kind === "permission"}
                <PermissionCard {item} />
              {:else if item.kind === "plan"}
                <PlanCard {item} />
              {:else if item.kind === "error"}
                <ErrorCard {item} last={item === lastItem} />
              {:else if item.kind === "notice"}
                <Notice text={item.text} />
              {:else if item.kind === "session"}
                <!-- 会话协作：别的会话发来的话 / 父会话派的任务 / 子会话汇报 -->
                <SessionCard text={item.text} />
              {:else if item.kind === "screenshot"}
                <ScreenshotCard {item} />
              {/if}
            {/if}
          </div>
          {:else if collabHost.h}
            <!-- 分页里的工作组：派出卡 / 成员这一侧的「已回报」（宿主的往来卡；不上量线） -->
            {@const H = collabHost.h}
            <div class="u" class:sent={!("out" in e)} in:rise={riseIn()}>
              {#if "out" in e}
                {@const it = outCards.get(e.key)}
                {#if it}<H.RelayCards item={it} agent="dimensio" sessionId={pane.chat.id ?? ""} dark={collabDark()} md={renderMarkdown} onopen={openOwn} />{/if}
              {:else}
                {#each e.sent as it, j (j)}
                  <H.RelayCards item={it} agent="dimensio" sessionId={pane.chat.id ?? ""} dark={collabDark()} md={renderMarkdown} onopen={openOwn} />
                {/each}
              {/if}
            </div>
          {/if}
        {/each}

        {#if pane.chat.running}
          <div class="u rail" in:rise={{ y: 6 }} out:fade={{ duration: 140 }}>
            <ActivityLine up={rails[rails.length - 1] ?? false} {compact} {thinkShown} />
          </div>
        {/if}
      </div>
    {/key}
  </main>

  {#if showJump}
    <button class="jump" onclick={jumpToEnd} aria-label={t("回到底部")} title={t("回到底部")} transition:pop={{ from: 0.7 }}>
      <Icon name="chevronD" size={18} stroke={2} />
    </button>
  {/if}
</div>

<style>
  .feed {
    position: relative;
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  /* 滚动容器：顶部内容滑到顶栏下面时柔和消失（不画分隔线），底部也留一点渐隐。
     scrollbar-gutter 两侧都留：有没有滚动条，正文列都和输入框同一条中线。 */
  .scroller {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable both-edges;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, black 16px, black calc(100% - 14px), transparent 100%);
    mask-image: linear-gradient(to bottom, transparent 0, black 16px, black calc(100% - 14px), transparent 100%);
  }

  /* 正文列：最宽 760（含左右 20 内边距，手机 16），与输入框同宽同中线。
     量线的几何在这里定：节点列宽 / 节点中心 / 头行高 / 相邻两行的行距（上接线正好跨过它）。 */
  .col {
    --gutter: 22px;
    --rail-x: 6px;
    --row-h: 30px;
    --rail-gap: 4px;
    max-width: 760px;
    margin: 0 auto;
    padding: 20px 20px 28px;
    font-size: var(--fs-body);
    line-height: var(--lh-ui);
    color: var(--text);
  }
  @media (pointer: coarse) {
    .col {
      --row-h: 36px;
    }
  }
  @media (max-width: 599px), (max-width: 699px) and (max-device-aspect-ratio: 699/1000) {
    .col {
      padding: 16px 16px 24px;
    }
  }

  /* 节奏：同一轮内 12px；量线上相邻两行 = 行距；新一轮（用户消息）前留足呼吸。
     块级排版（不是 flex 列）：流式时尾部长高不牵动整列重新排版。 */
  .u {
    display: flow-root;
    min-width: 0;
  }
  .u + .u {
    margin-top: 12px;
  }
  .u.rail + .u.rail {
    margin-top: var(--rail-gap);
  }
  .u.user:not(:first-child) {
    margin-top: 28px;
  }
  /* 成员这一侧的「已回报」：贴着它上面那条回答（回答自己的操作行已经留了空），和下一轮的开头拉开。
     两边等距时它离下一张转来卡更近，看着像那张卡的抬头（转来卡开的一轮不是 .user，没有上面那 28px）。 */
  .u + .u.sent {
    margin-top: 2px;
  }
  .u.sent + .u {
    margin-top: 28px;
  }

  /* 回到底部：输入框上方正中一颗圆钮 */
  .jump {
    position: absolute;
    left: 50%;
    bottom: 14px;
    z-index: 3;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    translate: -50% 0;
    transform-origin: 50% 100%;
    background: var(--surface);
    color: var(--text2);
    box-shadow:
      var(--shadow-2),
      0 0 0 1px var(--border);
    transition:
      background-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .jump:active {
    background: var(--surface2);
  }
  @media (hover: hover) {
    .jump:hover {
      background: var(--surface2);
      color: var(--text);
    }
  }
  @media (pointer: coarse) {
    .jump {
      width: 40px;
      height: 40px;
    }
  }
</style>
