<script lang="ts">
  // 会话协作里「这是哪一家的会话」的小标志（会话消息卡的来源标签、侧栏里 bridge 那边的子会话行）。
  // 和 bridge 主应用 web/src/lib/collab/agents.js 同一套：
  //  · Claude 用 Clawd（Claude Code 的小人，129×86 的矢量内联画），不用星芒——四家并列时都是 agent 的标志，星芒是模型的标志；
  //  · Antigravity / Codex 用 bridge 的同一组图标地址（assets/icons/…）。dimensio 嵌在 bridge 里时这段源码由 bridge 编译，
  //    BASE_URL 就是 bridge 的；独立跑的 dimensio 没有这几张图——加载失败就不画（Codex 用遮罩，失败时自然是空的），旁边的名称照常显示。
  //  · dimensio 用自己的月桥标志。
  // 纯装饰：名称由旁边的文字给出，这里 aria-hidden。
  import Mark from "./Mark.svelte";
  import type { FamilyAgent } from "../../lib/session-family.ts";

  let { agent, size = 12 }: { agent: FamilyAgent; size?: number } = $props();

  // 同 agents.js 的 CLAWD（改那边要同步这里）
  const CLAWD_BODY = "M22 0h85v28h22v23h-22v14H22V51H0V28h22zM22 65h11v21H22zM43 65h11v21H43zM75 65h11v21H75zM96 65h11v21H96z";
  const CLAWD_EYES = "M32 11h11v11H32zM86 11h11v11H86z";

  function baseUrl(): string {
    try {
      // @ts-ignore：svelte-check 的 tsconfig 不带 vite/client 类型；构建时 vite 把它换成字面量
      return import.meta.env.BASE_URL || "/";
    } catch {
      return "/"; // 非 vite 环境
    }
  }
  const BASE = baseUrl();
  let broken = $state(false);
</script>

{#if agent === "claude"}
  <svg class="am" width={size} height={Math.round((size * 86) / 129)} viewBox="0 0 129 86" aria-hidden="true">
    <path class="cb" d={CLAWD_BODY} />
    <path class="ce" d={CLAWD_EYES} />
  </svg>
{:else if agent === "agy"}
  {#if !broken}
    <img class="am" src="{BASE}assets/icons/antigravity.svg" alt="" width={size} height={size} aria-hidden="true" onerror={() => (broken = true)} />
  {/if}
{:else if agent === "codex"}
  <span class="am mask" style:width="{size}px" style:height="{size}px" style:--am-src="url('{BASE}assets/icons/codex-dark.svg')" aria-hidden="true"></span>
{:else}
  <span class="am" aria-hidden="true"><Mark {size} /></span>
{/if}

<style>
  .am {
    display: inline-flex;
    flex: none;
    /* Clawd 是品牌标志，两套主题同色：颜色定义成令牌再引用（同 bridge 主应用 agents.js 的取值） */
    --am-clawd-body: #dd775b;
    --am-clawd-eyes: #000;
  }
  .cb {
    fill: var(--am-clawd-body);
  }
  .ce {
    fill: var(--am-clawd-eyes);
  }
  /* Codex 的图标是单色：当遮罩用，跟着文字颜色走（深浅色都对） */
  .mask {
    background: currentColor;
    -webkit-mask: var(--am-src) center / contain no-repeat;
    mask: var(--am-src) center / contain no-repeat;
  }
</style>
