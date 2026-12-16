<script lang="ts">
  // 顶栏右上角那颗按钮：上下文用量环 + 运行设置的入口（维护者 11-07：档位、访问范围、离开、目标、电脑全部
  // 离开输入框，聚进它点开的上下文面板）。所以它恒在（以前只在吃进了上下文之后才出现）。
  //  · 环：>82% 转警示色；前缀缓存大概冷了就褪成灰（30 秒对一次钟）；新对话只有一圈底轨
  //  · 非默认（只读 / 计划 / 全权、仅工作空间、离开、目标）时环旁边写出摘要、亮墨色——以前输入框上档位胶囊的职责；
  //    窄屏只留图标
  // 常驻同步也搬到这里（面板关着也得做）：切会话拉设备列表、新对话选的电脑在会话建立后补写。
  // （本机模型的状态点与控制面板 12-04 起随本机模型搬进 bridge 插件「本机模型」，在插件自己的页面里）
  import { untrack } from "svelte";
  import { app, cacheColdMinutes, permissionMode } from "../../lib/state.svelte.ts";
  import { dev, devicesSupported, loadDevices, setSessionDevice } from "../../lib/devices.svelte.ts";
  import { runChip } from "../../lib/run-settings.ts";
  import { MODE_LABEL } from "../../lib/mode-chip.ts";
  import { haptic } from "../../lib/touch.ts";
  import { pop } from "../../lib/motion.ts";
  import Icon from "../ui/Icon.svelte";
  import ContextPanel from "../sheets/ContextPanel.svelte";
  import { usePane } from "../../lib/pane.ts";
  import { t } from "../../lib/i18n.ts";

  let { wide = true }: { wide?: boolean } = $props();
  const pane = usePane(); // 分屏：这一格的会话（没分屏 = app.chat）

  // ── 用量环 ──────────────────────────────────────────────────────────────────────────────
  const used = $derived(pane.chat.ctx.used);
  const limit = $derived(pane.chat.ctx.limit);
  const ctxPct = $derived(limit ? Math.min(100, (used / limit) * 100) : 0);
  let nowTick = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (nowTick = Date.now()), 30_000);
    return () => clearInterval(timer);
  });
  const ctxCold = $derived(cacheColdMinutes(nowTick, pane.chat) !== null);
  const k = (n: number) => `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  const R = 7.25;
  const C = 2 * Math.PI * R;

  // ── 运行设置摘要 ─────────────────────────────────────────────────────────────────────────
  // 摘要沿用 mode-chip 的写法；自主是默认，按钮上不再写「自主」。按词去掉而不是去掉第一段：项目对话的摘要以「项目」打头
  //（run-settings.ts runChip），去第一段会把「项目」去掉、留下「自主」
  const chip = $derived(runChip(pane.chat));
  const summary = $derived(permissionMode(pane.chat) === "auto" ? chip.text.split(" · ").filter((p) => p !== MODE_LABEL.auto).join(" · ") : chip.text);

  const ctxTitle = $derived(
    ctxPct > 0
      ? ctxCold
        ? t("上下文 {used} / {limit}（{pct}%），提示缓存可能已过期", { used: k(used), limit: k(limit), pct: Math.round(ctxPct) })
        : t("上下文 {used} / {limit}（{pct}%）", { used: k(used), limit: k(limit), pct: Math.round(ctxPct) })
      : t("运行设置：运行档位、访问范围与运行环境"),
  );
  const aria = $derived(
    (ctxPct > 0 ? t("上下文用量 {pct}%", { pct: Math.round(ctxPct) }) + " · " : "") +
      (chip.alt ? t("运行设置：{mode}", { mode: chip.text }) : t("运行设置")),
  );

  let btn: HTMLButtonElement | undefined = $state();
  let open = $state(false);
  function toggle() {
    haptic("light");
    open = !open;
  }

  // ── 常驻同步：电脑 ───────────────────────────────────────────────────────────────────────
  const sid = $derived(pane.chat.id ?? "");
  const supported = $derived(devicesSupported());
  // 只跟着会话 id 走（loadDevices 会写 dev.links，不隔开的话 effect 依赖上自己写的状态）
  $effect(() => {
    const s = sid;
    if (supported) untrack(() => void loadDevices(s));
  });
  // 新对话的草稿：会话一有 id 就写上去（分屏时只让有焦点的那一格写，草稿只有一份）
  $effect(() => {
    const s = sid;
    if (!s || !supported || !pane.focused) return;
    untrack(() => {
      const draft = dev.draft;
      if (!draft) return;
      dev.draft = "";
      void setSessionDevice(s, draft).catch(() => {});
    });
  });

</script>

{#if app.config}
  <button
    bind:this={btn}
    class="rb"
    class:alt={chip.alt}
    class:hot={ctxPct > 82}
    class:cold={ctxCold}
    class:open
    onclick={toggle}
    title={ctxTitle}
    aria-label={aria}
    aria-expanded={open}
    in:pop
  >
    <span class="ring">
      <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
        <circle class="trk" cx="9" cy="9" r={R} />
        {#if ctxPct > 0}<circle class="arc" cx="9" cy="9" r={R} stroke-dasharray="{(C * ctxPct) / 100} {C}" />{/if}
      </svg>
    </span>
    {#if chip.alt}
      <span class="sum" in:pop={{ from: 0.8 }}>
        <Icon name={chip.icon} size={14} />
        {#if wide && summary}<span class="sumt">{summary}</span>{/if}
      </span>
    {/if}
  </button>
{/if}

{#if open && btn}
  <ContextPanel anchor={btn} onclose={() => (open = false)} />
{/if}

<style>
  .rb {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 32px;
    height: 32px;
    padding: 0 7px;
    border-radius: 10px;
    color: var(--text2);
    transition: background-color var(--t-fast) var(--ease);
  }
  .rb.open {
    background: var(--surface2);
  }
  @media (hover: hover) {
    .rb:hover {
      background: var(--surface2);
    }
  }
  .rb:active {
    background: var(--surface3);
  }

  .ring {
    position: relative;
    display: inline-flex;
    flex: none;
  }
  .ring svg {
    transform: rotate(-90deg);
  }
  .trk {
    fill: none;
    stroke: var(--border2);
    stroke-width: 2;
  }
  .arc {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linecap: round;
    transition:
      stroke-dasharray var(--t-slow) var(--ease-out),
      stroke var(--t-med) var(--ease);
  }
  .hot .arc {
    stroke: var(--warn);
  }
  .cold .arc {
    stroke: var(--text3);
  }

  /* 非默认设置的摘要：墨色字（与以前档位胶囊亮起时同一个意思），不另加底色 */
  .sum {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    color: var(--accent);
  }
  .sumt {
    max-width: 14em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-sm);
    font-weight: 500;
  }

</style>
