<script lang="ts">
  // 空态首屏：标志出场（月出：水面线射开 → 月从线里升起 → 倒影慢半拍下沉，约 0.57s 落定）、宋体的时段问候。
  // 问候语在月升到一半时浮起、和倒影同一刻停稳——用 CSS 动画而不是 in:rise：过渡指令在整页一起挂载时不演
  // （只在这一块单独出现时演），问候就会比标志先到；CSS 动画每次挂载都演，和标志的出场同起同落。
  // 以前问候下面还有一行「项目 · 厂商 · 型号」——顶栏已经写着项目、输入框的型号胶囊已经写着型号（换厂商在它菜单的最后一项），
  // 同一屏各出现两遍（维护者 09-26：碎片化、冗余），去掉了。
  // 提示按优先级只出一条：连不上 > App 太旧 > 服务端太旧 > 没填 Key。
  // 换了厂商（dimensio-pulse）标志重演一遍入场——空间本身在应答。
  // 标志可点：点一下切明暗（ThemeMark：悬停浮起、按下收紧、翻面换场）。
  import { onMount } from "svelte";
  import { slide } from "svelte/transition";
  import { app, hostBuiltins, openHostModelHub, openSettings, vendorId, vendorInfo } from "../../lib/state.svelte.ts";
  import { greeting } from "../../lib/theme.ts";
  import { rise } from "../../lib/motion.ts";
  import { t } from "../../lib/i18n.ts";
  import Icon from "../ui/Icon.svelte";
  import ThemeMark from "../brand/ThemeMark.svelte";

  const vid = $derived(vendorId());
  const vendor = $derived(vendorInfo(vid));
  const hasKey = $derived(Boolean(app.config?.hasKey));
  // 自带厂商的 Key 归宿主的模型中心管时：提示改成去那里添加（宿主没接住才退回设置页）
  const viaHub = $derived(hostBuiltins() && !vendor?.custom);
  function fixKey() {
    if (viaHub && openHostModelHub("add")) return;
    openSettings();
  }

  let replay = $state(0);
  onMount(() => {
    const on = () => replay++;
    window.addEventListener("dimensio-pulse", on);
    return () => window.removeEventListener("dimensio-pulse", on);
  });
</script>

<div class="hero">
  <div class="stack">
    {#key replay}
      <div class="mark"><ThemeMark size={100} intro /></div>
    {/key}
    <h1>{greeting()}</h1>
    {#if !app.config && !app.connError}
      <!-- 连上了这一行收起高度退场：整组是垂直居中的，直接拿掉会让标志和问候一帧之内往下跳半行 -->
      <p class="connecting" in:rise={{ y: 8, delay: 200 }} out:slide={{ duration: 220 }}>{t("正在连接…")}</p>
    {/if}

    {#if app.connError}
      <button class="note err" in:rise={{ y: 6, delay: 260 }} onclick={openSettings}>
        <Icon name="wifiOff" size={15} />
        <span>{t("无法连接服务器，请检查连接设置")}</span>
        <Icon name="chevronR" size={14} />
      </button>
    {:else if app.compat?.clientTooOld}
      <p class="note err" role="alert" in:rise={{ y: 6, delay: 260 }}><Icon name="alert" size={15} /><span>{t("App 版本过旧，服务端已不再支持，请更新到最新版")}</span></p>
    {:else if app.compat?.serverTooOld}
      <p class="note" role="status" in:rise={{ y: 6, delay: 260 }}><Icon name="info" size={15} /><span>{t("服务端版本较旧，部分功能可能无法使用，请更新服务端")}</span></p>
    {:else if app.config && !hasKey}
      <button class="note" in:rise={{ y: 6, delay: 260 }} onclick={fixKey}>
        <Icon name="key" size={15} />
        <span>{viaHub ? t("请先在模型中心添加 {name} 服务", { name: vendor?.name ?? "" }) : t("请先在设置中填写 {name} 的 API Key", { name: vendor?.name ?? "" })}</span>
        <Icon name="chevronR" size={14} />
      </button>
    {/if}
  </div>
</div>

<style>
  .hero {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 12px 24px 7vh;
    overflow-y: auto;
  }
  .stack {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    width: 100%;
    max-width: 520px;
  }
  .mark {
    color: var(--text);
    margin-bottom: 18px;
  }
  /* 问候用宋体（与 bridge 官网标题同一款字）：展示文字，只此一处 */
  h1 {
    margin: 0;
    font-family: var(--font-serif);
    font-size: var(--fs-3xl);
    font-weight: 600;
    letter-spacing: 0.06em;
    line-height: 1.2;
    color: var(--text);
    /* 上浮 12px 用柔弹簧（420ms），晚 150ms 起：150 + 420 = 570ms，正是标志落定的时刻；透明度先到 */
    animation:
      hero-greet-rise var(--t-spring-soft) var(--spring-soft) 150ms both,
      hero-greet-fade 200ms cubic-bezier(0.2, 0, 0, 1) 150ms both;
  }
  @keyframes hero-greet-rise {
    from {
      transform: translateY(12px);
    }
  }
  @keyframes hero-greet-fade {
    from {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    h1 {
      animation: hero-greet-fade 160ms linear both;
    }
  }
  /* 英文问候：宋体字距是给汉字留的，拉丁字母不加字距 */
  h1:lang(en) {
    letter-spacing: normal;
  }
  .connecting {
    margin: 12px 0 0;
    font-size: var(--fs-md);
    color: var(--text3);
  }
  .note {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 22px 0 0;
    padding: 9px 14px;
    border-radius: 12px;
    font-size: var(--fs-md);
    line-height: 1.5;
    color: var(--text2);
    background: var(--surface2);
    text-align: left;
  }
  .note.err {
    color: var(--err);
    background: color-mix(in srgb, var(--err) 9%, transparent);
  }
  @media (hover: hover) {
    button.note:hover {
      background: var(--surface3);
    }
    button.note.err:hover {
      background: color-mix(in srgb, var(--err) 14%, transparent);
    }
  }
  @media (max-width: 599px), (max-width: 699px) and (max-device-aspect-ratio: 699/1000) {
    .hero {
      padding-bottom: 4vh;
    }
    h1 {
      font-size: 28px;
    }
  }
</style>
