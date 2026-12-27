<script>
  // 最近日志：服务器内存里留着的几百行，新的在下面，进来就停在末尾。读取失败、旧数据由页顶说。
  import { tick } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { Empty, Row } from '../ui.js';
  import adapter from '../adapters/logs.svelte.js';
  import { logs } from '../state/server.svelte.js';
  const lines = $derived(logs.value?.lines), place = $derived(adapter.cell('place')?.value || '');
  const p2 = (n) => String(n).padStart(2, '0'), clock = (ms) => { const d = new Date(ms); return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; };
  let box = $state(), pinned = true, up = $state(false);   // up：上面还有，顶边化开，不把一行字拦腰切断
  // 停在末尾的跟着新的走；往上翻过的不动它
  $effect(() => { if (lines && box) tick().then(() => { if (pinned && box) box.scrollTop = box.scrollHeight; }); });
</script>

{#if lines === undefined}{#if logs.load !== 'failed'}{#each { length: 6 } as _, i (i)}<Row loading />{/each}{/if}
{:else if !lines?.length}<Empty text={t('本次启动以来暂无日志')} />
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex 键盘要能滚这一块 -->
  <div class="log" class:old={logs.load === 'stale'} class:up role="log" aria-label={t('最近日志')} tabindex="0" bind:this={box} onscroll={() => { up = box.scrollTop > 4; pinned = box.scrollTop + box.clientHeight > box.scrollHeight - 40; }}>
    {#each lines as l, i (i)}<div class="ln" class:warn={l.level === 'warn'} class:err={l.level === 'error'}><time>{clock(l.t)}</time><span>{l.text}</span></div>{/each}
  </div>
{/if}
<p class="lk-hint">{t('仅保留本次启动以来最近的数百行，重启后清空。')}{#if place}<br />{t('完整日志：{cmd}', { cmd: place })}{/if}</p>

<style>
  .log { max-height: calc(100dvh - 268px); min-height: 180px; overflow: auto; overscroll-behavior: contain; border-top: 1px solid var(--lk-line); border-bottom: 1px solid var(--lk-line); padding: 10px 0; font: 400 12px/18px var(--lk-mono); color: var(--lk-ink2); user-select: text; -webkit-user-select: text; }
  .ln { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 12px; }
  .ln span { white-space: pre-wrap; overflow-wrap: anywhere; }
  .ln time { color: var(--lk-ink3); font-variant-numeric: tabular-nums; }
  .ln.warn span { color: var(--lk-warn); }
  .ln.err span { color: var(--lk-red); }
  .log.old { opacity: .6; }
  .log.up { border-top-color: transparent; mask-image: linear-gradient(transparent, #000 36px); }
  .log + :global(.lk-hint) { padding-top: 12px; }
  :global(.look.phone) .log { max-height: calc(100dvh - 330px); font-size: 11px; line-height: 16px; }
  :global(.look.phone) .ln { grid-template-columns: 54px minmax(0, 1fr); gap: 8px; }
</style>
